-- 15/12/2026 — rà Gemini ST-44 (4): ô lọc Chu kỳ / Máy / NCC của Tồn kho đọc ĐÚNG tập pallet của bảng mặc định.
-- Bảng (applyInventoryFilters) và hai ô tổng (inventory_band_totals, inventory_summary_page) mặc định hiện
-- IN_STOCK + PARTIAL + LOOSE_PICKING còn tồn (> 0); `inventory_facet_values` chỉ đọc IN_STOCK + PARTIAL và không xét tồn
-- ⇒ chu kỳ / máy chỉ có trên pallet đang nhặt lẻ không hiện trong ô lọc, còn pallet tồn 0 lại thêm giá trị không lọc ra gì.
-- Thân hàm lấy từ bản đang chạy (staging = DB tại máy, so 15/12), chỉ đổi điều kiện trạng thái. Chữ ký giữ nguyên.

BEGIN;

CREATE OR REPLACE FUNCTION public.inventory_facet_values(p_warehouse_ids text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[])
 RETURNS TABLE(kind text, val text)
 LANGUAGE sql
 STABLE
AS $function$
  WITH scoped AS (
    SELECT e.cycle, e.machine_code, e.ncc_id
    FROM "InventoryEntry" e
    WHERE e.status IN ('IN_STOCK', 'PARTIAL', 'LOOSE_PICKING') AND e.cartons_remaining > 0
      AND (p_warehouse_ids IS NULL OR cardinality(p_warehouse_ids) = 0
           OR e.warehouse_id = ANY (p_warehouse_ids))
      AND (p_categories IS NULL OR cardinality(p_categories) = 0
           OR EXISTS (SELECT 1 FROM "Material" m
                      WHERE m.id = e.material_id AND m.category = ANY (p_categories)))
  )
  SELECT 'cycle'::text,   cycle        FROM scoped WHERE cycle        IS NOT NULL AND cycle <> ''        GROUP BY cycle
  UNION ALL
  SELECT 'machine'::text, machine_code FROM scoped WHERE machine_code IS NOT NULL AND machine_code <> '' GROUP BY machine_code
  UNION ALL
  SELECT 'ncc'::text,     ncc_id::text FROM scoped WHERE ncc_id       IS NOT NULL                        GROUP BY ncc_id;
$function$;

REVOKE ALL ON FUNCTION public.inventory_facet_values(text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_facet_values(text[], text[]) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
