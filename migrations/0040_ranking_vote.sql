-- Kiểu bình chọn "ranking" ("Top 5 của tôi"): option_ids lưu ĐÚNG THỨ TỰ người dùng xếp.
-- Mỗi người xếp k = min(5, số lựa chọn) hạng; hạng 1 được k điểm, hạng k được 1 điểm.
-- Điểm cộng vào rankie_options.votes và vote_events như phiếu thường, nên mọi thống kê dùng chung.
ALTER TABLE posts DROP CONSTRAINT IF EXISTS posts_voting_type_check;
ALTER TABLE posts ADD CONSTRAINT posts_voting_type_check
  CHECK (voting_type IN ('single','multiple','rating','unlimited','ranking'));

CREATE OR REPLACE FUNCTION rk_set_vote(p_user uuid, p_rankie uuid, p_options text[], p_tap boolean)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  ex votes%ROWTYPE;
  old_ids text[];
  v_rank boolean;
BEGIN
  -- Khoá theo (người, bài): hai lần bấm dồn dập phải xếp hàng, kể cả khi chưa có dòng phiếu nào.
  PERFORM pg_advisory_xact_lock(hashtext(p_user::text || ':' || p_rankie::text));
  SELECT voting_type = 'ranking' INTO v_rank FROM posts WHERE id = p_rankie;
  SELECT * INTO ex FROM votes WHERE user_id = p_user AND rankie_id = p_rankie FOR UPDATE;
  old_ids := COALESCE(ex.option_ids, '{}');

  -- Khoá các lựa chọn theo thứ tự cố định: hai người đổi phe ngược chiều không khoá chéo nhau.
  PERFORM 1 FROM rankie_options
    WHERE rankie_id = p_rankie AND id::text = ANY (old_ids || p_options)
    ORDER BY id FOR UPDATE;

  IF p_tap THEN
    UPDATE rankie_options
      SET votes = votes + 1,
          voters = voters + CASE WHEN p_options[1] = ANY (old_ids) THEN 0 ELSE 1 END
      WHERE rankie_id = p_rankie AND id::text = p_options[1];
    INSERT INTO vote_events (rankie_id, option_id, delta) VALUES (p_rankie, p_options[1]::uuid, 1);
  ELSE
    WITH d AS (
      SELECT x.id, SUM(x.pt)::int AS pt, SUM(x.n)::int AS n
      FROM (
        SELECT id, CASE WHEN v_rank THEN cardinality(p_options) - ord + 1 ELSE 1 END AS pt, 1 AS n
          FROM unnest(p_options) WITH ORDINALITY AS a(id, ord)
        UNION ALL
        SELECT id, -(CASE WHEN v_rank THEN cardinality(old_ids) - ord + 1 ELSE 1 END), -1
          FROM unnest(old_ids) WITH ORDINALITY AS b(id, ord)
      ) x
      GROUP BY x.id HAVING SUM(x.pt) <> 0 OR SUM(x.n) <> 0
    ), u AS (
      UPDATE rankie_options o
        SET votes = GREATEST(o.votes + d.pt, 0), voters = GREATEST(o.voters + d.n, 0)
        FROM d WHERE o.rankie_id = p_rankie AND o.id::text = d.id
    )
    INSERT INTO vote_events (rankie_id, option_id, delta) SELECT p_rankie, d.id::uuid, d.pt FROM d WHERE d.pt <> 0;
  END IF;

  IF cardinality(p_options) = 0 THEN
    DELETE FROM votes WHERE id = ex.id;
  ELSIF ex.id IS NULL THEN
    INSERT INTO votes (user_id, rankie_id, option_ids) VALUES (p_user, p_rankie, p_options);
  ELSE
    UPDATE votes
      SET option_ids = p_options, updated_at = now(),
          tap_count = tap_count + CASE WHEN p_tap THEN 1 ELSE 0 END
      WHERE id = ex.id;
  END IF;
END $$;
