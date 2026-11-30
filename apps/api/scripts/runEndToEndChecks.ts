import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import dotenv from 'dotenv';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import react from '@vitejs/plugin-react';
import { getBuildInfo } from '../../../scripts/build-info.mjs';
import { resolveMaterialsOutput } from '../../../scripts/materials-paths.mjs';

type Check = { description: string; expected: unknown; actual: unknown; passed: boolean };
type Result = { feature: string; outcome: 'Passed' | 'Failed' | 'Blocked'; checks: Check[]; durationMs: number; error?: string };
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const output = resolveMaterialsOutput(root, process.argv[2], `outputs/end-to-end-${Date.now()}`);
const settings = dotenv.parse(await readFile(resolve(root, 'apps/api/.env')));
const sourceUrl = process.env.TEST_DATABASE_URL ?? settings.DATABASE_URL;
if (!sourceUrl) throw new Error('A local TEST_DATABASE_URL or apps/api/.env DATABASE_URL is required.');
const url = new URL(sourceUrl);
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) throw new Error('Only local PostgreSQL is allowed.');
const schema = `connectify_e2e_${randomBytes(8).toString('hex')}`;
url.searchParams.set('schema', schema);
Object.assign(process.env, { DATABASE_URL: url.toString(), JWT_SECRET: randomBytes(32).toString('hex'),
  SPOTIFY_CLIENT_ID: 'e2e-no-real-spotify', SPOTIFY_CLIENT_SECRET: 'e2e-no-real-spotify', VITE_API_URL: '' });
if (!process.env.E2E_NODE_MODULES) throw new Error('Set E2E_NODE_MODULES to a directory containing Playwright.');
const { chromium } = createRequire(resolve(process.env.E2E_NODE_MODULES, 'package.json'))('playwright');
await mkdir(output, { recursive: true });
const buildInfo = await getBuildInfo();
const startedAt = new Date().toISOString();
await writeFile(resolve(output, 'run-info.json'), JSON.stringify({ schema, startedAt, buildInfo }, null, 2));
const results: Result[] = [];
const browserErrors: string[] = [];
const http: { method: string; path: string; status: number }[] = [];
const externalCalls: { method: string; path: string }[] = [];
const realFetch = globalThis.fetch;
let prisma: any, server: any, io: any, vite: any, browser: any;
let cleanup = 'Not attempted';
let setupError = '';
let migrated = false;
let aliceId = '', bobId = '';
let alice: any, bob: any, contextA: any;
let webOrigin = '';
let playlistCreates = 0;
let playlistUris: string[] = [];
let playlistOwner = '';
let playlistName = '';
const playlistId = '1111111111111111111199';
const spotifyId = (who: string) => `${schema}-${who}`;
const tokenFor = (who: string) => `e2e-access-${who}`;
const safe = (error: unknown) => String(error instanceof Error ? error.message : error)
  .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[database URL redacted]')
  .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT redacted]').slice(0, 2500);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate: () => Promise<boolean>, description: string) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) { if (await predicate()) return; await sleep(50); }
  throw new Error(`Timed out: ${description}`);
}
async function run(feature: string, action: (check: (description: string, actual: unknown, expected: unknown) => void) => Promise<void>) {
  const result: Result = { feature, outcome: 'Failed', checks: [], durationMs: 0 };
  results.push(result);
  const start = Date.now();
  const check = (description: string, actual: unknown, expected: unknown) => {
    const passed = JSON.stringify(actual) === JSON.stringify(expected);
    result.checks.push({ description, expected, actual, passed });
    assert.deepEqual(actual, expected, description);
  };
  try { await action(check); result.outcome = 'Passed'; }
  catch (error) { result.error = safe(error); process.exitCode = 1; }
  result.durationMs = Date.now() - start;
  await writeFile(resolve(output, 'progress.json'), JSON.stringify({ schema, results }, null, 2));
  console.log(`${feature}: ${result.outcome} (${result.checks.length} checks)${result.error ? `: ${result.error}` : ''}`);
}

try {
  migrated = true;
  const migration = spawnSync(process.execPath, [resolve(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy',
    '--schema', resolve(root, 'apps/api/prisma/schema.prisma')], { cwd: root, env: process.env, encoding: 'utf8', timeout: 60_000 });
  if (migration.status !== 0) throw new Error(`Isolated migration failed: ${safe(migration.stderr || migration.error)}`);
  const app = express(); app.use(express.json());
  server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const apiOrigin = `http://127.0.0.1:${server.address().port}`;
  vite = await createViteServer({ root: resolve(root, 'apps/web'), configFile: false, envFile: false,
    plugins: [react()], define: { 'import.meta.env.VITE_API_URL': JSON.stringify('') },
    server: { host: '127.0.0.1', port: 0, strictPort: false, proxy: {
      '/api': { target: apiOrigin }, '/socket.io': { target: apiOrigin, ws: true }
    } } });
  await vite.listen();
  webOrigin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  process.env.CLIENT_URL = webOrigin;
  process.env.SPOTIFY_REDIRECT_URI = `${webOrigin}/api/auth/spotify/callback`;
  ({ prisma } = await import('../src/lib/prisma.js'));
  const active = await prisma.$queryRawUnsafe('SELECT current_schema() AS schema');
  assert.equal(active[0].schema, schema);

  // Only the external Spotify boundary is simulated. Local HTTP and PostgreSQL remain real.
  globalThis.fetch = async (input, options) => {
    const address = new URL(String(input));
    if (['127.0.0.1', 'localhost'].includes(address.hostname)) return realFetch(input, options);
    if (!['accounts.spotify.com', 'api.spotify.com'].includes(address.hostname)) throw new Error('Unexpected external destination');
    const method = options?.method ?? 'GET';
    externalCalls.push({ method, path: address.pathname });
    if (address.pathname === '/api/token') {
      const who = new URLSearchParams(String(options?.body)).get('code');
      assert.ok(who === 'alice' || who === 'bob');
      return Response.json({ access_token: tokenFor(who), refresh_token: `e2e-refresh-${who}`, token_type: 'Bearer',
        expires_in: 3600, scope: 'user-top-read user-read-email playlist-modify-public' });
    }
    const bearer = new Headers(options?.headers).get('authorization');
    const who = bearer === `Bearer ${tokenFor('alice')}` ? 'alice' : bearer === `Bearer ${tokenFor('bob')}` ? 'bob' : '';
    assert.ok(who, 'Only fake fixture credentials reach simulated Spotify');
    if (address.pathname === '/v1/me') return Response.json({ id: spotifyId(who), display_name: `E2E ${who === 'alice' ? 'Alice' : 'Bob'}`,
      email: `${who}@${schema}.invalid`, images: [] });
    if (address.pathname === '/v1/me/top/artists') return Response.json({ items: [
      { id: 'shared-e2e-artist', name: 'Shared E2E Artist', images: [] }
    ] });
    if (address.pathname === '/v1/me/top/tracks') return Response.json({ items: [1, who === 'alice' ? 2 : 3].map(n => ({
      id: String(n).padStart(22, '0'), name: `E2E Track ${n}`, artists: [{ name: `E2E Artist ${n}` }], album: { name: 'E2E Album', images: [] }, preview_url: null
    })) });
    if (address.pathname === '/v1/me/playlists' && method === 'POST') {
      const body = JSON.parse(String(options?.body)); assert.equal(body.public, true); assert.equal(body.collaborative, false);
      playlistCreates++; playlistOwner = spotifyId(who); playlistName = body.name;
      return Response.json({ id: playlistId });
    }
    if (address.pathname === `/v1/playlists/${playlistId}`) return Response.json({ id: playlistId,
      public: true, collaborative: false, owner: { id: playlistOwner } });
    if (address.pathname === `/v1/playlists/${playlistId}/items`) {
      if (method === 'PUT') { playlistUris = JSON.parse(String(options?.body)).uris; return Response.json({ snapshot_id: 'e2e-snapshot' }); }
      return Response.json({ items: playlistUris.map(uri => ({ item: { uri } })), next: null });
    }
    throw new Error(`Unhandled simulated Spotify request: ${method} ${address.pathname}`);
  };
  const { createMessagingServer } = await import('../src/realtime/messaging.js');
  const { createConversationRoutes } = await import('../src/routes/conversations.js');
  const { createBlockRoutes } = await import('../src/routes/blocks.js');
  io = createMessagingServer(server);
  const notify = (ids: string[], event: string, payload?: unknown) => io.to(ids.map(id => `user:${id}`)).emit(event, payload);
  app.use('/api/auth', (await import('../src/routes/auth.js')).default);
  app.use('/api/me', (await import('../src/routes/me.js')).default);
  app.use('/api/users', (await import('../src/routes/users.js')).default);
  app.use('/api/follows', (await import('../src/routes/follows.js')).default);
  app.use('/api/matches', (await import('../src/routes/matches.js')).default);
  app.use('/api/mixes', (await import('../src/routes/mixes.js')).default);
  app.use('/api/conversations', createConversationRoutes(notify));
  app.use('/api/blocks', createBlockRoutes(notify));
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  contextA = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const contextB = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  async function login(context: any, who: string) {
    // Fail closed: no browser request is allowed to contact a real external service.
    await context.route('**/*', async (route: any) => {
      const target = new URL(route.request().url());
      if (target.origin === webOrigin && target.pathname === '/api/auth/spotify') {
        // Inspect the real authorization redirect before the browser can follow it externally.
        const response = await route.fetch({ maxRedirects: 0 });
        assert.equal(response.status(), 302);
        const authorization = new URL(response.headers().location);
        assert.equal(authorization.origin, 'https://accounts.spotify.com');
        assert.equal(authorization.searchParams.get('client_id'), 'e2e-no-real-spotify');
        const callback = `${webOrigin}/api/auth/spotify/callback?code=${who}&state=${authorization.searchParams.get('state')}`;
        const headers = { ...response.headers(), 'content-type': 'text/html' };
        delete headers.location; delete headers['content-length'];
        return route.fulfill({ status: 200, headers, body: `<script>location.replace(${JSON.stringify(callback)})</script>` });
      }
      if (target.origin === webOrigin) return route.continue();
      return route.abort();
    });
    const page = await context.newPage(); page.setDefaultTimeout(12_000);
    page.on('pageerror', (error: Error) => browserErrors.push(safe(error)));
    page.on('response', (response: any) => {
      const path = new URL(response.url()).pathname;
      if (path.startsWith('/api/')) http.push({ method: response.request().method(), path, status: response.status() });
    });
    await page.goto(webOrigin);
    await page.getByRole('link', { name: 'Continue with Spotify' }).click();
    try { await page.waitForURL(`${webOrigin}/profile`); }
    catch { throw new Error(`Login did not reach profile; final path: ${new URL(page.url()).origin}${new URL(page.url()).pathname}; page: ${(await page.locator('body').innerText()).slice(0, 500)}`); }
    await page.getByRole('heading', { name: `E2E ${who === 'alice' ? 'Alice' : 'Bob'}`, exact: true }).waitFor();
    return page;
  }

  await run('1. Spotify login and profile synchronization (simulated Spotify)', async check => {
    alice = await login(contextA, 'alice'); bob = await login(contextB, 'bob');
    const a = await prisma.user.findUniqueOrThrow({ where: { spotifyUserId: spotifyId('alice') } });
    const b = await prisma.user.findUniqueOrThrow({ where: { spotifyUserId: spotifyId('bob') } });
    aliceId = a.id; bobId = b.id;
    check('Two login identities persisted', await prisma.user.count(), 2);
    check('App JWT present after callback', !!await alice.evaluate(() => localStorage.getItem('connectify_app_token')), true);
    check('Callback token removed from address bar', new URL(alice.url()).search, '');
    check('Spotify identity connected', a.spotifyConnected, true);
    check('Artist rows synchronized across three windows', await prisma.userFavoriteArtist.count({ where: { userId: aliceId } }), 3);
    check('Track rows synchronized across three windows', await prisma.userFavoriteTrack.count({ where: { userId: aliceId } }), 6);
    await alice.reload(); await alice.getByRole('button', { name: 'Log out' }).waitFor();
    check('Session survives page refresh', await alice.getByRole('button', { name: 'Log out' }).isVisible(), true);
    await alice.screenshot({ path: resolve(output, '01-login.png'), fullPage: true });
  });
  if (!aliceId || !bobId) throw new Error('Login prerequisite failed; remaining workflows cannot run.');
  await run('2. Edit profile and verify persistence', async check => {
    await alice.goto(`${webOrigin}/profile/edit`);
    await alice.getByRole('textbox', { name: /Short bio/ }).fill('End-to-end verified profile bio.');
    await alice.getByRole('textbox', { name: /Favorite artist highlight/ }).fill('E2E favorite artist');
    await alice.getByRole('textbox', { name: /Music prompt/ }).fill('Music connects people.');
    await alice.getByRole('button', { name: 'Save changes', exact: true }).click();
    await alice.getByText('Profile changes saved.', { exact: true }).waitFor();
    const saved = await prisma.user.findUniqueOrThrow({ where: { id: aliceId } });
    check('Bio saved in PostgreSQL', saved.bio, 'End-to-end verified profile bio.');
    check('Artist note saved in PostgreSQL', saved.favoriteArtistNote, 'E2E favorite artist');
    check('Music prompt saved in PostgreSQL', saved.musicPrompt, 'Music connects people.');
    await alice.reload(); await alice.getByText(saved.bio, { exact: true }).waitFor();
    check('Edited bio survives page refresh', await alice.getByText(saved.bio, { exact: true }).isVisible(), true);
    await alice.screenshot({ path: resolve(output, '02-profile.png'), fullPage: true });
  });
  await run('3. Follow and unfollow from another profile', async check => {
    await alice.goto(`${webOrigin}/profile/${bobId}`);
    await alice.getByRole('button', { name: 'Follow E2E Bob', exact: true }).click();
    await alice.getByRole('button', { name: 'Unfollow E2E Bob', exact: true }).waitFor();
    check('Exactly one follow row saved', await prisma.follow.count({ where: { followerId: aliceId, followingId: bobId } }), 1);
    await alice.reload(); await alice.getByRole('button', { name: 'Unfollow E2E Bob', exact: true }).waitFor();
    check('Following state survives refresh', await alice.getByRole('button', { name: 'Unfollow E2E Bob', exact: true }).isVisible(), true);
    await alice.getByRole('button', { name: 'Unfollow E2E Bob', exact: true }).click();
    await alice.getByRole('button', { name: 'Follow E2E Bob', exact: true }).waitFor();
    check('Follow row removed', await prisma.follow.count({ where: { followerId: aliceId, followingId: bobId } }), 0);
    await alice.screenshot({ path: resolve(output, '03-follow.png'), fullPage: true });
  });
  await run('3b. Normalized matching API and responsive shared-music cards', async check => {
    await alice.goto(`${webOrigin}/matches`);
    const card = alice.getByRole('article', { name: 'Music connection with E2E Bob' });
    await card.waitFor();
    const matches = await alice.evaluate(async () => {
      const response = await fetch('/api/matches', { headers: { authorization: `Bearer ${localStorage.getItem('connectify_app_token')}` } });
      if (!response.ok) throw new Error('Matches API failed');
      return response.json();
    });
    const match = matches.matches.find((item: any) => item.userId === bobId);
    check('Matching API uses normalized scorer', match.explanation.version, 'rank-rarity-jaccard-v1');
    check('Sparse fixture score is finite and normalized', Number.isFinite(match.score) && match.score > 0 && match.score <= 100, true);
    check('Small cohort does not enable rarity weighting', match.explanation.rarityWeighted, false);
    check('Old point-based explanation is absent', Object.hasOwn(match.explanation, 'signals'), false);
    check('Sparse evidence warning renders', await card.getByText(/Limited shared listening evidence/).isVisible(), true);
    await card.locator('summary').click();
    check('Shared artist explanation renders', await card.getByRole('link', { name: /Shared E2E Artist/ }).isVisible(), true);
    await alice.screenshot({ path: resolve(output, '03b-normalized-matches-desktop.png'), fullPage: true });
    const originalViewport = alice.viewportSize();
    await alice.setViewportSize({ width: 390, height: 844 });
    check('Mobile matching page has no document overflow', await alice.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    check('Message action remains available on mobile', await card.getByRole('button', { name: 'Message', exact: true }).isVisible(), true);
    await alice.screenshot({ path: resolve(output, '03b-normalized-matches-mobile.png'), fullPage: true });
    await alice.setViewportSize(originalViewport);
  });
  await run('4. Message request, acceptance, live reply, blocking, and fresh consent', async check => {
    await alice.goto(`${webOrigin}/profile/${bobId}`);
    await alice.getByRole('button', { name: 'Message', exact: true }).click();
    await alice.waitForURL(/\/messages\//);
    const conversationId = new URL(alice.url()).pathname.split('/').pop();
    await alice.getByRole('textbox').fill('E2E introduction');
    await alice.getByRole('button', { name: 'Send request', exact: true }).click();
    await waitFor(async () => await prisma.message.count({ where: { conversationId } }) === 1, 'introduction persisted');
    check('One introduction saved', await prisma.message.count({ where: { conversationId } }), 1);
    await waitFor(() => alice.getByRole('textbox').isDisabled(), 'pending sender composer disabled');
    check('Second introduction disabled', await alice.getByRole('textbox').isDisabled(), true);
    await bob.goto(`${webOrigin}/messages`);
    await bob.getByRole('button', { name: /^Requests/ }).click();
    await bob.getByRole('link').filter({ hasText: 'E2E Alice' }).click();
    await bob.getByRole('button', { name: 'Accept', exact: true }).waitFor();
    check('Decline action is absent', await bob.getByRole('button', { name: /Decline|Reject|Deny/i }).count(), 0);
    await bob.goto(`${webOrigin}/`);
    await bob.goto(`${webOrigin}/messages/${conversationId}`);
    await bob.getByRole('button', { name: 'Accept', exact: true }).waitFor();
    await bob.reload(); await bob.getByRole('button', { name: 'Accept', exact: true }).waitFor();
    check('Unanswered request remains pending after leaving and refresh', (await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } })).status, 'pending');
    check('Original introduction is still the only saved message', await prisma.message.count({ where: { conversationId } }), 1);
    check('Recipient can still accept later', await bob.getByRole('button', { name: 'Accept', exact: true }).isEnabled(), true);
    await bob.screenshot({ path: resolve(output, '04-accept-only-request.png'), fullPage: true });
    await bob.getByRole('button', { name: 'Accept', exact: true }).click();
    await waitFor(async () => (await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } })).status === 'accepted', 'request accepted');
    check('Accepted status stored', (await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } })).status, 'accepted');
    await waitFor(async () => await bob.getByRole('button', { name: 'Inbox', exact: true }).getAttribute('aria-pressed') === 'true', 'accepted request moved into Inbox');
    check('Recipient moved to Inbox', await bob.getByRole('button', { name: 'Inbox', exact: true }).getAttribute('aria-pressed'), 'true');
    await bob.getByRole('textbox').fill('E2E live reply'); await bob.getByRole('button', { name: 'Send', exact: true }).click();
    await alice.locator('.chat-message-list').getByText('E2E live reply', { exact: true }).waitFor();
    check('Reply delivered without sender refresh', await alice.locator('.chat-message-list').getByText('E2E live reply', { exact: true }).isVisible(), true);
    check('Exactly two messages persisted', await prisma.message.count({ where: { conversationId } }), 2);
    await alice.getByLabel('Conversation options', { exact: true }).click();
    await alice.getByRole('button', { name: 'Block user', exact: true }).click();
    await alice.getByRole('dialog').getByRole('button', { name: 'Block', exact: true }).click();
    await alice.getByText('You blocked this user', { exact: true }).waitFor();
    await bob.getByText('Messaging unavailable', { exact: true }).waitFor();
    check('Recipient composer disabled after live block', await bob.getByRole('textbox').isDisabled(), true);
    check('One block row saved', await prisma.userBlock.count(), 1);
    const token = await bob.evaluate(() => localStorage.getItem('connectify_app_token'));
    const denied = await realFetch(`${apiOrigin}/api/conversations/${conversationId}/messages`, { method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Must not save', clientMessageId: crypto.randomUUID() }) });
    check('Direct API send blocked independently of UI', denied.status, 403);
    check('Blocked send did not add history', await prisma.message.count({ where: { conversationId } }), 2);
    await alice.screenshot({ path: resolve(output, '04-messaging-blocked.png'), fullPage: true });
    await alice.getByLabel('Conversation options', { exact: true }).click();
    await alice.getByRole('button', { name: 'Unblock user', exact: true }).click();
    await alice.getByRole('dialog').getByRole('button', { name: 'Unblock', exact: true }).click();
    await alice.getByText('Send one introduction with your request.', { exact: true }).waitFor();
    check('Unblock removes the block', await prisma.userBlock.count(), 0);
    check('Unblock does not restore accepted status', (await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } })).status, 'mutual');
    check('Unblock requires fresh consent', (await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } })).consentRequired, true);
    await alice.getByRole('textbox').fill('E2E fresh request'); await alice.getByRole('button', { name: 'Send request', exact: true }).click();
    await bob.getByRole('button', { name: 'Accept', exact: true }).waitFor();
    check('Recipient sees a new Accept action', await bob.getByRole('button', { name: 'Accept', exact: true }).isVisible(), true);
    await bob.getByRole('button', { name: 'Accept', exact: true }).click();
    await waitFor(async () => (await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } })).status === 'accepted', 'fresh consent accepted');
    check('History retained after fresh acceptance', await prisma.message.count({ where: { conversationId } }), 3);
  });
  await run('5. Joint playlist preview, save, verification, and refresh recovery (simulated Spotify)', async check => {
    await alice.goto(`${webOrigin}/mix/${bobId}`);
    await alice.getByRole('textbox', { name: 'Playlist name', exact: true }).fill('E2E Joint Playlist');
    check('Three unique preview tracks rendered', await alice.locator('.mix-tracks > li').count(), 3);
    await alice.getByRole('button', { name: 'Save to Spotify', exact: true }).click();
    await alice.getByText('Saved as a public Spotify playlist.', { exact: true }).waitFor();
    const row = await prisma.mixSave.findFirstOrThrow({ where: { ownerId: aliceId } });
    check('Durable save marked saved', row.status, 'saved');
    check('Playlist ID persisted', row.spotifyPlaylistId, playlistId);
    check('Selected playlist name preserved', playlistName, 'E2E Joint Playlist');
    check('Playlist created once at simulated boundary', playlistCreates, 1);
    check('Exact selected track order verified', playlistUris, row.trackIds.map((id: string) => `spotify:track:${id}`));
    check('Playlist belongs to the authenticated owner', playlistOwner, spotifyId('alice'));
    await alice.reload(); await alice.getByText('Saved as a public Spotify playlist.', { exact: true }).waitFor();
    check('Refresh did not create another playlist', playlistCreates, 1);
    check('One durable mix record remains', await prisma.mixSave.count({ where: { ownerId: aliceId } }), 1);
    check('Rendered playlist URL matches saved ID', await alice.getByRole('link', { name: 'Open playlist' }).getAttribute('href'), `https://open.spotify.com/playlist/${playlistId}`);
    check('No browser JavaScript exceptions across all workflows', browserErrors, []);
    await alice.screenshot({ path: resolve(output, '05-playlist.png'), fullPage: true });
  });
} catch (error) {
  setupError = safe(error); process.exitCode = 1;
  console.error(setupError);
} finally {
  await browser?.close();
  await vite?.close();
  if (io) await new Promise<void>(resolve => io.close(() => resolve()));
  if (server?.listening) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  globalThis.fetch = realFetch;
  if (migrated) {
    try {
      if (!prisma) ({ prisma } = await import('../src/lib/prisma.js'));
      assert.match(schema, /^connectify_e2e_[a-f0-9]{16}$/);
      assert.equal(new URL(process.env.DATABASE_URL!).searchParams.get('schema'), schema);
      const active = await prisma.$queryRawUnsafe('SELECT current_schema() AS schema');
      assert.equal(active[0].schema, schema);
      await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      cleanup = 'Isolated schema and all fixtures removed; browser and temporary servers closed.';
    } catch (error) { cleanup = `Cleanup failed: ${safe(error)}`; process.exitCode = 1; }
  }
  await prisma?.$disconnect();
  const names = ['1. Spotify login', '2. Edit profile', '3. Follow and unfollow', '3b. Normalized matching', '4. Messaging', '5. Joint playlist'];
  while (results.length < names.length) results.push({ feature: names[results.length], outcome: 'Blocked', checks: [], durationMs: 0, error: setupError });
  const report = { startedAt, finishedAt: new Date().toISOString(), buildInfo,
    sourceChangedDuringRun: (await getBuildInfo()).sourceFingerprint !== buildInfo.sourceFingerprint,
    method: 'Real Chrome UI -> Vite -> real Express routes -> isolated PostgreSQL; real Socket.IO; only Spotify simulated',
    liveSpotifyVerified: false, realPlaylistsCreated: 0, humanTesters: 0,
    limitations: ['No real Spotify account authorization or production quota was exercised.', 'No real playlist was created; verify one authorized live save separately.', 'Desktop browser workflows plus one mobile matching layout; not a full accessibility or load test.'],
    cleanup, setupError, summary: { workflows: results.length, passed: results.filter(r => r.outcome === 'Passed').length,
      failed: results.filter(r => r.outcome === 'Failed').length, blocked: results.filter(r => r.outcome === 'Blocked').length,
      checks: results.reduce((sum, r) => sum + r.checks.length, 0) }, results, http, externalCalls, browserErrors };
  await writeFile(resolve(output, 'results.json'), JSON.stringify(report, null, 2));
  const escape = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connectify workflow checks</title>
  <style>body{font:16px/1.55 system-ui;max-width:1050px;margin:40px auto;padding:0 24px;color:#202820}h1{font-size:28px}table{border-collapse:collapse;width:100%;margin:18px 0}td,th{padding:10px;border:1px solid #ccd4ce;text-align:left}th{background:#edf2ef}code{overflow-wrap:anywhere}img{max-width:100%;border:1px solid #ddd}summary{cursor:pointer;font-weight:600}.Passed{color:#166533}.Failed,.Blocked{color:#a12328}</style>
  <h1>Connectify workflow checks</h1><p>${escape(report.method)}</p><p><strong>${report.summary.passed}/${report.summary.workflows} passed; ${report.summary.checks} recorded checks.</strong> Run: ${escape(report.startedAt)} (UTC). Source: <code>${escape(buildInfo.label)}</code>.</p>
  <p><strong>Spotify is simulated.</strong> These results do not prove real Spotify login or real playlist creation. No human study or real account changes occurred.</p>
  <table><tr><th>Workflow</th><th>Result</th><th>Checks</th></tr>${results.map(r => `<tr><td>${escape(r.feature)}</td><td class="${r.outcome}">${r.outcome}</td><td>${r.checks.length}</td></tr>`).join('')}</table>
  ${results.map(r => `<details open><summary>${escape(r.feature)}</summary>${r.error ? `<p>${escape(r.error)}</p>` : ''}<table><tr><th>Measurement</th><th>Expected</th><th>Actual</th><th>Result</th></tr>${r.checks.map(c => `<tr><td>${escape(c.description)}</td><td>${escape(JSON.stringify(c.expected))}</td><td>${escape(JSON.stringify(c.actual))}</td><td>${c.passed ? 'Pass' : 'Fail'}</td></tr>`).join('')}</table></details>`).join('')}
  <h2>Evidence</h2><p><a href="results.json">Machine-readable expected and actual results</a></p><p>Screenshots use synthetic users and simulated Spotify data.</p><ul>${['01-login.png', '02-profile.png', '03-follow.png', '03b-normalized-matches-desktop.png', '03b-normalized-matches-mobile.png', '04-messaging-blocked.png', '05-playlist.png'].map(name => `<li><a href="${name}">${name}</a></li>`).join('')}</ul>
  <h2>Cleanup</h2><p>${escape(cleanup)}</p><h2>Still needs a live check</h2><p>Sign in with an approved Spotify account and verify a deliberately authorized public playlist in Spotify. Do not report those external steps as passed from this run.</p></html>`;
  await writeFile(resolve(output, 'Results.html'), html);
  console.log(JSON.stringify({ ...report.summary, cleanup, liveSpotifyVerified: false }));
}
