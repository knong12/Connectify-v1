import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, lstat, readlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scopes = ['apps', 'scripts', 'package.json', 'package-lock.json'];
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }).trimEnd();
const names = output => output.split('\0').filter(Boolean);
const included = filename => !/(^|\/)\.env(?:\.|$)/.test(filename) &&
  !/(^|\/)(node_modules|dist|build|coverage)(\/|$)/.test(filename) && !filename.endsWith('.tsbuildinfo');

export async function getBuildInfo(root = projectRoot) {
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const tracked = new Set(names(git(root, ['ls-files', '--cached', '-z', '--', ...scopes])).filter(included));
  const files = [...new Set(names(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...scopes])))].filter(included).sort();
  const changed = names(git(root, ['diff', 'HEAD', '--name-only', '-z', '--', ...scopes])).filter(included);
  const sourceDirty = changed.length > 0 || files.some(filename => !tracked.has(filename));
  const hash = createHash('sha256');
  for (const filename of files) {
    hash.update(filename).update('\0');
    const full = path.join(root, filename);
    try {
      const stat = await lstat(full);
      if (stat.isSymbolicLink()) hash.update('symlink\0').update(await readlink(full));
      else if (stat.isFile()) hash.update('file\0').update(await readFile(full));
      else hash.update('not-a-file');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hash.update('deleted');
    }
    hash.update('\0');
  }
  const sourceFingerprint = hash.digest('hex');
  const commit = git(root, ['rev-parse', 'HEAD']);
  const shortCommit = git(root, ['rev-parse', '--short=7', 'HEAD']);
  const sourceId = sourceFingerprint.slice(0, 12);
  return {
    capturedAt: new Date().toISOString(),
    version: manifest.version,
    label: `Connectify ${manifest.version} / ${shortCommit}${sourceDirty ? '-dirty' : ''} / source ${sourceId}`,
    commit, shortCommit, branch: git(root, ['rev-parse', '--abbrev-ref', 'HEAD']),
    sourceDirty, worktreeDirty: Boolean(git(root, ['status', '--porcelain', '--untracked-files=normal'])),
    sourceFingerprint, sourceId, sourceFileCount: files.length,
    runtime: { node: process.version, platform: process.platform, architecture: process.arch },
    scope: 'Current apps/, scripts/, package.json and package-lock.json, including untracked source and tests. Excludes .env files, generated builds, docs and outputs.',
    limitation: 'Source identity only. Not a source backup, proof of the running/deployed server, or a record of database contents, applied migrations, runtime secrets or actual installed dependency state.'
  };
}
