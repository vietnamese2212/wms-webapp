// M1-1 — Kiểm lại mes_tank_update & mes_route_save (commit 4eb45e90, MES-08)
// Tag dữ liệu: GEMM1A. Dọn sạch trong finally, đọc lại DB bằng restAll.
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, blankRecipe, chunk } from '../lib.mjs'

console.log('── M1-1 · mes_tank_update & mes_route_save ──')
await login()
const T = 'GEMM1A', now = () => new Date().toISOString()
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
  await restWrite('production_route', 'DELETE', `name=like.${T}*`)
  await restWrite('production_tank', 'DELETE', `warehouse_id=eq.${WC}`)
  await restWrite('Material', 'DELETE', `id=in.(${[BTP, TP].join(',')})`)
  await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=in.(${WC},${WP})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

let tankN = 0, cyc = 0
const mkTank = async (type, x = {}) => {
  const r = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: `${T}-${type.slice(0, 2)}${++tankN}`, capacity: 1000, tank_type: type, ...x })
  if (r.s !== 201) throw new Error('tank ' + err(r))
  return r.j.data
}
const patchTank = (t, x) => api(`/wms/production/tanks/${t.id}`, 'PATCH', x)
const openBatch = async (tanks, x = {}) => {
  const r = await api('/wms/production/batches', 'POST', { warehouse_id: WC, material_id: BTP, prod_date: TODAY, cycle: `C${++cyc}`, shift: 'Ca 1', planned_qty: 100, tank_ids: tanks.map(t => t.id), ...x })
  if (r.s !== 201) throw new Error('batch ' + err(r))
  return r.j.data
}
const stageSet = (b, stages) => api(`/wms/production/batches/${b.id}/stage-tanks`, 'POST', { stages })

await cleanup()
try {
  const W = (id, c, x = {}) => ({ id, code: c, name: `${c} — test`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now(), ...x })
  await restWrite('Warehouse', 'POST', null, W(WP, `${T}P`, { nmsx_code: 'G' }))
  await restWrite('Warehouse', 'POST', null, W(WC, `${T}C`, { parent_warehouse_id: WP }))
  const M = (id, c, x = {}) => ({ id, material_code: c, material_description: `${T} ${c}`, short_name: c, base_unit: 'L', entry_unit: null, units_per_carton: null, is_semi_finished: true, is_active: true, category: 'FG01', dich_parent_id: null, dich_default: false, updated_at: now(), ...x })
  await restWrite('Material', 'POST', null, [M(BTP, `${T}BTP`), M(TP, `${T}TP`, { base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 48, is_semi_finished: false })])
  await blankRecipe(BTP)

  const N = (id, name, type, x = {}) => ({ id, kind: 'tank', name, type, x: 0, y: 0, ...x })
  const ROT = { id: 'rot', kind: 'fill', name: 'Rót', x: 0, y: 0 }

  // ── Ca 1: Đua ngừng dùng 2 bồn cuối cùng ghim trong 1 ô quy trình đang hoạt động ──
  let routeBothOff = 0
  for (let i = 0; i < 10; i++) {
    const p1 = await mkTank('ASEP'), p2 = await mkTank('ASEP')
    const qr = await api('/wms/production/routes', 'POST', {
      name: `${T} route-race-${i}`,
      graph: { nodes: [N('t', 'Trộn', 'DEM'), N('f', 'Cuối', 'ASEP', { tank_ids: [p1.id, p2.id] }), ROT], edges: [{ from: 't', to: 'f' }, { from: 'f', to: 'rot' }] },
    })
    if (qr.s !== 201) throw new Error('route ' + err(qr))
    const [r1, r2] = await Promise.all([patchTank(p1, { is_active: false }), patchTank(p2, { is_active: false })])
    const rows = await restAll('production_tank', `select=id,is_active&id=in.(${p1.id},${p2.id})`)
    const activeLeft = rows.filter(x => x.is_active).length
    if (activeLeft === 0) routeBothOff++
  }
  check('[1] Đua ngừng 2 bồn cuối cùng của ô quy trình (10 lượt) ⇒ không bao giờ còn 0 bồn active', routeBothOff === 0, `cả 2 cùng tắt=${routeBothOff}/10`)

  // ── Ca 2: Đua ngừng dùng 2 bồn cuối cùng của 1 chặng sau trên mẻ đang chạy ──
  const rMain = (await api('/wms/production/routes', 'POST', {
    name: `${T} main`,
    graph: { nodes: [N('t', 'Trộn', 'DEM'), N('d', 'Đệm', 'DEM'), N('c', 'Cuối', 'DEM'), ROT], edges: [{ from: 't', to: 'd' }, { from: 'd', to: 'c' }, { from: 'c', to: 'rot' }] },
  })).j.data
  await api(`/wms/production/btp-routes/${BTP}`, 'PUT', { routes: [{ route_id: rMain.id, is_default: true }] })

  let stageBothOff = 0
  for (let i = 0; i < 10; i++) {
    const a = await mkTank('DEM'), d1 = await mkTank('DEM'), d2 = await mkTank('DEM'), c = await mkTank('DEM')
    const b = await openBatch([a])
    const st = await stageSet(b, [{ node_id: 'd', tank_ids: [d1.id, d2.id] }, { node_id: 'c', tank_ids: [c.id] }])
    if (st.s !== 200) throw new Error('stageSet ' + err(st))
    await Promise.all([patchTank(d1, { is_active: false }), patchTank(d2, { is_active: false })])
    const rows = await restAll('production_tank', `select=id,is_active&id=in.(${d1.id},${d2.id})`)
    if (rows.filter(x => x.is_active).length === 0) stageBothOff++
  }
  check('[2] Đua ngừng 2 bồn cuối cùng của chặng sau mẻ đang chạy (10 lượt) ⇒ không bao giờ còn 0 bồn active', stageBothOff === 0, `cả 2 cùng tắt=${stageBothOff}/10`)

  // ── Ca 3: mes_route_save ghim bồn ĐÃ NGỪNG DÙNG làm bồn duy nhất của ô quy trình ──
  const dead = await mkTank('ASEP')
  await patchTank(dead, { is_active: false })
  const deadRoute = await api('/wms/production/routes', 'POST', {
    name: `${T} pin-inactive`,
    graph: { nodes: [N('t', 'Trộn', 'DEM'), N('f', 'Cuối', 'ASEP', { tank_ids: [dead.id] }), ROT], edges: [{ from: 't', to: 'f' }, { from: 'f', to: 'rot' }] },
  })
  const savedRoute = deadRoute.j?.data?.id ? (await restAll('production_route', `select=id,is_active&id=eq.${deadRoute.j.data.id}`))[0] : null
  check('[3] mes_route_save không cho ghim bồn đã ngừng dùng làm bồn duy nhất của quy trình', deadRoute.s >= 400 && !savedRoute, `${err(deadRoute)} saved=${!!savedRoute}`)

  // ── Ca 4: Ngừng dùng / đổi loại bồn đang gắn vào trang Sổ đóng gói OPEN (bồn trống) ──
  const tOpen = await mkTank('ASEP')
  const runOpen = await api('/wms/packing-runs', 'POST', { warehouse_id: WP, material_code: `${T}TP`, machine_code: 'MG1', run_date: TODAY, shift: 'Ca 1', cycle: '1', tank_id: tOpen.id })
  if (runOpen.s >= 300) throw new Error('runOpen ' + err(runOpen))
  const rOff = await patchTank(tOpen, { is_active: false })
  const tAfter = (await restAll('production_tank', `select=is_active&id=eq.${tOpen.id}`))[0]
  check('[4] Bồn đang gắn vào trang Sổ đóng gói OPEN ⇒ ngừng dùng bị chặn', rOff.s === 409 && tAfter.is_active === true, `${err(rOff)} is_active=${tAfter.is_active}`)
} catch (e) {
  check('chạy kịch bản', false, String(e?.stack ?? e).slice(0, 400))
} finally {
  await cleanup()
  const left = (await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)).length +
               (await restAll('Material', `select=id&material_code=like.${T}*`)).length +
               (await restAll('production_route', `select=id&name=like.${T}*`)).length
  check('Dọn sạch dữ liệu thử GEMM1A', left === 0, `sót=${left}`)
}
finish('m1-tank-update-races')
