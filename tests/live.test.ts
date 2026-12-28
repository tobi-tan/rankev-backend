import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { bearer, buildApp, createPath, createRankie, registerUser, type RegisteredUser } from './helpers';

let app: FastifyInstance;
let host: RegisteredUser;
let other: RegisteredUser;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  host = await registerUser(app);
  other = await registerUser(app);
});
afterAll(() => app.close());

const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, token?: string) => {
  const res = await app.inject({ method, url, payload: payload as never, headers: token ? bearer(token) : {} });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};
const open = async (postId: string, extra = {}) =>
  (await call('POST', '/live-sessions', { postId, name: 'Buổi thử', ...extra }, host.accessToken)).body;

describe('trình chiếu trực tiếp Rankie / Path (người quét mã không cần tài khoản)', () => {
  it('Rankie: khách quét mã, chọn, đổi ý; phiếu chỉ tính trong phiên', async () => {
    const rankie = await createRankie(app, host.accessToken);
    const s = await open(rankie.id);
    const seen = await call('GET', `/live-sessions/code/${s.code}`);
    expect(seen.body).toMatchObject({ phase: 'live', post: { type: 'rankie', id: rankie.id } });
    const [a, b] = rankie.options;

    const p1 = (await call('POST', `/live-sessions/${s.id}/join`, {})).body.participantId;
    const p2 = (await call('POST', `/live-sessions/${s.id}/join`, {})).body.participantId;
    const vote = (pid: string, v: unknown) => call('POST', `/live-sessions/${s.id}/participants/${pid}/answers`, { answers: { vote: v } });
    expect((await vote(p1, [a.id])).status).toBe(200);
    expect((await vote(p1, [b.id])).status).toBe(200);
    expect((await vote(p2, [b.id])).status).toBe(200);
    expect((await vote(p2, [a.id, b.id])).status).toBe(400);
    expect((await vote(p2, ['khong-co'])).status).toBe(400);

    // Chưa kết thúc: khách chưa thấy kết quả chung, người lạ không xem được kết quả của chủ phiên.
    expect((await call('GET', `/live-sessions/${s.id}/participants/${p1}/result`)).body.revealed).toBe(false);
    expect((await call('GET', `/live-sessions/${s.id}/results`, undefined, other.accessToken)).status).toBe(403);

    const end = await call('POST', `/live-sessions/${s.id}/end`, {}, host.accessToken);
    expect(end.body).toMatchObject({ phase: 'ended', joined: 2, submitted: 2, tally: { [b.id]: 2 } });
    expect((await vote(p1, [a.id])).status).toBe(400);
    expect((await call('GET', `/live-sessions/${s.id}/participants/${p1}/result`)).body).toMatchObject({
      revealed: true,
      tally: { [b.id]: 2 },
      answers: { vote: [b.id] },
    });
    const after = await call('GET', `/posts/${rankie.id}`);
    expect(after.body.options.reduce((t: number, o: { votes: number }) => t + o.votes, 0)).toBe(0);
  });

  it('Path: chỉ tính kết quả đầu tiên; tên kết quả lạ bị từ chối', async () => {
    const path = await createPath(app, host.accessToken);
    const s = await open(path.id);
    const pid = (await call('POST', `/live-sessions/${s.id}/join`, {})).body.participantId;
    const send = (ending: string) => call('POST', `/live-sessions/${s.id}/participants/${pid}/answers`, { answers: { ending } });
    expect((await send('Bịa')).status).toBe(400);
    const [e1, e2] = path.endings;
    expect((await send(e1.name)).status).toBe(200);
    expect((await send(e2.name)).status).toBe(200);
    const r = await call('GET', `/live-sessions/${s.id}/results`, undefined, host.accessToken);
    expect(r.body.tally).toEqual({ [e1.name]: 1 });
  });

  it('Lịch sử: có phiên có người, bỏ phiên trống; đổi tên / xoá chỉ chủ phiên', async () => {
    const rankie = await createRankie(app, host.accessToken);
    const empty = await open(rankie.id);
    const s = await open(rankie.id);
    await call('POST', `/live-sessions/${s.id}/join`, {});
    const list = async () => (await call('GET', '/users/me/sessions', undefined, host.accessToken)).body.items;
    const mine = await list();
    expect(mine.find((x: { id: string }) => x.id === s.id)).toMatchObject({ postType: 'rankie', participants: 1, code: s.code });
    expect(mine.some((x: { id: string }) => x.id === empty.id)).toBe(false);

    expect((await call('PATCH', `/live-sessions/${s.id}`, { name: 'Trộm' }, other.accessToken)).status).toBe(404);
    expect((await call('DELETE', `/live-sessions/${s.id}`, undefined, other.accessToken)).status).toBe(404);
    expect((await call('PATCH', `/live-sessions/${s.id}`, { name: 'Lớp 10A' }, host.accessToken)).body.name).toBe('Lớp 10A');
    expect((await call('DELETE', `/live-sessions/${s.id}`, undefined, host.accessToken)).status).toBe(204);
    expect((await list()).some((x: { id: string }) => x.id === s.id)).toBe(false);
  });

  it('Người khác không mở phiên được khi chủ bài chưa cho phép; hết giờ thì khoá', async () => {
    const rankie = await createRankie(app, host.accessToken);
    expect((await call('POST', '/live-sessions', { postId: rankie.id }, other.accessToken)).status).toBe(403);
    const s = await open(rankie.id, { durationMinutes: 0.001 });
    await new Promise((r) => setTimeout(r, 120));
    expect((await call('GET', `/live-sessions/code/${s.code}`)).body.phase).toBe('ended');
    expect((await call('POST', `/live-sessions/${s.id}/join`, {})).status).toBe(400);
  });
});

describe('nhóm bình chọn riêng', () => {
  it('chọn xong thấy ngay kết quả và ai chọn gì; chưa chọn thì chưa lộ; không cộng vào phiếu công khai', async () => {
    const rankie = await createRankie(app, host.accessToken);
    const [a, b] = rankie.options;
    const s = await open(rankie.id, { name: 'Nhà mình', mode: 'group' });
    const seen = (await call('GET', `/live-sessions/code/${s.code}`)).body;
    expect(seen).toMatchObject({ mode: 'group', phase: 'live', name: 'Nhà mình' });
    expect(new Date(seen.endsAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86400e3);
    const join = async (name: string) => (await call('POST', `/live-sessions/${s.id}/join`, { name })).body.participantId;
    const me = await join('Lan'); const you = await join('Minh');
    const result = async (pid: string) => (await call('GET', `/live-sessions/${s.id}/participants/${pid}/result`)).body;
    await call('POST', `/live-sessions/${s.id}/participants/${me}/answers`, { answers: { vote: [a.id] } });
    expect((await result(you)).revealed).toBe(false);
    expect(await result(me)).toMatchObject({ revealed: true, tally: { [a.id]: 1 }, people: [{ name: 'Lan', vote: [a.id] }] });
    await call('POST', `/live-sessions/${s.id}/participants/${you}/answers`, { answers: { vote: [b.id] } });
    expect((await result(me)).people).toHaveLength(2);
    const pub = (await call('GET', `/rankies/${rankie.id}/results`)).body;
    expect(JSON.stringify(pub)).not.toContain('"votes":1');
  });
});
