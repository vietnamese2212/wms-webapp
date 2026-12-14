-- ST-03 (14/12, rà Gemini): "pallet đang chiếm ô" có 4 định nghĩa:
--   chuyển vị trí (move_pallets_to_location) đếm IN_STOCK/PARTIAL/QUARANTINE, MỌI tầng chồng;
--   quét nhập (scan_insert_pallet) đếm IN_STOCK/PARTIAL/QUARANTINE, chỉ tầng 1;
--   luật cất hàng (putaway_slot_facts) và ô tổng trang Vị trí (locations_summary) chỉ IN_STOCK/PARTIAL;
--   Tối ưu vị trí (slotting_stats) IN_STOCK/PARTIAL/QUARANTINE; Sơ đồ kho đếm cả LOOSE_PICKING.
-- Hệ quả: ô sức chứa 1 đang có pallet ĐANG NHẶT LẺ (hoặc cách ly) vẫn được chuyển / cất thêm pallet; luật "một mã một ô"
-- không thấy mã của pallet đang nhặt lẻ; ô tổng báo trống trong khi bản vẽ báo đầy.
-- Sửa: MỘT hàm inventory_in_slot — pallet còn hàng, đứng tầng 1 (pallet chồng lên không chiếm thêm chân), trạng thái
-- còn nằm trên kệ (IN_STOCK, PARTIAL, QUARANTINE, LOOSE_PICKING). Năm hàm trên gọi hàm này; chữ ký giữ nguyên.
-- Hằng TS cùng luật: backend/src/utils/slotOccupancy.ts (IN_SLOT_STATUSES) — sửa một bên phải sửa bên kia.
BEGIN;

CREATE OR REPLACE FUNCTION public.inventory_in_slot(p_status text, p_remaining numeric, p_stack_layer integer)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(p_remaining, 0) > 0
     AND coalesce(p_stack_layer, 1) = 1
     AND p_status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')
$$;
REVOKE ALL ON FUNCTION public.inventory_in_slot(text, numeric, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_in_slot(text, numeric, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.move_pallets_to_location(p_ids text[], p_location_id text, p_updated_by text, p_update_date text, p_now text, p_max_materials integer DEFAULT NULL::integer, p_putaway_checked boolean DEFAULT NULL::boolean, p_putaway_violation text DEFAULT NULL::text, p_putaway_override_reason text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_max    int;
  v_active boolean;
  v_code   text;
  v_used   int;
  v_need   int;
  v_mats   int;
BEGIN
  v_need := COALESCE(array_length(p_ids, 1), 0);
  IF v_need = 0 THEN RETURN 'NO_IDS'; END IF;

  -- Khóa dòng Location → serialize mọi lượt dồn vào CÙNG vị trí
  SELECT max_pallets, is_active, location_code
    INTO v_max, v_active, v_code
  FROM "Location" WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND   THEN RETURN 'NOT_FOUND'; END IF;
  IF NOT v_active THEN RETURN 'INACTIVE'; END IF;

  -- Kiểm sức chứa DƯỚI LOCK (đếm sống; loại pallet đang được dời vào + pallet tồn=0)
  IF v_max > 0 THEN
    SELECT COUNT(*) INTO v_used
    FROM "InventoryEntry"
    WHERE location_id = p_location_id
      AND inventory_in_slot(status, cartons_remaining, stack_layer)   -- MỘT luật chiếm ô (ST-03)
      AND NOT (id = ANY(p_ids));
    IF (v_max - v_used) < v_need THEN
      RETURN 'FULL|' || GREATEST(0, v_max - v_used)::text || '|' || COALESCE(v_code, '');
    END IF;
  END IF;

  -- Số mã SAU KHI DỜI = mã đang ở lại trong ô ∪ mã của lô sắp vào. Bộ lọc dòng phải KHỚP
  -- `putaway_slot_facts` (stack_layer=1, IN_STOCK/PARTIAL, còn tồn) — lệch bộ lọc là backend
  -- chấm một đằng, RPC chốt một nẻo, và người dùng thấy "lúc chặn lúc không".
  IF p_max_materials IS NOT NULL THEN
    SELECT count(DISTINCT material_id) INTO v_mats
    FROM "InventoryEntry"
    WHERE inventory_in_slot(status, cartons_remaining, stack_layer)
      AND ((location_id = p_location_id AND NOT (id = ANY(p_ids))) OR id = ANY(p_ids));
    IF COALESCE(v_mats, 0) > p_max_materials THEN
      RETURN 'MAXMAT|' || COALESCE(v_mats, 0)::text || '|' || p_max_materials::text;
    END IF;
  END IF;

  IF p_putaway_checked IS NULL THEN
    UPDATE "InventoryEntry"
       SET location_id = p_location_id,
           updated_at  = p_now::timestamp,
           update_date = p_update_date::timestamp,
           updated_by  = COALESCE(p_updated_by, updated_by)
     WHERE id = ANY(p_ids);
  ELSE
    -- Vết đi theo LẦN CẤT gần nhất: pallet được dời chỗ thì lý do "vì sao nó nằm đây" là của lần
    -- dời này, không phải của lần nhập kho đầu tiên. Gán thẳng (kể cả NULL) để lần cất ĐÚNG luật
    -- xoá được vết vi phạm cũ.
    UPDATE "InventoryEntry"
       SET location_id = p_location_id,
           updated_at  = p_now::timestamp,
           update_date = p_update_date::timestamp,
           updated_by  = COALESCE(p_updated_by, updated_by),
           putaway_checked         = p_putaway_checked,
           putaway_violation       = p_putaway_violation,
           putaway_override_reason = p_putaway_override_reason
     WHERE id = ANY(p_ids);
  END IF;

  RETURN 'OK|' || COALESCE(v_code, '');
END $function$;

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
        WHERE location_id = p_location_id
          AND inventory_in_slot(status, cartons_remaining, stack_layer);   -- MỘT luật chiếm ô (ST-03)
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
      WHERE location_id = p_location_id
        AND inventory_in_slot(status, cartons_remaining, stack_layer);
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

CREATE OR REPLACE FUNCTION public.putaway_slot_facts(p_loc_ids text[], p_material_id text DEFAULT NULL::text, p_with_lots boolean DEFAULT false, p_with_mats boolean DEFAULT false)
 RETURNS TABLE(location_id text, pallets integer, materials integer, same_material boolean, qa_hold boolean, nccs uuid[], mats text[], lots jsonb)
 LANGUAGE sql
 STABLE
AS $function$
  WITH live AS (
    SELECT ie.location_id, ie.material_id, ie.ncc_id, ie.qa_status_id,
           ie.production_date, ie.import_date, ie.expiry_date, ie.shelf_life_days
    FROM public."InventoryEntry" ie
    WHERE ie.location_id = ANY(p_loc_ids)
      AND public.inventory_in_slot(ie.status, ie.cartons_remaining, ie.stack_layer)   -- MỘT luật chiếm ô (ST-03)
  ),
  grp AS (
    SELECT l.location_id, l.material_id, l.ncc_id, l.shelf_life_days,
           (l.expiry_date IS NULL)  AS no_exp,
           min(l.production_date)   AS pmin,
           max(l.production_date)   AS pmax,
           min(l.expiry_date)       AS emin,
           max(l.expiry_date)       AS emax,
           min(l.import_date)       AS imin,
           max(l.import_date)       AS imax
    FROM live l
    GROUP BY l.location_id, l.material_id, l.ncc_id, l.shelf_life_days, (l.expiry_date IS NULL)
  )
  SELECT l.location_id,
         count(*)::int                                                        AS pallets,
         count(DISTINCT l.material_id)::int                                   AS materials,
         bool_or(p_material_id IS NOT NULL AND l.material_id = p_material_id) AS same_material,
         bool_or(public.qa_is_hold(l.qa_status_id))                                  AS qa_hold,
         -- NULL = pallet chưa khai NCC → không kết luận (quy ước null-inclusive toàn app)
         COALESCE(array_remove(array_agg(DISTINCT l.ncc_id), NULL), '{}'::uuid[]) AS nccs,
         CASE WHEN NOT p_with_mats THEN '{}'::text[]
              ELSE COALESCE(array_remove(array_agg(DISTINCT l.material_id), NULL), '{}'::text[])
         END                                                                  AS mats,
         CASE WHEN NOT p_with_lots THEN '[]'::jsonb ELSE COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'm', g.material_id, 'n', g.ncc_id, 's', g.shelf_life_days,
                    'no_exp', g.no_exp, 'pmin', g.pmin, 'pmax', g.pmax,
                    'emin', g.emin, 'emax', g.emax, 'imin', g.imin, 'imax', g.imax))
           FROM grp g WHERE g.location_id = l.location_id
         ), '[]'::jsonb) END                                                  AS lots
  FROM live l
  GROUP BY l.location_id
$function$;

CREATE OR REPLACE FUNCTION public.locations_summary(p_wh_ids text[] DEFAULT NULL::text[], p_category text DEFAULT NULL::text, p_scope_cats text[] DEFAULT NULL::text[], p_tokens text[] DEFAULT NULL::text[], p_flag boolean DEFAULT NULL::boolean, p_pick_face boolean DEFAULT NULL::boolean, p_subs text[] DEFAULT NULL::text[], p_slot_no_in boolean DEFAULT NULL::boolean, p_slot_no_out boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  result jsonb;
BEGIN
  WITH f AS (   -- SummaryBand luôn tính trên vị trí ĐANG DÙNG (mirror activeFiltered của FE cũ)
    SELECT l.id, l.max_pallets
    FROM "Location" l
    LEFT JOIN "Warehouse" w ON w.id = l.warehouse_id
    WHERE (p_wh_ids IS NULL OR l.warehouse_id = ANY (p_wh_ids))
      AND l.kind = 'STORAGE'   -- 10/12 rà Gemini ST-15: cửa / điểm đầu dãy không phải ô chứa
      AND l.is_active
      AND (p_category IS NULL OR l.categories IS NULL OR l.categories @> ARRAY[p_category])
      AND (p_scope_cats IS NULL OR l.categories IS NULL OR l.categories && p_scope_cats)
      AND (p_flag IS NULL OR l.requires_stocktake = p_flag)
      AND (p_pick_face IS NULL OR l.is_pick_face = p_pick_face)
      AND (p_slot_no_in IS NULL OR COALESCE(l.slot_no_in, false) = p_slot_no_in)
      AND (p_slot_no_out IS NULL OR COALESCE(l.slot_no_out, false) = p_slot_no_out)
      AND (p_subs IS NULL OR l.sub_code = ANY (p_subs))
      AND (p_tokens IS NULL OR NOT EXISTS (
            SELECT 1 FROM unnest(p_tokens) t
            WHERE position(t IN (COALESCE(l.search_norm, '') || ' ' ||
                   lower(COALESCE(array_to_string(l.categories, ' '), '') || ' ' ||
                         COALESCE(l.sub_type, '') || ' ' || COALESCE(l.row, '') || ' ' ||
                         COALESCE(l.shelf, '') || ' ' || COALESCE(w.code, '') || ' ' || COALESCE(w.name, '')))) = 0))
  ),
  used AS (
    SELECT f.id, f.max_pallets, count(e.id) AS used_slots
    FROM f LEFT JOIN "InventoryEntry" e
      ON e.location_id = f.id
     AND inventory_in_slot(e.status, e.cartons_remaining, e.stack_layer)   -- MỘT luật chiếm ô (ST-03)
    GROUP BY f.id, f.max_pallets
  )
  SELECT jsonb_build_object(
    'count',    (SELECT count(*) FROM used),
    'capacity', (SELECT COALESCE(sum(max_pallets), 0) FROM used),
    'used',     (SELECT COALESCE(sum(used_slots), 0) FROM used),
    'full',     (SELECT count(*) FROM used WHERE max_pallets > 0 AND used_slots >= max_pallets)
  ) INTO result;
  RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.slotting_stats(p_warehouse_id text, p_categories text[] DEFAULT NULL::text[], p_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
WITH classed AS (
  SELECT * FROM public.material_abc(p_warehouse_id, p_categories, p_days)
),
stock_by_zone AS (
  SELECT ie.material_id, l.sub_code,
         count(*)::int                          AS pallets,
         COALESCE(sum(ie.cartons_remaining), 0) AS cartons_base
  FROM "InventoryEntry" ie
  LEFT JOIN "Location" l ON l.id = ie.location_id
  WHERE ie.warehouse_id::text = p_warehouse_id
    AND ie.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE')
    AND ie.cartons_remaining > 0
  GROUP BY ie.material_id, l.sub_code
),
loc_used AS (
  SELECT l.id, l.location_code, l.sub_code, l.max_pallets, l.categories,
         l.slot_no_in, l.slot_no_out, l.is_pick_face,
         count(ie.id)::int AS used_slots
  FROM "Location" l
  LEFT JOIN "InventoryEntry" ie ON ie.location_id = l.id
    AND inventory_in_slot(ie.status, ie.cartons_remaining, ie.stack_layer)   -- MỘT luật chiếm ô (ST-03)
  WHERE l.warehouse_id = p_warehouse_id AND l.is_active = true
  GROUP BY l.id, l.location_code, l.sub_code, l.max_pallets, l.categories, l.slot_no_in, l.slot_no_out, l.is_pick_face
)
SELECT jsonb_build_object(
  'total_picks', COALESCE((SELECT sum(picks) FROM classed), 0),
  'materials', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'material_id', c.material_id, 'code', c.material_code, 'name', c.short_name,
      'category', c.category,
      'picks', c.picks, 'cartons_out', c.cartons_out,
      'pallets_touched', c.pallets_touched, 'stock_pallets', c.stock_pallets,
      'stock_cartons', c.stock_cartons, 'abc', c.abc,
      'cum_share', CASE WHEN c.total_picks > 0 THEN round(c.cum_picks::numeric / c.total_picks, 4) ELSE 0 END
    ) ORDER BY c.picks DESC, c.material_code) FROM classed c), '[]'::jsonb),
  'placement', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'material_id', s.material_id, 'sub_code', s.sub_code,
      'pallets', s.pallets,
      'cartons', s.cartons_base / (case when m2.entry_unit is not null and coalesce(m2.units_per_carton,0) > 0 then m2.units_per_carton else 1 end)))
    FROM stock_by_zone s JOIN "Material" m2 ON m2.id = s.material_id
    WHERE s.material_id IN (SELECT material_id FROM classed)), '[]'::jsonb),
  'zones', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', z.id, 'code', z.code, 'name', z.name, 'categories', z.categories,
      'pick_rank', z.pick_rank, 'flow_type', z.flow_type,
      'capacity', COALESCE(zc.capacity, 0), 'used_slots', COALESCE(zc.used_slots, 0))
      ORDER BY z.pick_rank NULLS LAST, z.sort_order)
    FROM "WarehouseZone" z
    LEFT JOIN (SELECT sub_code, sum(max_pallets)::int AS capacity, sum(used_slots)::int AS used_slots
               FROM loc_used GROUP BY sub_code) zc ON zc.sub_code = z.code
    WHERE z.warehouse_id = p_warehouse_id AND z.is_active = true), '[]'::jsonb),
  'locations', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', lu.id, 'location_code', lu.location_code, 'sub_code', lu.sub_code,
      'max_pallets', lu.max_pallets, 'used_slots', lu.used_slots,
      'slot_no_in', lu.slot_no_in, 'slot_no_out', lu.slot_no_out,
      'is_pick_face', COALESCE(lu.is_pick_face, false))
      ORDER BY lu.location_code)
    FROM loc_used lu), '[]'::jsonb)
);
$function$;

COMMIT;
NOTIFY pgrst, 'reload schema';
