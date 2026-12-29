import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { pool, db } from '../src/db';
import { deckOptions, deckQuestions, passwordResets, pathEndings, pathQuestions, posts, rankieOptions, series, seriesPosts, tournaments, users } from '../src/db/schema';
import { buildApp, registerUser, bearer } from './helpers';
import { ensureClassics, LEGACY_CLASSICS_SERIES, RETIRED_MATCHUPS } from '../src/modules/classics/classics';
import { advanceDemoTournament, DEMO_SERIES, DEMO_TOURNAMENT } from '../src/modules/classics/demo';
import { getDailyQuestion } from '../src/modules/feed/feed.service';
import { outbox } from '../src/lib/mailer';

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); await app.ready(); });
afterAll(async () => { await app.close(); await pool.end(); });

describe('nội dung kinh điển của @rankev', () => {
  it('tạo series đối đầu + path/survey/exam; chạy lại không tạo trùng; người dùng bình chọn được', async () => {
    await db.update(users).set({ passwordHash: null }).where(eq(users.handle, 'rankev'));
    await ensureClassics();
    expect(await ensureClassics()).toBe(0); // idempotent

    const [official] = await db.select().from(users).where(eq(users.handle, 'rankev'));
    expect(official.verified).toBe(true);
    expect(official.passwordHash).toBeNull(); // không ai đăng nhập được
    // không gom series: mỗi trận là một bài riêng, gắn #kinhdien
    expect((await db.select().from(series).where(eq(series.name, LEGACY_CLASSICS_SERIES))).length).toBe(0);
    const mine = (await db.select({ type: posts.type, deckMode: posts.deckMode, chartType: posts.chartType, tags: posts.tags, id: posts.id, deletedAt: posts.deletedAt }).from(posts).where(eq(posts.authorId, official.id))).filter((p) => !p.deletedAt);
    const duels = mine.filter((p) => ['head_to_head', 'tug', 'hp', 'scale', 'crowd'].includes(p.chartType!) && Array.isArray(p.tags) && (p.tags as string[]).includes('kinhdien'));
    expect(duels.length).toBeGreaterThanOrEqual(9);
    // các trận đã bỏ không còn hiển thị (xoá mềm)
    const retired = await db.select({ deletedAt: posts.deletedAt }).from(posts).where(and(eq(posts.authorId, official.id), inArray(posts.title, RETIRED_MATCHUPS)));
    expect(retired.every((r) => r.deletedAt !== null)).toBe(true);
    const linked = await db.select().from(seriesPosts).where(inArray(seriesPosts.postId, duels.map((d) => d.id)));
    expect(linked.length).toBe(0);
    expect(mine.filter((p) => p.type === 'path').length).toBe(3);
    expect(mine.filter((p) => p.deckMode === 'exam').length).toBe(2);
    expect(mine.filter((p) => p.deckMode === 'survey').length).toBe(2);

    // người dùng thật bình chọn trận đầu tiên — không có phiếu giả từ trước
    const u = await registerUser(app);
    const [pho] = await db.select().from(posts).where(eq(posts.title, 'Phở hay Bún chả?'));
    const rk = (await app.inject({ method: 'GET', url: `/posts/${pho.id}`, headers: bearer(u.accessToken) })).json();
    const before = rk.options.reduce((s: number, o: { votes: number }) => s + o.votes, 0);
    const v = await app.inject({ method: 'POST', url: `/rankies/${pho.id}/vote`, headers: bearer(u.accessToken), payload: { optionIds: [rk.options[0].id] } });
    expect(v.statusCode).toBe(200);
    expect(v.json().options.reduce((s: number, o: { votes: number }) => s + o.votes, 0)).toBe(before + 1);

    // không ai đăng ký được handle "rankev"
    const reg = await app.inject({ method: 'POST', url: '/auth/register', payload: { email: `x${Date.now()}@t.local`, password: 'supersecret', handle: 'Rankev', name: 'Giả mạo' } });
    expect(reg.statusCode).toBe(409);
  });

  it('bài giới thiệu: bộ Tết 3 phần, giải meme mở sẵn vòng 1; vòng xong thì tự mở vòng sau, hoà thì thêm giờ', async () => {
    await ensureClassics();
    const [official] = await db.select().from(users).where(eq(users.handle, 'rankev'));
    const [ser] = await db.select().from(series).where(and(eq(series.name, DEMO_SERIES), eq(series.authorId, official.id)));
    expect((await db.select().from(seriesPosts).where(eq(seriesPosts.seriesId, ser.id))).length).toBe(3);
    await db.delete(tournaments).where(and(eq(tournaments.authorId, official.id), eq(tournaments.title, DEMO_TOURNAMENT)));
    await ensureClassics();
    const [t] = await db.select().from(tournaments).where(and(eq(tournaments.authorId, official.id), eq(tournaments.title, DEMO_TOURNAMENT)));
    const read = async () => (await app.inject({ method: 'GET', url: `/tournaments/${t.id}` })).json();
    let d = await read();
    const r0 = () => d.matches.filter((m: { round: number }) => m.round === 0);
    expect(r0()).toHaveLength(4);
    expect(r0().every((m: { opensAt: string | null; votes: { a: number; b: number } }) => m.opensAt && m.votes.a + m.votes.b === 0)).toBe(true);
    // 3 trận có người thắng, 1 trận hoà
    const u = await registerUser(app);
    const past = new Date(Date.now() - 1000);
    for (const [i, m] of r0().entries()) {
      if (i < 3) {
        const rk = (await app.inject({ method: 'GET', url: `/posts/${m.rankiePostId}`, headers: bearer(u.accessToken) })).json();
        expect((await app.inject({ method: 'POST', url: `/rankies/${m.rankiePostId}/vote`, headers: bearer(u.accessToken), payload: { optionIds: [rk.options[1].id] } })).statusCode).toBe(200);
      }
      await db.update(posts).set({ closesAt: past }).where(eq(posts.id, m.rankiePostId));
    }
    await advanceDemoTournament(official.id);
    d = await read();
    expect(r0().filter((m: { winnerRef: unknown }) => m.winnerRef)).toHaveLength(3);
    const tie = r0().find((m: { winnerRef: unknown }) => !m.winnerRef);
    expect(new Date(tie.closesAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('gắn OFFICIAL_EMAIL → quên mật khẩu → đăng nhập được vào @rankev để tự đăng bài', async () => {
    const email = `brand_${Date.now()}@test.local`;
    process.env.OFFICIAL_EMAIL = email;
    await ensureClassics();
    delete process.env.OFFICIAL_EMAIL;
    // DB test dùng chung giữa các lần chạy: xoá lịch sử mã cũ (giới hạn 3 mã/giờ/tài khoản)
    const [off] = await db.select({ id: users.id }).from(users).where(eq(users.handle, 'rankev'));
    await db.delete(passwordResets).where(eq(passwordResets.userId, off.id));
    expect((await app.inject({ method: 'POST', url: '/auth/forgot', payload: { email } })).statusCode).toBe(204);
    const mail = [...outbox].reverse().find((m) => m.to === email && m.subject.includes('đặt lại mật khẩu'));
    const code = (mail!.text.match(/\b(\d{6})\b/) || [])[1];
    expect((await app.inject({ method: 'POST', url: '/auth/reset', payload: { email, code, password: 'MatKhauRankev1' } })).statusCode).toBe(204);
    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: 'MatKhauRankev1' } });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.handle).toBe('rankev');
    // dọn dẹp: trả @rankev về trạng thái không mật khẩu (DB test dùng chung giữa các lần chạy)
    await db.update(users).set({ passwordHash: null, email: 'official@rankev.local' }).where(eq(users.handle, 'rankev'));
  });

  it('thẻ gợi ý /feed/classics: chỉ trận #kinhdien của @rankev chưa vote; vote xong thì biến mất', async () => {
    await ensureClassics();
    const u = await registerUser(app);
    const get = async () => (await app.inject({ method: 'GET', url: '/feed/classics?limit=30', headers: bearer(u.accessToken) })).json().items as { id: string; title: string; tags: string[]; author: { handle: string } }[];
    const before = await get();
    expect(before.length).toBeGreaterThanOrEqual(9);
    expect(before.every((x) => x.author.handle === 'rankev' && x.tags.includes('kinhdien'))).toBe(true);
    // người thường gắn #kinhdien không lọt vào gợi ý
    const fake = await app.inject({ method: 'POST', url: '/posts', headers: bearer(u.accessToken), payload: { type: 'rankie', title: 'Giả kinh điển', votingType: 'single', chartType: 'head_to_head', tags: ['kinhdien'], options: [{ label: 'A' }, { label: 'B' }] } });
    expect(fake.statusCode).toBe(201);
    expect((await get()).some((x) => x.title === 'Giả kinh điển')).toBe(false);
    // vote một trận → không còn trong gợi ý
    const target = before[0];
    const full = (await app.inject({ method: 'GET', url: `/posts/${target.id}`, headers: bearer(u.accessToken) })).json();
    await app.inject({ method: 'POST', url: `/rankies/${target.id}/vote`, headers: bearer(u.accessToken), payload: { optionIds: [full.options[0].id] } });
    expect((await get()).some((x) => x.id === target.id)).toBe(false);
  });

  it('câu hỏi hôm nay: chung cho mọi người, giữ nguyên trong ngày, hôm sau đổi, tối thiểu là bài #kinhdien', async () => {
    await ensureClassics();
    const D = (iso: string) => getDailyQuestion(new Date(iso));
    // 2099: mọi bài đều đã có từ trước. 17:00 UTC = 0 giờ Việt Nam.
    const morning = await D('2099-05-01T17:00:00Z');
    const night = await D('2099-05-02T16:59:00Z');
    const next = await D('2099-05-02T17:00:00Z');
    expect(morning!.tags).toContain('kinhdien');
    expect(night!.id).toBe(morning!.id);
    expect(next!.id).not.toBe(morning!.id);
    const res = await app.inject({ method: 'GET', url: '/feed/daily' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty('item');
  });

  it('ảnh thật (Unsplash không ghi nguồn, Wikimedia có ghi nguồn); ảnh chủ app tự đổi thì không bị ghi đè', async () => {
    await ensureClassics();
    const [pho] = await db.select().from(posts).where(eq(posts.title, 'Phở hay Bún chả?'));
    const opts = await db.select().from(rankieOptions).where(eq(rankieOptions.rankieId, pho.id));
    expect(opts.every((o) => (o.imageUrl || '').includes('images.unsplash.com'))).toBe(true);
    expect(pho.caption).not.toContain('📷 Ảnh:'); // Unsplash: không cần dòng ghi nguồn
    const [messi] = await db.select().from(posts).where(eq(posts.title, 'Messi hay Ronaldo?'));
    expect(messi.caption).toContain('Wikimedia Commons'); // ảnh CC vẫn ghi nguồn
    // chủ app tự đổi ảnh Phở → khởi động lại không ghi đè
    const mine = 'https://example.com/pho-cua-toi.jpg';
    await db.update(rankieOptions).set({ imageUrl: mine }).where(eq(rankieOptions.id, opts.find((o) => o.label === 'Phở')!.id));
    await ensureClassics();
    const after = await db.select().from(rankieOptions).where(eq(rankieOptions.rankieId, pho.id));
    expect(after.find((o) => o.label === 'Phở')!.imageUrl).toBe(mine);
    // trận nào cũng phải có ảnh thật; trận nhân vật / thương hiệu (chỉ có emoji) đã gỡ
    const duelRows = await db.select({ url: rankieOptions.imageUrl }).from(rankieOptions).innerJoin(posts, eq(posts.id, rankieOptions.rankieId)).innerJoin(users, eq(users.id, posts.authorId))
      .where(and(eq(users.handle, 'rankev'), inArray(posts.chartType, ['head_to_head', 'tug', 'hp', 'scale', 'crowd']), isNull(posts.deletedAt)));
    expect(duelRows.filter((o) => (o.url || '').includes('twemoji'))).toHaveLength(0);
    // Path / Survey / Exam bản mới có ảnh; bản cũ chỉ có chữ đã gỡ
    const [official] = await db.select().from(users).where(eq(users.handle, 'rankev'));
    const specials = await db.select({ title: posts.title, media: posts.media, deletedAt: posts.deletedAt }).from(posts).where(and(eq(posts.authorId, official.id), inArray(posts.type, ['path', 'deck'])));
    for (const t of ['Nếu là một món ăn Việt, bạn sẽ là món gì?', 'Bạn có đang ngủ đủ giấc?', 'Nhìn ảnh, đoán địa danh Việt Nam']) {
      const p = specials.find((x) => x.title === t && !x.deletedAt);
      expect(p, t).toBeTruthy();
      expect(JSON.stringify(p!.media)).toContain('images.unsplash.com');
    }
    expect(specials.filter((x) => ['Bạn là món ăn Việt nào?', 'Giấc ngủ của bạn thế nào?', 'Bạn hiểu Việt Nam đến đâu?'].includes(x.title) && !x.deletedAt)).toHaveLength(0);
    // dọn: trả ảnh Phở về để lần chạy sau không lệch
    await db.update(rankieOptions).set({ imageUrl: null }).where(eq(rankieOptions.id, opts.find((o) => o.label === 'Phở')!.id));
  });

  it('nội dung mẫu: đề Toán 40 câu × 0,25 điểm (không bị làm tròn), truyện học đường 6 kết, WHO-5', async () => {
    await ensureClassics();
    const [official] = await db.select().from(users).where(eq(users.handle, 'rankev'));
    const mine = await db.select({ id: posts.id, title: posts.title, passingScore: posts.passingScore }).from(posts).where(eq(posts.authorId, official.id));
    const exam = mine.find((p) => p.title === 'Đề thi thử THPT môn Toán — 40 câu')!;
    expect(exam).toBeTruthy();
    const res = await app.inject({ method: 'GET', url: `/posts/${exam.id}` });
    const body = res.json();
    expect(body.questions).toHaveLength(40);
    expect(body.questions.every((q: { points: number }) => q.points === 0.25)).toBe(true);
    // API công khai giấu đáp án (chống gian lận) → kiểm tra trong DB: mỗi câu đúng 1 đáp án đúng
    const qs = await db.select({ id: deckQuestions.id }).from(deckQuestions).where(eq(deckQuestions.postId, exam.id));
    const rights = await db.select({ q: deckOptions.questionId }).from(deckOptions).where(and(inArray(deckOptions.questionId, qs.map((q) => q.id)), eq(deckOptions.correct, true)));
    expect(rights).toHaveLength(40);
    expect(new Set(rights.map((r) => r.q)).size).toBe(40);
    expect(Number(exam.passingScore)).toBe(5);
    expect(mine.some((p) => p.title === 'Ngày đầu ở trường Sakuragaoka 🌸')).toBe(true);
    expect(mine.some((p) => p.title === 'Chỉ số hạnh phúc WHO-5: 2 tuần qua bạn thế nào?')).toBe(true);
  });

  it('đổi ảnh truyện mẫu (vd sang tranh anime) → bài đã tạo tự cập nhật ảnh hệ thống', async () => {
    await ensureClassics();
    const [official] = await db.select().from(users).where(eq(users.handle, 'rankev'));
    const [p] = await db.select({ id: posts.id }).from(posts).where(and(eq(posts.authorId, official.id), eq(posts.title, 'Ngày đầu ở trường Sakuragaoka 🌸')));
    const [q] = await db.select().from(pathQuestions).where(and(eq(pathQuestions.postId, p.id), eq(pathQuestions.isEntry, true)));
    const [e] = await db.select().from(pathEndings).where(eq(pathEndings.postId, p.id)).limit(1);
    const oldScene = q.sceneImageUrl, oldEnd = e.imageUrl;
    // giả lập ảnh cũ trong DB khác bản định nghĩa → chạy lại phải đồng bộ về bản định nghĩa
    await db.update(pathQuestions).set({ sceneImageUrl: 'https://images.unsplash.com/photo-old?w=1080' }).where(eq(pathQuestions.id, q.id));
    await db.update(pathEndings).set({ imageUrl: null }).where(eq(pathEndings.id, e.id));
    await ensureClassics();
    expect((await db.select().from(pathQuestions).where(eq(pathQuestions.id, q.id)))[0].sceneImageUrl).toBe(oldScene);
    expect((await db.select().from(pathEndings).where(eq(pathEndings.id, e.id)))[0].imageUrl).toBe(oldEnd);
    // ảnh người dùng tự đặt (không phải ảnh hệ thống) thì giữ nguyên
    await db.update(pathQuestions).set({ sceneImageUrl: 'https://res.cloudinary.com/x/image/upload/mine.jpg' }).where(eq(pathQuestions.id, q.id));
    await ensureClassics();
    expect((await db.select().from(pathQuestions).where(eq(pathQuestions.id, q.id)))[0].sceneImageUrl).toBe('https://res.cloudinary.com/x/image/upload/mine.jpg');
    await db.update(pathQuestions).set({ sceneImageUrl: oldScene }).where(eq(pathQuestions.id, q.id));
  });
});
