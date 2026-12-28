import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { bearer, buildApp, createRankie, registerUser } from './helpers';

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); await app.ready(); });
afterAll(async () => { await app.close(); });

it('chỉ hai người mời và nhận lời mới thấy lựa chọn của nhau, và chỉ sau khi đã chọn', async () => {
  const [a, b, c] = await Promise.all([registerUser(app), registerUser(app), registerUser(app)]);
  const p = await createRankie(app, a.accessToken, { votingType: 'ranking' });
  const other = await createRankie(app, a.accessToken);
  const o = p.options.map((x: { id: string }) => x.id);
  const call = async (u: typeof a | null, method: 'GET' | 'POST' | 'DELETE', path: string, payload?: object, id = p.id) => {
    const r = await app.inject({ method, url: `/rankies/${id}/${path}`, headers: u ? bearer(u.accessToken) : {}, payload });
    return { s: r.statusCode, b: r.body ? r.json() : null };
  };
  await call(a, 'POST', 'vote', { optionIds: [o[0], o[1], o[2]] });
  const code = (await call(a, 'GET', 'invite')).b.code as string;

  const seen = await call(null, 'GET', `invite/${code}`); // khách chưa đăng nhập: chỉ thấy ai mời
  expect(seen.s).toBe(200);
  expect(seen.b.self).toBe(false);
  expect(JSON.stringify(seen.b)).not.toContain(o[0]);
  expect((await call(a, 'GET', `invite/${code}`)).b.self).toBe(true);
  const bad = (code[0] === 'A' ? 'B' : 'A') + code.slice(1);
  expect((await call(b, 'GET', `invite/${bad}`)).s).toBe(404);
  expect((await call(b, 'POST', 'friends', { code: bad })).s).toBe(404);
  expect((await call(b, 'POST', 'friends', { code }, other.id)).s).toBe(404); // mã của bài khác

  expect((await call(b, 'POST', 'friends', { code })).b).toEqual({ voted: false, friends: [] });
  expect((await call(a, 'GET', 'friends')).b.friends).toEqual([]);
  await call(b, 'POST', 'vote', { optionIds: [o[2], o[1], o[0]] });
  const fb = (await call(b, 'GET', 'friends')).b.friends;
  expect(fb).toHaveLength(1);
  expect(fb[0].optionIds).toEqual([o[0], o[1], o[2]]);
  expect(Object.keys(fb[0]).sort()).toEqual(['avatarColor', 'avatarEmoji', 'avatarUrl', 'handle', 'id', 'name', 'optionIds']);
  const fa = (await call(a, 'GET', 'friends')).b.friends;
  expect(fa.map((f: { optionIds: string[] }) => f.optionIds)).toEqual([[o[2], o[1], o[0]]]);

  await call(c, 'POST', 'vote', { optionIds: o }); // người ngoài không thấy ai
  expect((await call(c, 'GET', 'friends')).b).toEqual({ voted: true, friends: [] });
  expect((await call(null, 'GET', 'friends')).s).toBe(401);
  expect((await call(a, 'POST', 'friends', { code })).b.friends).toHaveLength(1); // tự mời mình: không thêm gì

  // mời ngược lại không bị lặp; thôi so thì cả hai cùng mất
  await call(a, 'POST', 'friends', { code: (await call(b, 'GET', 'invite')).b.code });
  expect((await call(a, 'GET', 'friends')).b.friends).toHaveLength(1);
  expect((await call(b, 'DELETE', `friends/${fb[0].id}`)).s).toBe(204);
  expect((await call(a, 'GET', 'friends')).b.friends).toEqual([]);
});
