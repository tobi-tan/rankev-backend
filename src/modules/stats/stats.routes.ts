import type { FastifyInstance } from 'fastify';
import { optionalAuth } from '../../plugins/auth';
import { getRanks } from './ranks';
import { getShowcase } from './stats.service';
import { getTrending } from './trending';

export async function statsRoutes(app: FastifyInstance): Promise<void> {
  // GET /stats/showcase — số liệu thật cho slide giới thiệu (công khai, đệm 5 phút)
  app.get('/stats/showcase', async () => getShowcase());
  // GET /ranks?period=week|all — bảng xếp hạng bài, bình luận, người dùng (số thật)
  app.get<{ Querystring: { period?: string } }>('/ranks', { preHandler: optionalAuth }, async (req) => getRanks(req.query.period === 'all' ? 'all' : 'week', req.user?.id));
  // GET /trending — bài và giải đấu nhiều người tham gia gần đây, kèm hạng hôm qua
  app.get('/trending', { preHandler: optionalAuth }, async (req) => getTrending(req.user?.id));
}
