import { asc, eq, sql } from 'drizzle-orm';
import { db } from '../../db';
import { posts, rankieOptions, voteEvents } from '../../db/schema';
import { notFound } from '../../lib/errors';
import { readWithAccess } from '../posts/access';

/** Nhóm ít người hơn mức này thì KHÔNG trả về: số liệu vô nghĩa và có thể lộ ai chọn gì. */
export const MIN_GROUP = 10;
const FRAMES = 7;
const WEEK = 6 * 86400e3; // 7 mốc, mỗi mốc cách nhau đúng một ngày
const DAY = 86400e3;

export interface Insights {
  /** Số người đã bình chọn (khác tổng phiếu ở kiểu chọn nhiều / xếp hạng). */
  people: number;
  /** Số phiếu (hoặc điểm) cộng dồn tại 7 mốc cách đều, cũ → mới; mốc cuối là hiện tại. */
  frames: { at: string; votes: Record<string, number> }[];
  /** Số phiếu tại thời điểm 24 giờ trước; null khi bài chưa đủ một ngày tuổi. */
  dayAgo: Record<string, number> | null;
  leadChanges: number;
  /** % từng lựa chọn trong mỗi nhóm (chỉ nhóm đủ người). */
  groups: { key: 'female' | 'male' | 'u20' | 'o35'; pct: Record<string, number> }[];
  /** Kiểu "ranking": số người xếp lựa chọn này ở hạng 1, 2, 3… */
  ranks: Record<string, number[]> | null;
}

/** Tính lùi từ số phiếu hiện tại bằng nhật ký vote_events, nên luôn khớp con số đang hiện. */
export function buildFrames(
  now: Record<string, number>,
  events: { optionId: string; delta: number; at: number }[],
  start: number,
  end: number,
): Pick<Insights, 'frames' | 'dayAgo' | 'leadChanges'> {
  const evs = events.filter((e) => e.optionId in now).sort((a, b) => b.at - a.at); // mới → cũ
  const at = (t: number) => {
    const v = { ...now };
    for (const e of evs) { if (e.at <= t) break; v[e.optionId] = Math.max(0, v[e.optionId] - e.delta); }
    return v;
  };
  const frames = Array.from({ length: FRAMES }, (_, i) => {
    const t = start + ((end - start) * i) / (FRAMES - 1);
    return { at: new Date(t).toISOString(), votes: i === FRAMES - 1 ? { ...now } : at(t) };
  });
  const leader = (v: Record<string, number>) => {
    let id: string | null = null; let max = 0; let tie = false;
    for (const [k, n] of Object.entries(v)) { if (n > max) { max = n; id = k; tie = false; } else if (n === max && n > 0) tie = true; }
    return tie ? null : id;
  };
  const cur = at(start);
  let last = leader(cur);
  let leadChanges = 0;
  for (const e of [...evs].reverse()) {
    if (e.at <= start) continue;
    cur[e.optionId] = Math.max(0, cur[e.optionId] + e.delta);
    const l = leader(cur);
    if (l && l !== last) { if (last) leadChanges++; last = l; }
  }
  return { frames, dayAgo: end - start > DAY ? at(end - DAY) : null, leadChanges };
}

export async function getInsights(rankieId: string, viewerId?: string): Promise<Insights> {
  return readWithAccess(rankieId, viewerId, async () => {
    const since = new Date(Date.now() - WEEK);
    const [[post], opts, logged, peopleRow, groupRows, rankRows] = await Promise.all([
      db.select({ type: posts.type, votingType: posts.votingType, createdAt: posts.createdAt, closesAt: posts.closesAt }).from(posts).where(eq(posts.id, rankieId)),
      db.select({ id: rankieOptions.id, votes: rankieOptions.votes }).from(rankieOptions).where(eq(rankieOptions.rankieId, rankieId)),
      db
        .select({
          optionId: voteEvents.optionId,
          delta: sql<number>`sum(${voteEvents.delta})`.mapWith(Number),
          at: sql<Date>`max(${voteEvents.createdAt})`.mapWith((v) => new Date(v)),
        })
        .from(voteEvents)
        // Bài đã đóng thì cuộc đua tính tới giờ đóng, nên lấy 7 ngày trước mốc đó.
        .where(sql`${voteEvents.rankieId} = ${rankieId} AND ${voteEvents.createdAt} > LEAST(${since.toISOString()}::timestamptz, COALESCE((SELECT closes_at FROM posts WHERE id = ${rankieId}), now()) - interval '7 days')`)
        .groupBy(voteEvents.optionId, sql`date_trunc('minute', ${voteEvents.createdAt})`)
        .orderBy(asc(sql`max(${voteEvents.createdAt})`)),
      db.execute(sql`SELECT count(*)::int AS n FROM votes WHERE rankie_id = ${rankieId}`),
      db.execute(sql`
        WITH v AS (
          SELECT v.option_ids, cardinality(v.option_ids) AS k, p.voting_type = 'ranking' AS ranked, u.gender,
                 date_part('year', age(u.date_of_birth)) AS yrs
          FROM votes v JOIN users u ON u.id = v.user_id JOIN posts p ON p.id = v.rankie_id
          WHERE v.rankie_id = ${rankieId}
        ), g AS (
          SELECT 'female' AS key, * FROM v WHERE gender = 'Nữ'
          UNION ALL SELECT 'male', * FROM v WHERE gender = 'Nam'
          UNION ALL SELECT 'u20', * FROM v WHERE yrs < 20
          UNION ALL SELECT 'o35', * FROM v WHERE yrs > 35
        ), n AS (SELECT key, count(*) AS people FROM g GROUP BY key HAVING count(*) >= ${MIN_GROUP})
        SELECT g.key, o.id AS option_id, sum(CASE WHEN g.ranked THEN g.k - o.ord + 1 ELSE 1 END)::int AS n
        FROM g JOIN n ON n.key = g.key CROSS JOIN LATERAL unnest(g.option_ids) WITH ORDINALITY AS o(id, ord)
        GROUP BY g.key, o.id`),
      db.execute(sql`
        SELECT o.id AS option_id, o.ord::int AS ord, count(*)::int AS n
        FROM votes v JOIN posts p ON p.id = v.rankie_id AND p.voting_type = 'ranking'
        CROSS JOIN LATERAL unnest(v.option_ids) WITH ORDINALITY AS o(id, ord)
        WHERE v.rankie_id = ${rankieId} GROUP BY o.id, o.ord`),
    ]);
    if (!post || post.type !== 'rankie') throw notFound('Rankie not found');

    const now: Record<string, number> = Object.fromEntries(opts.map((o) => [o.id, o.votes]));
    const end = Math.min(Date.now(), post.closesAt?.getTime() ?? Infinity);
    const start = Math.min(Math.max(post.createdAt.getTime(), end - WEEK), end);
    const race = buildFrames(now, logged.map((e) => ({ optionId: e.optionId, delta: e.delta, at: e.at.getTime() })), start, end);

    const byKey = new Map<string, Record<string, number>>();
    for (const r of groupRows.rows as { key: string; option_id: string; n: number }[]) {
      if (!(r.option_id in now)) continue;
      byKey.set(r.key, { ...byKey.get(r.key), [r.option_id]: r.n });
    }
    const groups = (['female', 'male', 'u20', 'o35'] as const).flatMap((key) => {
      const c = byKey.get(key);
      if (!c) return [];
      const sum = Object.values(c).reduce((a, b) => a + b, 0) || 1;
      return [{ key, pct: Object.fromEntries(opts.map((o) => [o.id, Math.round(((c[o.id] ?? 0) / sum) * 100)])) }];
    });

    let ranks: Insights['ranks'] = null;
    if (post.votingType === 'ranking') {
      const k = Math.min(5, opts.length);
      ranks = Object.fromEntries(opts.map((o) => [o.id, Array<number>(k).fill(0)]));
      for (const r of rankRows.rows as { option_id: string; ord: number; n: number }[]) {
        if (ranks[r.option_id] && r.ord <= k) ranks[r.option_id][r.ord - 1] = r.n;
      }
    }
    return { people: Number((peopleRow.rows[0] as { n: number }).n), ...race, groups, ranks };
  });
}
