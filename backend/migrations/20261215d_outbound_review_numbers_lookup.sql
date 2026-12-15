-- 15/12/2026 (d) — Xuất kho, phần còn lại của đợt rà Gemini 10/12 (nhóm số liệu & gom request).
-- Áp sau 20261215c. Chạy lại được nhiều lần.

-- ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- OUT-N3: gỡ chuyến / DO có hàng đã quét hoặc đã soạn nhặt lẻ. Bản cũ trả tồn TỪNG dòng quét qua từng lời gọi rồi mới xoá dòng hàng
-- (FK cascade xoá dòng quét): hàm bị cắt giờ giữa chừng thì dòng quét còn nguyên, bấm lại là trả tồn LẦN HAI. Nay một giao dịch:
-- xoá dòng quét + trả tồn + hạ số đã quét của dòng hàng — cùng xong hoặc cùng không. Công thức trả = utils/scanRelease.ts.
BEGIN;
CREATE OR REPLACE FUNCTION public.outbound_release_scans(p_item_ids text[], p_now text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  s record;
  r jsonb;
  v_n int := 0;
  v_clamped text[] := ARRAY[]::text[];
BEGIN
  -- khoá dòng hàng trước (theo id) rồi mới tới tồn (theo id pallet): hai lượt gỡ song song không khoá chéo nhau
  PERFORM 1 FROM "OutboundItem" WHERE id = ANY (p_item_ids) ORDER BY id FOR UPDATE;
  FOR s IN
    WITH gone AS (
      DELETE FROM "OutboundScanEntry" WHERE item_id = ANY (p_item_ids)
      RETURNING inventory_entry_id, cartons_scanned, is_loose_picking, loose_confirmed
    )
    SELECT inventory_entry_id,
           SUM(CASE WHEN is_loose_picking AND NOT COALESCE(loose_confirmed, false) THEN 0 ELSE cartons_scanned END) AS d_rem,
           SUM(CASE WHEN is_loose_picking AND NOT COALESCE(loose_confirmed, false) THEN cartons_scanned ELSE 0 END) AS d_res,
           count(*) AS n
    FROM gone GROUP BY inventory_entry_id ORDER BY inventory_entry_id
  LOOP
    v_n := v_n + s.n;
    CONTINUE WHEN s.inventory_entry_id IS NULL;
    r := outbound_adjust_entry(s.inventory_entry_id, s.d_rem, -s.d_res, p_now);
    IF COALESCE((r->>'clamped')::boolean, false) THEN v_clamped := v_clamped || s.inventory_entry_id; END IF;
  END LOOP;
  IF v_n > 0 THEN
    UPDATE "OutboundItem" i SET cartons_scanned = 0, status = CASE WHEN i.status = 'CANCELLED' THEN i.status ELSE 'PENDING' END,
           updated_at = p_now::timestamp
     WHERE i.id = ANY (p_item_ids) AND i.cartons_scanned <> 0;
  END IF;
  RETURN jsonb_build_object('released', v_n, 'clamped', to_jsonb(v_clamped));
END $function$;
REVOKE ALL ON FUNCTION public.outbound_release_scans(text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_release_scans(text[], text) TO service_role;

-- ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- OUT-14 (6): "DO này đã nằm trên chuyến nào" — delivery_code chứa MỘT hoặc NHIỀU mã DO cách nhau dấu phẩy. Năm chỗ trong backend cùng
-- tự viết `delivery_code ILIKE %DO%` × 40 DO một lượt ⇒ mỗi lượt đọc hết bảng. Nay một hàm, có chỉ mục theo từng mã DO.
CREATE OR REPLACE FUNCTION public.do_tokens(p text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT regexp_split_to_array(btrim(COALESCE(p, '')), '\s*,\s*')
$function$;
REVOKE ALL ON FUNCTION public.do_tokens(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.do_tokens(text) TO service_role;
CREATE INDEX IF NOT EXISTS idx_outbound_delivery_do_tokens ON public."OutboundDelivery" USING gin (public.do_tokens(delivery_code));

CREATE OR REPLACE FUNCTION public.outbound_deliveries_by_do(p_dos text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('do_id', d.id, 'gdo_id', d.gdo_id, 'delivery_code', d.delivery_code,
                                                 'group_code', g.group_code, 'status', g.status) ORDER BY d.id), '[]'::jsonb)
    FROM "OutboundDelivery" d
    JOIN "GroupDeliveryOrder" g ON g.id = d.gdo_id
    WHERE public.do_tokens(d.delivery_code) && p_dos
  );
END $function$;
REVOKE ALL ON FUNCTION public.outbound_deliveries_by_do(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_deliveries_by_do(text[]) TO service_role;

-- OUT-14 (4): đối soát SAP hỏi "dòng hàng nào tham chiếu OD này" MỘT request cho MỖI OD, nối tiếp. Nay hỏi theo lô, dùng chỉ mục GIN sẵn có.
CREATE OR REPLACE FUNCTION public.outbound_items_by_ods(p_ods text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', i.id, 'do_id', i.do_id, 'material_id', i.material_id, 'material_code_raw', i.material_code_raw,
        'cartons_ordered', i.cartons_ordered, 'cartons_scanned', i.cartons_scanned, 'loose_picking', i.loose_picking,
        'batch_required', i.batch_required, 'date_required', i.date_required, 'header_text', i.header_text, 'od_refs', i.od_refs)
        ORDER BY i.id), '[]'::jsonb)
    FROM "OutboundItem" i
    WHERE i.id IN (
      SELECT x.id FROM unnest(p_ods) AS o(od)
      CROSS JOIN LATERAL (SELECT i2.id FROM "OutboundItem" i2
                           WHERE i2.od_refs @> jsonb_build_array(jsonb_build_object('od_number', o.od))) x)
  );
END $function$;
REVOKE ALL ON FUNCTION public.outbound_items_by_ods(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_items_by_ods(text[]) TO service_role;

-- OUT-14 (3): ô tìm của danh sách Xuất (mã / tên hàng · NPP · tem pallet). Bản cũ kéo MỌI dòng hàng của tối đa 300 mã về máy chủ rồi mới
-- đếm "quá chung", lấy NPP / tem tối đa 500 dòng bất kỳ ⇒ khách lớn (> 500 đơn) tìm ra thiếu chuyến mà không báo. Nay cắt theo kho và
-- khoảng ngày đang xem ngay trong DB.
CREATE OR REPLACE FUNCTION public.outbound_search_gdo_ids(p_term text, p_warehouse_ids text[] DEFAULT NULL::text[], p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_pallet_only boolean DEFAULT false, p_limit integer DEFAULT 5000)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_like text := '%' || public.like_esc(p_term) || '%';
  v_npp  text[];
  v_mat  text[];
  v_pal  text[];
  v_ids  text[];
BEGIN
  IF COALESCE(btrim(p_term), '') = '' THEN RETURN jsonb_build_object('ids', '[]'::jsonb, 'too_many', false); END IF;
  -- Ba câu RIÊNG, không gộp UNION … LIMIT: có LIMIT ở ngoài thì Postgres chọn đường "ra dòng đầu thật nhanh" (nested loop) ⇒ từ khoá một
  -- ký tự chạy 12 giây; tách ra thì cả ba chưa tới 0,3 giây trên 175 nghìn dòng quét.
  IF NOT p_pallet_only THEN
    SELECT array_agg(DISTINCT d.gdo_id) INTO v_npp
    FROM "GroupDeliveryOrder" g JOIN "OutboundDelivery" d ON d.gdo_id = g.id
    WHERE d.distributor_name ILIKE v_like
      AND (p_warehouse_ids IS NULL OR g.warehouse_id = ANY (p_warehouse_ids))
      AND (p_date_from IS NULL OR g.delivery_date >= p_date_from)
      AND (p_date_to   IS NULL OR g.delivery_date <= p_date_to);
    SELECT array_agg(DISTINCT d.gdo_id) INTO v_mat
    FROM "GroupDeliveryOrder" g JOIN "OutboundDelivery" d ON d.gdo_id = g.id JOIN "OutboundItem" i ON i.do_id = d.id
    JOIN "Material" m ON m.id = i.material_id
    WHERE (m.material_code ILIKE v_like OR m.short_name ILIKE v_like)
      AND (p_warehouse_ids IS NULL OR g.warehouse_id = ANY (p_warehouse_ids))
      AND (p_date_from IS NULL OR g.delivery_date >= p_date_from)
      AND (p_date_to   IS NULL OR g.delivery_date <= p_date_to);
  END IF;
  SELECT array_agg(DISTINCT d.gdo_id) INTO v_pal
  FROM "OutboundScanEntry" s JOIN "OutboundItem" i ON i.id = s.item_id JOIN "OutboundDelivery" d ON d.id = i.do_id
  JOIN "GroupDeliveryOrder" g ON g.id = d.gdo_id
  WHERE s.pallet_code ILIKE v_like
    AND (p_warehouse_ids IS NULL OR g.warehouse_id = ANY (p_warehouse_ids))
    AND (p_date_from IS NULL OR g.delivery_date >= p_date_from)
    AND (p_date_to   IS NULL OR g.delivery_date <= p_date_to);
  SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(v_npp || v_mat || v_pal) AS x;
  RETURN jsonb_build_object('ids', COALESCE(to_jsonb(v_ids[1:GREATEST(p_limit, 1)]), '[]'::jsonb),
                            'too_many', COALESCE(cardinality(v_ids), 0) > GREATEST(p_limit, 1));
END $function$;
REVOKE ALL ON FUNCTION public.outbound_search_gdo_ids(text, text[], date, date, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_search_gdo_ids(text, text[], date, date, boolean, integer) TO service_role;

-- ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- OUT-21 (1): ô "Thiếu hàng" của màn Tổng quan / Chuẩn bị xuất. Tồn phải TRỪ phần đang giữ cho nhặt lẻ (số đã soạn đã bị trừ khỏi nhu cầu
-- ⇒ không trừ ở tồn là đếm cùng một thùng hai lần, báo đủ hàng khi thật ra thiếu). Chuyến đã bị bỏ khỏi kế hoạch không còn là nhu cầu.
CREATE OR REPLACE FUNCTION public.outbound_shortage_stats(p_warehouse_id text, p_date date)
 RETURNS TABLE(material_id text, demand numeric, available numeric, planned_remaining numeric)
 LANGUAGE sql
 STABLE
AS $function$
WITH demand AS (
  SELECT oi.material_id,
         SUM(GREATEST(COALESCE(oi.cartons_ordered, 0) - COALESCE(oi.cartons_scanned, 0), 0)) AS demand
  FROM "OutboundItem" oi
  JOIN "OutboundDelivery" od ON od.id = oi.do_id
  JOIN "GroupDeliveryOrder" g ON g.id = od.gdo_id
  WHERE g.warehouse_id = p_warehouse_id
    AND g.delivery_date = p_date
    AND g.status <> 'CANCELLED'
    AND NOT COALESCE(g.plan_dropped, false)
    AND oi.material_id IS NOT NULL
  GROUP BY oi.material_id
),
avail AS (
  SELECT ie.material_id, SUM(GREATEST(0, ie.cartons_remaining - COALESCE(ie.cartons_reserved, 0))) AS available
  FROM "InventoryEntry" ie
  LEFT JOIN "Location" l ON l.id = ie.location_id
  WHERE COALESCE(l.warehouse_id, ie.warehouse_id::text) = p_warehouse_id
    AND ie.status IN ('IN_STOCK', 'PARTIAL', 'LOOSE_PICKING')
    AND ie.cartons_remaining > 0
    AND NOT public.qa_is_hold(ie.qa_status_id)
    AND ie.material_id IN (SELECT d.material_id FROM demand d)
  GROUP BY ie.material_id
),
plan AS (
  SELECT ipl.material_id, ipl.tms_order_id, SUM(COALESCE(ipl.planned_boxes, 0)) AS planned
  FROM inbound_plan_lines ipl
  WHERE ipl.warehouse_id = p_warehouse_id
    AND ipl.status = 'ACTIVE'
    AND ipl.date >= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
    AND ipl.date <= p_date
    AND ipl.material_id IN (SELECT d.material_id FROM demand d)
  GROUP BY ipl.material_id, ipl.tms_order_id
),
received AS (
  SELECT COALESCE(pi.tms_order_id, gr.tms_order_id) AS tms_order_id, pi.material_id,
         SUM(COALESCE(ie.cartons_imported, 0)) AS received
  FROM "ProductionImport" pi
  LEFT JOIN gate_registrations gr ON gr.id = pi.gate_registration_id
  JOIN "InventoryEntry" ie ON ie.import_order_id = pi.id
  WHERE COALESCE(pi.tms_order_id, gr.tms_order_id) IN (SELECT p.tms_order_id FROM plan p WHERE p.tms_order_id IS NOT NULL)
  GROUP BY 1, 2
),
plan_net AS (
  SELECT p.material_id, SUM(GREATEST(p.planned - COALESCE(r.received, 0), 0)) AS planned_remaining
  FROM plan p
  LEFT JOIN received r ON r.tms_order_id = p.tms_order_id AND r.material_id = p.material_id
  GROUP BY p.material_id
)
SELECT d.material_id, d.demand,
       COALESCE(a.available, 0)          AS available,
       COALESCE(pn.planned_remaining, 0) AS planned_remaining
FROM demand d
LEFT JOIN avail a     ON a.material_id = d.material_id
LEFT JOIN plan_net pn ON pn.material_id = d.material_id
WHERE d.demand > 0
$function$;

-- ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- OUT-21 (2): màn đặt mức %Date không liệt kê dòng của chuyến đã bị bỏ khỏi kế hoạch.
CREATE OR REPLACE FUNCTION public.outbound_date_rule_lines(p_from date, p_to date, p_scope_wh text[] DEFAULT NULL::text[], p_warehouse_id text DEFAULT NULL::text, p_categories text[] DEFAULT NULL::text[], p_state text DEFAULT 'ALL'::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0, p_source text[] DEFAULT NULL::text[], p_mat_categories text[] DEFAULT NULL::text[], p_kinds text[] DEFAULT NULL::text[], p_shiptos text[] DEFAULT NULL::text[], p_channels text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_like text := CASE WHEN coalesce(p_search, '') = '' THEN NULL
                      ELSE '%' || public.like_esc(lower(p_search)) || '%' END;
  v_src  text[] := CASE WHEN p_source IS NULL OR cardinality(p_source) = 0 THEN NULL ELSE p_source END;
  v_mcat text[] := CASE WHEN p_mat_categories IS NULL OR cardinality(p_mat_categories) = 0 THEN NULL ELSE p_mat_categories END;
  v_kind text[] := CASE WHEN p_kinds IS NULL OR cardinality(p_kinds) = 0 THEN NULL ELSE p_kinds END;
  v_chan text[] := CASE WHEN p_channels IS NULL OR cardinality(p_channels) = 0 THEN NULL ELSE p_channels END;
  v_expl boolean := coalesce(
    (SELECT s.value #>> '{}' FROM public."SystemSetting" s WHERE s.key = 'label_format') = 'semicolon',
    false);
  v_rows  jsonb;
  v_total bigint;
  v_sum   jsonb;
BEGIN
  WITH base AS (
    SELECT
      i.id                                   AS item_id,
      g.id                                   AS gdo_id,
      g.group_code, g.license_plate, g.delivery_date, g.status AS gdo_status,
      g.warehouse_id, w.name                 AS warehouse_name,
      g.warehouse_type,
      -- 08/10: ship-to của DÒNG = của đơn (xe nhiều khách), thiếu mới theo xe
      s.shipto                               AS shipto_party,
      d.delivery_code, d.distributor_name,
      i.material_id,
      i.material_code_raw                    AS material_code,
      m.short_name                           AS material_name,
      m.units_per_carton, m.base_unit, m.entry_unit,
      m.category                             AS material_category,
      m.shelf_life_days,
      i.cartons_ordered, i.cartons_scanned,
      greatest(0, coalesce(i.cartons_ordered, 0) - coalesce(i.cartons_scanned, 0)) AS remaining,
      i.header_text, i.batch_required, i.date_required, i.date_rule,
      (i.date_rule IS NOT NULL OR coalesce(i.date_required, 0) > 0) AS is_set,
      CASE WHEN i.date_rule IS NOT NULL           THEN coalesce(i.date_rule->>'source', 'MANUAL')
           WHEN coalesce(i.date_required, 0) > 0  THEN 'SAP'
           ELSE NULL END                       AS source,
      CASE WHEN i.date_rule IS NOT NULL          THEN i.date_rule->>'kind'
           WHEN coalesce(i.date_required, 0) > 0 THEN 'MIN_PCT'
           ELSE NULL END                       AS rule_kind,
      i.date_rule->>'review'                   AS review,
      i.date_rule->>'reason'                   AS reason,
      (coalesce(m.shelf_life_days, 0) > 0 OR v_expl) AS measurable,
      -- TÊN ĐỂ HIỆN: danh mục trước (đã khai thì tên khai là chuẩn), không có thì tên NPP trên đơn.
      -- Đơn LUÔN có tên NPP ⇒ cột này gần như không bao giờ còn rỗng.
      coalesce(c.name, nullif(btrim(d.distributor_name), '')) AS customer_name,
      c.channel                                AS channel,
      (c.id IS NOT NULL)                       AS customer_known,
      -- ĐÃ PHÂN KÊNH CHƯA — nuôi cột "Khách · Kênh" trên màn
      (c.id IS NOT NULL AND c.channel IS NOT NULL) AS customer_has_channel,
      -- ĐÃ CÓ ĐƯỜNG CẤP MỨC TỰ ĐỘNG CHƯA — khách khai riêng HOẶC kênh của khách đã khai
      (EXISTS (SELECT 1 FROM public.date_rule_master r
                WHERE r.scope = 'CUSTOMER' AND r.scope_key = c.id)
       OR EXISTS (SELECT 1 FROM public.date_rule_master r
                   WHERE r.scope = 'CHANNEL' AND r.scope_key = c.channel)) AS customer_has_rule
      FROM public."OutboundItem" i
      JOIN public."OutboundDelivery" d   ON d.id = i.do_id
      JOIN public."GroupDeliveryOrder" g ON g.id = d.gdo_id
      CROSS JOIN LATERAL (SELECT coalesce(nullif(upper(btrim(d.ship_to_code)), ''), upper(btrim(g.shipto_party))) AS shipto) s
      LEFT JOIN public."Warehouse" w     ON w.id = g.warehouse_id
      LEFT JOIN public."Material" m      ON m.id = i.material_id
      LEFT JOIN public."Customer" c      ON c.ship_to_code = s.shipto
     WHERE g.delivery_date BETWEEN p_from AND p_to
       AND g.status IN ('PENDING', 'PAUSED', 'IN_PROGRESS')
       AND NOT COALESCE(g.plan_dropped, false)
       AND coalesce(i.status, '') <> 'CANCELLED'
       AND (p_scope_wh IS NULL OR g.warehouse_id = ANY (p_scope_wh))
       AND (p_warehouse_id IS NULL OR g.warehouse_id = p_warehouse_id)
       AND (p_categories IS NULL OR g.warehouse_type IS NULL OR public.wt_cats(g.warehouse_type) && p_categories)
       -- 08/10: chỉ dòng của các ship-to này (đổi mức của MỘT khách / kênh) — mảng RỖNG = không dòng nào, NULL = không lọc
       AND (p_shiptos IS NULL OR s.shipto = ANY (p_shiptos))
  ),
  no_sl AS (SELECT count(*) AS n FROM base WHERE NOT measurable),
  shown AS (SELECT * FROM base WHERE measurable),
  filtered AS (
    SELECT * FROM shown b
     WHERE (p_state <> 'SET'   OR b.is_set)
       AND (p_state <> 'UNSET' OR NOT b.is_set)
       AND (v_src IS NULL
            OR (b.source = ANY (v_src))
            OR ('UNSET'  = ANY (v_src) AND NOT b.is_set)
            OR ('REVIEW' = ANY (v_src) AND b.review IS NOT NULL))
       AND (v_mcat IS NULL OR b.material_category = ANY (v_mcat))
       AND (v_kind IS NULL OR b.rule_kind = ANY (v_kind))
       -- 20/10: kênh của KHÁCH của dòng (cùng nguồn với cột "Khách · Kênh"); '__NO_CHANNEL__' = chưa có khách / chưa phân kênh
       AND (v_chan IS NULL
            OR (b.customer_has_channel AND b.channel = ANY (v_chan))
            OR ('__NO_CHANNEL__' = ANY (v_chan) AND NOT b.customer_has_channel))
       AND (v_like IS NULL OR (
              lower(coalesce(b.group_code, ''))       LIKE v_like OR
              lower(coalesce(b.license_plate, ''))    LIKE v_like OR
              lower(coalesce(b.distributor_name, '')) LIKE v_like OR
              lower(coalesce(b.delivery_code, ''))    LIKE v_like OR
              lower(coalesce(b.material_code, ''))    LIKE v_like OR
              lower(coalesce(b.material_name, ''))    LIKE v_like OR
              lower(coalesce(b.customer_name, ''))    LIKE v_like OR
              lower(coalesce(b.header_text, ''))      LIKE v_like))
  )
  SELECT
    coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.delivery_date, t.group_code, t.delivery_code, t.material_code), '[]'::jsonb),
    (SELECT count(*) FROM filtered),
    (SELECT jsonb_build_object(
        'lines',      count(*),
        'set',        count(*) FILTER (WHERE is_set),
        'unset',      count(*) FILTER (WHERE NOT is_set),
        'with_note',  count(*) FILTER (WHERE coalesce(header_text, '') <> ''),
        'review',     count(*) FILTER (WHERE review IS NOT NULL),
        'no_channel', count(*) FILTER (WHERE NOT is_set AND NOT customer_has_rule),
        'no_shelf_life', (SELECT n FROM no_sl),
        'trips',      count(DISTINCT gdo_id))
       FROM filtered)
    INTO v_rows, v_total, v_sum
    FROM (SELECT * FROM filtered
           ORDER BY delivery_date, group_code, delivery_code, material_code
           LIMIT greatest(1, least(coalesce(p_limit, 200), 1000)) OFFSET greatest(0, coalesce(p_offset, 0))) t;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'summary', v_sum);
END $function$;

-- ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- OUT-21 (3): màn Nhặt lẻ không giao việc cho chuyến đã bị bỏ khỏi kế hoạch; chuyến đã soạn dở thì VẪN hiện (hàng đang ở khu chờ, phải gỡ trả).
CREATE OR REPLACE FUNCTION public.loose_picking_page(p_wh_scope text[], p_cat_scope text[], p_warehouse_id text, p_from date, p_to date, p_wh_types text[], p_export_types text[], p_dvvts text[], p_npps text[], p_search text, p_offset integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE r jsonb; s text;
BEGIN
  s := CASE WHEN p_search IS NULL OR btrim(p_search) = '' THEN NULL
            ELSE lower(immutable_unaccent(btrim(p_search))) END;

  WITH it AS (
    SELECT i.id, i.do_id, i.material_id, i.material_code_raw,
           i.cartons_ordered, i.cartons_scanned, i.loose_picking, i.export_type
    FROM "OutboundItem" i
    WHERE i.loose_picking > 0 AND i.status <> 'CANCELLED'
  ),
  j AS (
    SELECT it.*, d.gdo_id, d.distributor_name,
           g.group_code, g.dvvt, g.warehouse_type, g.delivery_date,
           m.entry_unit, m.units_per_carton, m.short_name, m.material_code, m.category,
           COALESCE(ls.done, 0) AS loose_scanned
    FROM it
    JOIN "OutboundDelivery"    d ON d.id = it.do_id
    JOIN "GroupDeliveryOrder"  g ON g.id = d.gdo_id AND g.status <> 'CANCELLED'
    LEFT JOIN "Material"       m ON m.id = it.material_id
    LEFT JOIN LATERAL (
      SELECT sum(se.cartons_scanned) AS done
      FROM "OutboundScanEntry" se
      WHERE se.item_id = it.id AND se.is_loose_picking
    ) ls ON TRUE
    WHERE (p_from IS NULL OR g.delivery_date >= p_from)
      AND (p_to   IS NULL OR g.delivery_date <= p_to)
      AND (NOT COALESCE(g.plan_dropped, false) OR COALESCE(ls.done, 0) > 0)
      AND (p_warehouse_id IS NULL OR g.warehouse_id = p_warehouse_id)
      AND (p_wh_scope  IS NULL OR g.warehouse_id = ANY (p_wh_scope))
      AND (p_cat_scope IS NULL OR g.warehouse_type IS NULL OR wt_cats(g.warehouse_type) && p_cat_scope)
  ),
  st AS (
    SELECT j.*,
           GREATEST(0, loose_picking
                       - GREATEST(0, (cartons_scanned - loose_scanned)
                                     - (cartons_ordered - loose_picking))) AS effective
    FROM j
  ),
  st2 AS (
    SELECT st.*, LEAST(loose_scanned, effective) AS done FROM st
  ),
  gg AS (
    SELECT gdo_id,
           max(group_code)     AS group_code,
           max(delivery_date)  AS delivery_date,
           count(*)            AS items_n,
           count(*) FILTER (WHERE effective - done > 0) AS pending_n,
           sum(qty_entry_decimal(effective, entry_unit, units_per_carton)) AS loose_total,
           sum(qty_entry_decimal(done,      entry_unit, units_per_carton)) AS loose_done,
           max(export_type)    AS export_type,
           max(dvvt)           AS dvvt,
           array_agg(DISTINCT category) FILTER (WHERE category IS NOT NULL) AS cats,
           array_agg(DISTINCT distributor_name) FILTER (WHERE distributor_name IS NOT NULL) AS npps,
           lower(immutable_unaccent(
             concat_ws(' ', max(group_code), max(export_type), max(dvvt),
                            string_agg(DISTINCT distributor_name, ' '),
                            string_agg(DISTINCT COALESCE(material_code, material_code_raw), ' '),
                            string_agg(DISTINCT short_name, ' ')))) AS hay
    FROM st2 GROUP BY gdo_id
  ),
  f AS (
    SELECT * FROM gg
    WHERE (p_wh_types     IS NULL OR cats && p_wh_types)
      AND (p_export_types IS NULL OR export_type    = ANY (p_export_types))
      AND (p_dvvts        IS NULL OR dvvt           = ANY (p_dvvts))
      AND (p_npps         IS NULL OR npps && p_npps)
      AND (s IS NULL OR NOT EXISTS (
            SELECT 1 FROM unnest(string_to_array(s, ' ')) t
            WHERE t <> '' AND position(t IN hay) = 0))
  ),
  pg AS (
    SELECT gdo_id FROM f ORDER BY delivery_date, group_code, gdo_id OFFSET p_offset LIMIT p_limit
  ),
  -- gdo object dựng MỘT LẦN per chuyến (mirror payload controller cũ: gdo + warehouse embed +
  -- distributor_names từ MỌI delivery của chuyến + export_type = item nhặt lẻ ĐẦU TIÊN có khai)
  gdoj AS (
    SELECT pg.gdo_id,
           jsonb_build_object(
             'id', g.id, 'group_code', g.group_code, 'delivery_date', g.delivery_date,
             'planned_date', g.planned_date, 'status', g.status, 'started_at', g.started_at,
             'dvvt', g.dvvt, 'warehouse_type', g.warehouse_type,
             'warehouse', CASE WHEN w.id IS NULL THEN NULL ELSE
               jsonb_build_object('id', w.id, 'code', w.code, 'name', w.name) END,
             'distributor_names', COALESCE((
               SELECT jsonb_agg(DISTINCT d2.distributor_name)
               FROM "OutboundDelivery" d2
               WHERE d2.gdo_id = g.id AND d2.distributor_name IS NOT NULL), '[]'::jsonb),
             'export_type', (
               SELECT i2.export_type
               FROM "OutboundDelivery" d3 JOIN "OutboundItem" i2 ON i2.do_id = d3.id
               WHERE d3.gdo_id = g.id AND i2.loose_picking > 0 AND i2.status <> 'CANCELLED'
                 AND i2.export_type IS NOT NULL
               ORDER BY i2.id LIMIT 1)
           ) AS gdo
    FROM pg
    JOIN "GroupDeliveryOrder" g ON g.id = pg.gdo_id
    LEFT JOIN "Warehouse" w ON w.id = g.warehouse_id
  )
  SELECT jsonb_build_object(
    'gdo_ids',     COALESCE((SELECT jsonb_agg(gdo_id) FROM pg), '[]'::jsonb),
    -- MỚI: item đầy đủ (to_jsonb toàn bộ cột như select '*' cũ) + material + gdo + loose_scanned
    'items',       COALESCE((
      SELECT jsonb_agg(to_jsonb(i)
               || jsonb_build_object(
                    'material', CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object(
                      'id', m.id, 'material_code', m.material_code, 'short_name', m.short_name,
                      'base_unit', m.base_unit, 'entry_unit', m.entry_unit,
                      'units_per_carton', m.units_per_carton) END,
                    'gdo', gdoj.gdo,
                    'loose_scanned', COALESCE(ls.done, 0))
               ORDER BY i.id)
      FROM gdoj
      JOIN "OutboundDelivery" d ON d.gdo_id = gdoj.gdo_id
      JOIN "OutboundItem" i ON i.do_id = d.id AND i.loose_picking > 0 AND i.status <> 'CANCELLED'
      LEFT JOIN "Material" m ON m.id = i.material_id
      LEFT JOIN LATERAL (
        SELECT sum(se.cartons_scanned) AS done
        FROM "OutboundScanEntry" se
        WHERE se.item_id = i.id AND se.is_loose_picking
      ) ls ON TRUE), '[]'::jsonb),
    'total',       (SELECT count(*)                FROM f),
    'items_n',     (SELECT COALESCE(sum(items_n), 0)     FROM f),
    'pending_n',   (SELECT COALESCE(sum(pending_n), 0)   FROM f),
    'loose_total', (SELECT COALESCE(sum(loose_total), 0)  FROM f),
    'loose_done',  (SELECT COALESCE(sum(loose_done), 0)   FROM f)
  ) INTO r;
  RETURN r;
END $function$;

-- ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- OUT-21 (4): ô "Không QR" của dải tổng danh sách Xuất = luật `effectiveNoQr` (mã không theo dõi QR HOẶC kho quản theo số lượng), như từng dòng.
CREATE OR REPLACE FUNCTION public.outbound_gdos_summary(p_warehouse_ids text[] DEFAULT NULL::text[], p_scope_categories text[] DEFAULT NULL::text[], p_warehouse_types text[] DEFAULT NULL::text[], p_status text DEFAULT NULL::text, p_transfer_status text DEFAULT NULL::text, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_export_types text[] DEFAULT NULL::text[], p_dvvts text[] DEFAULT NULL::text[], p_npps text[] DEFAULT NULL::text[], p_material_codes text[] DEFAULT NULL::text[], p_status_labels text[] DEFAULT NULL::text[], p_search text DEFAULT NULL::text, p_search_gdo_ids text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  result  jsonb;
  n_items bigint;
  -- Trần AN TOÀN cho phép tính tổng. Căn cứ đo 28/07 (50.000 chuyến / 200.000 dòng hàng):
  -- tính tổng ~800ms, ĐẾM dòng chỉ ~160ms; role `authenticator` của PostgREST có
  -- statement_timeout = 8s CỐ ĐỊNH ⇒ 12 người cùng quét toàn bộ kho × 90 ngày thì 10/24
  -- request bị huỷ → 500 trắng màn.
  -- Trần tính theo SỐ DÒNG HÀNG (không phải số chuyến): chi phí tỉ lệ với dòng hàng, mà mỗi
  -- chuyến có thể 2 hay 50 dòng — đặt trần theo chuyến sẽ vừa chặn oan vừa lọt.
  -- Vượt trần: vẫn trả SỐ CHUYẾN (đếm rẻ) + cờ too_wide để FE hiện "—" kèm hướng dẫn thu hẹp;
  -- KHÔNG tính tổng, KHÔNG để user nhận lỗi. Danh sách vẫn lật trang bình thường.
  -- 150k dòng ≈ 0,6s tính tổng. Đo thật: 1 THÁNG toàn bộ 40 kho = 69k dòng (có tổng, ~0,6s);
  -- 3 THÁNG toàn bộ 40 kho = 200k dòng (vượt trần → hiện số chuyến + hướng dẫn thu hẹp).
  -- Lọc 1 kho thì cả năm vẫn dưới trần ⇒ người vận hành bình thường KHÔNG bao giờ chạm.
  MAX_ITEMS_FOR_TOTALS constant bigint := 150000;
BEGIN
  -- Đếm trước SỐ DÒNG HÀNG (join index-only, ~160ms/200k — rẻ hơn 5 lần so với tính tổng).
  -- KHÔNG dùng count(DISTINCT gd.id): distinct trên bảng join là phép SORT/HASH đắt, chính nó
  -- lại thành nút nghẽn (đo 28/07). Số chuyến khi vượt trần lấy từ `total` của endpoint danh
  -- sách (FE đã có sẵn) — không cần đếm ở đây.
  SELECT count(*) INTO n_items
  FROM "GroupDeliveryOrder" gd
  JOIN "OutboundDelivery" d ON d.gdo_id = gd.id
  JOIN "OutboundItem" i     ON i.do_id  = d.id
  WHERE (p_warehouse_ids IS NULL OR gd.warehouse_id = ANY (p_warehouse_ids))
    AND (p_scope_categories IS NULL OR gd.warehouse_type IS NULL
         OR wt_cats(gd.warehouse_type) && p_scope_categories)
    AND (p_warehouse_types  IS NULL OR wt_cats(gd.warehouse_type) && p_warehouse_types)
    AND (p_status           IS NULL OR gd.status = p_status)
    AND (p_transfer_status  IS NULL OR gd.transfer_status = p_transfer_status)
    AND (p_date_from        IS NULL OR gd.delivery_date >= p_date_from)
    AND (p_date_to          IS NULL OR gd.delivery_date <= p_date_to)
    AND (p_dvvts            IS NULL OR gd.dvvt = ANY (p_dvvts))
    AND (p_status_labels    IS NULL OR gdo_status_label(gd.status, gd.assigned_at) = ANY (p_status_labels))
    AND (p_npps IS NULL OR EXISTS (
          SELECT 1 FROM "OutboundDelivery" d
          WHERE d.gdo_id = gd.id AND d.distributor_name = ANY (p_npps)))
    AND (p_export_types IS NULL OR EXISTS (
          SELECT 1 FROM "OutboundDelivery" d JOIN "OutboundItem" i ON i.do_id = d.id
          WHERE d.gdo_id = gd.id AND i.export_type = ANY (p_export_types)))
    AND (p_material_codes IS NULL OR EXISTS (
          SELECT 1 FROM "OutboundDelivery" d JOIN "OutboundItem" i ON i.do_id = d.id
          WHERE d.gdo_id = gd.id AND i.material_code_raw = ANY (p_material_codes)))
    AND (p_search IS NULL
         OR gd.group_code ILIKE '%' || p_search || '%'
         OR gd.id = ANY (COALESCE(p_search_gdo_ids, ARRAY[]::text[])));

  IF n_items > MAX_ITEMS_FOR_TOTALS THEN
    RETURN jsonb_build_object(
      'count', NULL, 'completed', NULL,
      'cartons', NULL, 'cartons_noqr', NULL, 'cartons_qr', NULL, 'pallets', NULL,
      'npp_breakdown', '[]'::jsonb,
      'too_wide', true, 'items_scanned', n_items, 'max_items_for_totals', MAX_ITEMS_FOR_TOTALS);
  END IF;

  WITH g AS (
    SELECT gd.id, gd.status, gd.warehouse_id,
           (SELECT w.inventory_mode FROM "Warehouse" w WHERE w.id = gd.warehouse_id) IN ('QTY', 'QTY_DATE') AS qty_wh
    FROM "GroupDeliveryOrder" gd
    WHERE (p_warehouse_ids IS NULL OR gd.warehouse_id = ANY (p_warehouse_ids))
      AND (p_scope_categories IS NULL OR gd.warehouse_type IS NULL
           OR wt_cats(gd.warehouse_type) && p_scope_categories)
      AND (p_warehouse_types  IS NULL OR wt_cats(gd.warehouse_type) && p_warehouse_types)
      AND (p_status           IS NULL OR gd.status = p_status)
      AND (p_transfer_status  IS NULL OR gd.transfer_status = p_transfer_status)
      AND (p_date_from        IS NULL OR gd.delivery_date >= p_date_from)
      AND (p_date_to          IS NULL OR gd.delivery_date <= p_date_to)
      AND (p_dvvts            IS NULL OR gd.dvvt = ANY (p_dvvts))
      AND (p_status_labels    IS NULL OR gdo_status_label(gd.status, gd.assigned_at) = ANY (p_status_labels))
      AND (p_npps IS NULL OR EXISTS (
            SELECT 1 FROM "OutboundDelivery" d
            WHERE d.gdo_id = gd.id AND d.distributor_name = ANY (p_npps)))
      AND (p_export_types IS NULL OR EXISTS (
            SELECT 1 FROM "OutboundDelivery" d JOIN "OutboundItem" i ON i.do_id = d.id
            WHERE d.gdo_id = gd.id AND i.export_type = ANY (p_export_types)))
      AND (p_material_codes IS NULL OR EXISTS (
            SELECT 1 FROM "OutboundDelivery" d JOIN "OutboundItem" i ON i.do_id = d.id
            WHERE d.gdo_id = gd.id AND i.material_code_raw = ANY (p_material_codes)))
      AND (p_search IS NULL
           OR gd.group_code ILIKE '%' || p_search || '%'
           OR gd.id = ANY (COALESCE(p_search_gdo_ids, ARRAY[]::text[])))
  ),
  -- Ngoại lệ Thùng/Pallet theo kho: bung jsonb MỘT LẦN cho bảng mã hàng (vài nghìn dòng),
  -- KHÔNG gọi hàm cho từng dòng hàng (xem ghi chú ở đầu file — chênh 1,6s/200k dòng).
  ov AS (
    SELECT m.id AS material_id, o->>'warehouse_id' AS wh,
           GREATEST((o->>'cartons_per_pallet')::numeric, 0) AS cpp
    FROM "Material" m
    CROSS JOIN LATERAL jsonb_array_elements(m.warehouse_pallet_overrides) o
    WHERE jsonb_typeof(m.warehouse_pallet_overrides) = 'array'
  ),
  -- MỘT lần quét dòng hàng, tính sẵn mọi đại lượng (trước đây 4 subquery quét lại CTE 4 lần).
  it AS (
    SELECT COALESCE(d.distributor_name, '(không tên)') AS npp, i.material_code_raw,
           (COALESCE(m.no_qr_tracking, false) OR COALESCE(g.qty_wh, false)) AS no_qr,
           CASE WHEN m.entry_unit IS NOT NULL AND btrim(m.entry_unit) <> ''
                     AND COALESCE(m.units_per_carton, 0) > 0
                THEN ROUND(COALESCE(i.cartons_ordered, 0) / m.units_per_carton, 3)
                ELSE COALESCE(i.cartons_ordered, 0) END AS c_ord,
           CASE WHEN m.entry_unit IS NOT NULL AND btrim(m.entry_unit) <> ''
                     AND COALESCE(m.units_per_carton, 0) > 0
                THEN ROUND(COALESCE(i.cartons_scanned, 0) / m.units_per_carton, 3)
                ELSE COALESCE(i.cartons_scanned, 0) END AS c_scan,
           -- palletsOf: mã pallet-mang-hàng → 0 · có pallets_estimated → dùng · else thùng ÷ cpp
           CASE WHEN COALESCE(m.is_pallet_carrier, false) THEN 0
                WHEN COALESCE(i.pallets_estimated, 0) > 0 THEN i.pallets_estimated
                ELSE (CASE WHEN COALESCE(NULLIF(ov.cpp, 0), m.cartons_per_pallet, 0) > 0
                           THEN (CASE WHEN m.entry_unit IS NOT NULL AND btrim(m.entry_unit) <> ''
                                           AND COALESCE(m.units_per_carton, 0) > 0
                                      THEN ROUND(COALESCE(i.cartons_ordered, 0) / m.units_per_carton, 3)
                                      ELSE COALESCE(i.cartons_ordered, 0) END)
                                / COALESCE(NULLIF(ov.cpp, 0), m.cartons_per_pallet, 0)
                           ELSE 0 END)
                END AS pallets
    FROM g
    JOIN "OutboundDelivery" d ON d.gdo_id = g.id
    JOIN "OutboundItem" i     ON i.do_id  = d.id
    LEFT JOIN "Material" m    ON m.id     = i.material_id
    LEFT JOIN ov              ON ov.material_id = i.material_id AND ov.wh = g.warehouse_id
  ),
  -- MỘT lần quét cho CẢ tổng lẫn phân bổ NPP (GROUPING SETS).
  -- Tách 2 truy vấn riêng thì CTE `it` bị tham chiếu 2 lần ⇒ Postgres VẬT CHẤT HOÁ 200k dòng
  -- ra tuplestore rồi đọc lại — đo 28/07: chiếm ~2/3 thời gian (900ms), trong khi bản thân
  -- phép cộng chỉ ~230ms. Gộp lại thì `it` được inline, không materialize.
  -- Dòng GROUPING(npp)=1 là TỔNG; các dòng còn lại là từng NPP.
  -- Cột *_mat = phần khớp p_material_codes (FE cũ: đang lọc mã hàng thì breakdown chỉ tính mã đó).
  rollup AS (
    SELECT GROUPING(npp) AS is_total, npp,
           SUM(c_ord)                                   AS c_ord,
           SUM(c_ord) FILTER (WHERE no_qr)              AS c_noqr,
           SUM(pallets)                                 AS pallets,
           SUM(c_ord)  FILTER (WHERE mat_ok)            AS c_ord_mat,
           SUM(c_scan) FILTER (WHERE mat_ok)            AS c_scan_mat,
           count(*)    FILTER (WHERE mat_ok)            AS n_mat
    FROM (SELECT it.*, (p_material_codes IS NULL OR material_code_raw = ANY (p_material_codes)) AS mat_ok
            FROM it) x
    GROUP BY GROUPING SETS ((npp), ())
  ),
  gagg AS (
    SELECT count(*) AS cnt, count(*) FILTER (WHERE status = 'COMPLETED') AS done FROM g
  )
  SELECT jsonb_build_object(
    'count',         (SELECT cnt  FROM gagg),
    'completed',     (SELECT done FROM gagg),
    'cartons',       COALESCE((SELECT c_ord   FROM rollup WHERE is_total = 1), 0),
    'cartons_noqr',  COALESCE((SELECT c_noqr  FROM rollup WHERE is_total = 1), 0),
    'cartons_qr',    COALESCE((SELECT c_ord - COALESCE(c_noqr, 0) FROM rollup WHERE is_total = 1), 0),
    'pallets',       COALESCE((SELECT pallets FROM rollup WHERE is_total = 1), 0),
    'npp_breakdown', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'npp', npp, 'planned', c_ord_mat, 'scanned', c_scan_mat)
                        ORDER BY c_ord_mat DESC, npp)
                        FROM rollup WHERE is_total = 0 AND n_mat > 0), '[]'::jsonb),
    'too_wide', false
  ) INTO result;
  RETURN result;
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- OUT-21 (5): hàm có now() mà khai IMMUTABLE ⇒ Postgres được phép tính một lần rồi dùng lại. Không chỉ mục nào dùng hàm này.
CREATE OR REPLACE FUNCTION public.gdo_holds_dock(p_status text, p_dock_assigned_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  SELECT p_status IN ('IN_PROGRESS', 'PAUSED')
      OR (p_status = 'PENDING' AND p_dock_assigned_at IS NOT NULL AND p_dock_assigned_at > now() - interval '2 minutes');
$function$;
COMMIT;
NOTIFY pgrst, 'reload schema';
