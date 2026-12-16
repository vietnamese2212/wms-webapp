-- 16/12 (Gemini kiểm lại, R1-04): bản 20261216a giữ trọn phiếu chung nhưng phiếu dài hơn cỡ trang làm các trang kế tiếp RỖNG (phiếu 12 dòng,
-- cỡ trang 5: trang 2 không có dòng nào dù trang 3 còn phiếu). Nay số trang đánh lại liền mạch và trả thêm total_pages cho thanh chia trang.
BEGIN;
CREATE OR REPLACE FUNCTION public.inbound_orders_page(p_offset integer, p_limit integer, p_warehouse_ids text[] DEFAULT NULL::text[], p_scope_categories text[] DEFAULT NULL::text[], p_category text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_material_ids text[] DEFAULT NULL::text[], p_cycles text[] DEFAULT NULL::text[], p_machines text[] DEFAULT NULL::text[], p_shift_ids text[] DEFAULT NULL::text[], p_source_types text[] DEFAULT NULL::text[], p_importer_ids text[] DEFAULT NULL::text[], p_search text DEFAULT NULL::text, p_search_mat_ids text[] DEFAULT NULL::text[], p_search_order_ids text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE result jsonb;
BEGIN
WITH f AS (
  SELECT pi.id, pi.import_date, pi.created_at,
         -- Khóa nhóm "cùng chuyến" (mirror inboundGroupKey FE): lệnh TMS trước, rồi xe NCC theo cổng
         -- 26/11 (phiếu nhập chung): phiếu chung đứng TRƯỚC — nhóm NCC phiếu chung cũng mang lượt xe / lệnh TMS, phải gom theo phiếu
         CASE WHEN pi.receipt_group IS NOT NULL THEN 'grp:' || pi.receipt_group
              WHEN pi.tms_order_id IS NOT NULL THEN 'tms:' || pi.tms_order_id::text
              WHEN pi.source_type = 'NCC' AND pi.gate_registration_id IS NOT NULL
                THEN 'gate:' || pi.gate_registration_id::text
              ELSE NULL END AS grp,
         COALESCE(CASE s.name WHEN 'Ca 1' THEN 0 WHEN 'Ca 2' THEN 1
                              WHEN 'Ca 3' THEN 2 WHEN 'HC' THEN 3 END, 99) AS shift_ord
  FROM "ProductionImport" pi
  LEFT JOIN "ImportShift" s ON s.id = pi.shift_id
  WHERE (p_warehouse_ids IS NULL OR pi.warehouse_id = ANY (p_warehouse_ids))
    AND ((p_status IS NULL AND pi.status <> 'CANCELLED') OR pi.status = p_status)
    AND (p_date_from IS NULL OR pi.import_date >= p_date_from::timestamp)
    AND (p_date_to   IS NULL OR pi.import_date < (p_date_to + 1)::timestamp)
    AND (p_category IS NULL OR pi.warehouse_type = p_category OR pi.source_type = 'TRANSFER')
    AND (p_category IS NOT NULL OR p_scope_categories IS NULL
         OR pi.warehouse_type = ANY (p_scope_categories) OR pi.source_type = 'TRANSFER')
    AND (p_material_ids IS NULL OR pi.material_id = ANY (p_material_ids))
    AND (p_shift_ids    IS NULL OR pi.source_type = 'TRANSFER' OR pi.shift_id = ANY (p_shift_ids))
    AND (p_source_types IS NULL OR pi.source_type = ANY (p_source_types))
    AND (p_importer_ids IS NULL OR pi.imported_by = ANY (p_importer_ids)
         OR (pi.imported_by IS NULL AND pi.created_by = ANY (p_importer_ids)))
    AND (p_cycles IS NULL OR pi.source_type = 'TRANSFER' OR EXISTS (
          SELECT 1 FROM "InventoryEntry" ie
          WHERE ie.import_order_id = pi.id AND ie.cycle = ANY (p_cycles)))
    AND (p_machines IS NULL OR pi.source_type = 'TRANSFER' OR EXISTS (
          SELECT 1 FROM "InventoryEntry" ie
          WHERE ie.import_order_id = pi.id AND ie.machine_code = ANY (p_machines)))
    AND (p_search IS NULL
         OR pi.import_code ILIKE '%' || p_search || '%'
         OR pi.material_id = ANY (COALESCE(p_search_mat_ids, ARRAY[]::text[]))
         OR pi.id = ANY (COALESCE(p_search_order_ids, ARRAY[]::text[])))
),
ranked AS (
  SELECT id, grp,
         row_number() OVER (ORDER BY import_date DESC, (grp IS NULL), COALESCE(grp, ''),
                            shift_ord, created_at, id) AS rn
  FROM f
),
-- Dòng thuộc một nhóm (phiếu chung / lệnh TMS / lượt xe) đi theo dòng ĐẦU của nhóm: trang nào chứa dòng đầu thì lấy TRỌN nhóm,
-- trang sau bỏ các dòng của nhóm đã bắt đầu ở trang trước. Dòng lẻ (grp NULL) là nhóm của riêng nó.
g AS (
  SELECT id, rn, CASE WHEN grp IS NULL THEN rn ELSE min(rn) OVER (PARTITION BY grp) END AS gstart
  FROM ranked
),
-- Trang = khoảng cỡ p_limit chứa dòng đầu của nhóm, ĐÁNH SỐ LẠI LIỀN MẠCH: phiếu chung dài hơn cỡ trang nuốt trọn các khoảng sau nó,
-- không đánh số lại thì các trang đó rỗng dù phía sau còn phiếu (Gemini kiểm lại 16/12, R1-04).
paged AS (
  SELECT id, rn, dense_rank() OVER (ORDER BY (gstart - 1) / GREATEST(p_limit, 1)) AS page_no FROM g
),
pg AS (
  SELECT id, rn FROM paged
  WHERE p_limit > 0 AND page_no = GREATEST(p_offset, 0) / GREATEST(p_limit, 1) + 1
)
SELECT jsonb_build_object(
  'total', (SELECT count(*) FROM f),
  'total_pages', COALESCE((SELECT max(page_no) FROM paged), 0),
  'ids',   COALESCE((SELECT jsonb_agg(id ORDER BY rn) FROM pg), '[]'::jsonb)
) INTO result;
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.inbound_orders_page(integer, integer, text[], text[], text, text, date, date, text[], text[], text[], text[], text[], text[], text, text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbound_orders_page(integer, integer, text[], text[], text, text, date, date, text[], text[], text[], text[], text[], text[], text, text[], text[]) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
