-- 14/12/2026 — rà Gemini ST-10: pallet QA giữ lọt quy trình Fill.
-- `fill_candidates` (dialog "Đổi date chỉ định" của Fill) liệt kê cả pallet có qa_status_id ≠ OK, trong khi cửa
-- quét xuất không cho lấy pallet đó (isPickEligible / qa_is_hold). Thêm điều kiện qa_is_hold — cùng một luật.
-- Phần còn lại của hàm giữ nguyên bản 20260805d.

BEGIN;

CREATE OR REPLACE FUNCTION fill_candidates(
  p_wh_scope     text[],
  p_warehouse_id text,
  p_material_id  text,
  p_limit        int DEFAULT 200
) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE r jsonb;
BEGIN
  IF p_warehouse_id IS NULL OR p_material_id IS NULL THEN
    RETURN jsonb_build_object('rows', '[]'::jsonb, 'error', 'INVALID_INPUT');
  END IF;
  IF p_wh_scope IS NOT NULL AND NOT (p_warehouse_id = ANY (p_wh_scope)) THEN
    RETURN jsonb_build_object('rows', '[]'::jsonb, 'error', 'OUT_OF_SCOPE');
  END IF;

  SELECT jsonb_build_object('rows', COALESCE(jsonb_agg(x ORDER BY x->>'fefo_key' NULLS LAST, x->>'production_date' NULLS LAST), '[]'::jsonb))
  INTO r
  FROM (
    SELECT jsonb_build_object(
             'entry_id',           e.id,
             'pallet_code',        e.pallet_code,
             'from_location_id',   e.location_id,
             'from_location_code', l.location_code,
             'avail',              GREATEST(0, e.cartons_remaining - COALESCE(e.cartons_reserved, 0)),
             'production_date',    e.production_date,
             'fefo_key',           COALESCE(e.expiry_date,
                                     (e.production_date
                                      + make_interval(days => COALESCE(e.shelf_life_days, m.shelf_life_days, 0)))::date)
           ) AS x
    FROM "InventoryEntry" e
    JOIN "Location" l ON l.id = e.location_id
    LEFT JOIN "Material" m ON m.id = e.material_id
    WHERE l.warehouse_id = p_warehouse_id AND NOT l.is_pick_face
      AND e.material_id = p_material_id
      AND e.status IN ('IN_STOCK', 'PARTIAL', 'LOOSE_PICKING') AND e.cartons_remaining > 0
      AND GREATEST(0, e.cartons_remaining - COALESCE(e.cartons_reserved, 0)) > 0
      AND NOT public.qa_is_hold(e.qa_status_id)
    ORDER BY COALESCE(e.expiry_date,
               (e.production_date + make_interval(days => COALESCE(e.shelf_life_days, m.shelf_life_days, 0)))::date)
             NULLS LAST, e.production_date NULLS LAST, e.id
    LIMIT GREATEST(p_limit, 1)
  ) s;

  RETURN r;
END $$;

COMMIT;
