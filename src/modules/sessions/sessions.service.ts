import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db';
import { presentationSessions, posts, type PresentationSession } from '../../db/schema';
import { notFound } from '../../lib/errors';
import type { CreateSessionInput } from './sessions.schemas';

export interface SessionView {
  id: string;
  postId: string;
  postTitle: string | null;
  postType: string | null;
  deckMode: string | null;
  code: string | null; // có mã = phiên trực tiếp, xem chi tiết được ở /live-sessions/:id/results
  name: string | null;
  startedAt: string;
  endedAt: string | null;
  participants: number;
  avgScore: number | null;
  totalVotes: number | null;
}

type PostBits = { title: string | null; type: string | null; deckMode: string | null };
// Phiên chưa bấm kết thúc thì cột participants còn 0 → đếm thẳng người đã vào.
const joinedCount = sql<number>`(select count(*)::int from live_participants lp where lp.session_id = ${presentationSessions.id})`;

function toView(s: PresentationSession, post: PostBits, joined = 0): SessionView {
  return {
    id: s.id,
    postId: s.postId,
    postTitle: post.title,
    postType: post.type,
    deckMode: post.deckMode,
    code: s.code,
    name: s.name,
    startedAt: s.startedAt.toISOString(),
    // Hết giờ mà chưa ai mở lại để chốt vẫn coi là đã kết thúc.
    endedAt: (s.endedAt ?? (s.endsAt && s.endsAt.getTime() <= Date.now() ? s.endsAt : null))?.toISOString() ?? null,
    participants: Math.max(s.participants, joined),
    avgScore: s.avgScore === null ? null : Number(s.avgScore),
    totalVotes: s.totalVotes,
  };
}

export async function createSession(
  hostId: string,
  postId: string,
  input: CreateSessionInput,
): Promise<SessionView> {
  const [post] = await db.select({ id: posts.id, title: posts.title, type: posts.type, deckMode: posts.deckMode }).from(posts).where(eq(posts.id, postId));
  if (!post) throw notFound('Post not found');

  const [row] = await db
    .insert(presentationSessions)
    .values({
      postId,
      hostId,
      name: input.name,
      participants: input.participants ?? 0,
      avgScore: input.avgScore?.toString(),
      totalVotes: input.totalVotes,
      endedAt: input.endedAt,
    })
    .returning();

  return toView(row, post);
}

export async function getMySessions(hostId: string): Promise<SessionView[]> {
  const rows = await db
    .select({ s: presentationSessions, title: posts.title, type: posts.type, deckMode: posts.deckMode, joined: joinedCount })
    .from(presentationSessions)
    .leftJoin(posts, eq(posts.id, presentationSessions.postId))
    // Bỏ phiên mở ra rồi thoát, chưa ai tham gia.
    .where(
      and(
        eq(presentationSessions.hostId, hostId),
        sql`(${presentationSessions.participants} > 0 or coalesce(${presentationSessions.totalVotes}, 0) > 0 or ${joinedCount} > 0)`,
      ),
    )
    .orderBy(desc(presentationSessions.startedAt))
    .limit(100);
  return rows.map((r) => toView(r.s, r, r.joined));
}

export async function getPostSessions(postId: string): Promise<SessionView[]> {
  const rows = await db
    .select({ s: presentationSessions, title: posts.title, type: posts.type, deckMode: posts.deckMode, joined: joinedCount })
    .from(presentationSessions)
    .leftJoin(posts, eq(posts.id, presentationSessions.postId))
    .where(eq(presentationSessions.postId, postId))
    .orderBy(desc(presentationSessions.startedAt))
    .limit(100);
  return rows.map((r) => ({ ...toView(r.s, r, r.joined), code: null })) /* danh sách công khai: không lộ mã vào phiên */;
}
