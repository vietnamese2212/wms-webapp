-- 15/12/2026 — rà Gemini ST-39: gán ô Sơ đồ kho (warehouse_map_assign_cells).
--   · Khoá theo kho (pg_advisory_xact_lock) — hai lượt kéo kệ cùng lúc không còn cùng qua phép kiểm chồng ô rồi cùng ghi.
--   · Chặn đặt kệ / cửa lên ô tường (ON_WALL) — bản cũ chỉ tô tường trên màn.
--   · Tường trên trình vẽ là NHÁP (ghi khi bấm "Lưu khung"), kệ thì ghi ngay. Dời cả nhóm tường + kệ, hoặc xoá tường trong nháp rồi
--     đặt kệ vào đó, thì kệ rơi vào ô tường ĐÃ LƯU mà người vẽ đã gỡ. Tham số mới `p_vacated` = các ô tường người vẽ đang gỡ / dời đi
--     trong nháp: hàm bỏ qua đúng các ô đó. Gọi thẳng API không gửi gì ⇒ chặn đủ.
-- Thân hàm lấy từ định nghĩa đang chạy (staging = DB tại máy, so 15/12), chỉ thêm các khối trên. Thêm tham số có mặc định ⇒ bỏ bản
-- 3 tham số (hai bản cùng tên thì PostgREST không chọn được). Backend cũ gọi 3 tham số vẫn chạy nhờ mặc định.

BEGIN;

DROP FUNCTION IF EXISTS public.warehouse_map_assign_cells(text, jsonb, text);

CREATE OR REPLACE FUNCTION public.warehouse_map_assign_cells(p_warehouse_id text, p_items jsonb, p_actor text, p_vacated jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_n       integer;
  v_bad     integer;
  v_w       integer;
  v_h       integer;
  v_conf    jsonb;
  v_updated integer;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'BAD_ITEMS');
  END IF;
  SELECT count(*) INTO v_n FROM jsonb_array_elements(p_items);
  IF v_n = 0 THEN RETURN jsonb_build_object('ok', true, 'updated', 0); END IF;
  IF v_n > 2000 THEN RETURN jsonb_build_object('ok', false, 'error', 'TOO_MANY'); END IF;

  -- ST-39 (15/12): hai người cùng kéo kệ vào một ô đều qua phép kiểm chồng ô (mỗi bên chưa thấy bên kia) rồi cùng ghi.
  -- Khoá theo kho cho tới hết giao dịch: lượt sau chờ lượt trước ghi xong rồi mới kiểm.
  PERFORM pg_advisory_xact_lock(hashtextextended('warehouse_map:' || p_warehouse_id, 0));

  DROP TABLE IF EXISTS tmp_assign;
  CREATE TEMP TABLE tmp_assign ON COMMIT DROP AS
    SELECT (e->>'location_id')::text AS location_id,
           NULLIF(e->>'grid_x', '')::int AS gx,
           NULLIF(e->>'grid_y', '')::int AS gy,
           greatest(1, least(100, coalesce(NULLIF(e->>'grid_w', '')::int, 1))) AS gw,
           greatest(1, least(100, coalesce(NULLIF(e->>'grid_h', '')::int, 1))) AS gh
      FROM jsonb_array_elements(p_items) e;

  SELECT count(*) INTO v_bad
    FROM tmp_assign t LEFT JOIN public."Location" l ON l.id = t.location_id
   WHERE l.id IS NULL OR l.warehouse_id IS DISTINCT FROM p_warehouse_id;
  IF v_bad > 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_IN_WAREHOUSE', 'count', v_bad); END IF;

  IF EXISTS (SELECT 1 FROM tmp_assign WHERE (gx IS NULL) <> (gy IS NULL)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'HALF_COORD');
  END IF;

  SELECT width, height INTO v_w, v_h FROM public.warehouse_maps WHERE warehouse_id = p_warehouse_id;
  IF v_w IS NOT NULL AND EXISTS (
       SELECT 1 FROM tmp_assign WHERE gx IS NOT NULL AND (gx < 0 OR gy < 0 OR gx + gw > v_w OR gy + gh > v_h)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'OUT_OF_BOUNDS');
  END IF;

  -- ST-39 (15/12): ô TƯỜNG (warehouse_maps.blocked = [[x, y], …]) không đặt được kệ / cửa lên — bản cũ chỉ tô tường, không chặn.
  -- Trừ các ô người vẽ đang gỡ / dời đi trong nháp (p_vacated).
  SELECT coalesce(jsonb_agg(jsonb_build_object('location_code', w.location_code, 'x', w.bx, 'y', w.by)), '[]'::jsonb)
    INTO v_conf
    FROM (
      SELECT l.location_code, (b->>0)::int AS bx, (b->>1)::int AS by
        FROM tmp_assign t
        JOIN public."Location" l ON l.id = t.location_id
        JOIN public.warehouse_maps wm ON wm.warehouse_id = p_warehouse_id
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(wm.blocked) = 'array' THEN wm.blocked ELSE '[]'::jsonb END) b
       WHERE t.gx IS NOT NULL
         AND (b->>0)::int >= t.gx AND (b->>0)::int < t.gx + t.gw
         AND (b->>1)::int >= t.gy AND (b->>1)::int < t.gy + t.gh
         AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_vacated) = 'array' THEN p_vacated ELSE '[]'::jsonb END) v
            WHERE jsonb_typeof(v) = 'array' AND v->>0 = b->>0 AND v->>1 = b->>1)
       LIMIT 20
    ) w;
  IF jsonb_array_length(v_conf) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ON_WALL', 'conflicts', v_conf);
  END IF;

  WITH mine AS (
    SELECT t.location_id, t.gx, t.gy, t.gw, t.gh, l.location_code,
           CASE WHEN l.kind = 'STORAGE' THEN coalesce(l.sub_code, '') || '|' || coalesce(l.row, '') ELSE 'K|' || l.id END AS foot
      FROM tmp_assign t JOIN public."Location" l ON l.id = t.location_id
     WHERE t.gx IS NOT NULL
  ), others AS (
    SELECT l.id, l.grid_x gx, l.grid_y gy, l.grid_w gw, l.grid_h gh, l.location_code,
           CASE WHEN l.kind = 'STORAGE' THEN coalesce(l.sub_code, '') || '|' || coalesce(l.row, '') ELSE 'K|' || l.id END AS foot
      FROM public."Location" l
     WHERE l.warehouse_id = p_warehouse_id AND l.grid_x IS NOT NULL AND l.is_active
       AND l.id NOT IN (SELECT location_id FROM tmp_assign)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('location_code', c.a, 'other_code', c.b, 'x', c.x, 'y', c.y)), '[]'::jsonb)
    INTO v_conf
    FROM (
      SELECT m.location_code a, o.location_code b, m.gx x, m.gy y
        FROM mine m JOIN others o
          ON o.foot <> m.foot
         AND m.gx < o.gx + o.gw AND o.gx < m.gx + m.gw
         AND m.gy < o.gy + o.gh AND o.gy < m.gy + m.gh
      UNION ALL
      SELECT m1.location_code, m2.location_code, m1.gx, m1.gy
        FROM mine m1 JOIN mine m2
          ON m1.foot <> m2.foot AND m1.location_id < m2.location_id
         AND m1.gx < m2.gx + m2.gw AND m2.gx < m1.gx + m1.gw
         AND m1.gy < m2.gy + m2.gh AND m2.gy < m1.gy + m1.gh
      LIMIT 20
    ) c;
  IF jsonb_array_length(v_conf) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'CELL_CONFLICT', 'conflicts', v_conf);
  END IF;

  UPDATE public."Location" l
     SET grid_x = t.gx, grid_y = t.gy, grid_w = t.gw, grid_h = t.gh, updated_at = now(), updated_by = p_actor
    FROM tmp_assign t
   WHERE l.id = t.location_id;
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'updated', v_updated);
END;
$function$
;

REVOKE ALL ON FUNCTION public.warehouse_map_assign_cells(text, jsonb, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_map_assign_cells(text, jsonb, text, jsonb) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
