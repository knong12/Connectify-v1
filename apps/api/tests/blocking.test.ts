import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import { io as connectSocket, type Socket } from 'socket.io-client';

test('blocking safety and consent', { skip: process.env.RUN_MESSAGING_DB_TESTS !== '1', timeout: 60_000 }, async t => {
  const { prisma } = await import('../src/lib/prisma.js');
  const { env } = await import('../src/config/env.js');
  const { createBlockRoutes } = await import('../src/routes/blocks.js');
  const { createConversationRoutes } = await import('../src/routes/conversations.js');
  const { default: follows } = await import('../src/routes/follows.js');
  const { rankMatches } = await import('../src/services/matchService.js');
  const { setUserBlock, lockUserPair } = await import('../src/services/blockService.js');
  const { createMessagingServer } = await import('../src/realtime/messaging.js');
  const schema = new URL(process.env.DATABASE_URL!).searchParams.get('schema');
  assert.match(schema ?? '', /^connectify_msgtest_[a-f0-9]{16}$/);
  const active = await prisma.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
  assert.equal(active[0]?.schema, schema);
  const fixtureIds: string[] = [];
  const notifications: { users: string[]; event: string; payload: unknown }[] = [];
  const app = express();
  const server = createServer(app);
  const io = createMessagingServer(server);
  const sockets: Socket[] = [];
  app.use(express.json());
  const notify = (users: string[], event: string, payload?: unknown) => {
    notifications.push({ users, event, payload });
    io.to(users.map(id => `user:${id}`)).emit(event, payload);
  };
  app.use('/api/blocks', createBlockRoutes(notify));
  app.use('/api/conversations', createConversationRoutes(notify));
  app.use('/api/follows', follows);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;

  async function fixture(status: 'accepted' | 'pending' = 'accepted') {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    fixtureIds.push(...ids);
    await prisma.user.createMany({ data: ids.map(id => ({ id, email: `${id}@blocking-test.invalid`,
      displayName: 'Blocking test user', spotifyUserId: `block-${id}` })) });
    const [memberAId, memberBId] = ids.slice(0, 2).sort();
    const conversation = await prisma.conversation.create({ data: { memberAId, memberBId, status,
      requesterId: status === 'pending' ? ids[0] : null } });
    const message = await prisma.message.create({ data: { conversationId: conversation.id, senderId: ids[0],
      body: 'Original history', clientMessageId: randomUUID() } });
    const tokens = ids.map(userId => jwt.sign({ userId }, env.JWT_SECRET, { expiresIn: '5m' }));
    async function request(who: number | null, path: string, method = 'GET', body?: unknown) {
      const response = await fetch(`${origin}/api/${path}`, { method,
        headers: { ...(who === null ? {} : { Authorization: `Bearer ${tokens[who]}` }), 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      return { status: response.status, data: await response.json() };
    }
    const send = (who: number, clientMessageId: string = randomUUID(), body = 'A new message') =>
      request(who, `conversations/${conversation.id}/messages`, 'POST', { body, clientMessageId });
    return { ids, tokens, conversation, message, request, send,
      block: (who = 0, target = 1) => request(who, `blocks/${ids[target]}`, 'POST'),
      unblock: (who = 0, target = 1) => request(who, `blocks/${ids[target]}`, 'DELETE'),
      count: () => prisma.message.count({ where: { conversationId: conversation.id } }) };
  }

  try {
    await t.test('authentication, validation, and self-block protection', async () => {
      const f = await fixture();
      assert.equal((await f.request(null, `blocks/${f.ids[1]}`, 'POST')).status, 401);
      assert.equal((await f.request(0, 'blocks/not-a-uuid', 'POST')).status, 400);
      assert.equal((await f.block(0, 0)).status, 400);
      assert.equal((await f.request(0, `blocks/${randomUUID()}`, 'POST')).status, 404);
      assert.equal(await prisma.userBlock.count({ where: { blockerId: f.ids[0] } }), 0);
    });
    await t.test('repeat block is idempotent, removes both follows, and keeps history', async () => {
      const f = await fixture();
      await prisma.follow.createMany({ data: [
        { followerId: f.ids[0], followingId: f.ids[1] }, { followerId: f.ids[1], followingId: f.ids[0] }
      ] });
      assert.equal((await f.block()).status, 200);
      assert.equal((await f.block()).status, 200);
      assert.equal(await prisma.userBlock.count({ where: { blockerId: f.ids[0], blockedId: f.ids[1] } }), 1);
      assert.equal(await prisma.follow.count({ where: { followerId: { in: f.ids }, followingId: { in: f.ids } } }), 0);
      for (const who of [0, 1]) {
        const history = await f.request(who, `conversations/${f.conversation.id}/messages`);
        assert.equal(history.status, 200);
        assert.equal(history.data.messages[0].body, 'Original history');
      }
      assert.equal(await f.count(), 1);
    });
    await t.test('blocks new sends, exact retries, and opening from both directions', async () => {
      const f = await fixture(); await f.block();
      const before = notifications.filter(entry => entry.event === 'message:new').length;
      for (const who of [0, 1]) {
        const send = await f.send(who);
        assert.equal(send.status, 403); assert.equal(send.data.code, 'contact_unavailable');
        assert.equal((await f.request(who, 'conversations', 'POST', { targetUserId: f.ids[1 - who] })).status, 403);
      }
      assert.equal((await f.send(0, f.message.clientMessageId, 'Original history')).status, 403);
      assert.equal(await f.count(), 1);
      assert.equal(notifications.filter(entry => entry.event === 'message:new').length, before);
    });
    await t.test('blocked pairs cannot follow or appear in each other matching results', async () => {
      const f = await fixture(); await f.block();
      for (const who of [0, 1]) {
        assert.equal((await f.request(who, `follows/${f.ids[1 - who]}`, 'POST')).status, 403);
        assert.equal((await rankMatches(f.ids[who])).some(row => row.userId === f.ids[1 - who]), false);
      }
      assert.equal((await f.request(2, `follows/${f.ids[0]}`, 'POST')).status, 201);
    });
    await t.test('membership privacy, blocker ownership, and neutral recipient state', async () => {
      const f = await fixture(); await f.block();
      const mine = (await f.request(0, `conversations/${f.conversation.id}`)).data.conversation;
      const theirs = (await f.request(1, `conversations/${f.conversation.id}`)).data.conversation;
      assert.equal(mine.blockedByYou, true); assert.equal(mine.canSend, false);
      assert.equal(theirs.blockedByYou, false); assert.equal(theirs.isBlocked, true); assert.equal(theirs.canSend, false);
      assert.equal((await f.request(0, 'blocks')).data.blocks[0].blocked.id, f.ids[1]);
      assert.deepEqual((await f.request(1, 'blocks')).data.blocks, []);
      assert.equal((await f.request(2, `conversations/${f.conversation.id}/messages`)).status, 404);
      await f.unblock(1, 0);
      assert.equal((await f.send(1)).status, 403);
      const inbox = await f.request(1, 'conversations');
      assert.equal(inbox.data.unreadTotal, 0);
    });
    await t.test('pending request cannot be accepted while blocked', async () => {
      const f = await fixture('pending'); await f.block(1, 0);
      assert.equal((await f.request(1, `conversations/${f.conversation.id}/request`, 'POST', { decision: 'accepted' })).status, 403);
      assert.equal((await prisma.conversation.findUniqueOrThrow({ where: { id: f.conversation.id } })).status, 'pending');
      const requests = await f.request(1, 'conversations?folder=requests');
      assert.equal(requests.data.requestTotal, 0);
      assert.equal(requests.data.conversations.some((row: { id: string }) => row.id === f.conversation.id), false);
    });
    await t.test('unblock requires fresh consent despite refollowing and preserves old history', async () => {
      const f = await fixture(); await f.block(); assert.equal((await f.unblock()).status, 200);
      assert.equal(await prisma.follow.count({ where: { followerId: { in: f.ids }, followingId: { in: f.ids } } }), 0);
      for (const who of [0, 1]) assert.equal((await f.request(who, `follows/${f.ids[1 - who]}`, 'POST')).status, 201);
      const preview = (await f.request(0, `conversations/${f.conversation.id}`)).data.conversation;
      assert.equal(preview.requiresRequest, true); assert.equal(preview.canSend, true);
      assert.equal((await f.send(0)).status, 201);
      assert.equal((await f.send(0)).status, 403);
      assert.equal((await f.send(1)).status, 403);
      assert.equal((await f.request(1, `conversations/${f.conversation.id}/request`, 'POST', { decision: 'accepted' })).status, 200);
      assert.equal((await f.send(1)).status, 201);
      assert.equal(await f.count(), 3);
      assert.equal((await f.request(0, `conversations/${f.conversation.id}/messages`)).data.messages[0].body, 'Original history');
    });
    await t.test('each user owns their block and repeated unblock cannot reset consent', async () => {
      const f = await fixture(); await f.block(); await f.block(1, 0); await f.unblock();
      assert.equal((await f.send(0)).status, 403);
      await f.unblock(1, 0);
      assert.equal((await f.send(1)).status, 201);
      await f.unblock(1, 0);
      assert.equal((await f.send(1)).status, 403);
      assert.equal(await f.count(), 2);
    });
    await t.test('block can precede any conversation and prevents its creation', async () => {
      const f = await fixture();
      await f.block(0, 2);
      assert.equal((await f.request(2, 'conversations', 'POST', { targetUserId: f.ids[0] })).status, 403);
      const [memberAId, memberBId] = [f.ids[0], f.ids[2]].sort();
      assert.equal(await prisma.conversation.count({ where: { memberAId, memberBId } }), 0);
      await f.unblock(0, 2);
      assert.equal((await f.request(2, 'conversations', 'POST', { targetUserId: f.ids[0] })).status, 201);
    });
    await t.test('a queued send waits for a committed block and is rejected', async () => {
      const f = await fixture();
      let release!: () => void;
      let ready!: () => void;
      const barrier = new Promise<void>(resolve => { release = resolve; });
      const locked = new Promise<void>(resolve => { ready = resolve; });
      const blocker = prisma.$transaction(async tx => {
        await lockUserPair(tx, f.ids[0], f.ids[1]);
        await tx.userBlock.create({ data: { blockerId: f.ids[0], blockedId: f.ids[1] } });
        ready(); await barrier;
      });
      await locked;
      const sending = f.send(1);
      const key = f.ids.slice(0, 2).sort().join(':');
      let waiting = false;
      try {
        const deadline = Date.now() + 2000;
        while (!waiting && Date.now() < deadline) {
          const rows = await prisma.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (
            SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
            AND classid = ((hashtextextended(${key}, 0) >> 32) & 4294967295)::oid
            AND objid = (hashtextextended(${key}, 0) & 4294967295)::oid
          ) AS waiting`;
          waiting = rows[0].waiting;
          if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
        }
      } finally { release(); await blocker; }
      assert.equal(waiting, true, 'The send must actually wait on the same user-pair lock');
      assert.equal((await sending).status, 403);
      assert.equal(await f.count(), 1);
      assert.equal((await setUserBlock(f.ids[0], f.ids[1], true)).blockedByYou, true);
    });
    await t.test('simultaneous follow and block leave no follow connection', async () => {
      const f = await fixture();
      const results = await Promise.all([f.request(1, `follows/${f.ids[0]}`, 'POST'), f.block()]);
      assert.ok([201, 403].includes(results[0].status)); assert.equal(results[1].status, 200);
      assert.equal(await prisma.follow.count({ where: { followerId: f.ids[1], followingId: f.ids[0] } }), 0);
      assert.equal((await f.send(1)).status, 403);
    });
    await t.test('real-time permission refresh reaches both participants but not an outsider', async () => {
      const f = await fixture();
      for (const token of f.tokens) {
        const socket = connectSocket(origin, { auth: { token }, transports: ['websocket'], reconnection: false });
        sockets.push(socket);
        await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
      }
      const pair = sockets.slice(-3);
      const received: unknown[][] = [[], [], []];
      pair.forEach((socket, index) => socket.on('inbox:changed', payload => received[index].push(payload)));
      assert.equal((await f.block()).status, 200);
      const deadline = Date.now() + 2000;
      while (received[0].length + received[1].length < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      await new Promise(resolve => setTimeout(resolve, 50));
      const expected = { conversationId: f.conversation.id, permissionsChanged: true };
      assert.deepEqual(received, [[expected], [expected], []]);
      pair.forEach(socket => socket.disconnect());
    });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await new Promise<void>(resolve => io.close(() => resolve()));
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await prisma.user.deleteMany({ where: { id: { in: fixtureIds } } });
    await prisma.$disconnect();
  }
});
