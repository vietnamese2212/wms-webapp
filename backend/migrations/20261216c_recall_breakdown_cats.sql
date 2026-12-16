-- 16/12 (rà Gemini 10/12, Nhập kho): bảng "đợt thu hồi đã thu được gì" chỉ cắt theo KHO, không cắt theo LOẠI KHO ⇒ người chỉ được giao
-- FG01 vẫn thấy số thu hồi của RM01. Thêm p_cats, cùng điều kiện với inbound_return_report. Chữ ký đổi ⇒ DROP bản cũ (hai bản chồng nhau
-- làm PostgREST không chọn được); p_cats có mặc định nên bản backend cũ vẫn gọi được.
BEGIN;
DROP FUNCTION IF EXISTS public.recall_breakdown(text, text[]);
CREATE OR REPLACE FUNCTION public.recall_breakdown(p_recall_id text, p_wh_ids text[] DEFAULT NULL::text[], p_cats text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
WITH imp AS (
  SELECT pi.id, pi.material_id, pi.posm_cartons, pi.source_type, m.material_code,
         COALESCE(h.ship_to_name, w.name, '—') AS party,
         COALESCE(h.return_code, g.group_code) AS phieu
  FROM "ProductionImport" pi
  LEFT JOIN inbound_return h ON h.id = pi.return_id
  LEFT JOIN "GroupDeliveryOrder" g ON g.id = pi.from_gdo_id AND pi.return_id IS NULL
  LEFT JOIN "Warehouse" w ON w.id = g.warehouse_id
  LEFT JOIN "Material" m ON m.id = pi.material_id
  WHERE pi.status <> 'CANCELLED' AND COALESCE(h.recall_id, pi.recall_id) = p_recall_id
    AND (p_wh_ids IS NULL OR pi.warehouse_id = ANY (p_wh_ids))
    AND (p_cats IS NULL OR pi.warehouse_type IS NULL OR pi.warehouse_type = ANY (p_cats))
),
q AS (   -- cùng cách đếm "thực nhận" với inbound_return_report
  SELECT i.id, i.material_id, i.party, i.phieu,
         CASE WHEN i.source_type = 'RETURN'
              THEN COALESCE((SELECT SUM(s.qty_base) FROM inbound_return_scan s WHERE s.import_order_id = i.id), 0)
              ELSE COALESCE((SELECT SUM(ie.cartons_imported) FROM "InventoryEntry" ie
                             WHERE ie.import_order_id = i.id AND ie.pallet_code IS DISTINCT FROM i.material_code), 0) + COALESCE(i.posm_cartons, 0)
         END AS qty
  FROM imp i
)
SELECT jsonb_build_object(
  'by_material', COALESCE((SELECT jsonb_agg(jsonb_build_object('material_id', m.id, 'material_code', m.material_code, 'short_name', m.short_name,
                     'base_unit', m.base_unit, 'entry_unit', m.entry_unit, 'units_per_carton', m.units_per_carton, 'qty_base', t.qty, 'phieu', t.n) ORDER BY m.material_code)
                   FROM (SELECT material_id, SUM(qty) AS qty, COUNT(DISTINCT phieu) AS n FROM q GROUP BY 1) t JOIN "Material" m ON m.id = t.material_id), '[]'::jsonb),
  'by_party', COALESCE((SELECT jsonb_agg(jsonb_build_object('party', t.party, 'phieu', t.n, 'n_mat', t.nm) ORDER BY t.party)
                   FROM (SELECT party, COUNT(DISTINCT phieu) AS n, COUNT(DISTINCT material_id) AS nm FROM q GROUP BY 1) t), '[]'::jsonb),
  'by_party_material', COALESCE((SELECT jsonb_agg(jsonb_build_object('party', party, 'material_id', material_id, 'qty_base', qty))
                   FROM (SELECT party, material_id, SUM(qty) AS qty FROM q GROUP BY 1, 2) t), '[]'::jsonb)
);
$function$;
REVOKE ALL ON FUNCTION public.recall_breakdown(text, text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recall_breakdown(text, text[], text[]) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
