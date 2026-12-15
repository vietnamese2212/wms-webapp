-- 15/12/2026 — rà Gemini ST-46 (3): lot_trace (Truy xuất lô) — phần NHẬN TRẢ VỀ theo khách.
--   Pallet nhặt lẻ chia cho hai NPP trên CÙNG một chuyến: phiếu trả của NPP sau bị gán vào dòng giao của NPP đầu
--   (row_number theo (tem, chuyến)). Nay phiếu trả có ship-to thì gán vào dòng đầu của (tem, chuyến, ship-to); phiếu không
--   có ship-to (lập tay / nhiều khách) giữ luật cũ. Kết quả JSON từng dòng giao có thêm `ship_to_code`.
-- Thân hàm lấy từ định nghĩa đang chạy (staging = DB tại máy, so 15/12 sau 20261215k), chỉ đổi khối trên. Chữ ký giữ nguyên.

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
  v_pref   text;
  v_scope_ship text := '';
  v_scope_stk  text := '';
  v_rev_where  text := '';   -- ST-41: chiều NGƯỢC giữ điều kiện giao (khách / chuyến / xe) cho cả bảng giao ở pha (b)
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
     SELECT count(*)::int, coalesce(sum(t.cartons_scanned), 0), coalesce(sum(t.returned), 0),
            count(DISTINCT t.distributor_name)::int, count(DISTINCT t.group_code)::int,
            coalesce(jsonb_agg(to_jsonb(t) - ''rn'' - ''gdo_id'' - ''rn_pg'' - ''rn_ps'' ORDER BY t.scanned_at DESC NULLS LAST)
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

REVOKE ALL ON FUNCTION public.lot_trace(text, text, date, date, date, date, text[], text[], integer, text[], text, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lot_trace(text, text, date, date, date, date, text[], text[], integer, text[], text, text, text, text, text, text, text, text, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
