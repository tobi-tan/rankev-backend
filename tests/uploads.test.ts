import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { env } from '../src/env';
import { signDirectUpload } from '../src/modules/uploads/storage';
import { pool } from '../src/db';
import { bearer, buildApp, registerUser } from './helpers';

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

// 1x1 transparent PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

function multipart(buf: Buffer, mime: string, filename: string) {
  const boundary = '----rankevtest' + Math.random().toString(36).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([head, buf, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

describe('uploads', () => {
  it('chữ ký gửi thẳng: cần đăng nhập, không có Cloudinary thì trả null', async () => {
    expect((await app.inject({ method: 'POST', url: '/uploads/sign' })).statusCode).toBe(401);
    const { accessToken } = await registerUser(app);
    const res = await app.inject({ method: 'POST', url: '/uploads/sign', headers: bearer(accessToken) });
    expect(res.json()).toEqual({ direct: null });
  });

  it('chữ ký đúng cách Cloudinary tính và không lộ khoá bí mật', async () => {
    const old = { ...env };
    Object.assign(env, { CLOUDINARY_CLOUD_NAME: 'demo', CLOUDINARY_API_KEY: 'key', CLOUDINARY_API_SECRET: 'bi-mat' });
    try {
      const d = (await signDirectUpload())!;
      const f = d.fields;
      expect(f.signature).toBe(createHash('sha1').update(`allowed_formats=${f.allowed_formats}&overwrite=false&public_id=${f.public_id}&timestamp=${f.timestamp}bi-mat`).digest('hex'));
      expect(JSON.stringify(d)).not.toContain('bi-mat');
    } finally { Object.assign(env, { CLOUDINARY_CLOUD_NAME: old.CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY: old.CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET: old.CLOUDINARY_API_SECRET }); }
  });

  it('uploads an image and serves it back', async () => {
    const { accessToken } = await registerUser(app);
    const { body, contentType } = multipart(PNG, 'image/png', 'test.png');
    const res = await app.inject({
      method: 'POST',
      url: '/uploads/image',
      headers: { ...bearer(accessToken), 'content-type': contentType },
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    const url: string = res.json().url;
    expect(url).toContain('/uploads/image/');

    // GET the served path back
    const path = url.slice(url.indexOf('/uploads/'));
    const got = await app.inject({ method: 'GET', url: path });
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toContain('image/png');
  });

  it('rejects a non-image file', async () => {
    const { accessToken } = await registerUser(app);
    const { body, contentType } = multipart(Buffer.from('hello'), 'text/plain', 'x.txt');
    const res = await app.inject({
      method: 'POST',
      url: '/uploads/image',
      headers: { ...bearer(accessToken), 'content-type': contentType },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
  });

  it('requires auth', async () => {
    const { body, contentType } = multipart(PNG, 'image/png', 'test.png');
    const res = await app.inject({ method: 'POST', url: '/uploads/image', headers: { 'content-type': contentType }, payload: body });
    expect(res.statusCode).toBe(401);
  });
});

describe('uploads video', () => {
  it('nhận video mp4 ở /uploads/video, từ chối video gửi vào /uploads/image và ảnh > 8MB', async () => {
    const { accessToken } = await registerUser(app);
    const vid = multipart(Buffer.from('fake-mp4-bytes'), 'video/mp4', 'clip.mp4');
    const ok = await app.inject({ method: 'POST', url: '/uploads/video', headers: { ...bearer(accessToken), 'content-type': vid.contentType }, payload: vid.body });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().url).toContain('/uploads/video/');

    const wrong = multipart(Buffer.from('fake-mp4-bytes'), 'video/mp4', 'clip.mp4');
    const bad = await app.inject({ method: 'POST', url: '/uploads/image', headers: { ...bearer(accessToken), 'content-type': wrong.contentType }, payload: wrong.body });
    expect(bad.statusCode).toBe(400);

    const big = multipart(Buffer.alloc(9 * 1024 * 1024, 1), 'image/png', 'big.png');
    const tooBig = await app.inject({ method: 'POST', url: '/uploads/image', headers: { ...bearer(accessToken), 'content-type': big.contentType }, payload: big.body });
    expect(tooBig.statusCode).toBe(400);
  });
});
