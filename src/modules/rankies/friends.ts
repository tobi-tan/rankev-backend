import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../db';
import { env } from '../../env';
import { notFound } from '../../lib/errors';
import { assertPostAccess, readWithAccess } from '../posts/access';

export interface Friend {
  id: string;
  name: string;
  handle: string | null;
  avatarEmoji: string | null;
  avatarColor: string | null;
  avatarUrl: string | null;
  /** Lựa chọn của người đó; kiểu ranking giữ đúng thứ tự xếp. */
  optionIds: string[];
}

/** Mã mời = id người mời + chữ ký gắn với đúng bài này: không đoán được, không dùng lại cho bài khác. */
const sign = (rankieId: string, raw: Buffer) =>
  createHmac('sha256', env.JWT_SECRET).update(`friend-compare:${rankieId.toLowerCase()}:`).update(raw).digest().subarray(0, 12);

export function inviteCode(rankieId: string, userId: string): string {
  const raw = Buffer.from(userId.replace(/-/g, ''), 'hex');
  return Buffer.concat([raw, sign(rankieId, raw)]).toString('base64url');
}

export function readInvite(rankieId: string, code: string): string {
  const buf = Buffer.from(code, 'base64url');
  if (buf.length !== 28 || !timingSafeEqual(buf.subarray(16), sign(rankieId, buf.subarray(0, 16)))) throw notFound('Invite not found');
  return buf.subarray(0, 16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const notBlocked = (a: string, b: ReturnType<typeof sql>) =>
  sql`NOT EXISTS (SELECT 1 FROM user_blocks ub WHERE (ub.blocker_id = ${a} AND ub.blocked_id = ${b}) OR (ub.blocker_id = ${b} AND ub.blocked_id = ${a}))`;

/** Ai mời mình (chỉ tên và ảnh, chưa lộ lựa chọn). */
export async function getInviter(rankieId: string, code: string, viewerId?: string) {
  return readWithAccess(rankieId, viewerId, async () => {
    const id = readInvite(rankieId, code);
    const r = await db.execute(sql`
      SELECT id, name, handle, avatar_emoji AS "avatarEmoji", avatar_color AS "avatarColor", avatar_url AS "avatarUrl"
      FROM users u WHERE id = ${id} AND suspended_at IS NULL ${viewerId ? sql`AND ${notBlocked(viewerId, sql`u.id`)}` : sql``}`);
    if (!r.rows.length) throw notFound('Invite not found');
    return { inviter: r.rows[0], self: id === viewerId };
  });
}

/** Bạn bè đã so ở bài này. Mình chưa bình chọn thì chưa thấy của ai (tránh lộ trước khi chọn). */
export async function listFriends(rankieId: string, userId: string): Promise<{ voted: boolean; friends: Friend[] }> {
  return readWithAccess(rankieId, userId, async () => {
    const [mine, rows] = await Promise.all([
      db.execute(sql`SELECT 1 FROM votes WHERE rankie_id = ${rankieId} AND user_id = ${userId}`),
      db.execute(sql`
        SELECT u.id, u.name, u.handle, u.avatar_emoji AS "avatarEmoji", u.avatar_color AS "avatarColor", u.avatar_url AS "avatarUrl", v.option_ids AS "optionIds"
        FROM (
          SELECT guest_id AS other, created_at FROM friend_compares WHERE rankie_id = ${rankieId} AND inviter_id = ${userId}
          UNION ALL
          SELECT inviter_id, created_at FROM friend_compares WHERE rankie_id = ${rankieId} AND guest_id = ${userId}
        ) c
        JOIN users u ON u.id = c.other AND u.suspended_at IS NULL
        JOIN votes v ON v.user_id = u.id AND v.rankie_id = ${rankieId}
        WHERE ${notBlocked(userId, sql`u.id`)}
        GROUP BY u.id, v.option_ids ORDER BY max(c.created_at) DESC LIMIT 50`),
    ]);
    const voted = mine.rows.length > 0;
    return { voted, friends: voted ? (rows.rows as unknown as Friend[]) : [] };
  });
}

/** Nhận lời mời: từ đây hai người thấy lựa chọn của nhau ở bài này. */
export async function acceptInvite(rankieId: string, userId: string, code: string) {
  const inviter = readInvite(rankieId, code);
  await assertPostAccess(rankieId, userId);
  await db.execute(sql`
    INSERT INTO friend_compares (rankie_id, inviter_id, guest_id)
    SELECT ${rankieId}, u.id, ${userId} FROM users u
    WHERE u.id = ${inviter} AND u.id <> ${userId} AND u.suspended_at IS NULL AND ${notBlocked(userId, sql`u.id`)}
    ON CONFLICT DO NOTHING`);
  return listFriends(rankieId, userId);
}

/** Thôi so với một người: cả hai không còn thấy lựa chọn của nhau. */
export async function removeFriend(rankieId: string, userId: string, otherId: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM friend_compares WHERE rankie_id = ${rankieId}
      AND ((inviter_id = ${userId} AND guest_id = ${otherId}) OR (inviter_id = ${otherId} AND guest_id = ${userId}))`);
}
