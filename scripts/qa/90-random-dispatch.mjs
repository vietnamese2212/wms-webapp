// GÓI 90 — MỘT NGÀY ĐIỀU VẬN NGẪU NHIÊN (22/12/2026, đợt 2 của docs/plans/TEST_PLAN_2026-12-22.md — phần Điều vận).
// Máy trộn ngẫu nhiên trên bàn ghép xe của HAI ngày cùng kho: Xem đơn · lập lại · ghép · kéo đơn (xe khác / xe mới / khung chờ / bỏ / trả về) · đổi
// nhà xe · khoá · Xác nhận · nhà xe nhận / từ chối · chốt lẻ · Sửa / mở khoá / Khôi phục / Lưu · dời xe sang ngày kia · hoãn · ngoài kế hoạch ·
// kéo đơn từ ngày kia · nạp đơn mới · bỏ xe · xoá kế hoạch · gỡ khỏi Kế hoạch xuất · kho Bắt đầu / Bỏ bắt đầu chuyến.
// Sau mỗi bước so lại TOÀN CHUỖI bàn → Kế hoạch xuất → chuyến Xuất kho → lệnh vận chuyển bằng hai nguồn độc lập:
//   (a) hàm soát chuỗi trong DB `dispatch_chain_audit` (lệch 0 so với lúc vào gói);
//   (b) phép tính riêng của gói: pallet của đơn không mất / không nhân đôi, pallet của xe = tổng đơn trên xe, SL hàng ở chuyến = SL đơn SAP,
//       mỗi kho × ngày × mảng một kế hoạch, một đơn một ngày, cờ "đã vào Kế hoạch xuất" đúng.
// Pha 1 tuần tự, pha 2 nhiều người cùng lúc.  QA90_SEED=<số> chạy lại đúng chuỗi · QA90_STEPS / QA90_BATCHES đổi độ dài · QA90_WHY=1 in lý do bị từ chối.
// Chỉ chạy trên DB tại máy. Mã kho RD90… (hàm soát chuỗi bỏ qua mã QA*), dọn 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, restRpc } from './lib.mjs'

console.log('── GÓI 90 · MỘT NGÀY ĐIỀU VẬN NGẪU NHIÊN ──')
if (process.env.QA_LOCALDB !== '1') { console.log('  ⏭  chỉ chạy trên DB tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
await login()
const SEED = Number(process.env.QA90_SEED) || Math.floor(Math.random() * 1e6), STEPS = Number(process.env.QA90_STEPS) || 90, BATCHES = Number(process.env.QA90_BATCHES) || 22, WIDTH = 5
const T = `RD90S${SEED}`
let st = SEED >>> 0
const rnd = () => { st = (st + 0x6D2B79F5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1)), pick = a => a?.length ? a[Math.floor(rnd() * a.length)] : undefined
const some = (a, n) => { const c = [...a], o = []; while (c.length && o.length < n) o.push(c.splice(Math.floor(rnd() * c.length), 1)[0]); return o }
const now = () => new Date().toISOString(), dayAt = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const DAYS = [dayAt(0), dayAt(1)], WH = randomUUID(), PLANT = `R${SEED}`, WARD = [`${T}-W1`, `${T}-W2`], PER = 600
const P = (t, b) => restWrite(t, 'POST', null, b)

async function cleanup() {
  for (const w of await restAll('Warehouse', 'select=id,code&code=like.RD90S*')) {
    for (const g of await restAll('GroupDeliveryOrder', `select=id&warehouse_id=eq.${w.id}`)) {
      for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) { await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`); await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`) }
      await restWrite('wms_tasks', 'DELETE', `gdo_id=eq.${g.id}`)
      await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`)
    }
    for (const o of await restAll('TmsOrder', `select=id&order_code=like.${w.code}*`)) { await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`); await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`) }
    for (const t of ['khvc_lines', 'reconcile_tasks', 'outbound_events']) await restWrite(t, 'DELETE', `group_code=like.${w.code}*`)
    for (const t of ['dispatch_plan', 'dispatch_od_hold', 'dispatch_od_outside', 'dispatch_od_segment']) await restWrite(t, 'DELETE', `warehouse_id=eq.${w.id}`)
    for (const t of ['freight_tariff', 'carrier_allocation']) await restWrite(t, 'DELETE', `from_warehouse_id=eq.${w.id}`)
    await restWrite('Location', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('Warehouse', 'DELETE', `id=eq.${w.id}`)
  }
  await restWrite('erp_outbound_orders', 'DELETE', 'od_number=like.RD90S*')
  await restWrite('Customer', 'DELETE', 'ship_to_code=like.RD90S*')
  await restWrite('vehicle_model', 'DELETE', 'sap_code=like.RD90S*')
  await restWrite('TransportCompany', 'DELETE', 'code=like.RD90S*')
  await restWrite('Material', 'DELETE', 'material_code=like.RD90S*')
}

const ods = new Map()                     // OD → { pal, qty, ship }
const ops = [], s5 = [], stat = {}, bad = new Map()
let concurrent = false, plans = [], odSeq = 0, CO = {}, VM = null
const say = (name, r, d) => { const c = r.j?.error?.code ?? ''; ops.push(`${name} ${JSON.stringify(d ?? '')} → ${r.s} ${c}`); (stat[name] ??= { ok: 0, no: 0, why: {} })[r.s < 300 ? 'ok' : 'no']++; if (r.s >= 300) { const w = `${r.s} ${c} ${(r.j?.error?.message ?? '').slice(0, 60)}`; stat[name].why[w] = (stat[name].why[w] ?? 0) + 1 } if (r.s >= 500) s5.push(ops.at(-1) + ' ' + (r.j?.error?.message ?? '').slice(0, 200)); return r.s < 300 }
const flag = (rule, msg) => { if (!bad.has(rule)) bad.set(rule, `${msg}\n        chuỗi gần nhất:\n          ${ops.slice(-(concurrent ? WIDTH + 2 : 7)).join('\n          ')}`) }

/** Ảnh chụp hai bàn, đọc thẳng DB (mọi thao tác chọn đối tượng từ đây; đua thì ảnh có thể cũ — đúng như màn hình người dùng). */
async function snap() {
  const ps = await restAll('dispatch_plan', `select=id,plan_date,status,segment&warehouse_id=eq.${WH}&status=neq.DISCARDED&order=created_at`)
  const ids = ps.map(p => p.id).join(',')
  const [trips, rows] = ps.length ? await Promise.all([restAll('dispatch_trip', `select=id,plan_id,seq,group_code,status,pallets,transport_company_id&plan_id=in.(${ids})&status=neq.DISCARDED&order=seq`), restAll('dispatch_trip_od', `select=id,plan_id,trip_id,od_number,pallets,reviewed_at&plan_id=in.(${ids})&order=id`)]) : [[], []]
  plans = ps.map(p => ({ ...p, trips: trips.filter(t => t.plan_id === p.id), rows: rows.filter(r => r.plan_id === p.id && (!r.trip_id || trips.some(t => t.id === r.trip_id))) }))   // xe đã bỏ giữ dòng đơn làm lịch sử — không tính
}
const tripsOf = () => plans.flatMap(p => p.trips.map(t => ({ ...t, plan: p })))
const draftRows = p => p.rows.filter(r => !r.trip_id || p.trips.find(t => t.id === r.trip_id)?.status === 'DRAFT')
const D = '/tms/dispatch'
async function addOd(day) {
  const od = `${T}D${++odSeq}`, pal = pick([1, 2, 2, 3, 3, 4, 5, 8, 11]), ship = int(1, 3)
  ods.set(od, { pal, qty: pal * PER })
  await P('erp_outbound_orders', { id: randomUUID(), od_number: od, od_item: '10', material_code: `${T}M`, qty_base: pal * PER, ship_to_code: `${T}K${ship}`, ship_to_name: `${T} khách ${ship}`, ward_code: WARD[ship === 3 ? 1 : 0], plant: PLANT, delivery_date: day, flow: 'SALE', source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: now(), updated_at: now() })
}

const OPS = {
  async xemDon() { const d = pick(DAYS); say('xemDon', await api(`${D}/plan`, 'POST', { warehouse_id: WH, plan_date: d, reuse: true }), d) },
  async lapLai() { const d = pick(DAYS); say('lapLai', await api(`${D}/plan`, 'POST', { warehouse_id: WH, plan_date: d }), d) },
  async ghep() { const p = pick(plans); if (!p) return; const wait = p.rows.filter(r => !r.trip_id); const all = rnd() < .5 || !wait.length
    say('ghep', await api(`${D}/plans/${p.id}/reoptimize`, 'POST', all ? { review_all: true } : { ids: some(wait, int(1, 4)).map(r => r.id) }), { d: p.plan_date, all }) },
  async keo() { const p = pick(plans); if (!p) return; const rs = some(rnd() < .85 ? draftRows(p) : p.rows, int(1, 2)); if (!rs.length) return
    const to = pick(['trip', 'trip', 'new', 'new', 'pool', 'remove', 'unplan']), t = pick(p.trips); if (to === 'trip' && !t) return
    say('keo', await api(`${D}/plans/${p.id}/move`, 'POST', { ids: rs.map(r => r.id), to, ...(to === 'trip' ? { to_trip_id: t.id } : {}) }), { to, xe: to === 'trip' ? t.seq : undefined, od: rs.map(r => r.od_number) }) },
  async doiNhaXe() { const t = pick(tripsOf()); if (!t) return; const c = pick(['A', 'B', 'B']); say('doiNhaXe', await api(`${D}/trips/${t.id}`, 'PATCH', { transport_company_id: CO[c] }), { xe: t.seq, c }) },
  async khoa() { const t = pick(tripsOf()); if (t) say('khoa', await api(`${D}/trips/${t.id}`, 'PATCH', { locked: rnd() < .5 }), t.seq) },
  async xacNhan() { const p = pick(plans.filter(x => x.trips.length)); if (p) say('xacNhan', await api(`${D}/plans/${p.id}/confirm`, 'POST', {}), p.plan_date) },
  async traLoi() { const t = pick(tripsOf().filter(x => x.status === 'TENDERED')) ?? (rnd() < .1 ? pick(tripsOf()) : null); if (!t) return; const accept = rnd() < .6; say('traLoi', await api(`${D}/trips/${t.id}/respond`, 'POST', { accept, note: 'x' }), { xe: t.seq, accept }) },
  async chotLe() { const t = pick(tripsOf()); if (t) say('chotLe', await api(`${D}/trips/${t.id}/settle`, 'POST', {}), t.seq) },
  async moKhoa() { const t = pick(tripsOf().filter(x => x.status === 'CONFIRMED')); if (t) say('moKhoa', await api(`${D}/plans/${t.plan_id}/reopen`, 'POST', rnd() < .8 ? { trip_ids: [t.id] } : {}), t.seq) },
  async sua() { const p = pick(plans); if (!p) return; const action = pick(['begin', 'restore', 'end']); say('sua', await api(`${D}/plans/${p.id}/edit`, 'POST', { action }), { d: p.plan_date, action }) },
  async doiNgay() { const t = pick(tripsOf()); if (!t) return; const d = DAYS.find(x => x !== t.plan.plan_date); say('doiNgay', await api(`${D}/plans/${t.plan_id}/move-date`, 'POST', { trip_ids: [t.id], new_date: d }), { xe: t.seq, d }) },
  async hoan() { const p = pick(plans), r = pick(p ? draftRows(p) : []); if (r) say('hoan', await api(`${D}/plans/${p.id}/hold`, 'POST', { ids: [r.id], until: rnd() < .5 ? DAYS[1] : null }), r.od_number) },
  async boHoan() { const p = pick(plans); const h = pick(await restAll('dispatch_od_hold', `select=od_number&warehouse_id=eq.${WH}`)); if (p && h) say('boHoan', await api(`${D}/plans/${p.id}/unhold`, 'POST', { od_numbers: [h.od_number] }), h.od_number) },
  async ngoai() { const p = pick(plans), r = pick(p ? draftRows(p) : []); if (r) say('ngoai', await api(`${D}/plans/${p.id}/outside`, 'POST', { ids: [r.id], reason: 'x' }), r.od_number) },
  async boNgoai() { const p = pick(plans); const h = pick(await restAll('dispatch_od_outside', `select=od_number&warehouse_id=eq.${WH}`)); if (p && h) say('boNgoai', await api(`${D}/plans/${p.id}/unoutside`, 'POST', { od_numbers: [h.od_number] }), h.od_number) },
  async keoVe() { const p = pick(plans); if (!p) return; const o = pick(plans.filter(x => x !== p).flatMap(x => x.rows.filter(r => r.trip_id))); if (o) say('keoVe', await api(`${D}/plans/${p.id}/pull-od`, 'POST', { od_number: o.od_number }), { d: p.plan_date, od: o.od_number }) },
  async napDon() { const p = pick(plans); if (rnd() < .5) await addOd(pick(DAYS)); if (p) say('napDon', await api(`${D}/plans/${p.id}/refresh-pool`, 'POST', rnd() < .3 ? { review_all: true } : {}), p.plan_date) },
  async boXe() { const t = pick(tripsOf()); if (t) say('boXe', await api(`${D}/trips/${t.id}`, 'DELETE'), { xe: t.seq, st: t.status }) },
  async xoaKeHoach() { const p = pick(plans); if (p) say('xoaKeHoach', await api(`${D}/plans/${p.id}`, 'DELETE'), { d: p.plan_date, st: p.status }) },
  async goKhoiKHX() { const t = pick(tripsOf().filter(x => x.status === 'CONFIRMED')); const r = pick(t?.plan.rows.filter(x => x.trip_id === t.id)); if (r) say('goKhoiKHX', await api(`${D}/khvc/remove`, 'POST', { warehouse_id: WH, od_number: r.od_number, group_code: t.group_code, reason: 'x' }), { gc: t.group_code, od: r.od_number }) },
  async batDau() { const g = pick(await restAll('GroupDeliveryOrder', `select=id,group_code&warehouse_id=eq.${WH}&status=eq.PENDING`)); if (g) say('batDau', await api(`/wms/outbound/${g.id}/start`, 'POST', { license_plate: '29RD90001', exporter_name: 'x', loader_name: 'x' }), g.group_code) },
  async boBatDau() { const g = pick(await restAll('GroupDeliveryOrder', `select=id,group_code&warehouse_id=eq.${WH}&status=eq.IN_PROGRESS`)); if (g) say('boBatDau', await api(`/wms/outbound/${g.id}/unstart`, 'POST', {}), g.group_code) },
}
const WEIGHT = { xemDon: 6, lapLai: 2, ghep: 9, keo: 16, doiNhaXe: 5, khoa: 2, xacNhan: 9, traLoi: 7, chotLe: 3, moKhoa: 6, sua: 5, doiNgay: 6, hoan: 3, boHoan: 2, ngoai: 2, boNgoai: 2, keoVe: 4, napDon: 5, boXe: 3, xoaKeHoach: 1, goKhoiKHX: 3, batDau: 3, boBatDau: 4 }
const BAG = Object.entries(WEIGHT).flatMap(([k, w]) => Array(w).fill(k))

let base0 = {}
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.02
async function audit() {
  await snap()
  const edits = await restAll('dispatch_plan_edit', `select=plan_id,base&plan_id=in.(${plans.map(p => p.id).join(',') || randomUUID()})`)
  const editing = new Set(edits.flatMap(e => (e.base?.trips ?? []).map(t => t.group_code)))   // xe đang mở khoá sửa: Kế hoạch xuất + chuyến giữ bản đã lưu tới khi Lưu (luật 23/10)
  const [chain, kh, erp, gdos] = await Promise.all([restRpc('dispatch_chain_audit'), restAll('khvc_lines', `select=do_no,group_code,export_date,sync_status,source&group_code=like.${T}*`), restAll('erp_outbound_orders', `select=od_number,in_khvc&od_number=like.${T}D*`), restAll('GroupDeliveryOrder', `select=id,group_code,status,plan_dropped&warehouse_id=eq.${WH}`)])
  for (const [k, v] of Object.entries(chain ?? {})) if (k !== 'dispatch_khvc_without_trip' && v.n > (base0[k]?.n ?? 0)) flag(`Chuỗi bàn → Kế hoạch xuất → chuyến → lệnh: ${k}`, `${v.n} dòng, vd ${v.sample.filter(s => !(base0[k]?.sample ?? []).includes(s)).slice(0, 3).join(' · ')}`)
  const alive = new Set(tripsOf().filter(t => t.status !== 'TENDERED').map(t => t.group_code))
  for (const k of kh) if (k.sync_status !== 'OBSOLETE' && !alive.has(k.group_code) && !editing.has(k.group_code)) flag('Kế hoạch xuất do bàn ghi thì xe còn trên bàn (hoặc đang mở khoá sửa chưa Lưu)', `${k.group_code} · ${k.do_no}`)
  const seen = {}
  for (const p of plans) { const k = `${p.plan_date} ${p.segment}`; if (seen[k]) flag('Mỗi kho × ngày × mảng chỉ một kế hoạch còn sống', `${k}: ${seen[k]} + ${p.status}`); seen[k] = p.status }
  const onVeh = new Map()
  for (const p of plans) {
    const sum = {}
    for (const r of p.rows) { (sum[r.od_number] ??= { all: 0, veh: 0 }).all += Number(r.pallets); if (r.trip_id) sum[r.od_number].veh = 1 }
    for (const [od, s] of Object.entries(sum)) { if (!near(s.all, ods.get(od)?.pal)) flag('Pallet của đơn trong kế hoạch = pallet đơn SAP (chia xe không mất, không nhân đôi)', `${od}: ${s.all} / ${ods.get(od)?.pal}`); if (s.veh) (onVeh.get(od) ?? onVeh.set(od, new Set()).get(od)).add(p.plan_date) }
    for (const t of p.trips) { const rs = p.rows.filter(r => r.trip_id === t.id); if (!rs.length) flag('Không có xe rỗng trên bàn', `xe ${t.group_code} ${t.status}`); const x = rs.reduce((s, r) => s + Number(r.pallets), 0); if (rs.length && !near(x, t.pallets)) flag('Pallet của xe = tổng pallet các đơn trên xe', `${t.group_code}: ghi ${t.pallets}, tổng ${x}`) }
    if (p.status === 'CONFIRMED' && p.trips.some(t => t.status !== 'CONFIRMED')) flag('Kế hoạch "đã xác nhận" thì mọi xe đã chốt', p.trips.map(t => t.status).join(','))
    if (p.status === 'DRAFT' && p.trips.some(t => t.status === 'CONFIRMED')) flag('Kế hoạch "nháp" thì chưa xe nào chốt', p.trips.map(t => t.status).join(','))
  }
  for (const [od, s] of onVeh) if (s.size > 1) flag('Một đơn chỉ lên xe ở một ngày', `${od}: ${plans.flatMap(p => p.rows.filter(r => r.od_number === od && r.trip_id).map(r => { const t = p.trips.find(x => x.id === r.trip_id); return `${p.plan_date} kế hoạch ${p.status} xe ${t.group_code} ${t.status}` })).join(' + ')} · Kế hoạch xuất ${kh.filter(k => k.do_no === od && k.sync_status !== 'OBSOLETE').map(k => k.group_code)}`)
  const live = kh.filter(k => k.sync_status !== 'OBSOLETE'), inKh = new Set(live.map(k => k.do_no))
  for (const e of erp) if (!!e.in_khvc !== inKh.has(e.od_number)) flag('Cờ "đã vào Kế hoạch xuất" của đơn SAP đúng với Kế hoạch xuất', `${e.od_number}: cờ ${e.in_khvc}, Kế hoạch xuất ${inKh.has(e.od_number)}`)
  // số lượng ở chuyến Xuất kho = số lượng đơn SAP (đơn đi trọn), chuyến ngừng thì không tính
  const gl = gdos.filter(g => !g.plan_dropped)
  if (gl.length) {
    const dos = await restAll('OutboundDelivery', `select=id,delivery_code,gdo_id&gdo_id=in.(${gl.map(g => g.id).join(',')})`)
    const its = dos.length ? await restAll('OutboundItem', `select=do_id,cartons_ordered&do_id=in.(${dos.map(d => d.id).join(',')})`) : []
    const q = {}
    for (const d of dos) for (const od of d.delivery_code.split(',').map(s => s.trim())) if (d.delivery_code === od) q[od] = (q[od] ?? 0) + its.filter(i => i.do_id === d.id).reduce((s, i) => s + Number(i.cartons_ordered), 0)
    for (const [od, n] of Object.entries(q)) if (ods.has(od) && inKh.has(od) && n > ods.get(od).qty) flag('Số lượng ở các chuyến không vượt số lượng đơn SAP', `${od}: chuyến ${n}, SAP ${ods.get(od).qty}`)
      else if (ods.has(od) && inKh.has(od) && n < ods.get(od).qty && live.filter(k => k.do_no === od).length === 1 && !plans.some(p => p.rows.some(r => r.od_number === od && !near(r.pallets, ods.get(od).pal)))) flag('Đơn đi trọn một xe thì chuyến đủ số lượng SAP', `${od}: chuyến ${n}, SAP ${ods.get(od).qty}`)
  }
}

await cleanup()
try {
  base0 = await restRpc('dispatch_chain_audit') ?? {}
  await P('Warehouse', { id: WH, code: T, name: `${T} kho`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', sap_plant: PLANT, is_active: true, updated_at: now() })
  await P('Location', { id: randomUUID(), location_code: `${T}-L1`, warehouse_id: WH, row: T, shelf: '1', sub_code: T, max_pallets: 999, is_active: true, created_at: now(), updated_at: now() })
  await P('Material', { id: randomUUID(), material_code: `${T}M`, material_description: `${T}M`, short_name: `${T}M`, category: 'FG01', base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 10, cartons_per_pallet: PER / 10, weight_kg: 5, is_active: true, updated_at: now() })
  for (const c of ['A', 'B']) { CO[c] = randomUUID(); await P('TransportCompany', { id: CO[c], code: `${T}${c}`, name: `${T} nhà xe ${c}`, type: 'ĐVVT', tender_required: c === 'B', is_active: true }) }
  const parent = ((await api('/tms/vehicle-types')).j?.data ?? []).find(p => p.code === 'XEPALLET')
  const vm = await api('/tms/vehicle-models', 'POST', { sap_code: `${T}V`, name: `${T} xe 9`, parent_type_id: parent?.id, storage_conditions: (await restAll('LookupValue', 'select=value&type=eq.storage_condition')).map(r => r.value), capacity_mode: 'PALLET', max_pallets: 9, tariff_unit: 'PER_PALLET', max_drops: 3 })
  VM = vm.j?.data?.id
  if (!VM) throw new Error(`Không tạo được dòng xe: ${vm.s} ${vm.j?.error?.message}`)
  for (const [i, w] of WARD.entries()) for (const c of ['A', 'B']) await P('freight_tariff', { id: randomUUID(), from_warehouse_id: WH, transport_company_id: CO[c], vehicle_model_id: VM, ward_code: w, price: (c === 'A') === (i === 0) ? 200000 : 250000, effective_from: '2026-01-01', is_active: true, updated_at: now() })
  for (let k = 1; k <= 3; k++) await P('Customer', { id: randomUUID(), ship_to_code: `${T}K${k}`, name: `${T} khách ${k}`, ward_code: WARD[k === 3 ? 1 : 0], is_active: true, dispatch_vehicles: { '*': [VM] }, max_customers_per_trip: 3, updated_at: now() })
  for (let i = 0; i < 9; i++) await addOd(DAYS[i % 3 === 2 ? 1 : 0])

  // Ca dựng sẵn: xe đã chốt chở 2 đơn → mở khoá → kéo một đơn sang xe mới → CHỐT LẺ xe mới (chưa Lưu xe cũ) → Khôi phục.
  for (const d of DAYS) await api(`${D}/plan`, 'POST', { warehouse_id: WH, plan_date: d, reuse: true })
  await snap()
  {
    const p = plans.find(x => x.plan_date === DAYS[0]), two = p.rows.filter(r => Number(r.pallets) <= 4).slice(0, 2), names = two.map(r => r.od_number)
    const kh = async () => (await restAll('khvc_lines', `select=group_code,do_no&do_no=in.(${names.join(',')})&sync_status=neq.OBSOLETE&order=group_code`)).map(k => `${k.group_code.split('_').slice(-2).join('#')}:${k.do_no.split('D').at(-1)}`).join(' ')
    const mv = (ids, to) => api(`${D}/plans/${p.id}/move`, 'POST', { ids, to })
    const m1 = await mv(two.map(r => r.id), 'new'); await snap()
    let t1 = tripsOf().find(t => t.plan_id === p.id); await api(`${D}/trips/${t1?.id}`, 'PATCH', { transport_company_id: CO.A })
    const c1 = await api(`${D}/plans/${p.id}/confirm`, 'POST', {}); const k1 = await kh()
    const ro = await api(`${D}/plans/${p.id}/reopen`, 'POST', { trip_ids: [t1?.id] }), m2 = await mv([two[1].id], 'new'); await snap()
    const t2 = tripsOf().find(t => t.plan_id === p.id && t.id !== t1?.id); await api(`${D}/trips/${t2?.id}`, 'PATCH', { transport_company_id: CO.A })
    const se = await api(`${D}/trips/${t2?.id}/settle`, 'POST', {}), k2 = await kh()
    const rs = await api(`${D}/plans/${p.id}/edit`, 'POST', { action: 'restore' }), k3 = await kh(); await snap()
    const q = plans.find(x => x.id === p.id), board = q.rows.filter(r => r.trip_id && names.includes(r.od_number)).map(r => `${q.trips.find(t => t.id === r.trip_id).group_code.split('_').slice(-2).join('#')}:${r.od_number.split('D').at(-1)}`).sort().join(' ')
    const info = `tạo=${m1.s} chốt=${c1.s} [${k1}] mở=${ro.s} kéo=${m2.s} chốt lẻ=${se.s}/${se.j?.error?.code ?? ''} [${k2}] khôi phục=${rs.s}/${rs.j?.error?.code ?? ''} [${k3}] bàn [${board}]`
    check('Chốt lẻ xe nhận đơn từ xe đang mở khoá: đơn không nằm trên hai Số xe trong Kế hoạch xuất', k1.split(' ').length === 2 && k2.split(' ').length === 2, info)
    check('…rồi Khôi phục: bàn và Kế hoạch xuất vẫn khớp', k3.split(' ').sort().join(' ') === board, info)
    // Đơn rời xe đang mở khoá sang NGÀY KIA, lên xe mới rồi xe mới dời về lại ngày cũ → Khôi phục phải trả đủ đơn cho xe đã chốt.
    await api(`${D}/plan`, 'POST', { warehouse_id: WH, plan_date: DAYS[1], reuse: true }); await snap()
    const p2 = plans.find(x => x.plan_date === DAYS[1]), b = names[1]
    const r1 = await api(`${D}/plans/${p.id}/reopen`, 'POST', { trip_ids: [t1?.id] }), pl = await api(`${D}/plans/${p2?.id}/pull-od`, 'POST', { od_number: b }); await snap()
    const row = plans.find(x => x.id === p2?.id)?.rows.find(r => r.od_number === b), nw = await api(`${D}/plans/${p2?.id}/move`, 'POST', { ids: [row?.id], to: 'new' }); await snap()
    const x = tripsOf().find(t => t.plan_id === p2?.id && plans.find(q => q.id === p2.id).rows.some(r => r.trip_id === t.id && r.od_number === b))
    const md = await api(`${D}/plans/${p2?.id}/move-date`, 'POST', { trip_ids: [x?.id], new_date: DAYS[0] }), r2 = await api(`${D}/plans/${p.id}/edit`, 'POST', { action: 'restore' }), k4 = await kh(); await snap()
    const q2 = plans.find(z => z.id === p.id), b2 = q2.rows.filter(r => r.trip_id && names.includes(r.od_number)).map(r => `${q2.trips.find(t => t.id === r.trip_id).group_code.split('_').slice(-2).join('#')}:${r.od_number.split('D').at(-1)}`).sort().join(' ')
    check('Đơn đi vòng qua ngày kia rồi về: Khôi phục trả xe đã chốt đủ đơn như Kế hoạch xuất', [r1, pl, nw, md, r2].every(r => r.s === 200) && k4.split(' ').sort().join(' ') === b2, `mở=${r1.s} kéo về=${pl.s}/${pl.j?.error?.code ?? ''} xe mới=${nw.s}/${nw.j?.error?.code ?? ''} dời=${md.s}/${md.j?.error?.code ?? ''} khôi phục=${r2.s}/${r2.j?.error?.code ?? ''} KH xuất [${k4}] bàn [${b2}]`)
  }
  await audit()
  let t0 = Date.now()
  for (let i = 0; i < STEPS; i++) { if (!plans.length) await OPS.xemDon(); else await OPS[pick(BAG)](); await audit() }
  console.log(`  pha tuần tự: ${STEPS} bước, ${Math.round((Date.now() - t0) / 1000)} giây`)
  for (const [k, v] of bad) check(`[tuần tự] ${k}`, false, v)
  if (!bad.size) check(`[tuần tự] ${STEPS} bước ngẫu nhiên: chuỗi điều vận khớp sau TỪNG bước`, true, `mã ngẫu nhiên ${SEED}`)
  bad.clear()

  concurrent = true; t0 = Date.now()
  for (let i = 0; i < BATCHES; i++) {
    const kinds = rnd() < .6 ? pick([['lapLai', 'xacNhan', 'xemDon'], ['keo', 'xacNhan'], ['doiNgay', 'keoVe', 'xacNhan'], ['traLoi', 'doiNhaXe', 'chotLe'], ['moKhoa', 'xacNhan', 'keo', 'sua'], ['xoaKeHoach', 'ghep', 'xemDon', 'xacNhan'], ['batDau', 'doiNgay', 'moKhoa', 'xacNhan'], ['doiNgay', 'lapLai', 'xemDon']]) : BAG
    if (!plans.length) { await OPS.xemDon(); await snap() }
    await Promise.all(Array.from({ length: WIDTH }, () => OPS[pick(kinds)]()))
    await audit()
  }
  console.log(`  pha đua: ${BATCHES} loạt × ${WIDTH} người, ${Math.round((Date.now() - t0) / 1000)} giây`)
  for (const [k, v] of bad) check(`[đua] ${k}`, false, v)
  if (!bad.size) check(`[đua] ${BATCHES * WIDTH} thao tác cùng lúc: chuỗi điều vận vẫn khớp`, true, `mã ngẫu nhiên ${SEED}`)
  check('Không thao tác nào ra lỗi 5xx', !s5.length, s5.slice(0, 4).join(' | '))
  const lazy = ['xemDon', 'ghep', 'keo', 'xacNhan'].filter(k => !stat[k]?.ok)   // thao tác khác tuỳ chuỗi; bốn việc chính mà không lần nào được là phép đo rỗng
  check('Các việc chính đều có lần làm được (chuỗi không rỗng)', !lazy.length, lazy.map(k => `${k}: ${JSON.stringify(stat[k]?.why ?? {})}`).join(' · '))
  console.log('  ' + Object.entries(stat).map(([k, v]) => `${k} ${v.ok}/${v.ok + v.no}`).join(' · '))
  if (process.env.QA90_WHY) console.log(JSON.stringify(stat, null, 1))
} finally { await cleanup() }
console.log(`  chạy lại đúng chuỗi: QA90_SEED=${SEED}`)
finish('RANDOM-DISPATCH')
