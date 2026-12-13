// Sinh dữ liệu LỚN trên DB TẠI MÁY (không bao giờ chạm staging) để test quy mô.
//
// Hình dạng lấy theo staging thật (13/12/2026): ~35% pallet đang tồn, ~65% đã xuất hết; số mỗi pallet
// = số thùng / pallet × số hộp / thùng (đơn vị gốc); mã đặt đúng ô cùng loại hàng (FG01, PK01…).
// Mặc định phóng lên: 25.000 pallet đang tồn (lấp gần đầy sức chứa thật) + 175.000 pallet đã xuất
// (chuyến xe, dòng xuất, sổ quét, phiếu nhập đi kèm) + 300 chuyến đang chờ xuất hôm nay / ngày mai.
//
//   node scripts/localdb/seed-big.mjs                      # sinh lại theo mặc định
//   node scripts/localdb/seed-big.mjs --active 50000 --exported 1000000 --pending 1000
//   node scripts/localdb/seed-big.mjs --reset              # chỉ xoá dữ liệu SEEDBIG
//
// Nhãn để xoá: InventoryEntry / ProductionImport .notes = 'SEEDBIG'; GroupDeliveryOrder.transport_note =
// 'SEEDBIG' (xoá kéo theo OutboundDelivery → OutboundItem → OutboundScanEntry); tem có '_BIG_'.
import { psqlLocal } from './lib.mjs'

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? Number(process.argv[i + 1]) : d }
const RESET_ONLY = process.argv.includes('--reset')
const N_ACTIVE = arg('active', 25000)
const N_EXPORTED = arg('exported', 175000)
const N_PENDING = arg('pending', 300)
const PER_TRIP = arg('per-trip', 12)          // pallet / chuyến đã xuất (xe 16–17 pallet, có chuyến chở lẻ)
const SLOT_CAP = arg('slot-cap', 30)          // ô sàn sức chứa 1.000 chỉ lấy tối đa chừng này chỗ

const RESET = `
delete from "GroupDeliveryOrder" where transport_note = 'SEEDBIG';
delete from "InventoryEntry" where notes = 'SEEDBIG';
delete from "ProductionImport" where notes = 'SEEDBIG';
`

const SEED = `
alter table "InventoryEntry" disable trigger trg_wms_notify;
alter table "InventoryEntry" disable trigger trg_fill_enqueue_entry;
alter table "InventoryEntry" disable trigger trg_wms_replan_enqueue;
alter table "ProductionImport" disable trigger user;
alter table "GroupDeliveryOrder" disable trigger user;
alter table "OutboundDelivery" disable trigger user;
alter table "OutboundItem" disable trigger user;
alter table "OutboundScanEntry" disable trigger user;

-- Mã hàng: số / pallet theo đơn vị gốc
create temp table mats on commit drop as
select id, material_code code, category, shelf_life_days,
       case when entry_unit is not null and cartons_per_pallet > 0 and units_per_carton > 0
            then cartons_per_pallet * units_per_carton else coalesce(nullif(cartons_per_pallet, 0), 200) end qty,
       case when entry_unit is not null and units_per_carton > 0 then units_per_carton else 1 end upc
from "Material" where is_active and category is not null and not coalesce(is_non_stock, false);
create temp table mats_cat on commit drop as select category, array_agg(id order by id) ids from mats group by 1;

-- Chỗ trong kho: mỗi ô kho chứa (STORAGE, có loại hàng) nở ra least(max_pallets, ${SLOT_CAP}) chỗ
create temp table slots on commit drop as
select row_number() over () rn, s.* from (
  select l.id location_id, l.warehouse_id, l.categories[1 + floor(random() * cardinality(l.categories))::int] category
  from "Location" l cross join lateral generate_series(1, least(coalesce(l.max_pallets, 1), ${SLOT_CAP})) g
  where l.is_active and coalesce(l.kind, 'STORAGE') = 'STORAGE' and cardinality(l.categories) > 0
) s join mats_cat mc using (category);
create index on slots(rn);

-- Pallet: đang tồn (chỗ ngẫu nhiên, không lặp) + đã xuất (chỗ ngẫu nhiên, có lặp — chỗ đã quay vòng)
create temp table pal on commit drop as
with act as (
  select s.location_id, s.warehouse_id, s.category, false exported,
         now() - random() * interval '120 days' imp
  from (select * from slots order by random() limit ${N_ACTIVE}) s
), ex as (
  select s.location_id, s.warehouse_id, s.category, true exported,
         now() - interval '5 days' - random() * interval '1090 days' imp
  from (select 1 + floor(random() * (select count(*) from slots))::int r from generate_series(1, ${N_EXPORTED})) g
  join slots s on s.rn = g.r
)
select gen_random_uuid()::text id, x.*, m.id material_id, m.code, m.qty, m.upc, m.shelf_life_days,
       (x.imp - random() * interval '15 days')::date pdate,
       -- xuất sau khi nhập 1–60 ngày, không quá hôm qua (có chuyến xuất cả trong tuần này)
       (x.imp + interval '1 day' + random() * least(interval '60 days', now() - x.imp - interval '2 days')) exp_ts
-- mẻ ~10 pallet cùng mã nhập liền nhau (một phiếu nhập), như ca sản xuất thật
from (select b.*, mc.ids[1 + abs(hashtext(b.warehouse_id || b.category || b.batch::text)) % cardinality(mc.ids)] mid
      from (select u.*, (row_number() over (partition by u.warehouse_id, u.category, u.exported order by u.imp) - 1) / 10 batch
            from (select * from act union all select * from ex) u) b
      join mats_cat mc using (category)) x
join mats m on m.id = x.mid;

-- Phiếu nhập: một phiếu / (kho, mã, ngày nhập)
create temp table pi on commit drop as
select gen_random_uuid()::text id, warehouse_id, material_id, imp::date d, min(imp) imp, min(location_id) location_id,
       count(*) n, sum(qty) q, row_number() over (order by imp::date, warehouse_id, material_id) seq
from pal group by warehouse_id, material_id, imp::date;
insert into "ProductionImport" (id, import_code, material_id, import_date, notes, created_at, updated_at, location_id,
  planned_pallets, planned_cartons, status, warehouse_id, source_type)
select id, 'NK' || to_char(d, 'YYMMDD') || '-' || lpad(seq::text, 6, '0'), material_id, imp, 'SEEDBIG', imp, imp, location_id,
  n, q, 'COMPLETED', warehouse_id, 'FACTORY' from pi;

insert into "InventoryEntry" (id, pallet_code, location_id, material_id, cycle, stack_layer, cartons_imported, production_date,
  status, notes, created_at, updated_at, import_order_id, machine_code, pallet_sequence_no, qa_status_id, import_date,
  cartons_remaining, cartons_reserved, warehouse_id, origin, shelf_life_days, putaway_checked)
select p.id,
  to_char(p.pdate, 'DDMMYY') || '_' || p.code || '_' || (1 + (abs(hashtext(p.id)) % 3)) || '_BIG_' || row_number() over (),
  p.location_id, p.material_id, (1 + (abs(hashtext(p.id)) % 3))::text, 1, p.qty, p.pdate,
  case when p.exported then 'EXPORTED' when random() < 0.03 then 'PARTIAL' else 'IN_STOCK' end,
  'SEEDBIG', p.imp, case when p.exported then p.exp_ts else p.imp end, pi.id, 'BIG', 1,
  (select id from "QAStatus" where code = 'OK'), p.imp,
  case when p.exported then 0 else p.qty end, 0, p.warehouse_id, 'IMPORT', p.shelf_life_days, true
from pal p join pi on pi.warehouse_id = p.warehouse_id and pi.material_id = p.material_id and pi.d = p.imp::date;
update "InventoryEntry" e set cartons_remaining = greatest(p.upc, p.upc * floor(random() * (p.qty / p.upc)))
from pal p where e.id = p.id and e.status = 'PARTIAL';

-- Chuyến đã xuất: gom pallet đã xuất theo kho + thời điểm xuất, ${PER_TRIP} pallet / chuyến
create temp table expal on commit drop as
select p.*, w.code wcode, (row_number() over (partition by p.warehouse_id order by p.exp_ts::date, p.material_id, p.exp_ts) - 1) / ${PER_TRIP} trip_no
from pal p join "Warehouse" w on w.id = p.warehouse_id where p.exported;
create temp table trips on commit drop as
select gen_random_uuid()::text id, gen_random_uuid()::text od_id, warehouse_id, wcode, trip_no,
       min(exp_ts) t0, max(exp_ts) t1, min(category) category, row_number() over () rn
from expal group by warehouse_id, wcode, trip_no;
create temp table vehs on commit drop as select row_number() over () rn, license_plate from "Vehicle" where license_plate is not null;
create temp table custs on commit drop as select row_number() over () rn, ship_to_code, name from "Customer" where ship_to_code is not null;

insert into "GroupDeliveryOrder" (id, group_code, planned_date, delivery_date, warehouse_id, status, created_at, updated_at,
  started_at, completed_at, scan_completed_at, last_scanned_at, license_plate, warehouse_type, shipto_party, origin, transport_note)
select t.id, t.wcode || '_X_' || to_char(t.t0, 'DDMMYY') || '_B' || t.rn, t.t0::date, t.t0::date, t.warehouse_id, 'COMPLETED',
  t.t0 - interval '6 hours', t.t1, t.t0, t.t1 + interval '15 minutes', t.t1, t.t1,
  v.license_plate, t.category, c.ship_to_code, 'SAP', 'SEEDBIG'
from trips t
join vehs v on v.rn = 1 + t.rn % (select count(*) from vehs)
join custs c on c.rn = 1 + (t.rn * 7) % (select count(*) from custs);
insert into "OutboundDelivery" (id, gdo_id, delivery_code, distributor_name, status, created_at, updated_at, ship_to_code)
select t.od_id, t.id, 'S9B' || to_char(t.t0, 'DDMMYY') || lpad((t.rn % 1000)::text, 3, '0'), c.name, 'COMPLETED',
  t.t0 - interval '6 hours', t.t1, c.ship_to_code
from trips t join custs c on c.rn = 1 + (t.rn * 7) % (select count(*) from custs);

create temp table items on commit drop as
select gen_random_uuid()::text id, t.od_id, e.material_id, e.code, sum(e.qty) q, min(t.t0) t0, max(t.t1) t1, e.warehouse_id, e.trip_no
from expal e join trips t on t.warehouse_id = e.warehouse_id and t.trip_no = e.trip_no
group by t.od_id, e.material_id, e.code, e.warehouse_id, e.trip_no;
insert into "OutboundItem" (id, do_id, material_id, material_code_raw, cartons_ordered, cartons_scanned, status, export_type,
  created_at, updated_at, od_refs)
select id, od_id, material_id, code, q, q, 'COMPLETED', 'XE PALLET (16-17 PALLET)', t0 - interval '6 hours', t1,
  jsonb_build_array(jsonb_build_object('od_item', '10', 'qty_base', q, 'od_number', 'S9B' || to_char(t0, 'DDMMYY')))
from items;
insert into "OutboundScanEntry" (id, item_id, inventory_entry_id, pallet_code, cartons_scanned, scanned_at, created_at, updated_at,
  is_loose_picking, production_date)
select gen_random_uuid()::text, i.id, e.id, ie.pallet_code, e.qty, e.exp_ts, e.exp_ts, e.exp_ts, false, e.pdate::text
from expal e join items i on i.warehouse_id = e.warehouse_id and i.trip_no = e.trip_no and i.material_id = e.material_id
join "InventoryEntry" ie on ie.id = e.id;

-- Chuyến đang chờ xuất hôm nay / ngày mai: mỗi chuyến 3 mã đang có tồn ở kho đó, 1–3 pallet / mã
create temp table stock_mats on commit drop as
select row_number() over () rn, warehouse_id, material_id, code, qty, category
from (select distinct p.warehouse_id, p.material_id, p.code, p.qty, p.category from pal p where not p.exported) s;
create temp table ptrips on commit drop as
select gen_random_uuid()::text id, gen_random_uuid()::text od_id, g rn,
       (current_date + (g % 2))::date d, sm.warehouse_id, sm.category
from generate_series(1, ${N_PENDING}) g
join stock_mats sm on sm.rn = 1 + (g * 37) % (select count(*) from stock_mats);
insert into "GroupDeliveryOrder" (id, group_code, planned_date, delivery_date, warehouse_id, status, created_at, updated_at,
  license_plate, warehouse_type, shipto_party, origin, transport_note)
select t.id, w.code || '_X_' || to_char(t.d, 'DDMMYY') || '_P' || t.rn, t.d, t.d, t.warehouse_id, 'PENDING', now(), now(),
  v.license_plate, t.category, c.ship_to_code, 'SAP', 'SEEDBIG'
from ptrips t join "Warehouse" w on w.id = t.warehouse_id
join vehs v on v.rn = 1 + (t.rn * 13) % (select count(*) from vehs)
join custs c on c.rn = 1 + (t.rn * 11) % (select count(*) from custs);
insert into "OutboundDelivery" (id, gdo_id, delivery_code, distributor_name, status, created_at, updated_at, ship_to_code)
select t.od_id, t.id, 'S9P' || to_char(t.d, 'DDMMYY') || lpad(t.rn::text, 4, '0'), c.name, 'PENDING', now(), now(), c.ship_to_code
from ptrips t join custs c on c.rn = 1 + (t.rn * 11) % (select count(*) from custs);
insert into "OutboundItem" (id, do_id, material_id, material_code_raw, cartons_ordered, cartons_scanned, status, export_type,
  created_at, updated_at, od_refs)
select gen_random_uuid()::text, t.od_id, sm.material_id, sm.code, sm.qty * (1 + (t.rn + k) % 3), 0, 'PENDING',
  'XE PALLET (16-17 PALLET)', now(), now(),
  jsonb_build_array(jsonb_build_object('od_item', (k * 10)::text, 'qty_base', sm.qty * (1 + (t.rn + k) % 3), 'od_number', 'S9P' || t.rn))
from ptrips t cross join generate_series(1, 3) k
join lateral (select * from stock_mats s where s.warehouse_id = t.warehouse_id
              order by (s.rn * 2654435761 + t.rn * 40503 + k * 977) % 1000003 limit 1) sm on true;

alter table "InventoryEntry" enable trigger trg_wms_notify;
alter table "InventoryEntry" enable trigger trg_fill_enqueue_entry;
alter table "InventoryEntry" enable trigger trg_wms_replan_enqueue;
alter table "ProductionImport" enable trigger user;
alter table "GroupDeliveryOrder" enable trigger user;
alter table "OutboundDelivery" enable trigger user;
alter table "OutboundItem" enable trigger user;
alter table "OutboundScanEntry" enable trigger user;
`

const SUMMARY = `
analyze "InventoryEntry"; analyze "ProductionImport"; analyze "GroupDeliveryOrder"; analyze "OutboundDelivery";
analyze "OutboundItem"; analyze "OutboundScanEntry";
select 'InventoryEntry ' || status || ': ' || count(*) from "InventoryEntry" where notes = 'SEEDBIG' group by status
union all select 'ProductionImport: ' || count(*) from "ProductionImport" where notes = 'SEEDBIG'
union all select 'GroupDeliveryOrder ' || status || ': ' || count(*) from "GroupDeliveryOrder" where transport_note = 'SEEDBIG' group by status
union all select 'OutboundItem: ' || count(*) from "OutboundItem" i join "OutboundDelivery" d on d.id = i.do_id join "GroupDeliveryOrder" g on g.id = d.gdo_id where g.transport_note = 'SEEDBIG'
union all select 'OutboundScanEntry: ' || count(*) from "OutboundScanEntry" where pallet_code like '%\\_BIG\\_%'
union all select 'DB size: ' || pg_size_pretty(pg_database_size(current_database()));
`

const t0 = Date.now()
psqlLocal(`begin;\n${RESET}\n${RESET_ONLY ? '' : SEED}\ncommit;`, undefined, { timeout: 30 * 60_000 })
console.log(psqlLocal(SUMMARY))
console.log(`seed-big ${RESET_ONLY ? 'reset' : 'xong'} sau ${((Date.now() - t0) / 1000).toFixed(0)} giây`)
