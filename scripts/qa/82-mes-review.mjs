// GÓI 82 — SẢN XUẤT (MES) · SỔ ĐÓNG GÓI (rà Gemini nhóm MES, sửa 16/12 — docs/plans/APP_REVIEW_2026-12-10.md MES-03 … MES-S3)
// Dữ liệu dựng riêng: kho QA82P (đóng gói) + QA82C (kho chế biến con), bồn / mã / quy trình / trang sổ tiền tố QA82. Dọn 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, restAll, restWrite, restRpc, blankRecipe, chunk } from './lib.mjs'

console.log('── GÓI 82 · SẢN XUẤT (MES) · SỔ ĐÓNG GÓI ──')
await login()
const T = 'QA82', now = () => new Date().toISOString()
const WP = 'QA82_P', WC = 'QA82_C', BTP = 'QA82_BTP', KHAC = 'QA82_KHAC', D1 = 'QA82_D1', TRONG = 'QA82_TRONG', TP = 'QA82_TP'
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 120)}`
const code = r => r.j?.error?.code
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)

async function cleanup() {
  for (const r of await restAll('packing_runs', `select=id&warehouse_id=eq.${WP}`)) { await restWrite('tank_movement', 'DELETE', `packing_run_id=eq.${r.id}`); await restWrite('packing_logs', 'DELETE', `run_id=eq.${r.id}`) }
  await restWrite('packing_runs', 'DELETE', `warehouse_id=eq.${WP}`)
  const bs = await restAll('production_batch', `select=id,parent_batch_id&warehouse_id=eq.${WC}`), ts = await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)
  for (const c of chunk(ts.map(t => t.id), 100)) for (const t of ['tank_movement', 'tank_lot', 'tank_fill_void']) await restWrite(t, 'DELETE', `tank_id=in.(${c.join(',')})`)
  for (const part of [bs.filter(b => b.parent_batch_id), bs.filter(b => !b.parent_batch_id)]) for (const c of chunk(part.map(b => b.id), 100)) {
    for (const t of ['batch_pour_scan', 'batch_process_log', 'batch_requirement', 'production_batch_tank', 'production_batch_stage_tank', 'production_batch_dev_line', 'production_batch_fact'])
      await restWrite(t, 'DELETE', `batch_id=in.(${c.join(',')})`).catch(() => {})
    await restWrite('production_batch', 'DELETE', `id=in.(${c.join(',')})`)
  }
  for (const m of [BTP, KHAC, D1, TRONG]) { await restWrite('production_material_route', 'DELETE', `material_id=eq.${m}`); await restWrite('production_recipe', 'DELETE', `material_id=eq.${m}`) }
  await restWrite('production_route', 'DELETE', `name=like.${T}*`)
  await restWrite('production_tank', 'DELETE', `warehouse_id=eq.${WC}`)
  await restWrite('Material', 'DELETE', `id=eq.${D1}`)
  await restWrite('Material', 'DELETE', `id=in.(${[BTP, KHAC, TRONG, TP].join(',')})`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('JobTitle', 'DELETE', `name=like.${T}*`)
  await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=in.(${WC},${WP})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}
let userN = 0
async function user(perms, wh, cats) {
  const jid = randomUUID(), eid = randomUUID(), pw = 'Qa82' + randomUUID().slice(0, 10) + '!', tag = `${T}U${++userN}`, email = `${tag.toLowerCase()}-${randomUUID().slice(0, 6)}@test.local`
  await restWrite('JobTitle', 'POST', null, { id: jid, name: tag, updated_at: now(), module_permissions: perms })
  await restWrite('Employee', 'POST', null, { id: eid, employee_code: tag, name: tag, email, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: wh, warehouse_scope: 'ASSIGNED', allowed_categories: cats, updated_at: now() })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: wh })
  const tk = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) })).json().catch(() => null))?.data?.token
  return async (p) => { const r = await fetch(`${BASE}/api${p}`, { headers: { Authorization: `Bearer ${tk}` } }); return { s: r.status, j: await r.json().catch(() => null) } }
}
let tankN = 0, cyc = 0
const tank = async (type, x = {}) => {
  const r = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: `${T}-${type.slice(0, 2)}${++tankN}`, capacity: 1000, tank_type: type, ...x })
  if (r.s !== 201) throw new Error('bồn ' + err(r))
  return r.j.data
}
const openRaw = (tanks, x = {}) => api('/wms/production/batches', 'POST', { warehouse_id: WC, material_id: BTP, prod_date: TODAY, cycle: `C${++cyc}`, shift: 'Ca 1', planned_qty: 100, tank_ids: tanks.map(t => t.id), ...x })
const open = async (tanks, x) => { const r = await openRaw(tanks, x); if (r.s !== 201) throw new Error('mẻ ' + err(r)); return r.j.data }
const fill = (b, t, qty = 100, x = {}) => api(`/wms/production/tanks/${t.id}/fill`, 'POST', { batch_id: b.id, qty, ...x })
const qa = (t, s, note) => api(`/wms/production/tanks/${t.id}/qa`, 'POST', { qa_status: s, ...(note ? { note } : {}) })
const move = (a, b, qty = 100, x = {}) => api(`/wms/production/tanks/${a.id}/transfer`, 'POST', { to_tank_id: b.id, qty, ...x })
const discard = (t, qty) => api(`/wms/production/tanks/${t.id}/discard`, 'POST', { qty, reason: 'QA82 xả' })
const draw = (t, qty, x = {}) => api(`/wms/production/tanks/${t.id}/draw`, 'POST', { qty, ...x })
const patchTank = (t, x) => api(`/wms/production/tanks/${t.id}`, 'PATCH', x)
const stageSet = (b, stages) => api(`/wms/production/batches/${b.id}/stage-tanks`, 'POST', { stages })
const bOf = async id => (await restAll('production_batch', `select=*&id=eq.${id}`))[0]
const gene = async b => (await api(`/wms/production/genealogy?kind=BATCH&value=${encodeURIComponent((await bOf(b.id)).batch_code)}`)).j?.data?.batches ?? []
const runOf = async (t, x = {}) => {
  const r = await api('/wms/packing-runs', 'POST', { warehouse_id: WP, material_code: 'QA82TP', machine_code: `M${100 + ++cyc}`, run_date: TODAY, shift: 'Ca 1', cycle: '1', ...(t ? { tank_id: t.id } : {}), ...x })
  if (r.s >= 300) throw new Error('trang sổ ' + err(r))
  return r.j.data
}
const closeRun = (run, qty) => api(`/wms/packing-runs/${run.id}/close`, 'POST', { tank_qty: qty, end_at: new Date(Date.now() + 60_000).toISOString() })
const logRow = (run, i, x = {}) => ({ id: randomUUID(), run_id: run.id, pallet_code: `${T}_${run.id.slice(0, 8)}_${i}`, material_code: 'QA82TP', machine_code: run.machine_code, warehouse_id: WP,
  qty_cartons: 100, status: 'CLOSED', open_scan_at: now(), created_at: now(), updated_at: now(), ...x })

await cleanup()
try {
  const W = (id, c, x = {}) => ({ id, code: c, name: `${c} — kho kiểm thử`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now(), ...x })
  await restWrite('Warehouse', 'POST', null, W(WP, 'QA82P', { nmsx_code: 'K' }))
  await restWrite('Warehouse', 'POST', null, W(WC, 'QA82C', { parent_warehouse_id: WP }))
  const M = (id, c, x = {}) => ({ id, material_code: c, material_description: `QA82 ${c}`, short_name: c, base_unit: 'L', entry_unit: null, units_per_carton: null, is_semi_finished: true, is_active: true, category: 'FG01', dich_parent_id: null, dich_default: false, updated_at: now(), ...x })
  await restWrite('Material', 'POST', null, [M(BTP, 'QA82BTP'), M(KHAC, 'QA82KHAC'), M(TRONG, 'QA82TRONG'), M(TP, 'QA82TP', { base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 48, is_semi_finished: false })])
  await restWrite('Material', 'POST', null, [M(D1, 'QA82D1', { dich_parent_id: BTP, dich_default: true })])
  await blankRecipe(BTP, KHAC, D1)

  // quy trình 1: ba chặng CÙNG loại bồn (Trộn QA → Đệm QA → Cuối) · quy trình 2: nhánh Base + nhánh Dịch cùng loại bồn đầu, gặp nhau ở ô hoà chung
  const N = (id, name, type, x = {}) => ({ id, kind: 'tank', name, type, x: 0, y: 0, ...x }), ROT = { id: 'rot', kind: 'fill', name: 'Rót', x: 0, y: 0 }
  const pin = await tank('ASEP')
  const q1 = await api('/wms/production/routes', 'POST', { name: `${T} một nhánh`, graph: { nodes: [N('t', 'Trộn', 'DEM', { qa: true }), N('d', 'Đệm', 'DEM', { qa: true }), N('c', 'Cuối', 'DEM'), ROT],
    edges: [{ from: 't', to: 'd' }, { from: 'd', to: 'c' }, { from: 'c', to: 'rot' }] } })
  const q2 = await api('/wms/production/routes', 'POST', { name: `${T} hai nhánh`, graph: { nodes: [N('tb', 'Trộn Base', 'TRON'), N('td', 'Trộn Dịch', 'TRON', { branch: 'DICH' }), N('m', 'Hoà chung', 'ASEP', { tank_ids: [pin.id] }), ROT],
    edges: [{ from: 'tb', to: 'm' }, { from: 'td', to: 'm' }, { from: 'm', to: 'rot' }] } })
  // quy trình 3: như quy trình 2 nhưng ô hoà chung KHÔNG ghim bồn ⇒ hai mẻ có thể chọn lệch nhau
  const q4 = await api('/wms/production/routes', 'POST', { name: `${T} hai nhánh tự chọn`, graph: { nodes: [N('tb', 'Trộn Base', 'TRON'), N('td', 'Trộn Dịch', 'TRON', { branch: 'DICH' }), N('m', 'Hoà chung', 'ASEP'), ROT],
    edges: [{ from: 'tb', to: 'm' }, { from: 'td', to: 'm' }, { from: 'm', to: 'rot' }] } })
  const R1 = q1.j?.data, R2 = q2.j?.data, R3 = q4.j?.data
  const q3 = await api(`/wms/production/btp-routes/${BTP}`, 'PUT', { routes: [{ route_id: R1?.id, is_default: true }, { route_id: R2?.id, is_default: false }, { route_id: R3?.id, is_default: false }] })
  if (!R1 || !R2 || !R3 || q3.s !== 200) throw new Error(`quy trình ${err(q1)} ${err(q2)} ${err(q3)}`)
  const plain = { material_id: KHAC }   // mã không quy trình: một bồn từ nạp tới rót

  // ── MỞ MẺ ──
  const noRc = await openRaw([await tank('TRON')], { material_id: TRONG })
  check('[S2] Mã chưa có công thức đang dùng ⇒ máy chủ chặn mở mẻ (cũ: chỉ form chặn, gọi thẳng API vẫn mở được với bàn trống)', noRc.s === 409 && code(noRc) === 'MES_NO_RECIPE', err(noRc))
  {
    const a = await tank('TRON', { capacity: 100000 }), b = await tank('TRON', { capacity: 100000 })
    let bad = 0, ok = 0, last = ''
    for (let i = 0; i < 8; i++) {
      const rs = await Promise.all([[a, b], [b, a], [a, b], [b, a]].map(([x, y]) => openRaw([x], { route_id: R2.id, planned_qty: 1, dich: { tank_ids: [y.id], planned_qty: 1, material_id: D1 } })))
      for (const r of rs) { if (r.s === 201) ok++; else last = err(r); if (r.s >= 500) bad++ }
    }
    // hai bồn chéo nhau mang hai mã (BTP / dịch) nên phần lớn lượt bị chặn vì khác mã — điều cần đo là không lượt nào vỡ vì khoá chéo
    check('[S2] Nhiều người cùng mở kèm mẻ dịch với hai bồn chéo nhau ⇒ không khoá chéo (không lượt nào 5xx)', bad === 0 && ok > 0, `được=${ok} lỗi 5xx=${bad} ${last}`)
  }

  // ── BỒN HOÀ CHUNG CỦA CẶP MẺ (MES-S4, 17/12): mẻ nào đã đổ bồn thì mẻ kia theo đúng bồn mẻ đó đã chọn ──
  {
    const X = await tank('ASEP'), Y = await tank('ASEP'), M3 = t => [{ node_id: 'm', tank_ids: t.map(x => x.id) }]
    const mixOf = async b => (await restAll('production_batch_stage_tank', `select=tank_id&batch_id=eq.${b.id}&node_id=eq.m`)).map(r => r.tank_id).sort().join()
    const pair = async () => {
      const bt = await tank('TRON'), dt = await tank('TRON'), b = await open([bt], { route_id: R3.id })
      const kid = t => open([t], { material_id: D1, part: 'DICH', parent_batch_id: b.id, planned_qty: 10 })
      return { bt, dt, b, kid, d: await kid(dt) }
    }
    const p1 = await pair()
    const a1 = await stageSet(p1.b, M3([X])), a2 = await stageSet(p1.d, M3([Y]))
    check('[MES-S4] Chưa mẻ nào đổ bồn ⇒ hai mẻ còn chọn lệch được (form lưu lần lượt từng mẻ)', a1.s === 200 && a2.s === 200, `${err(a1)} | ${err(a2)}`)
    const f1 = await fill(p1.b, p1.bt), f2 = await fill(p1.d, p1.dt, 10), gt = (await api(`/wms/production/batches/${p1.d.id}`)).j?.data?.gate?.fill_blockers ?? []
    check('[MES-S4] Mẻ BTP đã đổ với bồn X, mẻ dịch đang chọn Y ⇒ mẻ dịch CHƯA nạp được, câu báo nêu đúng bồn phải chọn',
      f1.s < 300 && f2.s === 409 && code(f2) === 'MES_NOT_READY' && (f2.j?.error?.message ?? '').includes(X.code) && gt.length === 1, `${err(f1)} | ${f2.s} ${f2.j?.error?.message} | cổng ${gt.length}`)
    const a3 = await stageSet(p1.d, M3([Y])), a4 = await stageSet(p1.d, M3([X, Y])), nt = await tank('TRON')
    const a5 = await api(`/wms/production/batches/${p1.d.id}`, 'PATCH', { tank_ids: [nt.id], stages: M3([Y]) })
    const first = (await bOf(p1.d.id)).tank_id
    check('[MES-S4] Gọi thẳng máy chủ chọn bồn khác (cửa Gắn bồn · thêm bồn · cửa Sửa mẻ) ⇒ 409 MES_MIX_TANK, không ghi gì',
      [a3, a4, a5].every(r => r.s === 409 && code(r) === 'MES_MIX_TANK') && await mixOf(p1.d) === Y.id && first === p1.dt.id, [a3, a4, a5].map(err).join(' | '))
    const a6 = await stageSet(p1.d, M3([X])), f3 = await fill(p1.d, p1.dt, 10)
    check('[MES-S4] Chọn lại đúng bồn của mẻ BTP ⇒ lưu được, nạp được', a6.s === 200 && f3.s < 300, `${err(a6)} | ${err(f3)}`)
    const k2 = await p1.kid(await tank('TRON')), a7 = await stageSet(k2, M3([Y])), a8 = await stageSet(k2, M3([X]))
    check('[MES-S4] Mẻ dịch thứ hai mở sau cũng phải theo bồn đó', code(a7) === 'MES_MIX_TANK' && a8.s === 200, `${err(a7)} | ${err(a8)}`)

    const p2 = await pair()
    await stageSet(p2.d, M3([Y])); const g1 = await fill(p2.d, p2.dt, 10), g2 = await stageSet(p2.b, M3([X]))
    const un = await api(`/wms/production/batches/${p2.d.id}/unfill`, 'POST', { reason: 'QA82 nạp nhầm' }), g3 = await stageSet(p2.b, M3([X]))
    check('[MES-S4] Chiều ngược lại: mẻ dịch đổ trước thì mẻ BTP theo; huỷ nạp mẻ dịch rồi thì mẻ BTP lại chọn tự do',
      g1.s < 300 && code(g2) === 'MES_MIX_TANK' && un.s === 200 && g3.s === 200, [g1, g2, un, g3].map(err).join(' | '))
  }

  // ── HUỶ NẠP ──
  {
    const t = await tank('TRON'), b = await open([t], plain)
    await fill(b, t)
    const run = await runOf(t)
    const un = () => api(`/wms/production/batches/${b.id}/unfill`, 'POST', { reason: 'QA82 nạp nhầm' })
    const r = await un()
    check('[04] Huỷ nạp khi bồn đang có trang Sổ đóng gói mở ⇒ 409, dịch còn nguyên (cũ: xoá sạch dịch dưới trang đang mở)', r.s === 409 && code(r) === 'MES_RUN_OPEN', err(r))
    await api(`/wms/packing-runs/${run.id}/cancel`, 'POST', {})
    const r2 = await un()
    check('[04] Huỷ trang sổ rồi ⇒ huỷ nạp được', r2.s === 200, err(r2))
  }

  // ── HUỶ CHUYỂN ──
  {
    const un = t => api(`/wms/production/tanks/${t.id}/transfer-undo`, 'POST', { reason: 'QA82 chuyển nhầm' })
    const mk = async () => {
      const a = await tank('TRON'), b = await tank('TRON'), m = await open([a], plain)
      await fill(m, a)
      const mv = await move(a, b)
      if (mv.s !== 200) throw new Error('chuyển ' + err(mv))
      return { a, b, m }
    }
    const x1 = await mk(); await patchTank(x1.a, { is_active: false })
    const r1 = await un(x1.b)
    const x2 = await mk(); await open([x2.a], { route_id: R2.id })   // bồn nguồn nay đặt cho mẻ mã khác
    const r2 = await un(x2.b)
    const x3 = await mk(); await runOf(x3.b)
    const r3 = await un(x3.b)
    const flag = async t => { const d = (await api(`/wms/production/tanks?warehouse_id=${t.warehouse_id}`)).j?.data; return (Array.isArray(d) ? d : d?.items ?? d?.tanks ?? []).find(x => x.id === t.id)?.can_undo_transfer }
    const x4 = await mk(), f4 = await flag(x4.b), r4 = await un(x4.b), f5 = await flag(x4.b)
    check('[06b] Màn Bồn chỉ mời "Hủy chuyển" ở bồn vừa nhận chuyển; huỷ xong thì thôi', f4 === true && f5 === false, `vừa chuyển=${f4} sau huỷ=${f5}`)
    check('[06] Huỷ chuyển: bồn nguồn đã ngừng dùng ⇒ chặn', r1.s === 409 && code(r1) === 'MES_TANK_INACTIVE', err(r1))
    check('[06] Huỷ chuyển: bồn nguồn đã đặt cho mẻ mã khác ⇒ chặn (cũ: dịch quay về, mẻ kia kẹt không nạp được)', r2.s === 409 && code(r2) === 'MES_MIX_MATERIAL', err(r2))
    check('[06] Huỷ chuyển: bồn đích đang có trang sổ mở ⇒ chặn', r3.s === 409 && code(r3) === 'MES_RUN_OPEN', err(r3))
    check('[06] Không vướng gì ⇒ vẫn huỷ chuyển được', r4.s === 200, err(r4))
  }

  // ── SỬA BỒN ──
  {
    const t = await tank('TRON'), b = await open([t], plain)
    await fill(b, t)
    const r1 = await patchTank(t, { tank_type: 'ASEP', note: 'QA82' })
    const t1 = (await restAll('production_tank', `select=tank_type,note&id=eq.${t.id}`))[0]
    check('[08] Đổi loại bồn đang có dịch ⇒ 409, không ghi nửa vời (ghi chú gửi kèm cũng không đổi)', r1.s === 409 && t1.tank_type === 'TRON' && !t1.note, `${err(r1)} loại=${t1.tank_type} ghi chú=${t1.note}`)
    const r2 = await patchTank(pin, { is_active: false }), r2b = await patchTank(pin, { tank_type: 'TRON' })
    check('[08] Ngừng / đổi loại bồn mà quy trình đang chỉ định ⇒ 409 nêu tên quy trình', [r2, r2b].every(r => code(r) === 'MES_TANK_IN_USE'), `${err(r2)} | ${err(r2b)}`)
    const a = await tank('DEM'), d = await tank('DEM'), c = await tank('DEM'), d2 = await tank('DEM')
    const m = await open([a])
    await stageSet(m, [{ node_id: 'd', tank_ids: [d.id] }, { node_id: 'c', tank_ids: [c.id] }])
    const r3 = await patchTank(d, { is_active: false })
    await stageSet(m, [{ node_id: 'd', tank_ids: [d.id, d2.id] }, { node_id: 'c', tank_ids: [c.id] }])
    const r4 = await patchTank(d2, { is_active: false })
    check('[08] Ngừng bồn là bồn DUY NHẤT mẻ đang chạy chọn cho chặng sau ⇒ 409; chặng còn bồn khác ⇒ ngừng được', code(r3) === 'MES_TANK_IN_USE' && r4.s === 200, `${err(r3)} | ${err(r4)}`)
    await fill(m, a); await qa(a, 'RELEASED'); await move(a, d); await qa(d, 'RELEASED')
    const mv = await move(d, c), r5 = await patchTank(d, { is_active: false })
    check('[08] Mẻ đã đi qua chặng đó (dịch ở chặng sau) ⇒ ngừng bồn cũ được', mv.s === 200 && r5.s === 200, `${err(mv)} | ${err(r5)}`)
  }

  // ── BỒN CÁC CHẶNG SAU ──
  {
    const a = await tank('DEM'), d = await tank('DEM'), c = await tank('DEM'), m = await open([a])
    const st = await stageSet(m, [{ node_id: 'd', tank_ids: [d.id] }, { node_id: 'c', tank_ids: [c.id] }])
    const r1 = await api(`/wms/production/batches/${m.id}`, 'PATCH', { tank_ids: [d.id] })
    check('[11] Đổi bồn chặng đầu sang bồn đang là chặng sau của chính mẻ ⇒ chặn (cũ: một bồn ở hai chặng, tới lúc chuyển mới báo)', st.s === 200 && code(r1) === 'MES_DUPLICATE', err(r1))
    const r2 = await api(`/wms/production/batches/${m.id}`, 'PATCH', { tank_ids: [d.id], stages: [{ node_id: 'd', tank_ids: [a.id] }, { node_id: 'c', tank_ids: [c.id] }] })
    const st2 = await restAll('production_batch_stage_tank', `select=node_id,tank_id&batch_id=eq.${m.id}`), b2 = await bOf(m.id)
    check('[11] Hoán hai bồn cho nhau trong MỘT lệnh ⇒ lưu được, đủ cả hai phía', r2.s === 200 && b2.tank_id === d.id && st2.find(x => x.node_id === 'd')?.tank_id === a.id, err(r2))
    let e5 = 0, won = 0
    for (let i = 0; i < 10; i++) {
      const f = await tank('DEM'), h = await tank('DEM'), m2 = await open([h])
      const [x, y] = await Promise.all([stageSet(m2, [{ node_id: 'd', tank_ids: [f.id] }]), openRaw([f], plain)])
      if (x.s >= 500 || y.s >= 500) e5++
      if (y.s === 201) won++
    }
    check('[11] Chọn bồn chặng sau đua với mở mẻ mã khác trên cùng bồn (10 lượt) ⇒ không khoá chéo, mẻ kia vẫn mở được', e5 === 0 && won === 10, `5xx=${e5} mở được=${won}`)
  }

  // ── HAI MẺ ĐI CHUNG BỒN, BỒN KẾ TIẾP KHÁC NHAU (02/01/2027): báo ngay lúc chọn, vẫn lưu ──
  {
    const [a, b, d, c1, c2] = [await tank('DEM'), await tank('DEM'), await tank('DEM'), await tank('DEM'), await tank('DEM')]
    const m1 = await open([a]), m2 = await open([b]), S = (x, y) => [{ node_id: 'd', tank_ids: [x.id] }, { node_id: 'c', tank_ids: [y.id] }], nc = r => r.j?.data?.next_conflicts ?? null
    const r1 = await stageSet(m1, S(d, c1)), r2 = await stageSet(m2, S(d, c2)), x = nc(r2)?.[0]
    check('[15] Hai mẻ cùng vào một bồn mà bồn kế khác nhau ⇒ lưu được + báo đúng bồn chung, mẻ kia và hai bồn kế', r1.s === 200 && nc(r1)?.length === 0 && r2.s === 200 && nc(r2)?.length === 1 && x.tank === d.code
      && x.batch === (await bOf(m1.id)).batch_code && x.mine.join() === c2.code && x.theirs.join() === c1.code, `${err(r1)} ${err(r2)} ${JSON.stringify(nc(r2))}`)
    const r3 = await stageSet(m2, [{ node_id: 'd', tank_ids: [d.id] }, { node_id: 'c', tank_ids: [c1.id, c2.id] }])
    check('[15] Chọn thêm bồn kế trùng nhau ⇒ hết báo', r3.s === 200 && nc(r3)?.length === 0, `${err(r3)} ${JSON.stringify(nc(r3))}`)
    await stageSet(m2, S(d, c2)); await api(`/wms/production/batches/${m1.id}/cancel`, 'POST', {})
    const r4 = await stageSet(m2, S(d, c2))
    check('[15] Mẻ kia đã huỷ ⇒ không báo nữa', r4.s === 200 && nc(r4)?.length === 0, `${err(r4)} ${JSON.stringify(nc(r4))}`)
  }

  // ── BỒN KẸT (C244, ca mô phỏng 02/01/2027): cùng một bồn, mẻ này chờ rót, mẻ kia còn phải chuyển tiếp ──
  {
    const [a, b, d, y, z, h] = [await tank('DEM'), await tank('DEM'), await tank('DEM'), await tank('DEM'), await tank('DEM'), await tank('DEM')]
    const m1 = await open([a]), m2 = await open([b]), S = (x, c) => [{ node_id: 'd', tank_ids: [x.id] }, { node_id: 'c', tank_ids: [c.id] }]
    const held = async t => (await restAll('tank_lot', `select=qty_remaining&tank_id=eq.${t.id}&status=eq.ACTIVE`)).reduce((s, l) => s + Number(l.qty_remaining), 0)
    await stageSet(m1, S(d, y)); const r = await stageSet(m2, S(y, z)), w = r.j?.data?.next_conflicts?.[0]
    check('[16] Gắn bồn: bồn là chặng cuối của mẻ kia, chặng giữa của mẻ này ⇒ báo ngay lúc chọn', r.s === 200 && w?.tank === y.code && w.mine_final === false && w.theirs_final === true && w.mine.join() === z.code, `${err(r)} ${JSON.stringify(w ?? null)}`)
    await fill(m1, a); await qa(a, 'RELEASED'); await move(a, d); await qa(d, 'RELEASED'); const in1 = await move(d, y)
    await fill(m2, b); await qa(b, 'RELEASED')
    const tg = (await api(`/wms/production/tanks/${b.id}/targets`)).j?.data?.targets?.find(t => t.id === y.id), bad = await move(b, y)
    check('[16] Chuyển lô còn phải chuyển tiếp vào bồn đang có lô chờ rót ⇒ chặn, form biết trước', in1.s === 200 && bad.s === 409 && code(bad) === 'MES_STAGE_CLASH' && !!tg?.clash && await held(y) === 100, `${err(in1)} | ${err(bad)} · form=${!!tg?.clash} · trong bồn ${await held(y)}`)
    const out = await draw(y, 100), ok2 = await move(b, y)
    check('[16] Rót hết lô trước ⇒ chuyển vào được, và đi tiếp được', out.s < 300 && ok2.s === 200, `${err(out)} | ${err(ok2)}`)
    // chiều ngược: lô chờ rót đổ vào bồn đang có lô chặng giữa (y đang giữ lô của m2 ở chặng Đệm)
    const e = await tank('DEM'), m3 = await open([e]); await stageSet(m3, S(h, y)); await fill(m3, e); await qa(e, 'RELEASED'); await move(e, h); await qa(h, 'RELEASED')
    const bad2 = await move(h, y), off = await move(h, y, 100, { off_route: true, reason: 'QA82 bồn hỏng' })
    check('[16] Chiều ngược lại cũng chặn; chuyển ngoài quy trình kèm lý do vẫn được', code(bad2) === 'MES_STAGE_CLASH' && off.s === 200, `${err(bad2)} | ${err(off)}`)
    const m4 = await open([y]), f4 = await fill(m4, y)
    check('[16] Nạp mẻ mới vào bồn đang có lô chờ rót ⇒ chặn', code(f4) === 'MES_STAGE_CLASH', err(f4))
  }

  // ── CHUYỂN BỒN: khác mã thì form biết trước, cùng câu với lúc ghi (03/01/2027) ──
  {
    const [a, x, y, z] = [await tank('DEM'), await tank('DEM'), await tank('DEM'), await tank('DEM')]
    const m = await open([a]), o = await open([x], { material_id: KHAC }); await open([y], { material_id: KHAC })   // y: mới ĐẶT cho mẻ mã khác, chưa nạp
    await fill(m, a); await qa(a, 'RELEASED'); const fx = await fill(o, x)
    const ts = (await api(`/wms/production/tanks/${a.id}/targets`)).j?.data?.targets ?? [], tg = t => ts.find(k => k.id === t.id), off = { off_route: true, reason: 'QA82 thử' }
    const r1 = await move(a, x, 50, off), r2 = await move(a, y, 50, off)
    check('[17] Bồn đích đang chứa mã khác ⇒ form có sẵn câu báo + mã đang chứa, trùng câu lúc ghi', fx.s < 300 && code(r1) === 'MES_MIX_MATERIAL' && !!tg(x)?.mix && tg(x).mix === r1.j.error.message && tg(x).holds === 'QA82KHAC', `${err(fx)} | ${err(r1)} | form: ${tg(x)?.mix} · ${tg(x)?.holds}`)
    check('[17] Bồn đích đã đặt cho mẻ mã khác (chưa nạp) ⇒ cũng báo trước', code(r2) === 'MES_MIX_MATERIAL' && tg(y)?.mix === r2.j.error.message && tg(y).holds === null, `${err(r2)} | form: ${tg(y)?.mix}`)
    check('[17] Bồn trống ⇒ không báo gì', !!tg(z) && tg(z).mix === null && tg(z).holds === null, JSON.stringify(tg(z) ?? null))
  }

  // ── KẾT LUẬN QA · TÌNH TRẠNG ──
  {
    const a = await tank('DEM'), d = await tank('DEM'), m = await open([a])
    await fill(m, a); await qa(a, 'RELEASED'); await move(a, d)
    const b1 = await bOf(m.id)
    check('[03] Chuyển sang chặng cần QA ⇒ kết luận của MẺ về Chờ QA theo lô (cũ: mẻ vẫn ghi Đạt trong khi bồn chờ QA)', b1.qa_status === 'HOLD', b1.qa_status)
    const t = await tank('TRON'), p = await open([t], plain)
    await fill(p, t, 50); await qa(t, 'RELEASED')
    const f2 = await fill(p, t, 50, { again: true })
    const lot = (await restAll('tank_lot', `select=qa_status&batch_id=eq.${p.id}&status=eq.ACTIVE`))[0], b2 = await bOf(p.id)
    check('[03] Nạp THÊM vào lô đã Đạt ⇒ lô và mẻ về Chờ QA (dịch mới chưa ai kiểm)', f2.s === 200 && lot?.qa_status === 'HOLD' && b2.qa_status === 'HOLD', `${err(f2)} lô=${lot?.qa_status} mẻ=${b2.qa_status}`)
    const x = await tank('TRON'), y = await tank('TRON'), s = await open([x, y], plain)
    await fill(s, x, 100); await qa(x, 'RELEASED'); await discard(y, 50)
    const b3 = await bOf(s.id)
    check('[03] Mẻ hai bồn: bồn còn chờ QA bị xả hết, bồn kia đã Đạt ⇒ mẻ thành Đạt (cũ: treo Chờ QA)', b3.qa_status === 'RELEASED', b3.qa_status)

    const z = await tank('TRON'), e = await open([z], plain)
    await fill(e, z); await discard(z, 100)
    const g = (await api(`/wms/production/batches/${e.id}`)).j?.data?.gate
    const list = (await api(`/wms/production/batches?warehouse_id=${WC}&search=${encodeURIComponent((await bOf(e.id)).batch_code)}`)).j?.data
    const row = (list?.rows ?? []).find(r => r.id === e.id)
    check('[13] Mẻ chưa QA mà dịch đã ra hết ⇒ "Xong", không còn việc chờ, có cờ "chưa chấm QA"; danh sách cùng tình trạng với trang mẻ',
      g?.stage === 'done' && g?.step === null && g?.empty_no_qa === true && row?.stage === 'done', `mẻ=${g?.stage}/${g?.step}/${g?.empty_no_qa} danh sách=${row?.stage}`)
    const k = await tank('TRON'), rj = await open([k], plain)
    await fill(rj, k); await qa(k, 'REJECTED', 'QA82 chua'); await discard(k, 100)
    const g2 = (await api(`/wms/production/batches/${rj.id}`)).j?.data?.gate
    check('[13] Mẻ Không đạt đã xả hết ⇒ vẫn ghi "QA loại", không đòi QA chấm bồn trống', g2?.stage === 'rejected' && g2?.step === null, `${g2?.stage}/${g2?.step}`)
  }

  // ── MỨC CHẶN QA KHI RÚT ──
  {
    await restWrite('warehouse_type_configs', 'POST', null, { id: randomUUID(), warehouse_id: WC, type_code: 'FG01', production_qa_gate: 'BLOCK', updated_at: now() })
    const t = await tank('TRON'), b = await open([t], plain)
    await fill(b, t)
    let e = ''
    try { await restRpc('mes_tank_draw', { p: { tank_id: t.id, qty: 10, qa_gate: 'OFF' } }) } catch (x) { e = String(x.message) }
    const viaApi = await draw(t, 10)
    check('[15] Kho đặt Chặn rút ⇒ hàm rút tự tính mức chặn sau khi khoá bồn, không tin mức nơi gọi gửi vào', /QA_BLOCK/.test(e) && code(viaApi) === 'MES_QA_BLOCK', `${e.slice(0, 90) || 'rút được'} | ${err(viaApi)}`)
    await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=eq.${WC}`)
    const r = await draw(t, 10)
    check('[15] Bỏ cấu hình riêng của loại kho ⇒ về mức của kho (chỉ cảnh báo), rót được', r.s === 200, err(r))
  }

  // ── SỔ ĐÓNG GÓI ──
  {
    const t = await tank('TRON'), t2 = await tank('DEM'), b = await open([t], plain)   // t2 trống, loại của chặng cuối ⇒ gắn vào trang sổ được
    await fill(b, t)
    const run = await runOf(t), P = x => api(`/wms/packing-runs/${run.id}`, 'PATCH', x)
    await restWrite('packing_logs', 'POST', null, [logRow(run, 1), logRow(run, 2, { status: 'OPEN', qty_cartons: 96 })])
    const r1 = await P({ machine_code: 'M999' }), r2 = await P({ note: 'QA82 ghi chú', shift: 'Ca 1' })
    check('[09] Trang đã có pallet: đổi máy ⇒ 409 nêu số pallet; gửi nguyên số cũ kèm ghi chú mới ⇒ lưu được',
      code(r1) === 'RUN_LOCKED_HAS_PALLETS' && /2 pallet/.test(r1.j?.error?.message) && /Máy/.test(r1.j?.error?.message) && !/chỉ sửa được Ghi chú/.test(r1.j?.error?.message) && r2.s === 200 && r2.j?.data?.note === 'QA82 ghi chú', `${err(r1)} | ${err(r2)}`)
    const ag = (await api(`/wms/packing-runs/${run.id}`)).j?.data, lst = (await api(`/wms/packing-runs?warehouse_id=${WP}&status=OPEN`)).j?.data?.rows?.find(r => r.id === run.id)
    check('[14] Tổng của trang: 2 pallet (1 đang mở) · 196 hộp · 4,083 thùng — chi tiết và danh sách cùng số',
      ag?.pallet_count === 2 && ag?.pallet_open === 1 && ag?.qty_total === 196 && ag?.qty_conv === 4.083 && ag?.pallets?.length === 2 && lst?.qty_conv === 4.083 && lst?.qty_total === 196,
      JSON.stringify({ d: [ag?.pallet_count, ag?.pallet_open, ag?.qty_total, ag?.qty_conv], l: [lst?.pallet_count, lst?.qty_total, lst?.qty_conv] }))
    const cl = await closeRun(run, 40), r3 = await P({ tank_id: t2.id })
    check('[09] Trang đã khai lượng rút ⇒ không đổi bồn', cl.s === 200 && code(r3) === 'RUN_TANK_LOCKED', `${err(cl)} | ${err(r3)}`)
    // mở trang quên chọn bồn: đóng xong, đã có pallet, vẫn gắn bồn được ở form Sửa trang rồi khai bù lượng rút
    const ft = await tank('TRON'), fm = await open([ft], plain)
    await fill(fm, ft)
    const forgot = await runOf(null)
    await restWrite('packing_logs', 'POST', null, [logRow(forgot, 1)])
    await closeRun(forgot)
    const F = x => api(`/wms/packing-runs/${forgot.id}`, 'PATCH', x), dr = q0 => api(`/wms/packing-runs/${forgot.id}/tank-draw`, 'POST', { tank_qty: q0, reason: 'QA82 khai bù' })
    const f0 = await dr(60), f1 = await F({ tank_id: ft.id, note: 'QA82 gắn bù' }), f2 = await dr(60), f3 = await F({ tank_id: null })
    const linked = (await gene(fm))[0]?.runs?.find(r => r.run_id === forgot.id)
    check('[sửa trang] Quên chọn bồn lúc mở: gắn bồn vào trang đã đóng có pallet ⇒ khai bù được lượng rút, gia phả nối mẻ ⇄ pallet; khai rồi thì không gỡ bồn',
      code(f0) === 'MES_NO_TANK' && f1.s === 200 && f2.s === 200 && Number(linked?.qty) === 60 && linked.pallets.length === 1 && code(f3) === 'RUN_TANK_LOCKED', [f0, f1, f2, f3].map(err).join(' | '))
    const p = await runOf(null, { machine_code: 'M71' }), q = await runOf(null, { machine_code: 'M72' })
    const r4 = await api(`/wms/packing-runs/${q.id}`, 'PATCH', { machine_code: 'M71' })
    check('[09] Đổi trang sang máy đang có trang mở chung mã ⇒ 409 RUN_DUP (cùng luật với mở trang)', r4.s === 409 && code(r4) === 'RUN_DUP', err(r4))
    let e = ''
    try { await restWrite('packing_logs', 'POST', null, logRow(p, 9, { machine_code: 'M00' })) } catch (x) { e = String(x.message) }
    check('[09] Dòng pallet mang máy cũ của trang vừa đổi máy ⇒ DB từ chối', /RUN_CHANGED/.test(e), e.slice(0, 120) || 'ghi được')
    let mix = 0, moved = 0, drew = 0
    for (let i = 0; i < 8; i++) {
      const a = await tank('TRON'), n = await open([a], plain)
      await fill(n, a)
      const rr = await runOf(a)
      await closeRun(rr, 0)
      const [mvR, drR] = await Promise.all([api(`/wms/packing-runs/${rr.id}`, 'PATCH', { tank_id: t2.id }), api(`/wms/packing-runs/${rr.id}/tank-draw`, 'POST', { tank_qty: 10, reason: 'QA82' })])
      const cur = (await restAll('packing_runs', `select=tank_id&id=eq.${rr.id}`))[0], mv = await restAll('tank_movement', `select=tank_id&packing_run_id=eq.${rr.id}`)
      if (mv.some(x => x.tank_id !== cur.tank_id)) mix++
      if (mvR.s === 200) moved++
      if (drR.s === 200) drew++
    }
    check('[09] Đổi bồn của trang đua với khai bù lượng rút (8 lượt) ⇒ trang và dòng rút luôn cùng một bồn', mix === 0 && moved + drew > 0, `lệch=${mix}/8 · đổi bồn được=${moved} · khai rút được=${drew}`)
    const full = await tank('TRON'), fb = await open([full], plain)
    await fill(fb, full)
    const fr = await runOf(full)
    await closeRun(fr, 100)
    await open([full], { route_id: R2.id })   // bồn trống nay đặt cho mẻ mã khác
    const back = await api(`/wms/packing-runs/${fr.id}/tank-draw`, 'POST', { tank_qty: 50, reason: 'QA82' })
    check('[06] Sửa giảm lượng rút mà bồn đã đặt cho mẻ mã khác ⇒ chặn (cùng luật huỷ chuyển)', code(back) === 'MES_MIX_MATERIAL', err(back))
    // quy mô: một trang 1.300 pallet — quá mức cắt 1.000 dòng của PostgREST
    const big = await runOf(null, { machine_code: 'M90' })
    for (const c of chunk(Array.from({ length: 1300 }, (_, i) => logRow(big, i)), 500)) await restWrite('packing_logs', 'POST', null, c)
    const bg = (await api(`/wms/packing-runs/${big.id}`)).j?.data
    check('[14] Trang 1.300 pallet ⇒ tổng đủ 1.300 pallet · 130.000 hộp, danh sách pallet không bị cắt', bg?.pallet_count === 1300 && bg?.qty_total === 130000 && bg?.pallets?.length === 1300, `${bg?.pallet_count}/${bg?.qty_total}/${bg?.pallets?.length}`)
    const tr = (await api(`/wms/trace/runs/${big.id}`)).j?.data?.run
    check('[10] Truy xuất lô: sổ trả kèm số THÙNG quy đổi cho cột "SL (quy đổi)" (cũ: in số hộp dưới nhãn đó)', Math.abs(Number(tr?.qty_conv) - 1300 * 2.083) < 0.01, `qty_total=${tr?.qty_total} qty_conv=${tr?.qty_conv}`)
  }

  // ── QUY MÔ: ô chọn bồn của Sổ đóng gói sau nghìn mẻ ──
  {
    const mid = await tank('DEM'), last = await tank('DEM'), a = await tank('DEM')
    const seed = await open([a]), tpl = await bOf(seed.id)
    const rows = Array.from({ length: 1200 }, (_, i) => ({ id: randomUUID(), warehouse_id: WC, batch_code: `${T}H${i}`, material_id: BTP, prod_date: TODAY, prod_period: tpl.prod_period, cycle: `H${i}`, batch_no: 1, tank_id: a.id,
      status: 'OPEN', qa_status: 'RELEASED', part: 'BASE', route_id: tpl.route_id, route_name: tpl.route_name, route_graph: tpl.route_graph, first_filled_at: now(), created_at: now(), updated_at: now() }))
    for (const c of chunk(rows, 300)) await restWrite('production_batch', 'POST', null, c)
    const old = new Date(Date.now() - 86_400_000).toISOString()
    for (const c of chunk(rows.map(r => ({ batch_id: r.id, node_id: 'c', tank_id: last.id, sort_order: 1, created_at: old, updated_at: old })), 500)) await restWrite('production_batch_stage_tank', 'POST', null, c)
    await stageSet(seed, [{ node_id: 'd', tank_ids: [mid.id] }, { node_id: 'c', tank_ids: [last.id] }])
    const ls = (await api(`/wms/production/tanks-for-run?warehouse_id=${WP}`)).j?.data ?? []
    const sees = t => ls.some(x => x.id === t.id)
    check('[14] Sau 1.200 mẻ: bồn chặng giữa của mẻ MỚI NHẤT vẫn bị ẩn, bồn chặng cuối vẫn chọn được', !sees(mid) && sees(last), `giữa=${sees(mid)} cuối=${sees(last)} tổng=${ls.length}`)
  }

  // ── MẺ DỊCH · GIA PHẢ · PHẠM VI ──
  {
    const b = await open([await tank('TRON')], { route_id: R2.id }), dt = await tank('TRON')
    const kid = () => open([dt], { material_id: D1, part: 'DICH', parent_batch_id: b.id, planned_qty: 10 })
    for (let i = 0; i < 6; i++) { const k = await kid(); await api(`/wms/production/batches/${k.id}/cancel`, 'POST', {}); await restWrite('production_batch', 'PATCH', `id=eq.${k.id}`, { parent_batch_id: b.id }) }
    const k1 = await kid(), k2 = await kid()
    const sib = (await api(`/wms/production/batches/${b.id}`)).j?.data?.siblings ?? []
    check('[12] Mẻ BTP có 6 mẻ dịch đã huỷ ⇒ vẫn thấy 2 mẻ dịch đang chạy (cũ: cắt 5 dòng đầu, toàn mẻ huỷ)', sib.length === 2 && [k1, k2].every(k => sib.some(s => s.id === k.id)), `${sib.length} mẻ: ${sib.map(s => s.status).join()}`)
    const g1 = await gene(k1)
    check('[S3] Tra gia phả từ một mẻ dịch ⇒ ra mẻ BTP và CẢ mẻ dịch anh em, không kéo mẻ đã huỷ', g1.length === 3 && [b, k1, k2].every(x => g1.some(g => g.id === x.id)), `${g1.length} mẻ`)
    const t = await tank('TRON'), p = await open([t], plain)
    await fill(p, t); await draw(t, 30, { machine_code: 'M5' })
    const dd = (await gene(p))[0]?.direct_draws
    check('[S3] Lượng rót khai thẳng ở bồn (không trang sổ) hiện trong gia phả', dd?.length === 1 && Number(dd[0].qty) === 30 && dd[0].machine_code === 'M5', JSON.stringify(dd))
    const uPm = await user({ production: ['view'] }, WC, ['PM01']), uFg = await user({ production: ['view'] }, WC, ['FG01'])
    const l1 = await uPm('/wms/production/btp-routes'), o1 = await uPm(`/wms/production/btp-routes/${BTP}`), l2 = await uFg('/wms/production/btp-routes'), o2 = await uFg(`/wms/production/btp-routes/${BTP}`)
    const has = l => (l.j?.data ?? []).some(m => m.material_id === BTP)
    check('[12] Người chỉ được giao PM01 không thấy quy trình / mã dịch của mã FG01; người được giao FG01 vẫn thấy', l1.s === 200 && !has(l1) && o1.s === 403 && has(l2) && o2.s === 200, `PM: ${has(l1)}/${o1.s} FG: ${has(l2)}/${o2.s}`)
  }
} catch (e) { check('chạy kịch bản', false, String(e?.stack ?? e).slice(0, 400)) } finally {
  await cleanup()
  const left = (await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)).length + (await restAll('Material', `select=id&material_code=like.${T}*`)).length
  check('Dọn sạch dữ liệu thử', left === 0, `sót ${left}`)
}
finish('82-mes-review')
