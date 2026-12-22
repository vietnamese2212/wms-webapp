// GÓI 88 — MỘT NGÀY KHO NGẪU NHIÊN (22/12/2026, đợt 2 của docs/plans/TEST_PLAN_2026-12-22.md).
// Máy trộn ngẫu nhiên: nhập tem · sửa / xoá pallet vừa nhập · điều chỉnh · chuyển ô · dồn · gỡ · tách · hoàn tác · giữ / nhả QA · kiểm kê ·
// Bắt đầu / gỡ Bắt đầu · quét xuất · soạn nhặt lẻ · Check nhặt lẻ · xoá lượt quét · Hoàn thành / Bỏ hoàn thành · xoá chuyến.
// Song song giữ một SỔ RIÊNG chỉ cộng trừ theo câu trả lời của máy chủ (2xx = đã làm), rồi so với DB sau mỗi loạt:
//   tồn từng pallet = sổ · giữ chỗ = Σ nhặt lẻ chưa xác nhận · đã xuất của dòng = Σ lượt quét · không âm · giữ ≤ còn · không vượt đơn ·
//   nhóm dồn không vòng · trạng thái khớp số · sổ điều chỉnh khớp · không lỗi 5xx.
// Pha 1 tuần tự (luật từng bước), pha 2 nhiều người cùng lúc trên cùng vài pallet / chuyến (đua).
//   QA88_SEED=<số> chạy lại đúng chuỗi · QA88_STEPS / QA88_BATCHES đổi độ dài. Chỉ chạy trên DB tại máy. Tag QA88, dọn 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite } from './lib.mjs'

console.log('── GÓI 88 · MỘT NGÀY KHO NGẪU NHIÊN ──')
if (process.env.QA_LOCALDB !== '1') { console.log('  ⏭  chỉ chạy trên DB tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
await login()
const SEED = Number(process.env.QA88_SEED) || Math.floor(Math.random() * 1e6), STEPS = Number(process.env.QA88_STEPS) || 220, BATCHES = Number(process.env.QA88_BATCHES) || 45, WIDTH = 8
const T = `QA88S${SEED}`
let st = SEED >>> 0
const rnd = () => { st = (st + 0x6D2B79F5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1)), pick = a => a.length ? a[Math.floor(rnd() * a.length)] : undefined
const now = () => new Date().toISOString(), DAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const P = (t, b) => restWrite(t, 'POST', null, b)
const WH = randomUUID(), MATS = [randomUUID(), randomUUID()], LOCS = [1, 2, 3, 4].map(() => randomUUID())
const code = m => `${T}M${MATS.indexOf(m) + 1}`

async function cleanup() {
  for (const w of await restAll('Warehouse', `select=id&code=like.${T}*`)) {
    for (const g of await restAll('GroupDeliveryOrder', `select=id&warehouse_id=eq.${w.id}`)) {
      for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) { for (const i of await restAll('OutboundItem', `select=id&do_id=eq.${d.id}`)) await restWrite('OutboundScanEntry', 'DELETE', `item_id=eq.${i.id}`); await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`); await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`) }
      await restWrite('outbound_events', 'DELETE', `gdo_id=eq.${g.id}`).catch(() => { })
      await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`)
    }
    for (const e of await restAll('InventoryEntry', `select=id&warehouse_id=eq.${w.id}`)) await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=eq.${e.id}`)
    for (const t of ['PalletOperation', 'StocktakeLog', 'InventoryEntry', 'ProductionImport', 'Location']) await restWrite(t, 'DELETE', `warehouse_id=eq.${w.id}`)
  }
  await restWrite('Material', 'DELETE', `material_code=like.${T}*`)
  await restWrite('QAStatus', 'DELETE', `code=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `code=like.${T}*`)
}

// ── SỔ RIÊNG ──
const book = new Map()      // mã tem → { qty: số phải có (chưa trừ hàng xuất), imported, id, order }
const trips = []            // { id, do, items:[{id,mat}], gone }
const orders = []           // phiếu nhập
const ops = []              // nhật ký để lần lại lỗi
const s5 = [], stat = {}
const say = (name, r, d) => { const c = r.j?.error?.code ?? ''; ops.push(`${name} ${JSON.stringify(d)} → ${r.s} ${c}`); (stat[name] ??= { ok: 0, no: 0, why: {} })[r.s < 300 ? 'ok' : 'no']++; if (r.s >= 300) { const w = c || (r.j?.error?.message ?? '').slice(0, 45); stat[name].why[w] = (stat[name].why[w] ?? 0) + 1 } if (r.s >= 500) s5.push(ops.at(-1) + ' ' + (r.j?.error?.message ?? '').slice(0, 160)); return r.s < 300 }
let seq = 0
const live = () => [...book.entries()].filter(([, b]) => !b.gone)
const base = { qty_semantics: 'base' }

const OPS = {
  async nhap() { const o = pick(orders), q = int(20, 60), c = `221226_${code(o.mat)}_1_M1_${++seq}_B`, l = pick(LOCS)
    const r = await api(`/wms/inbound-orders/${o.id}/scan`, 'POST', { ...base, qr_code: c, location_id: l, cartons_override: q })
    if (say('nhap', r, { c, q })) book.set(c, { qty: q, imported: q, mat: o.mat, order: o.id }) },
  async suaNhap() { const x = pick(live().filter(([, b]) => b.order && b.id && !b.busy)); if (!x) return; const [c, b] = x, q = int(10, 70); b.busy = true
    const r = await api(`/wms/inbound-orders/${b.order}/entries/${b.id}`, 'PATCH', { ...base, cartons_imported: q }); if (say('suaNhap', r, { c, q })) { b.qty += q - b.imported; b.imported = q } b.busy = false },
  async xoaNhap() { const x = pick(live().filter(([, b]) => b.order && b.id && !b.busy)); if (!x) return; const [c, b] = x; b.busy = true
    const r = await api(`/wms/inbound-orders/${b.order}/entries/${b.id}`, 'DELETE', {}); if (say('xoaNhap', r, { c })) b.gone = true; b.busy = false },
  async dieuChinh() { const x = pick(live().filter(([, b]) => b.id)); if (!x) return; const [c, b] = x, d = pick([-7, -3, 2, 5, -40])
    const r = await api(`/wms/inventory/${b.id}/adjust`, 'PATCH', { ...base, adjustment: d, note: T }); if (say('dieuChinh', r, { c, d })) { b.qty += d; b.adj = (b.adj ?? 0) + d } },
  async chuyen() { const xs = [pick(live()), pick(live())].filter(x => x?.[1].id); if (!xs.length) return
    const r = await api('/wms/inventory/bulk-location', 'PATCH', { ids: [...new Set(xs.map(x => x[1].id))], location_id: pick(LOCS) }); say('chuyen', r, xs.map(x => x[0])) },
  async don() { const m = pick(MATS), xs = live().filter(([, b]) => b.mat === m); const a = pick(xs), b = pick(xs); if (!a || a === b) return
    const r = await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: a[0], child_pallet_codes: [b[0]], warehouse_id: WH }); say('don', r, { dich: a[0], con: b[0] }) },
  async go() { const x = pick(live()); if (!x) return; say('go', await api('/wms/pallet-ops/ungroup', 'POST', { pallet_codes: [x[0]], warehouse_id: WH }), x[0]) },
  async tach() { const x = pick(live()); if (!x) return; const q = int(1, 15)
    const r = await api('/wms/pallet-ops/split', 'POST', { ...base, source_pallet_code: x[0], children: [{ qty: q }], warehouse_id: WH })
    if (say('tach', r, { c: x[0], q, con: r.j?.data?.children?.[0]?.pallet_code })) { x[1].qty -= q; const k = r.j.data.children[0]; book.set(k.pallet_code, { qty: q, imported: q, mat: x[1].mat, id: k.id, src: x[0] }) } },   // mã con được dùng lại sau khi hoàn tác ⇒ ghi đè dòng cũ của sổ
  async hoanTac() { const list = (await api(`/wms/pallet-ops?warehouse_id=${WH}&warehouse_ids=${WH}&limit=50`)).j?.data; const rows = (Array.isArray(list) ? list : list?.rows ?? list?.items ?? []).filter(o => !o.undone_at); const o = pick(rows); if (!o) return
    const r = await api(`/wms/pallet-ops/${o.id}/undo`, 'POST', {}); if (say('hoanTac', r, { op: o.type, src: o.source_codes, dst: o.target_codes }) && o.type === 'SPLIT') for (const k of o.target_codes) { const b = book.get(k); if (b && !b.gone) { book.get(o.source_codes[0]).qty += b.qty; b.gone = true } } },
  async qa() { const x = pick(live().filter(([, b]) => b.id)); if (!x) return; const hold = rnd() < .5; const r = await api('/wms/inventory/bulk-qa', 'PATCH', { ids: [x[1].id], qa_status_id: hold ? QAX : null }); if (say('qa', r, { c: x[0], hold })) x[1].hold = hold },
  async kiem() { const x = pick(live().filter(([, b]) => b.id)); if (!x) return; say('kiem', await api(`/wms/inventory/${x[1].id}/stocktake`, 'POST', { ...base, physical_count: int(0, 60) }), x[0]) },
  async batDau() { const g = pick(trips.filter(t => !t.gone)); if (g) say('batDau', await api(`/wms/outbound/${g.id}/start`, 'POST', { license_plate: '29QA88001', exporter_name: 'x', loader_name: 'x' }), g.n) },
  async goBatDau() { const g = pick(trips.filter(t => !t.gone)); if (g) say('goBatDau', await api(`/wms/outbound/${g.id}/unstart`, 'POST', {}), g.n) },
  async quet(loose = false) { const g = pick(trips.filter(t => !t.gone)); if (!g) return; const it = pick(g.items), x = pick(live().filter(([, b]) => b.mat === it.mat)); if (!x) return
    const held = x[1].hold, r = await api(`/wms/outbound/${g.id}/items/${it.id}/scan`, 'POST', { ...base, qr_code: x[0], ...(rnd() < .7 ? { cartons_override: int(1, 25) } : {}), ...(loose ? { loose_picking_mode: true } : {}) })
    if (say(loose ? 'nhatLe' : 'quet', r, { g: g.n, it: it.n, c: x[0] }) && held && !concurrent) wrong.push(`quét được pallet đang giữ QA ${x[0]}`) },
  nhatLe: () => OPS.quet(true),
  async checkLe() { const g = pick(trips.filter(t => !t.gone)); if (!g) return; const it = pick(g.items); say('checkLe', await api(`/wms/outbound/${g.id}/items/${it.id}/confirm-loose`, 'POST', {}), { g: g.n, it: it.n }) },
  async xoaQuet() { const g = pick(trips.filter(t => !t.gone)); if (!g) return; const it = pick(g.items); const ss = await restAll('OutboundScanEntry', `select=id&item_id=eq.${it.id}&order=id`); const s = pick(ss); if (s) say('xoaQuet', await api(`/wms/outbound/${g.id}/items/${it.id}/scans/${s.id}`, 'DELETE'), { g: g.n, it: it.n }) },
  async xong() { const g = pick(trips.filter(t => !t.gone)); if (g) say('xong', await api(`/wms/outbound/${g.id}`, 'PATCH', { status: 'COMPLETED' }), g.n) },
  // Làm trọn một chuyến: chỉ có thao tác rời rạc thì chuyến gần như không bao giờ đủ để Hoàn thành
  async tronChuyen() { const g = pick(trips.filter(t => !t.gone)); if (!g) return
    await api(`/wms/outbound/${g.id}/start`, 'POST', { license_plate: '29QA88001', exporter_name: 'x', loader_name: 'x' })
    for (const it of g.items) { await api(`/wms/outbound/${g.id}/items/${it.id}/confirm-loose`, 'POST', {})
      for (const [c] of live().filter(([, b]) => b.mat === it.mat && !b.hold)) { const r = await api(`/wms/outbound/${g.id}/items/${it.id}/scan`, 'POST', { ...base, qr_code: c }); if (r.s < 300 && r.j.data.item.status === 'COMPLETED') break } }
    say('xong', await api(`/wms/outbound/${g.id}`, 'PATCH', { status: 'COMPLETED' }), g.n) },
  async xoaMoi() { await addTrip(); const g = trips.at(-1); if (say('xoaChuyen', await api(`/wms/outbound/${g.id}`, 'DELETE'), g.n)) g.gone = true },
  async boXong() { const g = pick(trips.filter(t => !t.gone)); if (g) say('boXong', await api(`/wms/outbound/${g.id}/uncomplete`, 'POST', {}), g.n) },
  async xoaChuyen() { const g = pick(trips.filter(t => !t.gone)); if (g && say('xoaChuyen', await api(`/wms/outbound/${g.id}`, 'DELETE'), g.n)) { g.gone = true } },
}
const WEIGHT = { nhap: 9, suaNhap: 3, xoaNhap: 1, dieuChinh: 6, chuyen: 6, don: 5, go: 3, tach: 5, hoanTac: 4, qa: 4, kiem: 2, batDau: 9, goBatDau: 2, quet: 26, nhatLe: 9, checkLe: 7, xoaQuet: 8, xong: 3, tronChuyen: 3, boXong: 5, xoaChuyen: .6, xoaMoi: 1 }
const BAG = Object.entries(WEIGHT).flatMap(([k, w]) => Array(Math.ceil(w * 2)).fill(k))
let QAX, concurrent = false
const wrong = [], bad = new Map()   // luật → ví dụ đầu tiên
const flag = (rule, msg) => { if (!bad.has(rule)) bad.set(rule, `${msg}\n        chuỗi gần nhất:\n          ${ops.slice(-(concurrent ? WIDTH + 2 : 6)).join('\n          ')}`) }

let tripNo = 0
async function addTrip() {
  const id = randomUUID(), d = randomUUID(), n = ++tripNo
  await P('GroupDeliveryOrder', { id, group_code: `${T}G${n}`, planned_date: DAY, delivery_date: DAY, warehouse_id: WH, status: 'PENDING', updated_at: now() })
  await P('OutboundDelivery', { id: d, gdo_id: id, delivery_code: `${T}D${n}`, updated_at: now() })
  const items = MATS.map((mat, i) => ({ id: randomUUID(), mat, n: i + 1 }))
  for (const it of items) { const q = int(12, 60); await P('OutboundItem', { id: it.id, do_id: d, material_id: it.mat, material_code_raw: code(it.mat), cartons_ordered: q, cartons_scanned: 0, loose_picking: int(0, 12), status: 'PENDING', updated_at: now() }) }
  trips.push({ id, items, n })
}

async function audit() {
  const [inv, gs] = await Promise.all([restAll('InventoryEntry', `select=id,pallet_code,cartons_imported,cartons_remaining,cartons_reserved,adjustment_qty,status,parent_pallet_code,location_id,material_id&warehouse_id=eq.${WH}`), restAll('GroupDeliveryOrder', `select=id,status,started_at,completed_at&warehouse_id=eq.${WH}`)])
  const its = trips.filter(t => !t.gone).flatMap(t => t.items.map(i => i.id))
  const [items, scans] = await Promise.all([restAll('OutboundItem', `select=id,cartons_ordered,cartons_scanned,status&id=in.(${its.join(',')})`), restAll('OutboundScanEntry', `select=id,item_id,inventory_entry_id,cartons_scanned,is_loose_picking,loose_confirmed&item_id=in.(${its.join(',')})`)])
  const byCode = new Map(inv.map(e => [e.pallet_code, e]))
  const out = {}, res = {}, sc = {}, pend = {}
  for (const s of scans) { const q = Number(s.cartons_scanned); sc[s.item_id] = (sc[s.item_id] ?? 0) + q; const p = s.is_loose_picking && !s.loose_confirmed; if (p) { res[s.inventory_entry_id] = (res[s.inventory_entry_id] ?? 0) + q; pend[s.item_id] = 1 } else out[s.inventory_entry_id] = (out[s.inventory_entry_id] ?? 0) + q }
  for (const e of inv) {
    if (!book.has(e.pallet_code)) flag('Mọi pallet trong DB đều do một thao tác đã nhận tạo ra', e.pallet_code)
    const b = book.get(e.pallet_code); if (!b) continue
    b.id = e.id
    const rem = Number(e.cartons_remaining), rs = Number(e.cartons_reserved ?? 0), want = b.qty - (out[e.id] ?? 0)
    if (!b.gone && rem !== want) { flag('Tồn từng pallet khớp sổ tính riêng', `${e.pallet_code}: DB còn ${rem}, sổ còn ${want}`); b.qty += rem - want }
    if (rs !== (res[e.id] ?? 0)) flag('Giữ chỗ = tổng nhặt lẻ chưa xác nhận', `${e.pallet_code}: giữ ${rs}, nhặt lẻ chưa xác nhận ${res[e.id] ?? 0}`)
    if (rem < 0 || rs < 0) flag('Tồn và giữ chỗ không âm', `${e.pallet_code}: còn ${rem} giữ ${rs}`)
    if (rs > rem) flag('Giữ chỗ không vượt số còn', `${e.pallet_code}: còn ${rem} giữ ${rs}`)
    if ((e.status === 'EXPORTED') !== (rem === 0)) flag('Trạng thái pallet khớp số còn', `${e.pallet_code}: ${e.status} còn ${rem}`)
    if (e.parent_pallet_code) { const p = byCode.get(e.parent_pallet_code); if (!p) flag('Tem đầu nhóm dồn còn tồn tại', `${e.pallet_code} → ${e.parent_pallet_code}`); else { if (p.parent_pallet_code) flag('Nhóm dồn chỉ một tầng, không vòng', `${e.pallet_code} → ${p.pallet_code} → ${p.parent_pallet_code}`) } }
  }
  for (const [c, b] of book) if (!b.gone && !byCode.has(c)) { flag('Pallet đã nhập không tự biến mất', c); b.gone = true }
  for (const [c, b] of book) if (b.gone && Number(byCode.get(c)?.cartons_remaining ?? 0) > 0) flag('Pallet đã xoá / đã hoàn tác không còn tồn', c)
  for (const i of items) {
    const q = Number(i.cartons_scanned), o = Number(i.cartons_ordered)
    if (q !== (sc[i.id] ?? 0)) flag('Đã xuất của dòng hàng = tổng lượt quét', `dòng ${i.id.slice(0, 8)}: ghi ${q}, tổng quét ${sc[i.id] ?? 0}`)
    if ((sc[i.id] ?? 0) > o) flag('Không xuất vượt đơn', `quét ${sc[i.id]}/${o}`)
    if (i.status === 'COMPLETED' && (q < o || pend[i.id])) flag('Dòng "đủ" thì phải đủ số và không còn nhặt lẻ chờ', `${q}/${o} chờ=${!!pend[i.id]}`)
    if (i.status !== 'COMPLETED' && q >= o && !pend[i.id]) flag('Dòng đã đủ số thì phải ở trạng thái đủ', `${i.status} ${q}/${o}`)
  }
  for (const g of gs) { if (g.status === 'COMPLETED' && trips.find(t => t.id === g.id)?.items.some(i => pend[i.id])) flag('Chuyến hoàn thành không còn nhặt lẻ chờ xác nhận', g.id.slice(0, 8)); if (g.status === 'PENDING' && g.started_at) flag('Chuyến chờ thì chưa có mốc bắt đầu', g.id.slice(0, 8)) }
  for (const s of scans) if (!inv.some(e => e.id === s.inventory_entry_id)) flag('Lượt quét luôn trỏ tới pallet còn dòng', s.id.slice(0, 8))
}

await cleanup()
try {
  QAX = randomUUID()
  await P('Warehouse', { id: WH, code: `${T}WH`, name: `${T} kho`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now() })
  await P('QAStatus', { id: QAX, code: `${T}H`, name: `${T} giữ`, updated_at: now() })
  for (const m of MATS) await P('Material', { id: m, material_code: code(m), material_description: code(m), short_name: code(m), category: 'TP', base_unit: 'KG', cartons_per_pallet: 60, shelf_life_days: 365, is_active: true, updated_at: now() })
  for (const [i, l] of LOCS.entries()) await P('Location', { id: l, location_code: `${T}-L${i + 1}`, warehouse_id: WH, row: T, shelf: String(i + 1), sub_code: T, max_pallets: 999, is_active: true, created_at: now(), updated_at: now() })
  for (const mat of MATS) { const id = randomUUID(); await P('ProductionImport', { id, import_code: `${T}I${orders.length + 1}`, warehouse_id: WH, material_id: mat, source_type: 'FACTORY', status: 'OPEN', import_date: DAY, planned_pallets: 999, updated_at: now() }); orders.push({ id, mat }) }
  for (let i = 0; i < 3; i++) await addTrip()
  // Các thao tác hiếm khi trúng điều kiện: làm chắc một lần trên bản ghi vừa tạo, phần còn lại để máy trộn
  await OPS.nhap(); await audit(); await OPS.suaNhap(); await OPS.xoaNhap(); await audit()
  { const g = trips[0]; await api(`/wms/outbound/${g.id}/start`, 'POST', { license_plate: '29QA88001', exporter_name: 'x', loader_name: 'x' }); say('goBatDau', await api(`/wms/outbound/${g.id}/unstart`, 'POST', {}), g.n) }
  for (let i = 0; i < 8; i++) await OPS.nhap()
  await audit()
  let t0 = Date.now()
  for (let i = 0; i < STEPS; i++) { await OPS[pick(BAG)](); await audit(); if (trips.filter(t => !t.gone).length < 3 || i % 70 === 69) await addTrip() }
  const seqBad = new Map(bad); bad.clear()
  console.log(`  pha tuần tự: ${STEPS} bước, ${Math.round((Date.now() - t0) / 1000)} giây`)
  for (const [k, v] of seqBad) check(`[tuần tự] ${k}`, false, v)
  if (!seqBad.size) check(`[tuần tự] ${STEPS} bước ngẫu nhiên: mọi luật sổ giữ đúng sau TỪNG bước`, true, `mã ngẫu nhiên ${SEED}`)
  check('[tuần tự] Không quét được pallet đang giữ QA', !wrong.length, wrong[0] ?? '')

  concurrent = true; t0 = Date.now(); s5.length = s5.length
  for (let i = 0; i < BATCHES; i++) {
    // thu hẹp vùng tranh chấp: mỗi loạt chỉ một vài loại thao tác, dễ đụng nhau thật
    const kinds = rnd() < .5 ? pick([['xoaQuet', 'checkLe', 'nhatLe'], ['quet', 'xoaQuet'], ['quet', 'nhatLe', 'dieuChinh', 'tach'], ['don', 'chuyen', 'go', 'don'], ['xoaQuet', 'xong', 'checkLe'], ['tach', 'hoanTac', 'quet'], ['suaNhap', 'quet', 'dieuChinh'], ['batDau', 'goBatDau', 'quet']]) : BAG
    if (rnd() < .6) { const g = pick(trips.filter(t => !t.gone)); if (g) await api(`/wms/outbound/${g.id}/start`, 'POST', { license_plate: '29QA88001', exporter_name: 'x', loader_name: 'x' }) }
    await Promise.all(Array.from({ length: WIDTH }, () => OPS[pick(kinds)]()))
    await audit()
    if (trips.filter(t => !t.gone).length < 3 || i % 12 === 11) await addTrip()
    if (live().length < 10) await OPS.nhap()
  }
  console.log(`  pha đua: ${BATCHES} loạt × ${WIDTH} người, ${Math.round((Date.now() - t0) / 1000)} giây`)
  for (const [k, v] of bad) check(`[đua] ${k}`, false, v)
  if (!bad.size) check(`[đua] ${BATCHES * WIDTH} thao tác cùng lúc: mọi luật sổ giữ đúng`, true, `mã ngẫu nhiên ${SEED}`)
  check('Không thao tác nào ra lỗi 5xx', !s5.length, s5.slice(0, 4).join(' | '))
  const lazy = Object.keys(WEIGHT).filter(k => !['tronChuyen', 'xoaMoi'].includes(k) && !stat[k]?.ok)
  check('Mọi loại thao tác đều có lần làm được (chuỗi ngẫu nhiên không rỗng)', !lazy.length, lazy.map(k => `${k}: ${JSON.stringify(stat[k]?.why ?? {})}`).join(' · '))
  console.log('  ' + Object.entries(stat).map(([k, v]) => `${k} ${v.ok}/${v.ok + v.no}`).join(' · '))
  if (process.env.QA88_WHY) console.log(JSON.stringify(stat, null, 1))
} finally { await cleanup() }
console.log(`  chạy lại đúng chuỗi: QA88_SEED=${SEED}`)
finish('RANDOM-DAY')
