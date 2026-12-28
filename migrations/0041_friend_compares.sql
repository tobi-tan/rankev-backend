-- So kết quả với bạn bè: guest mở link mời của inviter và bình chọn → hai người thấy lựa chọn của nhau ở bài đó.
-- Chỉ những cặp ở đây mới xem được phiếu của nhau; mọi nơi khác vẫn chỉ có số liệu gộp.
CREATE TABLE IF NOT EXISTS friend_compares (
  rankie_id   UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  inviter_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guest_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (rankie_id, inviter_id, guest_id),
  CHECK (inviter_id <> guest_id)
);
CREATE INDEX IF NOT EXISTS friend_compares_guest_idx ON friend_compares (guest_id, rankie_id);
CREATE INDEX IF NOT EXISTS friend_compares_inviter_idx ON friend_compares (inviter_id);
