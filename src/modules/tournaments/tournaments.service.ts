import { and, asc, count, desc, eq, inArray, isNull, max, sql, isNotNull } from 'drizzle-orm';
import { feedExclusions } from '../moderation/moderation.service';
import { countShares, countSharesOne } from '../messaging/shares';
import { db } from '../../db';
import {
  tournaments,
  tournamentMatches,
  posts,
  rankieOptions,
  votes,
  series,
  seriesPosts,
  users,
  comments,
  tournamentBookmarks,
  type TournamentMatch,
} from '../../db/schema';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { normalizeTags } from '../../lib/tags';
import { toPublicUser } from '../users/users.serializer';

// Một đối thủ trong giải: text thuần hoặc tham chiếu thực thể Rankev ("Lưu vào Rankie").
export interface Contestant {
  name: string;
  emoji?: string | null;
  color?: string | null;
  imageUrl?: string | null;
  desc?: string | null; // mô tả đấu thủ (#14) — hiện ở roster + thẻ đấu thủ
  refType?: string | null;
  refId?: string | null;
}

// Cấu hình dùng lại cho mọi ván (vòng 0 và các vòng sinh khi chốt vòng).
export interface TournamentSettings {
  caption?: string | null;
  tags?: string[];
  media?: { type?: string; color?: string; emoji?: string; url?: string } | null;
  closesInHours?: number | null;
  allowGuestPresent?: boolean;
  // 'vote' = đi tiếp theo phiếu; 'result' = theo kết quả thật (giải dự đoán).
  advanceMode?: 'vote' | 'result';
  duelStyle?: 'head_to_head' | 'tug' | 'hp' | 'scale' | 'crowd';
  // Mỗi giải đấu tự là một series: mọi ván (rankie) được gom vào series này làm "chương".
  seriesId?: string | null;
  seriesName?: string | null;
}

export interface CreateTournamentInput extends TournamentSettings {
  title: string;
  category?: string;
  tags?: string[];
  contestants: Contestant[];
}

// Ngữ cảnh áp cho rankie mỗi ván (giống bài rankie thường: danh mục, mô tả, hạn, trình chiếu).
interface MatchMeta extends TournamentSettings {
  category?: string | null;
}

const OPT_COLORS = ['#5FC9A8', '#E2725B', '#E7BC55', '#6FB6E8', '#A594E0', '#E28FB8', '#8CC463', '#E89C4A'];

// Sinh khung đấu loại: pad lên luỹ thừa 2, ghép cặp vòng 0, các vòng sau để trống.
function seedRounds(cs: (Contestant | null)[]): { a: Contestant | null; b: Contestant | null }[][] {
  let n = 1;
  while (n < cs.length) n *= 2;
  const seeds = [...cs];
  while (seeds.length < n) seeds.push(null);
  const r0: { a: Contestant | null; b: Contestant | null }[] = [];
  for (let i = 0; i < n; i += 2) r0.push({ a: seeds[i], b: seeds[i + 1] });
  const rounds: { a: Contestant | null; b: Contestant | null }[][] = [r0];
  let m = n / 4;
  while (m >= 1) {
    const empty: { a: Contestant | null; b: Contestant | null }[] = [];
    for (let i = 0; i < m; i++) empty.push({ a: null, b: null });
    rounds.push(empty);
    m /= 2;
  }
  return rounds;
}

// Tạo một Rankie 1v1 thật cho một cặp đấu (2 lựa chọn = 2 đối thủ). Trả về postId.
async function createMatchRankie(
  tx: typeof db,
  authorId: string,
  a: Contestant,
  b: Contestant,
  meta: MatchMeta = {},
): Promise<string> {
  const closesAt = meta.closesInHours ? new Date(Date.now() + meta.closesInHours * 3600 * 1000) : null;
  const [post] = await tx
    .insert(posts)
    .values({
      type: 'rankie',
      authorId,
      title: `${a.name} vs ${b.name}`,
      subtitle: 'Đối đầu 1v1',
      caption: meta.caption ?? null,
      category: meta.category ?? null,
      tags: normalizeTags(meta.tags ?? (meta.category ? [meta.category] : [])),
      votingType: 'single',
      chartType: meta.duelStyle ?? 'head_to_head',
      live: true,
      closesAt,
      allowGuestPresent: meta.allowGuestPresent ?? false,
    })
    .returning({ id: posts.id });
  const mk = (c: Contestant, i: number) => ({
    rankieId: post.id,
    label: c.name,
    emoji: c.imageUrl ? undefined : c.emoji ?? undefined, // có ảnh → bỏ emoji giữ chỗ
    color: c.color ?? OPT_COLORS[i % OPT_COLORS.length],
    imageUrl: c.imageUrl ?? undefined,
    refType: c.refType ?? undefined,
    refId: c.refId ?? undefined,
    position: i,
  });
  await tx.insert(rankieOptions).values([mk(a, 0), mk(b, 1)]);
  return post.id;
}

export async function createTournament(authorId: string, input: CreateTournamentInput) {
  // Đấu thủ có ẢNH thì bỏ emoji (web tự gán emoji giữ chỗ lúc thêm đấu thủ — không phải do người tạo chọn).
  const cs = input.contestants
    .filter((c) => c && c.name && c.name.trim())
    .map((c) => (c.imageUrl ? { ...c, emoji: undefined } : c));
  if (cs.length < 2) throw badRequest('Cần ít nhất 2 đối thủ');
  if (cs.length > 32) throw badRequest('Tối đa 32 đối thủ');

  const rounds = seedRounds(cs);
  const id = await db.transaction(async (tx) => {
    // Mỗi giải đấu tự là một SERIES: các ván (rankie) là "chương". Nhờ vậy giải xuất
    // hiện như một series gọn (không phải N bài rời) — tái dùng hạ tầng series sẵn có.
    const [ser] = await tx.insert(series).values({ name: input.title, authorId }).returning({ id: series.id });

    const settings: TournamentSettings = {
      caption: input.caption ?? null,
      tags: normalizeTags(input.tags ?? (input.category ? [input.category] : [])),
      media: input.media ?? null,
      closesInHours: input.closesInHours ?? null,
      allowGuestPresent: input.allowGuestPresent ?? false,
      advanceMode: input.advanceMode ?? 'vote',
      duelStyle: input.duelStyle ?? 'head_to_head',
      seriesId: ser.id,
      seriesName: input.title,
    };
    const meta: MatchMeta = { ...settings, category: input.category ?? null };

    const [t] = await tx
      .insert(tournaments)
      .values({ authorId, title: input.title, category: input.category, settings })
      .returning({ id: tournaments.id });

    let seriesPos = 0;
    for (let r = 0; r < rounds.length; r++) {
      for (let p = 0; p < rounds[r].length; p++) {
        const cell = rounds[r][p];
        let rankiePostId: string | null = null;
        let winnerRef: Contestant | null = null;
        if (cell.a && cell.b) {
          rankiePostId = await createMatchRankie(tx, authorId, cell.a, cell.b, meta);
          await tx.insert(seriesPosts).values({ seriesId: ser.id, postId: rankiePostId, position: seriesPos++ });
        } else if (cell.a && !cell.b) {
          winnerRef = cell.a; // bye → tự thắng
        } else if (!cell.a && cell.b) {
          winnerRef = cell.b;
        }
        await tx.insert(tournamentMatches).values({
          tournamentId: t.id,
          round: r,
          position: p,
          aRef: cell.a ?? null,
          bRef: cell.b ?? null,
          rankiePostId,
          winnerRef,
        });
      }
    }
    return t.id;
  });

  return getTournament(id);
}

async function matchVotes(postId: string): Promise<{ a: number; b: number }> {
  const opts = await db
    .select({ position: rankieOptions.position, votes: rankieOptions.votes })
    .from(rankieOptions)
    .where(eq(rankieOptions.rankieId, postId))
    .orderBy(asc(rankieOptions.position));
  const a = Number(opts.find((o) => o.position === 0)?.votes ?? 0);
  const b = Number(opts.find((o) => o.position === 1)?.votes ?? 0);
  return { a, b };
}

// ---------------------------------------------------------------------------------------------
// TỰ ĐỐI SOÁT BẢNG ĐẤU (settle) — chạy mỗi lần đọc giải, CHỈ ghi DB khi có thay đổi:
//  1) Chế độ vote: trận ĐÃ ĐÓNG + phiếu không hoà → người thắng = bên NHIỀU PHIẾU (sửa luôn
//     winner sai cũ, vd 1:0 mà bên 0 thắng). Trận CÒN LIVE mà đã có winner (bị mở lại) → xoá.
//     Hoà khi đã đóng → giữ lựa chọn của chủ giải (hoặc chờ chủ giải chọn).
//  2) Miễn đấu theo cấu trúc: 1 bên có người, nhánh bên kia "chết" (không bao giờ có ai).
//  3) Điền tên người thắng sang ô vòng sau NGAY; đủ 2 bên mà chưa có ván → tạo ván (chưa lên sóng).
//  4) Cập nhật vòng hiện tại + nhà vô địch theo trạng thái thật của bảng.
// Nhờ vậy không cần bấm "Kết thúc vòng" mới thấy người thắng đi tiếp.
// ---------------------------------------------------------------------------------------------
type TRow = TournamentMatch;
interface SettlePlan {
  rows: TRow[]; // các trận đổi aRef/bRef/winnerRef
  closePosts: string[]; // ván vừa có người thắng → tắt live
  optUpdates: { postId: string; pos: number; ref: Contestant }[]; // ván đã có bài mà đổi đấu thủ
  retitle: { postId: string; title: string }[];
  createFor: { id: string; a: Contestant; b: Contestant }[]; // đủ 2 bên nhưng chưa có ván
  t: { currentRound: number; championRef: Contestant | null; status: string } | null;
}

export function planSettle(
  t: typeof tournaments.$inferSelect,
  rowsIn: TRow[],
  voteMap: Map<string, { a: number; b: number }>,
  closesByPost: Map<string, Date | null>,
): SettlePlan | null {
  if (!rowsIn.length) return null;
  const mode = ((t.settings as TournamentSettings) ?? {}).advanceMode ?? 'vote';
  const rows = rowsIn.map((r) => ({ ...r }));
  const maxRound = rows.reduce((m, r) => Math.max(m, r.round), 0);
  const at = new Map(rows.map((r) => [`${r.round}-${r.position}`, r]));
  const get = (r: number, p: number) => at.get(`${r}-${p}`);
  const now = Date.now();
  const same = (x: unknown, y: unknown) => ((x as Contestant | null)?.name ?? null) === ((y as Contestant | null)?.name ?? null);
  // Nhánh "chết": vòng 0 không ai (phantom), vòng sau = cả 2 nhánh con đều chết.
  const deadMemo = new Map<string, boolean>();
  const isDead = (r: number, p: number): boolean => {
    const k = `${r}-${p}`;
    const hit = deadMemo.get(k);
    if (hit !== undefined) return hit;
    let v: boolean;
    if (r === 0) { const m = get(0, p); v = !m || (!m.aRef && !m.bRef && !m.winnerRef); }
    else v = isDead(r - 1, 2 * p) && isDead(r - 1, 2 * p + 1);
    deadMemo.set(k, v);
    return v;
  };

  const touched = new Set<string>();
  const changedWinner = new Set<string>();
  const closePosts = new Set<string>();
  const optUpdates: SettlePlan['optUpdates'] = [];
  const retitleIds = new Set<string>();
  for (let r = 0; r <= maxRound; r++) {
    const round = rows.filter((x) => x.round === r).sort((x, y) => x.position - y.position);
    for (const m of round) {
      const a = m.aRef as Contestant | null;
      const b = m.bRef as Contestant | null;
      if (a && b) {
        if (m.rankiePostId && mode === 'vote') {
          const ca = closesByPost.get(m.rankiePostId);
          const closed = !!ca && ca.getTime() <= now;
          const v = voteMap.get(m.rankiePostId) ?? { a: 0, b: 0 };
          if (!closed) {
            if (m.winnerRef) { m.winnerRef = null; touched.add(m.id); changedWinner.add(m.id); }
          } else if (v.a !== v.b) {
            const lead = v.a > v.b ? a : b;
            if (!same(m.winnerRef, lead)) { m.winnerRef = lead; touched.add(m.id); changedWinner.add(m.id); closePosts.add(m.rankiePostId); }
          }
        }
      } else if (a || b) {
        const emptyFeederDead = r === 0 || isDead(r - 1, a ? 2 * m.position + 1 : 2 * m.position);
        const present = (a ?? b) as Contestant;
        if (emptyFeederDead && !same(m.winnerRef, present)) { m.winnerRef = present; touched.add(m.id); changedWinner.add(m.id); }
      }
      if (r < maxRound) {
        const nm = get(r + 1, Math.floor(m.position / 2));
        if (nm) {
          const key = m.position % 2 === 0 ? 'aRef' : 'bRef';
          const cur = nm[key] as Contestant | null;
          const w = m.winnerRef as Contestant | null;
          if (w && (!cur || (changedWinner.has(m.id) && !same(cur, w)))) {
            nm[key] = w; touched.add(nm.id);
            if (nm.rankiePostId) { optUpdates.push({ postId: nm.rankiePostId, pos: key === 'aRef' ? 0 : 1, ref: w }); retitleIds.add(nm.id); }
          } else if (!w && changedWinner.has(m.id) && cur && !nm.rankiePostId) {
            nm[key] = null; touched.add(nm.id); // winner cũ bị huỷ → gỡ khỏi ô vòng sau (chưa có ván)
          }
        }
      }
    }
  }

  const retitle = rows
    .filter((m) => retitleIds.has(m.id) && m.rankiePostId && m.aRef && m.bRef)
    .map((m) => ({ postId: m.rankiePostId as string, title: `${(m.aRef as Contestant).name} vs ${(m.bRef as Contestant).name}` }));
  const createFor = rows
    .filter((m) => m.aRef && m.bRef && !m.rankiePostId && !m.winnerRef)
    .map((m) => ({ id: m.id, a: m.aRef as Contestant, b: m.bRef as Contestant }));

  // Vòng hiện tại = vòng sớm nhất còn trận chưa có kết quả (bỏ qua nhánh chết).
  let curRound = maxRound;
  outer: for (let r = 0; r <= maxRound; r++) {
    for (const m of rows) if (m.round === r && !m.winnerRef && !isDead(r, m.position)) { curRound = r; break outer; }
  }
  const champ = (get(maxRound, 0)?.winnerRef as Contestant | null) ?? null;
  const status = champ ? 'done' : 'active';
  const tChanged = curRound !== t.currentRound || !same(champ, t.championRef) || status !== t.status;

  if (!touched.size && !closePosts.size && !createFor.length && !tChanged) return null;
  return {
    rows: rows.filter((r) => touched.has(r.id)),
    closePosts: [...closePosts],
    optUpdates,
    retitle,
    createFor,
    t: tChanged ? { currentRound: curRound, championRef: champ, status } : null,
  };
}

async function applySettle(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    // Khoá theo giải: nhiều người cùng xem (poll 4s) không tạo trùng ván / ghi chồng.
    const lock = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(hashtext(${id})) AS ok`);
    if (!(lock.rows?.[0] as { ok?: boolean } | undefined)?.ok) return;
    const [t] = await tx.select().from(tournaments).where(eq(tournaments.id, id));
    if (!t) return;
    const rows = await tx.select().from(tournamentMatches).where(eq(tournamentMatches.tournamentId, id));
    const postIds = rows.map((r) => r.rankiePostId).filter((x): x is string => !!x);
    const opts = postIds.length
      ? await tx.select({ rankieId: rankieOptions.rankieId, position: rankieOptions.position, votes: rankieOptions.votes }).from(rankieOptions).where(inArray(rankieOptions.rankieId, postIds))
      : [];
    const cls = postIds.length ? await tx.select({ id: posts.id, closesAt: posts.closesAt }).from(posts).where(inArray(posts.id, postIds)) : [];
    const voteMap = new Map<string, { a: number; b: number }>();
    for (const pid of postIds) voteMap.set(pid, { a: 0, b: 0 });
    for (const o of opts) { const v = voteMap.get(o.rankieId)!; if (o.position === 0) v.a = Number(o.votes); else if (o.position === 1) v.b = Number(o.votes); }
    const closesByPost = new Map(cls.map((p) => [p.id, p.closesAt]));

    const plan = planSettle(t, rows, voteMap, closesByPost);
    if (!plan) return;
    for (const r of plan.rows) {
      await tx.update(tournamentMatches).set({ aRef: r.aRef, bRef: r.bRef, winnerRef: r.winnerRef }).where(eq(tournamentMatches.id, r.id));
    }
    if (plan.closePosts.length) await tx.update(posts).set({ live: false }).where(inArray(posts.id, plan.closePosts));
    for (const u of plan.optUpdates) {
      await tx
        .update(rankieOptions)
        .set({ label: u.ref.name, imageUrl: u.ref.imageUrl ?? null, emoji: u.ref.imageUrl ? null : u.ref.emoji ?? null, color: u.ref.color ?? undefined })
        .where(and(eq(rankieOptions.rankieId, u.postId), eq(rankieOptions.position, u.pos)));
    }
    for (const rt of plan.retitle) await tx.update(posts).set({ title: rt.title }).where(eq(posts.id, rt.postId));
    if (plan.createFor.length) {
      const settings = (t.settings as TournamentSettings) ?? {};
      // Ván sinh tự động CHƯA lên sóng: không đặt hạn (closesInHours=null) — chủ giải đặt thời
      // lượng + lên sóng ở bước đệm.
      const meta: MatchMeta = { ...settings, category: t.category, closesInHours: null };
      let seriesPos = 0;
      if (settings.seriesId) {
        const [row] = await tx.select({ m: max(seriesPosts.position) }).from(seriesPosts).where(eq(seriesPosts.seriesId, settings.seriesId));
        seriesPos = (row?.m ?? -1) + 1;
      }
      for (const c of plan.createFor) {
        const pid = await createMatchRankie(tx as unknown as typeof db, t.authorId, c.a, c.b, meta);
        if (settings.seriesId) await tx.insert(seriesPosts).values({ seriesId: settings.seriesId, postId: pid, position: seriesPos++ });
        await tx.update(tournamentMatches).set({ rankiePostId: pid }).where(eq(tournamentMatches.id, c.id));
      }
    }
    if (plan.t) await tx.update(tournaments).set(plan.t).where(eq(tournaments.id, id));
  });
}

// Đọc giải; nếu bảng cần đối soát → đối soát (khoá) rồi đọc lại. Trạng thái ổn định = 0 truy vấn thêm.
export async function getTournament(id: string, viewerId?: string) {
  const first = await readTournament(id, viewerId);
  if (!first.needsSettle) return first.view;
  await applySettle(id);
  return (await readTournament(id, viewerId)).view;
}

async function readTournament(id: string, viewerId?: string) {
  // Vòng 1 (song song): thông tin giải + danh sách trận đều chỉ cần `id` → chạy cùng lúc.
  const [[t], rows] = await Promise.all([
    db.select().from(tournaments).where(eq(tournaments.id, id)),
    db
      .select()
      .from(tournamentMatches)
      .where(eq(tournamentMatches.tournamentId, id))
      .orderBy(asc(tournamentMatches.round), asc(tournamentMatches.position)),
  ]);
  if (!t) throw notFound('Tournament not found');

  const postIds = rows.map((r) => r.rankiePostId).filter((x): x is string => !!x);

  // Vòng 2 (song song): mọi truy vấn phụ độc lập chạy CÙNG LÚC thay vì tuần tự
  // (trước đây ~8 round-trip nối tiếp tới Neon → chậm ~1-2s; nay còn ~2 vòng).
  const [allOpts, closesRows, voteRows, [{ cc } = { cc: 0 }], bmRows, shareCount] = await Promise.all([
    // 1 truy vấn gộp cho TẤT CẢ options mọi ván (thay cho N truy vấn matchVotes lẻ).
    postIds.length
      ? db.select({ rankieId: rankieOptions.rankieId, id: rankieOptions.id, position: rankieOptions.position, votes: rankieOptions.votes })
          .from(rankieOptions).where(inArray(rankieOptions.rankieId, postIds))
      : Promise.resolve([] as { rankieId: string; id: string; position: number; votes: number }[]),
    postIds.length
      ? db.select({ id: posts.id, closesAt: posts.closesAt, title: posts.title, caption: posts.caption }).from(posts).where(inArray(posts.id, postIds))
      : Promise.resolve([] as { id: string; closesAt: Date | null; title: string; caption: string | null }[]),
    viewerId && postIds.length
      ? db.select({ rankieId: votes.rankieId, optionIds: votes.optionIds }).from(votes)
          .where(and(eq(votes.userId, viewerId), inArray(votes.rankieId, postIds)))
      : Promise.resolve([] as { rankieId: string; optionIds: string[] | null }[]),
    db.select({ cc: count() }).from(comments).where(and(eq(comments.tournamentId, id), isNull(comments.deletedAt))),
    viewerId
      ? db.select({ userId: tournamentBookmarks.userId }).from(tournamentBookmarks)
          .where(and(eq(tournamentBookmarks.userId, viewerId), eq(tournamentBookmarks.tournamentId, id))).limit(1)
      : Promise.resolve([] as { userId: string }[]),
    countSharesOne(id), // lượt gửi giải qua tin nhắn
  ]);

  // voteMap (a=vị trí 0, b=vị trí 1) + posById — cùng dựng từ 1 mảng allOpts.
  const voteMap = new Map<string, { a: number; b: number }>();
  const posById = new Map<string, number>();
  const aByPost = new Map<string, number>();
  const bByPost = new Map<string, number>();
  for (const o of allOpts) {
    posById.set(o.id, o.position);
    if (o.position === 0) aByPost.set(o.rankieId, Number(o.votes));
    else if (o.position === 1) bByPost.set(o.rankieId, Number(o.votes));
  }
  for (const pid of postIds) voteMap.set(pid, { a: aByPost.get(pid) ?? 0, b: bByPost.get(pid) ?? 0 });

  const closesByPost = new Map<string, Date | null>();
  const postMetaById = new Map<string, { title: string; caption: string | null }>();
  for (const p of closesRows) { closesByPost.set(p.id, p.closesAt); postMetaById.set(p.id, { title: p.title, caption: p.caption }); }

  // Dự đoán của người xem trên mỗi ván ('a' | 'b') — dùng posById đã có, khỏi truy vấn thêm.
  const pickByPost = new Map<string, 'a' | 'b'>();
  for (const v of voteRows) {
    const oid = (v.optionIds || [])[0];
    const pos = oid ? posById.get(oid) : undefined;
    if (pos === 0) pickByPost.set(v.rankieId, 'a');
    else if (pos === 1) pickByPost.set(v.rankieId, 'b');
  }

  const settings = (t.settings as TournamentSettings) ?? {};
  const bookmarked = bmRows.length > 0;
  const maxRound = rows.reduce((m, r) => Math.max(m, r.round), 0);
  const needsSettle = !!planSettle(t, rows, voteMap, closesByPost);
  const view = {
    id: t.id,
    authorId: t.authorId,
    title: t.title,
    category: t.category,
    tags: Array.isArray(settings.tags) ? settings.tags : [],
    caption: settings.caption ?? null,
    media: settings.media ?? null,
    commentCount: Number(cc) || 0,
    shareCount,
    bookmarked,
    status: t.status,
    advanceMode: settings.advanceMode ?? 'vote',
    currentRound: t.currentRound,
    rounds: maxRound + 1,
    championRef: t.championRef,
    createdAt: t.createdAt.toISOString(),
    matches: rows.map((r) => ({
      round: r.round,
      position: r.position,
      aRef: r.aRef,
      bRef: r.bRef,
      rankiePostId: r.rankiePostId,
      winnerRef: r.winnerRef,
      votes: r.rankiePostId ? voteMap.get(r.rankiePostId) ?? { a: 0, b: 0 } : { a: 0, b: 0 },
      myPick: r.rankiePostId ? pickByPost.get(r.rankiePostId) ?? null : null,
      opensAt: r.opensAt ? r.opensAt.toISOString() : null,
      closesAt: r.rankiePostId ? (closesByPost.get(r.rankiePostId)?.toISOString() ?? null) : null,
      title: r.rankiePostId ? (postMetaById.get(r.rankiePostId)?.title ?? null) : null, // #13
      caption: r.rankiePostId ? (postMetaById.get(r.rankiePostId)?.caption ?? null) : null, // #13
    })),
  };
  return { view, needsSettle };
}

// Chủ giải hẹn lịch một trận: giờ MỞ (opensAt trên match) + giờ ĐÓNG (closesAt trên
// rankie ván). Chỉ cập nhật field được gửi (undefined = giữ nguyên).
export async function setMatchSchedule(
  id: string,
  viewerId: string,
  round: number,
  position: number,
  sched: { opensAt?: Date | null; closesAt?: Date | null },
) {
  const [t] = await db.select().from(tournaments).where(eq(tournaments.id, id));
  if (!t) throw notFound('Tournament not found');
  if (t.authorId !== viewerId) throw forbidden('Chỉ chủ giải mới đặt lịch được');
  const [m] = await db
    .select()
    .from(tournamentMatches)
    .where(and(eq(tournamentMatches.tournamentId, id), eq(tournamentMatches.round, round), eq(tournamentMatches.position, position)));
  if (!m) throw notFound('Không tìm thấy trận');
  if (!m.rankiePostId) throw badRequest('Trận chưa có sẵn để đặt lịch');
  // Trận đã có người thắng thì KHÔNG mở lại (lên sóng/hẹn giờ/gia hạn) — tránh cảnh đã chốt
  // bên thắng rồi vẫn cho vote tiếp, ra kết quả ngược (vd 1:0 mà bên 0 thắng).
  if (m.winnerRef) throw badRequest('Trận đã có kết quả — không thể lên sóng lại');
  if (sched.closesAt !== undefined) await db.update(posts).set({ closesAt: sched.closesAt }).where(eq(posts.id, m.rankiePostId));
  if (sched.opensAt !== undefined) {
    // Đồng bộ opensAt lên CẢ tournamentMatches (bảng nhánh) LẪN posts (để feed + chi tiết ván
    // chặn/mở bình chọn nhất quán). opensAt = null nghĩa là "chưa lên sóng" → không hiện ở feed,
    // không vote được (trận vòng 1 mặc định null = chưa auto-live; chủ giải bấm Lên sóng để mở).
    await db.update(tournamentMatches).set({ opensAt: sched.opensAt }).where(eq(tournamentMatches.id, m.id));
    await db.update(posts).set({ opensAt: sched.opensAt }).where(eq(posts.id, m.rankiePostId));
  }
  return getTournament(id, viewerId);
}

// Mở cùng lúc mọi trận chưa lên sóng của một vòng (khỏi phải chạm từng trận).
export async function openRound(id: string, viewerId: string, round: number, hours: number) {
  const [t] = await db.select({ authorId: tournaments.authorId }).from(tournaments).where(eq(tournaments.id, id));
  if (!t) throw notFound('Tournament not found');
  if (t.authorId !== viewerId) throw forbidden('Chỉ chủ giải mới mở vòng được');
  const now = new Date();
  await db.transaction(async (tx) => {
    const opened = await tx
      .update(tournamentMatches)
      .set({ opensAt: now })
      .where(and(eq(tournamentMatches.tournamentId, id), eq(tournamentMatches.round, round), isNotNull(tournamentMatches.rankiePostId), isNull(tournamentMatches.winnerRef), isNull(tournamentMatches.opensAt)))
      .returning({ postId: tournamentMatches.rankiePostId });
    if (!opened.length) throw badRequest('Vòng này không còn trận nào chờ mở');
    await tx.update(posts).set({ opensAt: now, closesAt: new Date(now.getTime() + hours * 3600e3), live: true }).where(inArray(posts.id, opened.map((x) => x.postId as string)));
  });
  return getTournament(id, viewerId);
}

// Chủ giải tuỳ chỉnh GIAO DIỆN một trận: tên/ảnh/emoji/màu của mỗi đấu thủ. Cập nhật
// cả aRef/bRef (bảng nhánh) lẫn 2 lựa chọn của rankie ván + tiêu đề bài. Chỉ đổi field gửi lên.
export interface MatchContestantPatch {
  name?: string;
  imageUrl?: string | null;
  emoji?: string | null;
  color?: string | null;
  desc?: string | null;
}
export async function customizeMatch(
  id: string,
  viewerId: string,
  round: number,
  position: number,
  patch: { a?: MatchContestantPatch; b?: MatchContestantPatch; title?: string | null; caption?: string | null },
) {
  const [t] = await db.select().from(tournaments).where(eq(tournaments.id, id));
  if (!t) throw notFound('Tournament not found');
  if (t.authorId !== viewerId) throw forbidden('Chỉ chủ giải mới tuỳ chỉnh được');
  const [m] = await db
    .select()
    .from(tournamentMatches)
    .where(and(eq(tournamentMatches.tournamentId, id), eq(tournamentMatches.round, round), eq(tournamentMatches.position, position)));
  if (!m) throw notFound('Không tìm thấy trận');

  const merge = (ref: Contestant | null, p?: MatchContestantPatch): Contestant | null => {
    if (!ref) return ref;
    if (!p) return ref;
    return {
      ...ref,
      name: p.name !== undefined && p.name.trim() ? p.name.trim() : ref.name,
      imageUrl: p.imageUrl !== undefined ? p.imageUrl : ref.imageUrl,
      // Đặt ảnh mới mà không chọn emoji → bỏ emoji cũ (ảnh luôn được ưu tiên hiển thị).
      emoji: p.emoji !== undefined ? p.emoji : p.imageUrl ? null : ref.emoji,
      color: p.color !== undefined ? p.color : ref.color,
      desc: p.desc !== undefined ? p.desc : ref.desc, // #14
    };
  };
  const newA = merge(m.aRef as Contestant | null, patch.a);
  const newB = merge(m.bRef as Contestant | null, patch.b);
  await db.update(tournamentMatches).set({ aRef: newA, bRef: newB }).where(eq(tournamentMatches.id, m.id));

  // Đồng bộ vào 2 lựa chọn của rankie ván (nếu đã có bài) + tiêu đề/mô tả (#13).
  if (m.rankiePostId) {
    const applyOpt = async (pos: number, ref: Contestant | null) => {
      if (!ref) return;
      await db
        .update(rankieOptions)
        .set({ label: ref.name, imageUrl: ref.imageUrl ?? null, emoji: ref.imageUrl ? null : ref.emoji ?? null, color: ref.color ?? undefined })
        .where(and(eq(rankieOptions.rankieId, m.rankiePostId!), eq(rankieOptions.position, pos)));
    };
    if (patch.a) await applyOpt(0, newA);
    if (patch.b) await applyOpt(1, newB);
    // #13: chủ post tự đặt TIÊU ĐỀ (title) / MÔ TẢ (caption) cho trận. Chỉ auto "A vs B" khi
    // KHÔNG đặt title thủ công (patch.title === undefined) — để trận vẫn có title mặc định.
    const postPatch: Record<string, unknown> = {};
    if (patch.title !== undefined) postPatch.title = (patch.title && patch.title.trim()) ? patch.title.trim() : `${newA?.name ?? '?'} vs ${newB?.name ?? '?'}`;
    else if ((patch.a || patch.b) && newA && newB) postPatch.title = `${newA.name} vs ${newB.name}`;
    if (patch.caption !== undefined) postPatch.caption = patch.caption ?? null;
    if (Object.keys(postPatch).length) await db.update(posts).set(postPatch).where(eq(posts.id, m.rankiePostId));
  }
  return getTournament(id, viewerId);
}

// #14: chủ giải đặt MÔ TẢ cho một đấu thủ (theo tên) — áp dụng cho MỌI trận có đấu thủ đó.
export async function setContestantDesc(id: string, viewerId: string, name: string, desc: string | null) {
  const [t] = await db.select().from(tournaments).where(eq(tournaments.id, id));
  if (!t) throw notFound('Tournament not found');
  if (t.authorId !== viewerId) throw forbidden('Chỉ chủ giải mới sửa được đấu thủ');
  const rows = await db.select().from(tournamentMatches).where(eq(tournamentMatches.tournamentId, id));
  const clean = desc && desc.trim() ? desc.trim().slice(0, 500) : null;
  for (const m of rows) {
    const a = m.aRef as Contestant | null;
    const b = m.bRef as Contestant | null;
    const na = a && a.name === name ? { ...a, desc: clean } : a;
    const nb = b && b.name === name ? { ...b, desc: clean } : b;
    if (na !== a || nb !== b) await db.update(tournamentMatches).set({ aRef: na, bRef: nb }).where(eq(tournamentMatches.id, m.id));
  }
  return getTournament(id, viewerId);
}

// Chủ giải nhập/ sửa KẾT QUẢ THẬT của một trận (giải dự đoán). Không tự đẩy vòng;
// dùng cho hiển thị đúng/sai + để "Chốt vòng" ở chế độ 'result' lấy làm căn cứ.
export async function setMatchResult(id: string, viewerId: string, round: number, position: number, winner: 'a' | 'b') {
  const [t] = await db.select().from(tournaments).where(eq(tournaments.id, id));
  if (!t) throw notFound('Tournament not found');
  if (t.authorId !== viewerId) throw forbidden('Chỉ chủ giải mới nhập được kết quả');
  const [m] = await db
    .select()
    .from(tournamentMatches)
    .where(and(eq(tournamentMatches.tournamentId, id), eq(tournamentMatches.round, round), eq(tournamentMatches.position, position)));
  if (!m) throw notFound('Không tìm thấy trận');
  const winnerRef = (winner === 'a' ? m.aRef : m.bRef) as Contestant | null;
  if (!winnerRef) throw badRequest('Trận chưa đủ 2 đối thủ');
  await db.transaction(async (tx) => {
    await tx.update(tournamentMatches).set({ winnerRef }).where(eq(tournamentMatches.id, m.id));
    // #6: đã có người thắng → ĐÓNG ván (chapter) để không còn "live" mâu thuẫn với kết quả.
    if (m.rankiePostId) await tx.update(posts).set({ closesAt: new Date(), live: false }).where(eq(posts.id, m.rankiePostId));
    // #7: điền tên đội thắng sang ô vòng sau NGAY (chưa tạo ván — chủ giải mở sau ở bước đệm).
    const allRows = await tx.select().from(tournamentMatches).where(eq(tournamentMatches.tournamentId, id));
    const maxRound = allRows.reduce((mx, x) => Math.max(mx, x.round), 0);
    if (round < maxRound) {
      const next = allRows.find((x) => x.round === round + 1 && x.position === Math.floor(position / 2));
      if (next) {
        const patch = position % 2 === 0 ? { aRef: winnerRef } : { bRef: winnerRef };
        await tx.update(tournamentMatches).set(patch as never).where(eq(tournamentMatches.id, next.id));
      }
    } else {
      // Trận CHUNG KẾT: chọn người thắng = nhà vô địch.
      await tx.update(tournaments).set({ championRef: winnerRef, status: 'done' }).where(eq(tournaments.id, id));
    }
  });
  return getTournament(id, viewerId);
}

// Chốt vòng hiện tại: quyết định thắng theo phiếu, sinh cặp đấu (rankie) vòng sau.
export async function advanceRound(id: string, viewerId: string) {
  const [t] = await db.select().from(tournaments).where(eq(tournaments.id, id));
  if (!t) throw notFound('Tournament not found');
  if (t.authorId !== viewerId) throw forbidden('Chỉ chủ giải mới chốt được vòng');
  if (t.status === 'done') return getTournament(id);

  const r = t.currentRound;
  const rows = await db
    .select()
    .from(tournamentMatches)
    .where(eq(tournamentMatches.tournamentId, id))
    .orderBy(asc(tournamentMatches.round), asc(tournamentMatches.position));
  const maxRound = rows.reduce((m, x) => Math.max(m, x.round), 0);
  const cur = rows.filter((x) => x.round === r).sort((x, y) => x.position - y.position);
  const settings = (t.settings as TournamentSettings) ?? {};
  const mode = settings.advanceMode ?? 'vote';
  // Giải dự đoán: phải nhập KẾT QUẢ THẬT cho mọi trận trước khi chốt vòng.
  if (mode === 'result') {
    const missing = cur.some((m) => m.rankiePostId && !m.winnerRef);
    if (missing) throw badRequest('Hãy nhập kết quả thật cho tất cả các trận trước khi chốt vòng');
  }
  // Giải bình chọn: trận HOÀ (bằng phiếu, kể cả 0:0) KHÔNG tự chốt bên nào — chủ giải phải
  // chọn bên đi tiếp (hoặc gia hạn thời gian) trước, tránh đẩy đại một bên khi hoà.
  if (mode === 'vote') {
    let ties = 0;
    for (const m of cur) {
      if (m.winnerRef || !m.rankiePostId || !m.aRef || !m.bRef) continue;
      const v = await matchVotes(m.rankiePostId);
      if (v.a === v.b) ties += 1;
    }
    if (ties) throw badRequest(`Có ${ties} trận HOÀ — hãy chọn bên đi tiếp hoặc gia hạn thời gian trước khi chốt vòng`);
  }

  await db.transaction(async (tx) => {
    // 1) quyết định thắng cho các ván vòng r (byes đã có winnerRef sẵn).
    // Chế độ 'result': winnerRef do chủ giải nhập (đã kiểm ở trên) → không đụng.
    // Chế độ 'vote': ván chưa có winnerRef thì quyết theo phiếu.
    for (const m of cur) {
      if (!m.winnerRef && m.rankiePostId && mode === 'vote') {
        const v = await matchVotes(m.rankiePostId);
        const winner = (v.a >= v.b ? m.aRef : m.bRef) as Contestant | null;
        m.winnerRef = winner;
        await tx.update(tournamentMatches).set({ winnerRef: winner }).where(eq(tournamentMatches.id, m.id));
        // #6: đóng ván khi đã chốt người thắng → chapter hết "live".
        await tx.update(posts).set({ closesAt: new Date(), live: false }).where(eq(posts.id, m.rankiePostId));
      }
    }

    if (r >= maxRound) {
      // vòng cuối → nhà vô địch
      await tx
        .update(tournaments)
        .set({ championRef: cur[0]?.winnerRef ?? null, status: 'done' })
        .where(eq(tournaments.id, id));
      return;
    }

    // 2) đẩy đối thủ thắng lên vòng sau
    const next = rows.filter((x) => x.round === r + 1).sort((x, y) => x.position - y.position);
    cur.forEach((m, i) => {
      const nm = next[Math.floor(i / 2)];
      if (!nm) return;
      if (i % 2 === 0) nm.aRef = m.winnerRef as never;
      else nm.bRef = m.winnerRef as never;
    });
    const settings = (t.settings as TournamentSettings) ?? {};
    const meta: MatchMeta = { ...settings, category: t.category };
    // Vị trí kế tiếp trong series của giải (chương mới nối vào cuối).
    let seriesPos = 0;
    if (settings.seriesId) {
      const [row] = await tx.select({ m: max(seriesPosts.position) }).from(seriesPosts).where(eq(seriesPosts.seriesId, settings.seriesId));
      seriesPos = (row?.m ?? -1) + 1;
    }
    for (const nm of next) {
      const a = nm.aRef as Contestant | null;
      const b = nm.bRef as Contestant | null;
      let rankiePostId = nm.rankiePostId;
      let winnerRef = nm.winnerRef as Contestant | null;
      if (a && b && !rankiePostId) {
        rankiePostId = await createMatchRankie(tx, t.authorId, a, b, meta);
        if (settings.seriesId) await tx.insert(seriesPosts).values({ seriesId: settings.seriesId, postId: rankiePostId, position: seriesPos++ });
      } else if (a && !b) winnerRef = a;
      else if (!a && b) winnerRef = b;
      await tx
        .update(tournamentMatches)
        .set({ aRef: a ?? null, bRef: b ?? null, rankiePostId, winnerRef })
        .where(eq(tournamentMatches.id, nm.id));
    }
    await tx.update(tournaments).set({ currentRound: r + 1 }).where(eq(tournaments.id, id));
  });

  return getTournament(id);
}

export async function listMyTournaments(authorId: string) {
  const rows = await db
    .select({ id: tournaments.id, title: tournaments.title, status: tournaments.status, currentRound: tournaments.currentRound, createdAt: tournaments.createdAt })
    .from(tournaments)
    .where(eq(tournaments.authorId, authorId))
    .orderBy(asc(tournaments.createdAt));
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

// Danh sách giải đấu cho FEED (mỗi giải = 1 thẻ). Kèm tác giả + tóm tắt số vòng/số ván
// + tổng phiếu, để web render thẻ giải mà không cần nạp cả bảng phân nhánh.
export async function listTournamentFeed(limit = 30, viewerId?: string, onlyIds?: string[]) {
  if (onlyIds && !onlyIds.length) return [];
  const tRows = await db
    .select({ t: tournaments, author: users })
    .from(tournaments)
    .leftJoin(users, eq(users.id, tournaments.authorId))
    // Giải của người đã chặn (2 chiều) / đã ẩn không lên feed (3 điều kiện theo tác giả).
    .where(and(
      onlyIds ? inArray(tournaments.id, onlyIds) : undefined, // tìm kiếm: chỉ các giải khớp
      isNull(users.suspendedAt), // chủ giải bị khoá → ẩn giải
      ...(viewerId ? feedExclusions(viewerId, tournaments.authorId, tournaments.id).slice(0, 3) : []),
    ))
    .orderBy(desc(tournaments.createdAt))
    .limit(limit);
  const ids = tRows.map((r) => r.t.id);
  if (!ids.length) return [];
  // Các số liệu kèm theo hỏi song song: một lượt thay cho năm lượt nối tiếp.
  const [bmRows, matchRows, ccRows, sharesBy] = await Promise.all([
    viewerId
      ? db
          .select({ tid: tournamentBookmarks.tournamentId })
          .from(tournamentBookmarks)
          .where(and(eq(tournamentBookmarks.userId, viewerId), inArray(tournamentBookmarks.tournamentId, ids)))
      : [],
    db
      .select({
        tid: tournamentMatches.tournamentId,
        round: tournamentMatches.round,
        postId: tournamentMatches.rankiePostId,
        pos: tournamentMatches.position,
        a: tournamentMatches.aRef,
        b: tournamentMatches.bRef,
        votes: sql<number>`COALESCE((SELECT SUM(ro.votes) FROM rankie_options ro WHERE ro.rankie_id = ${tournamentMatches.rankiePostId}), 0)`.mapWith(Number),
      })
      .from(tournamentMatches)
      .where(inArray(tournamentMatches.tournamentId, ids)),
    // Số bình luận mỗi giải (không tính đã xoá).
    db.select({ tid: comments.tournamentId, c: count() }).from(comments).where(and(inArray(comments.tournamentId, ids), isNull(comments.deletedAt))).groupBy(comments.tournamentId),
    countShares(ids), // lượt gửi giải qua tin nhắn
  ]);
  const bookmarkedSet = new Set(bmRows.map((b) => b.tid));

  const agg = new Map<string, { rounds: number; matchCount: number; votes: number }>();
  for (const m of matchRows) {
    const a = agg.get(m.tid) ?? { rounds: 0, matchCount: 0, votes: 0 };
    a.rounds = Math.max(a.rounds, m.round + 1);
    if (m.postId) { a.matchCount++; a.votes += m.votes; }
    agg.set(m.tid, a);
  }
  const ccBy = new Map(ccRows.map((r) => [r.tid as string, Number(r.c)]));
  // Ảnh hai đấu thủ đầu của vòng đang đấu, để thẻ giải nào cũng có hình.
  const facesOf = (tid: string, round: number) =>
    matchRows
      .filter((m) => m.tid === tid && m.round === round)
      .sort((x, y) => x.pos - y.pos)
      .flatMap((m) => [m.a, m.b].map((ref) => (ref as { imageUrl?: string } | null)?.imageUrl))
      .filter((u): u is string => !!u && !/\.(mp4|mov|webm|m4v)(\?|$)/i.test(u) && !/\/video\/upload\//.test(u))
      .slice(0, 2);

  return tRows.map((r) => {
    const a = agg.get(r.t.id) ?? { rounds: 0, matchCount: 0, votes: 0 };
    const settings = (r.t.settings as TournamentSettings) ?? {};
    return {
      id: r.t.id,
      type: 'tournament' as const,
      title: r.t.title,
      category: r.t.category,
      tags: Array.isArray(settings.tags) ? settings.tags : [],
      media: settings.media ?? null,
      status: r.t.status,
      currentRound: r.t.currentRound,
      championRef: r.t.championRef,
      rounds: a.rounds,
      matchCount: a.matchCount,
      faces: facesOf(r.t.id, r.t.currentRound),
      totalVotes: a.votes,
      commentCount: ccBy.get(r.t.id) ?? 0,
      shareCount: sharesBy.get(r.t.id) ?? 0,
      bookmarked: bookmarkedSet.has(r.t.id),
      createdAt: r.t.createdAt.toISOString(),
      author: r.author ? toPublicUser(r.author) : null,
    };
  });
}

// Bật/tắt đánh dấu (lưu) một giải đấu cho người dùng. Trả trạng thái mới.
export async function toggleTournamentBookmark(userId: string, tournamentId: string): Promise<{ bookmarked: boolean }> {
  const [t] = await db.select({ id: tournaments.id }).from(tournaments).where(eq(tournaments.id, tournamentId));
  if (!t) throw notFound('Tournament not found');
  const [existing] = await db
    .select({ userId: tournamentBookmarks.userId })
    .from(tournamentBookmarks)
    .where(and(eq(tournamentBookmarks.userId, userId), eq(tournamentBookmarks.tournamentId, tournamentId)))
    .limit(1);
  if (existing) {
    await db
      .delete(tournamentBookmarks)
      .where(and(eq(tournamentBookmarks.userId, userId), eq(tournamentBookmarks.tournamentId, tournamentId)));
    return { bookmarked: false };
  }
  await db.insert(tournamentBookmarks).values({ userId, tournamentId }).onConflictDoNothing();
  return { bookmarked: true };
}
