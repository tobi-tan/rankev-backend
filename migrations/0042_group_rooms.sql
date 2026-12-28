-- Nhóm bình chọn riêng: chủ nhóm lấy một bài làm mẫu, gửi link cho người thân/bạn bè cùng chọn.
-- Dùng chung hạ tầng phiên trình chiếu; khác ở chỗ người đã chọn thấy ngay kết quả và ai chọn gì.
ALTER TABLE presentation_sessions ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'present' CHECK (mode IN ('present', 'group'));
