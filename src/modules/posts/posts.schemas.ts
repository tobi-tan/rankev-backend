import { z } from 'zod';
import { mediaSchema as sharedMediaSchema } from '../../lib/media-schema';

const mediaSchema = sharedMediaSchema.optional();

const refTypeSchema = z.enum(['post', 'user', 'comment']);

const optionSchema = z
  .object({
    label: z.string().max(120).optional(),
    emoji: z.string().max(16).optional(),
    flag: z.string().max(16).optional(),
    imageUrl: z.string().url().optional(),
    color: z.string().max(32).optional(),
    // Lựa chọn trỏ tới một thực thể Rankev (bài viết/user/comment) — "Lưu vào Rankie".
    refType: refTypeSchema.optional(),
    refId: z.string().max(64).optional(),
  })
  .refine((o) => Boolean(o.label || o.emoji || o.imageUrl || o.refId), {
    message: 'Each option needs at least a label, emoji, image, or reference',
  });

// Sticker "đã bình chọn" tuỳ chỉnh cho Rankie.
const voteMarkerSchema = z
  .object({ emoji: z.string().max(16).optional(), image: z.string().url().optional() })
  .nullable()
  .optional();

/** POST /posts — create a Rankie (Sprint 1 supports type=rankie only). */
export const createRankieSchema = z.object({
  type: z.literal('rankie').default('rankie'),
  title: z.string().min(1).max(200),
  subtitle: z.string().max(200).optional(),
  caption: z.string().max(2000).optional(),
  category: z.string().max(80).optional(), // giữ tương thích ngược; ưu tiên tags
  tags: z.array(z.string().max(60)).max(20).optional(), // hashtag tự do
  media: mediaSchema,
  opensAt: z.coerce.date().nullable().optional(), // hẹn giờ lên sóng | null/absent = mở ngay
  closesAt: z.coerce.date().optional(),
  live: z.boolean().optional().default(false),
  sponsored: z.boolean().optional().default(false),
  allowGuestPresent: z.boolean().optional(), // cho phép người khác trình chiếu bài này
  visibility: z.enum(['public', 'unlisted', 'private']).optional(), // quyền riêng tư lúc đăng
  votingType: z.enum(['single', 'multiple', 'rating', 'unlimited', 'ranking']).default('single'),
  chartType: z.enum(['bar', 'pie', 'head_to_head', 'hh_classic', 'h2h_bar', 'tug', 'beam', 'podium', 'hp', 'scale', 'crowd']).default('bar'),
  voteMarker: voteMarkerSchema,
  options: z.array(optionSchema).min(2, 'A Rankie needs at least 2 options').max(50),
}).refine((p) => p.votingType !== 'ranking' || p.options.length >= 3, { message: 'Kiểu xếp hạng cần ít nhất 3 lựa chọn', path: ['options'] });

/** PATCH /posts/:id — edit metadata + option labels (owner only).
 * Structural option add/delete and votingType/type changes are intentionally
 * not editable here to preserve vote integrity. */
export const updatePostSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  subtitle: z.string().max(200).nullable().optional(),
  caption: z.string().max(2000).nullable().optional(),
  category: z.string().max(80).nullable().optional(),
  tags: z.array(z.string().max(60)).max(20).nullable().optional(),
  media: mediaSchema.nullable(), // null = xoá ảnh bìa
  voteMarker: voteMarkerSchema,
  opensAt: z.coerce.date().nullable().optional(),
  closesAt: z.coerce.date().nullable().optional(),
  live: z.boolean().optional(),
  sponsored: z.boolean().optional(),
  allowGuestPresent: z.boolean().optional(), // sửa quyền cho người khác trình chiếu
  chartType: z.enum(['bar', 'pie', 'head_to_head', 'hh_classic', 'h2h_bar', 'tug', 'beam', 'podium', 'hp', 'scale', 'crowd']).optional(),
  revealMode: z.enum(['all', 'names', 'stats', 'hidden']).optional(),
  hideEndingCount: z.boolean().optional(),
  visibility: z.enum(['public', 'unlisted', 'private']).optional(), // quyền riêng tư (lưu thật)
  pinned: z.boolean().optional(), // ghim đầu hồ sơ
  hidden: z.boolean().optional(), // chủ bài ẩn — chỉ mình thấy
  // Rankie options — FULL replacement when provided. Có `id` = sửa (giữ phiếu),
  // không `id` = thêm mới (0 phiếu); option cũ vắng mặt = xoá (bỏ phiếu của nó).
  options: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        label: z.string().max(120).optional(),
        emoji: z.string().max(16).optional(),
        flag: z.string().max(16).optional(),
        imageUrl: z.string().url().optional(),
        color: z.string().max(32).optional(),
        refType: refTypeSchema.optional(),
        refId: z.string().max(64).optional(),
        position: z.number().int().min(0).optional(),
      }),
    )
    .min(2, 'A Rankie needs at least 2 options')
    .max(50)
    .optional(),
});

export type UpdatePostInput = z.infer<typeof updatePostSchema>;

export const listPostsQuerySchema = z.object({
  type: z.enum(['rankie', 'path', 'deck']).default('rankie'),
  category: z.string().max(80).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type CreateRankieInput = z.infer<typeof createRankieSchema>;
export type ListPostsQuery = z.infer<typeof listPostsQuerySchema>;
