-- Đối đầu có nhiều kiểu hiện kết quả do người tạo chọn: head_to_head (thanh tỉ lệ), tug (kéo co),
-- hp (thanh máu), scale (cái cân), crowd (đám đông).
ALTER TABLE posts DROP CONSTRAINT IF EXISTS posts_chart_type_check;
ALTER TABLE posts
  ADD CONSTRAINT posts_chart_type_check
  CHECK (chart_type IN ('bar','pie','head_to_head','hh_classic','h2h_bar','tug','beam','podium','hp','scale','crowd'));

-- Bài mẫu của @rankev: mỗi bài một kiểu hợp chủ đề (bài của người dùng không đổi).
UPDATE posts p SET chart_type = s.style
FROM users u, (VALUES
  ('Phở hay Bún chả?', 'tug'), ('Messi hay Ronaldo?', 'hp'), ('Mèo hay Chó?', 'crowd'), ('Hà Nội hay Sài Gòn?', 'tug'),
  ('Bánh mì hay Xôi?', 'scale'), ('Nhắn tin hay Gọi điện?', 'crowd'), ('Lên văn phòng hay Làm từ xa?', 'scale'),
  ('Tết về quê hay Tết đi du lịch?', 'crowd'), ('Trà sữa hay Chè?', 'tug'), ('Mai vàng hay Hoa đào?', 'scale')
) AS s(title, style)
WHERE u.id = p.author_id AND u.handle = 'rankev' AND p.title = s.title AND p.chart_type = 'head_to_head';

UPDATE posts p SET chart_type = 'hp'
FROM tournament_matches m JOIN tournaments t ON t.id = m.tournament_id JOIN users u ON u.id = t.author_id
WHERE p.id = m.rankie_post_id AND u.handle = 'rankev' AND t.title = 'Món Việt vô địch' AND p.chart_type = 'head_to_head';
UPDATE tournaments t SET settings = coalesce(t.settings, '{}'::jsonb) || '{"duelStyle":"hp"}'::jsonb
FROM users u WHERE u.id = t.author_id AND u.handle = 'rankev' AND t.title = 'Món Việt vô địch';
