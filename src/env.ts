import 'dotenv/config';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  CORS_ORIGIN: z.string().default(''),
  // Số lượt gọi tối đa mỗi phút cho một IP.
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  // Bật SSL cho kết nối Postgres (đặt 'true' khi DB bắt buộc TLS). Mặc định tắt.
  DATABASE_SSL: z.string().optional(),

  // --- Uploads (Cloudflare R2 / S3-compatible). Bỏ trống = lưu local disk (dev). ---
  // Khi deploy Railway, đặt đủ 5 biến này để ảnh không bị mất khi redeploy.
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET_NAME: z.string().optional(),
  R2_PUBLIC_URL: z.string().optional(), // VD: https://pub-xxx.r2.dev
  // Cloudinary (KHÔNG cần thẻ) — ưu tiên hơn R2 nếu đủ 3 biến này.
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
  // Dùng để dựng URL tuyệt đối cho ảnh khi lưu local ở production (không có R2/Cloudinary).
  PUBLIC_BASE_URL: z.string().optional(),

  // --- Đăng nhập mạng xã hội. Bỏ trống = tắt provider đó. ---
  GOOGLE_CLIENT_ID: z.string().optional(),     // OAuth Client ID (Web) ở Google Cloud Console
  FACEBOOK_APP_ID: z.string().optional(),      // App ID ở Meta for Developers
  APPLE_CLIENT_ID: z.string().optional(),      // Services ID ở Apple Developer (vd com.rankev.web)

  // --- Email (quên mật khẩu). Bỏ trống RESEND_API_KEY = chỉ in mã ra log. ---
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().default('Rankev <onboarding@resend.dev>'),
  // Brevo (miễn phí 300 thư/ngày, gửi qua HTTPS — Render free CHẶN cổng SMTP). Chỉ cần xác minh
  // MỘT địa chỉ gửi (BREVO_SENDER, vd Gmail của chủ app), không cần tên miền. Có key → ưu tiên Brevo.
  BREVO_API_KEY: z.string().optional(),
  BREVO_SENDER: z.string().optional(), // email người gửi đã xác minh trên Brevo (mặc định = SUPPORT_EMAIL)

  // --- Kiểm duyệt: email QUẢN TRỊ VIÊN (cách nhau dấu phẩy) — được xem/xử lý báo cáo và nhận
  //     email khi có báo cáo mới. Bỏ trống = không ai có quyền kiểm duyệt. ---
  ADMIN_EMAILS: z.string().default(''),
  // Email hỗ trợ hiện trên các trang chính sách (kháng nghị, bản quyền, xoá tài khoản, an toàn trẻ em).
  SUPPORT_EMAIL: z.string().default('support@rankev.example.com'),

  // --- Thông báo đẩy (Web Push / VAPID). Bỏ trống = tắt. Tạo: `npx web-push generate-vapid-keys`. ---
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default('mailto:support@rankev.example.com'),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
/** Email quản trị viên (chữ thường). */
export const adminEmails = env.ADMIN_EMAILS.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
