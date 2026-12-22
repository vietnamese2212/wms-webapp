-- 22/12/2026 — Sơ đồ kho đếm "QA giữ" theo MỘT luật với cả app (services/qaStatus.ts): trạng thái QUARANTINE HOẶC cờ QA có mã khác 'OK'.
-- Trước đó chỉ đếm QUARANTINE nên pallet quét nhập mang cờ X / X7 hiện như hàng tốt trên bản đồ.
CREATE OR REPLACE FUNCTION public.warehouse_map_occupancy(p_warehouse_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'location_id', s.location_id,
           'pallets', s.pallets, 'materials', s.materials, 'qty_base', s.qty_base, 'quarantine', s.quarantine)), '[]'::jsonb)
    FROM (
      SELECT e.location_id,
             count(*)::int AS pallets,
             count(DISTINCT e.material_id)::int AS materials,
             sum(e.cartons_remaining)::numeric AS qty_base,
             count(*) FILTER (WHERE e.status = 'QUARANTINE' OR (q.id IS NOT NULL AND coalesce(q.code, '') <> 'OK'))::int AS quarantine
        FROM public."InventoryEntry" e
        JOIN public."Location" l ON l.id = e.location_id
        LEFT JOIN public."QAStatus" q ON q.id = e.qa_status_id
       WHERE l.warehouse_id = p_warehouse_id
         AND e.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')
         AND e.cartons_remaining > 0
       GROUP BY e.location_id
    ) s;
$function$;
