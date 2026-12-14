-- ST-20 (14/12, rà Gemini): chuỗi truy xuất đứt với pallet con ".N" (Tách pallet, nhận hàng lẻ trả về — utils/palletChild.ts).
-- Tem con khác mã tem gốc ở đúng một đoạn (V1: đoạn STT "901.1"; V2: đuôi mã lô "LOT.1") nên lot_trace (kể cả hồ sơ điều tra
-- theo thùng, kiểu 'codes') và mes_genealogy so mã CHÍNH XÁC: truy tem gốc không thấy chuyến giao của tem con, truy tem con
-- không thấy lịch sử nhập / mẻ của tem gốc.
-- Sửa: pallet_root (bỏ đuôi ".N") + pallet_family_codes (gốc + mọi tem mang tiền tố "<gốc>." trong tồn, quét bằng khoảng
-- byte [p, p với '.'→'/') ăn index idx_inventory_pallet_prefix). lot_trace mở rộng tập tem thành cả họ; mes_genealogy tìm
-- theo cả họ. Luật bóc mã khớp utils/palletChild.ts (childBaseOf / childCodeOf) — sửa một bên phải sửa bên kia.
BEGIN;

CREATE OR REPLACE FUNCTION public.pallet_root(p_code text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE a text[];
BEGIN
  IF p_code IS NULL THEN RETURN NULL; END IF;
  IF position(';' IN p_code) > 0 THEN
    a := string_to_array(p_code, ';');
    IF array_length(a, 1) >= 3 AND a[3] <> '' THEN a[3] := split_part(a[3], '.', 1); RETURN array_to_string(a, ';'); END IF;
    RETURN p_code;
  END IF;
  a := string_to_array(p_code, '_');
  IF array_length(a, 1) >= 6 THEN a[5] := split_part(a[5], '.', 1); RETURN array_to_string(a, '_'); END IF;
  RETURN p_code;
END $f$;

-- Tiền tố chung của mọi tem con / cháu của một tem GỐC (kết thúc bằng '.'); NULL nếu mã không đúng định dạng tem
CREATE OR REPLACE FUNCTION public.pallet_child_prefix(p_root text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE a text[];
BEGIN
  IF p_root IS NULL THEN RETURN NULL; END IF;
  IF position(';' IN p_root) > 0 THEN
    a := string_to_array(p_root, ';');
    IF array_length(a, 1) >= 3 AND a[3] <> '' THEN RETURN a[1] || ';' || a[2] || ';' || a[3] || '.'; END IF;
    RETURN NULL;
  END IF;
  a := string_to_array(p_root, '_');
  IF array_length(a, 1) >= 6 THEN RETURN array_to_string(a[1:5], '_') || '.'; END IF;
  RETURN NULL;
END $f$;

CREATE OR REPLACE FUNCTION public.pallet_family_codes(p_codes text[]) RETURNS text[] LANGUAGE sql STABLE AS $f$
  WITH r AS (
    SELECT DISTINCT public.pallet_root(c) AS root FROM unnest(p_codes) AS c WHERE c IS NOT NULL AND c <> ''
  ), p AS (
    SELECT root, public.pallet_child_prefix(root) AS pre FROM r
  )
  SELECT coalesce(array_agg(DISTINCT x), p_codes) FROM (
    SELECT unnest(p_codes) AS x
    UNION SELECT root FROM r
    UNION SELECT ie.pallet_code FROM p JOIN public."InventoryEntry" ie
      ON p.pre IS NOT NULL
     AND ie.pallet_code ~>=~ p.pre
     AND ie.pallet_code ~<~ (left(p.pre, -1) || '/')
  ) s WHERE x IS NOT NULL
$f$;

REVOKE ALL ON FUNCTION public.pallet_root(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pallet_child_prefix(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pallet_family_codes(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pallet_root(text), public.pallet_child_prefix(text), public.pallet_family_codes(text[]) TO service_role;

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
  v_pref   text;
  v_scope_ship text := '';
  v_scope_stk  text := '';
  v_codes_cut  boolean := false;   -- ST-21: tập tem chạm trần ⇒ báo truncated, không cắt ngầm
  v_empty  jsonb := jsonb_build_object('codes', 0, 'shipments', '[]'::jsonb, 'stock', '[]'::jsonb,
                                       'summary', jsonb_build_object('pallets', 0, 'shipments', 0,
                                       'stock_rows', 0, 'customers', 0, 'trips', 0,
                                       'qty_shipped', 0, 'qty_returned', 0, 'qty_on_hand', 0, 'truncated', false));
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
      'SELECT array_agg(DISTINCT e.pallet_code)
         FROM "OutboundDelivery" d
         JOIN "GroupDeliveryOrder" g ON g.id = d.gdo_id
         JOIN "OutboundItem" oi      ON oi.do_id = d.id
         JOIN "OutboundScanEntry" e  ON e.item_id = oi.id
        WHERE ' || v_where || v_scope_ship
      INTO v_codes;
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
      'SELECT array_agg(DISTINCT ie.pallet_code)
         FROM "InventoryEntry" ie
         LEFT JOIN "Material" m ON m.id = ie.material_id
        WHERE ' || v_where || v_scope_stk
      INTO v_codes;
  END IF;

  IF v_codes IS NULL OR array_length(v_codes, 1) IS NULL THEN RETURN v_empty; END IF;
  -- ST-20 (14/12): cả HỌ pallet — gốc + mọi con / cháu ".N" (tách, trả lẻ) cùng lô ⇒ truy một tem thấy cả hành trình của lô
  v_codes := pallet_family_codes(v_codes);

  -- 26/10: `returned` = phần NHẬN TRẢ VỀ (sổ inbound_return_scan) của (tem, chuyến) — gán vào DÒNG ĐẦU của cặp đó
  EXECUTE
    'WITH rr AS (
       SELECT rs.source_pallet_code AS pallet_code, r.gdo_id, sum(rs.qty_base) AS qty
         FROM unnest($1::text[]) AS pc(code)
         JOIN inbound_return_scan rs ON rs.source_pallet_code = pc.code
         JOIN inbound_return r       ON r.id = rs.return_id
        WHERE r.gdo_id IS NOT NULL AND NOT rs.surplus   -- 26/10 tối: hàng THỪA không trừ khỏi "đã giao khách"
        GROUP BY 1, 2
     ), s0 AS (
       SELECT e.pallet_code, e.cartons_scanned, e.scanned_at, e.pct_date,
              ie.production_date, ie.expiry_date, ie.batch,
              coalesce(m.material_code, oi.material_code_raw) AS material_code, m.short_name,
              g.id AS gdo_id, g.group_code, g.delivery_date, g.license_plate, g.status AS trip_status,
              d.delivery_code, d.distributor_name, w.name AS warehouse_name
         FROM unnest($1::text[]) AS pc(code)
         JOIN "OutboundScanEntry" e  ON e.pallet_code = pc.code
         JOIN "OutboundItem" oi      ON oi.id = e.item_id
         JOIN "OutboundDelivery" d   ON d.id  = oi.do_id
         JOIN "GroupDeliveryOrder" g ON g.id  = d.gdo_id
         LEFT JOIN "InventoryEntry" ie ON ie.id = e.inventory_entry_id
         LEFT JOIN "Material" m        ON m.id  = coalesce(ie.material_id, oi.material_id)
         LEFT JOIN "Warehouse" w       ON w.id  = g.warehouse_id
        WHERE true' || v_scope_ship || '
     ), s AS (
       SELECT s0.*,
              CASE WHEN row_number() OVER (PARTITION BY s0.pallet_code, s0.gdo_id ORDER BY s0.scanned_at, s0.delivery_code) = 1
                   THEN coalesce(rr.qty, 0) ELSE 0 END AS returned
         FROM s0 LEFT JOIN rr ON rr.pallet_code = s0.pallet_code AND rr.gdo_id = s0.gdo_id
     ), t AS (SELECT s.*, row_number() OVER (ORDER BY s.scanned_at DESC NULLS LAST) rn FROM s)
     SELECT count(*)::int, coalesce(sum(t.cartons_scanned), 0), coalesce(sum(t.returned), 0),
            count(DISTINCT t.distributor_name)::int, count(DISTINCT t.group_code)::int,
            coalesce(jsonb_agg(to_jsonb(t) - ''rn'' - ''gdo_id'' ORDER BY t.scanned_at DESC NULLS LAST)
                     FILTER (WHERE t.rn <= $2), ''[]''::jsonb)
       FROM t'
    INTO v_nship, v_qship, v_qret, v_ncust, v_ntrip, v_ship
    USING v_codes, v_lim;

  EXECUTE
    'WITH k AS (
       SELECT ie.pallet_code, ie.cartons_remaining, ie.status, ie.production_date, ie.expiry_date,
              ie.batch, ie.import_date, m.material_code, m.short_name,
              w.name AS warehouse_name, l.location_code
         FROM unnest($1::text[]) AS pc(code)
         JOIN "InventoryEntry" ie ON ie.pallet_code = pc.code
         LEFT JOIN "Material" m  ON m.id = ie.material_id
         LEFT JOIN "Warehouse" w ON w.id = ie.warehouse_id
         LEFT JOIN "Location" l  ON l.id = ie.location_id
        WHERE ie.cartons_remaining > 0' || v_scope_stk || '
     ), t AS (SELECT k.*, row_number() OVER (ORDER BY k.pallet_code) rn FROM k)
     SELECT count(*)::int, coalesce(sum(t.cartons_remaining), 0),
            coalesce(jsonb_agg(to_jsonb(t) - ''rn'' ORDER BY t.pallet_code)
                     FILTER (WHERE t.rn <= $2), ''[]''::jsonb)
       FROM t'
    INTO v_nstock, v_qhand, v_stock
    USING v_codes, v_lim;

  RETURN jsonb_build_object(
    'codes', array_length(v_codes, 1), 'shipments', v_ship, 'stock', v_stock,
    'summary', jsonb_build_object(
      'pallets', array_length(v_codes, 1), 'shipments', v_nship, 'stock_rows', v_nstock,
      'customers', v_ncust, 'trips', v_ntrip, 'qty_shipped', v_qship, 'qty_returned', v_qret, 'qty_on_hand', v_qhand,
      'truncated', (v_codes_cut OR v_nship > v_lim OR v_nstock > v_lim), 'codes_truncated', v_codes_cut));
END $function$;

CREATE OR REPLACE FUNCTION public.mes_genealogy(p_kind text, p_value text, p_wh_ids text[] DEFAULT NULL::text[], p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_val  text := btrim(coalesce(p_value, ''));
  v_lim  int  := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_ids  text[];
  v_out  jsonb;
BEGIN
  IF v_val = '' THEN RETURN jsonb_build_object('batches', '[]'::jsonb); END IF;
  IF p_kind = 'BATCH' THEN
    SELECT array_agg(id) INTO v_ids FROM production_batch WHERE upper(batch_code) = upper(v_val);
  ELSIF p_kind = 'RM_PALLET' THEN
    SELECT array_agg(DISTINCT batch_id) INTO v_ids FROM batch_consumption WHERE pallet_code = ANY(pallet_family_codes(ARRAY[v_val])) AND reversed_at IS NULL;   -- họ pallet (ST-20)
  ELSIF p_kind = 'FG_PALLET' THEN
    -- lượng rút THUẦN của (trang, mẻ) > 0 mới nối — sửa lượng rút về 0 thì mẻ đó rời khỏi gia phả của trang
    SELECT array_agg(DISTINCT d.batch_id) INTO v_ids
      FROM (SELECT mv.batch_id FROM packing_logs pl JOIN tank_movement mv ON mv.packing_run_id = pl.run_id AND mv.kind = 'DRAW'
             WHERE pl.pallet_code = ANY(pallet_family_codes(ARRAY[v_val])) AND pl.status <> 'CANCELLED'   -- họ pallet (ST-20)
             GROUP BY mv.packing_run_id, mv.batch_id HAVING sum(mv.qty) < 0) d;
  ELSE
    RAISE EXCEPTION 'MESERR:KIND|Cách tra không hợp lệ';
  END IF;
  -- 29/11: một mẻ có thể gồm phiếu Base + phiếu Dịch ⇒ tra ra phiếu nào cũng trả cả hai
  SELECT array_agg(DISTINCT s.i) INTO v_ids FROM (
    SELECT unnest(coalesce(v_ids, '{}'::text[])) AS i
    UNION SELECT c.id FROM production_batch c WHERE c.parent_batch_id = ANY(coalesce(v_ids, '{}'::text[]))
    UNION SELECT c.parent_batch_id FROM production_batch c WHERE c.id = ANY(coalesce(v_ids, '{}'::text[])) AND c.parent_batch_id IS NOT NULL) s;
  SELECT COALESCE(jsonb_agg(x ORDER BY x->>'prod_date' DESC, x->>'batch_code'), '[]'::jsonb) INTO v_out FROM (
    SELECT jsonb_build_object(
      'id', b.id, 'batch_code', b.batch_code, 'warehouse_id', b.warehouse_id, 'warehouse_name', w.name,
      'prod_date', b.prod_date, 'machine_code', b.machine_code, 'shift', b.shift, 'status', b.status, 'qa_status', b.qa_status,
      'material_code', m.material_code, 'material_name', m.short_name, 'base_unit', m.base_unit,
      'part', b.part, 'parent_batch_id', b.parent_batch_id, 'route_name', b.route_name,
      'tank_path', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', q.kind, 'tank_code', q.tank_code, 'from_tank_code', q.from_code, 'step', q.step,
                 'qty', q.qty, 'machine_code', q.machine_code, 'off_route', q.off_route, 'at', q.at) ORDER BY q.at), '[]'::jsonb)
          FROM (SELECT mv.kind, tk.code AS tank_code, fk.code AS from_code, mes_route_node(b.route_graph, tl.node_id)->>'name' AS step,
                       sum(mv.qty) AS qty, max(mv.machine_code) AS machine_code, bool_or(mv.off_route) AS off_route, min(mv.created_at) AS at
                  FROM tank_movement mv JOIN production_tank tk ON tk.id = mv.tank_id
                  LEFT JOIN production_tank fk ON fk.id = mv.ref_tank_id
                  LEFT JOIN tank_lot tl ON tl.id = mv.tank_lot_id
                 WHERE mv.batch_id = b.id AND mv.kind IN ('FILL', 'TRANSFER_IN')
                 GROUP BY mv.kind, tk.code, fk.code, tl.node_id, date_trunc('second', mv.created_at)) q),
      'materials', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'pallet_code', c.pallet_code, 'material_code', cm.material_code, 'material_name', cm.short_name,
                 'base_unit', cm.base_unit, 'production_date', c.production_date, 'batch_lot', c.batch_lot,
                 'ncc_name', n.name, 'qty', c.qty, 'source', c.source, 'at', c.created_at)
               ORDER BY cm.material_code, c.created_at), '[]'::jsonb)
          FROM batch_consumption c
          JOIN "Material" cm ON cm.id = c.material_id
          LEFT JOIN "TransportCompany" n ON n.id = c.ncc_id   -- NCC dùng chung bảng ĐVVT / NCC
         WHERE c.batch_id = b.id AND c.reversed_at IS NULL),
      'runs', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'run_id', r.id, 'run_date', r.run_date, 'machine_code', r.machine_code, 'material_codes', r.material_codes,
                 'warehouse_id', r.warehouse_id, 'tank_code', tk.code, 'qty', d.qty,
                 'pallets', (SELECT COALESCE(jsonb_agg(pl.pallet_code ORDER BY pl.open_scan_at), '[]'::jsonb)
                               FROM packing_logs pl WHERE pl.run_id = r.id AND pl.status <> 'CANCELLED'))
               ORDER BY r.run_date, r.start_at), '[]'::jsonb)
          FROM (SELECT mv.packing_run_id, mv.tank_id, -sum(mv.qty) AS qty FROM tank_movement mv
                 WHERE mv.batch_id = b.id AND mv.kind = 'DRAW' AND mv.packing_run_id IS NOT NULL
                 GROUP BY mv.packing_run_id, mv.tank_id HAVING sum(mv.qty) < 0) d
          JOIN packing_runs r ON r.id = d.packing_run_id AND r.status <> 'CANCELLED'   -- 25/11: trang đã hủy không thuộc gia phả
          LEFT JOIN production_tank tk ON tk.id = d.tank_id)
    ) AS x
    FROM production_batch b
    JOIN "Warehouse" w ON w.id = b.warehouse_id
    JOIN "Material" m ON m.id = b.material_id
   WHERE b.id = ANY(coalesce(v_ids, ARRAY[]::text[]))
     AND (p_wh_ids IS NULL OR b.warehouse_id = ANY(p_wh_ids))
   LIMIT v_lim
  ) s;
  RETURN jsonb_build_object('batches', v_out);
END $function$;

COMMIT;
NOTIFY pgrst, 'reload schema';
