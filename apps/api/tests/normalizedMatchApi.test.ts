import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { MusicProfile } from '../src/services/matchScoring.js';
import { prepareMatchingCohort, comparePreparedProfiles, compareNormalizedProfiles } from '../src/services/normalizedMatchScoring.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET ??= 'normalized-test-secret';
process.env.CLIENT_URL ??= 'http://localhost:5173';
process.env.SPOTIFY_CLIENT_ID ??= 'test-client';
process.env.SPOTIFY_CLIENT_SECRET ??= 'test-secret';
process.env.SPOTIFY_REDIRECT_URI ??= 'http://127.0.0.1:5000/api/auth/spotify/callback';
const { prisma } = await import('../src/lib/prisma.js');
const { rankMatches } = await import('../src/services/matchService.js');
const { env } = await import('../src/config/env.js');
const { default: routes } = await import('../src/routes/matches.js');

function user(id: string, ids: string[] = ['shared'], range = 'short_term') {
  return { id, displayName: id, spotifyUserId: id, spotifyProfileImage: null, bio: 'bio', favoriteArtistNote: null,
    following: id === 'self' ? [{ followingId: 'other' }] : [],
    favoriteArtists: ids.map((spotifyId, i) => ({ rank: i + 1, timeRange: range,
      artist: { spotifyId, name: spotifyId, imageUrl: 'https://example.invalid/art.png' } })), favoriteTracks: [] };
}
function fixtures(t: TestContext, users: ReturnType<typeof user>[], blocks: { blockerId: string; blockedId: string }[] = []) {
  const originalUsers = prisma.user.findMany;
  const originalBlocks = prisma.userBlock.findMany;
  t.after(() => { prisma.user.findMany = originalUsers; prisma.userBlock.findMany = originalBlocks; });
  prisma.user.findMany = t.mock.fn(async () => users) as unknown as typeof originalUsers;
  prisma.userBlock.findMany = t.mock.fn(async () => blocks) as unknown as typeof originalBlocks;
}

test('live ranking excludes blocks in both directions before fitting cohort rarity', async t => {
  fixtures(t, [user('self'), user('other'), user('outgoing'), user('incoming')], [
    { blockerId: 'self', blockedId: 'outgoing' }, { blockerId: 'incoming', blockedId: 'self' }
  ]);
  const results = await rankMatches('self');
  assert.deepEqual(results.map(x => x.userId), ['other']);
  assert.equal(results[0].isFollowing, true);
  assert.equal(results[0].explanation.rarityWeighted, false);
  assert.equal(results[0].score, 100);
});

test('a blocked twentieth profile cannot activate cohort rarity', async t => {
  fixtures(t, [user('self'), ...Array.from({ length: 18 }, (_, i) => user(`other-${i}`)), user('blocked')], [
    { blockerId: 'self', blockedId: 'blocked' }
  ]);
  const results = await rankMatches('self');
  assert.equal(results.length, 18);
  assert.ok(results.every(x => !x.explanation.rarityWeighted));
});

test('twenty eligible populated profiles activate rarity without leaking cohort frequencies', async t => {
  fixtures(t, [user('self'), ...Array.from({ length: 19 }, (_, i) => user(`other-${i}`))]);
  const results = await rankMatches('self');
  assert.ok(results.every(x => x.explanation.rarityWeighted));
  assert.equal(Object.hasOwn(results[0].explanation, 'documentFrequency'), false);
  assert.equal(Object.hasOwn(results[0].explanation, 'corpusProfiles'), false);
});

test('live ranking distinguishes no-overlap zero from unavailable music data', async t => {
  fixtures(t, [user('self'), user('empty', []), user('disjoint', ['other-music'])]);
  const result = await rankMatches('self');
  assert.deepEqual(result.map(x => [x.userId, x.score]), [['disjoint', 0], ['empty', null]]);
  assert.equal(result[1].explanation.status, 'insufficient_data');
});

test('API adapter preserves actual cross-window ranks and auditable contributions', async t => {
  fixtures(t, [user('self'), user('other', ['shared'], 'long_term')]);
  const [result] = await rankMatches('self');
  assert.equal(result.score, 40);
  const item = result.explanation.sharedArtists[0];
  assert.deepEqual(item.windows, []);
  assert.deepEqual(item.yourWindows, [{ timeRange: 'short_term', rank: 1 }]);
  assert.deepEqual(item.theirWindows, [{ timeRange: 'long_term', rank: 1 }]);
  assert.equal(item.imageUrl, 'https://example.invalid/art.png');
  const contributions = [...result.explanation.sharedArtists, ...result.explanation.sharedTracks].reduce((sum, x) => sum + x.contribution, 0);
  assert.ok(Math.abs(100 * contributions - result.score!) < 1e-9);
});

test('prepared cohort comparisons are identical to direct comparisons', () => {
  const profile: MusicProfile = { artists: [{ spotifyId: 'a', name: 'A', imageUrl: null, rank: 2, timeRange: 'short_term' }], tracks: [] };
  const { profiles, model } = prepareMatchingCohort([{ userId: 'a', profile }, { userId: 'b', profile }]);
  assert.deepEqual(comparePreparedProfiles(profiles.get('a')!, profiles.get('b')!, model), compareNormalizedProfiles(profile, profile, model));
});

test('authenticated HTTP matches route returns the new JSON contract and rejects missing auth', async t => {
  fixtures(t, [user('self'), user('other')]);
  const app = express(); app.use('/api/matches', routes);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
  await new Promise<void>(resolve => server.on('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.equal((await fetch(`${origin}/api/matches`)).status, 401);
  const response = await fetch(`${origin}/api/matches`, { headers: { authorization: `Bearer ${jwt.sign({ userId: 'self' }, env.JWT_SECRET, { expiresIn: '1m' })}` } });
  assert.equal(response.status, 200);
  const body = await response.json() as { matches: Awaited<ReturnType<typeof rankMatches>> };
  assert.equal(body.matches[0].explanation.version, 'rank-rarity-jaccard-v1');
  assert.equal(body.matches[0].score, 100);
  assert.equal(body.matches[0].sharedArtists, 1);
  assert.equal(Object.hasOwn(body.matches[0].explanation, 'signals'), false);
});
