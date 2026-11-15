import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';

type Check = { description: string; expected: unknown; actual: unknown; passed: boolean };
type CaseResult = { name: string; outcome: 'Passed' | 'Failed'; checks: Check[] };

test('messaging write-limit boundaries, recovery, and user isolation', {
  skip: process.env.RUN_MESSAGING_DB_TESTS !== '1', timeout: 30_000
}, async (t) => {
  const { env } = await import('../src/config/env.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const { createConversationRoutes } = await import('../src/routes/conversations.js');
  // Run this suite through the isolated-schema runner, never against normal app data.
  const schema = new URL(process.env.DATABASE_URL!).searchParams.get('schema');
  assert.match(schema ?? '', /^connectify_msgtest_[a-f0-9]{16}$/);
  const active = await prisma.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
  assert.equal(active[0]?.schema, schema);
  const results: CaseResult[] = [];
  const fixtureIds: string[] = [];
  const servers: ReturnType<typeof createServer>[] = [];
  const startedAt = new Date().toISOString();
  let cleanup = 'Not attempted';

  async function fixture() {
    const ids = [randomUUID(), randomUUID()];
    fixtureIds.push(...ids);
    await prisma.user.createMany({ data: ids.map(id => ({
      id, email: `${id}@message-limits-test.invalid`, spotifyUserId: `limits-${id}`, displayName: 'Message limit fixture'
    })) });
    const [memberAId, memberBId] = [...ids].sort();
    const conversation = await prisma.conversation.create({ data: { memberAId, memberBId, status: 'accepted' } });
    const notifications: unknown[] = [];
    const app = express();
    app.use(express.json());
    app.use('/api/conversations', createConversationRoutes((_users, event, data) => {
      if (event === 'message:new') notifications.push(data);
    }));
    const server = createServer(app);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const tokens = ids.map(userId => jwt.sign({ userId }, env.JWT_SECRET, { expiresIn: '5m' }));
    async function send(who = 0) {
      const response = await fetch(`${origin}/api/conversations/${conversation.id}/messages`, {
        method: 'POST', headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Rate limit test message', clientMessageId: randomUUID() }),
        signal: AbortSignal.timeout(5000)
      });
      const data = await response.json() as { code?: string };
      return { status: response.status, code: data.code, retryAfter: response.headers.get('retry-after') };
    }
    return { ids, conversationId: conversation.id, notifications, send,
      count: () => prisma.message.count({ where: { conversationId: conversation.id } }),
      senderCount: (who: number) => prisma.message.count({ where: { conversationId: conversation.id, senderId: ids[who] } }) };
  }

  async function runCase(name: string, body: (context: TestContext, check: (description: string, actual: unknown, expected: unknown) => void) => Promise<void>) {
    await t.test(name, async context => {
      const result: CaseResult = { name, outcome: 'Failed', checks: [] };
      results.push(result);
      const check = (description: string, actual: unknown, expected: unknown) => {
        const passed = Object.is(actual, expected);
        result.checks.push({ description, expected, actual, passed });
        assert.deepEqual(actual, expected, description);
      };
      try {
        await body(context, check);
        result.outcome = 'Passed';
        context.diagnostic(`${result.checks.length} checks passed`);
      } finally {
        context.mock.timers.reset();
      }
    });
  }

  try {
    await runCase('exact boundary: 30 sends succeed, send 31 is blocked without saving or notifying', async (_context, check) => {
      const f = await fixture();
      for (let index = 1; index <= 30; index++) check(`Send ${index} succeeds`, (await f.send()).status, 201);
      check('Thirty messages persisted', await f.count(), 30);
      const blocked = await f.send();
      check('Send 31 is rate limited', blocked.status, 429);
      check('Blocked response identifies rate limiting', blocked.code, 'rate_limited');
      check('Retry header is 60 seconds', blocked.retryAfter, '60');
      check('Blocked send adds no database message', await f.count(), 30);
      check('Blocked send emits no new-message notification', f.notifications.length, 30);
    });

    await runCase('window recovery: still blocked at 59,999ms, allowed at 60,000ms', async (context, check) => {
      context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const f = await fixture();
      for (let index = 1; index <= 30; index++) check(`Initial send ${index} succeeds`, (await f.send()).status, 201);
      check('Window is exhausted', (await f.send()).status, 429);
      context.mock.timers.tick(59_999);
      check('Just before expiry remains blocked', (await f.send()).status, 429);
      check('Rejected attempts leave exactly 30 messages', await f.count(), 30);
      context.mock.timers.tick(1);
      check('At window expiry a send succeeds', (await f.send()).status, 201);
      check('Recovery saves exactly one new message', await f.count(), 31);
      check('Recovery emits exactly one new notification', f.notifications.length, 31);
    });

    await runCase('user isolation: limiting user A does not block user B', async (_context, check) => {
      const f = await fixture();
      for (let index = 1; index <= 30; index++) check(`User A send ${index} succeeds`, (await f.send(0)).status, 201);
      check('User A reaches the limit', (await f.send(0)).status, 429);
      check('User B can send in the same conversation', (await f.send(1)).status, 201);
      check('User B does not reset user A counter', (await f.send(0)).status, 429);
      check('User A has exactly 30 saved messages', await f.senderCount(0), 30);
      check('User B has exactly one saved message', await f.senderCount(1), 1);
      check('Total saved messages is 31', await f.count(), 31);
    });
  } finally {
    try {
      for (const server of servers) {
        server.closeAllConnections();
        if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
      await prisma.user.deleteMany({ where: { id: { in: fixtureIds } } });
      cleanup = 'Only this suite\'s fixture users and their cascading conversations/messages removed; runner removes the isolated schema.';
    } finally {
      await prisma.$disconnect();
      const reportPath = process.env.MESSAGING_LIMITS_REPORT_PATH;
      if (reportPath) {
        await mkdir(dirname(reportPath), { recursive: true });
        await writeFile(reportPath, JSON.stringify({ startedAt, finishedAt: new Date().toISOString(),
          method: 'Real authenticated HTTP requests + isolated PostgreSQL; Date mocked only for window recovery',
          humanTesters: 0, productionBehaviorChanged: false, cleanup,
          summary: { cases: results.length, passed: results.filter(result => result.outcome === 'Passed').length,
            failed: results.filter(result => result.outcome === 'Failed').length,
            checks: results.reduce((sum, result) => sum + result.checks.length, 0) }, results }, null, 2) + '\n');
      }
    }
  }
});
