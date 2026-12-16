// M1-2 — Kiểm lại mes_batch_sync_qa, mes_tank_qa, mes_tank_qa_gate, mes_batch_stage (commit 4eb45e90, MES-03/13/15)
// Tag dữ liệu: GEMM1B. Dọn sạch trong finally, đọc lại DB bằng restAll.
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, blankRecipe, chunk } from '../lib.mjs'

console.log('── M1-2 · QA sync races · qa_gate · batch_stage ──')
await login()
const T = 'GEMM1B', now = () => new Date().toISOString()
const WP = `${T}_P`, WC = `${T}_C`, WCG = `${T}_CG`, BTP1 = `${T}_BTP1`, BTP2 = `${T}_BTP2`, D2 = `${T}_D2`
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 120)}`

async function cleanup() {
  for (const wh of [WC, WCG]) {
    const bs = await restAll('production_batch', `select=id,parent_batch_id&warehouse_id=eq.${wh}`)
    const ts = await restAll('production_tank', `select=id&warehouse_id=eq.${wh}`)
    for (const c of chunk(ts.map(t => t.id), 100))
      for (const tb of ['tank_movement', 'tank_lot', 'tank_fill_void'])
        await restWrite(tb, 'DELETE', `tank_id=in.(${c.join(',')})`)
    for (const part of [bs.filter(b => b.parent_batch_id), bs.filter(b => !b.parent_batch_id)])
      for (const c of chunk(part.map(b => b.id), 100)) {
        for (const tb of ['batch_pour_scan', 'batch_process_log', 'batch_requirement', 'production_batch_tank', 'production_batch_stage_tank', 'production_batch_dev_line', 'production_batch_fact'])
          await restWrite(tb, 'DELETE', `batch_id=in.(${c.join(',')})`).catch(() => {})
        await restWrite('production_batch', 'DELETE', `id=in.(${c.join(',')})`)
      }
    await restWrite('production_tank', 'DELETE', `warehouse_id=eq.${wh}`)
  }
  for (const m of [BTP1, BTP2, D2]) {
    await restWrite('production_material_route', 'DELETE', `material_id=eq.${m}`)
    await restWrite('production_recipe', 'DELETE', `material_id=eq.${m}`)
  }
  await restWrite('production_route', 'DELETE', `name=like.${T}*`)
  await restWrite('Material', 'DELETE', `id=eq.${D2}`)
  await restWrite('Material', 'DELETE', `id=in.(${[BTP1, BTP2].join(',')})`)
  await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=in.(${WC},${WCG},${WP})`)
  await restWrite('Warehouse', 'DELETE', `id=in.(${WC},${WCG})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

let tankN = 0, cyc = 0
const mkTank = async (wh, type = 'TRON') => {
  const r = await api('/wms/production/tanks', 'POST', { warehouse_id: wh, code: `${T}-${type.slice(0, 2)}${++tankN}`, capacity: 1000, tank_type: type })
  if (r.s !== 201) throw new Error('tank ' + err(r))
  return r.j.data
}
const openBatch = async (wh, tanks, mat, x = {}) => {
  const r = await api('/wms/production/batches', 'POST', { warehouse_id: wh, material_id: mat, prod_date: TODAY, cycle: `C${++cyc}`, shift: 'Ca 1', planned_qty: 100, tank_ids: tanks.map(t => t.id), ...x })
  if (r.s !== 201) throw new Error('batch ' + err(r))
  return r.j.data
}
const fill = (b, t, qty = 100) => api(`/wms/production/tanks/${t.id}/fill`, 'POST', { batch_id: b.id, qty })
const qa = (t, s, note) => api(`/wms/production/tanks/${t.id}/qa`, 'POST', { qa_status: s, ...(note ? { note } : {}) })
const discard = (t, qty) => api(`/wms/production/tanks/${t.id}/discard`, 'POST', { qty, reason: `${T} xả` })
const move = (a, b, qty = 50) => api(`/wms/production/tanks/${a.id}/transfer`, 'POST', { to_tank_id: b.id, qty })
const draw = (t, qty) => api(`/wms/production/tanks/${t.id}/draw`, 'POST', { qty })
const bOf = async id => (await restAll('production_batch', `select=*&id=eq.${id}`))[0]

await cleanup()
try {
  const W = (id, c, x = {}) => ({ id, code: c, name: `${c} — test`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now(), ...x })
  await restWrite('Warehouse', 'POST', null, W(WP, `${T}P`, { nmsx_code: 'G' }))
  await restWrite('Warehouse', 'POST', null, W(WC, `${T}C`, { parent_warehouse_id: WP }))
  await restWrite('Warehouse', 'POST', null, W(WCG, `${T}CG`, { parent_warehouse_id: WP, mes_flow_gate: true }))
  const M = (id, c, x = {}) => ({ id, material_code: c, material_description: `${T} ${c}`, short_name: c, base_unit: 'L', entry_unit: null, units_per_carton: null, is_semi_finished: true, is_active: true, category: 'FG01', dich_parent_id: null, dich_default: false, updated_at: now(), ...x })
  await restWrite('Material', 'POST', null, [M(BTP1, `${T}B1`), M(BTP2, `${T}B2`, { category: 'FG01' })])
  await restWrite('Material', 'POST', null, [M(D2, `${T}D2`, { dich_parent_id: BTP2, dich_default: true, category: 'PM01' })])
  await blankRecipe(BTP1, BTP2, D2)

  // ── Ca 1: Đua qa(T1, RELEASED) song song discard(T2, hết) trên mẻ 2 bồn (ban đầu đều HOLD) ──
  let stuckHold = 0
  for (let i = 0; i < 15; i++) {
    const t1 = await mkTank(WC), t2 = await mkTank(WC)
    const b = await openBatch(WC, [t1, t2], BTP1)
    await fill(b, t1, 100) // chia 50 / 50
    const [r1, r2] = await Promise.all([qa(t1, 'RELEASED'), discard(t2, 50)])
    if (r1.s !== 200 || r2.s !== 200) continue
    const bRow = await bOf(b.id)
    const lots = await restAll('tank_lot', `select=tank_id,status,qty_remaining,qa_status&batch_id=eq.${b.id}&status=eq.ACTIVE&qty_remaining=gt.0`)
    if (lots.length === 1 && lots[0].qa_status === 'RELEASED' && bRow.qa_status !== 'RELEASED') stuckHold++
  }
  check('[1] Đua QA Đạt bồn 1 + Xả hết bồn 2 (15 lượt) ⇒ mẻ không bị kẹt HOLD khi bồn còn lại đã RELEASED', stuckHold === 0, `kẹt HOLD=${stuckHold}/15`)

  // ── Ca 2: Đua qa(T1, REJECTED) song song qa(T2, RELEASED) trên mẻ 2 bồn ──
  let wrongReleased = 0
  for (let i = 0; i < 15; i++) {
    const t1 = await mkTank(WC), t2 = await mkTank(WC)
    const b = await openBatch(WC, [t1, t2], BTP1)
    await fill(b, t1, 100)
    const [r1, r2] = await Promise.all([qa(t1, 'REJECTED', `${T} hỏng`), qa(t2, 'RELEASED')])
    if (r1.s !== 200 || r2.s !== 200) continue
    const bRow = await bOf(b.id)
    const lots = await restAll('tank_lot', `select=tank_id,qa_status&batch_id=eq.${b.id}&status=eq.ACTIVE&qty_remaining=gt.0`)
    if (lots.some(l => l.qa_status === 'REJECTED') && bRow.qa_status !== 'REJECTED') wrongReleased++
  }
  check('[2] Đua QA Loại bồn 1 + QA Đạt bồn 2 (15 lượt) ⇒ mẻ phải là REJECTED, không bao giờ là RELEASED/HOLD', wrongReleased === 0, `sai trạng thái=${wrongReleased}/15`)

  // ── Ca 3: mes_tank_qa_gate trên bồn hoà chung chứa 2 lô khác category (FG01=OFF, PM01=BLOCK) ──
  const N = (id, name, type, x = {}) => ({ id, kind: 'tank', name, type, x: 0, y: 0, ...x })
  const ROT = { id: 'rot', kind: 'fill', name: 'Rót', x: 0, y: 0 }
  const rMix = (await api('/wms/production/routes', 'POST', {
    name: `${T} mix`,
    graph: { nodes: [N('tb', 'Trộn B', 'TRON'), N('td', 'Trộn D', 'TRON', { branch: 'DICH' }), N('m', 'Hoà chung', 'ASEP', { branch: 'MIX' }), ROT], edges: [{ from: 'tb', to: 'm' }, { from: 'td', to: 'm' }, { from: 'm', to: 'rot' }] },
  })).j.data
  await api(`/wms/production/btp-routes/${BTP2}`, 'PUT', { routes: [{ route_id: rMix.id, is_default: true }] })
  await restWrite('warehouse_type_configs', 'POST', null, [
    { id: randomUUID(), warehouse_id: WC, type_code: 'FG01', production_qa_gate: 'OFF', updated_at: now() },
    { id: randomUUID(), warehouse_id: WC, type_code: 'PM01', production_qa_gate: 'BLOCK', updated_at: now() },
  ])
  const tb = await mkTank(WC, 'TRON'), td = await mkTank(WC, 'TRON'), tm = await mkTank(WC, 'ASEP')
  const bm = await openBatch(WC, [tb], BTP2, { route_id: rMix.id, dich: { tank_ids: [td.id], planned_qty: 50, material_id: D2 } })
  const dmId = bm.dich_id
  await fill(bm, tb, 50); await fill({ id: dmId }, td, 50)
  await move(tb, tm, 50); await move(td, tm, 50)
  const dr = await draw(tm, 10)
  check('[3] Bồn hoà chung có 2 lô khác category (OFF + BLOCK) ⇒ mes_tank_qa_gate lấy mức chặt nhất (BLOCK)', dr.s === 409 && dr.j?.error?.code === 'MES_QA_BLOCK', err(dr))

  // ── Ca 4: Kho có mes_flow_gate = true: dịch xả hết khi chưa QA + còn phiếu mở ⇒ gate & list cùng ra closing ──
  const tg = await mkTank(WCG, 'TRON')
  const bg = await openBatch(WCG, [tg], BTP1)
  // Chèn thẳng tank_movement + tank_lot để bỏ qua bước duyệt phiếu (kiểm thẳng mes_batch_gate & mes_batch_page)
  const lotId = randomUUID()
  await restWrite('tank_lot', 'POST', null, { id: lotId, tank_id: tg.id, batch_id: bg.id, qty_in: 100, qty_remaining: 0, filled_at: now(), emptied_at: now(), status: 'EMPTY', material_id: BTP1, qa_status: 'HOLD', created_at: now(), updated_at: now() })
  await restWrite('tank_movement', 'POST', null, { id: randomUUID(), tank_id: tg.id, tank_lot_id: lotId, batch_id: bg.id, kind: 'FILL', qty: 100, created_at: now(), updated_at: now() })
  const detail = (await api(`/wms/production/batches/${bg.id}`)).j?.data?.gate
  const bCode = (await bOf(bg.id)).batch_code
  const listRow = ((await api(`/wms/production/batches?warehouse_id=${WCG}&search=${encodeURIComponent(bCode)}`)).j?.data?.rows ?? []).find(r => r.id === bg.id)
  check('[4] Kho flow_gate=true, hết dịch chưa QA ⇒ gate.stage và list.stage khớp nhau', detail?.stage === listRow?.stage && detail?.empty_no_qa === true, `gate=${detail?.stage}/${detail?.step}/empty_no_qa=${detail?.empty_no_qa} list=${listRow?.stage}`)
} catch (e) {
  check('chạy kịch bản', false, String(e?.stack ?? e).slice(0, 400))
} finally {
  await cleanup()
  const left = (await restAll('production_tank', `select=id&warehouse_id=in.(${WC},${WCG})`)).length +
               (await restAll('Material', `select=id&material_code=like.${T}*`)).length
  check('Dọn sạch dữ liệu thử GEMM1B', left === 0, `sót=${left}`)
}
finish('m1-qa-sync-races')
