-- 15/12/2026 — rà Gemini ST-38: kế hoạch Tối ưu vị trí.
--   · SlottingPlanLine.seq: thứ tự làm do máy xếp (lượt 0 dọn chỗ trước lượt 1 …). Trước đây không lưu, màn đọc theo id
--     (UUID ngẫu nhiên) ⇒ thứ tự làm đảo lộn, người làm từ trên xuống gặp LOCATION_FULL. Kế hoạch cũ để NULL (xếp cuối, theo id).
--   · SlottingPlan.categories: Loại kho của các mã trong kế hoạch — để cửa đọc / ghi cắt phạm vi Loại kho như mọi module
--     (trước đây chỉ cắt kho: người được giao FG01 xem / thực hiện được kế hoạch RM01 cùng kho). Điền lại cho kế hoạch cũ.
--   · rename_warehouse_type đổi cả cột mới (lưới warehouseTypeRenameCoverage.test.ts đòi điều này). Thân hàm = bản 20261215h + một UPDATE.

BEGIN;

ALTER TABLE public."SlottingPlanLine" ADD COLUMN IF NOT EXISTS seq integer;
ALTER TABLE public."SlottingPlan" ADD COLUMN IF NOT EXISTS categories text[];

UPDATE public."SlottingPlan" p
   SET categories = sub.cats
  FROM (SELECT l.plan_id, array_agg(DISTINCT m.category ORDER BY m.category) FILTER (WHERE m.category IS NOT NULL) AS cats
          FROM public."SlottingPlanLine" l JOIN public."Material" m ON m.id = l.material_id
         GROUP BY l.plan_id) sub
 WHERE sub.plan_id = p.id AND p.categories IS NULL;

CREATE INDEX IF NOT EXISTS idx_slotting_plan_line_plan_seq ON public."SlottingPlanLine" (plan_id, seq);

CREATE OR REPLACE FUNCTION public.rename_warehouse_type(p_old text, p_new text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  counts jsonb := '{}'::jsonb;
  n bigint;
BEGIN
  p_new := btrim(p_new);
  IF p_old IS NULL OR p_new IS NULL OR p_new = '' OR p_old = p_new THEN
    RAISE EXCEPTION 'Tên mới không hợp lệ' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "LookupValue" WHERE type = 'warehouse_type' AND value = p_old) THEN
    RAISE EXCEPTION 'Loại kho "%" không tồn tại', p_old USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM "LookupValue" WHERE type = 'warehouse_type' AND value = p_new) THEN
    RAISE EXCEPTION 'Loại kho "%" đã tồn tại', p_new USING ERRCODE = '23505';
  END IF;

  UPDATE "LookupValue" SET value = p_new, updated_at = now()
    WHERE type = 'warehouse_type' AND value = p_old;

  UPDATE "Material" SET category = p_new WHERE category = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('Material', n);

  UPDATE "Location" SET categories = array_replace(categories, p_old, p_new)
    WHERE p_old = ANY(categories);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('Location', n);

  -- ST-37 (15/12): Loại kho cửa xuất / điểm đầu dãy phục vụ (10/09) — sót từ đó; chuyến loại mới bị DOCK_CATEGORY_MISMATCH
  UPDATE "Location" SET serve_categories = array_replace(serve_categories, p_old, p_new)
    WHERE p_old = ANY(serve_categories);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('Location.serve_categories', n);

  UPDATE "WarehouseZone" SET categories = array_replace(categories, p_old, p_new)
    WHERE p_old = ANY(categories);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('WarehouseZone', n);

  UPDATE "StocktakeLog" SET categories = array_replace(categories, p_old, p_new), updated_at = now()
    WHERE p_old = ANY(categories);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('StocktakeLog', n);

  UPDATE "Employee" SET allowed_categories = array_replace(allowed_categories, p_old, p_new)
    WHERE p_old = ANY(allowed_categories);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('Employee', n);

  UPDATE "Warehouse" SET carton_scan_categories = array_replace(carton_scan_categories, p_old, p_new)
    WHERE p_old = ANY(carton_scan_categories);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('Warehouse', n);

  UPDATE warehouse_type_configs SET type_code = p_new, updated_at = now() WHERE type_code = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('warehouse_type_configs', n);

  UPDATE "SlotTemplate" SET cargo_type = p_new WHERE cargo_type = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('SlotTemplate', n);

  UPDATE "DeliverySlot" SET cargo_type = p_new WHERE cargo_type = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('DeliverySlot', n);

  UPDATE "TmsOrder" SET warehouse_type = p_new WHERE warehouse_type = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('TmsOrder', n);

  UPDATE "TmsOrder" SET booking_category = p_new WHERE booking_category = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('TmsOrder.booking_category', n);

  UPDATE khvc_lines SET booking_category = p_new WHERE booking_category = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('khvc_lines', n);

  UPDATE "GroupDeliveryOrder"
     SET warehouse_type = (SELECT string_agg(DISTINCT c, '+')
                             FROM unnest(array_replace(wt_cats(warehouse_type), p_old, p_new)) c)
   WHERE wt_cats(warehouse_type) @> ARRAY[p_old];
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('GroupDeliveryOrder', n);

  -- ST-37 (15/12): hàng chờ đối chiếu SAP mang loại kho của chuyến (14/12, OUT-06) — cùng dạng chuỗi ghép
  UPDATE reconcile_tasks
     SET warehouse_type = (SELECT string_agg(DISTINCT c, '+')
                             FROM unnest(array_replace(wt_cats(warehouse_type), p_old, p_new)) c)
   WHERE wt_cats(warehouse_type) @> ARRAY[p_old];
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('reconcile_tasks', n);

  UPDATE "OutboundItem" SET material_type = p_new WHERE material_type = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('OutboundItem', n);

  UPDATE alert_events SET category = p_new WHERE category = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('alert_events', n);

  UPDATE gate_registrations SET warehouse_type = p_new WHERE warehouse_type = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('gate_registrations', n);

  UPDATE inbound_plan_lines SET warehouse_type = p_new WHERE warehouse_type = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('inbound_plan_lines', n);

  UPDATE "ProductionImport" SET warehouse_type = p_new WHERE warehouse_type = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('ProductionImport', n);

  UPDATE "PalletLabelPrint" SET category = p_new WHERE category = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('PalletLabelPrint', n);

  UPDATE date_rule_master SET category = p_new, updated_at = now() WHERE category = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('date_rule_master', n);

  UPDATE "FillOrder" SET warehouse_type = p_new, updated_at = now() WHERE warehouse_type = p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('FillOrder', n);

  -- ST-38 (15/12): kế hoạch Tối ưu vị trí mang Loại kho của các mã trong kế hoạch (cắt phạm vi đọc / ghi)
  UPDATE "SlottingPlan" SET categories = array_replace(categories, p_old, p_new), updated_at = now()
    WHERE p_old = ANY(categories);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('SlottingPlan', n);

  UPDATE "Customer"
     SET load_mode_by_category = (load_mode_by_category - p_old) || jsonb_build_object(p_new, load_mode_by_category -> p_old),
         updated_at = now()
   WHERE load_mode_by_category ? p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('Customer.load_mode_by_category', n);

  -- MỚI 27/09 — dòng xe được vào theo Loại kho (khách + kênh)
  UPDATE "Customer"
     SET dispatch_vehicles = (dispatch_vehicles - p_old) || jsonb_build_object(p_new, dispatch_vehicles -> p_old),
         updated_at = now()
   WHERE dispatch_vehicles ? p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('Customer.dispatch_vehicles', n);

  -- MỚI 04/10 — "Số khách tối đa cùng xe" theo Loại kho (khách + kênh)
  UPDATE "Customer"
     SET max_customers_by_category = (max_customers_by_category - p_old) || jsonb_build_object(p_new, max_customers_by_category -> p_old),
         updated_at = now()
   WHERE max_customers_by_category ? p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('Customer.max_customers_by_category', n);

  UPDATE "LookupValue"
     SET meta = jsonb_set(meta, '{max_customers_by_category}',
                 ((meta -> 'max_customers_by_category') - p_old) || jsonb_build_object(p_new, meta -> 'max_customers_by_category' -> p_old)),
         updated_at = now()
   WHERE type = 'customer_channel' AND jsonb_typeof(meta -> 'max_customers_by_category') = 'object' AND (meta -> 'max_customers_by_category') ? p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('customer_channel.max_customers_by_category', n);

  UPDATE "LookupValue"
     SET meta = jsonb_set(meta, '{dispatch_vehicles}',
                 ((meta -> 'dispatch_vehicles') - p_old) || jsonb_build_object(p_new, meta -> 'dispatch_vehicles' -> p_old)),
         updated_at = now()
   WHERE type = 'customer_channel' AND jsonb_typeof(meta -> 'dispatch_vehicles') = 'object' AND (meta -> 'dispatch_vehicles') ? p_old;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('customer_channel.dispatch_vehicles', n);

  RETURN counts;
END;
$function$
;

REVOKE ALL ON FUNCTION public.rename_warehouse_type(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rename_warehouse_type(text, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
