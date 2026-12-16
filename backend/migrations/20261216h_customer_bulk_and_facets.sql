-- 16/12 (rà Gemini SAP-06 · SAP-07 · SAP-15) — thao tác hàng loạt ở Khách hàng + ô lọc của Dữ liệu bên ngoài.
--
-- 1. "Chọn tất cả theo bộ lọc" ở trang Khách hàng có bản lọc RIÊNG trong backend: quên điều kiện "Chưa khai mức date" và bị PostgREST cắt ở
--    1.000 dòng ⇒ lọc 400 khách chưa khai rồi đặt 60 % thì cả khách đã khai riêng 80 % cũng thành 60 %; danh mục 2.500 khách thì chỉ 1.000
--    khách đầu được đổi mà màn báo xong. Nay danh sách trên màn và thao tác hàng loạt dùng CHUNG một hàm chọn `customer_pick`.
-- 2. Đặt mức date = xoá rồi chèn hai lệnh rời ⇒ hỏng giữa chừng là khách mất sạch mức. Nay một giao dịch (`date_rule_master_write`).
-- 3. Ô lọc của tab DO SAP / Kế hoạch xuất kéo CẢ bảng về backend chỉ để lấy vài giá trị khác nhau. Nay DB gom trên chỉ mục phủ.
BEGIN;

CREATE OR REPLACE FUNCTION public.customer_pick(p_search text, p_channels text[], p_has_channel boolean, p_warehouse_id text, p_active boolean, p_has_rule boolean)
 RETURNS SETOF public."Customer"
 LANGUAGE sql
 STABLE
AS $function$
  SELECT c.*
    FROM public."Customer" c
   WHERE (nullif(btrim(coalesce(p_search, '')), '') IS NULL
          OR c.ship_to_code ILIKE '%' || public.like_esc(btrim(p_search)) || '%'
          OR c.name         ILIKE '%' || public.like_esc(btrim(p_search)) || '%')
     AND (p_channels IS NULL OR array_length(p_channels, 1) IS NULL OR c.channel = ANY (p_channels))
     AND (p_has_channel IS NULL OR (c.channel IS NOT NULL) = p_has_channel)
     AND (p_warehouse_id IS NULL OR c.warehouse_id = p_warehouse_id)
     AND (p_active IS NULL OR c.is_active = p_active)
     AND (p_has_rule IS NULL OR EXISTS (
            SELECT 1 FROM public.date_rule_master m WHERE m.scope = 'CUSTOMER' AND m.scope_key = c.id) = p_has_rule)
$function$;

CREATE OR REPLACE FUNCTION public.customer_page(p_search text DEFAULT NULL::text, p_channels text[] DEFAULT NULL::text[], p_has_channel boolean DEFAULT NULL::boolean, p_warehouse_id text DEFAULT NULL::text, p_active boolean DEFAULT NULL::boolean, p_has_rule boolean DEFAULT NULL::boolean, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_lim    int  := greatest(1, least(500, coalesce(p_limit, 200)));
  v_off    int  := greatest(0, coalesce(p_offset, 0));
  v_res    jsonb;
BEGIN
  WITH pick AS (
    SELECT c.* FROM public.customer_pick(v_search, p_channels, p_has_channel, p_warehouse_id, p_active, p_has_rule) c
  ),
  -- Ô band: đếm TRÊN TOÀN BỘ LỌC (không phải trang đang xem), đếm trong SQL.
  -- "chưa khai mức" = khách không có dòng mức nào VÀ kênh của khách cũng chưa khai
  -- ⇒ đúng nghĩa "dòng hàng của khách này KHÔNG được cấp quy định date tự động".
  agg AS (
    SELECT count(*) AS total,
           jsonb_build_object(
             'total',          count(*),
             'no_channel',     count(*) FILTER (WHERE c.channel IS NULL),
             'with_warehouse', count(*) FILTER (WHERE c.warehouse_id IS NOT NULL),
             'auto_created',   count(*) FILTER (WHERE c.auto_created),
             'inactive',       count(*) FILTER (WHERE NOT c.is_active),
             'no_rule',        count(*) FILTER (
               WHERE NOT EXISTS (SELECT 1 FROM public.date_rule_master m
                                  WHERE m.scope = 'CUSTOMER' AND m.scope_key = c.id)
                 AND NOT EXISTS (SELECT 1 FROM public.date_rule_master m
                                  WHERE m.scope = 'CHANNEL' AND m.scope_key = c.channel))
           ) AS summary
      FROM pick c
  ),
  page AS (
    SELECT c.name AS o1, c.ship_to_code AS o2,
           to_jsonb(c) || jsonb_build_object(
             'rules', coalesce((
               SELECT jsonb_agg(jsonb_build_object('id', m.id, 'category', m.category, 'rule', m.rule)
                                ORDER BY m.category NULLS FIRST)
                 FROM public.date_rule_master m
                WHERE m.scope = 'CUSTOMER' AND m.scope_key = c.id), '[]'::jsonb),
             'channel_rules', coalesce((
               SELECT jsonb_agg(jsonb_build_object('category', m.category, 'rule', m.rule)
                                ORDER BY m.category NULLS FIRST)
                 FROM public.date_rule_master m
                WHERE m.scope = 'CHANNEL' AND m.scope_key = c.channel), '[]'::jsonb)
           ) AS r
      FROM pick c
     ORDER BY c.name, c.ship_to_code
     LIMIT v_lim OFFSET v_off
  )
  SELECT jsonb_build_object(
           'rows',    coalesce((SELECT jsonb_agg(p.r ORDER BY p.o1, p.o2) FROM page p), '[]'::jsonb),
           'total',   (SELECT total FROM agg),
           'summary', (SELECT summary FROM agg)
         )
    INTO v_res;

  RETURN v_res;
END;
$function$;

-- id của MỌI khách khớp bộ lọc — trả một mảng (không phải dòng) nên không dính trần 1.000 dòng
CREATE OR REPLACE FUNCTION public.customer_ids_by_filter(p_search text, p_channels text[], p_has_channel boolean, p_warehouse_id text, p_active boolean, p_has_rule boolean)
 RETURNS text[]
 LANGUAGE sql
 STABLE
AS $function$
  SELECT coalesce(array_agg(c.id ORDER BY c.id), '{}'::text[])
    FROM public.customer_pick(p_search, p_channels, p_has_channel, p_warehouse_id, p_active, p_has_rule) c
$function$;

-- Số khách đang hoạt động theo kênh + tình trạng định vị (hai cửa đếm cũ kéo dòng về đếm, cắt ở 1.000)
CREATE OR REPLACE FUNCTION public.customer_counts()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT jsonb_build_object(
    'active', (SELECT count(*) FROM public."Customer" c WHERE c.is_active),
    'untried', (SELECT count(*) FROM public."Customer" c WHERE c.is_active AND c.geo_lat IS NULL AND c.address IS NOT NULL AND c.geo_at IS NULL),
    'by_channel', (SELECT coalesce(jsonb_object_agg(x.channel, x.n), '{}'::jsonb) FROM (
                     SELECT c.channel, count(*) AS n FROM public."Customer" c WHERE c.is_active AND c.channel IS NOT NULL GROUP BY c.channel) x),
    'by_geo', (SELECT coalesce(jsonb_object_agg(x.src, x.n), '{}'::jsonb) FROM (
                     SELECT coalesce(c.geo_source, '?') AS src, count(*) AS n FROM public."Customer" c WHERE c.is_active AND c.geo_lat IS NOT NULL GROUP BY 1) x))
$function$;

-- Thay mức date của các khoá trong MỘT giao dịch. p_all = thay trọn (mọi loại hàng của khoá) · không thì chỉ loại p_category (NULL = "mọi loại").
CREATE OR REPLACE FUNCTION public.date_rule_master_write(p_scope text, p_keys text[], p_all boolean, p_category text, p_rows jsonb)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
DECLARE
  n integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('date_rule_master'));   -- hai người cùng đổi một khách: người sau thấy kết quả của người trước, không đụng khoá duy nhất
  DELETE FROM public.date_rule_master m
   WHERE m.scope = p_scope AND m.scope_key = ANY (p_keys) AND (p_all OR m.category IS NOT DISTINCT FROM p_category);
  INSERT INTO public.date_rule_master (id, scope, scope_key, category, rule, created_by, updated_by, created_at, updated_at)
  SELECT r.id, p_scope, r.scope_key, r.category, r.rule, r.created_by, r.updated_by, coalesce(r.created_at, now()), now()
    FROM jsonb_populate_recordset(NULL::public.date_rule_master, coalesce(p_rows, '[]'::jsonb)) r
   WHERE r.scope_key = ANY (p_keys);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;

CREATE INDEX IF NOT EXISTS idx_erp_ob_facets ON public.erp_outbound_orders (plant, flow, source, ship_to_code);
CREATE INDEX IF NOT EXISTS idx_khvc_facets ON public.khvc_lines (warehouse_code, veh_type, source, npp);

-- p_plants NULL = không giới hạn; có thì dòng không nhà máy vẫn thấy (cùng luật plantAllowed)
CREATE OR REPLACE FUNCTION public.do_sap_facets(p_plants text[] DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  WITH g AS MATERIALIZED (
    SELECT e.plant, e.flow, e.source, e.ship_to_code FROM public.erp_outbound_orders e
     WHERE p_plants IS NULL OR coalesce(e.plant, '') = '' OR upper(btrim(e.plant)) = ANY (p_plants)
     GROUP BY e.plant, e.flow, e.source, e.ship_to_code
  ), s AS (SELECT DISTINCT g.ship_to_code FROM g WHERE coalesce(g.ship_to_code, '') <> ''),
  -- khách chưa vào danh mục: lấy tên trên dòng SAP (hiếm — nạp ZSD02 tự thêm khách); không có khách nào như vậy thì không đọc bảng
  miss AS MATERIALIZED (SELECT s.ship_to_code FROM s WHERE NOT EXISTS (SELECT 1 FROM public."Customer" c WHERE c.ship_to_code = s.ship_to_code)),
  nm AS (SELECT e.ship_to_code, max(nullif(btrim(e.ship_to_name), '')) AS name FROM public.erp_outbound_orders e JOIN miss ON miss.ship_to_code = e.ship_to_code GROUP BY e.ship_to_code)
  SELECT jsonb_build_object(
    'plants',  (SELECT coalesce(jsonb_agg(DISTINCT g.plant), '[]'::jsonb) FROM g WHERE coalesce(g.plant, '') <> ''),
    'sources', (SELECT coalesce(jsonb_agg(DISTINCT g.source), '[]'::jsonb) FROM g WHERE coalesce(g.source, '') <> ''),
    'flows',   (SELECT coalesce(jsonb_agg(DISTINCT g.flow), '[]'::jsonb) FROM g WHERE coalesce(g.flow, '') <> ''),
    'shiptos', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', s.ship_to_code, 'name', coalesce(c.name, nm.name, s.ship_to_code)) ORDER BY s.ship_to_code), '[]'::jsonb)
                  FROM s LEFT JOIN public."Customer" c ON c.ship_to_code = s.ship_to_code LEFT JOIN nm ON nm.ship_to_code = s.ship_to_code))
$function$;

CREATE OR REPLACE FUNCTION public.khvc_facets(p_whs text[] DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  WITH g AS MATERIALIZED (
    SELECT k.warehouse_code, k.veh_type, k.source, k.npp FROM public.khvc_lines k
     WHERE p_whs IS NULL OR k.warehouse_code = ANY (p_whs)
     GROUP BY k.warehouse_code, k.veh_type, k.source, k.npp
  )
  SELECT jsonb_build_object(
    'warehouses', (SELECT coalesce(jsonb_agg(DISTINCT g.warehouse_code), '[]'::jsonb) FROM g WHERE coalesce(g.warehouse_code, '') <> ''),
    'veh_types',  (SELECT coalesce(jsonb_agg(DISTINCT g.veh_type), '[]'::jsonb) FROM g WHERE coalesce(g.veh_type, '') <> ''),
    'sources',    (SELECT coalesce(jsonb_agg(DISTINCT g.source), '[]'::jsonb) FROM g WHERE coalesce(g.source, '') <> ''),
    'npps',       (SELECT coalesce(jsonb_agg(DISTINCT g.npp), '[]'::jsonb) FROM g WHERE coalesce(g.npp, '') <> ''))
$function$;

REVOKE ALL ON FUNCTION public.customer_pick(text, text[], boolean, text, boolean, boolean), public.customer_ids_by_filter(text, text[], boolean, text, boolean, boolean), public.customer_counts(),
  public.date_rule_master_write(text, text[], boolean, text, jsonb), public.do_sap_facets(text[]), public.khvc_facets(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_pick(text, text[], boolean, text, boolean, boolean), public.customer_ids_by_filter(text, text[], boolean, text, boolean, boolean), public.customer_counts(),
  public.date_rule_master_write(text, text[], boolean, text, jsonb), public.do_sap_facets(text[]), public.khvc_facets(text[]) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
