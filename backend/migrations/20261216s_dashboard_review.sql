-- 16/12 — rà logic Dashboard · KPI · Giám sát vận hành · Chi phí kho · Cảnh báo.
--
-- 1. "Nhập hôm nay / trong kỳ" cắt theo ngày VIỆT NAM: import_date lưu UTC không offset, cắt thẳng theo date thì hàng nhập 00:00–07:00 rơi về hôm trước
--    (cùng màn, biểu đồ theo giờ lại tính đúng ngày).
-- 2. Pallet TÁCH không phải hàng nhập: pallet con kế thừa import_date của gốc và mang cartons_imported = phần tách ⇒ tách 1 pallet là số nhập, tấn/công,
--    chi phí/thùng cộng hai lần.
-- 3. SL nhập hôm nay ở Dashboard cắt theo loại kho của người xem (Giám sát vận hành đã cắt từ 29/07).
-- 4. KPI "Nhận đúng số" của hàng không tem đếm đúng phần của từng phiếu. Mức phục vụ chỉ đọc sổ sự kiện của các chuyến trong kỳ.
-- 5. Chi phí kho: kỳ đã chốt khoá ở DB (trước kiểm rồi mới ghi); lưu phiếu, nạp Excel, chép tháng trước ghi trọn trong một giao dịch.
-- 6. Quét cảnh báo: nhiều máy chủ cùng quét thì chỉ một lượt chạy (không báo chuông hai lần).
BEGIN;

-- 00:00 giờ VN của một ngày, dạng mốc UTC không offset (so với import_date / created_at / scanned_at)
CREATE OR REPLACE FUNCTION public.vn_day_start(d date) RETURNS timestamp LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $function$ SELECT d::timestamp - interval '7 hours' $function$;

CREATE OR REPLACE FUNCTION public.dashboard_stats(p_warehouse_ids text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
with inv as (
  select
    w.id                           as warehouse_id,
    w.name                         as warehouse_name,
    w.inventory_mode               as inventory_mode,
    coalesce(m.category, 'Khác')   as category,
    count(*)                       as pallets,
    coalesce(sum(ie.cartons_remaining / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as cartons,
    count(distinct ie.material_id) as materials
  from "InventoryEntry" ie
  join "Warehouse" w on w.id = ie.warehouse_id::text
  left join "Material" m on m.id = ie.material_id
  where ie.cartons_remaining > 0
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or m.category is null or m.category = any(p_categories))
  group by w.id, w.name, w.inventory_mode, coalesce(m.category, 'Khác')
),
-- Tồn tách theo ĐƠN VỊ HIỂN THỊ — cùng phạm vi + cùng công thức quy đổi với `inv`
by_unit as (
  select
    case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0
         then m.entry_unit else coalesce(m.base_unit, 'CAR') end as unit,
    count(*)                       as pallets,
    coalesce(sum(ie.cartons_remaining / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as qty,
    count(distinct ie.material_id) as materials
  from "InventoryEntry" ie
  join "Warehouse" w on w.id = ie.warehouse_id::text
  left join "Material" m on m.id = ie.material_id
  where ie.cartons_remaining > 0
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or m.category is null or m.category = any(p_categories))
  group by 1
),
tin as (
  select count(*) as inbound_orders
  from "ProductionImport" pi
  where pi.import_date >= vn_day_start(p_today) and pi.import_date < vn_day_start(p_today + 1)
    and (p_warehouse_ids is null or pi.warehouse_id = any(p_warehouse_ids))
    and (p_categories is null or pi.warehouse_type is null or pi.warehouse_type = any(p_categories))
),
tin_cartons as (
  select coalesce(sum(ie.cartons_imported / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as inbound_cartons
  from "InventoryEntry" ie
  left join "Material" m on m.id = ie.material_id
  where ie.import_date >= vn_day_start(p_today) and ie.import_date < vn_day_start(p_today + 1) and coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or m.category is null or m.category = any(p_categories))
),
tout as (
  select
    count(distinct g.id)                   as outbound_gdos,
    coalesce(sum(oi.cartons_ordered / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as outbound_planned,
    coalesce(sum(oi.cartons_scanned / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as outbound_scanned
  from "GroupDeliveryOrder" g
  left join "OutboundDelivery" d on d.gdo_id = g.id
  left join "OutboundItem" oi on oi.do_id = d.id
  left join "Material" m on m.id = oi.material_id
  where g.delivery_date = p_today
    and g.status <> 'CANCELLED'
    and (p_warehouse_ids is null or g.warehouse_id = any(p_warehouse_ids))
    and (p_categories is null or g.warehouse_type is null or wt_cats(g.warehouse_type) && p_categories)
)
select jsonb_build_object(
  'inventory', coalesce(
    (select jsonb_agg(to_jsonb(inv.*) order by inv.warehouse_name, inv.category) from inv),
    '[]'::jsonb
  ),
  'by_unit', coalesce(
    (select jsonb_agg(to_jsonb(b.*) order by b.qty desc) from by_unit b),
    '[]'::jsonb
  ),
  'today', (
    select to_jsonb(t.*) || to_jsonb(tc.*) || to_jsonb(o.*)
    from tin t, tin_cartons tc, tout o
  )
);
$function$;

CREATE OR REPLACE FUNCTION public.control_tower_stats(p_warehouse_ids text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_today date DEFAULT NULL::date, p_material_codes text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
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
out_cartons as (
  select coalesce(sum(oi.cartons_ordered / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as planned,
         coalesce(sum(oi.cartons_scanned / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as scanned,
         coalesce(sum(oi.loose_picking   / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as loose_planned
  from gdo_today g
  join "OutboundDelivery" d on d.gdo_id = g.id
  join "OutboundItem" oi on oi.do_id = d.id
  left join "Material" m on m.id = oi.material_id
),
loose_scan as (
  select coalesce(sum(ose.cartons_scanned / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as loose_scanned
  from gdo_today g
  join "OutboundDelivery" d on d.gdo_id = g.id
  join "OutboundItem" oi on oi.do_id = d.id
  join "OutboundScanEntry" ose on ose.item_id = oi.id
  left join "Material" m on m.id = oi.material_id
  where ose.is_loose_picking
),
out_mat_rows as (
  select coalesce(m.material_code, oi.material_code_raw, '—') as code,
         coalesce(m.short_name, oi.material_code_raw, '—')    as name,
         coalesce(m.category, 'Khác')                         as category,
         sum(oi.cartons_ordered / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)) as ordered,
         sum(oi.cartons_scanned / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)) as scanned,
         sum(oi.loose_picking   / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)) as loose
  from gdo_today g
  join "OutboundDelivery" d on d.gdo_id = g.id
  join "OutboundItem" oi on oi.do_id = d.id
  left join "Material" m on m.id = oi.material_id
  where (p_material_codes is null
         or coalesce(m.material_code, oi.material_code_raw) = any(p_material_codes))
  group by 1, 2, 3
),
out_by_mat as (
  select
    (select count(*) from out_mat_rows)                                          as n_materials,
    (select count(*) from out_mat_rows where scanned >= ordered and ordered > 0) as n_done,
    (select count(*) from out_mat_rows where scanned < ordered)                  as n_short,
    coalesce((select jsonb_agg(to_jsonb(t.*) order by (t.ordered - t.scanned) desc, t.ordered desc)
      from (select * from out_mat_rows order by (ordered - scanned) desc, ordered desc limit 30) t), '[]'::jsonb) as list
),
in_mat_rows as (
  select coalesce(m.material_code, '—') as code,
         coalesce(m.short_name, '—')    as name,
         coalesce(m.category, 'Khác')   as category,
         -- Đơn vị THẬT của số ở cột SL: mã có quy cách thùng → entry_unit (số là thùng quy đổi);
         -- mã không quy cách → base_unit (số là base thô: EA/KG) — FE in kèm để không đọc nhầm.
         case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0
              then m.entry_unit else m.base_unit end as unit,
         count(*)                              as pallets,
         coalesce(sum(ie.cartons_imported / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as cartons
  from "InventoryEntry" ie
  left join "Material" m on m.id = ie.material_id
  where ie.import_date >= vn_day_start(p_today) and ie.import_date < vn_day_start(p_today + 1) and coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or m.category is null or m.category = any(p_categories))
    and (p_material_codes is null or m.material_code = any(p_material_codes))
  group by 1, 2, 3, 4
),
in_by_mat as (
  select
    (select count(*) from in_mat_rows) as n_materials,
    coalesce((select jsonb_agg(to_jsonb(t.*) order by t.cartons desc)
      from (select * from in_mat_rows order by cartons desc limit 30) t), '[]'::jsonb) as list
),
out_active as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'group_code', t.group_code, 'status', t.status, 'plate', t.license_plate,
    'warehouse_name', t.wname, 'planned', t.planned, 'scanned', t.scanned, 'started_at', t.started_at,
    'npp', t.npp, 'n_materials', t.n_mats,
    'warehouse_type', t.warehouse_type, 'export_type', t.export_type
  ) order by t.started_at desc nulls last), '[]'::jsonb) as list
  from (
    select g.id, g.group_code, g.status, g.license_plate, g.started_at, g.warehouse_type, w.name as wname,
           coalesce(sum(oi.cartons_ordered / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as planned,
           coalesce(sum(oi.cartons_scanned / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as scanned,
           string_agg(distinct d.distributor_name, ', ')            as npp,
           string_agg(distinct oi.export_type, ', ')                as export_type,
           count(distinct coalesce(oi.material_id, oi.material_code_raw)) as n_mats
    from gdo_today g
    left join "Warehouse" w on w.id = g.warehouse_id
    left join "OutboundDelivery" d on d.gdo_id = g.id
    left join "OutboundItem" oi on oi.do_id = d.id
    left join "Material" m on m.id = oi.material_id
    where g.status in ('IN_PROGRESS', 'PAUSED')
    group by g.id, g.group_code, g.status, g.license_plate, g.started_at, g.warehouse_type, w.name
    order by g.started_at desc nulls last limit 40
  ) t
),
inb as (
  select count(*) as orders
  from "ProductionImport" pi
  where pi.import_date >= vn_day_start(p_today) and pi.import_date < vn_day_start(p_today + 1)
    and (p_warehouse_ids is null or pi.warehouse_id = any(p_warehouse_ids))
    and (p_categories is null or pi.warehouse_type is null or pi.warehouse_type = any(p_categories))
),
inb_pallets as (
  select count(*) as pallets,
         coalesce(sum(ie.cartons_imported / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)), 0) as cartons
  from "InventoryEntry" ie
  left join "Material" m on m.id = ie.material_id
  where ie.import_date >= vn_day_start(p_today) and ie.import_date < vn_day_start(p_today + 1) and coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    -- FIX 29/07: thiếu dòng này → ô "Pallet nhập" đếm CẢ loại kho không được chọn
    and (p_categories is null or m.category is null or m.category = any(p_categories))
),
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
);
$function$;

CREATE OR REPLACE FUNCTION public.control_tower_resources(p_warehouse_ids text[] DEFAULT NULL::text[], p_today date DEFAULT NULL::date, p_categories text[] DEFAULT NULL::text[])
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

CREATE OR REPLACE FUNCTION public.warehouse_productivity(p_warehouse_ids text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_std_hours numeric DEFAULT 8)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
with
wh as (
  select w.id, w.name
  from "Warehouse" w
  where (p_warehouse_ids is null or w.id = any(p_warehouse_ids))
),
tin as (
  select ie.warehouse_id::text                        as wid,
         date_trunc('month', ie.import_date + interval '7 hours')::date    as mon,
         sum(case when coalesce(m.weight_kg,0) > 0
                  then ie.cartons_imported
                       / (case when coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)
                       * m.weight_kg
                  else 0 end) / 1000.0                as tons,
         count(*)                                     as pallets,
         count(*) filter (where coalesce(m.weight_kg,0) <= 0) as lines_no_weight
  from "InventoryEntry" ie
  left join "Material" m on m.id = ie.material_id
  where ie.import_date >= vn_day_start(p_from) AND ie.import_date < vn_day_start(p_to + 1) and coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
    and (p_warehouse_ids is null or ie.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or m.category is null or m.category = any(p_categories))
  group by 1, 2
),
tout as (
  select g.warehouse_id::text                         as wid,
         date_trunc('month', g.delivery_date)::date   as mon,
         sum(case when coalesce(m.weight_kg,0) > 0
                  then oi.cartons_scanned
                       / (case when coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end)
                       * m.weight_kg
                  else 0 end) / 1000.0                as tons,
         count(*) filter (where coalesce(m.weight_kg,0) <= 0 and coalesce(oi.cartons_scanned,0) > 0) as lines_no_weight
  from "GroupDeliveryOrder" g
  join "OutboundDelivery" d on d.gdo_id = g.id
  join "OutboundItem" oi    on oi.do_id = d.id
  left join "Material" m    on m.id = oi.material_id
  where g.delivery_date between p_from and p_to
    and coalesce(g.status, '') <> 'CANCELLED'
    and (p_warehouse_ids is null or g.warehouse_id::text = any(p_warehouse_ids))
    and (p_categories is null or m.category is null or m.category = any(p_categories))
  group by 1, 2
),
trips as (
  select g.warehouse_id::text                         as wid,
         date_trunc('month', g.delivery_date)::date   as mon,
         count(*)                                     as trips
  from "GroupDeliveryOrder" g
  where g.delivery_date between p_from and p_to
    and g.status = 'COMPLETED'
    and (p_warehouse_ids is null or g.warehouse_id::text = any(p_warehouse_ids))
  group by 1, 2
),
lab as (
  select coalesce(a.warehouse_id, e.warehouse_id)::text as wid,
         date_trunc('month', a.work_date)::date         as mon,
         count(*) filter (where a.kind in ('CA1','CA2','CA3','HC'))                      as work_days,
         count(distinct a.employee_id) filter (where a.kind in ('CA1','CA2','CA3','HC')) as headcount,
         count(*) filter (where a.kind = 'LEAVE')                                        as leave_days,
         coalesce(sum(a.ot_hours), 0)                                                    as ot_hours,
         coalesce(sum(a.early_leave_hours), 0)                                           as early_hours
  from "Attendance" a
  left join "Employee" e on e.id = a.employee_id
  where a.work_date between p_from and p_to
    and (p_warehouse_ids is null or coalesce(a.warehouse_id, e.warehouse_id)::text = any(p_warehouse_ids))
  group by 1, 2
),
-- Chi phí: tỷ lệ ngày của THÁNG nằm trong khoảng đang xem (khoảng tròn tháng ⇒ frac = 1).
-- ⚠️ Dòng CHUNG (warehouse_id null) CHỈ lấy khi p_warehouse_ids IS NULL — xem ghi chú đầu file.
cost_raw as (
  select wc.warehouse_id                                     as wid,
         date_trunc('month', wc.period)::date                as mon,
         wc.amount * (
           greatest(0, (least(p_to, (wc.period + interval '1 month - 1 day')::date)
                        - greatest(p_from, wc.period) + 1))::numeric
           / extract(day from (wc.period + interval '1 month - 1 day'))::numeric
         )                                                   as amount,
         coalesce((li.meta->>'is_labor')::boolean, false)     as is_labor,
         (greatest(p_from, wc.period) > wc.period
          or least(p_to, (wc.period + interval '1 month - 1 day')::date) < (wc.period + interval '1 month - 1 day')::date) as partial
  from public.warehouse_costs wc
  left join "LookupValue" li on li.type = 'cost_item' and li.value = wc.cost_item
  where wc.period between date_trunc('month', p_from)::date and date_trunc('month', p_to)::date
    and (case when wc.warehouse_id is null
              then p_warehouse_ids is null
              else p_warehouse_ids is null or wc.warehouse_id = any(p_warehouse_ids) end)
),
cost_own as (
  select wid, sum(amount) as amount, sum(amount) filter (where is_labor) as labor
  from cost_raw where wid is not null group by wid
),
cost_shared as (
  select coalesce(sum(amount), 0) as amount, coalesce(sum(amount) filter (where is_labor), 0) as labor
  from cost_raw where wid is null
),
-- Tháng NÀO đã có chi phí (bất kể kho nào) — để đếm tháng có hàng mà chưa khai đồng nào
cost_mon as (
  select mon from cost_raw where amount > 0 group by mon
),
cell as (
  select k.wid, k.mon,
         coalesce(tin.tons, 0)            as tons_in,
         coalesce(tout.tons, 0)           as tons_out,
         coalesce(tin.pallets, 0)         as pallets_in,
         coalesce(trips.trips, 0)         as trips,
         coalesce(lab.work_days, 0)       as work_days,
         coalesce(lab.headcount, 0)       as headcount,
         coalesce(lab.leave_days, 0)      as leave_days,
         coalesce(lab.ot_hours, 0)        as ot_hours,
         coalesce(lab.early_hours, 0)     as early_hours,
         coalesce(tin.lines_no_weight, 0) + coalesce(tout.lines_no_weight, 0) as lines_no_weight
  from (
    select wid, mon from tin
    union select wid, mon from tout
    union select wid, mon from trips
    union select wid, mon from lab
  ) k
  left join tin   on tin.wid = k.wid   and tin.mon = k.mon
  left join tout  on tout.wid = k.wid  and tout.mon = k.mon
  left join trips on trips.wid = k.wid and trips.mon = k.mon
  left join lab   on lab.wid = k.wid   and lab.mon = k.mon
  where k.wid is not null
),
per_wh as (
  select w.id                                  as warehouse_id,
         w.name                                as warehouse_name,
         coalesce(sum(c.tons_in), 0)           as tons_in,
         coalesce(sum(c.tons_out), 0)          as tons_out,
         coalesce(sum(c.pallets_in), 0)        as pallets_in,
         coalesce(sum(c.trips), 0)             as trips,
         coalesce(sum(c.work_days), 0)         as work_days,
         coalesce(max(c.headcount), 0)         as headcount,
         coalesce(sum(c.leave_days), 0)        as leave_days,
         coalesce(sum(c.ot_hours), 0)          as ot_hours,
         coalesce(sum(c.early_hours), 0)       as early_hours,
         coalesce(sum(c.lines_no_weight), 0)   as lines_no_weight,
         coalesce(max(co.amount), 0)           as cost_own,
         coalesce(max(co.labor), 0)            as cost_labor_own
  from wh w
  left join cell c    on c.wid = w.id
  left join cost_own co on co.wid = w.id
  group by w.id, w.name
),
per_mon as (
  select c.mon                          as month,
         sum(c.tons_in)                 as tons_in,
         sum(c.tons_out)                as tons_out,
         sum(c.trips)                   as trips,
         sum(c.work_days)               as work_days,
         sum(c.ot_hours)                as ot_hours,
         sum(c.early_hours)             as early_hours
  from cell c
  join wh w on w.id = c.wid
  group by c.mon
)
select jsonb_build_object(
  'from',       p_from,
  'to',         p_to,
  'std_hours',  p_std_hours,
  'categories_filtered', (p_categories is not null),
  'cost_prorated', coalesce((select bool_or(partial) from cost_raw), false),
  'cost_shared',   round(coalesce((select amount from cost_shared), 0)::numeric, 0),
  'rows', coalesce((
    select jsonb_agg(jsonb_build_object(
      'warehouse_id',    r.warehouse_id,
      'warehouse_name',  r.warehouse_name,
      'tons_in',         round(r.tons_in::numeric, 3),
      'tons_out',        round(r.tons_out::numeric, 3),
      'tons',            round((r.tons_in + r.tons_out)::numeric, 3),
      'pallets_in',      r.pallets_in,
      'trips',           r.trips,
      'work_days',       r.work_days,
      'work_hours',      round((r.work_days * p_std_hours + r.ot_hours - r.early_hours)::numeric, 2),
      'ot_hours',        round(r.ot_hours::numeric, 2),
      'early_hours',     round(r.early_hours::numeric, 2),
      'leave_days',      r.leave_days,
      'headcount',       r.headcount,
      'lines_no_weight', r.lines_no_weight,
      'cost',            round(r.cost_own::numeric, 0),
      'cost_own',        round(r.cost_own::numeric, 0),
      'cost_labor',      round(r.cost_labor_own::numeric, 0)
    ) order by (r.tons_in + r.tons_out) desc, r.warehouse_name)
    from per_wh r), '[]'::jsonb),
  'by_month', coalesce((
    select jsonb_agg(jsonb_build_object(
      'month',      to_char(p.month, 'YYYY-MM'),
      'tons_in',    round(p.tons_in::numeric, 3),
      'tons_out',   round(p.tons_out::numeric, 3),
      'tons',       round((p.tons_in + p.tons_out)::numeric, 3),
      'trips',      p.trips,
      'work_days',  p.work_days,
      'work_hours', round((p.work_days * p_std_hours + p.ot_hours - p.early_hours)::numeric, 2),
      'ot_hours',   round(p.ot_hours::numeric, 2)
    ) order by p.month)
    from per_mon p), '[]'::jsonb),
  'totals', (
    select jsonb_build_object(
      'tons_in',         round(coalesce(sum(r.tons_in), 0)::numeric, 3),
      'tons_out',        round(coalesce(sum(r.tons_out), 0)::numeric, 3),
      'tons',            round(coalesce(sum(r.tons_in + r.tons_out), 0)::numeric, 3),
      'pallets_in',      coalesce(sum(r.pallets_in), 0),
      'trips',           coalesce(sum(r.trips), 0),
      'work_days',       coalesce(sum(r.work_days), 0),
      'work_hours',      round(coalesce(sum(r.work_days * p_std_hours + r.ot_hours - r.early_hours), 0)::numeric, 2),
      'ot_hours',        round(coalesce(sum(r.ot_hours), 0)::numeric, 2),
      'early_hours',     round(coalesce(sum(r.early_hours), 0)::numeric, 2),
      'leave_days',      coalesce(sum(r.leave_days), 0),
      'headcount',       coalesce(sum(r.headcount), 0),
      'lines_no_weight', coalesce(sum(r.lines_no_weight), 0),
      'cost',            round(coalesce(sum(r.cost_own), 0)::numeric + coalesce((select amount from cost_shared), 0)::numeric, 0),
      'cost_labor',      round(coalesce(sum(r.cost_labor_own), 0)::numeric + coalesce((select labor from cost_shared), 0)::numeric, 0),
      'warehouses_no_labor', coalesce(count(*) filter (where r.work_days = 0 and (r.tons_in + r.tons_out) > 0), 0),
      'warehouses_no_cost',  coalesce(count(*) filter (where r.cost_own = 0 and (r.tons_in + r.tons_out) > 0), 0),
      -- Tháng CÓ HÀNG mà chưa khai chi phí — không có nó thì "chi phí/tấn" của kỳ nhiều tháng
      -- đọc ra rẻ giả tạo (tử số 1 tháng ÷ mẫu số 12 tháng), xem ghi chú đầu file
      'months_total',   (select count(*) from per_mon),
      'months_no_cost', (select count(*) from per_mon p
                         where (p.tons_in + p.tons_out) > 0
                           and not exists (select 1 from cost_mon cm where cm.mon = p.month))
    ) from per_wh r)
);
$function$;

CREATE OR REPLACE FUNCTION public.warehouse_kpi(p_warehouse_ids text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_std_hours numeric DEFAULT 8, p_pct_low numeric DEFAULT 30, p_slow_days integer DEFAULT 90, p_dead_days integer DEFAULT 180, p_skip_snapshot boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  v_svc  jsonb;
  v_prod jsonb;
  v_zone jsonb := '[]'::jsonb;
  v_out  jsonb;
  v_from_ts timestamptz := (p_from::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh');
  v_to_ts   timestamptz := ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh');
BEGIN
  v_svc  := service_level(p_from, p_to, p_warehouse_ids, 5);
  v_prod := warehouse_productivity(p_warehouse_ids, p_categories, p_from, p_to, p_std_hours);
  IF NOT p_skip_snapshot THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('wid', z.warehouse_id, 'used', z.used, 'cap', z.capacity)), '[]'::jsonb)
      INTO v_zone FROM zone_capacity_rows(p_warehouse_ids, p_categories) z WHERE z.capacity > 0;
  END IF;

  WITH wh AS (
    SELECT w.id, w.name FROM "Warehouse" w
     WHERE (p_warehouse_ids IS NULL OR w.id = ANY(p_warehouse_ids))
  ),
  svc AS (
    SELECT x->>'warehouse_id' AS wid,
           (x->>'trips')::numeric AS trips, (x->>'otif_trips')::numeric AS otif,
           (x->>'demand')::numeric AS demand, (x->>'shipped')::numeric AS shipped
      FROM jsonb_array_elements(coalesce(v_svc->'by_warehouse', '[]'::jsonb)) x
  ),
  prod AS (
    SELECT x->>'warehouse_id' AS wid,
           (x->>'tons')::numeric AS tons, (x->>'tons_out')::numeric AS tons_out,
           (x->>'pallets_in')::numeric AS pallets_in, (x->>'work_hours')::numeric AS work_hours,
           (x->>'ot_hours')::numeric AS ot_hours, (x->>'cost')::numeric AS cost
      FROM jsonb_array_elements(coalesce(v_prod->'rows', '[]'::jsonb)) x
  ),
  gate AS (
    SELECT gr.warehouse_id AS wid,
           sum(extract(epoch FROM (gr.exit_at - gr.entry_at)) / 60) AS num, count(*) AS den
      FROM gate_registrations gr
     WHERE gr.entry_at IS NOT NULL AND gr.exit_at > gr.entry_at
       AND gr.exit_at < gr.entry_at + interval '72 hours'
       AND gr.date BETWEEN p_from AND p_to
       AND (p_warehouse_ids IS NULL OR gr.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  load AS (
    -- started_at là timestamp KHÔNG tz lưu UTC → ép về timestamptz trước khi trừ
    SELECT g.warehouse_id AS wid,
           sum(extract(epoch FROM (g.completed_at - (g.started_at AT TIME ZONE 'UTC'))) / 60) AS num, count(*) AS den
      FROM "GroupDeliveryOrder" g
     WHERE g.status = 'COMPLETED' AND g.delivery_date BETWEEN p_from AND p_to
       AND g.started_at IS NOT NULL AND g.completed_at IS NOT NULL
       AND g.completed_at > (g.started_at AT TIME ZONE 'UTC')
       AND g.completed_at < (g.started_at AT TIME ZONE 'UTC') + interval '48 hours'
       AND (p_warehouse_ids IS NULL OR g.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  d2s AS (
    SELECT pi.warehouse_id AS wid,
           sum(extract(epoch FROM ((pi.updated_at AT TIME ZONE 'UTC') - gr.entry_at)) / 3600) AS num, count(*) AS den
      FROM "ProductionImport" pi
      JOIN gate_registrations gr ON gr.id = pi.gate_registration_id
     WHERE pi.status = 'COMPLETED' AND gr.entry_at IS NOT NULL
       AND (pi.updated_at AT TIME ZONE 'UTC') > gr.entry_at
       AND (pi.updated_at AT TIME ZONE 'UTC') < gr.entry_at + interval '14 days'
       AND pi.import_date >= vn_day_start(p_from) AND pi.import_date < vn_day_start(p_to + 1)
       AND (p_warehouse_ids IS NULL OR pi.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  recv AS (
    SELECT pi.warehouse_id AS wid,
           count(*) FILTER (WHERE coalesce(a.act, 0) = pi.planned_cartons) AS num, count(*) AS den
      FROM "ProductionImport" pi
      -- hàng không tem: nhiều phiếu cộng chung MỘT dòng tồn ⇒ phần của phiếu là posm_cartons (cùng luật receivedOfOrder)
      LEFT JOIN LATERAL (SELECT coalesce(sum(ie.cartons_imported) FILTER (WHERE ie.id::text IS DISTINCT FROM pi.posm_entry_id::text), 0)
                              + CASE WHEN pi.posm_entry_id IS NOT NULL THEN coalesce(pi.posm_cartons, 0) ELSE 0 END AS act
                           FROM "InventoryEntry" ie WHERE ie.import_order_id = pi.id) a ON true
     WHERE pi.status = 'COMPLETED' AND pi.source_type IN ('NCC', 'TRANSFER')
       AND coalesce(pi.planned_cartons, 0) > 0
       AND pi.import_date >= vn_day_start(p_from) AND pi.import_date < vn_day_start(p_to + 1)
       AND (p_warehouse_ids IS NULL OR pi.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  pa AS (
    SELECT ie.warehouse_id AS wid,
           count(*) FILTER (WHERE ie.putaway_violation IS NULL) AS num, count(*) AS den
      FROM "InventoryEntry" ie
     WHERE ie.putaway_checked
       AND ie.import_date >= vn_day_start(p_from) AND ie.import_date < vn_day_start(p_to + 1) AND coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
       AND (p_warehouse_ids IS NULL OR ie.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  st AS (
    SELECT s.warehouse_id AS wid,
           sum(abs(coalesce(s.diff, 0))) AS absdiff, sum(coalesce(s.app_qty, 0)) AS book,
           count(*) AS n, count(*) FILTER (WHERE s.location_changed_to IS NULL) AS loc_ok
      FROM "StocktakeLog" s
     WHERE s.counted_at >= v_from_ts AND s.counted_at < v_to_ts
       AND (p_warehouse_ids IS NULL OR s.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  cc AS (
    SELECT l.warehouse_id AS wid,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM "StocktakeLog" s WHERE s.location_id = l.id AND s.counted_at >= v_from_ts AND s.counted_at < v_to_ts)) AS num,
           count(*) AS den
      FROM "Location" l
     WHERE l.is_active AND l.requires_stocktake AND coalesce(l.kind, 'STORAGE') = 'STORAGE'
       AND (p_warehouse_ids IS NULL OR l.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  fefo AS (
    SELECT ie.warehouse_id AS wid,
           count(*) FILTER (WHERE NOT se.rotation_violation) AS num, count(*) AS den
      FROM "OutboundScanEntry" se
      JOIN "InventoryEntry" ie ON ie.id = se.inventory_entry_id
     WHERE se.rotation_violation IS NOT NULL
       AND (se.scanned_at AT TIME ZONE 'UTC') >= v_from_ts AND (se.scanned_at AT TIME ZONE 'UTC') < v_to_ts
       AND (p_warehouse_ids IS NULL OR ie.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  -- ẢNH CHỤP TỒN HIỆN TẠI (không theo kỳ) — lọc loại hàng null-inclusive như mọi nơi
  stock AS (
    SELECT ie.warehouse_id AS wid, ie.location_id, ie.material_id, ie.cartons_remaining AS qty, ie.status,
           ie.import_date, ie.production_date, ie.expiry_date,
           coalesce(ie.shelf_life_days, m.shelf_life_days) AS sl,
           q.code AS qa, m.weight_kg, m.units_per_carton AS upc
      FROM "InventoryEntry" ie
      LEFT JOIN "Material" m ON m.id = ie.material_id
      LEFT JOIN "QAStatus" q ON q.id = ie.qa_status_id
     WHERE NOT p_skip_snapshot
       AND ie.cartons_remaining > 0
       AND ie.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')
       AND (p_warehouse_ids IS NULL OR ie.warehouse_id = ANY(p_warehouse_ids))
       AND (p_categories IS NULL OR m.category IS NULL OR m.category = ANY(p_categories))
  ),
  lastout AS (
    SELECT ie.warehouse_id AS wid, ie.material_id, max(se.scanned_at)::date AS last_d
      FROM "OutboundScanEntry" se
      JOIN "InventoryEntry" ie ON ie.id = se.inventory_entry_id
     WHERE NOT p_skip_snapshot
       AND se.scanned_at >= (v_today - p_dead_days)::timestamp
       AND (p_warehouse_ids IS NULL OR ie.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1, 2
  ),
  stk AS (
    SELECT s.wid,
           count(*) AS n,
           count(*) FILTER (WHERE s.status = 'QUARANTINE' OR (s.qa IS NOT NULL AND s.qa <> 'OK')) AS blocked,
           count(*) FILTER (WHERE p.pct IS NOT NULL AND p.pct < p_pct_low) AS risk,
           count(*) FILTER (WHERE s.import_date < (v_today - p_slow_days)
                              AND (lo.last_d IS NULL OR lo.last_d < v_today - p_slow_days)) AS slow,
           count(*) FILTER (WHERE s.import_date < (v_today - p_dead_days)
                              AND (lo.last_d IS NULL OR lo.last_d < v_today - p_dead_days)) AS dead,
           sum(CASE WHEN coalesce(s.weight_kg, 0) > 0
                    THEN s.qty / (CASE WHEN coalesce(s.upc, 0) > 0 THEN s.upc ELSE 1 END) * s.weight_kg
                    ELSE 0 END) / 1000.0 AS tons
      FROM stock s
      LEFT JOIN lastout lo ON lo.wid = s.wid AND lo.material_id = s.material_id
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN s.expiry_date IS NOT NULL AND s.production_date IS NOT NULL AND s.expiry_date > s.production_date::date
            THEN 100.0 * (s.expiry_date - v_today) / (s.expiry_date - s.production_date::date)
          WHEN s.expiry_date IS NOT NULL AND coalesce(s.sl, 0) > 0
            THEN 100.0 * (s.expiry_date - v_today) / s.sl
          WHEN s.production_date IS NOT NULL AND coalesce(s.sl, 0) > 0
            THEN 100.0 * ((s.production_date::date + s.sl) - v_today) / s.sl
          ELSE NULL END AS pct
      ) p
     GROUP BY 1
  ),
  -- Sức chứa vị trí: dùng KHÔNG lọc loại hàng (chỗ chứa là vật lý)
  used AS (
    SELECT ie.location_id, count(*) AS n
      FROM "InventoryEntry" ie
     WHERE NOT p_skip_snapshot
       AND ie.cartons_remaining > 0 AND ie.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')
       AND (p_warehouse_ids IS NULL OR ie.warehouse_id = ANY(p_warehouse_ids))
     GROUP BY 1
  ),
  -- Sức chứa 1..1000 mới coi là KHAI THẬT. Đo staging 08/09: Bàu Bàng có 479 vị trí sàn khai 200.000 /
  -- 1.000.000 nghĩa là "không giới hạn" — cộng vào mẫu số thì % sử dụng của kho về 0,2% (vô nghĩa).
  -- Vị trí như vậy vẫn đếm ở "vị trí trống", chỉ loại khỏi % chỗ pallet + tràn chỗ; số bị loại trả về
  -- `loc_uncapped` để màn hình nói ra.
  locs AS (
    SELECT l.warehouse_id AS wid,
           CASE WHEN l.max_pallets BETWEEN 1 AND 1000 THEN l.max_pallets END AS cap,
           coalesce(u.n, 0) AS used
      FROM "Location" l LEFT JOIN used u ON u.location_id = l.id
     WHERE NOT p_skip_snapshot
       AND l.is_active AND coalesce(l.kind, 'STORAGE') = 'STORAGE'
       AND (p_warehouse_ids IS NULL OR l.warehouse_id = ANY(p_warehouse_ids))
  ),
  loc AS (
    SELECT wid,
           sum(least(used, cap)) FILTER (WHERE cap IS NOT NULL) AS used_cap,
           sum(cap) FILTER (WHERE cap IS NOT NULL) AS cap,
           count(*) FILTER (WHERE used = 0) AS empty, count(*) AS n,
           sum(greatest(used - cap, 0)) FILTER (WHERE cap IS NOT NULL) AS over_n,
           sum(used) FILTER (WHERE cap IS NOT NULL) AS used_all,
           count(*) FILTER (WHERE cap IS NULL) AS uncapped
      FROM locs GROUP BY 1
  ),
  zone AS (
    SELECT x->>'wid' AS wid, sum((x->>'used')::numeric) AS used, sum((x->>'cap')::numeric) AS cap
      FROM jsonb_array_elements(v_zone) x GROUP BY 1
  ),
  pick AS (
    SELECT g.warehouse_id AS wid,
           sum(qty_entry_decimal(coalesce(oi.cartons_scanned, 0), m.entry_unit, m.units_per_carton)) AS cases,
           count(*) FILTER (WHERE coalesce(oi.cartons_scanned, 0) > 0) AS lines
      FROM "GroupDeliveryOrder" g
      JOIN "OutboundDelivery" d ON d.gdo_id = g.id
      JOIN "OutboundItem" oi    ON oi.do_id = d.id
      LEFT JOIN "Material" m    ON m.id = oi.material_id
     WHERE g.delivery_date BETWEEN p_from AND p_to AND coalesce(g.status, '') <> 'CANCELLED'
       AND (p_warehouse_ids IS NULL OR g.warehouse_id = ANY(p_warehouse_ids))
       AND (p_categories IS NULL OR m.category IS NULL OR m.category = ANY(p_categories))
     GROUP BY 1
  ),
  cin AS (
    SELECT ie.warehouse_id AS wid,
           sum(qty_entry_decimal(coalesce(ie.cartons_imported, 0), m.entry_unit, m.units_per_carton)) AS cases
      FROM "InventoryEntry" ie LEFT JOIN "Material" m ON m.id = ie.material_id
     WHERE ie.import_date >= vn_day_start(p_from) AND ie.import_date < vn_day_start(p_to + 1) AND coalesce(ie.origin, 'IMPORT') <> 'SPLIT'
       AND (p_warehouse_ids IS NULL OR ie.warehouse_id = ANY(p_warehouse_ids))
       AND (p_categories IS NULL OR m.category IS NULL OR m.category = ANY(p_categories))
     GROUP BY 1
  ),
  per AS (
    SELECT w.id AS wid, w.name,
      jsonb_build_object(
        'otif',          jsonb_build_object('num', s.otif,               'den', s.trips),
        'fill',          jsonb_build_object('num', s.shipped,            'den', s.demand),
        'gate_dwell',    jsonb_build_object('num', ga.num,               'den', ga.den),
        'loading',       jsonb_build_object('num', ld.num,               'den', ld.den),
        'dock_to_stock', jsonb_build_object('num', d.num,                'den', d.den),
        'recv_acc',      jsonb_build_object('num', rc.num,               'den', rc.den),
        'unload_prod',   jsonb_build_object('num', pr.pallets_in,        'den', pr.work_hours),
        'putaway_acc',   jsonb_build_object('num', pa.num,               'den', pa.den),
        'inv_acc',       jsonb_build_object('num', st.book - st.absdiff, 'den', st.book),
        'loc_acc',       jsonb_build_object('num', st.loc_ok,            'den', st.n),
        'cc_compl',      jsonb_build_object('num', cc.num,               'den', cc.den),
        'fefo',          jsonb_build_object('num', fe.num,               'den', fe.den),
        'blocked',       jsonb_build_object('num', sk.blocked,           'den', sk.n),
        'expiry_risk',   jsonb_build_object('num', sk.risk,              'den', sk.n),
        'slow',          jsonb_build_object('num', sk.slow,              'den', sk.n),
        'dead',          jsonb_build_object('num', sk.dead,              'den', sk.n),
        'doh',           jsonb_build_object('num', sk.tons,              'den', pr.tons_out),
        'turnover',      jsonb_build_object('num', sk.tons,              'den', pr.tons_out),
        'util_zone',     jsonb_build_object('num', z.used,               'den', z.cap),
        'util_pos',      jsonb_build_object('num', lc.used_cap,          'den', lc.cap),
        'empty_loc',     jsonb_build_object('num', lc.empty,             'den', lc.n),
        'overflow',      jsonb_build_object('num', lc.over_n,            'den', lc.used_all),
        'pick_prod',     jsonb_build_object('num', pk.cases,             'den', pr.work_hours),
        'pick_lines',    jsonb_build_object('num', pk.lines,             'den', pr.work_hours),
        'labor_prod',    jsonb_build_object('num', pr.tons,              'den', pr.work_hours),
        'ot_rate',       jsonb_build_object('num', pr.ot_hours,          'den', pr.work_hours),
        'cost_case',     jsonb_build_object('num', pr.cost,              'den', coalesce(pk.cases, 0) + coalesce(ci.cases, 0))
      ) AS m
      FROM wh w
      LEFT JOIN svc  s  ON s.wid  = w.id
      LEFT JOIN prod pr ON pr.wid = w.id
      LEFT JOIN gate ga ON ga.wid = w.id
      LEFT JOIN load ld ON ld.wid = w.id
      LEFT JOIN d2s  d  ON d.wid  = w.id
      LEFT JOIN recv rc ON rc.wid = w.id
      LEFT JOIN pa      ON pa.wid = w.id
      LEFT JOIN st      ON st.wid = w.id
      LEFT JOIN cc      ON cc.wid = w.id
      LEFT JOIN fefo fe ON fe.wid = w.id
      LEFT JOIN stk  sk ON sk.wid = w.id
      LEFT JOIN zone z  ON z.wid  = w.id
      LEFT JOIN loc  lc ON lc.wid = w.id
      LEFT JOIN pick pk ON pk.wid = w.id
      LEFT JOIN cin  ci ON ci.wid = w.id
  ),
  tot AS (
    SELECT e.key, sum((e.value->>'num')::numeric) AS num, sum((e.value->>'den')::numeric) AS den
      FROM per, jsonb_each(per.m) e
     GROUP BY e.key
  )
  SELECT jsonb_build_object(
    'from', p_from, 'to', p_to, 'days', (p_to - p_from + 1),
    'pct_low', p_pct_low, 'slow_days', p_slow_days, 'dead_days', p_dead_days,
    'by_warehouse', coalesce((SELECT jsonb_agg(jsonb_build_object('warehouse_id', wid, 'warehouse_name', name, 'm', m) ORDER BY name) FROM per), '[]'::jsonb),
    'totals', coalesce((SELECT jsonb_object_agg(key, jsonb_build_object('num', num, 'den', den)) FROM tot), '{}'::jsonb),
    -- chi phí CHUNG (chưa gán kho) chỉ có khi xem toàn phạm vi — cộng vào tử số tổng, không vào kho nào
    'cost_shared', coalesce((v_prod->>'cost_shared')::numeric, 0),
    'lines_no_weight', coalesce((v_prod->'totals'->>'lines_no_weight')::numeric, 0),
    'loc_uncapped', coalesce((SELECT sum(uncapped) FROM loc), 0),
    'warehouses_no_labor', coalesce((v_prod->'totals'->>'warehouses_no_labor')::numeric, 0),
    'categories_filtered', (p_categories IS NOT NULL)
  ) INTO v_out;

  RETURN v_out;
END;
$function$;

CREATE OR REPLACE FUNCTION public.service_level(p_from date, p_to date, p_wh_ids text[] DEFAULT NULL::text[], p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE v_out jsonb; v_lim int := least(greatest(coalesce(p_limit, 20), 5), 100);
BEGIN
  WITH trips AS (
    SELECT g.id, g.group_code, g.warehouse_id, g.delivery_date, g.completed_at,
           w.name AS warehouse_name,
           (g.completed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= g.delivery_date AS on_time
      FROM "GroupDeliveryOrder" g
      LEFT JOIN "Warehouse" w ON w.id = g.warehouse_id
     WHERE g.status = 'COMPLETED'
       AND g.delivery_date BETWEEN p_from AND p_to
       AND (p_wh_ids IS NULL OR g.warehouse_id = ANY(p_wh_ids))
  ),
  red AS (
    SELECT e.group_code, coalesce(e.do_number, '') AS do_number, e.material_code,
           sum(e.old_value::numeric - e.new_value::numeric) AS cut
      FROM outbound_events e
     WHERE e.event_type IN ('QTY_REDUCED_TO_ACTUAL', 'QTY_REDUCED')
       AND e.group_code IN (SELECT t.group_code FROM trips t)
       AND e.old_value ~ '^[0-9.]+$' AND e.new_value ~ '^[0-9.]+$'
     GROUP BY 1, 2, 3
  ),
  raw_lines AS (
    SELECT t.id AS trip_id, t.group_code, t.warehouse_id, t.warehouse_name, t.on_time,
           coalesce(d.delivery_code, '') AS do_number,
           oi.material_code_raw AS material_code,
           sum(coalesce(oi.cartons_scanned, 0))::numeric AS shipped,
           sum(oi.cartons_ordered)::numeric              AS ordered
      FROM trips t
      JOIN "OutboundDelivery" d ON d.gdo_id = t.id
      JOIN "OutboundItem" oi    ON oi.do_id = d.id
     GROUP BY 1, 2, 3, 4, 5, 6, 7
  ),
  lines AS (
    SELECT l.trip_id, l.group_code, l.warehouse_id, l.warehouse_name, l.on_time,
           l.material_code, l.shipped,
           l.ordered + coalesce(r.cut, 0) AS demand
      FROM raw_lines l
      LEFT JOIN red r
             ON r.group_code = l.group_code
            AND r.do_number  = l.do_number
            AND r.material_code = l.material_code
  ),
  by_trip AS (
    SELECT trip_id, group_code, warehouse_id, warehouse_name, on_time,
           sum(demand) AS demand, sum(shipped) AS shipped,
           bool_and(shipped >= demand) AS in_full
      FROM lines GROUP BY 1, 2, 3, 4, 5
  )
  SELECT jsonb_build_object(
    'summary', (
      SELECT jsonb_build_object(
        'trips',        count(*),
        'lines',        (SELECT count(*) FROM lines),
        'lines_short',  (SELECT count(*) FROM lines WHERE shipped < demand),
        'demand',       coalesce((SELECT sum(demand)  FROM lines), 0),
        'shipped',      coalesce((SELECT sum(shipped) FROM lines), 0),
        'fill_rate',    CASE WHEN coalesce((SELECT sum(demand) FROM lines), 0) > 0
                             THEN round(100.0 * (SELECT sum(shipped) FROM lines) / (SELECT sum(demand) FROM lines), 1)
                             ELSE NULL END,
        'on_time_pct',  CASE WHEN count(*) > 0 THEN round(100.0 * count(*) FILTER (WHERE on_time) / count(*), 1) ELSE NULL END,
        'in_full_pct',  CASE WHEN count(*) > 0 THEN round(100.0 * count(*) FILTER (WHERE in_full) / count(*), 1) ELSE NULL END,
        'otif_pct',     CASE WHEN count(*) > 0 THEN round(100.0 * count(*) FILTER (WHERE on_time AND in_full) / count(*), 1) ELSE NULL END,
        'avg_stars',    (SELECT round(avg(rr.stars)::numeric, 2) FROM receipt_ratings rr
                          JOIN trips t2 ON t2.id = rr.gdo_id),
        'rated_trips',  (SELECT count(*) FROM receipt_ratings rr JOIN trips t2 ON t2.id = rr.gdo_id),
        'ratable_trips', (SELECT count(*) FROM trips t3
                           WHERE EXISTS (SELECT 1 FROM "TmsOrder" o
                                          WHERE o.transfer_gdo_id = t3.id
                                            AND coalesce(o.delivery_mode, '') <> 'SELF'))
      ) FROM by_trip
    ),
    'by_warehouse', coalesce((
      SELECT jsonb_agg(x ORDER BY (x->>'trips')::int DESC) FROM (
        SELECT jsonb_build_object(
          'warehouse_id', warehouse_id, 'warehouse_name', coalesce(warehouse_name, '(không rõ)'),
          'trips', count(*),
          -- 08/09: SỐ ĐẾM để tab KPI gộp tổng theo Σ, không cộng %
          'on_time_trips', count(*) FILTER (WHERE on_time),
          'in_full_trips', count(*) FILTER (WHERE in_full),
          'otif_trips',    count(*) FILTER (WHERE on_time AND in_full),
          'on_time_pct', round(100.0 * count(*) FILTER (WHERE on_time) / count(*), 1),
          'in_full_pct', round(100.0 * count(*) FILTER (WHERE in_full) / count(*), 1),
          'demand', sum(demand), 'shipped', sum(shipped),
          'fill_rate', CASE WHEN sum(demand) > 0 THEN round(100.0 * sum(shipped) / sum(demand), 1) ELSE NULL END
        ) x
        FROM by_trip GROUP BY warehouse_id, warehouse_name
      ) s), '[]'::jsonb),
    'top_short', coalesce((
      SELECT jsonb_agg(x ORDER BY (x->>'missing')::numeric DESC) FROM (
        SELECT jsonb_build_object(
          'material_code', material_code, 'lines', count(*),
          'missing', sum(demand - shipped), 'demand', sum(demand)
        ) x
        FROM lines WHERE shipped < demand
        GROUP BY material_code ORDER BY sum(demand - shipped) DESC LIMIT v_lim
      ) s), '[]'::jsonb)
  ) INTO v_out;

  RETURN v_out;
END $function$;

-- ── Chi phí kho ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.warehouse_cost_lock_key(p_wh text, p_period date) RETURNS bigint LANGUAGE sql IMMUTABLE AS $function$ SELECT hashtextextended('cost:' || coalesce(p_wh, '*') || ':' || to_char(p_period, 'YYYYMM'), 0) $function$;

CREATE OR REPLACE FUNCTION public.warehouse_cost_period_open() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE r record;
BEGIN
  -- kiểm cả chỗ cũ lẫn chỗ mới: chuyển dòng ra khỏi kỳ đã chốt cũng là sửa chứng từ đã chốt
  FOR r IN SELECT DISTINCT x.wh, x.pe FROM (VALUES
             (CASE WHEN TG_OP <> 'INSERT' THEN OLD.warehouse_id END, CASE WHEN TG_OP <> 'INSERT' THEN OLD.period END),
             (CASE WHEN TG_OP <> 'DELETE' THEN NEW.warehouse_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.period END)) x(wh, pe) WHERE x.pe IS NOT NULL
  LOOP
    PERFORM pg_advisory_xact_lock_shared(warehouse_cost_lock_key(r.wh, r.pe));   -- người chốt giữ bản độc quyền ⇒ chốt và ghi không chen nhau
    IF EXISTS (SELECT 1 FROM warehouse_cost_locks l WHERE l.period = r.pe AND l.warehouse_id IS NOT DISTINCT FROM r.wh) THEN
      RAISE EXCEPTION 'PERIOD_LOCKED: Kỳ % của kho này ĐÃ CHỐT — mở lại kỳ mới ghi được', to_char(r.pe, 'MM/YYYY') USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_warehouse_cost_period_open ON warehouse_costs;
CREATE TRIGGER trg_warehouse_cost_period_open BEFORE INSERT OR UPDATE OR DELETE ON warehouse_costs FOR EACH ROW EXECUTE FUNCTION public.warehouse_cost_period_open();

CREATE OR REPLACE FUNCTION public.warehouse_cost_lock_wait() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(warehouse_cost_lock_key(NEW.warehouse_id, NEW.period));
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_warehouse_cost_lock_wait ON warehouse_cost_locks;
CREATE TRIGGER trg_warehouse_cost_lock_wait BEFORE INSERT ON warehouse_cost_locks FOR EACH ROW EXECUTE FUNCTION public.warehouse_cost_lock_wait();

-- Lưu trọn phiếu (kho × kỳ). p_base = [{cost_item, updated_at}] lúc mở phiếu: phiếu đã bị người khác lưu ⇒ báo, không xoá mất dòng họ vừa thêm. NULL = không kiểm.
CREATE OR REPLACE FUNCTION public.warehouse_cost_voucher_save(p_wh text, p_period date, p_lines jsonb, p_base jsonb, p_actor text) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_saved int; v_deleted int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('costvoucher:' || coalesce(p_wh, '*') || ':' || p_period::text, 0));
  IF p_base IS NOT NULL AND EXISTS (
       (SELECT c.cost_item, c.updated_at FROM warehouse_costs c WHERE c.period = p_period AND c.warehouse_id IS NOT DISTINCT FROM p_wh
        EXCEPT SELECT b->>'cost_item', (b->>'updated_at')::timestamptz FROM jsonb_array_elements(p_base) b)
       UNION ALL
       (SELECT b->>'cost_item', (b->>'updated_at')::timestamptz FROM jsonb_array_elements(p_base) b
        EXCEPT SELECT c.cost_item, c.updated_at FROM warehouse_costs c WHERE c.period = p_period AND c.warehouse_id IS NOT DISTINCT FROM p_wh)) THEN
    RAISE EXCEPTION 'CONCURRENT_SAVE: Phiếu vừa được người khác lưu — mở lại phiếu để xem số mới nhất rồi lưu lại';
  END IF;
  DELETE FROM warehouse_costs c WHERE c.period = p_period AND c.warehouse_id IS NOT DISTINCT FROM p_wh
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l WHERE l->>'cost_item' = c.cost_item);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  INSERT INTO warehouse_costs AS c (id, warehouse_id, period, cost_item, amount, note, created_at, created_by, updated_at, updated_by)
  SELECT gen_random_uuid()::text, p_wh, p_period, l->>'cost_item', (l->>'amount')::numeric, nullif(l->>'note', ''), now(), p_actor, now(), p_actor FROM jsonb_array_elements(p_lines) l
  ON CONFLICT (coalesce(warehouse_id, '*'), period, cost_item) DO UPDATE SET amount = excluded.amount, note = excluded.note, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  GET DIAGNOSTICS v_saved = ROW_COUNT;
  RETURN jsonb_build_object('saved', v_saved, 'deleted', v_deleted);
END $function$;

-- Ghi nhiều dòng chi phí. UPSERT (nạp Excel): đè số tiền, ô ghi chú trống giữ ghi chú cũ, giữ người tạo. FILL (chép tháng trước): chỉ đắp dòng còn thiếu.
CREATE OR REPLACE FUNCTION public.warehouse_cost_put(p_rows jsonb, p_mode text, p_actor text) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_ins int; v_all int;
BEGIN
  WITH w AS (
    INSERT INTO warehouse_costs AS c (id, warehouse_id, period, cost_item, amount, note, created_at, created_by, updated_at, updated_by)
    SELECT gen_random_uuid()::text, r->>'warehouse_id', (r->>'period')::date, r->>'cost_item', (r->>'amount')::numeric, nullif(r->>'note', ''), now(), p_actor, now(), p_actor
      FROM jsonb_array_elements(p_rows) r
    ON CONFLICT (coalesce(warehouse_id, '*'), period, cost_item) DO UPDATE SET amount = excluded.amount, note = coalesce(excluded.note, c.note), updated_at = excluded.updated_at, updated_by = excluded.updated_by
      WHERE p_mode = 'UPSERT'
    RETURNING (xmax = 0) AS is_new)
  SELECT count(*) FILTER (WHERE is_new), count(*) INTO v_ins, v_all FROM w;
  RETURN jsonb_build_object('inserted', v_ins, 'updated', v_all - v_ins);
END $function$;

-- ── Cảnh báo: giành lượt quét ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.alert_scan_claim(p_min_seconds int) RETURNS boolean LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  INSERT INTO dashboard_cache AS d (key, payload, computed_at) VALUES ('alert_scan', '{}'::jsonb, now())
  ON CONFLICT (key) DO UPDATE SET computed_at = excluded.computed_at WHERE d.computed_at <= now() - make_interval(secs => p_min_seconds);
  RETURN FOUND;
END $function$;

REVOKE ALL ON FUNCTION public.vn_day_start(date), public.warehouse_cost_lock_key(text, date), public.warehouse_cost_period_open(), public.warehouse_cost_lock_wait(),
  public.warehouse_cost_voucher_save(text, date, jsonb, jsonb, text), public.warehouse_cost_put(jsonb, text, text), public.alert_scan_claim(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vn_day_start(date), public.warehouse_cost_lock_key(text, date), public.warehouse_cost_period_open(), public.warehouse_cost_lock_wait(),
  public.warehouse_cost_voucher_save(text, date, jsonb, jsonb, text), public.warehouse_cost_put(jsonb, text, text), public.alert_scan_claim(int) TO service_role;

-- số đã tính theo luật cũ: bỏ, lượt mở sau tính lại
DELETE FROM public.dashboard_cache;

NOTIFY pgrst, 'reload schema';

COMMIT;
