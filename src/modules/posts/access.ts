import { and, eq, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../../db';
import { posts, users } from '../../db/schema';
import { notFound } from '../../lib/errors';

/**
 * Điều kiện SQL: bài được HIỆN trong danh sách chung (feed, hồ sơ người khác, tìm kiếm).
 * Chủ bài luôn thấy bài của mình; người khác chỉ thấy bài công khai và không bị chủ ẩn.
 * ("Theo link" = không xuất hiện trong danh sách, chỉ mở được bằng link trực tiếp.)
 */
export function listablePostCond(viewerId?: string | null): SQL {
  // Tác giả bị khoá (kiểm duyệt) → bài không hiện với người khác.
  const authorActive = sql`NOT EXISTS (SELECT 1 FROM users su WHERE su.id = ${posts.authorId} AND su.suspended_at IS NOT NULL)`;
  const pub = and(eq(posts.visibility, 'public'), eq(posts.hidden, false), authorActive)!;
  return viewerId ? or(eq(posts.authorId, viewerId), pub)! : pub;
}

// Hai bên chặn nhau? Hỏi chung trong một truy vấn để khỏi tốn thêm một vòng tới Postgres.
const blockedWith = (viewerId?: string | null) =>
  viewerId
    ? sql<boolean>`EXISTS (SELECT 1 FROM user_blocks ub WHERE (ub.blocker_id = ${viewerId} AND ub.blocked_id = ${posts.authorId}) OR (ub.blocker_id = ${posts.authorId} AND ub.blocked_id = ${viewerId}))`
    : sql<boolean>`false`;

/** Chạy việc ĐỌC song song với kiểm tra quyền; không có quyền thì bỏ kết quả và trả đúng lỗi quyền. */
export async function readWithAccess<T>(postId: string, viewerId: string | undefined, read: () => Promise<T>): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(postId)) throw notFound('Post not found');
  const [access, data] = await Promise.allSettled([assertPostAccess(postId, viewerId), read()]);
  if (access.status === 'rejected') throw access.reason;
  if (data.status === 'rejected') throw data.reason;
  return data.value;
}

/**
 * Kiểm tra người xem có được MỞ / TƯƠNG TÁC (vote, bình luận, nộp bài, lưu…) với một bài.
 * Người không phải chủ: bài đã xoá, "chỉ mình tôi", đã ẩn, hoặc hai bên chặn nhau → 404
 * (không tiết lộ là bài có tồn tại). Trả về thông tin cơ bản của bài.
 */
export async function assertPostAccess(postId: string, viewerId?: string | null) {
  if (!/^[0-9a-f-]{36}$/i.test(postId)) throw notFound('Post not found');
  const [p] = await db
    .select({ id: posts.id, authorId: posts.authorId, deletedAt: posts.deletedAt, visibility: posts.visibility, hidden: posts.hidden, authorSuspendedAt: users.suspendedAt, type: posts.type, blocked: blockedWith(viewerId) })
    .from(posts)
    .leftJoin(users, eq(users.id, posts.authorId))
    .where(eq(posts.id, postId));
  if (!p) throw notFound('Post not found');
  const owner = !!viewerId && viewerId === p.authorId;
  if (!owner) {
    if (p.deletedAt || p.visibility === 'private' || p.hidden || p.authorSuspendedAt) throw notFound('Post not found');
    if (p.blocked) throw notFound('Post not found');
  }
  return { ...p, owner };
}

