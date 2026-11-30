import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('accept-only request migration and service guard', { skip: process.env.RUN_MESSAGING_DB_TESTS !== '1' }, async t => {
  const { prisma } = await import('../src/lib/prisma.js');
  const { respondToRequest } = await import('../src/services/messageService.js');
  const schema = new URL(process.env.DATABASE_URL!).searchParams.get('schema');
  assert.match(schema ?? '', /^connectify_msgtest_[a-f0-9]{16}$/);
  const active = await prisma.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
  assert.equal(active[0].schema, schema);
  const ids = Array.from({ length: 8 }, () => randomUUID());
  const sql = await readFile(new URL('../prisma/migrations/20261122000000_accept_only_message_requests/migration.sql', import.meta.url), 'utf8');
  try {
    await prisma.user.createMany({ data: ids.map(id => ({ id, displayName: 'Accept-only migration fixture',
      email: `${id}@accept-only.invalid`, spotifyUserId: `accept-only-${id}` })) });
    const pair = (a: number, b: number) => {
      const [memberAId, memberBId] = [ids[a], ids[b]].sort(); return { memberAId, memberBId };
    };
    const legacy = await prisma.conversation.create({ data: { ...pair(0, 1), status: 'declined', requesterId: ids[0],
      messages: { create: { senderId: ids[0], body: 'Preserved introduction', clientMessageId: randomUUID() } } } });
    const blocked = await prisma.conversation.create({ data: { ...pair(2, 3), status: 'declined', requesterId: ids[2] } });
    await prisma.userBlock.create({ data: { blockerId: ids[3], blockedId: ids[2] } });
    const reversed = await prisma.conversation.create({ data: { ...pair(4, 5), status: 'declined', requesterId: ids[5],
      messages: { create: { senderId: ids[5], body: 'Preserve requester independently of sorted pair order', clientMessageId: randomUUID() } } } });
    const empty = await prisma.conversation.create({ data: { ...pair(6, 7), status: 'declined', requesterId: ids[7] } });

    await t.test('restores declined requests to pending without deleting history or blocks', async () => {
      await prisma.$executeRawUnsafe(sql);
      const restored = await prisma.conversation.findUniqueOrThrow({ where: { id: legacy.id } });
      assert.equal(restored.status, 'pending'); assert.equal(restored.requesterId, ids[0]);
      assert.equal(restored.consentRequired, true); assert.equal(restored.requestBaselineId, legacy.requestBaselineId);
      assert.equal(await prisma.message.count({ where: { conversationId: legacy.id } }), 1);
      assert.equal((await prisma.conversation.findUniqueOrThrow({ where: { id: blocked.id } })).status, 'pending');
      assert.equal(await prisma.userBlock.count({ where: { blockerId: ids[3], blockedId: ids[2] } }), 1);
      await assert.rejects(respondToRequest(ids[3], blocked.id, 'accepted'), { code: 'contact_unavailable', status: 403 });
    });
    await t.test('preserves original requester independently of pair ordering or empty history', async () => {
      assert.equal((await prisma.conversation.findUniqueOrThrow({ where: { id: reversed.id } })).requesterId, ids[5]);
      assert.equal((await prisma.conversation.findUniqueOrThrow({ where: { id: empty.id } })).requesterId, ids[7]);
      assert.equal(await prisma.message.count({ where: { conversationId: reversed.id } }), 1);
    });
    await t.test('migration is repeatable and does not undo later acceptance', async () => {
      assert.equal((await respondToRequest(ids[1], legacy.id, 'accepted')).conversation.status, 'accepted');
      const before = await prisma.conversation.findUniqueOrThrow({ where: { id: legacy.id } });
      await prisma.$executeRawUnsafe(sql);
      const after = await prisma.conversation.findUniqueOrThrow({ where: { id: legacy.id } });
      assert.equal(after.status, 'accepted'); assert.equal(after.updatedAt.toISOString(), before.updatedAt.toISOString());
      assert.equal((await prisma.conversation.findUniqueOrThrow({ where: { id: reversed.id } })).status, 'pending');
    });
    await t.test('direct service calls cannot create a declined state', async () => {
      await assert.rejects(respondToRequest(ids[1], legacy.id, 'declined' as 'accepted'), { code: 'accept_only', status: 400 });
      assert.equal((await prisma.conversation.findUniqueOrThrow({ where: { id: legacy.id } })).status, 'accepted');
    });
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  }
});
