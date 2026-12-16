-- 16/12 (rà Gemini TMS-09 … TMS-15, Q1, Q3) — cổng xe · lệnh vận chuyển · khung giờ · cước.
--
-- 1. Cổng: xe chở lẫn (`FG01+PM01`) biến mất khỏi trang Đăng ký cổng với người bị giới hạn loại kho (so nguyên chuỗi).
-- 2. Trạng thái xuất của lệnh tính lại bằng `tms_order_ids LIKE '%uuid%'` ⇒ đọc hết bảng cổng mỗi lần sửa / xoá một lượt. Nay có chỉ mục + một hàm.
-- 3. Tạo lệnh + dòng xe mặc định, xoá lệnh, xoá dòng xe: mỗi việc một giao dịch (trước: dòng xe hỏng thì lệnh không ai đặt lịch được; hai người cùng
--    xoá hai dòng xe cuối thì lệnh còn 0 xe; xoá lệnh đúng lúc ĐVVT vừa đặt khung thì khung kẹt chỗ ma).
-- 4. Áp lại khung giờ theo ĐÚNG cụm đang sửa (kho · loại xe · loại hàng), khoá dòng khung: trước sửa FG01 thì xoá sinh lại cả PM01, và một xe PM01
--    đặt chỗ là FG01 không áp được; ĐVVT đặt xe giữa lúc áp lại thì hỏng nửa chừng.
-- 5. Cước: ghi kết quả tính và nạp bảng cước theo lô trong một giao dịch.
BEGIN;

CREATE OR REPLACE FUNCTION public.gate_tree(p_date_from date, p_date_to date, p_warehouse_id text DEFAULT NULL::text, p_warehouse_type text DEFAULT NULL::text, p_vehicle_types text[] DEFAULT NULL::text[], p_company_id uuid DEFAULT NULL::uuid, p_direction text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_scope_wh text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  result jsonb;
BEGIN
  WITH f AS (
    SELECT g.warehouse_id, g.warehouse_type, g.vehicle_type, g.status
    FROM gate_registrations g
    WHERE g.date >= p_date_from AND g.date <= p_date_to
      AND (p_warehouse_id   IS NULL OR g.warehouse_id   = p_warehouse_id)
      AND (p_warehouse_type IS NULL OR g.warehouse_type = p_warehouse_type OR p_warehouse_type = ANY (public.wt_cats(g.warehouse_type)))
      AND (p_vehicle_types  IS NULL OR COALESCE(g.vehicle_type, '') = ANY (p_vehicle_types))
      AND (p_company_id     IS NULL OR g.company_id     = p_company_id)
      AND (p_direction      IS NULL OR g.direction      = p_direction)
      AND (p_status         IS NULL OR g.status         = p_status)
      AND (p_scope_wh       IS NULL OR g.warehouse_id   = ANY (p_scope_wh))
      -- null-inclusive + 'Khác' luôn hiện (mirror listGateRegistrations)
      AND (p_categories IS NULL OR g.warehouse_type IS NULL OR g.warehouse_type = 'Khác'
           OR public.wt_cats(g.warehouse_type) && p_categories)
  ),
  nodes AS (
    SELECT COALESCE(warehouse_id, '') AS wh, warehouse_type AS wt, vehicle_type AS vt,
           count(*) AS total,
           count(*) FILTER (WHERE status = 'COMPLETED') AS done,
           count(*) FILTER (WHERE status = 'IN')        AS inside,
           count(*) FILTER (WHERE status IN ('REGISTERED', 'CALLED')) AS waiting
    FROM f GROUP BY 1, 2, 3
  )
  SELECT jsonb_build_object(
    'nodes', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'wh', wh, 'wt', wt, 'vt', vt,
                'total', total, 'done', done, 'inside', inside, 'waiting', waiting)) FROM nodes), '[]'::jsonb),
    'totals', jsonb_build_object(
                'total',   (SELECT count(*) FROM f),
                'done',    (SELECT count(*) FROM f WHERE status = 'COMPLETED'),
                'inside',  (SELECT count(*) FROM f WHERE status = 'IN'),
                'waiting', (SELECT count(*) FROM f WHERE status IN ('REGISTERED', 'CALLED')))
  ) INTO result;
  RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.gate_leaves_page(p_offset integer, p_limit integer, p_date_from date, p_date_to date, p_warehouse_id text DEFAULT NULL::text, p_warehouse_type text DEFAULT NULL::text, p_vehicle_types text[] DEFAULT NULL::text[], p_company_id uuid DEFAULT NULL::uuid, p_direction text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_scope_wh text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_wh_order text[] DEFAULT NULL::text[], p_wt_order text[] DEFAULT NULL::text[], p_vt_order text[] DEFAULT NULL::text[], p_collapsed_wh text[] DEFAULT NULL::text[], p_collapsed_wt text[] DEFAULT NULL::text[], p_collapsed_vt text[] DEFAULT NULL::text[], p_wt_null text DEFAULT '∅'::text, p_vt_null text DEFAULT '∅'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  result jsonb;
BEGIN
  WITH f AS (
    SELECT g.id, COALESCE(g.warehouse_id, '') AS wh,
           COALESCE(g.warehouse_type, p_wt_null) AS wt_key, COALESCE(g.vehicle_type, p_vt_null) AS vt_key,
           g.warehouse_type, g.vehicle_type, g.booking_slot_from, g.registered_at
    FROM gate_registrations g
    WHERE g.date >= p_date_from AND g.date <= p_date_to
      AND (p_warehouse_id   IS NULL OR g.warehouse_id   = p_warehouse_id)
      AND (p_warehouse_type IS NULL OR g.warehouse_type = p_warehouse_type OR p_warehouse_type = ANY (public.wt_cats(g.warehouse_type)))
      AND (p_vehicle_types  IS NULL OR COALESCE(g.vehicle_type, '') = ANY (p_vehicle_types))
      AND (p_company_id     IS NULL OR g.company_id     = p_company_id)
      AND (p_direction      IS NULL OR g.direction      = p_direction)
      AND (p_status         IS NULL OR g.status         = p_status)
      AND (p_scope_wh       IS NULL OR g.warehouse_id   = ANY (p_scope_wh))
      AND (p_categories IS NULL OR g.warehouse_type IS NULL OR g.warehouse_type = 'Khác'
           OR public.wt_cats(g.warehouse_type) && p_categories)
  ),
  vis AS (   -- bỏ dòng thuộc nhóm đang GẬP (mọi cấp)
    SELECT * FROM f
    WHERE NOT (p_collapsed_wh IS NOT NULL AND wh = ANY (p_collapsed_wh))
      AND NOT (p_collapsed_wt IS NOT NULL AND (wh || '|' || wt_key) = ANY (p_collapsed_wt))
      AND NOT (p_collapsed_vt IS NOT NULL AND (wh || '|' || wt_key || '|' || vt_key) = ANY (p_collapsed_vt))
  ),
  ord AS (
    SELECT id,
           COALESCE(array_position(p_wh_order, wh),     999999) AS o1,
           COALESCE(array_position(p_wt_order, wt_key), 999999) AS o2,
           COALESCE(array_position(p_vt_order, vt_key), 999999) AS o3,
           booking_slot_from, registered_at
    FROM vis
  )
  SELECT jsonb_build_object(
    'ids', COALESCE((SELECT jsonb_agg(id ORDER BY o1, o2, o3, booking_slot_from NULLS LAST, registered_at NULLS FIRST, id)
                     FROM (SELECT * FROM ord
                           ORDER BY o1, o2, o3, booking_slot_from NULLS LAST, registered_at NULLS FIRST, id
                           LIMIT GREATEST(p_limit, 0) OFFSET GREATEST(p_offset, 0)) w), '[]'::jsonb),
    'total', (SELECT count(*) FROM vis)
  ) INTO result;
  RETURN result;
END $function$;

-- Danh sách lệnh của một lượt cổng (chuỗi "id, id") thành mảng — IMMUTABLE để lập chỉ mục
CREATE OR REPLACE FUNCTION public.gate_order_ids(p_one uuid, p_many text)
 RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE WHEN coalesce(p_many, '') <> '' THEN string_to_array(replace(p_many, ' ', ''), ',') WHEN p_one IS NOT NULL THEN ARRAY[p_one::text] ELSE '{}'::text[] END
$function$;
CREATE INDEX IF NOT EXISTS idx_gate_reg_order_ids ON public.gate_registrations USING gin (public.gate_order_ids(tms_order_id, tms_order_ids));

-- Trạng thái xuất của lệnh = trạng thái cao nhất của mọi lượt cổng đang nối với nó (không còn lượt nào ⇒ trống)
CREATE OR REPLACE FUNCTION public.tms_orders_refresh_export(p_order_ids text[])
 RETURNS integer LANGUAGE plpgsql
AS $function$
DECLARE n integer;
BEGIN
  UPDATE public."TmsOrder" o SET export_status = s.st, updated_at = now()
    FROM (SELECT x.oid, (SELECT CASE WHEN count(*) = 0 THEN NULL WHEN bool_or(g.status = 'COMPLETED') THEN 'Đã xuất' WHEN bool_or(g.status = 'IN') THEN 'Đang xuất' ELSE 'Đăng ký' END
                           FROM public.gate_registrations g WHERE public.gate_order_ids(g.tms_order_id, g.tms_order_ids) @> ARRAY[x.oid]) AS st
            FROM (SELECT DISTINCT unnest(p_order_ids) AS oid) x) s
   WHERE o.id = s.oid::uuid AND o.export_status IS DISTINCT FROM s.st;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;

CREATE OR REPLACE FUNCTION public.tms_orders_create(p_orders jsonb)
 RETURNS integer LANGUAGE plpgsql
AS $function$
DECLARE n integer;
BEGIN
  INSERT INTO public."TmsOrder" (id, order_code, date, warehouse_id, ncc_id, npp_name, vehicle_type, direction, warehouse_type, planned_boxes, planned_pallets, planned_tons,
                                 gdo_refs, notes, priority, origin, status, created_by, updated_by, created_at, updated_at)
  SELECT r.id, r.order_code, r.date, r.warehouse_id, r.ncc_id, r.npp_name, r.vehicle_type, r.direction, r.warehouse_type, r.planned_boxes, r.planned_pallets, r.planned_tons,
         r.gdo_refs, r.notes, coalesce(r.priority, false), r.origin, coalesce(r.status, 'PENDING'), r.created_by, r.updated_by, coalesce(r.created_at, now()), coalesce(r.updated_at, now())
    FROM jsonb_populate_recordset(NULL::public."TmsOrder", p_orders) r;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO public."TmsVehicleSlot" (id, order_id, status, created_at, updated_at)
  SELECT gen_random_uuid(), (r->>'id')::uuid, 'PENDING', now(), now() FROM jsonb_array_elements(p_orders) r;
  RETURN n;
END $function$;

-- 'OK' | 'BOOKED' (còn xe đang giữ khung / đã đến). Dòng kế hoạch nhập đi theo (FK là SET NULL nên không xoá thì mồ côi trong Báo cáo nhập).
CREATE OR REPLACE FUNCTION public.tms_order_delete(p_id uuid)
 RETURNS text LANGUAGE plpgsql
AS $function$
BEGIN
  PERFORM 1 FROM public."TmsOrder" WHERE id = p_id FOR UPDATE;
  PERFORM 1 FROM public."TmsVehicleSlot" WHERE order_id = p_id ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public."TmsVehicleSlot" WHERE order_id = p_id AND (slot_id IS NOT NULL OR status IN ('BOOKED', 'ARRIVED', 'DONE'))) THEN RETURN 'BOOKED'; END IF;
  DELETE FROM public.inbound_plan_lines WHERE tms_order_id = p_id;
  DELETE FROM public."TmsOrder" WHERE id = p_id;
  RETURN 'OK';
END $function$;

-- 'OK' | 'LAST' (dòng xe duy nhất của lệnh) | 'BUSY' (xe đã đến / xong) | 'NOT_FOUND'. Khoá LỆNH trước nên hai người cùng xoá hai dòng cuối thì một người dừng.
CREATE OR REPLACE FUNCTION public.tms_vehicle_slot_delete(p_id uuid)
 RETURNS text LANGUAGE plpgsql
AS $function$
DECLARE v_order uuid; v_slot uuid; v_status text;
BEGIN
  SELECT order_id INTO v_order FROM public."TmsVehicleSlot" WHERE id = p_id;
  IF v_order IS NULL THEN RETURN 'NOT_FOUND'; END IF;
  PERFORM 1 FROM public."TmsOrder" WHERE id = v_order FOR UPDATE;
  SELECT slot_id, status INTO v_slot, v_status FROM public."TmsVehicleSlot" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF v_status NOT IN ('PENDING', 'BOOKED') THEN RETURN 'BUSY'; END IF;
  IF (SELECT count(*) FROM public."TmsVehicleSlot" WHERE order_id = v_order) <= 1 THEN RETURN 'LAST'; END IF;
  DELETE FROM public."TmsVehicleSlot" WHERE id = p_id;
  PERFORM public.recount_slot(v_slot);
  RETURN 'OK';
END $function$;

-- Sinh khung giờ của kho cho các ngày — hai người mở lịch cùng lúc thì người sau bỏ qua khung đã có (DeliverySlot_template_date_uidx)
CREATE OR REPLACE FUNCTION public.delivery_slots_generate(p_warehouse_id text, p_dates date[])
 RETURNS integer LANGUAGE plpgsql
AS $function$
DECLARE n integer;
BEGIN
  INSERT INTO public."DeliverySlot" (id, template_id, warehouse_id, vehicle_type_id, cargo_type, date, time_from, time_to, max_vehicles, booked_count, status, created_at, updated_at)
  SELECT gen_random_uuid(), t.id, t.warehouse_id, t.vehicle_type_id, t.cargo_type, d.day, t.time_from, t.time_to, t.max_vehicles, 0, 'OPEN', now(), now()
    FROM (SELECT DISTINCT unnest(p_dates) AS day) d JOIN public."SlotTemplate" t ON t.warehouse_id = p_warehouse_id AND t.is_active AND t.day_of_week = extract(dow FROM d.day)::int
   ORDER BY d.day, t.id
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;

-- Áp lại MỘT cụm (kho · loại xe · loại hàng) cho các ngày từ hôm nay mà cụm đó chưa có xe đặt. Ngày đã có xe đặt trong cụm thì giữ nguyên.
-- Khoá dòng khung trước khi xoá: xe đặt chen vào thì hoặc xong trước (ngày đó được giữ), hoặc nhận "khung không còn".
CREATE OR REPLACE FUNCTION public.delivery_slots_reapply(p_warehouse_id text, p_vehicle_type_id uuid, p_cargo_type text)
 RETURNS integer LANGUAGE plpgsql
AS $function$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  busy date[];
  free date[];
  n integer;
BEGIN
  PERFORM 1 FROM public."DeliverySlot" s
   WHERE s.warehouse_id = p_warehouse_id AND s.vehicle_type_id = p_vehicle_type_id AND s.cargo_type = p_cargo_type AND s.date >= today ORDER BY s.id FOR UPDATE;
  SELECT coalesce(array_agg(DISTINCT s.date), '{}') INTO busy FROM public."DeliverySlot" s
   WHERE s.warehouse_id = p_warehouse_id AND s.vehicle_type_id = p_vehicle_type_id AND s.cargo_type = p_cargo_type AND s.date >= today
     AND (s.booked_count > 0 OR EXISTS (SELECT 1 FROM public."TmsVehicleSlot" v WHERE v.slot_id = s.id));
  -- ngày đã sinh lịch cho (kho, loại xe) — kể cả khi cụm này chưa có khung nào (cụm mới thêm)
  SELECT coalesce(array_agg(DISTINCT s.date), '{}') INTO free FROM public."DeliverySlot" s
   WHERE s.warehouse_id = p_warehouse_id AND s.vehicle_type_id = p_vehicle_type_id AND s.date >= today AND NOT (s.date = ANY (busy));
  DELETE FROM public."DeliverySlot" s
   WHERE s.warehouse_id = p_warehouse_id AND s.vehicle_type_id = p_vehicle_type_id AND s.cargo_type = p_cargo_type AND s.date = ANY (free);
  INSERT INTO public."DeliverySlot" (id, template_id, warehouse_id, vehicle_type_id, cargo_type, date, time_from, time_to, max_vehicles, booked_count, status, created_at, updated_at)
  SELECT gen_random_uuid(), t.id, t.warehouse_id, t.vehicle_type_id, t.cargo_type, d.day, t.time_from, t.time_to, t.max_vehicles, 0, 'OPEN', now(), now()
    FROM unnest(free) AS d(day) JOIN public."SlotTemplate" t ON t.warehouse_id = p_warehouse_id AND t.vehicle_type_id = p_vehicle_type_id AND t.cargo_type = p_cargo_type
         AND t.is_active AND t.day_of_week = extract(dow FROM d.day)::int
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;

-- Mẫu khung nào trong danh sách còn lịch đã sinh trỏ tới
CREATE OR REPLACE FUNCTION public.slot_templates_in_use(p_ids uuid[])
 RETURNS uuid[] LANGUAGE sql STABLE
AS $function$
  SELECT coalesce(array_agg(t.id), '{}') FROM unnest(p_ids) AS t(id) WHERE EXISTS (SELECT 1 FROM public."DeliverySlot" s WHERE s.template_id = t.id)
$function$;

CREATE OR REPLACE FUNCTION public.freight_apply_estimates(p_rows jsonb)
 RETURNS integer LANGUAGE plpgsql
AS $function$
DECLARE n integer;
BEGIN
  UPDATE public."GroupDeliveryOrder" g
     SET freight_estimated = r.freight_estimated, freight_tariff_id = r.freight_tariff_id, freight_detail = r.freight_detail, updated_at = (now() AT TIME ZONE 'utc')
    FROM jsonb_to_recordset(p_rows) AS r(id text, freight_estimated numeric, freight_tariff_id uuid, freight_detail jsonb)
   WHERE g.id = r.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;

-- Nạp bảng cước: cả file hoặc không dòng nào
CREATE OR REPLACE FUNCTION public.freight_tariffs_upsert(p_rows jsonb)
 RETURNS integer LANGUAGE plpgsql
AS $function$
DECLARE n integer;
BEGIN
  INSERT INTO public.freight_tariff (id, from_warehouse_id, transport_company_id, vehicle_model_id, ward_code, price, distance_km, province_old, district_old, province_new, ward_raw,
                                     effective_from, effective_to, is_active, created_by, updated_by, created_at, updated_at)
  SELECT r.id, r.from_warehouse_id, r.transport_company_id, r.vehicle_model_id, r.ward_code, r.price, r.distance_km, r.province_old, r.district_old, r.province_new, r.ward_raw,
         r.effective_from, r.effective_to, coalesce(r.is_active, true), r.created_by, r.updated_by, now(), now()
    FROM jsonb_populate_recordset(NULL::public.freight_tariff, p_rows) r
  ON CONFLICT (from_warehouse_id, transport_company_id, vehicle_model_id, ward_code, effective_from) DO UPDATE
     SET price = EXCLUDED.price, distance_km = EXCLUDED.distance_km, province_old = EXCLUDED.province_old, district_old = EXCLUDED.district_old, province_new = EXCLUDED.province_new,
         ward_raw = EXCLUDED.ward_raw, effective_to = EXCLUDED.effective_to, is_active = EXCLUDED.is_active, updated_by = EXCLUDED.updated_by, updated_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;

-- Những nơi còn trỏ tới một dòng xe — kể cả xe phụ của thẻ nhiều xe và danh sách "dòng xe được vào" của khách / kênh (cột mảng / jsonb, khoá ngoại không gác)
CREATE OR REPLACE FUNCTION public.vehicle_model_refs(p_id uuid)
 RETURNS jsonb LANGUAGE sql STABLE
AS $function$
  SELECT jsonb_build_object(
    'tariffs',   (SELECT count(*) FROM public.freight_tariff WHERE vehicle_model_id = p_id),
    'surcharges',(SELECT count(*) FROM public.freight_surcharge WHERE vehicle_model_id = p_id),
    'khvc',      (SELECT count(*) FROM public.khvc_lines WHERE vehicle_model_id = p_id OR p_id = ANY (extra_vehicle_model_ids)),
    'gdos',      (SELECT count(*) FROM public."GroupDeliveryOrder" WHERE vehicle_model_id = p_id),
    'trips',     (SELECT count(*) FROM public.dispatch_trip WHERE vehicle_model_id = p_id OR p_id = ANY (extra_vehicle_model_ids)),
    'customers', (SELECT count(*) FROM public."Customer" WHERE dispatch_vehicles::text LIKE '%' || p_id::text || '%'),
    'channels',  (SELECT count(*) FROM public."LookupValue" WHERE type = 'customer_channel' AND (meta->'dispatch_vehicles')::text LIKE '%' || p_id::text || '%'))
$function$;

-- Q1: đường đặt lịch đời đầu (bảng DeliveryBooking đã bỏ) còn một hàm cộng trừ bộ đếm khung giờ không qua recount_slot — gỡ để không ai gọi nhầm
DROP FUNCTION IF EXISTS public.try_book_slot(uuid, integer);

DO $do$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['gate_order_ids(uuid, text)','tms_orders_refresh_export(text[])','tms_orders_create(jsonb)','tms_order_delete(uuid)','tms_vehicle_slot_delete(uuid)',
    'delivery_slots_generate(text, date[])','delivery_slots_reapply(text, uuid, text)','slot_templates_in_use(uuid[])','freight_apply_estimates(jsonb)','freight_tariffs_upsert(jsonb)','vehicle_model_refs(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $do$;
COMMIT;
NOTIFY pgrst, 'reload schema';
