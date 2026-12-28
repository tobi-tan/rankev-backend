import type { FastifyInstance } from 'fastify';
import { parse } from '../../lib/validate';
import { authenticate, optionalAuth, requireUserId } from '../../plugins/auth';
import { broadcastVoteUpdate } from '../../realtime/hub';
import { z } from 'zod';
import { assertPostAccess } from '../posts/access';
import { voteSchema } from './rankies.schemas';
import * as rankiesService from './rankies.service';
import { getInsights } from './insights';
import * as friends from './friends';

const uuid = z.string().uuid();
const inviteSchema = z.object({ code: z.string().min(30).max(60) });

export default async function rankiesRoutes(app: FastifyInstance): Promise<void> {
  // POST /rankies/:id/vote — cast/replace this user's vote
  app.post<{ Params: { id: string } }>(
    '/:id/vote',
    { preHandler: authenticate },
    async (req) => {
      const body = parse(voteSchema, req.body);
      const result = await rankiesService.castVote(requireUserId(req), req.params.id, body);
      // Fan out fresh tallies to WebSocket subscribers of this rankie.
      broadcastVoteUpdate(
        req.params.id,
        result.options.map((o) => ({ id: o.id, votes: o.votes, voters: o.voters })),
      );
      return result;
    },
  );

  // DELETE /rankies/:id/vote — huỷ phiếu của mình ("bấm lại để huỷ")
  app.delete<{ Params: { id: string } }>(
    '/:id/vote',
    { preHandler: authenticate },
    async (req) => {
      const result = await rankiesService.removeVote(requireUserId(req), req.params.id);
      broadcastVoteUpdate(
        req.params.id,
        result.options.map((o) => ({ id: o.id, votes: o.votes, voters: o.voters })),
      );
      return result;
    },
  );

  // GET /rankies/:id/votes/me — current user's vote (or null)
  app.get<{ Params: { id: string } }>(
    '/:id/votes/me',
    { preHandler: authenticate },
    async (req) => {
      const myVote = await rankiesService.getMyVote(requireUserId(req), req.params.id);
      return { myVote };
    },
  );

  // GET /rankies/:id/results — public vote distribution
  app.get<{ Params: { id: string } }>('/:id/results', async (req) => {
    return rankiesService.getResults(req.params.id);
  });

  // GET /rankies/:id/insights — cuộc đua 7 ngày, mỗi nhóm chọn ai, phân bố thứ hạng (chỉ số liệu gộp)
  app.get<{ Params: { id: string } }>('/:id/insights', { preHandler: optionalAuth }, async (req) =>
    getInsights(req.params.id, req.user?.id),
  );

  // So kết quả với bạn bè (chỉ thấy phiếu của nhau khi một bên mời và bên kia nhận lời)
  app.get<{ Params: { id: string } }>('/:id/invite', { preHandler: authenticate }, async (req) => {
    await assertPostAccess(req.params.id, requireUserId(req));
    return { code: friends.inviteCode(req.params.id, requireUserId(req)) };
  });
  app.get<{ Params: { id: string; code: string } }>('/:id/invite/:code', { preHandler: optionalAuth }, async (req) =>
    friends.getInviter(req.params.id, req.params.code, req.user?.id),
  );
  app.get<{ Params: { id: string } }>('/:id/friends', { preHandler: authenticate }, async (req) =>
    friends.listFriends(req.params.id, requireUserId(req)),
  );
  app.post<{ Params: { id: string } }>('/:id/friends', { preHandler: authenticate }, async (req) =>
    friends.acceptInvite(req.params.id, requireUserId(req), parse(inviteSchema, req.body).code),
  );
  app.delete<{ Params: { id: string; userId: string } }>('/:id/friends/:userId', { preHandler: authenticate }, async (req, reply) => {
    await friends.removeFriend(parse(uuid, req.params.id), requireUserId(req), parse(uuid, req.params.userId));
    return reply.code(204).send();
  });

  // GET /rankies/:id/timeline — "Dòng thời gian cạnh tranh" (số liệu thật, mới nhất trước)
  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/:id/timeline', async (req) => {
    const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 5));
    return rankiesService.getTimeline(req.params.id, limit);
  });
}
