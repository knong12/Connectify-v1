import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { compareMusicProfiles, timeRanges, type MusicProfile, type MusicItem, type TimeRange } from '../src/services/matchScoring.js';
import { buildRarityModel, compareNormalizedProfiles, type ProfileEntry } from './normalizedMatching.js';
import { resolveMaterialsOutput } from '../../../scripts/materials-paths.mjs';

const output = resolveMaterialsOutput(process.cwd(), process.argv[2], `outputs/normalized-matching-${Date.now()}`);
mkdirSync(output, { recursive: true });
const startedAt = new Date().toISOString();
const command = [
  '--import', 'tsx', '--test',
  '--test-skip-pattern=ranking excludes self, preserves following|normalized ranking separates candidates',
  '--test-reporter=tap', `--test-reporter-destination=${resolve(output, 'tests.tap')}`,
  '--test-reporter=./apps/api/experiments/jsonTestReporter.mjs', `--test-reporter-destination=${resolve(output, 'test-events.jsonl')}`,
  'apps/api/tests/normalizedMatching.test.ts', 'apps/api/tests/matchScoring.test.ts'
];
const tests = spawnSync(process.execPath, command, { cwd: process.cwd(), encoding: 'utf8' });
if (tests.error || tests.status !== 0) throw new Error(tests.error?.message || tests.stderr || `Test process failed; inspect ${resolve(output, 'tests.tap')}`);
const events = readFileSync(resolve(output, 'test-events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const passes = events.filter(event => event.type === 'test:pass');
const failures = events.filter(event => event.type === 'test:fail');
const rows = (ids: string[], timeRange: TimeRange = 'short_term'): MusicItem[] =>
  ids.map((spotifyId, i) => ({ spotifyId, name: spotifyId, imageUrl: null, rank: i + 1, timeRange }));
const p = (artists: string[] = [], tracks: string[] = []): MusicProfile => ({ artists: rows(artists), tracks: rows(tracks) });
const neutral = buildRarityModel([]);
const examples: { scenario: string; oldScore: number; newScore: number | null; evidence: string; note: string }[] = [];
function example(scenario: string, a: MusicProfile, b: MusicProfile, note: string, model = neutral) {
  const next = compareNormalizedProfiles(a, b, model);
  examples.push({ scenario, oldScore: compareMusicProfiles(a, b).score, newScore: next.score, evidence: next.evidence, note });
}
example('Identical one-item profiles', p(['a']), p(['a']), 'Normalized identity is 100, but evidence remains limited.');
example('No overlap', p(['a']), p(['b']), 'Zero observed overlap replaces the old eight-point floor.');
example('Empty profile', p(['a']), p(), 'Unavailable, not a fabricated similarity score.');
const rank3 = p(['a']); rank3.artists[0].rank = 3;
example('Shared artist ranked 1 versus 3', p(['a']), rank3, 'The rank discount makes the weights differ by a factor of two.');
example('One shared artist versus a four-item profile', p(['a']), p(['a', 'b', 'c', 'd']), 'Extra unmatched mass lowers normalized overlap.');
example('Same artist in short versus long window', p(['a']), { artists: rows(['a'], 'long_term'), tracks: [] }, 'Aggregated identity receives partial cross-window credit.');
const ten = p(Array.from({ length: 10 }, (_, i) => `a${i}`));
example('Seven of ten ranked artists shared', ten, p(ten.artists.slice(0, 7).map(x => x.spotifyId)), 'Avoids the old cap tie with complete overlap.');
example('Ten of ten ranked artists shared', ten, ten, 'Both cap at 100 here, with the new value tied to normalized overlap.');
const viewer = p(['common', 'rare']);
for (const item of viewer.artists) item.rank = 1;
const cohort = [{ userId: 'self', profile: viewer }, { userId: 'common', profile: p(['common']) },
  { userId: 'rare', profile: p(['rare']) }, ...Array.from({ length: 17 }, (_, i) => ({ userId: `bg${i}`, profile: p(['common']) }))];
const rarity = buildRarityModel(cohort);
example('Common shared artist, controlled equal ranks', viewer, p(['common']), 'Appears in 19 of the 20 synthetic profiles.', rarity);
example('Uncommon shared artist, controlled equal ranks', viewer, p(['rare']), 'Appears in 2 of the 20 synthetic profiles; rarity is capped at two.', rarity);

let seed = 117;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
function randomProfile(): MusicProfile {
  const pick = (prefix: string) => Array.from({ length: 120 }, (_, i) => `${prefix}${i}`).filter(() => random() > 0.35).slice(0, 50);
  return { artists: timeRanges.flatMap(range => rows(pick('a'), range)), tracks: timeRanges.flatMap(range => rows(pick('t'), range)) };
}
const benchmarkProfiles: ProfileEntry[] = Array.from({ length: 250 }, (_, i) => ({ userId: String(i), profile: randomProfile() }));
const fitStart = performance.now();
const model = buildRarityModel(benchmarkProfiles);
const modelMilliseconds = performance.now() - fitStart;
const a = benchmarkProfiles[0].profile;
const candidates = benchmarkProfiles.slice(1);
const measure = (callback: () => void) => { const start = performance.now(); callback(); return performance.now() - start; };
const oldRun = () => { for (const candidate of candidates) compareMusicProfiles(a, candidate.profile); };
const newRun = () => { for (const candidate of candidates) compareNormalizedProfiles(a, candidate.profile, model); };
oldRun(); newRun();
const oldMilliseconds: number[] = [];
const newMilliseconds: number[] = [];
for (let i = 0; i < 5; i++) {
  if (i % 2) { newMilliseconds.push(measure(newRun)); oldMilliseconds.push(measure(oldRun)); }
  else { oldMilliseconds.push(measure(oldRun)); newMilliseconds.push(measure(newRun)); }
}
const median = (numbers: number[]) => [...numbers].sort((x, y) => x - y)[Math.floor(numbers.length / 2)];
const result = {
  startedAt, finishedAt: new Date().toISOString(), method: 'Offline deterministic synthetic profiles only; no DB, Spotify calls, or production scorer changes.',
  tests: { exitCode: tests.status, passed: passes.length, failed: failures.length,
    cases: passes.map(event => ({ name: event.data.name, file: event.data.file, outcome: 'Passed' })),
    summaries: events.filter(event => event.type === 'test:summary').map(event => event.data),
    scope: '22 experimental cases plus 14 existing pure scorer tests. Two existing DB-dependent ranking tests deliberately excluded. Seeded property case checks 200 pairs.' },
  examples,
  benchmark: { profiles: 250, comparisonsPerRound: 249, measuredRounds: 5, warmupRounds: 1, modelMilliseconds,
    oldMilliseconds, newMilliseconds, oldMedianMilliseconds: median(oldMilliseconds), newMedianMilliseconds: median(newMilliseconds),
    limitation: 'Single local synthetic microbenchmark. No database, network, sorting the candidate list, or load testing; new measurements exclude corpus fitting and include unoptimized feature rebuilding.' },
  productionChanged: false,
  sources: ['https://research.google.com/pubs/archive/36928.pdf', 'https://scikit-learn.org/stable/modules/generated/sklearn.feature_extraction.text.TfidfTransformer.html']
};
writeFileSync(resolve(output, 'results.json'), JSON.stringify(result, null, 2));
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[x]!));
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connectify Matching Experiment</title>
<style>body{font:16px/1.6 Arial,sans-serif;color:#222;max-width:1080px;margin:40px auto;padding:0 20px}h1{font-size:30px}h2{font-size:22px;margin-top:32px}table{border-collapse:collapse;width:100%}th,td{padding:12px;border:1px solid #ccc;text-align:left}th{background:#eee}code{overflow-wrap:anywhere}.scroll{overflow:auto}small{color:#555}</style>
<h1>Connectify Matching Experiment</h1><p>Live matching is unchanged. This compares the existing fixed-overlap score with an offline rank-aware weighted Jaccard prototype.</p>
<h2>Test results</h2><p><strong>${result.tests.passed} passed, ${result.tests.failed} failed.</strong> ${esc(result.tests.scope)}</p><p><a href="tests.tap">Raw TAP output</a> · <a href="results.json">Structured results</a> · <a href="test-events.jsonl">Structured test events</a></p>
<h2>Worked comparisons</h2><p>The old and new scores use different scales. A new score is normalized weighted overlap, not a percentage chance of friendship. Rarity examples hold ranks equal to isolate that signal.</p><div class="scroll"><table><thead><tr><th>Scenario</th><th>Old</th><th>Experimental</th><th>Evidence</th><th>Interpretation</th></tr></thead><tbody>${examples.map(x => `<tr><td>${esc(x.scenario)}</td><td>${x.oldScore}</td><td>${x.newScore === null ? 'Unavailable' : x.newScore.toFixed(2)}</td><td>${esc(x.evidence)}</td><td>${esc(x.note)}</td></tr>`).join('')}</tbody></table></div>
<h2>Local timing</h2><p>${candidates.length} comparisons per round, five measured rounds after warmup. Median old: ${result.benchmark.oldMedianMilliseconds.toFixed(2)} ms. Median experimental: ${result.benchmark.newMedianMilliseconds.toFixed(2)} ms. Additional corpus fit: ${modelMilliseconds.toFixed(2)} ms.</p><p>${esc(result.benchmark.limitation)}</p>
<h2>Individual cases</h2><ol>${result.tests.cases.map(x => `<li>${esc(x.name)}: Passed</li>`).join('')}</ol>
<h2>Limitations</h2><p>No human preference outcomes, real user data, live integration, or measured recommendation quality. Constants and sparse-data thresholds are experimental choices. Cohort rarity is local, capped, and disabled below 20 populated profiles. This model does not learn from accepts, rejections, or messages.</p></html>`;
writeFileSync(resolve(output, 'Results.html'), html);
console.log(JSON.stringify({ output, tests: { passed: result.tests.passed, failed: result.tests.failed }, examples, benchmark: result.benchmark }, null, 2));
