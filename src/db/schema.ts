import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  bigint,
  bigserial,
  smallint,
  timestamp,
  jsonb,
  numeric,
  primaryKey,
  unique,
  index,
} from 'drizzle-orm/pg-core';

/**
 * Drizzle schema — source of truth for query typing.
 * The runnable DDL lives in ./migrations/0001_init.sql (applied by `npm run db:migrate`).
 * Keep both in sync when the schema changes.
 */

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  handle: text('handle').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash'), // null = tài khoản mạng xã hội (không có mật khẩu)
  provider: text('provider'),          // 'google' | 'facebook' | 'apple' | null (email)
  providerId: text('provider_id'),
  avatarEmoji: text('avatar_emoji'),
  avatarColor: text('avatar_color'),
  avatarUrl: text('avatar_url'),
  bio: text('bio'),
  verified: boolean('verified').notNull().default(false),
  rankPoints: integer('rank_points').notNull().default(0),
  // Nhân khẩu học (tùy chọn). Ẩn = riêng tư (không hiện công khai) nhưng vẫn lưu.
  ageRange: text('age_range'), // khoảng tuổi (suy ra từ ngày sinh, dùng cho thống kê)
  dateOfBirth: text('date_of_birth'), // 'YYYY-MM-DD' (cột date; đọc/ghi dạng chuỗi)
  gender: text('gender'),
  occupation: text('occupation'),
  demographicsPublic: jsonb('demographics_public').$type<Record<string, boolean>>().notNull().default({}),
  // Khoá do vi phạm (migration 0034): không đăng nhập được, bài bị ẩn khỏi người khác.
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
  // false = handle tạm (tài khoản MXH mới) → app bắt người dùng tự chọn @handle (0035).
  handleConfirmed: boolean('handle_confirmed').notNull().default(true),
  // Xác minh email "mềm" (0036): không chặn dùng app, chỉ nhắc. Tài khoản MXH = true.
  emailVerified: boolean('email_verified').notNull().default(false),
  suspendReason: text('suspend_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// Phiếu onboarding — hiện kết quả cộng đồng ngay trong onboarding.
export const onboardingVotes = pgTable(
  'onboarding_votes',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    voteKey: text('vote_key').notNull(), // 'theme' | 'type' | 'rating' | 'age' | 'gender' | 'occupation'
    choice: text('choice').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.voteKey, t.choice] }),
    keyIdx: index('onboarding_votes_key_idx').on(t.voteKey, t.choice),
  }),
);

export const posts = pgTable(
  'posts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type', { enum: ['rankie', 'path', 'deck'] }).notNull(),
    deckMode: text('deck_mode', { enum: ['survey', 'exam'] }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    caption: text('caption'),
    category: text('category'),
    tags: jsonb('tags').$type<string[]>(), // hashtag tự do (thay danh mục cố định)
    media: jsonb('media').$type<{ type?: string; color?: string; emoji?: string; url?: string }>(),
    voteMarker: jsonb('vote_marker').$type<{ emoji?: string; image?: string }>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }), // soft-delete (thùng rác) | null = còn sống
    opensAt: timestamp('opens_at', { withTimezone: true }), // hẹn giờ lên sóng | null = mở ngay
    // Quyền riêng tư (0032): public | unlisted (chỉ ai có link) | private (chỉ chủ bài). CHECK ở DB.
    visibility: text('visibility').notNull().default('public'),
    pinned: boolean('pinned').notNull().default(false), // ghim đầu hồ sơ
    hidden: boolean('hidden').notNull().default(false), // chủ bài "Ẩn bài đăng" — chỉ chủ thấy
    removedAt: timestamp('removed_at', { withTimezone: true }), // bị GỠ do vi phạm (0034)
    closesAt: timestamp('closes_at', { withTimezone: true }),
    live: boolean('live').notNull().default(false),
    sponsored: boolean('sponsored').notNull().default(false),
    allowGuestPresent: boolean('allow_guest_present').notNull().default(false),
    seriesId: uuid('series_id'),
    votingType: text('voting_type', {
      enum: ['single', 'multiple', 'rating', 'unlimited', 'ranking'],
    }),
    chartType: text('chart_type', { enum: ['bar', 'pie', 'head_to_head', 'hh_classic', 'h2h_bar', 'tug', 'beam', 'podium', 'hp', 'scale', 'crowd'] }),
    revealMode: text('reveal_mode', {
      enum: ['all', 'names', 'stats', 'hidden'],
    }).default('hidden'),
    hideEndingCount: boolean('hide_ending_count').notNull().default(false),
    examDurationMinutes: integer('exam_duration_minutes'),
    passingScore: numeric('passing_score', { precision: 6, scale: 2 }),
  },
  (t) => ({
    typeCreatedIdx: index('posts_type_created_idx').on(t.type, t.createdAt, t.id),
    authorIdx: index('posts_author_idx').on(t.authorId),
  }),
);

export const rankieOptions = pgTable(
  'rankie_options',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rankieId: uuid('rankie_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    label: text('label'),
    emoji: text('emoji'),
    flag: text('flag'),
    imageUrl: text('image_url'),
    color: text('color'),
    position: integer('position').notNull().default(0),
    votes: bigint('votes', { mode: 'number' }).notNull().default(0),
    voters: integer('voters').notNull().default(0),
    // Option có thể trỏ tới một thực thể Rankev thay vì chỉ text: 'post' | 'user' | 'comment'.
    // Polymorphic → không FK. `label` vẫn lưu ảnh chụp tên/tiêu đề để feed hiển thị không cần hydrate.
    refType: text('ref_type'),
    refId: text('ref_id'),
  },
  (t) => ({
    rankieIdx: index('rankie_options_rankie_idx').on(t.rankieId, t.position),
  }),
);

export const votes = pgTable(
  'votes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rankieId: uuid('rankie_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    optionIds: text('option_ids').array().notNull().default([]),
    tapCount: integer('tap_count').notNull().default(1),
    votedAt: timestamp('voted_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userRankieUnique: unique('votes_user_rankie_unique').on(t.userId, t.rankieId),
  }),
);

// Nhật ký phiếu ẩn danh (migration 0028) — nguồn số liệu thật cho "Dòng thời gian cạnh tranh".
export const voteEvents = pgTable(
  'vote_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    rankieId: uuid('rankie_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    optionId: uuid('option_id').notNull(),
    delta: integer('delta').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    rankieIdx: index('vote_events_rankie_idx').on(t.rankieId, t.createdAt),
  }),
);

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Một comment thuộc POST hoặc GIẢI ĐẤU (một trong hai).
    postId: uuid('post_id').references(() => posts.id, { onDelete: 'cascade' }),
    tournamentId: uuid('tournament_id').references(() => tournaments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    text: text('text'),
    imageUrl: text('image_url'),
    emoji: text('emoji'),
    supports: text('supports').array(),
    rankUp: integer('rank_up').notNull().default(0),
    rankDown: integer('rank_down').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => ({
    postIdx: index('comments_post_idx').on(t.postId, t.createdAt),
  }),
);

export const bookmarks = pgTable(
  'bookmarks',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    bookmarkedAt: timestamp('bookmarked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.postId] }),
  }),
);

// Kho "Đã lưu" chung: bài viết / người dùng / bình luận (gộp bookmark + giỏ Rankie).
export const saves = pgTable(
  'saves',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    refType: text('ref_type').notNull(), // 'post' | 'user' | 'comment'
    refId: text('ref_id').notNull(),
    preview: jsonb('preview'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.refType, t.refId] }) }),
);

// Thông báo (hiện chỉ dùng cho @nhắc tên trong bình luận; mở rộng type sau).
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('web'), // 'web' | 'fcm'
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh'),
    auth: text('auth'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ userIdx: index('push_subscriptions_user_idx').on(t.userId) }),
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id') // người NHẬN thông báo
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // 'mention'
    actorId: uuid('actor_id') // người gây ra (người bình luận)
      .references(() => users.id, { onDelete: 'cascade' }),
    postId: uuid('post_id').references(() => posts.id, { onDelete: 'cascade' }),
    tournamentId: uuid('tournament_id').references(() => tournaments.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id').references(() => comments.id, { onDelete: 'cascade' }),
    text: text('text'), // trích đoạn nội dung để hiển thị nhanh
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ userIdx: index('notifications_user_idx').on(t.userId, t.createdAt) }),
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userIdx: index('refresh_tokens_user_idx').on(t.userId),
  }),
);

export const passwordResets = pgTable(
  'password_resets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ userIdx: index('password_resets_user_idx').on(t.userId, t.createdAt) }),
);

// Mã xác minh email (0036) — chỉ lưu HASH, hết hạn 30 phút, sai quá 5 lần → huỷ.
export const emailVerifications = pgTable(
  'email_verifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ userIdx: index('email_verifications_user_idx').on(t.userId, t.createdAt) }),
);

export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetType: text('target_type', { enum: ['post', 'comment', 'user'] }).notNull(),
    targetId: uuid('target_id').notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    status: text('status', { enum: ['open', 'reviewed', 'actioned', 'dismissed'] })
      .notNull()
      .default('open'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    resolution: text('resolution'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    targetIdx: index('reports_target_idx').on(t.targetType, t.targetId),
    statusIdx: index('reports_status_idx').on(t.status, t.createdAt),
    uniqueReport: unique('reports_unique_idx').on(t.reporterId, t.targetType, t.targetId),
  }),
);

export const userBlocks = pgTable(
  'user_blocks',
  {
    blockerId: uuid('blocker_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blockedId: uuid('blocked_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.blockerId, t.blockedId] }),
    blockedIdx: index('user_blocks_blocked_idx').on(t.blockedId),
  }),
);

// "Ẩn bài của @x" (migration 0029) — chỉ lọc khỏi feed, không chặn hồ sơ/tin nhắn.
export const userMutes = pgTable(
  'user_mutes',
  {
    muterId: uuid('muter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mutedId: uuid('muted_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.muterId, t.mutedId] }) }),
);

// "Không quan tâm" một bài (migration 0029).
export const hiddenPosts = pgTable(
  'hidden_posts',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.postId] }) }),
);

export const commentRanks = pgTable(
  'comment_ranks',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    value: smallint('value').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.commentId] }),
    commentIdx: index('comment_ranks_comment_idx').on(t.commentId),
  }),
);

export const pathQuestions = pgTable(
  'path_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    text: text('text'),
    sceneImageUrl: text('scene_image_url'),
    isEntry: boolean('is_entry').notNull().default(false),
  },
  (t) => ({ postIdx: index('path_questions_post_idx').on(t.postId, t.position) }),
);

export const pathAnswers = pgTable(
  'path_answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    questionId: uuid('question_id')
      .notNull()
      .references(() => pathQuestions.id, { onDelete: 'cascade' }),
    label: text('label'),
    emoji: text('emoji'),
    imageUrl: text('image_url'),
    hotspotX: numeric('hotspot_x', { precision: 5, scale: 2 }),
    hotspotY: numeric('hotspot_y', { precision: 5, scale: 2 }),
    targetType: text('target_type', { enum: ['question', 'ending'] }),
    targetId: text('target_id'),
    position: integer('position').notNull().default(0),
  },
  (t) => ({ questionIdx: index('path_answers_question_idx').on(t.questionId, t.position) }),
);

export const pathEndings = pgTable(
  'path_endings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    emoji: text('emoji'),
    imageUrl: text('image_url'),
    count: integer('count').notNull().default(0),
    comment: text('comment'),
  },
  (t) => ({ postNameUnique: unique('path_endings_post_name_unique').on(t.postId, t.name) }),
);

export const deckQuestions = pgTable(
  'deck_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    text: text('text'),
    votingType: text('voting_type', { enum: ['single', 'multiple', 'rating', 'text'] }),
    points: numeric('points', { precision: 6, scale: 2 }).notNull().default('0'),
    imageUrl: text('image_url'),
  },
  (t) => ({ postIdx: index('deck_questions_post_idx').on(t.postId, t.position) }),
);

export const deckOptions = pgTable(
  'deck_options',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    questionId: uuid('question_id')
      .notNull()
      .references(() => deckQuestions.id, { onDelete: 'cascade' }),
    label: text('label'),
    emoji: text('emoji'),
    imageUrl: text('image_url'),
    correct: boolean('correct').notNull().default(false),
    position: integer('position').notNull().default(0),
  },
  (t) => ({ questionIdx: index('deck_options_question_idx').on(t.questionId, t.position) }),
);

export const participations = pgTable(
  'participations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    deckMode: text('deck_mode'),
    endingName: text('ending_name'),
    score: numeric('score', { precision: 6, scale: 2 }),
    correctCount: integer('correct_count'),
    totalGradable: integer('total_gradable'),
    answers: jsonb('answers'),
    detail: text('detail'),
    participatedAt: timestamp('participated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userPostUnique: unique('participations_user_post_unique').on(t.userId, t.postId),
    postIdx: index('participations_post_idx').on(t.postId),
  }),
);

export const pathUnlocks = pgTable(
  'path_unlocks',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    endingName: text('ending_name').notNull(),
    unlockedAt: timestamp('unlocked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.postId, t.endingName] }) }),
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Comment = typeof comments.$inferSelect;
export type PathQuestion = typeof pathQuestions.$inferSelect;
export type PathAnswer = typeof pathAnswers.$inferSelect;
export type PathEnding = typeof pathEndings.$inferSelect;
export const rankUps = pgTable(
  'rank_ups',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tier: integer('tier').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.authorId] }),
    authorIdx: index('rank_ups_author_idx').on(t.authorId),
  }),
);

export const series = pgTable(
  'series',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ authorIdx: index('series_author_idx').on(t.authorId) }),
);

export const seriesPosts = pgTable(
  'series_posts',
  {
    seriesId: uuid('series_id')
      .notNull()
      .references(() => series.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.seriesId, t.postId] }),
    postIdx: index('series_posts_post_idx').on(t.postId),
  }),
);

export const presentationSessions = pgTable(
  'presentation_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    hostId: uuid('host_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    // live_at: null = đang ở phòng chờ; set khi host bấm "Bắt đầu" → vào giai đoạn thi.
    liveAt: timestamp('live_at', { withTimezone: true }),
    // ends_at: tự hết giờ (live_at + thời lượng exam); null = không giới hạn.
    endsAt: timestamp('ends_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    participants: integer('participants').notNull().default(0),
    avgScore: numeric('avg_score', { precision: 6, scale: 2 }),
    totalVotes: integer('total_votes'),
    code: text('code'),
    mode: text('mode', { enum: ['present', 'group'] }).notNull().default('present'), // group = nhóm bình chọn riêng
  },
  (t) => ({
    hostIdx: index('presentation_sessions_host_idx').on(t.hostId, t.startedAt),
    postIdx: index('presentation_sessions_post_idx').on(t.postId),
    codeIdx: index('presentation_sessions_code_idx').on(t.code),
  }),
);

// Người tham gia THẬT của một phiên trình chiếu trực tiếp (join bằng mã).
export const liveParticipants = pgTable(
  'live_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => presentationSessions.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    answers: jsonb('answers'),
    score: numeric('score', { precision: 6, scale: 2 }),
    correctCount: integer('correct_count'),
    totalGradable: integer('total_gradable'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ sessionIdx: index('live_participants_session_idx').on(t.sessionId) }),
);
export type LiveParticipant = typeof liveParticipants.$inferSelect;

// ---------- Giải đấu (đấu loại trực tiếp) — mỗi ván là một Rankie 1v1 thật ----------
export const tournaments = pgTable('tournaments', {
  id: uuid('id').primaryKey().defaultRandom(),
  authorId: uuid('author_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  category: text('category'),
  status: text('status').notNull().default('active'), // 'active' | 'done'
  currentRound: integer('current_round').notNull().default(0),
  championRef: jsonb('champion_ref'), // đối thủ vô địch | null
  // Cấu hình dùng lại cho mọi ván (kể cả vòng sau): { caption, closesInHours,
  // allowGuestPresent } — để rankie mỗi ván kế thừa giống bài rankie thường.
  settings: jsonb('settings'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tournamentMatches = pgTable(
  'tournament_matches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tournamentId: uuid('tournament_id')
      .notNull()
      .references(() => tournaments.id, { onDelete: 'cascade' }),
    round: integer('round').notNull(),
    position: integer('position').notNull(),
    aRef: jsonb('a_ref'), // { name, emoji, color, refType?, refId? } | null (bye/chờ)
    bRef: jsonb('b_ref'),
    rankiePostId: uuid('rankie_post_id').references(() => posts.id, { onDelete: 'set null' }),
    winnerRef: jsonb('winner_ref'), // đối thủ thắng | null (chưa chốt)
    opensAt: timestamp('opens_at', { withTimezone: true }), // giờ mở bình chọn | null = mở ngay
  },
  (t) => ({ tourIdx: index('tournament_matches_tour_idx').on(t.tournamentId, t.round, t.position) }),
);
// Đánh dấu (lưu) giải đấu — bookmarks thường khoá theo post_id nên giải cần bảng riêng.
export const tournamentBookmarks = pgTable(
  'tournament_bookmarks',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tournamentId: uuid('tournament_id')
      .notNull()
      .references(() => tournaments.id, { onDelete: 'cascade' }),
    bookmarkedAt: timestamp('bookmarked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.tournamentId] }) }),
);

export type Tournament = typeof tournaments.$inferSelect;
export type TournamentMatch = typeof tournamentMatches.$inferSelect;

// ---------- Nhắn tin (chat) ----------
// Cuộc trò chuyện: DM (2 người) hoặc nhóm. DM title = null (FE tự lấy tên đối phương).
export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  isGroup: boolean('is_group').notNull().default(false),
  title: text('title'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const conversationMembers = pgTable(
  'conversation_members',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lastReadAt: timestamp('last_read_at', { withTimezone: true }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.conversationId, t.userId] }),
    userIdx: index('conversation_members_user_idx').on(t.userId),
  }),
);

// Tin nhắn: kind 'text' | 'share' (chia sẻ bài: refType/refId) | 'poll' (bình chọn nhanh).
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('text'),
    body: text('body'),
    refType: text('ref_type'), // share: 'rankie' | 'path' | 'deck' | 'post'
    refId: text('ref_id'),
    poll: jsonb('poll'), // poll: { question, options: [{ label, emoji }] }
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ convIdx: index('messages_conv_idx').on(t.conversationId, t.createdAt) }),
);

export const messagePollVotes = pgTable(
  'message_poll_votes',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    optionIdx: integer('option_idx').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.messageId, t.userId] }) }),
);

export type DeckQuestion = typeof deckQuestions.$inferSelect;
export type DeckOption = typeof deckOptions.$inferSelect;
export type Participation = typeof participations.$inferSelect;
export type Series = typeof series.$inferSelect;
export type PresentationSession = typeof presentationSessions.$inferSelect;
export type Post = typeof posts.$inferSelect;
export type RankieOption = typeof rankieOptions.$inferSelect;
export type Vote = typeof votes.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
