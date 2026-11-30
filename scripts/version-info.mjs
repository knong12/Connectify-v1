import { mkdir, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { getBuildInfo, projectRoot } from './build-info.mjs';
import { resolveMaterialsOutput } from './materials-paths.mjs';

try {
  const args = process.argv.slice(2);
  const labelAt = args.indexOf('--label');
  const sessionLabel = labelAt === -1 ? null : args[labelAt + 1];
  if (labelAt !== -1 && (!sessionLabel || sessionLabel.startsWith('--'))) throw new Error('Provide a session label after --label.');
  const info = await getBuildInfo();
  if (args.includes('--snapshot')) {
    const directory = resolveMaterialsOutput(projectRoot, undefined, 'outputs/build-records');
    await mkdir(directory, { recursive: true });
    const suffix = sessionLabel ? `-${sessionLabel.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 60)}` : '';
    const name = info.capturedAt.replace(/[:.]/g, '-') + suffix + '-' + randomBytes(3).toString('hex') + '.json';
    const filename = path.join(directory, name);
    await writeFile(filename, JSON.stringify({ ...info, sessionLabel }, null, 2) + '\n', { flag: 'wx' });
    console.log(`Saved testing build record: ${filename}`);
  }
  if (args.includes('--json')) console.log(JSON.stringify(info, null, 2));
  else {
    console.log(info.label);
    console.log(`Branch: ${info.branch}`);
    console.log(`Application source: ${info.sourceDirty ? 'UNCOMMITTED changes included' : 'matches HEAD'}`);
    console.log(`Whole worktree: ${info.worktreeDirty ? 'has changes (may include documents/results)' : 'clean'}`);
    console.log('Copy the label into your test sheet. This identifies local source, not a running server or database.');
    if (info.sourceDirty) console.log('For a reproducible stakeholder baseline, review and commit the intended source changes first. A snapshot does not save the source itself.');
  }
} catch (error) {
  console.error(`Could not identify the build: ${error.message}`);
  process.exitCode = 1;
}
