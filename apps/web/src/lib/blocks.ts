import { getApiUrl } from './api';

export type BlockedAccount = { createdAt: string; blocked: { id: string; displayName: string; spotifyProfileImage: string | null } };

export async function getBlockedUsers(token: string): Promise<BlockedAccount[]> {
  const response = await fetch(`${getApiUrl()}/api/blocks`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message ?? 'Could not load blocked accounts. Please try again.');
  return data.blocks;
}

export async function setUserBlocked(token: string, userId: string, blocked: boolean) {
  const response = await fetch(`${getApiUrl()}/api/blocks/${encodeURIComponent(userId)}`, {
    method: blocked ? 'POST' : 'DELETE', headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message ?? 'Could not update blocking. Please try again.');
  return data as { isBlocked: boolean; blockedByYou: boolean };
}
