// Tái hiện G6-01 (lớp C20): mes_run_redraw không kiểm production_tank.is_active nên trả dịch sống vào bồn ĐÃ NGỪNG DÙNG
import { login, api, check, finish, restAll, restWrite, blankRecipe } from '../lib.mjs'

const WP = 'GEM6_G1_P', WC = 'GEM6_G1_CB', MAT = 'GEM6_G1_BTP', FG = 'GEM6FG1'
const todayVN = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const iso = (h, m = 0) => new Date(`${todayVN}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+07:00`).toISOString()
const ts = () => new Date().toISOString()

async function cleanup() {
  await restWrite('packing_logs', 'DELETE', `warehouse_id=eq.${WP}`).catch(() => {})
  await restWrite('packing_runs', 'DELETE', `warehouse_id=eq.${WP}`).catch(() => {})
  const bs = await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`).catch(() => [])
  const bIds = bs.map(b => b.id)
  const tks = await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`).catch(() => [])
  const tIds = tks.map(t => t.id)
  if (bIds.length) {
    await restWrite('tank_movement', 'DELETE', `batch_id=in.(${bIds.join(',')})`).catch(() => {})
    await restWrite('tank_lot', 'DELETE', `batch_id=in.(${bIds.join(',')})`).catch(() => {})
    await restWrite('production_batch_tank', 'DELETE', `batch_id=in.(${bIds.join(',')})`).catch(() => {})
    await restWrite('production_batch', 'DELETE', `id=in.(${bIds.join(',')})`).catch(() => {})
  }
  if (tIds.length) await restWrite('production_tank', 'DELETE', `id=in.(${tIds.join(',')})`).catch(() => {})
  await restWrite('production_recipe', 'DELETE', `material_id=eq.${MAT}`).catch(() => {})
  await restWrite('Material', 'DELETE', `id=eq.${MAT}`).catch(() => {})
  await restWrite('Warehouse', 'DELETE', `id=in.(${WC},${WP})`).catch(() => {})
}

try {
  await login()
  await cleanup()

  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'GEM6G1P', name: 'GEM6 G1 Parent', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'G', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'GEM6G1CB', name: 'GEM6 G1 CB', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, updated_at: ts() })
  await restWrite('Material', 'POST', null, {
    id: MAT, material_code: 'GEM6G1BTP', material_description: 'GEM6 BTP G1', short_name: 'GEM6 BTP G1',
    base_unit: 'L', is_semi_finished: true, tank_hold_hours: 48, updated_at: ts(),
  })
  await blankRecipe(MAT)   // 16/12: máy chủ chặn mở mẻ khi mã chưa có công thức

  const rT = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'GEM6-T8', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
  const T = rT.j?.data
  const rB = await api('/wms/production/batches', 'POST', {
    warehouse_id: WC, material_id: MAT, tank_id: T.id, prod_date: todayVN, cycle: 'G8', shift: 'Ca 1', planned_qty: 200,
  })
  const B = rB.j?.data
  const rF = await api(`/wms/production/tanks/${T.id}/fill`, 'POST', { batch_id: B.id, qty: 200 })
  const rQ = await api(`/wms/production/tanks/${T.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  check('Dựng bồn T8 + mẻ + nạp 200L + QA RELEASED', rT.s === 201 && rB.s === 201 && rF.s === 200 && rQ.s === 200, `T=${rT.s} B=${rB.s} F=${rF.s} Q=${rQ.s}`)

  const rOpen = await api('/wms/packing-runs', 'POST', {
    warehouse_id: WP, material_code: FG, machine_code: 'M8', run_date: todayVN, start_at: iso(7, 0), shift: 'Ca 1', cycle: 'G8', tank_id: T.id,
  })
  const run = rOpen.j?.data
  const rClose = await api(`/wms/packing-runs/${run?.id}/close`, 'POST', { end_at: iso(8, 0), tank_qty: 200 })
  check('Mở & đóng trang sổ rút hết 200L từ T8', rOpen.s === 200 && rClose.s === 200, `open=${rOpen.s} close=${rClose.s}`)

  const rDeact = await api(`/wms/production/tanks/${T.id}`, 'PATCH', { is_active: false })
  check('Ngừng sử dụng bồn T8 (khi bồn đã trống) -> 200', rDeact.s === 200, `s=${rDeact.s} err=${JSON.stringify(rDeact.j)}`)

  const rRedraw = await api(`/wms/packing-runs/${run.id}/tank-draw`, 'POST', { tank_qty: 100, reason: 'GEM6 sửa lượng rút trả về bồn đã ngừng dùng' })
  const [tkRow] = await restAll('production_tank', `select=id,code,is_active&id=eq.${T.id}`)
  const lots = await restAll('tank_lot', `select=id,status,qty_remaining&tank_id=eq.${T.id}&status=eq.ACTIVE`)
  const activeQty = lots.reduce((s, l) => s + Number(l.qty_remaining ?? 0), 0)
  const rForRun = await api(`/wms/production/tanks-for-run?warehouse_id=${WP}`)
  const visible = (rForRun.j?.data ?? []).some(x => x.id === T.id)
  console.log('DB_CHECK:', JSON.stringify({ redrawStatus: rRedraw.s, tank: tkRow, activeLots: lots, activeQty, visibleInTanksForRun: visible }))

  const bugReproduced = rRedraw.s === 200 && tkRow?.is_active === false && activeQty === 100 && !visible
  check('TÁI HIỆN G6-01: mes_run_redraw trả 100L (ACTIVE) vào bồn is_active=false (bị ẩn khỏi tanks-for-run)', bugReproduced,
    `redraw=${rRedraw.s}, is_active=${tkRow?.is_active}, activeQty=${activeQty}, visible=${visible}`)
} finally {
  await cleanup()
  const [l1, l2] = await Promise.all([
    restAll('packing_runs', `select=id&warehouse_id=eq.${WP}`).catch(() => []),
    restAll('production_tank', `select=id&warehouse_id=eq.${WC}`).catch(() => []),
  ])
  check('Dọn sạch GEM6_G1', l1.length === 0 && l2.length === 0, `runs=${l1.length} tanks=${l2.length}`)
}
finish()
