import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { materialsRoot, resolveMaterialsOutput } from './materials-paths.mjs';

const root = path.resolve('fixture', 'Connectify');
test('materials default to an existing-style sibling folder', () => {
  assert.equal(materialsRoot(root, ''), path.resolve(root, '..', 'Connectify-project-materials'));
});
test('materials location can be configured', () => {
  assert.equal(materialsRoot(root, '../private'), path.resolve(root, '../private'));
});
test('default output and flag-only invocation use materials storage', () => {
  assert.equal(resolveMaterialsOutput(root, undefined, 'outputs/test'), path.resolve(materialsRoot(root), 'outputs/test'));
  assert.equal(resolveMaterialsOutput(root, '--with-integration-tests', 'outputs/test'), path.resolve(materialsRoot(root), 'outputs/test'));
});
test('legacy output arguments route outside the application', () => {
  for (const value of ['outputs/recheck', './outputs/recheck', 'outputs\\recheck']) {
    assert.equal(resolveMaterialsOutput(root, value, ''), path.resolve(materialsRoot(root), 'outputs/recheck'));
  }
  assert.equal(resolveMaterialsOutput(root, 'docs/testing/recheck', ''), path.resolve(materialsRoot(root), 'docs/testing/recheck'));
});
test('explicit custom paths retain their previous meaning', () => {
  const absolute = path.resolve(root, '..', 'custom');
  assert.equal(resolveMaterialsOutput(root, absolute, ''), absolute);
  assert.equal(resolveMaterialsOutput(root, 'custom', ''), path.resolve(root, 'custom'));
});
