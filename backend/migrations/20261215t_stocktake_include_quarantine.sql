-- ST-29(4) (rà Gemini 10/12, user chốt 15/12 "Có"): pallet đang bị QA GIỮ (status QUARANTINE) CŨNG phải kiểm kê.
--
-- Trước: tra tem kiểm kê (`STOCKTAKE_COUNTABLE` ở inventoryController) và danh sách đợt kiểm (hàm này) bỏ qua QUARANTINE,
-- trong khi lịch kiểm luân phiên ABC (`cycle_count_info`) và luật chiếm ô (`inventory_in_slot`) đều tính có ⇒ pallet QA giữ
-- hiện "đến hạn kiểm" mà quét tem thì báo không tìm thấy, và đợt kiểm của một ô thiếu đúng những pallet đó.
-- Nay cả bốn chỗ cùng một tập: IN_STOCK, PARTIAL, QUARANTINE, LOOSE_PICKING.

BEGIN;
CREATE OR REPLACE FUNCTION public.stocktake_entries_page(p_loc_ids text[], p_from timestamp with time zone, p_to timestamp with time zone, p_view text, p_offset integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE r jsonb;
BEGIN
  WITH base AS (
    SELECT e.id, e.stocktake_at, e.stocktake_flagged,
           (e.stocktake_at IS NOT NULL AND e.stocktake_at >= p_from AND e.stocktake_at <= p_to) AS is_checked
    FROM "InventoryEntry" e
    WHERE e.location_id = ANY (p_loc_ids)
      AND e.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')   -- QA giữ cũng kiểm (user 15/12)
      AND e.cartons_remaining > 0          -- pallet đã xuất hết không phải việc của đợt kiểm
  ),
  f AS (
    SELECT * FROM base
    WHERE CASE p_view
            WHEN 'flagged'   THEN is_checked AND stocktake_flagged
            WHEN 'unchecked' THEN NOT is_checked
            WHEN 'checked'   THEN is_checked
            WHEN 'problem'   THEN (is_checked AND stocktake_flagged) OR NOT is_checked
            ELSE TRUE
          END
  ),
  pg AS (
    -- Thứ tự phải KHỚP đường cũ: chưa kiểm lên đầu → trong nhóm thì lệch trước → cũ trước.
    -- (Đường cũ sort trong JS SAU khi đã cắt 2000 nên thứ tự chỉ đúng trong phần bị cắt.)
    SELECT id, row_number() OVER (
             ORDER BY is_checked, stocktake_flagged DESC, stocktake_at ASC NULLS FIRST, id
           ) rn
    FROM f
    ORDER BY is_checked, stocktake_flagged DESC, stocktake_at ASC NULLS FIRST, id
    OFFSET p_offset LIMIT p_limit
  )
  SELECT jsonb_build_object(
    'ids',      COALESCE((SELECT jsonb_agg(id ORDER BY rn) FROM pg), '[]'::jsonb),
    'total',    (SELECT count(*) FROM f),
    'st_total', (SELECT count(*) FROM base),
    'checked',  (SELECT count(*) FROM base WHERE is_checked),
    'flagged',  (SELECT count(*) FROM base WHERE is_checked AND stocktake_flagged)
  ) INTO r;
  RETURN r;
END $function$

;

REVOKE ALL ON FUNCTION public.stocktake_entries_page(text[], timestamptz, timestamptz, text, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stocktake_entries_page(text[], timestamptz, timestamptz, text, int, int) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
