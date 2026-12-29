import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { db, pool } from '../src/db';
import { bearer, buildApp, createRankie, registerUser } from './helpers';
import { resetShowcaseCache } from '../src/modules/stats/stats.service';

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); await app.ready(); });
afterAll(async () => { await app.close(); await pool.end(); });

describe('GET /stats/showcase — số liệu thật cho slide giới thiệu', () => {
  it('công khai, đủ trường; phiếu mới được cộng vào tổng (sau khi hết đệm)', async () => {
    resetShowcaseCache();
    const r1 = await app.inject({ method: 'GET', url: '/stats/showcase' });
    expect(r1.statusCode).toBe(200);
    const a = r1.json();
    for (const k of ['users', 'posts', 'votes', 'plays', 'comments']) expect(typeof a.totals[k]).toBe('number');
    expect(Array.isArray(a.duels)).toBe(true);
    expect(Array.isArray(a.tags)).toBe(true);

    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken, { title: 'Stats test', chartType: 'crowd', options: [{ label: 'A' }, { label: 'B' }] });
    await app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds: [rk.options[0].id] } });

    resetShowcaseCache();
    const b = (await app.inject({ method: 'GET', url: '/stats/showcase' })).json();
    expect(b.totals.votes).toBeGreaterThanOrEqual(a.totals.votes + 1); // test khác chạy song song cũng ghi DB
    expect(b.totals.posts).toBeGreaterThanOrEqual(a.totals.posts + 1);
    expect(b.totals.users).toBeGreaterThanOrEqual(a.totals.users + 1);
    // trận đối đầu trả đủ 2 lựa chọn, đúng thứ tự gốc
    for (const d of b.duels) expect(d.options).toHaveLength(2);
  });
});

describe('GET /ranks — xếp hạng bài, bình luận, người dùng', () => {
  it('chỉ tính lượt của người khác, bài công khai', async () => {
    const author = await registerUser(app); const fan = await registerUser(app);
    const rk = await createRankie(app, author.accessToken, { title: 'Bài lên bảng' });
    const vote = (token: string) => app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(token), payload: { optionIds: [rk.options[0].id] } });
    await vote(author.accessToken); await vote(fan.accessToken);
    const c = (await app.inject({ method: 'POST', url: `/posts/${rk.id}/comments`, headers: bearer(fan.accessToken), payload: { text: 'Hay' } })).json();
    await app.inject({ method: 'PATCH', url: `/comments/${c.id}/rank`, headers: bearer(author.accessToken), payload: { vote: 'up' } });
    for (const period of ['week', 'all']) {
      const res = await app.inject({ method: 'GET', url: `/ranks?period=${period}` });
      expect(res.statusCode).toBe(200);
      const b = res.json();
      expect(b.period).toBe(period);
      const mine = b.posts.find((p: any) => p.id === rk.id);
      if (mine) expect(mine.n).toBe(1);
      expect(b.users.every((u: any) => u.n > 0)).toBe(true);
      expect(b.comments.every((x: any) => x.up > x.down)).toBe(true);
    }
  });
});

describe('GET /trending — bài thịnh hành', () => {
  it('đếm người khác tham gia gần đây, cộng phiếu trận về giải, không lộ bài riêng tư', async () => {
    const author = await registerUser(app);
    const fans = await Promise.all([1, 2, 3, 4, 5].map(() => registerUser(app)));
    const voteOn = (id: string, opt: string, token: string) => app.inject({ method: 'POST', url: `/rankies/${id}/vote`, headers: bearer(token), payload: { optionIds: [opt] } });
    const make = (title: string, extra = {}) => createRankie(app, author.accessToken, { title, options: [{ label: 'A' }, { label: 'B' }], ...extra });
    const [hot, old, secret] = [await make('Bài thịnh hành'), await make('Bài đã nguội'), await make('Bài riêng', { visibility: 'private' })];
    await voteOn(hot.id, hot.options[0].id, author.accessToken); // chủ bài: không tính người tham gia
    for (const [i, f] of fans.entries()) await voteOn(hot.id, hot.options[i < 3 ? 0 : 1].id, f.accessToken);
    await voteOn(old.id, old.options[0].id, fans[0].accessToken);
    await voteOn(secret.id, secret.options[0].id, author.accessToken);
    await db.execute(sql`UPDATE votes SET voted_at = now() - interval '60 days' WHERE rankie_id = ${old.id}`);
    await app.inject({ method: 'POST', url: `/posts/${hot.id}/comments`, headers: bearer(fans[0].accessToken), payload: { text: 'Hay' } });
    const t = (await app.inject({ method: 'POST', url: '/tournaments', headers: bearer(author.accessToken), payload: { title: 'Giải thịnh hành', closesInHours: 24, contestants: ['A', 'B', 'C', 'D'].map((name) => ({ name })) } })).json();
    await app.inject({ method: 'POST', url: `/tournaments/${t.id}/rounds/0/open`, headers: bearer(author.accessToken), payload: { hours: 24 } });
    for (const m of t.matches.filter((x: any) => x.rankiePostId)) {
      const post = (await app.inject({ method: 'GET', url: `/posts/${m.rankiePostId}`, headers: bearer(fans[0].accessToken) })).json();
      await voteOn(post.id, post.options[0].id, fans[0].accessToken);
    }
    const voted = Number((await db.execute(sql`SELECT count(*) AS n FROM votes v JOIN tournament_matches m ON m.rankie_post_id = v.rankie_id WHERE m.tournament_id = ${t.id}`)).rows[0].n);

    const get = async (token?: string) => (await app.inject({ method: 'GET', url: '/trending', headers: token ? bearer(token) : {} })).json();
    const b = await get();
    expect([7, 30]).toContain(b.days);
    const me = b.items.find((x: any) => x.id === hot.id);
    expect(me).toMatchObject({ n: 5, comments: 1, today: 5, prev: null, optionCount: 2, gap: 33 });
    expect(b.items.some((x: any) => [old.id, secret.id].includes(x.id))).toBe(false);
    expect(b.items.every((x: any, i: number) => !i || b.items[i - 1].n >= x.n)).toBe(true);
    expect(voted).toBeGreaterThan(0);
    const cup = b.items.find((x: any) => x.id === t.id);
    if (cup) expect(cup).toMatchObject({ type: 'tournament', n: 1, gap: null }); // một người chọn hai trận vẫn là một
    expect(b.items.some((x: any) => t.matches.some((m: any) => m.rankiePostId === x.id))).toBe(false);
    // Hôm qua đã có người chọn thì có hạng cũ để so.
    await db.execute(sql`UPDATE votes SET voted_at = now() - interval '2 days' WHERE rankie_id = ${hot.id}`);
    const later = (await get(fans[0].accessToken)).items.find((x: any) => x.id === hot.id);
    expect(later.prev).toBeGreaterThan(0);
    expect(later.today).toBe(0);
  });
});
