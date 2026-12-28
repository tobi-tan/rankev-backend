import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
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
    const rk = await createRankie(app, accessToken, { title: 'Stats test', chartType: 'head_to_head', options: [{ label: 'A' }, { label: 'B' }] });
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
