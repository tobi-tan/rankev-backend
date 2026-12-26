-- Ghi một phiếu trong MỘT lượt gọi (trước đây 7-8 câu lệnh nối tiếp, mỗi câu tốn một vòng mạng).
-- p_options rỗng = huỷ phiếu. p_tap = bình chọn không giới hạn (mỗi lần gõ cộng một phiếu).
CREATE OR REPLACE FUNCTION rk_set_vote(p_user uuid, p_rankie uuid, p_options text[], p_tap boolean)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  ex votes%ROWTYPE;
  old_ids text[];
BEGIN
  -- Khoá theo (người, bài): hai lần bấm dồn dập phải xếp hàng, kể cả khi chưa có dòng phiếu nào.
  PERFORM pg_advisory_xact_lock(hashtext(p_user::text || ':' || p_rankie::text));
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
      SELECT x.id, SUM(x.n)::int AS n
      FROM (SELECT unnest(p_options) AS id, 1 AS n UNION ALL SELECT unnest(old_ids), -1) x
      GROUP BY x.id HAVING SUM(x.n) <> 0
    ), u AS (
      UPDATE rankie_options o
        SET votes = GREATEST(o.votes + d.n, 0), voters = GREATEST(o.voters + d.n, 0)
        FROM d WHERE o.rankie_id = p_rankie AND o.id::text = d.id
    )
    INSERT INTO vote_events (rankie_id, option_id, delta) SELECT p_rankie, d.id::uuid, d.n FROM d;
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
