-- 16/12 (rà Gemini SAP-08 / SAP-09 / SAP-13) — SAP tách một DO thành nhiều DO + đổi ĐVVT / dòng xe của xe đã chốt.
--
-- 1. `erp_outbound_orders.replaced_by_od` chỉ giữ MỘT DO thay (DO đầu tiên); DO tách thứ 2..N chỉ có ở `od_lineage`. Ba hàm của điều vận đọc
--    riêng cột đó ⇒ A đang ở Kế hoạch xuất, SAP tách A → B + C: B được giữ lại ("thay DO đã điều"), còn C vào thẳng tab Điều như đơn mới ⇒
--    hàng của A có thể được điều hai lần. Nay mọi nơi đọc chung một khung nhìn `od_replacement_edges` (cột cũ ∪ phả hệ chưa quyết).
-- 2. `dispatch_apply_fleet`: ĐVVT / dòng xe của xe đã chốt nằm ở ba sổ (Kế hoạch xuất · chuyến Xuất kho · lệnh vận chuyển), trước ghi ba lệnh
--    rời ⇒ hỏng một lệnh là ba sổ lệch nhau. Nay một giao dịch, khoá chuyến và kiểm lại "kho đã bắt đầu chưa" ngay trong khoá.
BEGIN;

CREATE OR REPLACE VIEW public.od_replacement_edges AS
  SELECT e.od_number AS old_od, e.replaced_by_od AS new_od
    FROM public.erp_outbound_orders e
   WHERE e.replaced_by_od IS NOT NULL AND e.od_number IS NOT NULL
  UNION ALL
  SELECT l.old_od, l.new_od
    FROM public.od_lineage l
   WHERE l.resolved_at IS NULL AND l.kind <> 'AFTER_POST';   -- AFTER_POST: DO cũ đã xuất, người quyết ở Cần xử lý
REVOKE ALL ON public.od_replacement_edges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.od_replacement_edges TO service_role;

CREATE OR REPLACE FUNCTION public.dispatch_marked_ods(p_warehouse_id text, p_plant text, p_day date, p_slocs text[], p_flows text[], p_segment text DEFAULT NULL::text, p_kind text DEFAULT NULL::text, p_search text DEFAULT NULL::text)
 RETURNS TABLE(od_number text, kind text, hold_until date, reason text, marked_by text, marked_at timestamp with time zone, ship_to_code text, ship_to_name text, ward_code text, region_code text, region_name text, pallets numeric, tons numeric, delivery_date date, note text, total bigint)
 LANGUAGE sql
 STABLE
AS $function$
  WITH m AS (
    SELECT h.od_number, CASE WHEN h.hold_until IS NULL THEN 'NEVER' ELSE 'DAY' END AS kind, h.hold_until, h.reason, h.created_by, h.updated_at
      FROM public.dispatch_od_hold h
     WHERE h.warehouse_id = p_warehouse_id AND (h.hold_until IS NULL OR h.hold_until > p_day)
    UNION ALL
    -- dấu hoãn còn hiệu lực thắng dấu Ngoài app (thứ tự splitPool); hai cửa ghi vốn xoá dấu kia nên hiếm khi cùng có
    SELECT x.od_number, 'OUTSIDE', NULL::date, x.reason, x.created_by, x.updated_at
      FROM public.dispatch_od_outside x
     WHERE x.warehouse_id = p_warehouse_id
       AND NOT EXISTS (SELECT 1 FROM public.dispatch_od_hold h WHERE h.warehouse_id = p_warehouse_id AND h.od_number = x.od_number
                          AND (h.hold_until IS NULL OR h.hold_until > p_day))
  ), mk AS (
    SELECT * FROM m WHERE p_kind IS NULL OR m.kind = p_kind
  ), l AS (
    SELECT e.od_number, e.od_item, e.ship_to_code, e.ship_to_name, e.ward_code, e.region_code, e.sap_pallets, e.gross_weight_kg, e.delivery_date, e.note_delivery
      FROM public.erp_outbound_orders e JOIN mk ON mk.od_number = e.od_number
     WHERE e.plant = p_plant AND e.sync_status = 'ACTIVE'
       AND (coalesce(cardinality(p_slocs), 0) = 0 OR e.storage_location IS NULL OR e.storage_location = ''
            OR upper(btrim(e.storage_location)) = ANY (p_slocs))
       AND e.flow = ANY (p_flows)
  ), g AS (
    SELECT l.od_number,
           (array_agg(l.ship_to_code ORDER BY l.od_item))[1] AS ship_to_code,
           (array_agg(l.ship_to_name ORDER BY l.od_item))[1] AS ship_to_name,
           (array_agg(l.ward_code ORDER BY l.od_item))[1] AS ward_code,
           (array_agg(l.region_code ORDER BY l.od_item))[1] AS region_code,
           nullif(sum(coalesce(l.sap_pallets, 0)), 0) AS pallets,
           nullif(sum(coalesce(l.gross_weight_kg, 0)), 0) / 1000 AS tons,
           max(l.delivery_date) AS delivery_date,
           string_agg(DISTINCT nullif(nullif(btrim(l.note_delivery, E' \t\r\n'), ''), '0'), ' · ') AS note
      FROM l GROUP BY l.od_number
  ), r AS (
    SELECT mk.od_number, mk.kind, mk.hold_until, mk.reason, mk.created_by AS marked_by, mk.updated_at AS marked_at,
           g.ship_to_code, g.ship_to_name, coalesce(g.ward_code, c.ward_code) AS ward_code, coalesce(g.region_code, c.region_code) AS region_code,
           c.region_name, g.pallets, g.tons, g.delivery_date, g.note,
           coalesce(s.segment, CASE WHEN c.dispatch_transfer IS TRUE OR lv.meta -> 'dispatch_transfer' = 'true'::jsonb THEN 'TRANSFER' ELSE 'SALES' END) AS segment
      FROM mk JOIN g ON g.od_number = mk.od_number
      LEFT JOIN public."Customer" c ON c.ship_to_code = g.ship_to_code
      LEFT JOIN public."LookupValue" lv ON lv.type = 'customer_channel' AND lv.value = c.channel
      LEFT JOIN public.dispatch_od_segment s ON s.warehouse_id = p_warehouse_id AND s.od_number = mk.od_number
     -- đơn đã vào Kế hoạch xuất / DO tạo lại thay đơn đã lên xe đứng ở tab Đã điều, không ở tab dấu tay (thứ tự splitPool)
     WHERE NOT EXISTS (SELECT 1 FROM public.khvc_lines k WHERE k.do_no = mk.od_number AND k.sync_status IS DISTINCT FROM 'OBSOLETE')
       AND NOT EXISTS (SELECT 1 FROM public.od_replacement_edges o JOIN public.khvc_lines k ON k.do_no = o.old_od AND k.sync_status IS DISTINCT FROM 'OBSOLETE'
                        WHERE o.new_od = mk.od_number)
  )
  SELECT r.od_number, r.kind, r.hold_until, r.reason, r.marked_by, r.marked_at, r.ship_to_code, r.ship_to_name, r.ward_code, r.region_code,
         r.region_name, r.pallets, r.tons, r.delivery_date, r.note, count(*) OVER () AS total
    FROM r
   WHERE (p_segment IS NULL OR r.segment = p_segment)
     AND (coalesce(p_search, '') = '' OR strpos(lower(concat_ws(' ', r.od_number, coalesce(r.ship_to_name, r.ship_to_code), r.ward_code,
            coalesce(r.region_name, r.region_code), r.note, r.reason, r.marked_by)), lower(p_search)) > 0)
   ORDER BY r.marked_at DESC NULLS LAST, r.od_number
$function$
;
CREATE OR REPLACE FUNCTION public.dispatch_new_ods(p_plant text, p_from date, p_to date, p_day date, p_slocs text[], p_warehouse_id text, p_plan_id uuid, p_segment text)
 RETURNS text[]
 LANGUAGE sql
 STABLE
AS $function$
  WITH r AS (
    SELECT e.od_number, e.flow, e.material_code, e.ship_to_code
      FROM public.erp_outbound_orders e
     WHERE e.plant = p_plant AND e.sync_status = 'ACTIVE' AND e.od_number IS NOT NULL AND NOT e.in_khvc
       AND (coalesce(cardinality(p_slocs), 0) = 0 OR e.storage_location IS NULL OR upper(trim(e.storage_location)) = ANY (p_slocs))
       AND e.flow IN ('SALE', 'STO', 'INTERNAL', 'PALLET')
  ), od AS (
    SELECT r.od_number, min(r.ship_to_code) AS ship_to_code,
           bool_or(r.material_code IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public."Material" m WHERE m.material_code = r.material_code)) AS missing_mat
      FROM r GROUP BY r.od_number
  ), seg AS (
    SELECT od.od_number,
           coalesce(s.segment, CASE WHEN c.dispatch_transfer OR coalesce((lv.meta->>'dispatch_transfer')::boolean, false) THEN 'TRANSFER' ELSE 'SALES' END, 'SALES') AS segment
      FROM od
      LEFT JOIN public.dispatch_od_segment s ON s.warehouse_id = p_warehouse_id AND s.od_number = od.od_number
      LEFT JOIN public."Customer" c ON c.ship_to_code = od.ship_to_code
      LEFT JOIN public."LookupValue" lv ON lv.type = 'customer_channel' AND lv.value = c.channel
  )
  SELECT coalesce(array_agg(od.od_number ORDER BY od.od_number), '{}'::text[])
    FROM od JOIN seg ON seg.od_number = od.od_number
   WHERE NOT od.missing_mat
     AND (p_segment IS NULL OR seg.segment = p_segment)
     AND NOT EXISTS (SELECT 1 FROM public.khvc_lines k WHERE k.do_no = od.od_number AND k.sync_status IS DISTINCT FROM 'OBSOLETE')
     AND NOT EXISTS (SELECT 1 FROM public.dispatch_od_hold h WHERE h.warehouse_id = p_warehouse_id AND h.od_number = od.od_number
                        AND (h.hold_until IS NULL OR h.hold_until > p_day))
     AND NOT EXISTS (SELECT 1 FROM public.dispatch_od_outside x WHERE x.warehouse_id = p_warehouse_id AND x.od_number = od.od_number)
     AND NOT EXISTS (SELECT 1 FROM public.dispatch_trip_od o JOIN public.dispatch_plan p ON p.id = o.plan_id JOIN public.dispatch_trip t ON t.id = o.trip_id
                      WHERE o.od_number = od.od_number AND o.plan_id <> p_plan_id AND o.trip_id IS NOT NULL
                        AND p.status IN ('DRAFT', 'TENDERED') AND t.status <> 'DISCARDED')
     AND NOT EXISTS (SELECT 1 FROM public.dispatch_trip_od o WHERE o.plan_id = p_plan_id AND o.od_number = od.od_number)
     AND NOT EXISTS (SELECT 1 FROM public.od_replacement_edges old JOIN public.khvc_lines k ON k.do_no = old.old_od AND k.sync_status IS DISTINCT FROM 'OBSOLETE'
                      WHERE old.new_od = od.od_number)
$function$
;
CREATE OR REPLACE FUNCTION public.dispatch_pool_rows(p_plant text, p_day date, p_warehouse_id text DEFAULT NULL::text, p_flows text[] DEFAULT NULL::text[])
 RETURNS SETOF erp_outbound_orders
 LANGUAGE sql
 STABLE
AS $function$
  WITH base AS (
    SELECT e.* FROM public.erp_outbound_orders e
     WHERE e.plant = p_plant AND e.sync_status = 'ACTIVE' AND e.od_number IS NOT NULL AND NOT e.in_khvc
    UNION ALL
    SELECT e.* FROM public.erp_outbound_orders e
     WHERE e.plant = p_plant AND e.sync_status = 'ACTIVE' AND e.od_number IS NOT NULL AND e.in_khvc
       AND e.od_number IN (SELECT k.do_no FROM public.khvc_lines k WHERE k.export_date = p_day AND k.sync_status IS DISTINCT FROM 'OBSOLETE')
  )
  SELECT e.* FROM base e
   WHERE (p_flows IS NULL OR e.flow = ANY (p_flows))
     AND (p_warehouse_id IS NULL
          OR e.in_khvc
          OR NOT (EXISTS (SELECT 1 FROM public.dispatch_od_outside x WHERE x.warehouse_id = p_warehouse_id AND x.od_number = e.od_number)
                  OR EXISTS (SELECT 1 FROM public.dispatch_od_hold h WHERE h.warehouse_id = p_warehouse_id AND h.od_number = e.od_number
                                AND (h.hold_until IS NULL OR h.hold_until > p_day)))
          OR EXISTS (SELECT 1 FROM public.od_replacement_edges o JOIN public.khvc_lines k ON k.do_no = o.old_od AND k.sync_status IS DISTINCT FROM 'OBSOLETE'
                      WHERE o.new_od = e.od_number))
$function$
;

-- Ghi xe của bàn + ba sổ trong một giao dịch. `p_trip` = các cột tính lại của dispatch_trip (dòng xe · ĐVVT · tải · cước · detail).
-- Trả { lines, gdo, tms: [id lệnh VC] } hoặc { blocked: trạng thái chuyến } — kho vừa bắt đầu / hoàn thành giữa lúc người đổi thì không ghi gì.
DROP FUNCTION IF EXISTS public.dispatch_apply_fleet(text, text, text, uuid, uuid[], uuid, text);
CREATE OR REPLACE FUNCTION public.dispatch_apply_fleet(p_trip_id uuid, p_trip jsonb, p_dvvt text, p_veh_type text, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  gc text;
  st text;
  nk integer;
  ng integer;
  tms jsonb;
  r public.dispatch_trip;
BEGIN
  SELECT t.group_code INTO gc FROM public.dispatch_trip t WHERE t.id = p_trip_id AND t.status = 'CONFIRMED' FOR UPDATE;
  IF gc IS NULL THEN RETURN jsonb_build_object('blocked', 'TRIP'); END IF;
  PERFORM 1 FROM public."GroupDeliveryOrder" g WHERE g.group_code = gc AND g.plan_dropped IS NOT TRUE ORDER BY g.id FOR UPDATE;
  SELECT g.status INTO st FROM public."GroupDeliveryOrder" g
   WHERE g.group_code = gc AND g.plan_dropped IS NOT TRUE AND g.status IN ('IN_PROGRESS', 'COMPLETED') LIMIT 1;
  IF st IS NOT NULL THEN RETURN jsonb_build_object('blocked', st); END IF;

  r := jsonb_populate_record(NULL::public.dispatch_trip, p_trip);
  UPDATE public.dispatch_trip t SET vehicle_model_id = r.vehicle_model_id, extra_vehicle_model_ids = coalesce(r.extra_vehicle_model_ids, '{}'), transport_company_id = r.transport_company_id,
         stops = r.stops, wards = coalesce(r.wards, '{}'), pallets = r.pallets, tons = r.tons, load_pct = r.load_pct, underload = coalesce(r.underload, false), oversize = coalesce(r.oversize, false),
         freight_estimated = r.freight_estimated, detail = r.detail, manual_edited = true, updated_at = now()
   WHERE t.id = p_trip_id;

  UPDATE public.khvc_lines SET dvvt = p_dvvt, veh_type = p_veh_type, vehicle_model_id = r.vehicle_model_id,
         extra_vehicle_model_ids = CASE WHEN r.vehicle_model_id IS NULL THEN '{}' ELSE coalesce(r.extra_vehicle_model_ids, '{}') END, uploaded_by = p_actor, updated_at = now()
   WHERE group_code = gc AND sync_status IS DISTINCT FROM 'OBSOLETE';
  GET DIAGNOSTICS nk = ROW_COUNT;
  UPDATE public."GroupDeliveryOrder" SET dvvt = p_dvvt, vehicle_model_id = r.vehicle_model_id, updated_by = p_actor, updated_at = (now() AT TIME ZONE 'utc')
   WHERE group_code = gc AND plan_dropped IS NOT TRUE AND status IN ('PENDING', 'PAUSED');
  GET DIAGNOSTICS ng = ROW_COUNT;
  WITH u AS (
    UPDATE public."TmsOrder" SET ncc_id = r.transport_company_id, vehicle_type = p_veh_type, updated_by = p_actor, updated_at = now()
     WHERE order_code = gc AND plan_dropped IS NOT TRUE RETURNING id)
  SELECT coalesce(jsonb_agg(id), '[]'::jsonb) INTO tms FROM u;
  RETURN jsonb_build_object('lines', nk, 'gdo', ng, 'tms', tms);
END $function$;
REVOKE ALL ON FUNCTION public.dispatch_apply_fleet(uuid, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_apply_fleet(uuid, jsonb, text, text, text) TO service_role;

-- 3. (SAP-N1) Bàn hỏi /sync mỗi 120 giây và hàm này sửa trạng thái xe theo Kế hoạch xuất. Trước đây nó chạy được giữa lúc một người đang Xác
--    nhận (dòng Kế hoạch xuất vừa ghi, chuyến chưa dựng xong hoặc đang hoàn tác) ⇒ xe bật "đã chốt" trong khi lượt xác nhận bị trả lại. Nay
--    khoá dòng kế hoạch và đứng ngoài khi có người đang thuê kế hoạch.
CREATE OR REPLACE FUNCTION public.dispatch_trip_khvc_heal(p_plan_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  a integer := 0;
  b integer;
  busy timestamptz;
BEGIN
  SELECT p.busy_until INTO busy FROM public.dispatch_plan p WHERE p.id = p_plan_id FOR UPDATE;
  IF busy IS NOT NULL AND busy > clock_timestamp() THEN RETURN jsonb_build_object('to_confirmed', 0, 'to_draft', 0, 'busy', true); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.dispatch_plan_edit e WHERE e.plan_id = p_plan_id) THEN
    UPDATE public.dispatch_trip t SET status = 'CONFIRMED', confirmed_at = coalesce(t.confirmed_at, now()), updated_at = now()
     WHERE t.plan_id = p_plan_id AND t.status = 'DRAFT'
       AND EXISTS (SELECT 1 FROM public.khvc_lines k WHERE k.group_code = t.group_code AND k.sync_status IS DISTINCT FROM 'OBSOLETE');
    GET DIAGNOSTICS a = ROW_COUNT;
  END IF;
  UPDATE public.dispatch_trip t SET status = 'DRAFT', confirmed_at = NULL, updated_at = now()
   WHERE t.plan_id = p_plan_id AND t.status = 'CONFIRMED'
     AND NOT EXISTS (SELECT 1 FROM public.khvc_lines k WHERE k.group_code = t.group_code AND k.sync_status IS DISTINCT FROM 'OBSOLETE');
  GET DIAGNOSTICS b = ROW_COUNT;
  RETURN jsonb_build_object('to_confirmed', a, 'to_draft', b);
END $function$;

COMMIT;
NOTIFY pgrst, 'reload schema';
