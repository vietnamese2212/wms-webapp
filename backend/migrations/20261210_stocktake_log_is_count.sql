-- 10/12/2026 (rà Gemini ST-08): StocktakeLog gánh HAI sổ — lượt KIỂM KÊ và vết CHUYỂN VỊ TRÍ (services/palletMoveLog).
-- cycle_count_info lấy MAX(counted_at) trên mọi dòng ⇒ một cú "✓ Xong" ở Việc cần làm / chuyển vị trí hàng loạt / quét Fill
-- đặt lại "vừa kiểm" cho mã hàng ⇒ mã hạng A rời danh sách đến hạn kiểm. Tab Lịch sử kiểm cũng đếm các dòng đó là lượt kiểm.
-- Cột is_count phân biệt: palletMoveLog ghi is_count = mark_stocktake (chỉ lượt QUÉT TEM mới tính là kiểm); cửa kiểm kê ghi true.
-- Thuần cộng thêm, mặc định true (hành vi cũ cho mọi cửa chưa biết cột).

BEGIN;

ALTER TABLE "StocktakeLog" ADD COLUMN IF NOT EXISTS is_count boolean NOT NULL DEFAULT true;

-- Dữ liệu cũ: dòng do palletMoveLog ghi = không đếm số lượng + có ô đích + có ghi chú lý do chuyển.
-- Trừ nhánh "Kiểm kê qua chuyển vị trí (quét QR)" (mark_stocktake = true). Dòng kiểm kê ở màn Kiểm kê ghi note = ghi chú cờ (thường NULL).
UPDATE "StocktakeLog" SET is_count = false
 WHERE is_count AND physical_qty IS NULL AND location_changed_to IS NOT NULL AND note IS NOT NULL
   AND note <> 'Kiểm kê qua chuyển vị trí (quét QR)'
   AND note NOT LIKE 'Thực tế:%';

CREATE OR REPLACE FUNCTION cycle_count_info(p_warehouse_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET plan_cache_mode = 'force_custom_plan' AS $$
DECLARE v jsonb;
BEGIN
  SELECT jsonb_build_object(
    'last_counted', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('material_id', material_id, 'last_at', last_at))
      FROM (
        SELECT material_id, MAX(counted_at) AS last_at
        FROM "StocktakeLog"
        WHERE warehouse_id::text = p_warehouse_id AND material_id IS NOT NULL AND is_count
        GROUP BY material_id
        LIMIT 10000   -- cầu chì: nhiều hơn 10k mã từng kiểm trong 1 kho là bất thường
      ) t
    ), '[]'::jsonb),
    'material_locs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('material_id', material_id, 'loc_ids', loc_ids, 'loc_codes', loc_codes))
      FROM (
        SELECT e.material_id,
               (array_agg(DISTINCT l.id::text))[1:200]           AS loc_ids,   -- cap 200 vị trí/mã
               (array_agg(DISTINCT l.location_code))[1:5]        AS loc_codes  -- mẫu hiển thị
        FROM "InventoryEntry" e
        JOIN "Location" l ON l.id = e.location_id
        WHERE e.warehouse_id::text = p_warehouse_id
          AND e.cartons_remaining > 0
          AND e.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')
        GROUP BY e.material_id
        LIMIT 10000
      ) t
    ), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION stocktake_log_page(
  p_wh_ids     text[],
  p_loc_ids    text[],
  p_category   text,
  p_scope_cats text[],
  p_search     text,
  p_from       timestamptz,
  p_to         timestamptz,
  p_offset     int,
  p_limit      int
) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE r jsonb;
BEGIN
  WITH f AS (
    SELECT s.id, s.counted_at, s.is_flagged, s.physical_qty
    FROM "StocktakeLog" s
    WHERE s.counted_at >= p_from AND s.counted_at <= p_to
      AND s.is_count
      AND (p_wh_ids  IS NULL OR s.warehouse_id = ANY (p_wh_ids))
      AND (p_loc_ids IS NULL OR s.location_id  = ANY (p_loc_ids))
      AND (p_category IS NULL OR s.categories @> ARRAY[p_category])
      AND (p_scope_cats IS NULL OR s.categories IS NULL OR s.categories && p_scope_cats)
      AND (p_search IS NULL OR s.pallet_code ILIKE '%' || p_search || '%')
  ),
  pg AS (
    SELECT id, row_number() OVER (ORDER BY counted_at DESC, id) rn
    FROM f ORDER BY counted_at DESC, id OFFSET p_offset LIMIT p_limit
  )
  -- 3 ô SummaryBand phải đếm trên TOÀN BỘ bộ lọc. Đếm ở FE trên `rows` là đếm 1 trang, đứng
  -- cạnh ô "Lượt kiểm" (toàn bộ) → hai con số đá nhau mà không có gì báo.
  SELECT jsonb_build_object(
    'ids',     COALESCE((SELECT jsonb_agg(id ORDER BY rn) FROM pg), '[]'::jsonb),
    'total',   (SELECT count(*) FROM f),
    'counted', (SELECT count(*) FROM f WHERE physical_qty IS NOT NULL),
    'flagged', (SELECT count(*) FROM f WHERE is_flagged)
  ) INTO r;
  RETURN r;
END $$;

COMMIT;
