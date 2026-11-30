import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareMusicProfiles, type MusicItem, type MusicProfile, type TimeRange } from '../src/services/matchScoring.js';
import { buildRarityModel, compareNormalizedProfiles, rankExperimentalMatches, type ProfileEntry } from '../experiments/normalizedMatching.js';

const items = (ids: string[], timeRange: TimeRange = 'short_term'): MusicItem[] =>
  ids.map((spotifyId, index) => ({ spotifyId, name: spotifyId, imageUrl: null, rank: index + 1, timeRange }));
const profile = (artists: string[] = [], tracks: string[] = []): MusicProfile => ({ artists: items(artists), tracks: items(tracks) });
const neutral = buildRarityModel([]);
const compare = (a: MusicProfile, b: MusicProfile) => compareNormalizedProfiles(a, b, neutral);
const close = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('identical populated profiles score 100 while one-item evidence stays limited', () => {
  const result = compare(profile(['a']), profile(['a']));
  close(result.score, 100);
  assert.equal(result.evidence, 'limited');
});

test('disjoint populated profiles score zero instead of the legacy eight-point floor', () => {
  close(compare(profile(['a']), profile(['b'])).score, 0);
  assert.equal(compareMusicProfiles(profile(['a']), profile(['b'])).score, 8);
});

test('empty data is unavailable rather than perfect or fabricated similarity', () => {
  for (const [a, b] of [[profile(), profile()], [profile(['a']), profile()], [profile(), profile(['b'])]]) {
    assert.equal(compare(a, b).score, null);
    assert.equal(compare(a, b).evidence, 'insufficient');
  }
});

test('single-feature rank disagreement follows min divided by max exactly', () => {
  const other = profile(['a']); other.artists[0].rank = 3;
  close(compare(profile(['a']), other).score, 50);
  assert.equal(compareMusicProfiles(profile(['a']), other).score, 16);
});

test('unshared profile mass dilutes overlap, unlike fixed points', () => {
  const a = profile(['a']); const broad = profile(['a', 'b', 'c', 'd']);
  const expected = 100 / (1 + 1 / Math.log2(3) + 1 / Math.log2(4) + 1 / Math.log2(5));
  close(compare(a, broad).score, expected);
  assert.ok(compare(a, broad).score! < compare(a, a).score!);
  assert.equal(compareMusicProfiles(a, broad).score, compareMusicProfiles(a, a).score);
});

test('artist and track identifiers occupy distinct feature namespaces', () => {
  close(compare(profile(['same']), profile([], ['same'])).score, 0);
});

test('duplicate rows and input order do not inflate weights or evidence', () => {
  const a = profile(['a', 'b']);
  const duplicate = { artists: [...a.artists, { ...a.artists[0], rank: 40 }].reverse(), tracks: [] };
  close(compare(a, duplicate).score, 100);
  assert.equal(compare(a, duplicate).shared.length, 2);
});

test('cross-window identity receives explicitly partial credit', () => {
  close(compare(profile(['a']), { artists: items(['a'], 'long_term'), tracks: [] }).score, 40);
});

test('recent overlap beats older overlap with otherwise matched profile shapes', () => {
  const p = (recent: string, older: string): MusicProfile => ({ artists: [...items([recent]), ...items([older], 'long_term')], tracks: [] });
  assert.ok(compare(p('a', 'b'), p('a', 'x')).score! > compare(p('a', 'b'), p('x', 'b')).score!);
});

test('rarity stays neutral below 20 nonempty unique profiles', () => {
  const entries = Array.from({ length: 19 }, (_, i) => ({ userId: String(i), profile: profile(['a']) }));
  entries.push({ userId: 'empty', profile: profile() });
  const model = buildRarityModel(entries);
  assert.equal(model.profileCount, 19);
  assert.equal(model.enabled, false);
});

test('local rarity can promote uncommon overlap over a ubiquitous artist', () => {
  const viewer = profile(['common', 'rare']);
  for (const item of viewer.artists) item.rank = 1;
  const entries = [{ userId: 'self', profile: viewer }, { userId: 'common-match', profile: profile(['common']) },
    { userId: 'rare-match', profile: profile(['rare']) }, ...Array.from({ length: 17 }, (_, i) => ({ userId: `bg-${i}`, profile: profile(['common']) }))];
  const model = buildRarityModel(entries);
  assert.equal(model.enabled, true);
  assert.equal(model.documentFrequency.get('artists:common'), 19);
  assert.equal(model.documentFrequency.get('artists:rare'), 2);
  close(compare(viewer, profile(['common'])).score, compare(viewer, profile(['rare'])).score!);
  assert.ok(compareNormalizedProfiles(viewer, profile(['rare']), model).score! > compareNormalizedProfiles(viewer, profile(['common']), model).score!);
});

test('rarity does not guarantee a ranking reversal when rank strengths differ', () => {
  const viewer = profile(['common', 'rare']);
  const entries = [{ userId: 'self', profile: viewer }, { userId: 'common-match', profile: profile(['common']) },
    { userId: 'rare-match', profile: profile(['rare']) }, ...Array.from({ length: 17 }, (_, i) => ({ userId: `bg-${i}`, profile: profile(['common']) }))];
  const model = buildRarityModel(entries);
  assert.ok(compareNormalizedProfiles(viewer, profile(['common']), model).score! > compareNormalizedProfiles(viewer, profile(['rare']), model).score!);
});

test('rarity amplification is capped at two even in a large skewed corpus', () => {
  const viewer = profile(['common', 'rare']);
  for (const item of viewer.artists) item.rank = 1;
  const entries = [{ userId: 'self', profile: viewer }, { userId: 'rare-match', profile: profile(['rare']) },
    ...Array.from({ length: 98 }, (_, i) => ({ userId: `bg-${i}`, profile: profile(['common']) }))];
  const model = buildRarityModel(entries);
  const commonIdf = 1 + Math.log(101 / 100);
  close(compareNormalizedProfiles(viewer, profile(['rare']), model).score, 100 * 2 / (commonIdf + 2));
});

test('unknown features receive neutral rarity rather than an invented maximum', () => {
  const model = buildRarityModel(Array.from({ length: 20 }, (_, i) => ({ userId: String(i), profile: profile(['common']) })));
  const result = compareNormalizedProfiles(profile(['common', 'unknown']), profile(['common']), model);
  close(result.score, compare(profile(['common', 'unknown']), profile(['common'])).score!);
});

test('a zero-overlap candidate sorts above an unavailable empty profile', () => {
  const entries = [{ userId: 'self', profile: profile(['a']) }, { userId: 'empty', profile: profile() },
    { userId: 'disjoint', profile: profile(['b']) }];
  const result = rankExperimentalMatches('self', entries);
  assert.deepEqual(result.map(x => x.userId), ['disjoint', 'empty']);
  assert.equal(result[0].score, 0);
  assert.equal(result[1].score, null);
});

test('document frequency counts a user once across duplicates and windows', () => {
  const p = { artists: [...items(['a']), ...items(['a'], 'long_term'), ...items(['a'])], tracks: [] };
  assert.equal(buildRarityModel([{ userId: 'u', profile: p }]).documentFrequency.get('artists:a'), 1);
  assert.throws(() => buildRarityModel([{ userId: 'u', profile: p }, { userId: 'u', profile: p }]));
});

test('invalid ranks, IDs, or windows are ignored without NaN or negative mass', () => {
  const p = profile(['ok']);
  for (const rank of [0, -1, 51, Number.NaN, Infinity, 1.5]) p.artists.push({ ...p.artists[0], rank });
  p.artists.push({ ...p.artists[0], spotifyId: '' }, { ...p.artists[0], timeRange: 'bad' as TimeRange });
  const result = compare(p, profile(['ok']));
  close(result.score, 100);
  assert.equal(result.ignoredRows[0], 8);
});

test('shared contribution fractions exactly reconstruct the similarity', () => {
  const result = compare(profile(['a', 'b'], ['x']), profile(['a', 'c'], ['x']));
  close(result.shared.reduce((sum, item) => sum + item.contribution, 0), result.similarity!);
  assert.ok(result.shared.every(item => item.sharedWeight > 0));
});

test('ranking excludes self and blocked users, then breaks ties by user ID', () => {
  const entries = ['self', 'blocked', 'b', 'a'].map(userId => ({ userId, profile: profile(['a']) }));
  const result = rankExperimentalMatches('self', entries, new Set(['blocked']));
  assert.deepEqual(result.map(x => x.userId), ['a', 'b']);
  assert.equal(result[0].corpusProfiles, 3);
  assert.deepEqual(rankExperimentalMatches('missing', entries), []);
});

test('available evidence requires enough items, overlap, and all six channels', () => {
  const p: MusicProfile = { artists: [], tracks: [] };
  for (const range of ['short_term', 'medium_term', 'long_term'] as const) {
    p.artists.push(...items(['a', 'b', 'c', 'd', 'e'], range));
    p.tracks.push(...items(['v', 'w', 'x', 'y', 'z'], range));
  }
  assert.equal(compare(p, p).evidence, 'available');
  close(compare(p, p).score, 100);
});

test('normalization separates candidates tied at the old score cap', () => {
  const a = profile(Array.from({ length: 10 }, (_, i) => `a${i}`));
  const b = profile(a.artists.slice(0, 7).map(x => x.spotifyId));
  assert.equal(compareMusicProfiles(a, b).score, 100);
  assert.equal(compareMusicProfiles(a, a).score, 100);
  assert.ok(compare(a, b).score! < compare(a, a).score!);
});

test('seeded comparisons are symmetric, bounded, immutable, and match an independent dense formula', () => {
  let seed = 1441;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const make = (): MusicProfile => ({
    artists: items(Array.from({ length: 20 }, (_, i) => `a${i}`).filter(() => random() > 0.5)),
    tracks: items(Array.from({ length: 20 }, (_, i) => `t${i}`).filter(() => random() > 0.5))
  });
  for (let n = 0; n < 200; n++) {
    const a = make(); const b = make(); const saved = JSON.stringify([a, b]);
    const result = compare(a, b);
    close(result.score, compare(b, a).score!);
    assert.ok(result.score! >= 0 && result.score! <= 100);
    const dense = (p: MusicProfile) => new Map((['artists', 'tracks'] as const).flatMap(kind => p[kind].map(item =>
      [`${kind}:${item.spotifyId}`, (kind === 'artists' ? 0.6 : 0.4) * 0.5 / Math.log2(item.rank + 1)] as const)));
    const av = dense(a); const bv = dense(b);
    const keys = new Set([...av.keys(), ...bv.keys()]);
    let numerator = 0; let denominator = 0;
    for (const key of keys) { numerator += Math.min(av.get(key) ?? 0, bv.get(key) ?? 0); denominator += Math.max(av.get(key) ?? 0, bv.get(key) ?? 0); }
    close(result.similarity, numerator / denominator);
    assert.equal(JSON.stringify([a, b]), saved);
  }
});
