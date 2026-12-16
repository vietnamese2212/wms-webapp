-- 16/12 (Gemini kiểm lại đợt Cổng · Lệnh VC · Khung giờ) — rào ở DB cho những chỗ "kiểm rồi ghi ở hai câu".
--
-- 1. Khung giờ ↔ lệnh: huỷ lệnh / đổi kho / đổi ngày đua với ĐVVT đặt khung ⇒ lệnh đã huỷ vẫn giữ chỗ, hoặc xe chạy kho này giữ khung kho kia (dính 4/4
--    lượt thử). Nay đặt khung khoá lệnh trước, và cả hai phía tự kiểm lại dưới khoá.
-- 2. Nhả khung = MỘT hàm (tài xế, lượt cổng, "đã giao", nhóm chạy chung) cho mọi cửa: Trả lại · Thu hồi · huỷ lệnh · đổi ngày ở bàn ghép xe · đồng bộ kế hoạch.
-- 3. Khung giờ mẫu không thể có hai bản cùng giờ; tổng tỷ trọng ĐVVT không thể vượt 100 % dù hai người cùng lưu.
BEGIN;

-- phía XE: gán khung thì lệnh phải còn hiệu lực, đúng kho, đúng ngày (áp cả đường gom xe chạy chung ghi thẳng, không qua RPC)
CREATE OR REPLACE FUNCTION public.tms_vslot_order_rail() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE o record; s record;
BEGIN
  IF NEW.slot_id IS NULL OR NEW.slot_id IS NOT DISTINCT FROM OLD.slot_id THEN RETURN NEW; END IF;
  SELECT status, plan_dropped, warehouse_id, date, order_code INTO o FROM public."TmsOrder" WHERE id = NEW.order_id FOR SHARE;
  SELECT warehouse_id, date INTO s FROM public."DeliverySlot" WHERE id = NEW.slot_id;
  IF o.status = 'CANCELLED' THEN RAISE EXCEPTION 'ORDER_CANCELLED: Lệnh % đã huỷ — không đặt được khung giờ.', o.order_code USING ERRCODE = 'P0001'; END IF;
  IF o.plan_dropped THEN RAISE EXCEPTION 'TMS_PLAN_DROPPED: Lệnh % đã ngừng hiệu lực — không đặt được khung giờ.', o.order_code USING ERRCODE = 'P0001'; END IF;
  IF s.warehouse_id IS NOT NULL AND s.warehouse_id <> o.warehouse_id THEN RAISE EXCEPTION 'SLOT_ORDER_MISMATCH: Khung giờ thuộc kho khác với kho của lệnh % (lệnh vừa được đổi kho?) — tải lại rồi đặt.', o.order_code USING ERRCODE = 'P0001'; END IF;
  IF s.date <> o.date THEN RAISE EXCEPTION 'SLOT_ORDER_MISMATCH: Khung giờ khác ngày của lệnh % (lệnh vừa được đổi ngày?) — tải lại rồi đặt.', o.order_code USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_tms_vslot_order_rail ON public."TmsVehicleSlot";
CREATE TRIGGER trg_tms_vslot_order_rail BEFORE UPDATE OF slot_id ON public."TmsVehicleSlot" FOR EACH ROW EXECUTE FUNCTION public.tms_vslot_order_rail();

-- phía LỆNH: đổi kho / ngày khi xe đang giữ khung của kho / ngày cũ. Lệnh tự sinh từ Kế hoạch xuất có luật riêng ở đường đồng bộ (xe đã vào cổng thì giữ).
CREATE OR REPLACE FUNCTION public.tms_order_slot_rail() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF NEW.origin = 'KHVC' OR (NEW.warehouse_id IS NOT DISTINCT FROM OLD.warehouse_id AND NEW.date IS NOT DISTINCT FROM OLD.date) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public."TmsVehicleSlot" v JOIN public."DeliverySlot" s ON s.id = v.slot_id
              WHERE v.order_id = NEW.id AND ((s.warehouse_id IS NOT NULL AND s.warehouse_id <> NEW.warehouse_id) OR s.date <> NEW.date)) THEN
    RAISE EXCEPTION 'BOOKING_SLOT_HELD: Xe của lệnh % đang giữ khung giờ của kho / ngày cũ — nhả khung giờ trước rồi đổi.', NEW.order_code USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_tms_order_slot_rail ON public."TmsOrder";
CREATE TRIGGER trg_tms_order_slot_rail BEFORE UPDATE OF warehouse_id, date ON public."TmsOrder" FOR EACH ROW EXECUTE FUNCTION public.tms_order_slot_rail();

-- đặt khung khoá LỆNH trước dòng xe (cùng thứ tự với huỷ / xoá lệnh ⇒ không khoá chéo). Phần còn lại giữ nguyên bản cũ.
CREATE OR REPLACE FUNCTION public.book_vehicle_slot(p_vslot_id uuid, p_new_slot_id uuid, p_plate text, p_status text, p_actor text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_order         uuid;
  v_old_slot      uuid;
  v_max           int;
  v_occ           int;
  v_plate_present boolean;
  v_new_status    text;
BEGIN
  SELECT order_id INTO v_order FROM "TmsVehicleSlot" WHERE id = p_vslot_id;
  PERFORM 1 FROM "TmsOrder" WHERE id = v_order FOR SHARE;
  -- Khóa dòng vehicle slot
  SELECT slot_id INTO v_old_slot FROM "TmsVehicleSlot" WHERE id = p_vslot_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;

  -- Khóa các DeliverySlot bị ảnh hưởng theo THỨ TỰ id tăng dần → tránh deadlock
  PERFORM id FROM "DeliverySlot"
   WHERE id = ANY (ARRAY[v_old_slot, p_new_slot_id]::uuid[])
   ORDER BY id
   FOR UPDATE;

  v_new_status := COALESCE(p_status,
    CASE WHEN p_new_slot_id IS NOT NULL THEN 'BOOKED' ELSE 'PENDING' END);

  -- Kiểm sức chứa chỉ khi GÁN vào slot (đếm SỐNG, không tin booked_count)
  IF p_new_slot_id IS NOT NULL THEN
    SELECT max_vehicles INTO v_max FROM "DeliverySlot" WHERE id = p_new_slot_id;
    IF v_max IS NULL THEN RETURN 'SLOT_NOT_FOUND'; END IF;

    -- Biển số này đã chiếm chỗ trong slot chưa (gom chuyến)? (loại trừ chính dòng này)
    v_plate_present := (p_plate IS NOT NULL) AND EXISTS (
      SELECT 1 FROM "TmsVehicleSlot"
       WHERE slot_id = p_new_slot_id AND id <> p_vslot_id
         AND license_plate = p_plate AND status IN ('BOOKED','ARRIVED','DONE'));

    IF NOT v_plate_present THEN
      SELECT COUNT(*) FILTER (WHERE license_plate IS NULL)
           + COUNT(DISTINCT license_plate) FILTER (WHERE license_plate IS NOT NULL)
        INTO v_occ
      FROM "TmsVehicleSlot"
       WHERE slot_id = p_new_slot_id AND id <> p_vslot_id
         AND status IN ('BOOKED','ARRIVED','DONE');
      IF v_occ + 1 > v_max THEN RETURN 'FULL'; END IF;
    END IF;
  END IF;

  -- Áp thay đổi (các trường kế toán)
  UPDATE "TmsVehicleSlot"
     SET slot_id       = p_new_slot_id,
         license_plate = p_plate,
         status        = v_new_status,
         booked_by     = p_actor,
         updated_at    = NOW()
   WHERE id = p_vslot_id;

  -- Tính lại cache booked_count cho slot cũ + mới (đã giữ lock)
  IF v_old_slot IS DISTINCT FROM p_new_slot_id THEN
    PERFORM recount_slot(v_old_slot);
  END IF;
  PERFORM recount_slot(p_new_slot_id);

  RETURN 'OK';
END $function$;

-- NHẢ một dòng xe về trạng thái trống. Trả biển số vừa gỡ (để xếp lại lượt cổng) hoặc NULL; không thấy dòng ⇒ lỗi P0002.
CREATE OR REPLACE FUNCTION public.vehicle_slot_release(p_vslot_id uuid, p_actor text)
 RETURNS text LANGUAGE plpgsql
AS $function$
DECLARE v record; v_order uuid; mate uuid; n integer;
BEGIN
  SELECT order_id INTO v_order FROM public."TmsVehicleSlot" WHERE id = p_vslot_id;
  IF v_order IS NULL THEN RAISE EXCEPTION 'không thấy dòng xe' USING ERRCODE = 'P0002'; END IF;
  PERFORM 1 FROM public."TmsOrder" WHERE id = v_order FOR SHARE;
  SELECT slot_id, license_plate, consolidation_group_id AS grp, is_consolidation_primary AS prim INTO v FROM public."TmsVehicleSlot" WHERE id = p_vslot_id;
  -- hai xe cùng nhóm chạy chung được nhả cùng lúc: xếp hàng theo nhóm, không khoá chéo
  IF v.grp IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtext('vslot-group:' || v.grp::text)); END IF;
  SELECT slot_id, license_plate, consolidation_group_id AS grp, is_consolidation_primary AS prim INTO v FROM public."TmsVehicleSlot" WHERE id = p_vslot_id FOR UPDATE;
  UPDATE public."TmsVehicleSlot" SET slot_id = NULL, license_plate = NULL, status = 'PENDING', booked_by = p_actor, driver_name = NULL, driver_phone = NULL, gate_registration_id = NULL,
         delivered_at = NULL, delivered_by = NULL, delivery_note = NULL, consolidation_group_id = NULL, is_consolidation_primary = false,
         gate_export_status = NULL, gate_registered_at = NULL, gate_entry_at = NULL, gate_exit_at = NULL, updated_at = now()
   WHERE id = p_vslot_id;
  IF v.grp IS NOT NULL THEN
    SELECT count(*) INTO n FROM public."TmsVehicleSlot" WHERE consolidation_group_id = v.grp;
    IF n = 1 THEN UPDATE public."TmsVehicleSlot" SET consolidation_group_id = NULL, is_consolidation_primary = false, updated_at = now() WHERE consolidation_group_id = v.grp;
    ELSIF n > 1 AND v.prim THEN
      SELECT id INTO mate FROM public."TmsVehicleSlot" WHERE consolidation_group_id = v.grp ORDER BY created_at, id LIMIT 1;
      UPDATE public."TmsVehicleSlot" SET is_consolidation_primary = true, updated_at = now() WHERE id = mate;
    END IF;
  END IF;
  PERFORM public.recount_slot(v.slot_id);
  RETURN v.license_plate;
END $function$;

-- HUỶ LỆNH: nhả mọi khung + dòng kế hoạch nhập huỷ theo, một giao dịch. { result: OK | NOT_FOUND | VEHICLE_ARRIVED, plates: [biển số đã gỡ] }
CREATE OR REPLACE FUNCTION public.tms_order_cancel(p_id uuid, p_actor text)
 RETURNS jsonb LANGUAGE plpgsql
AS $function$
DECLARE vid uuid; pl text; plates text[] := '{}';
BEGIN
  PERFORM 1 FROM public."TmsOrder" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'NOT_FOUND', 'plates', '[]'::jsonb); END IF;
  IF EXISTS (SELECT 1 FROM public."TmsVehicleSlot" WHERE order_id = p_id AND status IN ('ARRIVED', 'DONE')) THEN RETURN jsonb_build_object('result', 'VEHICLE_ARRIVED', 'plates', '[]'::jsonb); END IF;
  FOR vid IN SELECT id FROM public."TmsVehicleSlot" WHERE order_id = p_id AND (slot_id IS NOT NULL OR license_plate IS NOT NULL OR driver_name IS NOT NULL OR consolidation_group_id IS NOT NULL) ORDER BY id LOOP
    pl := public.vehicle_slot_release(vid, p_actor);
    IF pl IS NOT NULL THEN plates := plates || pl; END IF;
  END LOOP;
  UPDATE public."TmsOrder" SET status = 'CANCELLED', updated_by = p_actor, updated_at = now() WHERE id = p_id;
  UPDATE public.inbound_plan_lines SET status = 'CANCELLED', cancel_reason = 'Huỷ cùng lệnh vận chuyển', updated_by = p_actor, updated_at = now() WHERE tms_order_id = p_id AND status <> 'CANCELLED';
  RETURN jsonb_build_object('result', 'OK', 'plates', to_jsonb(plates));
END $function$;

-- Khung giờ mẫu: một (kho · loại xe · loại hàng · thứ · giờ) một bản. Trùng là sức chứa thật của kho âm thầm nhân lên.
UPDATE public."SlotTemplate" SET cargo_type = 'ALL' WHERE btrim(cargo_type) = '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_slot_template_key ON public."SlotTemplate" (warehouse_id, vehicle_type_id, cargo_type, day_of_week, time_from, time_to);

-- Áp lại NHIỀU cụm trong một lượt (thay bản một cụm của 20261216i): đổi loại hàng của một khung là dọn cụm cũ + dựng cụm mới — làm lần lượt thì hoặc ngày
-- đó thành "chưa sinh lịch", hoặc khung mới đụng khoá (mẫu, ngày) của khung cũ chưa dọn; cả hai đều mất khung.
DROP FUNCTION IF EXISTS public.delivery_slots_reapply(text, uuid, text);
CREATE OR REPLACE FUNCTION public.delivery_slots_reapply(p_warehouse_id text, p_vehicle_type_id uuid, p_cargo_types text[])
 RETURNS integer LANGUAGE plpgsql
AS $function$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  days date[];
  busy text[];
  n integer;
BEGIN
  PERFORM 1 FROM public."DeliverySlot" s
   WHERE s.warehouse_id = p_warehouse_id AND s.vehicle_type_id = p_vehicle_type_id AND s.cargo_type = ANY (p_cargo_types) AND s.date >= today ORDER BY s.id FOR UPDATE;
  -- ngày đã sinh lịch cho (kho, loại xe) — kể cả khi cụm đang áp chưa có khung nào (cụm mới thêm)
  SELECT coalesce(array_agg(DISTINCT s.date), '{}') INTO days FROM public."DeliverySlot" s
   WHERE s.warehouse_id = p_warehouse_id AND s.vehicle_type_id = p_vehicle_type_id AND s.date >= today;
  -- (cụm, ngày) đã có xe đặt ⇒ giữ nguyên
  SELECT coalesce(array_agg(DISTINCT s.cargo_type || '|' || s.date), '{}') INTO busy FROM public."DeliverySlot" s
   WHERE s.warehouse_id = p_warehouse_id AND s.vehicle_type_id = p_vehicle_type_id AND s.cargo_type = ANY (p_cargo_types) AND s.date >= today
     AND (s.booked_count > 0 OR EXISTS (SELECT 1 FROM public."TmsVehicleSlot" v WHERE v.slot_id = s.id));
  DELETE FROM public."DeliverySlot" s
   WHERE s.warehouse_id = p_warehouse_id AND s.vehicle_type_id = p_vehicle_type_id AND s.cargo_type = ANY (p_cargo_types) AND s.date >= today
     AND NOT ((s.cargo_type || '|' || s.date) = ANY (busy));
  INSERT INTO public."DeliverySlot" (id, template_id, warehouse_id, vehicle_type_id, cargo_type, date, time_from, time_to, max_vehicles, booked_count, status, created_at, updated_at)
  SELECT gen_random_uuid(), t.id, t.warehouse_id, t.vehicle_type_id, t.cargo_type, d.day, t.time_from, t.time_to, t.max_vehicles, 0, 'OPEN', now(), now()
    FROM unnest(days) AS d(day) JOIN public."SlotTemplate" t ON t.warehouse_id = p_warehouse_id AND t.vehicle_type_id = p_vehicle_type_id AND t.cargo_type = ANY (p_cargo_types)
         AND t.is_active AND t.day_of_week = extract(dow FROM d.day)::int
   WHERE NOT ((t.cargo_type || '|' || d.day) = ANY (busy))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public.delivery_slots_reapply(text, uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delivery_slots_reapply(text, uuid, text[]) TO service_role;

-- Tổng tỷ trọng ĐVVT của một kho ≤ 100 % ở MỌI ngày — khoá theo kho để hai người cùng lưu không cùng lọt
CREATE OR REPLACE FUNCTION public.carrier_share_cap_rail() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE worst record;
BEGIN
  IF NEW.is_active IS NOT TRUE THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('carrier-share:' || NEW.from_warehouse_id));
  SELECT d.day, sum(s.share_pct) AS pct INTO worst
    FROM (SELECT DISTINCT greatest(x.effective_from, NEW.effective_from) AS day FROM public.carrier_share_target x
           WHERE x.from_warehouse_id = NEW.from_warehouse_id AND x.is_active AND (NEW.effective_to IS NULL OR x.effective_from <= NEW.effective_to)) d
    JOIN public.carrier_share_target s ON s.from_warehouse_id = NEW.from_warehouse_id AND s.is_active AND s.effective_from <= d.day AND (s.effective_to IS NULL OR s.effective_to >= d.day)
   GROUP BY d.day ORDER BY 2 DESC LIMIT 1;
  IF worst.pct > 100.0001 THEN
    RAISE EXCEPTION 'SHARE_OVER_100: Tổng tỷ trọng của kho ngày % sẽ là % %% > 100 %% — có người khác vừa lưu, tải lại rồi chỉnh.', to_char(worst.day, 'DD/MM/YYYY'), round(worst.pct, 1) USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $function$;
DROP TRIGGER IF EXISTS trg_carrier_share_cap ON public.carrier_share_target;
CREATE TRIGGER trg_carrier_share_cap AFTER INSERT OR UPDATE ON public.carrier_share_target FOR EACH ROW EXECUTE FUNCTION public.carrier_share_cap_rail();

REVOKE ALL ON FUNCTION public.vehicle_slot_release(uuid, text), public.tms_order_cancel(uuid, text), public.tms_vslot_order_rail(), public.tms_order_slot_rail(), public.carrier_share_cap_rail() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vehicle_slot_release(uuid, text), public.tms_order_cancel(uuid, text) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
