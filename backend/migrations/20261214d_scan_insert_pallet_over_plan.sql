-- IN-04 (14/12, rà Gemini): "Chặn nhập vượt kế hoạch" ở cửa quét tem là kiểm-rồi-ghi ở backend ⇒ hai người quét
-- cùng một phiếu cùng lúc đều thấy "còn chỗ" rồi cùng ghi ⇒ tổng nhận vượt kế hoạch. Thêm `p_max_total`: khi có
-- giá trị (backend chỉ truyền khi luật là BLOCK và phiếu có kế hoạch), RPC khoá dòng ProductionImport rồi cộng
-- Σ cartons_imported của phiếu DƯỚI KHOÁ trước khi chèn. NULL = như cũ (cửa nhận trả về gọi 4 tham số, không đổi).
-- Đổi chữ ký ⇒ DROP bản 4 tham số (để PostgREST không gặp hai bản trùng tên — PGRST203).
BEGIN;

DROP FUNCTION IF EXISTS public.scan_insert_pallet(jsonb, text, integer, integer);

CREATE OR REPLACE FUNCTION public.scan_insert_pallet(p_entry jsonb, p_location_id text, p_stack_layer integer, p_max_materials integer DEFAULT NULL::integer, p_max_total numeric DEFAULT NULL::numeric)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_max  int;
  v_used int;
  v_mats int;
  v_has  boolean;
  v_id   text;
  v_recv numeric;
BEGIN
  SELECT max_pallets INTO v_max FROM "Location" WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOLOC'; END IF;

  IF p_stack_layer = 1 THEN
    IF v_max > 0 THEN
      SELECT count(*) INTO v_used FROM "InventoryEntry"
        WHERE location_id = p_location_id AND stack_layer = 1
          AND status IN ('IN_STOCK','PARTIAL','QUARANTINE') AND cartons_remaining > 0;
      IF v_used >= v_max THEN RETURN 'FULL|'||v_used||'|'||v_max; END IF;
    END IF;
  ELSE
    PERFORM 1 FROM "InventoryEntry"
      WHERE location_id = p_location_id AND stack_layer = p_stack_layer - 1 AND status = 'IN_STOCK' LIMIT 1;
    IF NOT FOUND THEN RETURN 'NO_BASE'; END IF;
  END IF;

  -- Số mã trong ô — ĐẾM DƯỚI LOCK (khoá dòng Location ở trên). Mã đã có sẵn trong ô thì không
  -- làm tăng số mã ⇒ không chặn (khớp đúng putawayBlock ở backend).
  IF p_max_materials IS NOT NULL THEN
    SELECT count(DISTINCT material_id),
           bool_or(material_id = p_entry->>'material_id')
      INTO v_mats, v_has
      FROM "InventoryEntry"
      WHERE location_id = p_location_id AND stack_layer = 1
        AND status IN ('IN_STOCK','PARTIAL') AND cartons_remaining > 0;
    IF COALESCE(v_has, false) = false AND COALESCE(v_mats, 0) >= p_max_materials THEN
      RETURN 'MAXMAT|'||COALESCE(v_mats,0)||'|'||p_max_materials;
    END IF;
  END IF;

  -- Trần tổng nhận của phiếu — đếm DƯỚI KHOÁ dòng phiếu (IN-04). Thứ tự khoá: Location rồi ProductionImport,
  -- cùng thứ tự ở mọi lượt gọi hàm này nên không tự khoá chéo.
  IF p_max_total IS NOT NULL AND NULLIF(p_entry->>'import_order_id','') IS NOT NULL THEN
    PERFORM 1 FROM "ProductionImport" WHERE id = p_entry->>'import_order_id' FOR UPDATE;
    SELECT COALESCE(sum(cartons_imported), 0) INTO v_recv FROM "InventoryEntry"
      WHERE import_order_id = p_entry->>'import_order_id';
    IF v_recv + COALESCE((p_entry->>'cartons_imported')::numeric, 0) > p_max_total + 1e-9 THEN
      RETURN 'OVER_PLAN|'||v_recv||'|'||p_max_total;
    END IF;
  END IF;

  INSERT INTO "InventoryEntry" (
    id, pallet_code, location_id, warehouse_id, material_id, manufacturer_id,
    nmsx, cycle, machine_code, pallet_sequence_no, stack_layer,
    cartons_imported, cartons_remaining, production_date, qa_status_id, batch, expiry_date,
    import_order_id, created_by, updated_by, status, ncc_id, shelf_life_days,
    import_date, update_date, created_at, updated_at,
    putaway_checked, putaway_violation, putaway_override_reason
  ) VALUES (
    p_entry->>'id', p_entry->>'pallet_code', p_entry->>'location_id',
    NULLIF(p_entry->>'warehouse_id',''), p_entry->>'material_id', p_entry->>'manufacturer_id',
    p_entry->>'nmsx', p_entry->>'cycle', p_entry->>'machine_code',
    NULLIF(p_entry->>'pallet_sequence_no','')::int, (p_entry->>'stack_layer')::int,
    (p_entry->>'cartons_imported')::numeric, NULLIF(p_entry->>'cartons_remaining','')::numeric,
    NULLIF(p_entry->>'production_date','')::timestamp, p_entry->>'qa_status_id',
    p_entry->>'batch', NULLIF(p_entry->>'expiry_date','')::date,
    p_entry->>'import_order_id', p_entry->>'created_by', p_entry->>'updated_by',
    COALESCE(NULLIF(p_entry->>'status',''),'IN_STOCK'), NULLIF(p_entry->>'ncc_id','')::uuid, NULLIF(p_entry->>'shelf_life_days','')::int,
    NULLIF(p_entry->>'import_date','')::timestamp, NULLIF(p_entry->>'update_date','')::timestamp,
    (p_entry->>'created_at')::timestamp, (p_entry->>'updated_at')::timestamp,
    -- COALESCE: bundle cũ / đường ghi khác không gửi khoá này thì giữ nghĩa "chưa đo"
    COALESCE((p_entry->>'putaway_checked')::boolean, false),
    NULLIF(p_entry->>'putaway_violation',''), NULLIF(p_entry->>'putaway_override_reason','')
  ) RETURNING id INTO v_id;

  RETURN 'OK|'||v_id;
EXCEPTION WHEN unique_violation THEN
  RETURN 'DUP';
END $function$;

REVOKE ALL ON FUNCTION public.scan_insert_pallet(jsonb, text, integer, integer, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scan_insert_pallet(jsonb, text, integer, integer, numeric) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
