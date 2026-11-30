import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { getBuildInfo } from './build-info.mjs';

const git = (root, ...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
async function withRepository(body) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'connectify-version-test-'));
  try {
    git(root, 'init', '-b', 'main');
    await mkdir(path.join(root, 'apps/web/src'), { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'version-fixture', version: '0.2.0-dev.0' }));
    await writeFile(path.join(root, '.gitignore'), '.env\noutputs/\n');
    await writeFile(path.join(root, 'apps/web/src/example.ts'), 'export const value = 1;\n');
    git(root, 'add', '.');
    git(root, '-c', 'user.name=Version Test', '-c', 'user.email=version-test@example.invalid', 'commit', '-m', 'Fixture baseline');
    await body(root);
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('connectify-version-test-'));
    await rm(root, { recursive: true, force: true });
  }
}

test('clean source has a stable fingerprint and the root version', () => withRepository(async root => {
  const first = await getBuildInfo(root);
  const second = await getBuildInfo(root);
  assert.equal(first.version, '0.2.0-dev.0');
  assert.equal(first.sourceDirty, false);
  assert.equal(first.worktreeDirty, false);
  assert.equal(first.sourceFingerprint, second.sourceFingerprint);
  assert.match(first.commit, /^[a-f0-9]{40}$/);
}));

test('uncommitted source changes get a new identity without changing the commit', () => withRepository(async root => {
  const first = await getBuildInfo(root);
  await writeFile(path.join(root, 'apps/web/src/example.ts'), 'export const value = 2;\n');
  const edited = await getBuildInfo(root);
  assert.equal(edited.commit, first.commit);
  assert.equal(edited.sourceDirty, true);
  assert.notEqual(edited.sourceFingerprint, first.sourceFingerprint);
  assert(edited.label.includes('-dirty'));
}));

test('staging source does not change its fingerprint or hide dirty state', () => withRepository(async root => {
  await writeFile(path.join(root, 'apps/web/src/example.ts'), 'export const value = 2;\n');
  const before = await getBuildInfo(root);
  git(root, 'add', 'apps/web/src/example.ts');
  const after = await getBuildInfo(root);
  assert.equal(after.sourceFingerprint, before.sourceFingerprint);
  assert.equal(after.sourceDirty, true);
}));

test('environment secrets and documents/results do not affect source identity', () => withRepository(async root => {
  const first = await getBuildInfo(root);
  await writeFile(path.join(root, '.env'), 'SECRET=first\n');
  await mkdir(path.join(root, 'docs'));
  await mkdir(path.join(root, 'outputs'));
  await writeFile(path.join(root, 'docs/notes.md'), 'Study notes');
  await writeFile(path.join(root, 'outputs/results.json'), '{}');
  const changed = await getBuildInfo(root);
  assert.equal(changed.sourceFingerprint, first.sourceFingerprint);
  assert.equal(changed.sourceDirty, false);
  assert.equal(changed.worktreeDirty, true);
  assert(!JSON.stringify(changed).includes('SECRET'));
}));

test('untracked application files are included', () => withRepository(async root => {
  const first = await getBuildInfo(root);
  await writeFile(path.join(root, 'apps/web/src/new.ts'), 'export const added = true;');
  const changed = await getBuildInfo(root);
  assert.equal(changed.sourceDirty, true);
  assert.equal(changed.sourceFileCount, first.sourceFileCount + 1);
  assert.notEqual(changed.sourceFingerprint, first.sourceFingerprint);
}));

test('deleted tracked source is recorded rather than ignored', () => withRepository(async root => {
  const first = await getBuildInfo(root);
  await rm(path.join(root, 'apps/web/src/example.ts'));
  const changed = await getBuildInfo(root);
  assert.equal(changed.sourceDirty, true);
  assert.notEqual(changed.sourceFingerprint, first.sourceFingerprint);
}));

test('the project manifest and lockfile use the same overall version', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
});
