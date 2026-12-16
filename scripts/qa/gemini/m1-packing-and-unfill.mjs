// M1-3 — Kiểm lại packing_runs_agg, packing_run_update, mes_batch_unfill, mes_run_redraw (commit 4eb45e90, MES-04/06/09/10/14)
// Tag dữ liệu: GEMM1C. Dọn sạch trong finally, đọc lại DB bằng restAll.
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, blankRecipe, chunk } from '../lib.mjs'

console.log('── M1-3 · packing_runs_agg · packing_run_update · unfill · redraw ──')
await login()
const T = 'GEMM1C', now = () => new Date().toISOString()
const WP = `${T}_P`, WC = `${T}_C`, BTP = `${T}_BTP`, TP = `${T}_TP`
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 120)}`

async function cleanup() {
  for (const r of await restAll('packing_runs', `select=id&warehouse_id=eq.${WP}`)) {
    await restWrite('tank_movement', 'DELETE', `packing_run_id=eq.${r.id}`)
    await restWrite('packing_logs', 'DELETE', `run_id=eq.${r.id}`)
  }
  await restWrite('packing_runs', 'DELETE', `warehouse_id=eq.${WP}`)
  const bs = await restAll('production_batch', `select=id,parent_batch_id&warehouse_id=eq.${WC}`)
  const ts = await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)
  for (const c of chunk(ts.map(t => t.id), 100))
    for (const tb of ['tank_movement', 'tank_lot', 'tank_fill_void'])
      await restWrite(tb, 'DELETE', `tank_id=in.(${c.join(',')})`)
  for (const part of [bs.filter(b => b.parent_batch_id), bs.filter(b => !b.parent_batch_id)])
    for (const c of chunk(part.map(b => b.id), 100)) {
      for (const tb of ['batch_pour_scan', 'batch_process_log', 'batch_requirement', 'production_batch_tank', 'production_batch_stage_tank', 'production_batch_dev_line', 'production_batch_fact'])
        await restWrite(tb, 'DELETE', `batch_id=in.(${c.join(',')})`).catch(() => {})
      await restWrite('production_batch', 'DELETE', `id=in.(${c.join(',')})`)
    }
  await restWrite('production_material_route', 'DELETE', `material_id=eq.${BTP}`)
  await restWrite('production_recipe', 'DELETE', `material_id=eq.${BTP}`)
  await restWrite('production_tank', 'DELETE', `warehouse_id=eq.${WC}`)
  await restWrite('Material', 'DELETE', `id=in.(${[BTP, TP].join(',')})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

let tankN = 0, cyc = 0
const mkTank = async (type = 'TRON') => {
  const r = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: `${T}-${type.slice(0, 2)}${++tankN}`, capacity: 1000, tank_type: type })
  if (r.s !== 201) throw new Error('tank ' + err(r))
  return r.j.data
}
const openBatch = async (tanks) => {
  const r = await api('/wms/production/batches', 'POST', { warehouse_id: WC, material_id: BTP, prod_date: TODAY, cycle: `C${++cyc}`, shift: 'Ca 1', planned_qty: 100, tank_ids: tanks.map(t => t.id) })
  if (r.s !== 201) throw new Error('batch ' + err(r))
  return r.j.data
}
const fill = (b, t, qty = 100) => api(`/wms/production/tanks/${t.id}/fill`, 'POST', { batch_id: b.id, qty })
const qa = (t, s) => api(`/wms/production/tanks/${t.id}/qa`, 'POST', { qa_status: s })
const runOf = async (t, x = {}) => {
  const r = await api('/wms/packing-runs', 'POST', { warehouse_id: WP, material_code: `${T}TP`, machine_code: `MC${++cyc}`, run_date: TODAY, shift: 'Ca 1', cycle: '1', ...(t ? { tank_id: t.id } : {}), ...x })
  if (r.s >= 300) throw new Error('run ' + err(r))
  return r.j.data
}
const closeRun = (run, qty) => api(`/wms/packing-runs/${run.id}/close`, 'POST', { ...(qty != null ? { tank_qty: qty } : {}), end_at: new Date(Date.now() + 60_000).toISOString() })
const bOf = async id => (await restAll('production_batch', `select=*&id=eq.${id}`))[0]

await cleanup()
try {
  const W = (id, c, x = {}) => ({ id, code: c, name: `${c} — test`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now(), ...x })
  await restWrite('Warehouse', 'POST', null, W(WP, `${T}P`, { nmsx_code: 'G' }))
  await restWrite('Warehouse', 'POST', null, W(WC, `${T}C`, { parent_warehouse_id: WP }))
  const M = (id, c, x = {}) => ({ id, material_code: c, material_description: `${T} ${c}`, short_name: c, base_unit: 'L', entry_unit: null, units_per_carton: null, is_semi_finished: true, is_active: true, category: 'FG01', dich_parent_id: null, dich_default: false, updated_at: now(), ...x })
  await restWrite('Material', 'POST', null, [M(BTP, `${T}BTP`), M(TP, `${T}TP`, { base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 48, is_semi_finished: false })])
  await blankRecipe(BTP)

  // ── Ca 1: Trang CLOSED chốt tay qty_total=480 (0 pallet, 48 HOP/CAR = 10 thùng) ⇒ qty_conv bị 0 ở cả 3 API ──
  const rMan = await runOf(null, { machine_code: 'MM1' })
  await closeRun(rMan, null)
  const pMan = await api(`/wms/packing-runs/${rMan.id}`, 'PATCH', { qty_total: 480 })
  const dMan = (await api(`/wms/packing-runs/${rMan.id}`)).j?.data
  const lMan = ((await api(`/wms/packing-runs?warehouse_id=${WP}&status=CLOSED`)).j?.data?.rows ?? []).find(x => x.id === rMan.id)
  const tMan = (await api(`/wms/trace/runs/${rMan.id}`)).j?.data?.run
  check('[1] Trang CLOSED chốt tay 480 HOP (0 pallet, 48 HOP/CAR) ⇒ qty_conv phải là 10 thùng (không phải 0)',
    pMan.s === 200 && Number(dMan?.qty_conv) === 10 && Number(lMan?.qty_conv) === 10 && Number(tMan?.qty_conv) === 10,
    `detail=${dMan?.qty_total}/${dMan?.qty_conv} list=${lMan?.qty_total}/${lMan?.qty_conv} trace=${tMan?.qty_total}/${tMan?.qty_conv}`)

  // ── Ca 2: Đua updateRun(đổi machine_code) song song openLog (quét pallet) — 10 lượt ──
  let mismatch = 0, bothOk = 0
  for (let i = 0; i < 10; i++) {
    const r = await runOf(null, { machine_code: `MA${i}` })
    const qr = `V1;${T}TP;2026-12-16;2027-12-16;1;48;${T}_PL_${i}`
    const [uR, oR] = await Promise.all([
      api(`/wms/packing-runs/${r.id}`, 'PATCH', { machine_code: `MB${i}` }),
      api('/wms/packing-logs/open', 'POST', { run_id: r.id, qr_raw: qr, machine_code: `MA${i}` }),
    ])
    if (uR.s === 200 && oR.s === 201) bothOk++
    const runDb = (await restAll('packing_runs', `select=machine_code&id=eq.${r.id}`))[0]
    const logsDb = await restAll('packing_logs', `select=machine_code,status&run_id=eq.${r.id}&status=neq.CANCELLED`)
    if (logsDb.some(l => l.machine_code !== runDb.machine_code)) mismatch++
  }
  check('[2] Đua đổi máy trang sổ + quét pallet vào trang (10 lượt) ⇒ không bao giờ có pallet mang máy cũ', mismatch === 0 && bothOk === 0, `lệch máy=${mismatch}/10 cùng 200=${bothOk}/10`)

  // ── Ca 3: Đua mes_batch_unfill song song mes_tank_fill (nạp thêm) trên mẻ 2 bồn — 10 lượt ──
  let orphan = 0, badFlag = 0
  for (let i = 0; i < 10; i++) {
    const t1 = await mkTank(), t2 = await mkTank()
    const b = await openBatch([t1, t2])
    await fill(b, t1, 100)
    await Promise.all([
      api(`/wms/production/batches/${b.id}/unfill`, 'POST', { reason: `${T} huỷ nạp` }),
      fill(b, t1, 50),
    ])
    const bRow = await bOf(b.id)
    const mvs = await restAll('tank_movement', `select=id,kind,tank_lot_id&batch_id=eq.${b.id}`)
    const lots = await restAll('tank_lot', `select=id,qty_remaining&batch_id=eq.${b.id}`)
    const hasFill = mvs.some(m => m.kind === 'FILL')
    if ((bRow.first_filled_at !== null) !== hasFill) badFlag++
    if ((lots.length > 0) !== (mvs.length > 0)) orphan++
  }
  check('[3] Đua huỷ nạp + nạp thêm trên mẻ 2 bồn (10 lượt) ⇒ first_filled_at khớp tank_movement, 0 lô mồ côi', badFlag === 0 && orphan === 0, `lệch cờ=${badFlag}/10 mồ côi=${orphan}/10`)

  // ── Ca 4: mes_run_redraw trả lượng rút về bồn trên mẻ 2 bồn ⇒ qa_status của mẻ đồng bộ về HOLD ──
  const t1 = await mkTank(), t2 = await mkTank()
  const b = await openBatch([t1, t2])
  await fill(b, t1, 100) // 50 ở t1, 50 ở t2
  await qa(t1, 'RELEASED') // t1 RELEASED, t2 HOLD ⇒ mẻ HOLD
  const r2 = await runOf(t2)
  await closeRun(r2, 50) // rút hết t2 ⇒ chỉ còn t1 RELEASED ⇒ mẻ thành RELEASED
  const bMid = await bOf(b.id)
  const rd = await api(`/wms/packing-runs/${r2.id}/tank-draw`, 'POST', { tank_qty: 30, reason: `${T} trả 20L` })
  const bAfter = await bOf(b.id)
  check('[4] Trả lượng rút về bồn đang HOLD trên mẻ 2 bồn ⇒ mẻ từ RELEASED quay về HOLD',
    bMid.qa_status === 'RELEASED' && rd.s === 200 && bAfter.qa_status === 'HOLD',
    `trước=${bMid.qa_status} redraw=${err(rd)} sau=${bAfter.qa_status}`)
} catch (e) {
  check('chạy kịch bản', false, String(e?.stack ?? e).slice(0, 400))
} finally {
  await cleanup()
  const left = (await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)).length +
               (await restAll('Material', `select=id&material_code=like.${T}*`)).length +
               (await restAll('packing_runs', `select=id&warehouse_id=eq.${WP}`)).length
  check('Dọn sạch dữ liệu thử GEMM1C', left === 0, `sót=${left}`)
}
finish('m1-packing-and-unfill')
