import type { FastifyInstance } from 'fastify';
import { parse } from '../../lib/validate';
import { badRequest } from '../../lib/errors';
import { authenticate, optionalAuth, requireUserId } from '../../plugins/auth';
import { createRankieSchema, listPostsQuerySchema, updatePostSchema } from './posts.schemas';
import { notifyNewPost, createMentionNotifications } from '../notifications/notifications.service';
import { assertPostAccess, readWithAccess } from './access';
import * as postsService from './posts.service';
import { createPathSchema } from '../paths/paths.schemas';
import * as pathsService from '../paths/paths.service';
import { createDeckSchema } from '../decks/decks.schemas';
import * as decksService from '../decks/decks.service';

const kindCache = new Map<string, string>();

export default async function postsRoutes(app: FastifyInstance): Promise<void> {
  // GET /posts?type=rankie&category=&cursor=&limit=
  app.get('/', { preHandler: optionalAuth }, async (req) => {
    const query = parse(listPostsQuerySchema, req.query);
    return postsService.listRankies(query, req.user?.id);
  });

  // GET /posts/:id — dispatches on content type.
  app.get<{ Params: { id: string } }>('/:id', { preHandler: optionalAuth }, async (req) => {
    const viewerId = req.user?.id;
    // Bài đã xoá / chỉ mình tôi / đã ẩn / hai bên chặn nhau → 404 với người không phải chủ.
    const id = req.params.id;
    const load = (kind: string) =>
      kind === 'path' ? pathsService.getPathById(id, viewerId)
        : kind === 'deck' ? decksService.getDeckById(id, viewerId)
          : postsService.getRankieById(id, viewerId);
    // Loại bài không bao giờ đổi → nhớ lại, lần sau đọc luôn song song với kiểm tra quyền.
    const known = kindCache.get(id);
    if (known) return readWithAccess<unknown>(id, viewerId, () => load(known));
    const { type } = await assertPostAccess(id, viewerId);
    if (kindCache.size > 5000) kindCache.clear();
    kindCache.set(id, type);
    return load(type);
  });

  // POST /posts — create rankie | path | deck (dispatched on body.type).
  app.post('/', { preHandler: authenticate }, async (req, reply) => {
    const userId = requireUserId(req);
    const type = (req.body as { type?: string } | undefined)?.type ?? 'rankie';

    if (type === 'path') {
      const body = parse(createPathSchema, req.body);
      { const v = await pathsService.createPath(userId, body); createMentionNotifications({ actorId: userId, text: body.caption, postId: v.id }).catch(() => [] as string[]).then((m) => notifyNewPost(userId, { postId: v.id }, m)).catch(() => {}); return reply.code(201).send(v); }
    }
    if (type === 'deck') {
      const body = parse(createDeckSchema, req.body);
      { const v = await decksService.createDeck(userId, body); createMentionNotifications({ actorId: userId, text: body.caption, postId: v.id }).catch(() => [] as string[]).then((m) => notifyNewPost(userId, { postId: v.id }, m)).catch(() => {}); return reply.code(201).send(v); }
    }
    if (type === 'rankie') {
      const body = parse(createRankieSchema, req.body);
      { const v = await postsService.createRankie(userId, body); createMentionNotifications({ actorId: userId, text: body.caption, postId: v.id }).catch(() => [] as string[]).then((m) => notifyNewPost(userId, { postId: v.id }, m)).catch(() => {}); return reply.code(201).send(v); }
    }
    throw badRequest(`Unsupported post type "${type}"`);
  });

  // PATCH /posts/:id — edit (author only); returns the refreshed view by type.
  // Body có type=path/deck (kèm cấu trúc đầy đủ) → sửa toàn bộ câu hỏi/đáp án/kết thúc.
  // Ngược lại → sửa metadata + options rankie (updatePostSchema).
  app.patch<{ Params: { id: string } }>('/:id', { preHandler: authenticate }, async (req) => {
    const userId = requireUserId(req);
    const id = req.params.id;
    const bodyType = (req.body as { type?: string } | undefined)?.type;
    if (bodyType === 'path') {
      return pathsService.updatePath(id, userId, parse(createPathSchema, req.body));
    }
    if (bodyType === 'deck') {
      return decksService.updateDeck(id, userId, parse(createDeckSchema, req.body));
    }
    const body = parse(updatePostSchema, req.body);
    const kind = await postsService.updatePost(id, userId, body);
    if (kind === 'path') return pathsService.getPathById(id, userId);
    if (kind === 'deck') return decksService.getDeckById(id, userId);
    return postsService.getRankieById(id, userId);
  });

  // DELETE /posts/:id — author only. XOÁ MỀM (vào thùng rác, khôi phục được).
  app.delete<{ Params: { id: string } }>('/:id', { preHandler: authenticate }, async (req, reply) => {
    await postsService.deletePost(req.params.id, requireUserId(req));
    return reply.code(204).send();
  });

  // POST /posts/:id/restore — author only. Khôi phục bài từ thùng rác.
  app.post<{ Params: { id: string } }>('/:id/restore', { preHandler: authenticate }, async (req, reply) => {
    await postsService.restorePost(req.params.id, requireUserId(req));
    return reply.code(204).send();
  });

  // DELETE /posts/:id/purge — author only. XOÁ VĨNH VIỄN (không khôi phục được).
  app.delete<{ Params: { id: string } }>('/:id/purge', { preHandler: authenticate }, async (req, reply) => {
    await postsService.purgePost(req.params.id, requireUserId(req));
    return reply.code(204).send();
  });
}
