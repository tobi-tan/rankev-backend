import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';
import { pgPoolConfig } from './pool-config';

// Mỗi vòng máy chủ ↔ Postgres tốn ~0,17 giây (đo 12/2026), mở kết nối mới tốn vài vòng:
// giữ kết nối rảnh 4 phút (mặc định 10 giây), và đủ chỗ cho ~11 truy vấn song song của feed.
export const pool = new Pool({ ...pgPoolConfig(), max: 20, idleTimeoutMillis: 240_000, keepAlive: true });
// Postgres tự đóng kết nối rảnh thì pool phát 'error'; không nghe là sập cả tiến trình.
pool.on('error', (e) => console.warn('[db] kết nối rảnh bị đóng:', e.message));

export const db = drizzle(pool, { schema });

export type DB = typeof db;
export { schema };
