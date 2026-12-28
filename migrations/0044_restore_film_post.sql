-- Chủ dự án muốn giữ lại bài xếp hạng phim đã gỡ ở 0043 (kèm bình luận của họ bị gỡ cùng lúc). Cơ sở dữ liệu khác không có bài này.
UPDATE comments c SET deleted_at = NULL FROM posts p WHERE p.id = '6efea089-2f30-4c9a-85e3-a2c593bf18cd' AND c.post_id = p.id AND c.deleted_at = p.deleted_at;
UPDATE posts SET deleted_at = NULL WHERE id = '6efea089-2f30-4c9a-85e3-a2c593bf18cd';
