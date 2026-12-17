-- 17/12/2026 — hai lỗi nhỏ:
--  1. lot_trace (Truy xuất lô): ô tổng cộng số đơn vị gốc của mọi mã rồi in không đơn vị (10 thùng sữa + 1.000 kg đường ra "1.480").
--     summary có thêm shipped_by_unit / returned_by_unit / on_hand_by_unit = [{unit, qty}] cộng theo TỪNG đơn vị chính (cùng luật
--     qtyTotalsByUnit ở utils/qtyUnits); mỗi dòng giao / dòng tồn mang base_unit, entry_unit, units_per_carton để màn in đúng đơn vị.
--     Các trường cũ giữ nguyên. Thân hàm lấy từ 20261215o, chữ ký giữ nguyên.
--  2. packing_run_update (Sổ đóng gói): câu chặn nói "chỉ sửa được Ghi chú" trong khi vẫn đổi được bồn. Chỉ đổi câu chữ, thân hàm lấy từ 20261216k.

BEGIN;

CREATE OR REPLACE FUNCTION public.lot_trace(p_kind text, p_value text DEFAULT NULL::text, p_prod_from date DEFAULT NULL::date, p_prod_to date DEFAULT NULL::date, p_ship_from date DEFAULT NULL::date, p_ship_to date DEFAULT NULL::date, p_wh_ids text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_limit integer DEFAULT 500, p_codes text[] DEFAULT NULL::text[], p_cycle text DEFAULT NULL::text, p_machine text DEFAULT NULL::text, p_nmsx text DEFAULT NULL::text, p_pallet text DEFAULT NULL::text, p_material text DEFAULT NULL::text, p_batch text DEFAULT NULL::text, p_npp text DEFAULT NULL::text, p_trip text DEFAULT NULL::text, p_plate text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_val    text := btrim(coalesce(p_value, ''));
  v_like   text := like_esc(coalesce(p_value, ''));   -- bản ĐÃ ESCAPE cho LIKE/ILIKE (kind cũ)
  v_codes  text[];
  v_lim    int  := least(greatest(coalesce(p_limit, 500), 1), 2000);
  v_ship   jsonb := '[]'::jsonb; v_stock jsonb := '[]'::jsonb;
  v_nship  int := 0; v_nstock int := 0; v_ncust int := 0; v_ntrip int := 0;
  v_qship  numeric := 0; v_qhand numeric := 0; v_qret numeric := 0;
  v_where  text;
  v_uship  jsonb := '[]'::jsonb; v_uret jsonb := '[]'::jsonb; v_uhand jsonb := '[]'::jsonb;   -- tổng THEO ĐƠN VỊ: [{unit, qty}]
  v_pref   text;
  v_scope_ship text := '';
  v_scope_stk  text := '';
  v_rev_where  text := '';   -- ST-41: chiều NGƯỢC giữ điều kiện giao (khách / chuyến / xe) cho cả bảng giao ở pha (b)
  v_codes_cut  boolean := false;   -- ST-21: tập tem chạm trần ⇒ báo truncated, không cắt ngầm
  v_empty  jsonb := jsonb_build_object('codes', 0, 'shipments', '[]'::jsonb, 'stock', '[]'::jsonb,
                                       'summary', jsonb_build_object('pallets', 0, 'shipments', 0,
                                       'stock_rows', 0, 'customers', 0, 'trips', 0,
                                       'qty_shipped', 0, 'qty_returned', 0, 'qty_on_hand', 0, 'truncated', false,
                                       'shipped_by_unit', '[]'::jsonb, 'returned_by_unit', '[]'::jsonb, 'on_hand_by_unit', '[]'::jsonb));
BEGIN
  IF p_kind IS NULL OR (p_kind NOT IN ('codes', 'prod', 'fwd', 'rev') AND v_val = '') THEN RETURN v_empty; END IF;

  IF p_wh_ids   IS NOT NULL THEN
    v_scope_ship := v_scope_ship || format(' AND g.warehouse_id = ANY(%L::text[])', p_wh_ids);
    v_scope_stk  := v_scope_stk  || format(' AND ie.warehouse_id = ANY(%L::text[])', p_wh_ids);
  END IF;
  IF p_ship_from IS NOT NULL THEN v_scope_ship := v_scope_ship || format(' AND g.delivery_date >= %L', p_ship_from); END IF;
  IF p_ship_to   IS NOT NULL THEN v_scope_ship := v_scope_ship || format(' AND g.delivery_date <= %L', p_ship_to);   END IF;
  IF p_categories IS NOT NULL THEN
    v_scope_stk := v_scope_stk || format(' AND (m.category IS NULL OR m.category = ANY(%L::text[]))', p_categories);
    -- ST-40 (15/12): nhánh GIAO cũng cắt Loại kho, theo mã của dòng đơn (null-inclusive như nhánh tồn). Trước đây người chỉ
    -- được giao FG01 tra ngược theo NPP / chuyến / xe thấy trọn chuyến giao, NPP và sản lượng của mã loại khác.
    v_scope_ship := v_scope_ship || format(
      ' AND NOT EXISTS (SELECT 1 FROM "Material" mc WHERE mc.id = oi.material_id AND mc.category IS NOT NULL AND NOT (mc.category = ANY(%L::text[])))',
      p_categories);
  END IF;

  IF p_kind = 'codes' THEN
    v_codes := p_codes[1:200];
    v_codes_cut := coalesce(array_length(p_codes, 1), 0) > 200;

  ELSIF p_kind IN ('fwd', 'prod') THEN
    -- XUÔI — tổ hợp tiêu chí trên TỒN ('prod' cũ = tập con: chỉ cycle/machine/nmsx/ngày)
    v_where := 'true';
    IF btrim(coalesce(p_pallet, '')) <> '' THEN
      v_where := v_where || format(' AND ie.pallet_code LIKE %L', like_esc(p_pallet) || '%');
    END IF;
    IF btrim(coalesce(p_material, '')) <> '' THEN
      v_where := v_where || format(' AND m.material_code = %L', btrim(p_material));
    END IF;
    IF btrim(coalesce(p_batch, '')) <> '' THEN
      v_where := v_where || format(' AND ie.batch = %L', btrim(p_batch));
    END IF;
    IF btrim(coalesce(p_cycle, '')) <> '' THEN
      v_where := v_where || format(
        ' AND coalesce(nullif(ltrim(split_part(ie.pallet_code, ''_'', 3), ''0''), ''''), ''0'') = %L',
        coalesce(nullif(ltrim(btrim(p_cycle), '0'), ''), '0'));
    END IF;
    IF btrim(coalesce(p_machine, '')) <> '' THEN
      v_where := v_where || format(' AND upper(split_part(ie.pallet_code, ''_'', 4)) = %L', upper(btrim(p_machine)));
    END IF;
    IF btrim(coalesce(p_nmsx, '')) <> '' THEN
      v_where := v_where || format(' AND upper(split_part(ie.pallet_code, ''_'', 6)) = %L', upper(btrim(p_nmsx)));
    END IF;
    -- Ngày SX (ST-22, 14/12): lọc theo CỘT production_date — sự thật duy nhất. Bản cũ (khoảng ≤ 92 ngày) chỉ
    -- dò tiền tố ddmmyy_ của mã tem ⇒ 0 kết quả cho tem V2, hàng không tem và pallet đã sửa NSX.
    -- Khoảng timestamp [from, to+1) ăn index idx_ie_production_date.
    IF p_prod_from IS NOT NULL THEN v_where := v_where || format(' AND ie.production_date >= %L::timestamp', p_prod_from); END IF;
    IF p_prod_to   IS NOT NULL THEN v_where := v_where || format(' AND ie.production_date < %L::timestamp', p_prod_to + 1); END IF;
    IF v_where = 'true' THEN RETURN v_empty; END IF;
    EXECUTE
      'SELECT array_agg(x.code) FROM (
         SELECT DISTINCT ie.pallet_code AS code
           FROM "InventoryEntry" ie
           LEFT JOIN "Material" m ON m.id = ie.material_id
          WHERE ' || v_where || v_scope_stk || '
          LIMIT 5001) x'
      INTO v_codes;
    IF coalesce(array_length(v_codes, 1), 0) > 5000 THEN v_codes := v_codes[1:5000]; v_codes_cut := true; END IF;

  ELSIF p_kind = 'rev' THEN
    -- NGƯỢC — tổ hợp tiêu chí trên đường GIAO (khách/chuyến/xe), Ngày giao đã nằm trong scope
    v_where := 'true';
    IF btrim(coalesce(p_npp, '')) <> '' THEN
      v_where := v_where || format(' AND d.distributor_name ILIKE %L', '%' || like_esc(p_npp) || '%');
    END IF;
    IF btrim(coalesce(p_trip, '')) <> '' THEN
      v_where := v_where || format(' AND g.group_code = %L', btrim(p_trip));
    END IF;
    IF btrim(coalesce(p_plate, '')) <> '' THEN
      v_where := v_where || format(
        ' AND upper(regexp_replace(coalesce(g.license_plate, ''''), ''[^A-Za-z0-9]'', '''', ''g'')) = %L',
        upper(regexp_replace(btrim(p_plate), '[^A-Za-z0-9]', '', 'g')));
    END IF;
    IF v_where = 'true' AND p_ship_from IS NULL AND p_ship_to IS NULL THEN RETURN v_empty; END IF;
    v_rev_where := ' AND ' || v_where;
    EXECUTE
      'SELECT array_agg(x.code) FROM (
         SELECT DISTINCT e.pallet_code AS code
           FROM "OutboundDelivery" d
           JOIN "GroupDeliveryOrder" g ON g.id = d.gdo_id
           JOIN "OutboundItem" oi      ON oi.do_id = d.id
           JOIN "OutboundScanEntry" e  ON e.item_id = oi.id
          WHERE ' || v_where || v_scope_ship || '
          LIMIT 5001) x'
      INTO v_codes;
    IF coalesce(array_length(v_codes, 1), 0) > 5000 THEN v_codes := v_codes[1:5000]; v_codes_cut := true; END IF;

  ELSIF p_kind IN ('npp', 'trip', 'plate') THEN
    v_where := CASE p_kind
      WHEN 'npp'   THEN format('d.distributor_name ILIKE %L', '%' || v_like || '%')
      WHEN 'trip'  THEN format('g.group_code = %L', v_val)
      ELSE format('upper(regexp_replace(coalesce(g.license_plate, %L), %L, %L, %L)) = %L',
                  '', '[^A-Za-z0-9]', '', 'g', upper(regexp_replace(v_val, '[^A-Za-z0-9]', '', 'g')))
    END;
    EXECUTE
      'SELECT array_agg(x.code) FROM (
         SELECT DISTINCT e.pallet_code AS code
         FROM "OutboundDelivery" d
         JOIN "GroupDeliveryOrder" g ON g.id = d.gdo_id
         JOIN "OutboundItem" oi      ON oi.do_id = d.id
         JOIN "OutboundScanEntry" e  ON e.item_id = oi.id
        WHERE ' || v_where || v_scope_ship || '
        LIMIT 5001) x'
      INTO v_codes;
    -- ST-42: trần như kiểu tổ hợp — chạm trần thì báo truncated, không cắt ngầm
    IF coalesce(array_length(v_codes, 1), 0) > 5000 THEN v_codes := v_codes[1:5000]; v_codes_cut := true; END IF;
    v_rev_where := ' AND ' || v_where;
  ELSE
    v_where := CASE p_kind
      WHEN 'pallet'   THEN format('ie.pallet_code LIKE %L', v_like || '%')
      WHEN 'batch'    THEN format('ie.batch = %L', v_val)
      WHEN 'material' THEN format('m.material_code = %L', v_val)
      ELSE NULL END;
    IF v_where IS NULL THEN RETURN v_empty; END IF;
    IF p_prod_from IS NOT NULL THEN v_where := v_where || format(' AND ie.production_date >= %L::timestamp', p_prod_from); END IF;
    IF p_prod_to   IS NOT NULL THEN v_where := v_where || format(' AND ie.production_date < %L::timestamp', p_prod_to + 1); END IF;
    EXECUTE
      'SELECT array_agg(x.code) FROM (
         SELECT DISTINCT ie.pallet_code AS code
         FROM "InventoryEntry" ie
         LEFT JOIN "Material" m ON m.id = ie.material_id
        WHERE ' || v_where || v_scope_stk || '
        LIMIT 5001) x'
      INTO v_codes;
    IF coalesce(array_length(v_codes, 1), 0) > 5000 THEN v_codes := v_codes[1:5000]; v_codes_cut := true; END IF;
  END IF;

  IF v_codes IS NULL OR array_length(v_codes, 1) IS NULL THEN RETURN v_empty; END IF;
  -- ST-20 (14/12): cả HỌ pallet — gốc + mọi con / cháu ".N" (tách, trả lẻ) cùng lô ⇒ truy một tem thấy cả hành trình của lô
  v_codes := pallet_family_codes(v_codes);

  -- 26/10: `returned` = phần NHẬN TRẢ VỀ (sổ inbound_return_scan) của (tem, chuyến).
  -- ST-46 (15/12): phiếu trả mang ship-to (một khách) ⇒ gán vào dòng đầu của (tem, chuyến, ship-to) — trước gán hết vào dòng
  -- đầu của (tem, chuyến) nên pallet chia cho hai NPP cùng chuyến thì phần NPP sau trả bị tính cho NPP đầu (tra ngược NPP sau
  -- thấy 0 trả, NPP đầu "đã giao" bị trừ oan). Phiếu không có ship-to (lập tay / nhiều khách) hoặc ship-to không có trên tem
  -- đó của chuyến ⇒ giữ luật cũ (dòng đầu của tem, chuyến).
  EXECUTE
    'WITH rr AS (
       SELECT rs.source_pallet_code AS pallet_code, r.gdo_id, r.ship_to_code, sum(rs.qty_base) AS qty
         FROM unnest($1::text[]) AS pc(code)
         JOIN inbound_return_scan rs ON rs.source_pallet_code = pc.code
         JOIN inbound_return r       ON r.id = rs.return_id
        WHERE r.gdo_id IS NOT NULL AND NOT rs.surplus   -- 26/10 tối: hàng THỪA không trừ khỏi "đã giao khách"
        GROUP BY 1, 2, 3
     ), s0 AS (
       SELECT e.pallet_code, e.cartons_scanned, e.scanned_at, e.pct_date,
              ie.production_date, ie.expiry_date, ie.batch,
              coalesce(m.material_code, oi.material_code_raw) AS material_code, m.short_name,
              m.base_unit, m.entry_unit, m.units_per_carton,
              g.id AS gdo_id, g.group_code, g.delivery_date, g.license_plate, g.status AS trip_status,
              d.delivery_code, d.distributor_name, d.ship_to_code, w.name AS warehouse_name
         FROM unnest($1::text[]) AS pc(code)
         JOIN "OutboundScanEntry" e  ON e.pallet_code = pc.code
         JOIN "OutboundItem" oi      ON oi.id = e.item_id
         JOIN "OutboundDelivery" d   ON d.id  = oi.do_id
         JOIN "GroupDeliveryOrder" g ON g.id  = d.gdo_id
         LEFT JOIN "InventoryEntry" ie ON ie.id = e.inventory_entry_id
         LEFT JOIN "Material" m        ON m.id  = coalesce(ie.material_id, oi.material_id)
         LEFT JOIN "Warehouse" w       ON w.id  = g.warehouse_id
        WHERE true' || v_scope_ship || v_rev_where || '
     ), rk AS (
       SELECT s0.*,
              row_number() OVER (PARTITION BY s0.pallet_code, s0.gdo_id ORDER BY s0.scanned_at, s0.delivery_code) AS rn_pg,
              row_number() OVER (PARTITION BY s0.pallet_code, s0.gdo_id, s0.ship_to_code ORDER BY s0.scanned_at, s0.delivery_code) AS rn_ps
         FROM s0
     ), s AS (
       SELECT rk.*,
              CASE WHEN rk.rn_ps = 1 AND rk.ship_to_code IS NOT NULL THEN coalesce((SELECT sum(rr.qty) FROM rr
                     WHERE rr.pallet_code = rk.pallet_code AND rr.gdo_id = rk.gdo_id AND rr.ship_to_code = rk.ship_to_code), 0) ELSE 0 END
            + CASE WHEN rk.rn_pg = 1 THEN coalesce((SELECT sum(rr.qty) FROM rr
                     WHERE rr.pallet_code = rk.pallet_code AND rr.gdo_id = rk.gdo_id
                       AND (rr.ship_to_code IS NULL OR NOT EXISTS (
                             SELECT 1 FROM "OutboundScanEntry" e2
                               JOIN "OutboundItem" oi2     ON oi2.id = e2.item_id
                               JOIN "OutboundDelivery" d2  ON d2.id  = oi2.do_id
                              WHERE e2.pallet_code = rr.pallet_code AND d2.gdo_id = rr.gdo_id AND d2.ship_to_code = rr.ship_to_code))), 0)
                   ELSE 0 END AS returned
         FROM rk
     ), t AS (SELECT s.*, row_number() OVER (ORDER BY s.scanned_at DESC NULLS LAST) rn FROM s)
     , u AS (   -- cộng theo từng đơn vị chính (thùng của mã có thùng, đơn vị gốc của mã khác) — không cộng thùng với kg
       SELECT x.unit, bool_or(x.is_entry) AS is_entry, round(sum(x.shipped), 3) AS shipped, round(sum(x.returned), 3) AS returned
         FROM (SELECT CASE WHEN coalesce(s.entry_unit, '''') <> '''' AND s.units_per_carton > 0 THEN upper(btrim(s.entry_unit)) ELSE upper(btrim(coalesce(s.base_unit, ''''))) END AS unit,
                      (coalesce(s.entry_unit, '''') <> '''' AND s.units_per_carton > 0) IS TRUE AS is_entry,
                      qty_entry_decimal(sum(s.cartons_scanned), s.entry_unit, s.units_per_carton) AS shipped,
                      qty_entry_decimal(sum(s.returned), s.entry_unit, s.units_per_carton) AS returned
                 FROM s GROUP BY s.base_unit, s.entry_unit, s.units_per_carton) x
        GROUP BY x.unit)
     SELECT count(*)::int, coalesce(sum(t.cartons_scanned), 0), coalesce(sum(t.returned), 0),
            count(DISTINCT t.distributor_name)::int, count(DISTINCT t.group_code)::int,
            coalesce(jsonb_agg(to_jsonb(t) - ''rn'' - ''gdo_id'' - ''rn_pg'' - ''rn_ps'' ORDER BY t.scanned_at DESC NULLS LAST)
                     FILTER (WHERE t.rn <= $2), ''[]''::jsonb),
            (SELECT coalesce(jsonb_agg(jsonb_build_object(''unit'', u.unit, ''qty'', u.shipped) ORDER BY u.is_entry DESC, u.unit) FILTER (WHERE u.shipped <> 0), ''[]''::jsonb) FROM u),
            (SELECT coalesce(jsonb_agg(jsonb_build_object(''unit'', u.unit, ''qty'', u.returned) ORDER BY u.is_entry DESC, u.unit) FILTER (WHERE u.returned <> 0), ''[]''::jsonb) FROM u)
       FROM t'
    INTO v_nship, v_qship, v_qret, v_ncust, v_ntrip, v_ship, v_uship, v_uret
    USING v_codes, v_lim;

  EXECUTE
    'WITH k AS (
       SELECT ie.pallet_code, ie.cartons_remaining, ie.status, ie.production_date, ie.expiry_date,
              ie.batch, ie.import_date, m.material_code, m.short_name,
              m.base_unit, m.entry_unit, m.units_per_carton,
              w.name AS warehouse_name, l.location_code
         FROM unnest($1::text[]) AS pc(code)
         JOIN "InventoryEntry" ie ON ie.pallet_code = pc.code
         LEFT JOIN "Material" m  ON m.id = ie.material_id
         LEFT JOIN "Warehouse" w ON w.id = ie.warehouse_id
         LEFT JOIN "Location" l  ON l.id = ie.location_id
        WHERE ie.cartons_remaining > 0' || v_scope_stk || '
     ), t AS (SELECT k.*, row_number() OVER (ORDER BY k.pallet_code) rn FROM k)
     , u AS (
       SELECT x.unit, bool_or(x.is_entry) AS is_entry, round(sum(x.qty), 3) AS qty
         FROM (SELECT CASE WHEN coalesce(k.entry_unit, '''') <> '''' AND k.units_per_carton > 0 THEN upper(btrim(k.entry_unit)) ELSE upper(btrim(coalesce(k.base_unit, ''''))) END AS unit,
                      (coalesce(k.entry_unit, '''') <> '''' AND k.units_per_carton > 0) IS TRUE AS is_entry,
                      qty_entry_decimal(sum(k.cartons_remaining), k.entry_unit, k.units_per_carton) AS qty
                 FROM k GROUP BY k.base_unit, k.entry_unit, k.units_per_carton) x
        GROUP BY x.unit)
     SELECT count(*)::int, coalesce(sum(t.cartons_remaining), 0),
            coalesce(jsonb_agg(to_jsonb(t) - ''rn'' ORDER BY t.pallet_code)
                     FILTER (WHERE t.rn <= $2), ''[]''::jsonb),
            (SELECT coalesce(jsonb_agg(jsonb_build_object(''unit'', u.unit, ''qty'', u.qty) ORDER BY u.is_entry DESC, u.unit), ''[]''::jsonb) FROM u)
       FROM t'
    INTO v_nstock, v_qhand, v_stock, v_uhand
    USING v_codes, v_lim;

  RETURN jsonb_build_object(
    'codes', array_length(v_codes, 1), 'shipments', v_ship, 'stock', v_stock,
    'summary', jsonb_build_object(
      'pallets', array_length(v_codes, 1), 'shipments', v_nship, 'stock_rows', v_nstock,
      'customers', v_ncust, 'trips', v_ntrip, 'qty_shipped', v_qship, 'qty_returned', v_qret, 'qty_on_hand', v_qhand,
      'shipped_by_unit', v_uship, 'returned_by_unit', v_uret, 'on_hand_by_unit', v_uhand,
      'truncated', (v_codes_cut OR v_nship > v_lim OR v_nstock > v_lim), 'codes_truncated', v_codes_cut));
END $function$;

REVOKE ALL ON FUNCTION public.lot_trace(text, text, date, date, date, date, text[], text[], integer, text[], text, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lot_trace(text, text, date, date, date, date, text[], text[], integer, text[], text, text, text, text, text, text, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.packing_run_update(p jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE
  r     packing_runs;
  n     packing_runs;
  x     jsonb := coalesce(p->'patch', '{}'::jsonb);
  v_chg text[] := '{}';
  v_pal integer;
  v_dup text[];
BEGIN
  SELECT * INTO r FROM packing_runs WHERE id = (p->>'run_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy trang sổ'; END IF;
  IF r.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:CANCELLED|Trang sổ đã hủy — không sửa được'; END IF;
  n := r;
  IF x ? 'shift'        THEN n.shift := x->>'shift'; END IF;
  IF x ? 'cycle'        THEN n.cycle := x->>'cycle'; END IF;
  IF x ? 'machine_code' THEN n.machine_code := x->>'machine_code'; END IF;
  IF x ? 'start_at'     THEN n.start_at := (x->>'start_at')::timestamptz; END IF;
  IF x ? 'end_at'       THEN n.end_at := (x->>'end_at')::timestamptz; END IF;
  IF x ? 'qty_total'    THEN n.qty_total := (x->>'qty_total')::numeric; END IF;
  IF x ? 'note'         THEN n.note := x->>'note'; END IF;
  IF x ? 'tank_id'      THEN n.tank_id := x->>'tank_id'; END IF;
  IF n.end_at < n.start_at THEN RAISE EXCEPTION 'MESERR:TIME_ORDER|Giờ kết thúc đang TRƯỚC giờ bắt đầu'; END IF;

  IF n.tank_id IS DISTINCT FROM r.tank_id AND EXISTS (SELECT 1 FROM tank_movement WHERE packing_run_id = r.id) THEN
    RAISE EXCEPTION 'MESERR:RUN_TANK_LOCKED|Trang sổ đã khai lượng rút từ bồn — không đổi bồn được';
  END IF;
  -- user chốt 15/08: đã có pallet ghi vào thì chỉ sửa được ghi chú và bồn (bồn khoá riêng ở trên khi đã khai lượng rút). So theo GIÁ TRỊ: gửi nguyên số cũ kèm ghi chú mới vẫn lưu được.
  IF n.shift        IS DISTINCT FROM r.shift        THEN v_chg := v_chg || 'Ca sản xuất'::text; END IF;
  IF n.cycle        IS DISTINCT FROM r.cycle        THEN v_chg := v_chg || 'Chu kỳ'::text; END IF;
  IF n.machine_code IS DISTINCT FROM r.machine_code THEN v_chg := v_chg || 'Máy'::text; END IF;
  IF n.start_at     IS DISTINCT FROM r.start_at     THEN v_chg := v_chg || 'Giờ bắt đầu'::text; END IF;
  IF n.end_at       IS DISTINCT FROM r.end_at       THEN v_chg := v_chg || 'Giờ kết thúc'::text; END IF;
  IF coalesce(n.qty_total, 0) <> coalesce(r.qty_total, 0) THEN v_chg := v_chg || 'Tổng sản lượng'::text; END IF;
  IF cardinality(v_chg) > 0 THEN
    SELECT count(*) INTO v_pal FROM packing_logs WHERE run_id = r.id AND status <> 'CANCELLED';
    IF v_pal > 0 THEN
      RAISE EXCEPTION 'MESERR:RUN_LOCKED_HAS_PALLETS|Không sửa được % — trang sổ đã có % pallet quét vào. Muốn sửa thì phải hủy hết pallet đã quét trước.', array_to_string(v_chg, ' · '), v_pal;
    END IF;
  END IF;
  -- trang đang mở đổi sang máy khác: cùng luật với mở trang — một máy không có hai trang MỞ chung mã
  IF r.status = 'OPEN' AND n.machine_code IS DISTINCT FROM r.machine_code THEN
    PERFORM pg_advisory_xact_lock(hashtext('packing_open|' || r.warehouse_id || '|' || n.machine_code));
    SELECT array_agg(DISTINCT c) INTO v_dup FROM packing_runs o, unnest(o.material_codes) c
     WHERE o.status = 'OPEN' AND o.id <> r.id AND o.warehouse_id = r.warehouse_id AND o.machine_code = n.machine_code AND c = ANY(r.material_codes);
    IF v_dup IS NOT NULL THEN RAISE EXCEPTION 'MESERR:RUN_DUP|Mã % đang có trang sổ MỞ trên máy % — dùng trang đó hoặc bấm Giờ kết thúc trước', array_to_string(v_dup, ', '), n.machine_code; END IF;
  END IF;
  UPDATE packing_runs SET shift = n.shift, cycle = n.cycle, machine_code = n.machine_code, start_at = n.start_at, end_at = n.end_at, qty_total = n.qty_total,
         note = n.note, tank_id = n.tank_id, updated_at = now() WHERE id = r.id RETURNING * INTO n;
  RETURN to_jsonb(n);
END $function$;

COMMIT;

NOTIFY pgrst, 'reload schema';
