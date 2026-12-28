import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from '../src/db';
import { buildFrames } from '../src/modules/rankies/insights';
import { bearer, buildApp, createRankie, registerUser } from './helpers';

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); await app.ready(); });
afterAll(async () => { await app.close(); });

const vote = (token: string, id: string, optionIds: string[]) =>
  app.inject({ method: 'POST', url: `/rankies/${id}/vote`, headers: bearer(token), payload: { optionIds } });
const insights = async (id: string, token?: string) => {
  const r = await app.inject({ method: 'GET', url: `/rankies/${id}/insights`, headers: token ? bearer(token) : {} });
  return { status: r.statusCode, body: r.json() };
};

describe('cuộc đua dựng từ nhật ký phiếu', () => {
  it('tính lùi đúng, đếm đúng số lần đổi ngôi', () => {
    const H = 3600e3;
    const r = buildFrames({ a: 5, b: 6 }, [
      { optionId: 'a', delta: 5, at: 10 * H },
      { optionId: 'b', delta: 6, at: 50 * H },
    ], 0, 60 * H);
    expect(r.frames).toHaveLength(7);
    expect(r.frames[0].votes).toEqual({ a: 0, b: 0 });
    expect(r.frames[2].votes).toEqual({ a: 5, b: 0 });
    expect(r.frames[6].votes).toEqual({ a: 5, b: 6 });
    expect(r.leadChanges).toBe(1);
    expect(r.dayAgo).toEqual({ a: 5, b: 0 });
  });
});

describe('bình chọn kiểu xếp hạng', () => {
  it('cộng điểm theo hạng, xếp lại và huỷ đều trả về đúng', async () => {
    const u = await registerUser(app); const v = await registerUser(app);
    const p = await createRankie(app, u.accessToken, { votingType: 'ranking' });
    const [a, b, c] = p.options.map((o: { id: string }) => o.id);
    const pts = (r: { json: () => any }) => r.json().options.map((o: { votes: number; voters: number }) => [o.votes, o.voters]);
    expect((await vote(u.accessToken, p.id, [a, b])).statusCode).toBe(400); // phải xếp đủ
    expect(pts(await vote(u.accessToken, p.id, [a, b, c]))).toEqual([[3, 1], [2, 1], [1, 1]]);
    expect(pts(await vote(v.accessToken, p.id, [c, b, a]))).toEqual([[4, 2], [4, 2], [4, 2]]);
    expect(pts(await vote(u.accessToken, p.id, [b, a, c]))).toEqual([[3, 2], [5, 2], [4, 2]]);
    const { body } = await insights(p.id);
    expect(body.people).toBe(2);
    expect(body.ranks).toEqual({ [a]: [0, 1, 1], [b]: [1, 1, 0], [c]: [1, 0, 1] });
    expect(body.frames.at(-1).votes).toEqual({ [a]: 3, [b]: 5, [c]: 4 });
    const feed = await app.inject({ method: 'GET', url: `/posts/${p.id}`, headers: bearer(u.accessToken) });
    expect(feed.json().myVote.optionIds).toEqual([b, a, c]); // giữ thứ tự
    const del = await app.inject({ method: 'DELETE', url: `/rankies/${p.id}/vote`, headers: bearer(u.accessToken) });
    expect(pts(del)).toEqual([[1, 1], [2, 1], [3, 1]]);
    const ev = await db.execute(sql`SELECT option_id, sum(delta)::int AS n FROM vote_events WHERE rankie_id = ${p.id} GROUP BY 1`);
    expect(Object.fromEntries((ev.rows as { option_id: string; n: number }[]).map((r) => [r.option_id, r.n]))).toEqual({ [a]: 1, [b]: 2, [c]: 3 });
    const gone = await app.inject({ method: 'DELETE', url: '/users/me', headers: bearer(v.accessToken), payload: { password: 'supersecret' } });
    expect(gone.statusCode).toBeLessThan(300);
    expect((await insights(p.id)).body.frames.at(-1).votes).toEqual({ [a]: 0, [b]: 0, [c]: 0 });
  });

  it('cần ít nhất 3 lựa chọn', async () => {
    const u = await registerUser(app);
    const r = await app.inject({ method: 'POST', url: '/posts', headers: bearer(u.accessToken), payload: { type: 'rankie', title: 'x', votingType: 'ranking', options: [{ label: 'A' }, { label: 'B' }] } });
    expect(r.statusCode).toBe(400);
  });
});

describe('mỗi nhóm chọn ai', () => {
  it('ẩn nhóm dưới 10 người, đủ 10 mới hiện %', async () => {
    const owner = await registerUser(app);
    const p = await createRankie(app, owner.accessToken);
    const [a, b] = p.options.map((o: { id: string }) => o.id);
    const users = await Promise.all(Array.from({ length: 10 }, () => registerUser(app)));
    await db.execute(sql`UPDATE users SET gender = 'Nữ', date_of_birth = '1980-01-01' WHERE id IN (${sql.join(users.map((u) => sql`${u.user.id}`), sql`, `)})`);
    for (const [i, u] of users.slice(0, 9).entries()) await vote(u.accessToken, p.id, [i < 6 ? a : b]);
    expect((await insights(p.id)).body.groups).toEqual([]);
    await vote(users[9].accessToken, p.id, [b]);
    const { body } = await insights(p.id);
    expect(body.groups.map((g: { key: string }) => g.key)).toEqual(['female', 'o35']);
    expect(body.groups[0].pct[a]).toBe(60);
  });

  it('bài "chỉ mình tôi" không lộ số liệu cho người khác', async () => {
    const u = await registerUser(app); const v = await registerUser(app);
    const p = await createRankie(app, u.accessToken, { visibility: 'private' });
    expect((await insights(p.id, v.accessToken)).status).toBe(404);
    expect((await insights(p.id, u.accessToken)).status).toBe(200);
  });
});
