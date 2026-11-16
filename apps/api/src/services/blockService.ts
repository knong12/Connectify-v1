import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

export class BlockingError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function lockUserPair(tx: Prisma.TransactionClient, first: string, second: string) {
  // All relationship writes use this lock, including when no conversation exists yet.
  const key = [...[first, second]].sort().join(':');
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}

export async function getBlockState(userId: string, otherId: string, db: Pick<Prisma.TransactionClient, 'userBlock'> = prisma) {
  const rows = await db.userBlock.findMany({ where: { OR: [
    { blockerId: userId, blockedId: otherId }, { blockerId: otherId, blockedId: userId }
  ] } });
  return { isBlocked: rows.length > 0, blockedByYou: rows.some(row => row.blockerId === userId) };
}

export async function assertContactAllowed(userId: string, otherId: string, db: Pick<Prisma.TransactionClient, 'userBlock'> = prisma) {
  if ((await getBlockState(userId, otherId, db)).isBlocked) {
    throw new BlockingError(403, 'contact_unavailable', 'Contact with this account is unavailable.');
  }
}

export async function getBlockedPairIds(userId: string) {
  const rows = await prisma.userBlock.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
  return rows.map(row => row.blockerId === userId ? row.blockedId : row.blockerId);
}

export async function listBlockedUsers(userId: string) {
  return prisma.userBlock.findMany({ where: { blockerId: userId }, orderBy: { createdAt: 'desc' },
    select: { createdAt: true, blocked: { select: { id: true, displayName: true, spotifyProfileImage: true } } } });
}

export async function setUserBlock(userId: string, otherId: string, blocked: boolean) {
  if (userId === otherId) throw new BlockingError(400, 'self_block', 'You cannot block yourself.');
  return prisma.$transaction(async tx => {
    await lockUserPair(tx, userId, otherId);
    if (!await tx.user.findUnique({ where: { id: otherId }, select: { id: true } })) {
      throw new BlockingError(404, 'not_found', 'User not found.');
    }
    const [memberAId, memberBId] = [userId, otherId].sort();
    if (blocked) {
      await tx.userBlock.upsert({ where: { blockerId_blockedId: { blockerId: userId, blockedId: otherId } },
        create: { blockerId: userId, blockedId: otherId }, update: {} });
      await tx.follow.deleteMany({ where: { OR: [
        { followerId: userId, followingId: otherId }, { followerId: otherId, followingId: userId }
      ] } });
      await tx.conversation.updateMany({ where: { memberAId, memberBId }, data: { consentRequired: true } });
    } else {
      const removed = await tx.userBlock.deleteMany({ where: { blockerId: userId, blockedId: otherId } });
      if (removed.count && !(await getBlockState(userId, otherId, tx)).isBlocked) {
        const conversation = await tx.conversation.findUnique({ where: { memberAId_memberBId: { memberAId, memberBId } } });
        if (conversation) {
          const newest = await tx.message.findFirst({ where: { conversationId: conversation.id }, orderBy: { id: 'desc' } });
          await tx.conversation.update({ where: { id: conversation.id }, data: {
            status: 'mutual', requesterId: null, consentRequired: true, requestBaselineId: newest?.id ?? 0, updatedAt: new Date()
          } });
        }
      }
    }
    const conversation = await tx.conversation.findUnique({ where: { memberAId_memberBId: { memberAId, memberBId } }, select: { id: true } });
    return { ...await getBlockState(userId, otherId, tx), conversationId: conversation?.id };
  });
}
