import { sql, type SQL } from 'drizzle-orm';
import { db } from '../../db';

/**
 * Bảng xếp hạng chung của Rankev: bài được chơi nhiều, bình luận được đẩy lên, người có bài hút người chọn.
 * Chỉ tính bài công khai, còn hiển thị; không tính lượt của chính chủ bài. Không có thì trả mảng rỗng.
 */
const LIVE = sql`p.deleted_at IS NULL AND p.removed_at IS NULL AND p.visibility = 'public' AND NOT p.hidden AND (p.opens_at IS NULL OR p.opens_at <= now())
  AND NOT (p.type = 'deck')`;
const LIMIT = 20;

export async function getRanks(period: 'week' | 'all', viewerId?: string) {
  const since = (col: SQL) => (period === 'week' ? sql`AND ${col} > now() - interval '7 days'` : sql``);
  const visible = (uid: SQL) => sql`u.suspended_at IS NULL ${viewerId
    ? sql`AND NOT EXISTS (SELECT 1 FROM user_blocks ub WHERE (ub.blocker_id = ${viewerId} AND ub.blocked_id = ${uid}) OR (ub.blocker_id = ${uid} AND ub.blocked_id = ${viewerId}))`
    : sql``}`;
  // Mỗi người trên mỗi bài = một lượt (bình chọn hoặc chơi câu chuyện).
  const plays = sql`(
    SELECT v.rankie_id AS post_id, v.user_id, v.voted_at AS at FROM votes v
    UNION ALL SELECT pa.post_id, pa.user_id, pa.participated_at FROM participations pa JOIN posts pp ON pp.id = pa.post_id AND pp.type = 'path')`;
  const [posts, comments, users] = await Promise.all([
    db.execute(sql`
      SELECT p.id, p.type, p.title, p.tournament_id AS "tournamentId", u.name AS "authorName", s.n::int AS n,
        COALESCE(CASE WHEN p.media->>'type' = 'image' THEN p.media->>'url' END,
          (SELECT o.image_url FROM rankie_options o WHERE o.rankie_id = p.id AND o.image_url IS NOT NULL ORDER BY o.votes DESC, o.position LIMIT 1)) AS image
      FROM (SELECT x.post_id, count(DISTINCT x.user_id) AS n FROM ${plays} x JOIN posts p0 ON p0.id = x.post_id WHERE x.user_id <> p0.author_id ${since(sql`x.at`)} GROUP BY x.post_id) s
      JOIN (SELECT p.*, (SELECT tm.tournament_id FROM tournament_matches tm WHERE tm.rankie_post_id = p.id LIMIT 1) AS tournament_id FROM posts p) p ON p.id = s.post_id
      JOIN users u ON u.id = p.author_id
      WHERE ${LIVE} AND ${visible(sql`p.author_id`)}
      ORDER BY s.n DESC, p.created_at DESC LIMIT ${LIMIT}`),
    db.execute(sql`
      SELECT c.id, c.text, c.post_id AS "postId", p.type AS "postType", p.title AS "postTitle", c.rank_up AS up, c.rank_down AS down,
        u.id AS "userId", u.name, u.avatar_emoji AS "avatarEmoji", u.avatar_color AS "avatarColor", u.avatar_url AS "avatarUrl"
      FROM comments c JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = c.user_id
      WHERE ${LIVE} AND c.deleted_at IS NULL AND length(trim(coalesce(c.text, ''))) > 0 AND c.rank_up > c.rank_down
        AND ${visible(sql`c.user_id`)} ${since(sql`c.created_at`)}
      ORDER BY c.rank_up - c.rank_down DESC, c.created_at DESC LIMIT ${LIMIT}`),
    db.execute(sql`
      SELECT u.id, u.name, u.handle, u.avatar_emoji AS "avatarEmoji", u.avatar_color AS "avatarColor", u.avatar_url AS "avatarUrl", s.n::int AS n, s.posts::int AS posts
      FROM (SELECT p.author_id, count(*) AS n, count(DISTINCT p.id) AS posts FROM ${plays} x JOIN posts p ON p.id = x.post_id
        WHERE ${LIVE} AND x.user_id <> p.author_id ${since(sql`x.at`)} GROUP BY p.author_id) s
      JOIN users u ON u.id = s.author_id WHERE ${visible(sql`u.id`)}
      ORDER BY s.n DESC, u.created_at LIMIT ${LIMIT}`),
  ]);
  return { period, posts: posts.rows, comments: comments.rows, users: users.rows };
}
