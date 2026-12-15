-- 15/12/2026 (c) — Xuất kho, phần còn lại của đợt rà Gemini 10/12.
-- OUT-12: gdo_weight_estimates phải cùng công thức với utils/loadCalc.ts (`loadOf`): mã KHÔNG có đơn vị thùng thì
-- weight_kg là kg / đơn vị gốc; bản cũ đòi units_per_carton > 0 nên mọi mã cân / đong, mã EA rơi vào "thiếu khối lượng"
-- dù danh mục đã khai. Hàng phi tồn kho = 0 kg, không tính là thiếu. Số 0 = chưa khai.
BEGIN;
CREATE OR REPLACE FUNCTION public.gdo_weight_estimates(p_gdo_ids text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE v_out jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'gdo_id',        s.gdo_id,
      'kg_planned',    s.kg_planned,
      'kg_actual',     s.kg_actual,
      'items_total',   s.items_total,
      'items_missing', s.items_missing
    )), '[]'::jsonb) INTO v_out
  FROM (
    SELECT d.gdo_id,
      ROUND(SUM(oi.cartons_ordered * k.kg_per_base)::numeric, 1)              AS kg_planned,
      ROUND(SUM(COALESCE(oi.cartons_scanned, 0) * k.kg_per_base)::numeric, 1) AS kg_actual,
      COUNT(*)::int                                                           AS items_total,
      COUNT(*) FILTER (WHERE k.kg_per_base IS NULL)::int                      AS items_missing
    FROM "OutboundDelivery" d
    JOIN "OutboundItem" oi ON oi.do_id = d.id
    LEFT JOIN "Material" m ON m.id = oi.material_id
    CROSS JOIN LATERAL (SELECT CASE
        WHEN m.is_non_stock THEN 0::numeric
        WHEN COALESCE(m.weight_kg, 0) <= 0 THEN NULL
        WHEN NULLIF(m.entry_unit, '') IS NOT NULL AND COALESCE(m.units_per_carton, 0) > 0
          THEN m.weight_kg::numeric / m.units_per_carton::numeric
        ELSE m.weight_kg::numeric
      END AS kg_per_base) k
    WHERE d.gdo_id = ANY(p_gdo_ids)
    GROUP BY d.gdo_id
  ) s;
  RETURN v_out;
END $function$;

-- OUT-13: lịch sử quét — chọn đúng 1 mã hàng ra 0 dòng; tổng dòng khi lọc "Thứ tự lấy" là tổng chưa lọc (trang trắng).
CREATE OR REPLACE FUNCTION public.get_outbound_scan_log(p_from_date text DEFAULT NULL::text, p_to_date text DEFAULT NULL::text, p_warehouse_ids text DEFAULT NULL::text, p_material_category text DEFAULT NULL::text, p_group_code text DEFAULT NULL::text, p_distributor text DEFAULT NULL::text, p_delivery_code text DEFAULT NULL::text, p_pallet_code text DEFAULT NULL::text, p_material text DEFAULT NULL::text, p_machine_codes text DEFAULT NULL::text, p_cycles text DEFAULT NULL::text, p_scanner_name text DEFAULT NULL::text, p_nmsx text DEFAULT NULL::text, p_limit integer DEFAULT 500, p_offset integer DEFAULT 0, p_allowed_categories text DEFAULT NULL::text, p_rotation text DEFAULT NULL::text)
 RETURNS TABLE(id text, pallet_code text, cartons_scanned numeric, production_date text, best_available_date text, scanned_at timestamp with time zone, is_loose_picking boolean, loose_confirmed_at timestamp with time zone, loose_confirmed_by_name text, group_code text, delivery_date date, license_plate text, container_number text, forklift_driver_names text, loader_name text, assigned_at timestamp with time zone, started_at timestamp with time zone, last_scanned_at timestamp with time zone, completed_at timestamp with time zone, warehouse_name text, delivery_code text, distributor_name text, header_text text, material_code_raw text, material_code text, material_name text, material_category text, shelf_life_days integer, cycle text, machine_code text, nmsx text, import_date timestamp with time zone, location_code text, scanner_name text, total_count bigint, base_unit text, entry_unit text, units_per_carton integer, entry_shelf_life_days integer, expiry_date date, ncc_id text, supplier_shelf_life_overrides jsonb, rotation_violation boolean, rotation_best_date text, rotation_principle text, rotation_override_reason text, viol_count bigint, measured_count bigint)
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  -- Ngày VN → cận thời gian tính MỘT LẦN: [from 00:00 VN, (to+1) 00:00 VN)
  v_from_n  timestamp   := CASE WHEN p_from_date IS NULL THEN NULL
                           ELSE ((p_from_date || ' 00:00:00+07')::timestamptz AT TIME ZONE 'UTC') END;
  v_to_n    timestamp   := CASE WHEN p_to_date IS NULL THEN NULL
                           ELSE (((p_to_date::date + 1)::text || ' 00:00:00+07')::timestamptz AT TIME ZONE 'UTC') END;
  v_from_tz timestamptz := CASE WHEN p_from_date IS NULL THEN NULL
                           ELSE (p_from_date || ' 00:00:00+07')::timestamptz END;
  v_to_tz   timestamptz := CASE WHEN p_to_date IS NULL THEN NULL
                           ELSE ((p_to_date::date + 1)::text || ' 00:00:00+07')::timestamptz END;
  v_total    bigint;
  v_viol     bigint;
  v_measured bigint;
  -- Trang gửi MÃ HÀNG ĐÃ CHỌN dưới dạng id, nối bằng dấu phẩy. Chọn đúng MỘT mã thì không có dấu phẩy ⇒ bản cũ hiểu là chữ cần tìm
  -- và so id với mã / tên ⇒ luôn 0 dòng. Một id thật trong danh mục cũng là "đã chọn"; chữ khác vẫn tìm gần đúng như cũ.
  v_mat_ids  text[]      := CASE WHEN p_material LIKE '%,%' OR EXISTS (SELECT 1 FROM "Material" mx WHERE mx.id = p_material)
                                 THEN string_to_array(p_material, ',') END;
BEGIN
  -- Đếm 1 lượt: tổng dòng · số sai thứ tự · số ĐO ĐƯỢC (rotation_violation NOT NULL).
  -- Mẫu số của "% tuân thủ" là v_measured, KHÔNG phải v_total: dòng trước 14/08 và dòng thiếu
  -- NSX/HSD chưa từng được đo ⇒ tính chúng là "đúng" sẽ thổi tỷ lệ tuân thủ lên một cách vô căn cứ.
  SELECT count(*),
         count(*) FILTER (WHERE ose.rotation_violation = true),
         count(*) FILTER (WHERE ose.rotation_violation IS NOT NULL)
    INTO v_total, v_viol, v_measured
  FROM "OutboundScanEntry"   ose
  JOIN "OutboundItem"        oi  ON oi.id  = ose.item_id
  JOIN "OutboundDelivery"    od  ON od.id  = oi.do_id
  JOIN "GroupDeliveryOrder"  gdo ON gdo.id = od.gdo_id
  LEFT JOIN "Material"       m   ON m.id   = oi.material_id
  LEFT JOIN "InventoryEntry" ie  ON ie.id  = ose.inventory_entry_id
  LEFT JOIN "Employee"       e   ON e.id   = ose.scanned_by
  WHERE
    ( (NOT ose.is_loose_picking
        AND (v_from_n IS NULL OR ose.scanned_at >= v_from_n)
        AND (v_to_n   IS NULL OR ose.scanned_at <  v_to_n))
      OR (ose.is_loose_picking AND ose.loose_confirmed = true
        AND (v_from_tz IS NULL OR ose.loose_confirmed_at >= v_from_tz)
        AND (v_to_tz   IS NULL OR ose.loose_confirmed_at <  v_to_tz)) )
    AND (p_warehouse_ids      IS NULL OR gdo.warehouse_id = ANY(string_to_array(p_warehouse_ids, ',')))
    AND (p_material_category  IS NULL OR m.category       = p_material_category)
    AND (p_allowed_categories IS NULL OR m.category IS NULL OR m.category = ANY(string_to_array(p_allowed_categories, ',')))
    AND (p_group_code         IS NULL OR gdo.group_code      ILIKE '%' || p_group_code    || '%')
    AND (p_distributor        IS NULL OR od.distributor_name ILIKE '%' || p_distributor   || '%')
    AND (p_delivery_code      IS NULL OR od.delivery_code    ILIKE '%' || p_delivery_code || '%')
    AND (p_pallet_code        IS NULL OR ose.pallet_code     ILIKE '%' || p_pallet_code   || '%')
    AND (p_material IS NULL OR CASE
          WHEN v_mat_ids IS NOT NULL THEN m.id = ANY(v_mat_ids)
          ELSE (m.material_code ILIKE '%' || p_material || '%'
                OR m.short_name ILIKE '%' || p_material || '%'
                OR oi.material_code_raw ILIKE '%' || p_material || '%') END)
    AND (p_machine_codes IS NULL OR ie.machine_code = ANY(string_to_array(p_machine_codes, ',')))
    AND (p_cycles        IS NULL OR ie.cycle        = ANY(string_to_array(p_cycles, ',')))
    AND (p_scanner_name  IS NULL OR e.name          ILIKE '%' || p_scanner_name || '%')
    AND (p_nmsx          IS NULL OR ose.nmsx        = ANY(string_to_array(p_nmsx, ',')));

  -- Số dòng để PHÂN TRANG phải là số dòng của danh sách đang lọc (kể cả lọc "Thứ tự lấy"); hai ô tuân thủ vẫn tính trên cả dải.
  v_total := CASE p_rotation WHEN 'BAD' THEN v_viol WHEN 'OK' THEN v_measured - v_viol ELSE v_total END;

  RETURN QUERY
  SELECT
    ose.id, ose.pallet_code, ose.cartons_scanned, ose.production_date, ose.best_available_date,
    ose.scanned_at::timestamptz, ose.is_loose_picking, ose.loose_confirmed_at,
    ec.name AS loose_confirmed_by_name, gdo.group_code,
    CASE WHEN ose.is_loose_picking
      THEN (ose.loose_confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
      ELSE ((ose.scanned_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
    END AS delivery_date,
    gdo.license_plate, gdo.container_number, gdo.forklift_driver_names, gdo.loader_name,
    gdo.assigned_at::timestamptz, gdo.started_at::timestamptz, gdo.last_scanned_at, gdo.completed_at,
    w.name AS warehouse_name, od.delivery_code, od.distributor_name, oi.header_text,
    oi.material_code_raw, m.material_code, m.short_name AS material_name, m.category AS material_category,
    m.shelf_life_days, ie.cycle, ie.machine_code, ose.nmsx, ie.import_date::timestamptz,
    l.location_code, e.name AS scanner_name, v_total AS total_count,
    m.base_unit, m.entry_unit, m.units_per_carton,
    ie.shelf_life_days AS entry_shelf_life_days, ie.expiry_date, ie.ncc_id::text, m.supplier_shelf_life_overrides,
    ose.rotation_violation, ose.rotation_best_date, ose.rotation_principle, ose.rotation_override_reason,
    v_viol AS viol_count, v_measured AS measured_count
  FROM "OutboundScanEntry"   ose
  JOIN "OutboundItem"        oi  ON oi.id  = ose.item_id
  JOIN "OutboundDelivery"    od  ON od.id  = oi.do_id
  JOIN "GroupDeliveryOrder"  gdo ON gdo.id = od.gdo_id
  JOIN "Warehouse"           w   ON w.id   = gdo.warehouse_id
  LEFT JOIN "Material"       m   ON m.id   = oi.material_id
  LEFT JOIN "InventoryEntry" ie  ON ie.id  = ose.inventory_entry_id
  LEFT JOIN "Location"       l   ON l.id   = ie.location_id
  LEFT JOIN "Employee"       e   ON e.id   = ose.scanned_by
  LEFT JOIN "Employee"       ec  ON ec.id  = ose.loose_confirmed_by
  WHERE
    ( (NOT ose.is_loose_picking
        AND (v_from_n IS NULL OR ose.scanned_at >= v_from_n)
        AND (v_to_n   IS NULL OR ose.scanned_at <  v_to_n))
      OR (ose.is_loose_picking AND ose.loose_confirmed = true
        AND (v_from_tz IS NULL OR ose.loose_confirmed_at >= v_from_tz)
        AND (v_to_tz   IS NULL OR ose.loose_confirmed_at <  v_to_tz)) )
    AND (p_warehouse_ids      IS NULL OR gdo.warehouse_id = ANY(string_to_array(p_warehouse_ids, ',')))
    AND (p_material_category  IS NULL OR m.category       = p_material_category)
    AND (p_allowed_categories IS NULL OR m.category IS NULL OR m.category = ANY(string_to_array(p_allowed_categories, ',')))
    AND (p_group_code         IS NULL OR gdo.group_code      ILIKE '%' || p_group_code    || '%')
    AND (p_distributor        IS NULL OR od.distributor_name ILIKE '%' || p_distributor   || '%')
    AND (p_delivery_code      IS NULL OR od.delivery_code    ILIKE '%' || p_delivery_code || '%')
    AND (p_pallet_code        IS NULL OR ose.pallet_code     ILIKE '%' || p_pallet_code   || '%')
    AND (p_material IS NULL OR CASE
          WHEN v_mat_ids IS NOT NULL THEN m.id = ANY(v_mat_ids)
          ELSE (m.material_code ILIKE '%' || p_material || '%'
                OR m.short_name ILIKE '%' || p_material || '%'
                OR oi.material_code_raw ILIKE '%' || p_material || '%') END)
    AND (p_machine_codes IS NULL OR ie.machine_code = ANY(string_to_array(p_machine_codes, ',')))
    AND (p_cycles        IS NULL OR ie.cycle        = ANY(string_to_array(p_cycles, ',')))
    AND (p_scanner_name  IS NULL OR e.name          ILIKE '%' || p_scanner_name || '%')
    AND (p_nmsx          IS NULL OR ose.nmsx        = ANY(string_to_array(p_nmsx, ',')))
    -- Bộ lọc luân chuyển áp ở DANH SÁCH, KHÔNG áp ở khối đếm bên trên: ô band phải luôn hiện
    -- "x/y lượt đúng thứ tự" của cả dải đang xem, chứ không phải của riêng phần đã lọc.
    AND (p_rotation IS NULL
         OR (p_rotation = 'BAD' AND ose.rotation_violation = true)
         OR (p_rotation = 'OK'  AND ose.rotation_violation = false))
  ORDER BY ose.scanned_at DESC
  LIMIT p_limit OFFSET p_offset;
END $function$;

-- OUT-13: tra cứu tổng trả đủ cột luân chuyển như danh sách (cột "Thứ tự lấy" / "Date nên lấy" trước đây trắng khi tra cứu).
-- OUT-N1: tìm theo mã pallet dùng chỉ mục trigram; tem thùng chỉ soi dòng có tem.
CREATE INDEX IF NOT EXISTS idx_ose_pallet_code_trgm  ON public."OutboundScanEntry" USING gin (pallet_code gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_ose_has_carton_scans  ON public."OutboundScanEntry" (id) WHERE carton_scans IS NOT NULL;
DROP FUNCTION IF EXISTS public.search_outbound_scan_log(text, text, text, integer, integer);
CREATE OR REPLACE FUNCTION public.search_outbound_scan_log(p_q text, p_warehouse_ids text DEFAULT NULL::text, p_allowed_categories text DEFAULT NULL::text, p_limit integer DEFAULT 500, p_offset integer DEFAULT 0)
 RETURNS TABLE(id text, pallet_code text, cartons_scanned numeric, production_date text, best_available_date text, scanned_at timestamp with time zone, is_loose_picking boolean, loose_confirmed_at timestamp with time zone, loose_confirmed_by_name text, group_code text, delivery_date date, license_plate text, container_number text, forklift_driver_names text, loader_name text, assigned_at timestamp with time zone, started_at timestamp with time zone, last_scanned_at timestamp with time zone, completed_at timestamp with time zone, warehouse_name text, delivery_code text, distributor_name text, header_text text, material_code_raw text, material_code text, material_name text, material_category text, shelf_life_days integer, cycle text, machine_code text, nmsx text, import_date timestamp with time zone, location_code text, scanner_name text, total_count bigint, gdo_id text, item_id text, base_unit text, entry_unit text, units_per_carton integer, entry_shelf_life_days integer, expiry_date date, ncc_id text, supplier_shelf_life_overrides jsonb, rotation_violation boolean, rotation_best_date text, rotation_principle text, rotation_override_reason text)
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_total bigint;
  v_like  text := '%' || p_q || '%';
  v_ids text[];
BEGIN
  SELECT array_agg(DISTINCT s.id) INTO v_ids FROM (
    SELECT ose.id FROM "OutboundScanEntry" ose
    WHERE ose.pallet_code ILIKE v_like                                   -- idx_ose_pallet_code_trgm
    UNION ALL
    SELECT ose.id FROM "OutboundScanEntry" ose
    WHERE ose.carton_scans IS NOT NULL AND ose.carton_scans::text ILIKE v_like   -- idx_ose_has_carton_scans
    UNION ALL
    SELECT ose.id FROM "OutboundScanEntry" ose
    JOIN "OutboundItem" oi ON oi.id = ose.item_id
    JOIN "OutboundDelivery" od ON od.id = oi.do_id
    WHERE od.delivery_code ILIKE v_like OR od.distributor_name ILIKE v_like
    UNION ALL
    SELECT ose.id FROM "OutboundScanEntry" ose
    JOIN "OutboundItem" oi ON oi.id = ose.item_id
    JOIN "OutboundDelivery" od ON od.id = oi.do_id
    JOIN "GroupDeliveryOrder" gdo ON gdo.id = od.gdo_id
    WHERE gdo.group_code ILIKE v_like OR gdo.license_plate ILIKE v_like
       OR gdo.container_number ILIKE v_like
       OR gdo.warehouse_id IN (SELECT w2.id FROM "Warehouse" w2 WHERE w2.name ILIKE v_like)
    UNION ALL
    SELECT ose.id FROM "OutboundScanEntry" ose
    JOIN "OutboundItem" oi ON oi.id = ose.item_id
    WHERE oi.material_code_raw ILIKE v_like
       OR oi.material_id IN (SELECT m2.id FROM "Material" m2 WHERE m2.material_code ILIKE v_like OR m2.short_name ILIKE v_like)
    UNION ALL
    SELECT ose.id FROM "OutboundScanEntry" ose
    WHERE ose.scanned_by IN (SELECT e2.id FROM "Employee" e2 WHERE e2.name ILIKE v_like)
    UNION ALL
    SELECT ose.id FROM "OutboundScanEntry" ose
    WHERE ose.inventory_entry_id IN (
      SELECT ie2.id FROM "InventoryEntry" ie2
      WHERE ie2.location_id IN (SELECT l2.id FROM "Location" l2 WHERE l2.location_code ILIKE v_like))
  ) s;

  SELECT count(*) INTO v_total
  FROM "OutboundScanEntry" ose
  JOIN "OutboundItem" oi ON oi.id = ose.item_id
  JOIN "OutboundDelivery" od ON od.id = oi.do_id
  JOIN "GroupDeliveryOrder" gdo ON gdo.id = od.gdo_id
  LEFT JOIN "Material" m ON m.id = oi.material_id
  WHERE ose.id = ANY(v_ids)
    AND (p_warehouse_ids IS NULL OR gdo.warehouse_id = ANY(string_to_array(p_warehouse_ids, ',')))
    AND (p_allowed_categories IS NULL OR m.category IS NULL OR m.category = ANY(string_to_array(p_allowed_categories, ',')))
    AND (NOT ose.is_loose_picking OR ose.loose_confirmed = true);

  RETURN QUERY
  SELECT
    ose.id, ose.pallet_code, ose.cartons_scanned, ose.production_date, ose.best_available_date,
    ose.scanned_at::timestamptz, ose.is_loose_picking, ose.loose_confirmed_at,
    ec.name AS loose_confirmed_by_name, gdo.group_code,
    CASE WHEN ose.is_loose_picking
      THEN (ose.loose_confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
      ELSE ((ose.scanned_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
    END AS delivery_date,
    gdo.license_plate, gdo.container_number, gdo.forklift_driver_names, gdo.loader_name,
    gdo.assigned_at::timestamptz, gdo.started_at::timestamptz, gdo.last_scanned_at, gdo.completed_at,
    w.name AS warehouse_name, od.delivery_code, od.distributor_name, oi.header_text,
    oi.material_code_raw, m.material_code, m.short_name AS material_name, m.category AS material_category,
    m.shelf_life_days, ie.cycle, ie.machine_code, ose.nmsx, ie.import_date::timestamptz,
    l.location_code, e.name AS scanner_name, v_total AS total_count,
    gdo.id::text AS gdo_id, oi.id::text AS item_id,
    m.base_unit, m.entry_unit, m.units_per_carton,
    ie.shelf_life_days AS entry_shelf_life_days, ie.expiry_date, ie.ncc_id::text, m.supplier_shelf_life_overrides,
    ose.rotation_violation, ose.rotation_best_date, ose.rotation_principle, ose.rotation_override_reason
  FROM "OutboundScanEntry" ose
  JOIN "OutboundItem" oi ON oi.id = ose.item_id
  JOIN "OutboundDelivery" od ON od.id = oi.do_id
  JOIN "GroupDeliveryOrder" gdo ON gdo.id = od.gdo_id
  JOIN "Warehouse" w ON w.id = gdo.warehouse_id
  LEFT JOIN "Material" m ON m.id = oi.material_id
  LEFT JOIN "InventoryEntry" ie ON ie.id = ose.inventory_entry_id
  LEFT JOIN "Location" l ON l.id = ie.location_id
  LEFT JOIN "Employee" e ON e.id = ose.scanned_by
  LEFT JOIN "Employee" ec ON ec.id = ose.loose_confirmed_by
  WHERE ose.id = ANY(v_ids)
    AND (p_warehouse_ids IS NULL OR gdo.warehouse_id = ANY(string_to_array(p_warehouse_ids, ',')))
    AND (p_allowed_categories IS NULL OR m.category IS NULL OR m.category = ANY(string_to_array(p_allowed_categories, ',')))
    AND (NOT ose.is_loose_picking OR ose.loose_confirmed = true)
  ORDER BY ose.scanned_at DESC
  LIMIT p_limit OFFSET p_offset;
END $function$;
REVOKE ALL ON FUNCTION public.search_outbound_scan_log(text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_outbound_scan_log(text, text, text, integer, integer) TO service_role;

-- OUT-14: danh sách Máy / Chu kỳ của bộ lọc từng nối 6 bảng HAI lần trên TOÀN BỘ lịch sử mỗi lần mở trang. Nay một lượt, và cắt theo
-- khoảng ngày đang xem (cùng mốc thời gian với danh sách). Không gửi ngày = như cũ.
DROP FUNCTION IF EXISTS public.get_scan_log_facets(text, text, text);
CREATE OR REPLACE FUNCTION public.get_scan_log_facets(p_material_category text DEFAULT NULL::text, p_warehouse_ids text DEFAULT NULL::text, p_allowed_categories text DEFAULT NULL::text, p_from_date text DEFAULT NULL::text, p_to_date text DEFAULT NULL::text)
 RETURNS TABLE(machines text[], cycles text[])
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_from_tz timestamptz := CASE WHEN p_from_date IS NULL THEN NULL ELSE (p_from_date || ' 00:00:00+07')::timestamptz END;
  v_to_tz   timestamptz := CASE WHEN p_to_date   IS NULL THEN NULL ELSE ((p_to_date::date + 1)::text || ' 00:00:00+07')::timestamptz END;
  v_from_n  timestamp   := v_from_tz AT TIME ZONE 'UTC';
  v_to_n    timestamp   := v_to_tz   AT TIME ZONE 'UTC';
BEGIN
  RETURN QUERY
  WITH pairs AS (
    SELECT DISTINCT ie.machine_code, ie.cycle
    FROM "OutboundScanEntry"  ose
    JOIN "InventoryEntry"     ie  ON ie.id  = ose.inventory_entry_id
    JOIN "OutboundItem"       oi  ON oi.id  = ose.item_id
    JOIN "OutboundDelivery"   od  ON od.id  = oi.do_id
    JOIN "GroupDeliveryOrder" gdo ON gdo.id = od.gdo_id
    LEFT JOIN "Material"      m   ON m.id   = oi.material_id
    WHERE (ie.machine_code IS NOT NULL OR ie.cycle IS NOT NULL)
      AND ( (NOT ose.is_loose_picking
              AND (v_from_n IS NULL OR ose.scanned_at >= v_from_n)
              AND (v_to_n   IS NULL OR ose.scanned_at <  v_to_n))
            OR (ose.is_loose_picking
              AND (v_from_tz IS NULL OR ose.loose_confirmed_at >= v_from_tz)
              AND (v_to_tz   IS NULL OR ose.loose_confirmed_at <  v_to_tz)) )
      AND (p_material_category  IS NULL OR m.category = p_material_category)
      AND (p_warehouse_ids      IS NULL OR gdo.warehouse_id = ANY(string_to_array(p_warehouse_ids, ',')))
      AND (p_allowed_categories IS NULL OR m.category IS NULL OR m.category = ANY(string_to_array(p_allowed_categories, ',')))
  )
  SELECT COALESCE(array_agg(DISTINCT p.machine_code ORDER BY p.machine_code) FILTER (WHERE p.machine_code IS NOT NULL), ARRAY[]::text[]),
         COALESCE(array_agg(DISTINCT p.cycle        ORDER BY p.cycle)        FILTER (WHERE p.cycle        IS NOT NULL), ARRAY[]::text[])
  FROM pairs p;
END $function$;
REVOKE ALL ON FUNCTION public.get_scan_log_facets(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_scan_log_facets(text, text, text, text, text) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
