import { z } from 'zod';
import { mediaSchema } from '../../lib/media-schema';

const contestantSchema = z.object({
  name: z.string().min(1).max(80),
  emoji: z.string().max(16).optional(),
  color: z.string().max(32).optional(),
  imageUrl: z.string().url().optional(),
  desc: z.string().max(500).optional(), // #14 — mô tả đấu thủ
  refType: z.enum(['post', 'user', 'comment']).optional(),
  refId: z.string().max(64).optional(),
});

export const createTournamentSchema = z.object({
  title: z.string().min(1).max(200),
  category: z.string().max(80).optional(),
  tags: z.array(z.string().max(60)).max(20).optional(), // hashtag tự do

  caption: z.string().max(2000).optional(),
  media: mediaSchema.optional(),
  // Thời gian bình chọn mỗi vòng (giờ kể từ khi ván mở). null/absent = vô hạn.
  closesInHours: z.number().int().min(1).max(8760).nullable().optional(),
  allowGuestPresent: z.boolean().optional(),
  // Bảng đấu đi tiếp theo: 'vote' = theo phiếu bình chọn (mặc định);
  // 'result' = theo KẾT QUẢ THẬT do chủ giải nhập (giải dự đoán kiểu World Cup).
  advanceMode: z.enum(['vote', 'result']).optional(),
  // Kiểu hiện kết quả của mọi trận trong giải.
  duelStyle: z.enum(['head_to_head', 'tug', 'hp', 'scale', 'crowd']).optional(),
  contestants: z.array(contestantSchema).min(2, 'Cần ít nhất 2 đối thủ').max(32),
});

// Chủ giải nhập kết quả thật của một trận (giải dự đoán). winner = 'a' | 'b'.
export const setMatchResultSchema = z.object({
  winner: z.enum(['a', 'b']),
});

// Chủ giải hẹn lịch một trận: giờ mở + giờ đóng bình chọn (ISO) | null. Gửi field nào
// thì cập nhật field đó (undefined = giữ nguyên).
export const setMatchScheduleSchema = z.object({
  opensAt: z.coerce.date().nullable().optional(),
  closesAt: z.coerce.date().nullable().optional(),
});

// Chủ giải tuỳ chỉnh giao diện một trận: tên/ảnh/emoji/màu của mỗi đấu thủ.
const matchContestantPatchSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  imageUrl: z.string().url().nullable().optional(),
  emoji: z.string().max(16).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  desc: z.string().max(500).nullable().optional(), // #14
});
export const customizeMatchSchema = z.object({
  a: matchContestantPatchSchema.optional(),
  b: matchContestantPatchSchema.optional(),
  title: z.string().max(200).nullable().optional(), // #13 — tiêu đề trận (tuỳ chọn)
  caption: z.string().max(2000).nullable().optional(), // #13 — mô tả trận (tuỳ chọn)
});

// #14 — đặt mô tả cho một đấu thủ (theo tên), áp dụng toàn giải.
export const setContestantDescSchema = z.object({
  name: z.string().min(1).max(80),
  desc: z.string().max(500).nullable().optional(),
});

export const openRoundSchema = z.object({ hours: z.number().min(1 / 60).max(8760) });
