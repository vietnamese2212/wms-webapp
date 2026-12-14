// GÓI INVARIANT — bất biến dữ liệu, READ-ONLY, chạy TRƯỚC & SAU mọi đợt test.
// Soi thẳng DB staging qua PostgREST (service key backend/.env).
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { HAS_DB, BASE, restAll, restRpc, restWrite, chunk, check, finish, looksFixture } from './lib.mjs'
import { utcMs, CI_ACCOUNT_STALE_MS } from './utcms.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

if (!HAS_DB) {
  console.error('Thiếu backend/.env (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) — không soi được DB')
  process.exit(1)
}
console.log('── GÓI INVARIANT (read-only) ──')

// 1. Tồn không âm
const neg = await restAll('InventoryEntry', 'select=id,pallet_code,cartons_remaining&cartons_remaining=lt.0')
check('Tồn kho không âm', neg.length === 0, neg.length ? `${neg.length} dòng ÂM, vd ${neg[0].pallet_code}=${neg[0].cartons_remaining}` : '')

// 1b. Trạng thái pallet KHỚP số còn — `status = EXPORTED` mà `cartons_remaining > 0` là hai cột nói
// hai chuyện: Dashboard đếm theo số còn (9.178) còn Tồn kho/sức chứa đếm theo status (9.092) nên hai
// màn cạnh nhau ra hai con số cho CÙNG một kho (đo 19/09: 86 pallet ở ô nhặt lẻ Ba Vì còn nguyên
// 6.720 hộp mà mang EXPORTED — không đường ghi nào của app tạo ra, chỉ có seed/script; nhưng app
// không có lưới nào phát hiện). Mọi RPC ghi tồn đều tự suy status từ số còn, nên ca này = có ai ghi
// tắt. Kèm mã pallet để finish() phân biệt rác fixture.
const ghost = await restAll('InventoryEntry', 'select=id,pallet_code,cartons_remaining&status=eq.EXPORTED&cartons_remaining=gt.0')
check('Pallet EXPORTED không còn số (status khớp cartons_remaining)', ghost.length === 0,
  ghost.length ? `${ghost.length} pallet — vd ${ghost.slice(0, 3).map(g => `${g.pallet_code}=${g.cartons_remaining}`).join(', ')}` : '')

// 2. Không xuất quá kế hoạch (so 2 cột — client-side)
const items = await restAll('OutboundItem', 'select=id,material_code_raw,cartons_ordered,cartons_scanned&cartons_scanned=gt.0')
const over = items.filter(i => Number(i.cartons_scanned) > Number(i.cartons_ordered))
check('Không item nào xuất quá kế hoạch', over.length === 0, over.length ? `${over.length} item, vd ${over[0].material_code_raw}: ${over[0].cartons_scanned}/${over[0].cartons_ordered}` : `soi ${items.length} item`)

// 3. TmsOrder chuyển kho không mồ côi + không TRÙNG theo GDO
const tOrders = await restAll('TmsOrder', 'select=id,order_code,transfer_gdo_id&transfer_gdo_id=not.is.null')
const gdoIds = [...new Set(tOrders.map(o => o.transfer_gdo_id))]
const foundGdo = new Set()
for (const c of chunk(gdoIds))
  for (const g of await restAll('GroupDeliveryOrder', `select=id&id=in.(${c.join(',')})`)) foundGdo.add(g.id)
const orphanOrders = tOrders.filter(o => !foundGdo.has(o.transfer_gdo_id))
check('Không lệnh chuyển kho mồ côi (GDO đã xóa)', orphanOrders.length === 0, orphanOrders.length ? `vd ${orphanOrders[0].order_code}` : `soi ${tOrders.length} lệnh`)
const cnt = new Map()
for (const o of tOrders) cnt.set(o.transfer_gdo_id, (cnt.get(o.transfer_gdo_id) ?? 0) + 1)
const dups = [...cnt.entries()].filter(([, n]) => n > 1)
check('Không GDO nào có 2+ lệnh chuyển kho (TRÙNG)', dups.length === 0, dups.length ? `${dups.length} GDO trùng lệnh` : '')

// 4. inbound_plan_lines không mồ côi (TmsOrder đã xóa)
const lines = await restAll('inbound_plan_lines', 'select=id,tms_order_id&tms_order_id=not.is.null')
const lineOrderIds = [...new Set(lines.map(l => l.tms_order_id))]
const foundOrd = new Set()
for (const c of chunk(lineOrderIds))
  for (const o of await restAll('TmsOrder', `select=id&id=in.(${c.join(',')})`)) foundOrd.add(o.id)
const orphanLines = lines.filter(l => !foundOrd.has(l.tms_order_id))
check('Không dòng kế hoạch nhập mồ côi', orphanLines.length === 0, orphanLines.length ? `${orphanLines.length} dòng` : `soi ${lines.length} dòng`)

// 5. OutboundScanEntry không mồ côi (item đã xóa)
// `pallet_code` lấy kèm để câu lỗi NÊU ĐƯỢC MÃ — không có mã thì không phân biệt nổi rác của fixture
// bộ kiểm (QA57_…) với rác thật, mà chính chỗ đó quyết định lượt CI đỏ hay chỉ ghi chú (xem finish()).
const scans = await restAll('OutboundScanEntry', 'select=id,item_id,pallet_code')
const itemIds = [...new Set(scans.map(s => s.item_id))]
const foundItem = new Set()
for (const c of chunk(itemIds))
  for (const i of await restAll('OutboundItem', `select=id&id=in.(${c.join(',')})`)) foundItem.add(i.id)
const orphanScans = scans.filter(s => !foundItem.has(s.item_id))
check('Không scan entry mồ côi', orphanScans.length === 0,
  orphanScans.length
    ? `${orphanScans.length} entry — vd ${orphanScans.slice(0, 3).map(s => s.pallet_code).join(', ')}`
    : `soi ${scans.length} entry`)

// 5b. OutboundDelivery không mồ côi (chuyến đã xóa) — probe 02/08 C5b: 2 lượt replan/upload chạy
// song song trên cùng Số xe (chuyến PENDING = xóa-tạo-lại) sinh DO trỏ chuyến vừa bị xóa. Rác này
// KHÔNG hiện ở màn nào nên chỉ invariant mới thấy; replan nay tự dọn (sweepOrphanDeliveries).
const alldos = await restAll('OutboundDelivery', 'select=id,delivery_code,gdo_id')
const doGdoIds = [...new Set(alldos.map(d => d.gdo_id).filter(Boolean))]
const aliveGdoForDos = new Set()
for (const c of chunk(doGdoIds))
  for (const g of await restAll('GroupDeliveryOrder', `select=id&id=in.(${c.join(',')})`)) aliveGdoForDos.add(g.id)
const orphanDos = alldos.filter(d => !d.gdo_id || !aliveGdoForDos.has(d.gdo_id))
check('Không DO xuất mồ côi (chuyến đã xóa)', orphanDos.length === 0,
  orphanDos.length ? `${orphanDos.length} DO — vd ${orphanDos[0].delivery_code}` : `soi ${alldos.length} DO`)

// 6. GDO COMPLETED nhưng transfer_status IN_TRANSIT phải CÓ lệnh (ngược của mồ côi)
const doneGdos = await restAll('GroupDeliveryOrder', 'select=id,group_code,status,transfer_status&transfer_status=eq.IN_TRANSIT')
const withOrder = new Set(tOrders.map(o => o.transfer_gdo_id))
const missing = doneGdos.filter(g => !withOrder.has(g.id))
check('GDO đang IN_TRANSIT đều có lệnh chuyển kho', missing.length === 0, missing.length ? `vd ${missing[0].group_code}` : `soi ${doneGdos.length} GDO`)

// 7. BIỂN SỐ đúng dạng chuẩn ^[A-Z0-9]+$ (user chốt 31/07) — DB đã có CHECK, đây là lưới thứ hai:
//    CHECK có thể bị DROP nhầm khi sửa bảng, và migration production có thể chưa apply.
//    CỐ Ý bỏ qua WeighTicket.license_plate + erp_outbound_orders.license_plate: 2 cột đó lưu
//    NGUYÊN VĂN chứng từ nguồn (dạng chuẩn của phiếu cân nằm ở license_plate_norm).
const BAD_PLATE = /[^A-Z0-9]/
for (const [table, label] of [
  ['Vehicle', 'danh mục Xe'],
  ['gate_registrations', 'Đăng ký cổng'],
  ['GroupDeliveryOrder', 'chuyến xuất'],
  ['TmsVehicleSlot', 'slot xe TMS'],
]) {
  const rows = await restAll(table, 'select=id,license_plate&license_plate=not.is.null')
  const bad = rows.filter(r => BAD_PLATE.test(r.license_plate))
  check(`Biển số ${label} đúng dạng (chỉ chữ+số, in hoa)`, bad.length === 0,
    bad.length ? `${bad.length} dòng sai, vd "${bad[0].license_plate}"` : `soi ${rows.length} dòng`)
}

// 8. CHỖ ĐÃ ĐẶT của khung giờ: cache `booked_count` phải KHỚP đếm sống.
//    `booked_count` chỉ là CACHE; DB KHÔNG có trigger nào trên TmsVehicleSlot/DeliverySlot nên
//    `recount_slot` chỉ chạy khi code GỌI TAY, mà FK order_id là ON DELETE CASCADE ⇒ bất kỳ đường
//    xoá nào quên đếm lại là khung giờ kẹt số cũ. Hậu quả đo thật 04/08: cache 2/2 trong khi chỉ
//    còn 1 xe ⇒ giao diện khoá nút "Đầy" ⇒ KHÔNG AI đặt được vào chỗ trống đó nữa, và không lượt
//    nào tự sửa. Bất biến này bắt lệch từ MỌI nguyên nhân, không riêng đường vừa vá.
//    Quy ước đếm phải khớp RPC: dòng không biển = 1 chỗ; dòng có biển = số biển DISTINCT.
{
  const slots = await restAll('DeliverySlot', 'select=id,date,time_from,booked_count,max_vehicles')
  const vslots = await restAll('TmsVehicleSlot', 'select=slot_id,license_plate,status&slot_id=not.is.null')
  const bySlot = new Map()
  for (const v of vslots) {
    if (!['BOOKED', 'ARRIVED', 'DONE'].includes(v.status)) continue
    const g = bySlot.get(v.slot_id) ?? { noPlate: 0, plates: new Set() }
    if (v.license_plate) g.plates.add(v.license_plate); else g.noPlate++
    bySlot.set(v.slot_id, g)
  }
  const lech = slots.filter(s => {
    const g = bySlot.get(s.id)
    return Number(s.booked_count) !== ((g?.noPlate ?? 0) + (g?.plates.size ?? 0))
  })
  check('Chỗ đã đặt của khung giờ khớp đếm sống (không có khung "kẹt Đầy")', lech.length === 0,
    lech.length ? `${lech.length} khung lệch, vd ${lech[0].date} ${lech[0].time_from} cache=${lech[0].booked_count}` : `soi ${slots.length} khung`)
  const vuot = slots.filter(s => Number(s.booked_count) > Number(s.max_vehicles))
  check('Không khung giờ nào vượt sức chứa', vuot.length === 0,
    vuot.length ? `vd ${vuot[0].date} ${vuot[0].time_from} ${vuot[0].booked_count}/${vuot[0].max_vehicles}` : `soi ${slots.length} khung`)
}

// 9. LỆNH FILL (hạ hàng xuống vị trí nhặt lẻ) — 3 bất biến cấu trúc (v3 05/08: lệnh theo DATE,
//    KHÔNG ghim tem — bất biến (a) đổi khóa theo mô hình mới).
//    (a) MỘT (kho, ngày xuất, mã, date) chỉ được có MỘT dòng đang treo: hai dòng trùng khóa
//        nghĩa là hai người cùng ra lệnh một việc — "đang về" bị đếm đôi, phần "thiếu" tụt oan.
//        DB có unique index `uq_filltask_pending_matdate` gác; bất biến bắt cả trường hợp index
//        bị DROP nhầm khi sửa bảng.
//    (b) Dòng ĐÃ HẠ phải có mốc thời gian — thiếu thì báo cáo tỷ lệ/thời gian trung bình sai câm.
//    (c) Vị trí ĐÍCH phải đang là vị trí nhặt lẻ: khai nhầm cờ rồi bỏ khai sẽ biến lệnh thành
//        "hạ hàng lên tầng trên" mà không ai thấy.
{
  const tasks = await restAll('FillTask',
    'select=id,warehouse_id,target_date,material_id,required_date,status,done_at,to_location_id')
  const pend = tasks.filter(t => t.status === 'PENDING')
  const seen = new Map()
  for (const t of pend) {
    const k = `${t.warehouse_id}|${t.target_date}|${t.material_id}|${t.required_date ?? ''}`
    seen.set(k, (seen.get(k) ?? 0) + 1)
  }
  const dup = [...seen.entries()].filter(([, n]) => n > 1)
  check('Mỗi (kho, ngày xuất, mã, date) chỉ có 1 dòng lệnh fill đang treo', dup.length === 0,
    dup.length ? `${dup.length} khóa có >1 dòng, vd ${dup[0][0]}` : `soi ${pend.length} dòng treo`)

  const doneNoStamp = tasks.filter(t => t.status === 'DONE' && !t.done_at)
  check('Lệnh fill đã hạ đều có mốc hoàn thành', doneNoStamp.length === 0,
    doneNoStamp.length ? `${doneNoStamp.length} lệnh thiếu done_at` : `soi ${tasks.filter(t => t.status === 'DONE').length} lệnh đã hạ`)

  if (pend.length) {
    const locIds = [...new Set(pend.map(t => t.to_location_id).filter(Boolean))]
    const pf = new Set()
    for (let i = 0; i < locIds.length; i += 200) {
      const rows = await restAll('Location',
        `select=id&is_pick_face=is.true&id=in.(${locIds.slice(i, i + 200).join(',')})`)
      for (const r of rows) pf.add(r.id)
    }
    const bad = pend.filter(t => !pf.has(t.to_location_id))
    check('Đích của lệnh fill đang treo vẫn là VỊ TRÍ NHẶT LẺ', bad.length === 0,
      bad.length ? `${bad.length} lệnh trỏ vào vị trí không còn là nhặt lẻ` : `soi ${pend.length} lệnh treo`)
  } else {
    check('Đích của lệnh fill đang treo vẫn là VỊ TRÍ NHẶT LẺ', true, 'chưa có lệnh treo')
  }
}

// 10. REALTIME KHAI RỒI THÌ PHẢI NHẬN ĐƯỢC (chốt 04/08).
//     Lỗi này ÂM THẦM tuyệt đối: bảng ghi đúng, API trả đúng, chỉ MÀN HÌNH ĐANG MỞ là đứng im.
//     Hai cách chết: (a) bảng không nằm trong publication `supabase_realtime`; (b) bật RLS mà
//     KHÔNG có policy SELECT cho `authenticated` — Realtime phát sự kiện dưới quyền đó nên client
//     không nhận gì. Đo thật 04/08: FillTask (mới) và outbound_events (sổ lịch sử chuyến, phát
//     hiện 03/08) đều dính (b); `Employee` dính (a) và đã gỡ khỏi bản đồ vì HR cố ý đóng.
//     Nguồn sự thật = TABLE_QUERY_MAP của FE: đó là chỗ app TỰ KHAI "tôi cần realtime bảng này".
{
  const src = readFileSync(join(ROOT, 'frontend', 'src', 'api', 'realtimeEvents.ts'), 'utf8')
  const body = src.slice(src.indexOf('TABLE_QUERY_MAP'))
  const declared = [...body.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*):\s*\[/gm)].map(m => m[1])
  const ready = await restRpc('realtime_readiness')
  // (02/09) Realtime = Broadcast từ trigger `trg_wms_notify` (migration 20260902b). Policy SELECT cho
  // authenticated KHÔNG còn là điều kiện nhận sự kiện — ngược lại, còn policy đó là LỖ HỔNG (mục 10b).
  const rpcOld = ready && Object.values(ready).length && !('has_trigger' in Object.values(ready)[0])
  const broken = declared.filter(t => !ready?.[t]?.has_trigger)
  check('Bảng khai realtime trong code đều có trigger phát tín hiệu (trg_wms_notify)',
    broken.length === 0,
    broken.length
      ? `${broken.length} bảng câm: ${broken.slice(0, 4).join(', ')}${rpcOld ? ' (RPC realtime_readiness chưa cập nhật — migration 20260902b)' : ''}`
      : `soi ${declared.length} bảng`)

  // MỌI bảng public phải BẬT RLS (cảnh báo Supabase 03/08: StocktakeLog + 10 bảng backup hở —
  // ai có anon key đọc/sửa được). RPC rls_gap_tables (migration 20260805c) liệt kê bảng tắt;
  // bảng MỚI quên bật là đỏ trong ngày thay vì chờ email cảnh báo.
  const rlsGaps = await restRpc('rls_gap_tables')
  check('Mọi bảng public đều bật RLS (không bảng nào hở với anon key)',
    Array.isArray(rlsGaps) && rlsGaps.length === 0,
    Array.isArray(rlsGaps)
      ? (rlsGaps.length ? `HỞ: ${rlsGaps.slice(0, 5).join(', ')}${rlsGaps.length > 5 ? '…' : ''}` : 'soi toàn schema public')
      : 'RPC rls_gap_tables chưa apply (migration 20260805c)')
}

// 10b. CỬA ĐỌC PostgREST PHẢI ĐÓNG với anon/authenticated/PUBLIC (chốt 02/09).
//      Kiểm định trước chào bán: 64 policy `USING(true)` nuôi realtime cũ đã biến vé realtime (JWT
//      role=authenticated, nằm trong localStorage của MỌI tài khoản) thành chìa khoá đọc trọn 58/73 bảng
//      qua PostgREST — vòng qua requirePerm + cắt scope kho. Nay realtime đi Broadcast nên hai vai này
//      KHÔNG ĐƯỢC có bất kỳ quyền bảng / policy / default ACL nào trong public. RPC rest_exposure()
//      (migration 20260902b) trả 3 mảng; pha 2 (20260902c) đưa cả 3 về rỗng — và phải RỖNG MÃI.
{
  let exp = null
  try { exp = await restRpc('rest_exposure') } catch { /* chưa apply migration → báo dưới */ }
  const privs = exp?.table_privs, pols = exp?.policies, dacl = exp?.default_acl
  const ok = Array.isArray(privs) && Array.isArray(pols) && Array.isArray(dacl)
    && privs.length === 0 && pols.length === 0 && dacl.length === 0
  check('Cửa đọc PostgREST đóng với anon/authenticated (0 quyền bảng · 0 policy · 0 default ACL)',
    ok,
    !exp ? 'RPC rest_exposure chưa apply (migration 20260902b)'
      : ok ? 'soi relacl + pg_policies + pg_default_acl của schema public'
      : `quyền bảng ${privs.length} (vd ${privs.slice(0, 3).join(', ')}) · policy ${pols.length} (vd ${pols.slice(0, 3).join(', ')}) · default ACL ${dacl.length}`)

  // 10c. HAI CỬA CÒN LẠI (20260902d — kiểm định độc lập sau pha 2): (a) publication `supabase_realtime`
  //      phải RỖNG — còn bảng là anon subscribe postgres_changes vẫn nhận "bảng X vừa đổi" (payload rỗng
  //      nhưng vẫn là tín hiệu, và Realtime decode WAL vô ích); (b) 0 hàm public (ngoài hàm extension)
  //      gọi được bằng anon/authenticated — SECURITY INVOKER hôm nay chết ở SELECT, nhưng SECURITY DEFINER
  //      tạo sau sẽ hở ngay vì Postgres mặc định cấp EXECUTE cho PUBLIC; (c) default EXECUTE toàn cục cho
  //      PUBLIC phải TẮT để hàm mới không tự mở lại.
  const pub = exp?.pub_tables, fx = exp?.func_execs, fdef = exp?.func_default_public_exec
  const ok2 = Array.isArray(pub) && Array.isArray(fx) && pub.length === 0 && fx.length === 0 && fdef === false
  check('Publication supabase_realtime RỖNG · 0 hàm public gọi được bằng anon/authenticated · hàm mới tự đóng',
    ok2,
    !exp || pub === undefined ? 'RPC rest_exposure chưa có pub_tables/func_execs (migration 20260902d)'
      : ok2 ? 'soi pg_publication_tables + has_function_privilege + pg_default_acl(f)'
      : `bảng trong publication ${pub?.length ?? '?'} · hàm gọi được ${fx?.length ?? '?'} (vd ${(fx ?? []).slice(0, 3).join(', ')}) · default EXECUTE cho PUBLIC=${fdef}`)
}

// 11. ĐỔI TÊN LOẠI KHO PHẢI PHỦ ĐỦ MỌI CỘT (chốt 15/08).
//     `rename_warehouse_type` cascade theo bản đồ GHI TAY hồi 27/07 nên cột SINH SAU bị bỏ lại:
//     quét sống 603 cột text/text[] của production ra `OutboundItem.material_type` (280 dòng,
//     = snapshot Material.category) và `alert_events.category` (14 dòng, = warehouse_type) —
//     đổi tên xong 294 dòng trỏ vào loại KHÔNG CÒN TỒN TẠI, không lỗi, không cảnh báo.
//     RPC `warehouse_type_column_coverage` (migration 20260815b) tự quét lại mỗi lần chạy:
//     thêm cột mới mang Loại kho mà quên cascade = ĐỎ ngay, không chờ ai nhớ.
//     09/10: CHỈ chạy ở bậc full (đêm) — RPC quét MỌI cột text của MỌI bảng (seq scan cả InventoryEntry /
//     OutboundScanEntry / erp_outbound_orders): đo pg_stat_statements 95 lần × 38 s trung bình (tối đa 114 s) = 61 phút
//     CPU, câu nặng nhất cả staging, mà nó chạy ở MỌI push (qa-smoke + bậc fast) để gác một lớp lỗi chỉ đổi theo SCHEMA.
//     Cột mới sinh sau một ngày là lưới đêm bắt — đủ. Chạy tay: QA_TIER=full node scripts/qa/00-invariant.mjs
if (process.env.QA_TIER === 'full') {
  const gaps = await restRpc('warehouse_type_column_coverage')
  check('Đổi tên Loại kho phủ ĐỦ mọi cột mang giá trị đó (không cột nào bị bỏ lại)',
    Array.isArray(gaps) && gaps.length === 0,
    Array.isArray(gaps)
      ? (gaps.length ? `SÓT: ${gaps.map(g => `${g.tbl}.${g.col}(${g.n} dòng)`).join(', ')}` : 'quét toàn schema public')
      : 'RPC warehouse_type_column_coverage chưa apply (migration 20260815b)')
}

// 11a. KHÔNG HÀM NÀO ĐƯỢC CÓ HAI BẢN (chốt 12/09 — lớp lỗi đã cắn HAI lần).
//      `CREATE OR REPLACE FUNCTION` chỉ thay bản TRÙNG chữ ký; thêm/bớt một tham số là ĐẺ hàm mới
//      chứ không thay. Mà PostgREST phân giải theo TẬP TÊN THAM SỐ trong body, không theo thứ tự ⇒
//      một lời gọi quên tham số mới là rơi trúng bản CŨ: không lỗi, không cảnh báo, màn hình lặng lẽ
//      quay về hành vi phiên bản trước. Đã dính `outbound_date_rule_lines` (11/09 — màn Quy định date
//      mất bộ lọc) và `hr_employees_page` (12/09 — lọc chức danh so theo TÊN, đổi tên là hỏng câm).
//      Thêm tham số có DEFAULT KHÔNG cứu: bản cũ vẫn khớp khi lời gọi không nhắc tên tham số mới.
{
  const dup = await restRpc('function_overloads')
  check('Không hàm public nào có HAI bản (đổi chữ ký RPC phải DROP bản cũ)',
    Array.isArray(dup) && dup.length === 0,
    Array.isArray(dup)
      ? (dup.length ? `SÓT: ${dup.map(d => `${d.fn}(${d.n} bản)`).join(', ')}` : 'quét toàn schema public')
      : 'RPC function_overloads chưa apply (migration 20260912b)')
}

// 11b. MỌI KHO PHẢI CÓ MỌI LOẠI KHO (user chốt 21/08: loại kho là DANH MỤC CHUNG — tạo một lần thì
//      tất cả kho đều có; mỗi kho chỉ khác nhau ở SETTING). Thiếu cặp (kho, loại) = kho đó không có
//      dòng cấu hình ⇒ setting riêng không khai được và (Đợt 2) form ghi sẽ chặn oan đúng loại đó.
//      Lệch phát sinh khi có đường tạo kho / tạo loại MỚI quên seed, hoặc ai đó INSERT thẳng DB.
//      ⚠️ CHỈ ĐẾM KHO NGHIỆP VỤ — kho fixture của bộ kiểm (mã `QA*`) bị loại ra. Vì sao: mọi gói QA
//      tạo kho bằng cách ghi THẲNG PostgREST (`restWrite('Warehouse','POST')`), tức cố ý đi vòng qua
//      `warehouseController.createWarehouse` — nơi seed cấu hình loại. Kho đó thiếu dòng cấu hình là
//      ĐƯƠNG NHIÊN, không phản ánh bug nào của app; đếm nó vào đây thì suốt lúc gói 57 chạy (2 kho
//      QA57_W + QA57_Q) phép kiểm ra 765/775 và mỗi push là một lượt CI đỏ + một email (đo 13–14/09:
//      5 lượt liên tiếp). Lưới cho ĐƯỜNG THẬT (tạo kho qua API phải seed đủ loại) nằm ở gói 49 [46b].
{
  const whs = await restAll('Warehouse', 'select=id,code')
  const real = whs.filter(w => !/^QA/i.test(String(w.code ?? '')))
  const realIds = new Set(real.map(w => w.id))
  const types = await restAll('LookupValue', 'select=value&type=eq.warehouse_type')
  const cfgs = (await restAll('warehouse_type_configs', 'select=warehouse_id,type_code'))
    .filter(c => realIds.has(c.warehouse_id))
  const expect = real.length * types.length
  const skipped = whs.length - real.length
  check('Mọi kho đều có đủ mọi Loại kho (danh mục chung, không kho nào bị thiếu dòng cấu hình)',
    cfgs.length === expect,
    `${cfgs.length}/${expect} cặp (${real.length} kho × ${types.length} loại)${skipped ? ` · bỏ qua ${skipped} kho fixture QA*` : ''}`)
}

// 12. RPC scan_insert_pallet PHẢI GHI ĐỦ MỌI KHOÁ mà backend gửi (chốt 15/08).
//     BUG THẬT: RPC insert bằng DANH SÁCH CỘT GHI TAY, nên khoá mới thêm vào `entryObj` (3 cột vết
//     quy tắc cất hàng) bị RƠI ÂM THẦM — API trả 200, tsc xanh, build xanh, "quét thành công" cũng
//     xanh, chỉ có dữ liệu là không tới nơi. Đúng lớp lỗi vô hình: không exception, không cảnh báo.
//     Ở đây đối chiếu SỐNG khoá của `entryObj` trong source với danh sách cột của RPC trong DB.
{
  const src = readFileSync(join(ROOT, 'backend/src/controllers/wms/inboundController.ts'), 'utf8')
  // `const entryObj = { … }` — cắt tới dòng `}` cùng mức thụt đầu dòng
  const body = src.split(/const entryObj\s*=\s*\{/)[1]?.split(/\n    \}/)[0] ?? ''
  const keys = [...body.matchAll(/^\s{6}([a-z_]+):/gm)].map(m => m[1])
  const spreadsTrace = /\.\.\.put\.trace/.test(body)
  const def = await restRpc('rpc_source', { p_name: 'scan_insert_pallet' })
  const cols = typeof def === 'string'
    ? (def.split(/INSERT INTO "InventoryEntry"\s*\(/)[1] ?? '').split(')')[0]
    : ''
  const traceCols = ['putaway_checked', 'putaway_violation', 'putaway_override_reason']
  const missing = cols
    ? [...keys, ...(spreadsTrace ? traceCols : [])].filter(k => !new RegExp(`\\b${k}\\b`).test(cols))
    : null
  check('RPC scan_insert_pallet ghi ĐỦ mọi khoá backend gửi (không cột nào rơi âm thầm)',
    Array.isArray(missing) && missing.length === 0,
    Array.isArray(missing)
      ? (missing.length ? `RƠI: ${missing.join(', ')} — thêm vào INSERT của RPC` : `${keys.length + (spreadsTrace ? traceCols.length : 0)} khoá khớp`)
      : 'RPC rpc_source chưa apply (migration 20260815f)')
}

// 13. HÀM SECURITY DEFINER KHÔNG ĐƯỢC MỞ CHO ANON (chốt 15/08).
//     Đo thật bằng chính anon key (khoá này nằm CÔNG KHAI trong bundle FE): `packing_logs_recon`
//     trả HTTP 200 kèm dữ liệu nghiệp vụ THẬT (id pallet, id trang sổ, id NGƯỜI đóng gói);
//     `packing_open_run` trả lỗi NGHIỆP VỤ — tức đã chạy qua tầng quyền, payload đủ là anon TẠO
//     ĐƯỢC trang sổ. Gốc: Postgres mặc định cấp EXECUTE cho PUBLIC, và SECURITY DEFINER chạy bằng
//     quyền chủ sở hữu nên RLS — lá chắn của cả app — KHÔNG chặn được gì.
{
  const rows = await restRpc('secdef_public_grants')
  check('Không hàm SECURITY DEFINER nào còn mở cho PUBLIC/anon (RLS không che được lớp này)',
    Array.isArray(rows) && rows.length === 0,
    Array.isArray(rows)
      ? (rows.length ? `HỞ: ${rows.slice(0, 5).map(r => `${r.fn}→${r.grantee}`).join(', ')}` : 'quét toàn schema public')
      : 'RPC secdef_public_grants chưa apply (migration 20260815j)')
}

// 14. KHÔNG HÀM NÀO ĐƯỢC SO `warehouse_id` (text) VỚI UUID (chốt 21/08).
//     Gốc: `Warehouse.id` là text và 21 bảng trỏ FK vào nó, nhưng `InventoryEntry.warehouse_id` +
//     `PalletOperation.warehouse_id` từng khai **uuid** (migration 20260821h dọn). Lớp lỗi này
//     KHÔNG nổ lúc biên dịch — chỉ 42883 `operator does not exist: text = uuid` LÚC CHẠY, và chính
//     nó vừa làm đỏ `GET /wms/inventory/facets` + gói RACE khi dọn kiểu: quét tay bằng grep chỉ tìm
//     token `::uuid` cùng dòng nên BỎ SÓT hàm khai THAM SỐ kiểu uuid (`p_wh uuid`).
//     Nay máy soi 2 chiều: dòng có cả warehouse_id lẫn uuid, VÀ tham số tên kho khai uuid.
{
  const rows = await restRpc('warehouse_id_uuid_mismatch')
  check('Không hàm nào so warehouse_id (text) với uuid — lỗi này chỉ nổ LÚC CHẠY',
    Array.isArray(rows) && rows.length === 0,
    Array.isArray(rows)
      ? (rows.length ? `LỆCH: ${rows.slice(0, 5).map(r => `${r.fn} (${r.why})`).join(' · ')}` : 'quét toàn schema public')
      : 'RPC warehouse_id_uuid_mismatch chưa apply (migration 20260821j)')
}

// 14b. CỜ "ĐÃ CÓ TRONG KẾ HOẠCH XUẤT" CỦA DÒNG ZSD02 PHẢI KHỚP khvc_lines (09/10, migration 20261009b).
//      `erp_outbound_orders.in_khvc` do trigger hai phía giữ; pool điều vận đọc theo cờ (chỉ mục một phần) thay vì NOT EXISTS
//      quét 16.657 dòng mỗi lần Lập kế hoạch (503 QUERY_TIMEOUT 08–09/10). Cờ lệch = đơn chưa đi biến mất khỏi bàn hoặc đơn đã
//      đi quay lại bàn — không lỗi nào nổ, chỉ có bất biến này thấy.
{
  let n = null
  try { n = await restRpc('erp_in_khvc_mismatch') } catch { /* chưa apply migration → báo dưới */ }
  check('Cờ in_khvc của dòng ZSD02 khớp khvc_lines (0 dòng lệch)',
    Number(n) === 0,
    n == null ? 'RPC erp_in_khvc_mismatch chưa apply (migration 20261009b)' : `lệch=${n}`)
}

// 14c. XE TRÊN BÀN ĐIỀU VẬN PHẢI KHỚP KẾ HOẠCH XUẤT (11/10, migration 20261011a): xe CONFIRMED thì Số xe có dòng khvc_lines còn
//      hiệu lực, xe DRAFT thì không. Chạy thử 11/10: Xác nhận ∥ kéo OD (hai cửa chưa cùng thuê kế hoạch) để lại xe NHÁP mà Kế hoạch
//      xuất đã có dòng (hàm tính lại xe ghi đè trạng thái cũ) — bàn nói một đằng, kho xếp một nẻo. Cửa /sync nay tự chữa theo đúng
//      thước này; bất biến đếm phần còn sót ngoài mọi bàn đang mở.
{
  let n = null
  try { n = await restRpc('dispatch_trip_khvc_mismatch', { p_plan_id: null }) } catch { /* chưa apply migration → báo dưới */ }
  check('Xe điều vận khớp Kế hoạch xuất (CONFIRMED ⇔ có dòng khvc_lines; 0 xe lệch)',
    Number(n) === 0,
    n == null ? 'RPC dispatch_trip_khvc_mismatch chưa apply (migration 20261011a)' : `lệch=${n}`)
}

// 14c2. CHUỖI ĐIỀU VẬN KHÔNG KẸT GIỮA CÁC SỔ (24/10, user: "bàn làm việc có mối quan hệ zic zac tới rất nhiều module — đảm bảo dữ liệu không
//       bị mắc ở chỗ này chỗ kia"; migration 20261024): bàn ↔ Kế hoạch xuất (đơn · ngày) ↔ chuyến Xuất kho (DO · còn sống) ↔ lệnh VC (còn sống ·
//       ngày · khung giờ đã nhả) · một đơn một xe sống · xe mở khoá có bản lưu · một kế hoạch sống mỗi kho×ngày×mảng. Kho / Số xe QA* không tính.
{
  let a = null
  try { a = await restRpc('dispatch_chain_audit') } catch { /* chưa apply migration → báo dưới */ }
  const bad = a && typeof a === 'object' ? Object.entries(a) : null
  check('Chuỗi điều vận khớp giữa bàn · Kế hoạch xuất · chuyến Xuất kho · lệnh VC / khung giờ (0 phép lệch)',
    Array.isArray(bad) && bad.length === 0,
    bad == null ? 'RPC dispatch_chain_audit chưa apply (migration 20261024)'
      : bad.length ? bad.map(([k, v]) => `${k}=${v.n} (vd ${(v.sample ?? []).slice(0, 3).join(', ')})`).join(' · ') : '20 phép soi chuỗi')
}

// 14d. TRIGGER TỪNG DÒNG GHI BẢNG KHÁC KHÔNG ĐƯỢC MỌC THÊM (11/10, lớp C79, migration 20261011d): trigger FOR EACH ROW mà hàm có
//      UPDATE / INSERT / DELETE bảng khác hoặc realtime.send ⇒ một câu N dòng hoá N câu con + N lần phát realtime. Đo 11/10: xoá 460
//      dòng Kế hoạch xuất (Mở lại 150 xe) = 2,1 s chỉ vì trigger cờ in_khvc chạy từng dòng — lô đầu 503 quá hạn. Bản theo lô (bảng
//      chuyển tiếp) 0,8 s. Trigger mới thuộc dạng này ⇒ cân nhắc bản theo lô, hoặc khai vào danh sách dưới KÈM lý do.
{
  const KNOWN = [
    'DeliverySlot :: trg_wms_notify',             // realtime từng dòng CÓ CHỦ Ý: payload mang booked_count của đúng khung giờ
    'InventoryEntry :: trg_wms_replan_enqueue',   // hàng đợi sắp lại (upsert một dòng/kho-ngày, rẻ) — chưa đo thành vấn đề
    'OutboundItem :: trg_outbound_qty_reduced',   // sổ "cắt kế hoạch" — chỉ nổ khi cartons_ordered GIẢM, không phải ghi lô
    'ProductionImport :: trg_wms_notify',         // realtime từng dòng có chủ ý (row_id)
    'dispatch_od_hold :: trg_dispatch_od_hold_leave_pools',
    'dispatch_od_outside :: trg_dispatch_od_outside_leave_pools',   // dấu tay: vài dòng một lần
    'user_notifications :: trg_wms_notify',       // realtime theo người nhận (topic riêng) — bắt buộc từng dòng
    // 28/11 (đợt test app — hai trigger mọc từ 19/11 và 25/11 mà không ai thấy vì qa-smoke chỉ chạy tay từ 27/10):
    'Employee :: trg_employee_password_changed',  // BEFORE … OF password: phải từng dòng mới đặt được NEW.password_changed_at; chỉ nổ khi ĐỔI mật khẩu
                                                  // (một tài khoản một lần, không có cửa đổi mật khẩu theo lô) + tín hiệu đá phiên đi kênh riêng của người đó
    'tank_movement :: trg_mes_batch_first_fill',  // có WHEN (kind = FILL và có mẻ): mỗi lần nạp bồn là MỘT dòng do RPC ghi, chỉ đóng dấu first_filled_at lần đầu
    // 14/12 (test app tại máy — mọc từ 30/11, migration 20261130_mes_dich_child_liters):
    'Material :: trg_material_dich',              // BEFORE … OF dich_*: phải từng dòng mới đặt được NEW.dich_default; chỉ UPDATE các mã dịch ANH EM
                                                  // khi đổi mặc định (vài dòng, có index dich_parent_id); ghi lô Mã hàng không đổi cột dich_* thì nhánh ghi không chạy
  ]
  let rows = null
  try { rows = await restRpc('qa_row_triggers_with_writes') } catch { /* chưa apply migration → báo dưới */ }
  const extra = Array.isArray(rows) ? rows.filter(r => !KNOWN.includes(r)) : []
  check('Không trigger TỪNG DÒNG ghi bảng khác nào mới (ngoài danh sách đã khai)',
    Array.isArray(rows) && extra.length === 0,
    Array.isArray(rows) ? (extra.length ? `MỚI: ${extra.join(' · ')} — chuyển sang FOR EACH STATEMENT + bảng chuyển tiếp (mẫu 20261011c) hoặc khai KNOWN kèm lý do` : `${rows.length} trigger đã khai`)
      : 'RPC qa_row_triggers_with_writes chưa apply (migration 20261011d)')
}

// 14e. HSD TÍNH SẴN TRÊN PALLET PHẢI KHỚP CÔNG THỨC (11/10, migration 20261011e): `InventoryEntry.expiry_calc` do trigger giữ
//      (pallet đổi NSX / HSD / shelf-life / mã / NCC; Material đổi shelf-life hoặc ngoại lệ NCC) nuôi vòng quét "Tồn cận date"
//      (trước: đọc hết 19.589 pallet mỗi 10 phút, 29 lần quá hạn 04–07/10). Cột lệch = pallet cận date biến mất khỏi cảnh báo.
{
  let n = null
  try { n = await restRpc('inventory_expiry_mismatch') } catch { /* chưa apply migration → báo dưới */ }
  check('HSD tính sẵn của pallet khớp công thức shelf-life (0 pallet lệch)',
    Number(n) === 0,
    n == null ? 'RPC inventory_expiry_mismatch chưa apply (migration 20261011e)' : `lệch=${n}`)
}

// 15. CHI PHÍ CHUNG KHÔNG ĐƯỢC CHẢY VÀO Ô TỔNG KHI ĐANG LỌC 1 KHO (chốt 27/08).
//     Gốc: check-app dựng vai kế toán chỉ được gán Kho Ba Vì thì trang Chi phí kho hiện
//     1.063.200.000 (sổ CẮT dòng chi phí chung) còn tab Năng suất hiện 1.304.200.000 (cộng TRỌN
//     241 triệu chi phí chung toàn công ty) — hai màn hình cùng một kỳ lệch nhau, và người chỉ
//     quản 1 kho đọc được số cấp CÔNG TY. Bất biến: `warehouse_productivity` lọc theo kho phải
//     trả ĐÚNG tổng tiền RIÊNG của kho đó (migration 20260827d).
//     09/10: CHỈ bậc full — RPC `warehouse_productivity` gộp tồn + xuất + công + chi phí cả tháng (đo 2,4 s warm, 94 lần × 3,8 s
//     = 6 phút CPU trên staging, hầu hết là lượt chạy mỗi push); lớp lỗi là SQL của RPC, đổi theo migration, lưới đêm đủ.
if (process.env.QA_TIER === 'full') {
  const costs = await restAll('warehouse_costs', 'select=warehouse_id,period,amount')
  if (!costs.length) {
    check('Chi phí CHUNG không lọt vào tổng khi lọc 1 kho', true, 'chưa có dòng chi phí nào để soi')
  } else {
    const byWh = new Map()
    for (const r of costs) {
      const p = String(r.period).slice(0, 7)
      const k = `${r.warehouse_id ?? '*'}|${p}`
      byWh.set(k, (byWh.get(k) ?? 0) + Number(r.amount))
    }
    const target = [...byWh.entries()].filter(([k]) => !k.startsWith('*|'))[0]
    const [wid, period] = target[0].split('|')
    const own = target[1]
    const lastDay = new Date(Date.UTC(+period.slice(0, 4), +period.slice(5, 7), 0)).toISOString().slice(0, 10)
    const j = await restRpc('warehouse_productivity', {
      p_warehouse_ids: [wid], p_categories: null, p_from: `${period}-01`, p_to: lastDay, p_std_hours: 8,
    })
    const got = Number(j?.totals?.cost ?? -1)
    check('Chi phí CHUNG không lọt vào tổng khi lọc 1 kho',
      Math.abs(got - own) < 1 && Number(j?.cost_shared ?? -1) === 0,
      `kỳ ${period}: RPC ${got.toLocaleString('vi-VN')} vs tiền riêng của kho ${own.toLocaleString('vi-VN')} · cost_shared=${j?.cost_shared}`)
  }
}

// 16. CẢNH BÁO "LỖI HỆ THỐNG" KHÔNG ĐƯỢC ĐẾM 503 (chốt 06/09).
//     Gốc: 29/08 đổi 500 → 503 cho tình huống ĐÃ LƯỜNG TRƯỚC (quá tải / chưa apply migration) với
//     hai mục đích: người dùng đọc được câu làm-được-gì-đó, và cảnh báo thôi kêu oan. Cả hai đều
//     KHÔNG đạt vì `fail`/`maskServerMessage` che MỌI status ≥ 500 và digest đếm MỌI dòng source=be
//     — đo 06/09: 43 dòng 503 nằm trong error_logs (Giám sát vận hành 20 · Slotting 18 · Vị trí 5),
//     mỗi dòng đủ dựng cờ đỏ + email cho một tình huống không ai phải sửa gì.
//     Phép kiểm ĐẶT DÒNG THẬT vào error_logs rồi đọc digest: 503 không được làm tăng be_24h,
//     nhưng 500 thì PHẢI tăng (nếu không thì bộ đếm hỏng chứ không phải đã lọc đúng).
{
  const digest = async () => {
    const r = await fetch(`${BASE}/api/telemetry/digest`)
    return (await r.json())?.be_24h ?? null
  }
  const before = await digest()
  const tag = `QA-SUITE soft5xx ${Date.now()}`
  let soft = null, hard = null
  try {
    ;[soft] = await restWrite('error_logs', 'POST', null,
      { source: 'be', status: 503, code: 'QUERY_TIMEOUT', message: tag, url: 'QA-SUITE/soft' })
    const afterSoft = await digest()
    ;[hard] = await restWrite('error_logs', 'POST', null,
      { source: 'be', status: 500, code: 'DB_ERROR', message: tag, url: 'QA-SUITE/hard' })
    const afterHard = await digest()
    check('Cảnh báo "lỗi hệ thống 24h" BỎ QUA 503 (quá tải) nhưng vẫn đếm 500',
      before != null && afterSoft === before && afterHard === before + 1,
      `be_24h: ${before} → +503: ${afterSoft} → +500: ${afterHard}`)
  } finally {
    for (const row of [soft, hard]) if (row?.id) await restWrite('error_logs', 'DELETE', `id=eq.${row.id}`).catch(() => {})
  }
}

// retryOnFail: gói này đọc bất biến của TOÀN BỘ kho dữ liệu (mồ côi / bộ đếm / tồn), nên một bộ kiểm
// khác đang chạy dở trên cùng DB staging làm nó thấy trạng thái lệch trong vài giây. Đo lại sau khi lắng
// để phân loại ẢO/THẬT thay vì báo đỏ oan — xem finish() trong lib.mjs.
// 17. VIỆC LẤY HÀNG KHÔNG ĐƯỢC TRỎ VÀO CHUYẾN ĐÃ ĐÓNG, KHÔNG ĐƯỢC VƯỢT NHU CẦU (chốt 10/09).
//     Hai cách hỏng ÂM THẦM của bảng việc (Directed Work 1c): (a) chuyến đã Hoàn thành/Huỷ/bỏ Bắt
//     đầu mà việc còn treo ⇒ xe nâng vẫn được chỉ đi lấy hàng cho một chuyến không còn tồn tại —
//     không màn nào báo lỗi, chỉ có người đi vô ích; (b) Σ số lượng việc treo của một dòng vượt
//     phần còn phải lấy ⇒ giữ chỗ pallet oan, chuyến khác thiếu hàng mà tồn vẫn còn.
{
  const tasks = await restAll('wms_tasks', 'select=id,gdo_id,item_id,qty_base&status=eq.PENDING')
  const gdoIds = [...new Set(tasks.map(t => t.gdo_id))]
  const aliveGdo = new Map()
  for (const c of chunk(gdoIds))
    for (const g of await restAll('GroupDeliveryOrder', `select=id,status,started_at&id=in.(${c.join(',')})`))
      aliveGdo.set(g.id, g)
  const orphanTasks = tasks.filter(t => {
    const g = aliveGdo.get(t.gdo_id)
    return !g || !g.started_at || !['IN_PROGRESS', 'PAUSED'].includes(g.status)
  })
  check('Không việc lấy hàng nào treo trên chuyến đã đóng / chưa Bắt đầu', orphanTasks.length === 0,
    orphanTasks.length ? `${orphanTasks.length} việc, vd chuyến ${orphanTasks[0].gdo_id}` : `soi ${tasks.length} việc treo`)

  const byItem = new Map()
  for (const t of tasks) byItem.set(t.item_id, (byItem.get(t.item_id) ?? 0) + Number(t.qty_base))
  const itemIds = [...byItem.keys()]
  const over = []
  for (const c of chunk(itemIds))
    for (const i of await restAll('OutboundItem', `select=id,cartons_ordered,cartons_scanned&id=in.(${c.join(',')})`)) {
      const left = Number(i.cartons_ordered ?? 0) - Number(i.cartons_scanned ?? 0)
      if ((byItem.get(i.id) ?? 0) > left) over.push(`${i.id}: việc ${byItem.get(i.id)} > còn lại ${left}`)
    }
  check('Σ số lượng việc treo của mỗi dòng hàng ≤ phần còn phải lấy', over.length === 0,
    over.length ? over.slice(0, 3).join(' · ') : `soi ${itemIds.length} dòng có việc`)
}

// ── 03/10 tối — RÀO "MỘT ĐƠN MỘT NGÀY XUẤT" (user: "double 2 lần cho kế hoạch đi hàng các ngày khác nhau ⇒ hậu quả nghiêm trọng").
// Trigger DB chặn ba cửa ghi khvc_lines; bất biến này là lớp đo lại (kể cả cửa thứ tư: chuyến Xuất kho tạo tay không có khvc).
{
  // 10/12: chuyến của dòng Kế hoạch xuất tra theo SỐ XE (group_code, UNIQUE) — khvc_lines.gdo_id không cửa nào ghi (rà Gemini SAP-01)
  const kl = await restAll('khvc_lines', 'select=do_no,export_date,group_code,sync_status')
  const act = kl.filter(k => k.sync_status !== 'OBSOLETE' && k.do_no && k.export_date)
  const gcs = [...new Set(act.map(k => k.group_code).filter(Boolean))]
  const cancelled = new Set()
  for (const c of chunk(gcs)) for (const g of await restAll('GroupDeliveryOrder', `select=group_code,status&group_code=in.(${c.map(x => '"' + x + '"').join(',')})&status=eq.CANCELLED`)) cancelled.add(g.group_code)
  const byDo = new Map()
  for (const k of act) { if (k.group_code && cancelled.has(k.group_code)) continue; const s = byDo.get(k.do_no) ?? new Set(); s.add(k.export_date); byDo.set(k.do_no, s) }
  const dup = [...byDo].filter(([, s]) => s.size > 1)
  check('Không DO nào nằm ở HAI ngày xuất còn hiệu lực trong Kế hoạch xuất (rào trg_khvc_one_export_day)', dup.length === 0,
    dup.length ? `${dup.length} DO, vd ${dup[0][0]}: ${[...dup[0][1]].join(' | ')}` : `soi ${byDo.size} DO`)
  // OD trên xe của HAI kế hoạch điều vận đang mở — khung chờ thì tự do, xe thì không
  const openPlans = await restAll('dispatch_plan', 'select=id,plan_date&status=in.(DRAFT,TENDERED)')
  const pids = openPlans.map(p => p.id)
  const onVeh = []
  for (const c of chunk(pids)) onVeh.push(...await restAll('dispatch_trip_od', `select=od_number,plan_id&plan_id=in.(${c.join(',')})&trip_id=not.is.null`))
  const byOd = new Map()
  for (const r of onVeh) { const s = byOd.get(r.od_number) ?? new Set(); s.add(r.plan_id); byOd.set(r.od_number, s) }
  const dup2 = [...byOd].filter(([, s]) => s.size > 1)
  check('Không OD nào đang lên xe ở HAI kế hoạch điều vận mở (rào trg_dispatch_od_one_open_vehicle)', dup2.length === 0,
    dup2.length ? `${dup2.length} OD, vd ${dup2[0][0]}` : `soi ${byOd.size} OD trên xe của ${pids.length} kế hoạch mở`)
}

// ── 07/10 — TÀI KHOẢN CI KHÔNG ĐƯỢC SỐNG LAY LẮT VỚI QUYỀN. Đêm 06→07/10 lượt qa-nightly để lại "CI runner 1340793230" là superadmin
// ~8 giờ: xoá một Employee đã ghi nhiều dòng (khoá ngoại SET NULL + trigger realtime từng dòng) quá 8 s PostgREST ⇒ bước dọn ném lỗi.
// ci-account.mjs nay THU HỒI (tắt + gỡ superadmin) trước khi xoá; phép này đo lại — tài khoản CI còn quyền mà quá hạn = lưới hỏng.
// Mốc lấy từ `utcms.mjs` (CI_ACCOUNT_STALE_MS) — CÙNG con số mà ci-account.mjs dùng làm hạn dọn, để hai phía không bao giờ lệch:
// ngưỡng báo động thấp hơn hạn dọn thì phép này đỏ oan với tài khoản của một lượt đêm ĐANG CHẠY (job đêm trần 150 phút).
{
  const acc = await restAll('Employee', 'select=employee_code,created_at,is_active,is_superadmin&employee_code=like.QACI*')
  const live = acc.filter(a => (a.is_active || a.is_superadmin) && Date.now() - utcMs(a.created_at) > CI_ACCOUNT_STALE_MS)
  check(`Không tài khoản CI (QACI*) nào còn quyền quá ${CI_ACCOUNT_STALE_MS / 3600_000} giờ — bước dọn phải thu hồi kể cả khi xoá hỏng`, live.length === 0,
    live.length ? live.map(a => `${a.employee_code} tạo ${a.created_at}${a.is_superadmin ? ' · superadmin' : ''}`).join(' · ') : `soi ${acc.length} tài khoản CI`)
}

// ── 08/10 — FIXTURE QA KHÔNG ĐƯỢC LÀ CẤU HÌNH THẬT DÙNG CHUNG (C49 LẶP). Gói 61 [7] ghi đè điều kiện bảo quản của Loại kho FG02 THẬT rồi
// trả lại ở bước dọn — một lượt bị ngắt giữa chừng thì lượt sau chụp "trống" làm giá trị gốc ⇒ FG02 mất mức 2–8 °C người dùng đã khai;
// gói 61 [13e] + gói 58 sửa kênh GT thật (dòng xe · mức date · nhãn) 50 lần / 3 ngày; gói 61 bật/tắt "cần phản hồi" của ĐVVT Hải An thật.
// Trả lại ngay cũng không đủ: ai bấm Ghép xe đúng mấy giây đó ra kết quả sai (C49 gốc 29/09). Các gói nay tự tạo Loại kho / kênh / ĐVVT
// riêng. Lưới: cửa ghi của app đóng dấu `updated_by` = tên người gọi ⇒ bản ghi cấu hình THẬT có người sửa cuối là tài khoản bộ kiểm
// (`ci-account.mjs`: "CI runner …") sau mốc vá = có gói lại ghi vào dữ liệu thật. Cấu hình người dùng duyệt thì khai bằng tên người khác.
{
  const ci = `updated_by=like.${encodeURIComponent('CI runner*')}&updated_at=gt.2026-10-08T05:00:00Z`
  const hits = [
    ...(await restAll('LookupValue', `select=type,value&type=in.(warehouse_type,customer_channel,storage_condition)&${ci}`)).map(r => [`${r.type}:${r.value}`, r.value]),
    ...(await restAll('TransportCompany', `select=code&${ci}`)).map(r => [`ĐVVT:${r.code}`, r.code]),
    ...(await restAll('date_rule_master', `select=scope_key&scope=eq.CHANNEL&${ci}`)).map(r => [`mức date kênh:${r.scope_key}`, r.scope_key]),
    // 08/10 tối: dòng xe / loại xe thật (40 dòng xe mang dấu "CI runner" 04/10 — vết cũ trước mốc; mọi gói nay chỉ ghi dòng xe QA)
    ...(await restAll('vehicle_model', `select=sap_code&${ci}`)).map(r => [`dòng xe:${r.sap_code}`, r.sap_code]),
    ...(await restAll('VehicleType', `select=code&${ci}`)).map(r => [`loại xe:${r.code}`, r.code]),
  ].filter(([, key]) => !looksFixture(key)).map(([label]) => label)
  check('Bộ kiểm không ghi vào cấu hình THẬT dùng chung (Loại kho · kênh · ĐK bảo quản · ĐVVT · mức date kênh · dòng xe · loại xe) — fixture phải là của riêng gói (C49)',
    hits.length === 0, hits.length ? hits.join(' · ') : 'sạch')
  // 08/10 chiều (C49 lặp lần 2): gói 18 / 25 / 26 / 27 / 28 / 29 MƯỢN kho thật (Ba Vì / kho của một pallet bất kỳ) rồi bật / tắt luân
  // chuyển · luật cất · tự ra lệnh fill · Loại kho của kho · chính sách ship-to — gói 28 còn dọn bằng cách ĐẶT CỨNG 'NONE'. Nay mỗi gói
  // tự tạo kho `QA*`. Lưới: kho THẬT / dòng Loại kho của kho THẬT có người sửa cuối là tài khoản bộ kiểm sau mốc vá ⇒ đỏ.
  const ciWh = `updated_by=like.${encodeURIComponent('CI runner*')}&updated_at=gt.2026-10-08T10:00:00Z`
  const whHits = [
    ...(await restAll('Warehouse', `select=code&${ciWh}`)).filter(r => !looksFixture(r.code)).map(r => `kho:${r.code}`),
    ...(await restAll('warehouse_type_configs', `select=type_code,warehouse:Warehouse!warehouse_id(code)&${ciWh}`))
      .filter(r => !looksFixture(r.warehouse?.code) && !String(r.type_code ?? '').startsWith('QA'))
      .map(r => `Loại kho ${r.type_code} @ kho ${r.warehouse?.code}`),
  ]
  check('Bộ kiểm không đổi cấu hình của KHO THẬT (luân chuyển · luật cất · fill · Loại kho của kho · chính sách ship-to) — gói đo trên kho QA riêng (C49)',
    whHits.length === 0, whHits.length ? whHits.slice(0, 8).join(' · ') : 'sạch')
}

// ST-15 (rà Gemini 10/12): màn Vị trí kho (locations_page / locations_summary) chỉ gồm ô chứa — Cửa xuất / Cửa nhập / Điểm đầu dãy
// (Location kind ≠ STORAGE) quản lý ở Sơ đồ kho, không lẫn vào danh sách, ô tổng sức chứa hay gắn cờ theo bộ lọc.
{
  const odd = await restAll('Location', 'select=id,warehouse_id,kind&kind=neq.STORAGE')
  const whs = [...new Set(odd.map(l => l.warehouse_id))]
  const oddIds = new Set(odd.map(l => l.id))
  const leaked = []
  for (const wh of whs) {
    const p = await restRpc('locations_page', { p_offset: 0, p_limit: 100000, p_wh_ids: [wh], p_incl_inactive: true })
    for (const id of p?.ids ?? []) if (oddIds.has(id)) leaked.push(id)
  }
  check('Danh sách Vị trí kho chỉ gồm ô chứa (không lẫn Cửa / Điểm đầu dãy)', leaked.length === 0,
    leaked.length ? `${leaked.length} vị trí kind ≠ STORAGE lọt vào locations_page` : `soi ${odd.length} cửa / điểm ở ${whs.length} kho`)
}

finish('INVARIANT', { retryOnFail: true })
