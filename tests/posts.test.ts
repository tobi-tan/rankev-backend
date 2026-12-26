import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
import { bearer, buildApp, createRankie, registerUser } from './helpers';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('posts + rankie', () => {
  it('creates a rankie and reads it back', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken, { title: 'Cà phê hay trà?' });
    expect(rk.type).toBe('rankie');
    expect(rk.options).toHaveLength(3);

    const res = await app.inject({ method: 'GET', url: `/posts/${rk.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().title).toBe('Cà phê hay trà?');
  });

  it('requires auth to create', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/posts',
      payload: { type: 'rankie', title: 'x', options: [{ label: 'A' }, { label: 'B' }] },
    });
    expect(res.statusCode).toBe(401);
  });

  it('records a vote and reflects it in results', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken);
    const optId = rk.options[0].id;

    const vote = await app.inject({
      method: 'POST',
      url: `/rankies/${rk.id}/vote`,
      headers: bearer(accessToken),
      payload: { optionIds: [optId] },
    });
    expect(vote.statusCode).toBe(200);
    expect(vote.json().options.find((o: any) => o.id === optId).votes).toBe(1);

    const results = await app.inject({ method: 'GET', url: `/rankies/${rk.id}/results` });
    expect(results.statusCode).toBe(200);
    expect(results.json().totalVotes).toBe(1);
  });

  it('lịch sử tham gia có cả bài đã bình chọn, bỏ phiếu rút lại và bài đã xoá', async () => {
    const { accessToken } = await registerUser(app);
    const author = await registerUser(app);
    const kept = await createRankie(app, author.accessToken, { title: 'Còn đây' });
    const undone = await createRankie(app, author.accessToken, { title: 'Rút phiếu' });
    const gone = await createRankie(app, author.accessToken, { title: 'Bị xoá' });
    const voteOn = (rk: any, optionIds: string[]) =>
      app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds } });
    for (const rk of [kept, undone, gone]) expect((await voteOn(rk, [rk.options[0].id])).statusCode).toBe(200);
    await app.inject({ method: 'DELETE', url: `/rankies/${undone.id}/vote`, headers: bearer(accessToken) });
    await app.inject({ method: 'DELETE', url: `/posts/${gone.id}`, headers: bearer(author.accessToken) });

    const res = await app.inject({ method: 'GET', url: '/users/me/history', headers: bearer(accessToken) });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.map((i: any) => [i.type, i.postId, i.detail])).toEqual([
      ['rankie', kept.id, kept.options[0].label],
    ]);
    expect(res.json().items[0].answers).toMatchObject({ optionIds: [kept.options[0].id], tapCount: 1 });
  });

  it('hẹn giờ lên sóng: chặn bình chọn trước opensAt, mở khi bỏ giờ', async () => {
    const { accessToken } = await registerUser(app);
    const future = new Date(Date.now() + 3600_000).toISOString();
    const rk = await createRankie(app, accessToken, { title: 'Chờ lên sóng', opensAt: future });
    expect(rk.opensAt).toBeTruthy();
    expect(rk.notYetOpen).toBe(true);

    // Bình chọn trước giờ mở → 403.
    const early = await app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds: [rk.options[0].id] } });
    expect(early.statusCode).toBe(403);

    // Chủ bài bỏ giờ lên sóng (PATCH opensAt=null) → mở ngay, vote được.
    await app.inject({ method: 'PATCH', url: `/posts/${rk.id}`, headers: bearer(accessToken), payload: { opensAt: null } });
    const ok = await app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds: [rk.options[0].id] } });
    expect(ok.statusCode).toBe(200);
  });

  it('hashtag: lưu & chuẩn hoá tags, lọc feed theo tag, và trending', async () => {
    const { accessToken } = await registerUser(app);
    // Tạo bài với hashtag lộn xộn (#, hoa thường, trùng, khoảng trắng).
    const rk = await createRankie(app, accessToken, { title: 'Bài có tag', tags: ['#AmNhac', 'amnhac', ' the thao ', ''] });
    expect(rk.tags).toEqual(['AmNhac', 'thethao']); // bỏ #, gộp space, khử trùng (không phân biệt hoa thường)

    // Lọc feed theo tag (không phân biệt hoa thường).
    const feed = await app.inject({ method: 'GET', url: '/feed?tag=amnhac' });
    expect(feed.statusCode).toBe(200);
    expect(feed.json().items.some((i: any) => i.id === rk.id)).toBe(true);
    const other = await app.inject({ method: 'GET', url: '/feed?tag=khongtontai' });
    expect(other.json().items.some((i: any) => i.id === rk.id)).toBe(false);

    // Trending trả về tag đã đếm.
    const trend = await app.inject({ method: 'GET', url: '/tags/trending' });
    expect(trend.statusCode).toBe(200);
    // Gộp không phân biệt dấu (AmNhac ≡ ÂmNhạc) → so sánh sau khi bỏ dấu.
    const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    expect(trend.json().items.some((t: any) => plain(String(t.tag)) === 'amnhac' && t.count >= 1)).toBe(true);

    // PATCH thay tags.
    await app.inject({ method: 'PATCH', url: `/posts/${rk.id}`, headers: bearer(accessToken), payload: { tags: ['#game'] } });
    const after = await app.inject({ method: 'GET', url: `/posts/${rk.id}`, headers: bearer(accessToken) });
    expect(after.json().tags).toEqual(['game']);
  });

  it('hashtag khớp không phân biệt dấu tiếng Việt (#ÂmNhạc = #amnhac)', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken, { title: 'Có dấu', tags: ['ÂmNhạc'] });
    // Lọc không dấu vẫn thấy.
    const noAccent = await app.inject({ method: 'GET', url: '/feed?tag=amnhac' });
    expect(noAccent.json().items.some((i: any) => i.id === rk.id)).toBe(true);
    // Lọc có dấu cũng thấy.
    const withAccent = await app.inject({ method: 'GET', url: `/feed?tag=${encodeURIComponent('âmnhạc')}` });
    expect(withAccent.json().items.some((i: any) => i.id === rk.id)).toBe(true);
  });

  it('re-vote moves the tally (single choice)', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken);
    const [a, b] = rk.options;
    await app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds: [a.id] } });
    const res = await app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds: [b.id] } });
    const opts = res.json().options;
    expect(opts.find((o: any) => o.id === a.id).votes).toBe(0);
    expect(opts.find((o: any) => o.id === b.id).votes).toBe(1);
  });

  it('lựa chọn có ảnh thì không lưu emoji giữ chỗ; feed gửi kèm ảnh của lựa chọn', async () => {
    const { accessToken } = await registerUser(app);
    const img = 'https://example.com/cat.png';
    const res = await app.inject({
      method: 'POST', url: '/posts', headers: bearer(accessToken),
      payload: { title: `EmojiDrop ${Date.now()}`, options: [{ label: 'Mèo', emoji: '🎯', imageUrl: img }, { label: 'Chó', emoji: '🐶' }] },
    });
    expect(res.statusCode).toBe(201);
    const opts = res.json().options;
    expect(opts.find((o: any) => o.label === 'Mèo')).toMatchObject({ emoji: null, imageUrl: img });
    expect(opts.find((o: any) => o.label === 'Chó').emoji).toBe('🐶'); // không có ảnh → giữ emoji
    const feed = (await app.inject({ method: 'GET', url: '/feed?limit=50', headers: bearer(accessToken) })).json();
    const item = feed.items.find((i: any) => i.id === res.json().id);
    expect(item.options.find((o: any) => o.label === 'Mèo')).toMatchObject({ emoji: null, imageUrl: img });
  });

  it('huỷ phiếu: trừ phiếu, xoá phiếu của mình, gọi lại vẫn an toàn', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken);
    const [a] = rk.options;
    await app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds: [a.id] } });
    const del = await app.inject({ method: 'DELETE', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken) });
    expect(del.statusCode).toBe(200);
    expect(del.json().options.find((o: any) => o.id === a.id)).toMatchObject({ votes: 0, voters: 0 });
    const me = await app.inject({ method: 'GET', url: `/rankies/${rk.id}/votes/me`, headers: bearer(accessToken) });
    expect(me.json().myVote).toBeNull();
    const again = await app.inject({ method: 'DELETE', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken) });
    expect(again.statusCode).toBe(200);
    expect(again.json().options.find((o: any) => o.id === a.id).votes).toBe(0);
  });

  it('PATCH edits metadata for the owner and 403s for others', async () => {
    const owner = await registerUser(app);
    const other = await registerUser(app);
    const rk = await createRankie(app, owner.accessToken, { title: 'Old', category: 'X' });

    const edit = await app.inject({
      method: 'PATCH',
      url: `/posts/${rk.id}`,
      headers: bearer(owner.accessToken),
      // options là FULL replacement (min 2) — gửi đủ cả 2, chỉ đổi nhãn option đầu.
      payload: { title: 'New title', category: 'Y', options: [{ id: rk.options[0].id, label: 'Edited' }, { id: rk.options[1].id, label: rk.options[1].label }] },
    });
    expect(edit.statusCode).toBe(200);
    expect(edit.json().title).toBe('New title');
    expect(edit.json().options.find((o: any) => o.id === rk.options[0].id).label).toBe('Edited');

    const forbidden = await app.inject({
      method: 'PATCH',
      url: `/posts/${rk.id}`,
      headers: bearer(other.accessToken),
      payload: { title: 'hacked' },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it('deletes a post (owner) → then 404', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken);
    const del = await app.inject({ method: 'DELETE', url: `/posts/${rk.id}`, headers: bearer(accessToken) });
    expect(del.statusCode).toBe(204);
    const gone = await app.inject({ method: 'GET', url: `/posts/${rk.id}` });
    expect(gone.statusCode).toBe(404);
  });

  it('shows created posts in the unified feed', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken, { title: 'FeedCheck' });
    const feed = await app.inject({ method: 'GET', url: '/feed?limit=50', headers: bearer(accessToken) });
    expect(feed.statusCode).toBe(200);
    expect(feed.json().items.some((i: any) => i.id === rk.id)).toBe(true);
  });

  it('không giới hạn: mỗi lần gõ một phiếu, người chọn chỉ tính một lần; nhiều lựa chọn: đổi bộ chọn đúng số', async () => {
    const { accessToken } = await registerUser(app);
    const vote = (id: string, optionIds: string[]) =>
      app.inject({ method: 'POST', url: `/rankies/${id}/vote`, headers: bearer(accessToken), payload: { optionIds } });

    const tap = await createRankie(app, accessToken, { votingType: 'unlimited' });
    await vote(tap.id, [tap.options[0].id]);
    await vote(tap.id, [tap.options[0].id]);
    const t = (await vote(tap.id, [tap.options[0].id])).json();
    expect(t.myVote.tapCount).toBe(3);
    expect(t.options.map((o: any) => [o.votes, o.voters])).toEqual([[3, 1], [0, 0], [0, 0]]);

    const multi = await createRankie(app, accessToken, { votingType: 'multiple' });
    const [a, b, c] = multi.options.map((o: any) => o.id);
    await vote(multi.id, [a, b]);
    const m = (await vote(multi.id, [b, c])).json();
    expect(m.options.map((o: any) => o.votes)).toEqual([0, 1, 1]);
    expect(m.myVote.optionIds.sort()).toEqual([b, c].sort());
    // Lựa chọn của bài khác → từ chối, không đổi số phiếu.
    expect((await vote(multi.id, [tap.options[0].id])).statusCode).toBe(400);
  });

  it('2 lần vote dồn dập cùng lúc (bấm đúp) không lỗi trùng khoá, chỉ tính 1 phiếu', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken, { title: 'Bấm đúp' });
    const [a, b] = rk.options;
    const shots = await Promise.all([a.id, a.id, b.id, a.id].map((id) =>
      app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds: [id] } })));
    expect(shots.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    const res = await app.inject({ method: 'GET', url: `/posts/${rk.id}`, headers: bearer(accessToken) });
    const total = res.json().options.reduce((n: number, o: { votes: number }) => n + o.votes, 0);
    expect(total).toBe(1);
  });

  it('feed giữ thứ tự gốc của lựa chọn (đối đầu không đổi bên khi B dẫn)', async () => {
    const { accessToken } = await registerUser(app);
    const rk = await createRankie(app, accessToken, { title: 'Thứ tự A/B', options: [{ label: 'Bên A' }, { label: 'Bên B' }] });
    await app.inject({ method: 'POST', url: `/rankies/${rk.id}/vote`, headers: bearer(accessToken), payload: { optionIds: [rk.options[1].id] } });
    const feed = await app.inject({ method: 'GET', url: '/feed?limit=50', headers: bearer(accessToken) });
    const item = feed.json().items.find((i: { id: string }) => i.id === rk.id);
    expect(item).toBeTruthy();
    expect(item.options.map((o: { label: string }) => o.label)).toEqual(['Bên A', 'Bên B']);
    expect(item.options[1].votes).toBe(1);
  });
});
