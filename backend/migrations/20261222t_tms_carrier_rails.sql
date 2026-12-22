-- 22/12 — rà vận hành TMS (F1, F3)
--
-- F1: "cùng biển số = cùng một xe, không tính thêm chỗ" của book_vehicle_slot từng khớp biển của MỌI nhà xe ⇒ nhà xe B đặt lịch bằng biển
--     của xe nhà xe A là chen được vào khung đã đầy (và relinkGatesByPlate kéo luôn lượt cổng của A sang lệnh của B). Nay một biển đang giữ
--     chỗ trong khung cho lệnh của nhà xe KHÁC ⇒ trả 'PLATE_OTHER_CARRIER'. Chi nhánh cùng tên + cùng loại công ty coi là một nhà xe (như ô
--     chọn biển gom chi nhánh — vehicleController pool_branches). Lệnh chưa gán nhà xe: giữ hành vi cũ.
-- F3: xe đã VÀO CỔNG (TmsVehicleSlot.gate_entry_at) là xe đã đến — cửa Vào cổng chỉ ghi gate_entry_at, không đổi status sang ARRIVED, nên gác
--     "xe đã đến thì không huỷ lệnh" của tms_order_cancel phải đọc cả cột này (cùng luật với vslotArrived ở vehicleSlotController).

CREATE OR REPLACE FUNCTION public.tms_same_carrier(a uuid, b uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  SELECT a = b OR EXISTS (
    SELECT 1 FROM public."TransportCompany" x JOIN public."TransportCompany" y ON y.id = b
     WHERE x.id = a AND x.type IS NOT DISTINCT FROM y.type AND lower(btrim(x.name)) = lower(btrim(y.name)))
$function$;

CREATE OR REPLACE FUNCTION public.book_vehicle_slot(p_vslot_id uuid, p_new_slot_id uuid, p_plate text, p_status text, p_actor text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_order         uuid;
  v_ncc           uuid;
  v_old_slot      uuid;
  v_max           int;
  v_occ           int;
  v_plate_present boolean;
  v_new_status    text;
BEGIN
  SELECT order_id INTO v_order FROM "TmsVehicleSlot" WHERE id = p_vslot_id;
  PERFORM 1 FROM "TmsOrder" WHERE id = v_order FOR SHARE;
  SELECT ncc_id INTO v_ncc FROM "TmsOrder" WHERE id = v_order;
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

    -- Biển này đang giữ chỗ trong khung cho lệnh của NHÀ XE KHÁC ⇒ không phải "cùng xe gom chuyến" (F1, 22/12)
    IF p_plate IS NOT NULL AND v_ncc IS NOT NULL AND EXISTS (
      SELECT 1 FROM "TmsVehicleSlot" vs JOIN "TmsOrder" o ON o.id = vs.order_id
       WHERE vs.slot_id = p_new_slot_id AND vs.id <> p_vslot_id
         AND vs.license_plate = p_plate AND vs.status IN ('BOOKED','ARRIVED','DONE')
         AND o.ncc_id IS NOT NULL AND NOT public.tms_same_carrier(o.ncc_id, v_ncc)) THEN
      RETURN 'PLATE_OTHER_CARRIER';
    END IF;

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

CREATE OR REPLACE FUNCTION public.tms_order_cancel(p_id uuid, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE vid uuid; pl text; plates text[] := '{}';
BEGIN
  PERFORM 1 FROM public."TmsOrder" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'NOT_FOUND', 'plates', '[]'::jsonb); END IF;
  -- xe đã đến = trạng thái ARRIVED/DONE HOẶC đã vào cổng (cửa Vào cổng chỉ ghi gate_entry_at)
  IF EXISTS (SELECT 1 FROM public."TmsVehicleSlot" WHERE order_id = p_id AND (status IN ('ARRIVED', 'DONE') OR gate_entry_at IS NOT NULL)) THEN
    RETURN jsonb_build_object('result', 'VEHICLE_ARRIVED', 'plates', '[]'::jsonb);
  END IF;
  FOR vid IN SELECT id FROM public."TmsVehicleSlot" WHERE order_id = p_id AND (slot_id IS NOT NULL OR license_plate IS NOT NULL OR driver_name IS NOT NULL OR consolidation_group_id IS NOT NULL) ORDER BY id LOOP
    pl := public.vehicle_slot_release(vid, p_actor);
    IF pl IS NOT NULL THEN plates := plates || pl; END IF;
  END LOOP;
  UPDATE public."TmsOrder" SET status = 'CANCELLED', updated_by = p_actor, updated_at = now() WHERE id = p_id;
  UPDATE public.inbound_plan_lines SET status = 'CANCELLED', cancel_reason = 'Huỷ cùng lệnh vận chuyển', updated_by = p_actor, updated_at = now() WHERE tms_order_id = p_id AND status <> 'CANCELLED';
  RETURN jsonb_build_object('result', 'OK', 'plates', to_jsonb(plates));
END $function$;
