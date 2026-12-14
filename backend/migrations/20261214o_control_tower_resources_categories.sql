-- Giám sát vận hành: khối "nguồn lực" (tồn sạch, người nhập / xuất hôm nay, top người quét, chu trình cổng) cắt theo LOẠI KHO
-- (G8-02, 14/12 — rà Gemini nhóm 8). Bản cũ chỉ nhận kho: tài khoản chỉ được giao FG02 thấy tồn cả PM01 cùng kho, và cache dùng chung
-- giữa mọi loại kho. Thêm p_categories (DEFAULT NULL — lời gọi cũ vẫn chạy) theo ĐÚNG luật của control_tower_stats:
-- mã hàng không khai loại / chuyến không mang loại vẫn tính (null-inclusive), chuyến chở lẫn dùng wt_cats. Khoá cache thêm phần loại kho.
-- Thêm tham số = chữ ký mới ⇒ DROP bản cũ rồi tạo lại. Thân hàm lấy từ staging (so md5 trước khi sửa).
BEGIN;

DROP FUNCTION IF EXISTS public.control_tower_resources_cached(text[], date, integer);
DROP FUNCTION IF EXISTS public.control_tower_resources(text[], date);

CREATE FUNCTION public.control_tower_resources(p_warehouse_ids text[] DEFAULT NULL::text[], p_today date DEFAULT NULL::date, p_categories text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
with day_range as (
  select ((p_today::timestamp at time zone 'Asia/Ho_Chi_Minh') at time zone 'UTC')       as t0,  -- naive UTC
         (((p_today + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh') at time zone 'UTC') as t1,
         (p_today::timestamp at time zone 'Asia/Ho_Chi_Minh')       as z0,                        -- timestamptz
         ((p_today + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh') as z1
),
scan_today as (
  select se.scanned_by
  from "OutboundScanEntry" se, day_range r
  where se.scanned_at >= r.t0 and se.scanned_at < r.t1
    and (p_warehouse_ids is null or exists (
      select 1 from "OutboundItem" oi
      join "OutboundDelivery" d on d.id = oi.do_id
      join "GroupDeliveryOrder" g on g.id = d.gdo_id
      where oi.id = se.item_id and g.warehouse_id = any(p_warehouse_ids)))
    and (p_categories is null or not exists (
      select 1 from "OutboundItem" oi2 join "Material" m on m.id = oi2.material_id
      where oi2.id = se.item_id and m.category is not null and not (m.category = any(p_categories))))
),
staff_out as (
  select count(distinct scanned_by) as n, count(*) as scans from scan_today where scanned_by is not null
),
top_out as (
  select coalesce(e.name, '—') as name, count(*) as scans
  from scan_today s
  left join "Employee" e on e.id::text = s.scanned_by
  where s.scanned_by is not null
  group by 1 order by 2 desc limit 5
),
staff_in as (
  select count(distinct ie.created_by) filter (where ie.created_by is not null) as n,
         count(*) as pallets
  from "InventoryEntry" ie
  where ie.import_date::date = p_today
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or not exists (select 1 from "Material" m where m.id = ie.material_id and m.category is not null and not (m.category = any(p_categories))))
),
stk as (
  select count(distinct st.counted_by) filter (where st.counted_by is not null) as n,
         count(*) as checks,
         count(*) filter (where st.location_changed_to is not null) as moves
  from "StocktakeLog" st, day_range r
  where st.counted_at >= r.z0 and st.counted_at < r.z1
    and (p_warehouse_ids is null or st.warehouse_id = any(p_warehouse_ids))
),
fk as (
  select l.status, coalesce(l.issue_count, 0) as issue_count, (l.id is not null) as checked
  from forklift_vehicles v
  left join forklift_daily_logs l on l.forklift_id = v.id and l.log_date = p_today
  where coalesce(v.is_active, true)
    and (p_warehouse_ids is null or v.warehouse_id = any(p_warehouse_ids))
),
fk_agg as (
  select count(*) as total,
         count(*) filter (where status = 'ACTIVE') as active,
         count(*) filter (where status = 'IDLE')   as idle,
         count(*) filter (where not checked)       as unchecked,
         coalesce(sum(issue_count), 0)             as issues
  from fk
),
inv as (
  select count(*) as total,
         count(*) filter (where public.qa_is_hold(ie.qa_status_id) or ie.status = 'QUARANTINE') as locked
  from "InventoryEntry" ie
  where ie.cartons_remaining > 0
    and ie.status in ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or not exists (select 1 from "Material" m where m.id = ie.material_id and m.category is not null and not (m.category = any(p_categories))))
),
gate_cycle as (
  select count(*) filter (where exit_at is not null)                                    as done_n,
         round(avg(extract(epoch from (exit_at - entry_at)) / 60)
               filter (where exit_at is not null and exit_at > entry_at))               as inout_mins,
         round(avg(extract(epoch from (entry_at - registered_at)) / 60)
               filter (where registered_at is not null and entry_at > registered_at))   as wait_mins
  from gate_registrations g
  where g.date = p_today and g.entry_at is not null
    and (p_warehouse_ids is null or g.warehouse_id = any(p_warehouse_ids))
    and (p_categories is null or g.warehouse_type is null or wt_cats(g.warehouse_type) && p_categories)
)
select jsonb_build_object(
  'staff_out', (select jsonb_build_object('n', n, 'scans', scans) from staff_out),
  'top_out',   (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'scans', scans) order by scans desc), '[]'::jsonb) from top_out),
  'staff_in',  (select jsonb_build_object('n', coalesce(n, 0), 'pallets', pallets) from staff_in),
  'stocktake', (select jsonb_build_object('n', coalesce(n, 0), 'checks', checks, 'moves', moves) from stk),
  'forklift',  (select jsonb_build_object('total', total, 'active', active, 'idle', idle, 'unchecked', unchecked, 'issues', issues) from fk_agg),
  'inventory', (select jsonb_build_object('total', total, 'locked', locked) from inv),
  'gate_cycle',(select jsonb_build_object('done_n', done_n, 'inout_mins', inout_mins, 'wait_mins', wait_mins) from gate_cycle)
)
$function$;

CREATE FUNCTION public.control_tower_resources_cached(p_warehouse_ids text[], p_today date, p_ttl_seconds integer DEFAULT 30, p_categories text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET statement_timeout TO '30s'
AS $function$
DECLARE v_key text; r record; v_calc jsonb;
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds <= 0 THEN
    RETURN control_tower_resources(p_warehouse_ids, p_today, p_categories);
  END IF;
  v_key := md5('ctr|' || cache_key_part(p_warehouse_ids) || '|' || coalesce(p_today::text, '*') || '|' || cache_key_part(p_categories));
  SELECT * INTO r FROM cache_fetch(v_key, p_ttl_seconds);
  IF NOT r.mine THEN RETURN r.payload; END IF;
  v_calc := control_tower_resources(p_warehouse_ids, p_today, p_categories);
  PERFORM cache_store(v_key, v_calc);
  RETURN v_calc;
END $function$;

REVOKE ALL ON FUNCTION public.control_tower_resources(text[], date, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.control_tower_resources_cached(text[], date, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.control_tower_resources(text[], date, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.control_tower_resources_cached(text[], date, integer, text[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
