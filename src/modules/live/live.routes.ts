import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { authenticate, requireUserId } from '../../plugins/auth';
import * as svc from './live.service';

const createSchema = z.object({ postId: z.string().uuid(), name: z.string().max(120).optional(), durationMinutes: z.number().min(0).max(1440).nullable().optional(), mode: z.enum(['present', 'group']).optional() });
const renameSchema = z.object({ name: z.string().max(120) });
// Cả lớp/hội trường dùng chung một Wi-Fi = chung một IP → các lượt của người tham gia cần hạn mức riêng, rộng hơn.
const shared = { config: { rateLimit: { max: 3000, timeWindow: '1 minute' } } };
const startSchema = z.object({ durationMinutes: z.number().min(0).max(1440).nullable().optional() });
const joinSchema = z.object({ name: z.string().max(60).optional() });
const answersSchema = z.object({
  answers: z.record(z.string(), z.union([z.string(), z.array(z.string()), z.null()])),
});

export default async function liveRoutes(app: FastifyInstance): Promise<void> {
  // Presenter mở phiên trực tiếp (chỉ tác giả).
  app.post('/live-sessions', { preHandler: authenticate }, async (req, reply) => {
    const body = parse(createSchema, req.body);
    const res = await svc.createLiveSession(requireUserId(req), body.postId, body.name, body.durationMinutes, body.mode);
    return reply.code(201).send(res);
  });

  // Người tham gia tra phiên bằng mã (công khai — không cần đăng nhập).
  app.get<{ Params: { code: string } }>('/live-sessions/code/:code', shared, async (req) => {
    return svc.getSessionByCode(req.params.code);
  });

  // Host bắt đầu bài thi (rời phòng chờ) — chỉ chủ phiên.
  app.post<{ Params: { id: string } }>('/live-sessions/:id/start', { preHandler: authenticate }, async (req) => {
    const body = parse(startSchema, req.body ?? {});
    return svc.startLiveSession(req.params.id, requireUserId(req), body.durationMinutes ?? null);
  });

  // Người tham gia join bằng tên (công khai).
  app.post<{ Params: { id: string } }>('/live-sessions/:id/join', shared, async (req) => {
    const body = parse(joinSchema, req.body);
    return svc.joinSession(req.params.id, body.name ?? 'Ẩn danh');
  });

  // Người tham gia xem kết quả của mình (công khai) — điểm chỉ lộ khi phiên đã kết thúc.
  app.get<{ Params: { id: string; pid: string } }>('/live-sessions/:id/participants/:pid/result', shared, async (req) => {
    return svc.getParticipantResult(req.params.id, req.params.pid);
  });

  // Người tham gia nộp bài (công khai).
  app.post<{ Params: { id: string; pid: string } }>('/live-sessions/:id/participants/:pid/answers', shared, async (req) => {
    const body = parse(answersSchema, req.body);
    return svc.submitLiveAnswers(req.params.id, req.params.pid, body.answers);
  });

  // Presenter xem kết quả trực tiếp (poll).
  app.get<{ Params: { id: string } }>('/live-sessions/:id/results', { preHandler: authenticate }, async (req) => {
    return svc.getLiveResults(req.params.id, requireUserId(req));
  });

  // Presenter kết thúc phiên.
  app.post<{ Params: { id: string } }>('/live-sessions/:id/end', { preHandler: authenticate }, async (req) => {
    return svc.endLiveSession(req.params.id, requireUserId(req));
  });

  // Đổi tên / xoá phiên trong lịch sử — chỉ chủ phiên.
  app.patch<{ Params: { id: string } }>('/live-sessions/:id', { preHandler: authenticate }, async (req) => {
    return svc.renameLiveSession(req.params.id, requireUserId(req), parse(renameSchema, req.body).name);
  });
  app.delete<{ Params: { id: string } }>('/live-sessions/:id', { preHandler: authenticate }, async (req, reply) => {
    await svc.deleteLiveSession(req.params.id, requireUserId(req));
    return reply.code(204).send();
  });
}
