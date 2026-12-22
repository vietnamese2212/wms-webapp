// GÓI 86 — CÁC CỬA LỆCH LUẬT TÌM RA KHI ĐÓNG VAI VẬN HÀNH (22/12/2026):
// [1] LOẠI KHO của ô: chuyển vị trí · dồn · tách · upload tồn cùng luật với cửa nhập (utils/locationCategory)
// [2] DỒN PALLET NGUYÊN TỬ: hai người dồn A→B và B→A cùng lúc không tạo vòng cha–con (RPC pallet_merge_apply)
// [3] SỬA HÀNG LOẠT để lại vết (sổ điều chỉnh delta 0) · không đổi mã pallet đã xuất · NSX tương lai bị chặn
// [4] QUYỀN "Nhận chuyển kho" chỉ mở phiếu CHUYỂN KHO, không đụng được phiếu Nhập SX
// [5] ĐẦU VÀO phiếu nhập: kế hoạch âm · ngày 2099 · sửa số pallet về 0
// [6] CHUYẾN RỖNG không hoàn thành được · [7] Sơ đồ kho đếm QA giữ theo cờ QA
// Kho + mã + chức danh riêng của gói, tag QA86, dọn 0 sót.
import { randomUUID } from 'crypto'
import * as XLSX from '../../backend/node_modules/xlsx/xlsx.mjs'
import { login, api, check, finish, BASE, restAll, restWrite, restRpc, authToken } from './lib.mjs'

console.log('── GÓI 86 · CỬA LỆCH LUẬT (đóng vai vận hành 22/12) ──')
await login()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const T = 'QA86'
const now = () => new Date().toISOString()
const day = (o = 0) => new Date(Date.now() + o * 86400e3).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const WH = randomUUID(), jid = randomUUID(), eid = randomUUID(), pw = 'Qa86' + randomUUID().slice(0, 10) + '!'
const M1 = randomUUID(), M2 = randomUUID()          // M1 loại TP · M2 loại NVL
const err = r => `${r.s} ${r.j?.error?.code ?? ''}`

async function cleanup() {
  for (const w of await restAll('Warehouse', `select=id&code=like.${T}*`)) {
    for (const g of await restAll('GroupDeliveryOrder', `select=id&warehouse_id=eq.${w.id}`)) {
      for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) { await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`); await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`) }
      await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`)
    }
    for (const e of await restAll('InventoryEntry', `select=id&warehouse_id=eq.${w.id}`)) await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=eq.${e.id}`)
    await restWrite('PalletOperation', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('StocktakeLog', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('ProductionImport', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('Location', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('WarehouseZone', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('UserWarehouseAccess', 'DELETE', `warehouse_id=eq.${w.id}`)
  }
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) { await restWrite('auth_login_events', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {}); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('JobTitle', 'DELETE', `name=like.${T}*`)
  await restWrite('Material', 'DELETE', `material_code=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `code=like.${T}*`)
}
await cleanup()

try {
  await restWrite('Warehouse', 'POST', null, { id: WH, code: `${T}WH`, name: `${T} kho`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now() })
  const mk = (id, code, cat) => restWrite('Material', 'POST', null, { id, material_code: code, material_description: code, short_name: code, category: cat, base_unit: 'KG', cartons_per_pallet: 100, is_active: true, updated_at: now() })
  await mk(M1, `${T}M1`, 'TP'); await mk(M2, `${T}M2`, 'NVL')
  const loc = async (code, cats, max = 30) => { const id = randomUUID(); await restWrite('Location', 'POST', null, { id, location_code: `${T}-${code}`, warehouse_id: WH, row: T, shelf: code, sub_code: T, max_pallets: max, is_active: true, categories: cats, created_at: now(), updated_at: now() }); return id }
  const LTP = await loc('TP', ['TP']), LTP2 = await loc('TP2', ['TP']), LNVL = await loc('NVL', ['NVL']), LALL = await loc('ALL', null)
  let n = 0
  const pal = async (mat, l, x = {}) => { const id = randomUUID(), code = `221226_${mat === M1 ? T + 'M1' : T + 'M2'}_1_M1_${++n}_B`
    await restWrite('InventoryEntry', 'POST', null, { id, pallet_code: code, material_id: mat, warehouse_id: WH, location_id: l, cartons_imported: 100, cartons_remaining: 100, cartons_reserved: 0, adjustment_qty: 0, stack_layer: 1, status: 'IN_STOCK', origin: 'IMPORT', production_date: `${day(-10)}T00:00:00`, import_date: day(-5), created_at: now(), updated_at: now(), ...x })
    return { id, code } }
  const row = async id => (await restAll('InventoryEntry', `select=*&id=eq.${id}`))[0]
  const logs = async id => restAll('InventoryAdjustmentLog', `select=delta,note,cartons_before,cartons_after&entry_id=eq.${id}`)
  const Q = { qty_semantics: 'base' }

  // ── [1] loại kho của ô ──
  const p1 = await pal(M2, LNVL), p2 = await pal(M1, LTP)
  const mv = await api('/wms/inventory/bulk-location', 'PATCH', { ids: [p1.id], location_id: LTP })
  check('[1a] Chuyển pallet NVL vào ô chỉ nhận TP ⇒ 422, pallet đứng yên (cũ: 200)', mv.s === 422 && mv.j?.error?.code === 'LOCATION_CATEGORY_MISMATCH' && (await row(p1.id)).location_id === LNVL, err(mv))
  const mvOk = await api('/wms/inventory/bulk-location', 'PATCH', { ids: [p1.id], location_id: LALL })
  check('[1b] Chuyển vào ô chưa khai loại ⇒ 200', mvOk.s === 200 && (await row(p1.id)).location_id === LALL, err(mvOk))
  const mg = await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: p2.code, child_pallet_codes: [p1.code], warehouse_id: WH })
  check('[1c] Dồn pallet NVL về tem đích nằm ở ô TP ⇒ 422 (cũ: 200, kéo NVL vào ô TP)', mg.s === 422 && mg.j?.error?.code === 'LOCATION_CATEGORY_MISMATCH', err(mg))
  const sp = await api('/wms/pallet-ops/split', 'POST', { ...Q, source_pallet_code: p1.code, children: [{ qty: 10 }], location_id: LTP, warehouse_id: WH })
  check('[1d] Tách pallet NVL đặt con vào ô TP ⇒ 422, tem gốc còn đủ 100 (cũ: 200)', sp.s === 422 && Number((await row(p1.id)).cartons_remaining) === 100, err(sp))
  const spNeg = await api('/wms/pallet-ops/split', 'POST', { ...Q, source_pallet_code: p1.code, children: [{ qty: 10 }, { qty: -5 }], warehouse_id: WH })
  check('[1e] Tách có dòng số âm ⇒ 4xx, không tách dòng nào (cũ: bỏ im dòng âm, tách dòng kia)', spNeg.s >= 400 && spNeg.s < 500 && Number((await row(p1.id)).cartons_remaining) === 100, err(spNeg))
  const up = async (rows) => {
    const ws = XLSX.utils.aoa_to_sheet([['Mã pallet', 'Mã hàng', 'Kho (mã)', 'Mã vị trí', 'Số thùng', 'Ngày SX'], ...rows]), wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Ton')
    const fd = new FormData(); fd.append('file', new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })]), 'ton.xlsx')
    const r = await fetch(`${BASE}/api/wms/inventory/upload?preflight=1`, { method: 'POST', headers: { Authorization: `Bearer ${authToken()}` }, body: fd }); return { s: r.status, j: await r.json().catch(() => null) } }
  const u1 = await up([[`221226_${T}M2_1_M1_901_B`, `${T}M2`, `${T}WH`, `${T}-TP`, 5, day(-3)], [`221226_${T}M1_1_M1_902_B`, `${T}M1`, `${T}WH`, `${T}-TP`, 5, day(40)], [`221226_${T}M1_1_M1_903_B`, `${T}M1`, `${T}WH`, `${T}-TP`, 5, day(-3)]])
  const ue = u1.j?.data?.errors ?? []
  check('[1f] Upload tồn: dòng sai loại kho + dòng NSX tương lai báo lỗi, dòng đúng không (cũ: 0 lỗi)', u1.s === 200 && ue.length === 2 && ue.some(e => /thuộc loại/.test(e)) && ue.some(e => /TƯƠNG LAI/.test(e)), `http=${u1.s} ${JSON.stringify(ue).slice(0, 250)}`)

  const LSM = await loc('SM', ['TP'], 2)
  await pal(M1, LSM)
  const u2 = await up([1, 2].map(i => [`221226_${T}M1_1_M1_91${i}_B`, `${T}M1`, `${T}WH`, `${T}-SM`, 5, day(-3)]))
  const u3 = await up([[`221226_${T}M1_1_M1_914_B`, `${T}M1`, `${T}WH`, `${T}-SM`, 5, day(-3)]])
  const wOf = u => (u.j?.data?.warnings ?? []).filter(w => /vượt sức chứa/.test(w))
  check('[1g] Upload tồn 2 pallet vào ô chứa 2 đang có 1 ⇒ cảnh báo vượt sức chứa 3/2, không chặn (cũ: im) · nạp 1 ⇒ không cảnh báo', u2.s === 200 && wOf(u2).length === 1 && /3\/2/.test(wOf(u2)[0]) && u3.s === 200 && wOf(u3).length === 0, JSON.stringify([u2.j?.data?.warnings, u3.j?.data?.warnings]).slice(0, 300))
  // mã chỉ khác chữ hoa / thường không thành bản ghi thứ hai
  const dup = async (t, b) => { try { await restWrite(t, 'POST', null, b); return 'GHI ĐƯỢC' } catch (e) { return /23505|duplicate/i.test(String(e?.message ?? e)) ? 'chặn' : String(e?.message ?? e).slice(0, 120) } }
  const pc = await pal(M1, LTP)
  const [dm, dl, dp] = [
    await dup('Material', { id: randomUUID(), material_code: `${T}m1`, material_description: 'x', short_name: 'x', category: 'TP', base_unit: 'KG', is_active: true, updated_at: now() }),
    await dup('Location', { id: randomUUID(), location_code: `${T}-tp`, warehouse_id: WH, row: T, shelf: 'tp', sub_code: T, max_pallets: 1, is_active: true, created_at: now(), updated_at: now() }),
    await dup('InventoryEntry', { ...(await row(pc.id)), id: randomUUID(), pallet_code: pc.code.toLowerCase() })]
  check('[1h] Mã hàng · mã vị trí · tem còn tồn chỉ khác chữ hoa / thường ⇒ DB chặn (cũ: hai bản ghi)', [dm, dl, dp].every(x => x === 'chặn'), `${dm} · ${dl} · ${dp}`)

  // ── [2] dồn đua ──
  let cyc = 0, bothOk = 0
  const wrong = []
  for (let i = 0; i < 12; i++) {
    const a = await pal(M1, LTP), b = await pal(M1, LTP2)
    const rs = await Promise.all([api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: a.code, child_pallet_codes: [b.code], warehouse_id: WH }), api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: b.code, child_pallet_codes: [a.code], warehouse_id: WH })])
    const [ra, rb] = [await row(a.id), await row(b.id)]
    if (ra.parent_pallet_code && rb.parent_pallet_code) cyc++
    if (rs.every(r => r.s === 200)) bothOk++
    if (!rs.some(r => r.s === 200) || rs.some(r => r.s >= 500)) wrong.push(rs.map(err).join('/'))
  }
  check('[2] 12 lượt hai người dồn A→B và B→A cùng lúc ⇒ 0 vòng cha–con, mỗi lượt đúng một người được (cũ: vòng)', cyc === 0 && bothOk === 0 && !wrong.length, `vòng=${cyc} cả hai 200=${bothOk} khác=${wrong.join(' | ')}`)

  // ── [3] sửa hàng loạt ──
  const p3 = await pal(M1, LALL), pX = await pal(M1, LALL, { status: 'EXPORTED', cartons_remaining: 0 })
  const rX = await api('/wms/inventory/bulk-material', 'PATCH', { ids: [pX.id], material_id: M2 })
  check('[3a] Đổi mã hàng pallet đã xuất hết ⇒ 409, mã giữ nguyên (cũ: 200 — viết lại lịch sử lô đã giao)', rX.s === 409 && (await row(pX.id)).material_id === M1, err(rX))
  const p3d = await pal(M1, LTP2), rC = await api('/wms/inventory/bulk-material', 'PATCH', { ids: [p3d.id], material_id: M2 })
  check('[3d] Đổi mã TP → mã NVL khi pallet nằm ở ô chỉ nhận TP ⇒ 422, mã giữ nguyên (cũ: 200 — Gemini tìm ra khi kiểm lại)', rC.s === 422 && rC.j?.error?.code === 'LOCATION_CATEGORY_MISMATCH' && (await row(p3d.id)).material_id === M1, err(rC))
  const [qaX] = (await restAll('QAStatus', 'select=id,code,name')).filter(q => q.code !== 'OK')
  const b1 = await api('/wms/inventory/bulk-material', 'PATCH', { ids: [p3.id], material_id: M2 }), b2 = await api('/wms/inventory/bulk-qa', 'PATCH', { ids: [p3.id], qa_status_id: qaX.id })
  const b3 = await api('/wms/inventory/bulk-production-date', 'PATCH', { ids: [p3.id], production_date: day(-20) }), b4 = await api('/wms/inventory/bulk-ncc', 'PATCH', { ids: [p3.id], ncc_id: null, shelf_life_days: 90 })
  await restWrite('InventoryEntry', 'PATCH', `id=eq.${p3.id}`, { stocktake_flagged: true, stocktake_flag_note: 'lệch' })
  const b5 = await api(`/wms/inventory/${p3.id}/unflag`, 'PATCH', {}), same = await api('/wms/inventory/bulk-qa', 'PATCH', { ids: [p3.id], qa_status_id: qaX.id })
  const L3 = await logs(p3.id)
  check('[3b] Đổi mã · QA · NSX · NCC/HSD · bỏ cờ kiểm kê: mỗi việc một dòng vết delta 0, đổi lại y như cũ thì không ghi (cũ: 0 dòng)',
    [b1, b2, b3, b4, b5, same].every(r => r.s === 200) && L3.length === 5 && L3.every(l => Number(l.delta) === 0 && Number(l.cartons_before) === 100 && Number(l.cartons_after) === 100) && ['mã hàng', 'QA', 'NSX', 'HSD', 'cờ kiểm kê'].every(k => L3.some(l => l.note.includes(k))),
    `${[b1, b2, b3, b4, b5].map(r => r.s)} vết=${L3.map(l => l.note).join(' ; ')}`)
  const fut = await api('/wms/inventory/bulk-production-date', 'PATCH', { ids: [p3.id], production_date: day(30) })
  check('[3c] Đổi NSX sang ngày tương lai ⇒ 422 (cũ: 200)', fut.s === 422, err(fut))

  // ── [4] quyền Nhận chuyển kho ──
  await restWrite('JobTitle', 'POST', null, { id: jid, name: `${T} thủ kho nhận`, updated_at: now(), module_permissions: { tms_plan: ['view', 'confirm_receipt'], inbound: ['view'] } })
  await restWrite('Employee', 'POST', null, { id: eid, employee_code: `${T}NV`, name: `${T} nv`, email: `${T.toLowerCase()}@test.local`, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: WH, warehouse_scope: 'ASSIGNED', updated_at: now() })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: WH })
  const tk = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${T.toLowerCase()}@test.local`, password: pw }) })).json())?.data?.token
  const as = async (p, method, body) => { const r = await fetch(`${BASE}/api${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` }, body: JSON.stringify(body ?? {}) }); return { s: r.status, j: await r.json().catch(() => null) } }
  const imp = async (src) => { const id = randomUUID(); await restWrite('ProductionImport', 'POST', null, { id, import_code: `${T}_N_${src}_${++n}`, warehouse_id: WH, material_id: M1, location_id: LTP, status: 'OPEN', source_type: src, warehouse_type: 'TP', import_date: day(), created_at: now(), updated_at: now() }); return id }
  const fac = await imp('FACTORY'), tra = await imp('TRANSFER')
  const pF = await pal(M1, LTP, { import_order_id: fac, import_date: day() })
  const s1 = await as(`/wms/inbound-orders/${fac}/scan`, 'POST', { ...Q, qr_code: `221226_${T}M1_1_M1_777_B`, location_id: LTP, cartons_override: 5 })
  const s2 = await as(`/wms/inbound-orders/${fac}/complete`, 'POST'), s3 = await as(`/wms/inbound-orders/${fac}/cancel`, 'POST'), s4 = await as(`/wms/inbound-orders/${fac}/entries/${pF.id}`, 'DELETE')
  const s5 = await as(`/wms/inbound-orders/${tra}/scan`, 'POST', { ...Q, qr_code: `221226_${T}M1_1_M1_778_B`, location_id: LTP, cartons_override: 5 })
  const facRow = (await restAll('ProductionImport', `select=status&id=eq.${fac}`))[0]
  check('[4] Chỉ có quyền Nhận chuyển kho: quét / hoàn thành / huỷ / xoá pallet của phiếu Nhập SX ⇒ 403 (cũ: 200) · quét phiếu CHUYỂN KHO ⇒ 200',
    [s1, s2, s3, s4].every(r => r.s === 403) && facRow?.status === 'OPEN' && !!(await row(pF.id)) && s5.s === 200, `${[s1, s2, s3, s4].map(err)} chuyển kho=${err(s5)} ${s5.j?.error?.message ?? ''}`)

  // ── [5] đầu vào phiếu nhập ──
  const base = { ...Q, warehouse_id: WH, material_id: M1, location_id: LTP, source_type: 'FACTORY', warehouse_type: 'TP', import_date: day() }
  const c1 = await api('/wms/inbound-orders', 'POST', { ...base, planned_pallets: -3 }), c2 = await api('/wms/inbound-orders', 'POST', { ...base, import_date: '2099-01-01' }), c3 = await api('/wms/inbound-orders', 'POST', { ...base, planned_pallets: 2, notes: T })
  const c4 = await api(`/wms/inbound-orders/${fac}`, 'PATCH', { ...Q, planned_cartons: -10 })
  check('[5a] Tạo / sửa phiếu: kế hoạch âm · ngày 2099 ⇒ 400 (cũ: 201 / 200) · phiếu đúng ⇒ 201', c1.s === 400 && c2.s === 400 && c4.s === 400 && c3.s < 300, `${err(c1)} · ${err(c2)} · ${err(c4)} · ${err(c3)}`)
  const e0 = await api(`/wms/inbound-orders/${fac}/entries/${pF.id}`, 'PATCH', { ...Q, cartons_imported: 0 }), e1 = await api(`/wms/inbound-orders/${fac}/entries/${pF.id}`, 'PATCH', { ...Q, cartons_imported: 80 })
  const LF = await logs(pF.id)
  check('[5b] Sửa số pallet về 0 ⇒ 422 (cũ: 200, pallet ma chiếm chỗ) · sửa 100 → 80 ⇒ 200 + một dòng vết', e0.s === 422 && e1.s === 200 && Number((await row(pF.id)).cartons_remaining) === 80 && LF.length === 1 && Number(LF[0].cartons_after) === 80, `${err(e0)} · ${err(e1)} vết=${LF.map(l => l.note)}`)

  // ── [6] chuyến rỗng ──
  const g = randomUUID(), d = randomUUID()
  await restWrite('GroupDeliveryOrder', 'POST', null, { id: g, group_code: `${T}WH_X_RONG`, warehouse_id: WH, status: 'IN_PROGRESS', started_at: now(), planned_date: day(), delivery_date: day(), updated_at: now() })
  await restWrite('OutboundDelivery', 'POST', null, { id: d, gdo_id: g, delivery_code: `${T}DO`, distributor_name: `${T} NPP`, updated_at: now() })
  await restWrite('OutboundItem', 'POST', null, { id: randomUUID(), do_id: d, material_id: M1, material_code_raw: `${T}M1`, cartons_ordered: 0, cartons_scanned: 0, updated_at: now() })
  const cp = await api(`/wms/outbound/${g}`, 'PATCH', { status: 'COMPLETED' })
  check('[6] Hoàn thành chuyến mà mọi dòng đơn bằng 0 ⇒ 422 TRIP_EMPTY (cũ: 200, DO tính đã xuất)', cp.s === 422 && cp.j?.error?.code === 'TRIP_EMPTY', err(cp))

  // ── [7] sơ đồ kho ──
  const pq = await pal(M1, await loc('QA', ['TP']), { qa_status_id: qaX.id })
  const occ = (await restRpc('warehouse_map_occupancy', { p_warehouse_id: WH })).find(o => o.location_id && o.quarantine > 0 && o.pallets === 1)
  const ct = await api(`/masterdata/locations/${(await row(pq.id)).location_id}/contents`)
  check('[7] Pallet mang cờ QA giữ (trạng thái IN_STOCK): sơ đồ + bảng nội dung ô đều đếm là QA giữ (cũ: 0)', occ?.quarantine === 1 && ct.j?.data?.qa_hold === 1, `sơ đồ=${occ?.quarantine} ô=${ct.s}/${ct.j?.data?.qa_hold}`)

  // ── [8] Tối ưu vị trí: khu nhận cả TP lẫn NVL, ô đông hàng nhất chỉ nhận NVL ⇒ không gom hàng TP về đó (lúc quét thực hiện sẽ bị chặn) ──
  await restWrite('WarehouseZone', 'POST', null, { id: randomUUID(), warehouse_id: WH, code: `${T}Z`, name: `${T} khu`, categories: ['TP', 'NVL'], is_active: true, pick_rank: 1, created_at: now(), updated_at: now() })
  const LD = await loc('ZD', ['NVL']), LE = await loc('ZE', ['TP'])
  await restWrite('Location', 'PATCH', `id=in.(${LD},${LE})`, { sub_code: `${T}Z` })
  await pal(M1, LD); await pal(M1, LD); await pal(M1, LE)
  const pvBody = { warehouse_id: WH, level: 'EASY', principle: 'FEFO', days: 30, max_moves: 50, categories: ['TP'] }
  const toLD = r => (r.j?.data?.lines ?? []).filter(l => l.to_location_id === LD).length
  const pv1 = await api('/wms/slotting/plans/preview', 'POST', pvBody)
  await restWrite('Location', 'PATCH', `id=eq.${LD}`, { categories: ['TP', 'NVL'] })
  const pv2 = await api('/wms/slotting/plans/preview', 'POST', pvBody)
  check('[8] Tối ưu vị trí không gom hàng TP về ô chỉ nhận NVL (cũ: có đề xuất, quét mới bị chặn) · ô nhận cả hai loại thì vẫn gom', pv1.s === 200 && toLD(pv1) === 0 && toLD(pv2) === 1, `${err(pv1)} vào ô NVL=${toLD(pv1)} · ${err(pv2)} ô mở=${toLD(pv2)}`)
} finally {
  await cleanup()
  const left = (await restAll('Warehouse', `select=id&code=like.${T}*`)).length + (await restAll('Material', `select=id&material_code=like.${T}*`)).length + (await restAll('Employee', `select=id&employee_code=like.${T}*`)).length
  check('[9] Dọn 0 sót', left === 0, `còn ${left}`)
}
finish('OPS-SIM-DOORS')
