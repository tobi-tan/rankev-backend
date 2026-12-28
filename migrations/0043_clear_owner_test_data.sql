-- Chủ dự án yêu cầu (28/12/2026) xoá dữ liệu thử do tài khoản của họ tạo. Tài khoản được xác định qua giải đấu thử,
-- nên cơ sở dữ liệu khác không có giải này thì không có gì thay đổi.
-- Bài và bình luận: đánh dấu xoá (khôi phục được). Giải đấu không có cột đánh dấu nên lưu bản sao rồi mới xoá.
CREATE TABLE IF NOT EXISTS removed_data (id BIGSERIAL PRIMARY KEY, kind TEXT NOT NULL, data JSONB NOT NULL, removed_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TEMP TABLE clear_owner ON COMMIT DROP AS SELECT author_id AS id FROM tournaments WHERE id = 'def78096-66f9-4a3e-8553-22e9229a046e';
INSERT INTO removed_data (kind, data)
  SELECT 'tournament', jsonb_build_object('tournament', to_jsonb(t), 'matches', (SELECT jsonb_agg(to_jsonb(m)) FROM tournament_matches m WHERE m.tournament_id = t.id),
    'comments', (SELECT jsonb_agg(to_jsonb(c)) FROM comments c WHERE c.tournament_id = t.id))
  FROM tournaments t WHERE t.author_id IN (SELECT id FROM clear_owner);
UPDATE posts SET deleted_at = now() WHERE deleted_at IS NULL AND author_id IN (SELECT id FROM clear_owner);
UPDATE comments SET deleted_at = now() WHERE deleted_at IS NULL AND user_id IN (SELECT id FROM clear_owner);
DELETE FROM tournaments WHERE author_id IN (SELECT id FROM clear_owner);
