import { sql } from 'drizzle-orm';
import { db } from '../../db';

/**
 * Thịnh hành: xếp hạng bài và giải đấu theo người tham gia gần đây (7 ngày; ít bài quá thì 30 ngày).
 * Mỗi người trên mỗi bài tính một lượt, không tính chính chủ bài. Phiếu các trận cộng về giải đấu.
 * `prev` = hạng của đúng cách tính này cách đây một ngày, null = hôm qua chưa có trên bảng.
 */
const ENOUGH = 10;
const LIMIT = 50;

interface Row {
  id: string; type: string; title: string; votingType: string | null; authorName: string | null; cover: string | null; createdAt: string;
  opts: { v: number; img: string | null; label: string }[] | null;
  n1: number; n7: number; n30: number; p7: number; p30: number; c7: number; c30: number;
}

export async function getTrending(viewerId?: string) {
  const notBlocked = viewerId
    ? sql`AND NOT EXISTS (SELECT 1 FROM user_blocks ub WHERE (ub.blocker_id = ${viewerId} AND ub.blocked_id = u.id) OR (ub.blocker_id = u.id AND ub.blocked_id = ${viewerId}))`
    : sql``;
  // Một câu truy vấn duy nhất: mỗi vòng hỏi cơ sở dữ liệu đều tốn thời gian.
  const res = await db.execute(sql`
    WITH live AS (
      SELECT p.id, p.author_id, tm.tournament_id FROM posts p LEFT JOIN tournament_matches tm ON tm.rankie_post_id = p.id
      WHERE p.deleted_at IS NULL AND p.removed_at IS NULL AND p.visibility = 'public' AND NOT p.hidden
        AND (p.opens_at IS NULL OR p.opens_at <= now()) AND p.type IN ('rankie', 'path')
    ), ev AS (
      SELECT coalesce(l.tournament_id, l.id) AS id, x.user_id, x.at, x.k FROM (
        SELECT rankie_id AS post_id, user_id, voted_at AS at, 'play' AS k FROM votes WHERE voted_at > now() - interval '31 days'
        UNION ALL SELECT post_id, user_id, participated_at, 'play' FROM participations WHERE participated_at > now() - interval '31 days'
        UNION ALL SELECT post_id, user_id, created_at, 'say' FROM comments WHERE deleted_at IS NULL AND post_id IS NOT NULL AND created_at > now() - interval '30 days'
      ) x JOIN live l ON l.id = x.post_id WHERE x.user_id <> l.author_id
      UNION ALL SELECT c.tournament_id, c.user_id, c.created_at, 'say' FROM comments c JOIN tournaments t ON t.id = c.tournament_id
        WHERE c.deleted_at IS NULL AND c.created_at > now() - interval '30 days' AND c.user_id <> t.author_id
    ), s AS (
      SELECT id,
        count(DISTINCT user_id) FILTER (WHERE k = 'play' AND at > now() - interval '1 day')::int AS n1,
        count(DISTINCT user_id) FILTER (WHERE k = 'play' AND at > now() - interval '7 days')::int AS n7,
        count(DISTINCT user_id) FILTER (WHERE k = 'play' AND at > now() - interval '30 days')::int AS n30,
        count(DISTINCT user_id) FILTER (WHERE k = 'play' AND at > now() - interval '8 days' AND at <= now() - interval '1 day')::int AS p7,
        count(DISTINCT user_id) FILTER (WHERE k = 'play' AND at <= now() - interval '1 day')::int AS p30,
        count(*) FILTER (WHERE k = 'say' AND at > now() - interval '7 days')::int AS c7,
        count(*) FILTER (WHERE k = 'say')::int AS c30
      FROM ev GROUP BY id
    ), items AS (
      SELECT p.id, p.type, p.title, p.voting_type, p.author_id, p.created_at, p.media,
        (SELECT json_agg(json_build_object('v', o.votes, 'img', o.image_url, 'label', o.label) ORDER BY o.position) FROM rankie_options o WHERE o.rankie_id = p.id) AS opts
      FROM posts p WHERE p.id IN (SELECT id FROM s)
      UNION ALL
      SELECT t.id, 'tournament', t.title, NULL, t.author_id, t.created_at, t.settings->'media',
        (SELECT json_build_array(json_build_object('v', 0, 'img', m.a_ref->>'imageUrl', 'label', m.a_ref->>'name'), json_build_object('v', 0, 'img', m.b_ref->>'imageUrl', 'label', m.b_ref->>'name'))
          FROM tournament_matches m WHERE m.tournament_id = t.id AND m.a_ref IS NOT NULL AND m.b_ref IS NOT NULL ORDER BY m.round, m.position LIMIT 1)
      FROM tournaments t WHERE t.id IN (SELECT id FROM s)
    )
    SELECT i.id, i.type, i.title, i.voting_type AS "votingType", i.created_at AS "createdAt", i.opts, u.name AS "authorName",
      CASE WHEN coalesce(i.media->>'type', 'image') = 'image' THEN i.media->>'url' END AS cover,
      s.n1, s.n7, s.n30, s.p7, s.p30, s.c7, s.c30
    FROM s JOIN items i ON i.id = s.id JOIN users u ON u.id = i.author_id
    WHERE u.suspended_at IS NULL ${notBlocked}
    ORDER BY s.n7 DESC, s.n30 DESC, s.c30 DESC LIMIT 200`);
  const rows = res.rows as unknown as Row[];
  const days = rows.filter((r) => r.n7 + r.c7 > 0).length >= ENOUGH ? 7 : 30;
  const scored = rows.map((r) => ({ r, n: days === 7 ? r.n7 : r.n30, before: days === 7 ? r.p7 : r.p30, comments: days === 7 ? r.c7 : r.c30 })).filter((x) => x.n + x.comments > 0);
  const newer = (a: { r: Row }, b: { r: Row }) => Date.parse(b.r.createdAt) - Date.parse(a.r.createdAt) || (a.r.id < b.r.id ? -1 : 1);
  const prev = new Map(scored.filter((x) => x.before > 0).sort((a, b) => b.before - a.before || newer(a, b)).map((x, i) => [x.r.id, i + 1]));
  return {
    days,
    items: scored.sort((a, b) => b.n - a.n || b.comments - a.comments || newer(a, b)).slice(0, LIMIT).map(({ r, n, comments }) => {
      const opts = r.opts ?? [];
      const total = opts.reduce((t, o) => t + o.v, 0);
      const top = opts.map((o) => o.v).sort((a, b) => b - a);
      return {
        id: r.id, type: r.type, title: r.title, authorName: r.authorName, optionCount: r.type === 'rankie' ? opts.length : null,
        n, comments, today: r.n1, prev: prev.get(r.id) ?? null,
        // Cách biệt giữa hai vị trí đầu (điểm %). Dưới 5 phiếu thì chưa nói lên gì.
        gap: r.type === 'rankie' && r.votingType !== 'rating' && opts.length > 1 && total >= 5 ? Math.round(((top[0] - top[1]) / total) * 100) : null,
        // Ảnh theo thứ tự người tạo đặt, để không lộ bên đang dẫn.
        cover: r.cover, faces: opts.slice(0, 2).map((o) => ({ label: o.label, image: o.img })),
      };
    }),
  };
}
