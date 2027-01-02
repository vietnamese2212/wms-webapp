-- 03/01/2027 — Giám sát vận hành mở nhanh hơn. Cùng chữ ký, cùng số liệu (so JSON cũ / mới khi viết):
--   · control_tower_stats: dòng hàng và pallet nhập của ngày chỉ đọc MỘT lần; hàng nhặt lẻ đi từ dòng hàng của ngày.
--   · control_tower_resources: trạng thái QA giữ hàng tra theo danh mục thay vì gọi hàm từng pallet; đếm lượt quét theo người trước, tra tên sau.
--   · cả hai chuyển sang plpgsql + force_custom_plan: hàm SQL luôn dùng kế hoạch chung "chưa biết lọc kho hay không", chậm gấp ba cùng câu lệnh đó.
--   · control_tower_last (mới): số gần nhất đã tính trong ngày, trả ngay không tính lại ⇒ màn hiện số cũ kèm giờ trong lúc chờ số mới.
CREATE OR REPLACE FUNCTION public.control_tower_stats(p_warehouse_ids text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_today date DEFAULT NULL::date, p_material_codes text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN RETURN (
with day_range as (
  select ((p_today::timestamp at time zone 'Asia/Ho_Chi_Minh') at time zone 'UTC')       as t0,
         (((p_today + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh') at time zone 'UTC') as t1
),
gdo_today as (
  select g.id, g.group_code, g.status, g.license_plate, g.started_at, g.warehouse_id, g.warehouse_type
  from "GroupDeliveryOrder" g
  where g.delivery_date = p_today and g.status <> 'CANCELLED'
    and (p_warehouse_ids is null or g.warehouse_id is null or g.warehouse_id = any(p_warehouse_ids))
    and (p_categories is null or g.warehouse_type is null or wt_cats(g.warehouse_type) && p_categories)
),
gate as (
  select
    count(*) filter (where status = 'REGISTERED') as registered,
    count(*) filter (where status = 'CALLED')     as called,
    count(*) filter (where status = 'IN')         as inside,
    count(*) filter (where status = 'COMPLETED')  as completed
  from gate_registrations g
  where g.date = p_today
    and (p_warehouse_ids is null or g.warehouse_id = any(p_warehouse_ids))
    and (p_categories is null or g.warehouse_type is null or wt_cats(g.warehouse_type) && p_categories)
),
gate_inside as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'plate', s.license_plate, 'company', s.company_name_raw, 'direction', s.direction,
    'entry_at', s.entry_at, 'warehouse_name', w.name, 'content', s.content,
    'warehouse_type', s.warehouse_type, 'vehicle_type', s.vehicle_type
  ) order by s.entry_at), '[]'::jsonb) as list
  from (
    select g.* from gate_registrations g
    where g.date = p_today and g.status = 'IN'
      and (p_warehouse_ids is null or g.warehouse_id = any(p_warehouse_ids))
      and (p_categories is null or g.warehouse_type is null or wt_cats(g.warehouse_type) && p_categories)
    order by g.entry_at limit 40
  ) s left join "Warehouse" w on w.id = s.warehouse_id
),
out_gdo as (
  select
    count(*) filter (where status = 'PENDING')     as pending,
    count(*) filter (where status = 'IN_PROGRESS') as in_progress,
    count(*) filter (where status = 'PAUSED')      as paused,
    count(*) filter (where status = 'COMPLETED')   as completed,
    count(*)                                       as total
  from gdo_today
),
-- MỘT lần đọc dòng hàng của các chuyến hôm nay, mọi khối bên dưới dùng lại (trước: bốn lần nối chuyến → đơn → dòng hàng → mã)
day_items as materialized (
  select g.id as gdo_id, d.distributor_name, oi.id as item_id, oi.export_type,
         coalesce(oi.material_id, oi.material_code_raw) as mat_key, coalesce(m.material_code, oi.material_code_raw) as code_raw,
         coalesce(m.short_name, oi.material_code_raw, '—') as name, coalesce(m.category, 'Khác') as category,
         oi.cartons_ordered / f.k as ordered, oi.cartons_scanned / f.k as scanned, oi.loose_picking / f.k as loose, f.k
  from gdo_today g
  join "OutboundDelivery" d on d.gdo_id = g.id
  join "OutboundItem" oi on oi.do_id = d.id
  left join "Material" m on m.id = oi.material_id
  cross join lateral (select (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end) as k) f
),
out_cartons as (
  select coalesce(sum(ordered), 0) as planned, coalesce(sum(scanned), 0) as scanned, coalesce(sum(loose), 0) as loose_planned from day_items
),
loose_scan as (
  -- đi từ dòng hàng của NGÀY sang lượt quét của chính dòng đó (lateral), không đi ngược từ toàn bộ lịch sử nhặt lẻ
  select coalesce(sum(x.q / i.k), 0) as loose_scanned from day_items i
  cross join lateral (select sum(ose.cartons_scanned) as q from "OutboundScanEntry" ose where ose.item_id = i.item_id and ose.is_loose_picking offset 0) x
),
out_mat_rows as (
  select coalesce(code_raw, '—') as code, name, category, sum(ordered) as ordered, sum(scanned) as scanned, sum(loose) as loose
  from day_items where (p_material_codes is null or code_raw = any(p_material_codes)) group by 1, 2, 3
),
out_by_mat as (
  select
    (select count(*) from out_mat_rows)                                          as n_materials,
    (select count(*) from out_mat_rows where scanned >= ordered and ordered > 0) as n_done,
    (select count(*) from out_mat_rows where scanned < ordered)                  as n_short,
    coalesce((select jsonb_agg(to_jsonb(t.*) order by (t.ordered - t.scanned) desc, t.ordered desc, t.code)
      from (select * from out_mat_rows order by (ordered - scanned) desc, ordered desc, code limit 30) t), '[]'::jsonb) as list
),
day_in as materialized (
  select m.material_code, m.short_name, m.category,
         -- Đơn vị THẬT của số ở cột SL: mã có quy cách thùng → entry_unit (thùng quy đổi); mã không quy cách → base_unit (EA/KG)
         case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.entry_unit else m.base_unit end as unit,
         ie.cartons_imported / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end) as qty
  from "InventoryEntry" ie
  left join "Material" m on m.id = ie.material_id
  where ie.import_date >= vn_day_start(p_today) and ie.import_date < vn_day_start(p_today + 1) and coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or m.category is null or m.category = any(p_categories))
),
in_mat_rows as (
  select coalesce(material_code, '—') as code, coalesce(short_name, '—') as name, coalesce(category, 'Khác') as category, unit,
         count(*) as pallets, coalesce(sum(qty), 0) as cartons
  from day_in where (p_material_codes is null or material_code = any(p_material_codes)) group by 1, 2, 3, 4
),
in_by_mat as (
  select
    (select count(*) from in_mat_rows) as n_materials,
    coalesce((select jsonb_agg(to_jsonb(t.*) order by t.cartons desc, t.code)
      from (select * from in_mat_rows order by cartons desc, code limit 30) t), '[]'::jsonb) as list
),
out_active as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'group_code', t.group_code, 'status', t.status, 'plate', t.license_plate,
    'warehouse_name', t.wname, 'planned', t.planned, 'scanned', t.scanned, 'started_at', t.started_at,
    'npp', t.npp, 'n_materials', t.n_mats,
    'warehouse_type', t.warehouse_type, 'export_type', t.export_type
  ) order by t.started_at desc nulls last), '[]'::jsonb) as list
  from (
    -- chọn 40 chuyến TRƯỚC rồi mới cộng dòng hàng
    select g.id, g.group_code, g.status, g.license_plate, g.started_at, g.warehouse_type, w.name as wname,
           coalesce(sum(i.ordered), 0) as planned, coalesce(sum(i.scanned), 0) as scanned,
           string_agg(distinct i.distributor_name, ', ') as npp, string_agg(distinct i.export_type, ', ') as export_type, count(distinct i.mat_key) as n_mats
    from (select * from gdo_today where status in ('IN_PROGRESS', 'PAUSED') order by started_at desc nulls last, id limit 40) g
    left join "Warehouse" w on w.id = g.warehouse_id
    left join day_items i on i.gdo_id = g.id
    group by g.id, g.group_code, g.status, g.license_plate, g.started_at, g.warehouse_type, w.name
  ) t
),
inb as (
  select count(*) as orders
  from "ProductionImport" pi
  where pi.import_date >= vn_day_start(p_today) and pi.import_date < vn_day_start(p_today + 1)
    and (p_warehouse_ids is null or pi.warehouse_id = any(p_warehouse_ids))
    and (p_categories is null or pi.warehouse_type is null or pi.warehouse_type = any(p_categories))
),
inb_pallets as (select count(*) as pallets, coalesce(sum(qty), 0) as cartons from day_in),
weigh as (
  select count(*)                                                  as tickets,
         count(*) filter (where not wt.is_complete)                as pending2,
         coalesce(sum(wt.net_kg) filter (where wt.is_complete), 0) as net_kg
  from "WeighTicket" wt
  where wt.weigh_date = p_today
    and (p_warehouse_ids is null or wt.warehouse_id is null or wt.warehouse_id = any(p_warehouse_ids))
),
hourly_out as (
  select extract(hour from (ose.scanned_at at time zone 'UTC' at time zone 'Asia/Ho_Chi_Minh'))::int as h,
         count(*) as scans,
         coalesce(sum(ose.cartons_scanned / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as cartons
  from "OutboundScanEntry" ose
  join "OutboundItem" oi on oi.id = ose.item_id
  join "OutboundDelivery" d on d.id = oi.do_id
  join "GroupDeliveryOrder" g on g.id = d.gdo_id
  left join "Material" m on m.id = oi.material_id
  cross join day_range r
  where ose.scanned_at >= r.t0 and ose.scanned_at < r.t1
    and (p_warehouse_ids is null or g.warehouse_id is null or g.warehouse_id = any(p_warehouse_ids))
    and (p_categories is null or g.warehouse_type is null or wt_cats(g.warehouse_type) && p_categories)
  group by 1
),
hourly_in as (
  select extract(hour from (ie.created_at at time zone 'UTC' at time zone 'Asia/Ho_Chi_Minh'))::int as h,
         count(*) as pallets
  from "InventoryEntry" ie
  left join "Material" m on m.id = ie.material_id     -- FIX 29/07: để lọc được Loại kho
  cross join day_range r
  where ie.created_at >= r.t0 and ie.created_at < r.t1 and coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or m.category is null or m.category = any(p_categories))
  group by 1
),
hourly as (
  select coalesce(o.h, i.h) as h,
         coalesce(o.cartons, 0) as out_cartons,
         coalesce(o.scans, 0)   as out_scans,
         coalesce(i.pallets, 0) as in_pallets
  from hourly_out o full outer join hourly_in i on i.h = o.h
)
select jsonb_build_object(
  'gate',     (select to_jsonb(g.*) from gate g) || jsonb_build_object('inside_list', (select list from gate_inside)),
  'outbound', (select to_jsonb(o.*) from out_gdo o) || (select to_jsonb(c.*) from out_cartons c)
              || (select to_jsonb(l.*) from loose_scan l)
              || jsonb_build_object('active', (select list from out_active)),
  'out_by_material', (select to_jsonb(x.*) from out_by_mat x),
  'in_by_material',  (select to_jsonb(x.*) from in_by_mat x),
  'inbound',  (select to_jsonb(i.*) from inb i) || (select to_jsonb(p.*) from inb_pallets p),
  'weigh',    (select to_jsonb(w.*) from weigh w),
  'hourly',   coalesce((select jsonb_agg(to_jsonb(h.*) order by h.h) from hourly h), '[]'::jsonb)
)
);
END $function$;

CREATE OR REPLACE FUNCTION public.control_tower_resources(p_warehouse_ids text[] DEFAULT NULL::text[], p_today date DEFAULT NULL::date, p_categories text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN RETURN (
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
  -- đếm theo người trước, tra tên sau
  select coalesce(e.name, '—') as name, sum(s.n) as scans
  from (select scanned_by, count(*) as n from scan_today where scanned_by is not null group by 1) s
  left join "Employee" e on e.id::text = s.scanned_by
  group by 1 order by 2 desc, 1 limit 5
),
staff_in as (
  select count(distinct ie.created_by) filter (where ie.created_by is not null) as n,
         count(*) as pallets
  from "InventoryEntry" ie
  where ie.import_date >= vn_day_start(p_today) and ie.import_date < vn_day_start(p_today + 1) and coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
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
         count(*) filter (where ie.qa_status_id in (select q.id from "QAStatus" q where public.qa_is_hold(q.id)) or ie.status = 'QUARANTINE') as locked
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
);
END $function$;

CREATE OR REPLACE FUNCTION public.control_tower_last(p_warehouse_ids text[], p_categories text[], p_today date, p_material_codes text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public SET statement_timeout = '5s' AS $$
DECLARE v jsonb;
BEGIN
  v := control_tower_stats_stale(p_warehouse_ids, p_categories, p_today, p_material_codes);
  IF v IS NULL THEN RETURN NULL; END IF;
  -- cùng khoá với control_tower_resources_cached
  RETURN v || jsonb_build_object('resources', (SELECT c.payload FROM dashboard_cache c
    WHERE c.key = md5('ctr|' || cache_key_part(p_warehouse_ids) || '|' || coalesce(p_today::text, '*') || '|' || cache_key_part(p_categories))));
END $$;
REVOKE ALL ON FUNCTION public.control_tower_last(text[], text[], date, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.control_tower_last(text[], text[], date, text[]) TO service_role;

NOTIFY pgrst, 'reload schema';
