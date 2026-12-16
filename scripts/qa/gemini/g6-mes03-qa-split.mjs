// Tái hiện MES-03: Hai nguồn sự thật QA (production_batch.qa_status vs tank_lot.qa_status) lệch nhau ở mẻ nhiều bồn
import { login, api, check, finish, restAll, restWrite, blankRecipe } from '../lib.mjs'

const WP = 'GEM6_M3_P', WC = 'GEM6_M3_CB', MAT = 'GEM6_M3_BTP'
const todayVN = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const ts = () => new Date().toISOString()

async function cleanup() {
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

  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'GEM6M3P', name: 'GEM6 M3 Parent', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'G', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'GEM6M3CB', name: 'GEM6 M3 CB', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, updated_at: ts() })
  await restWrite('Material', 'POST', null, [
    { id: MAT, material_code: 'GEM6M3BTP', material_description: 'GEM6 BTP test', short_name: 'GEM6 BTP', base_unit: 'L', is_semi_finished: true, tank_hold_hours: 48, updated_at: ts() },
  ])
  await blankRecipe(MAT)   // 16/12: máy chủ chặn mở mẻ khi mã chưa có công thức

  const rT1 = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'GEM6-T1', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
  const rT2 = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'GEM6-T2', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
  const T1 = rT1.j?.data, T2 = rT2.j?.data
  check('Tạo 2 bồn GEM6-T1 & GEM6-T2', rT1.s === 201 && rT2.s === 201, `T1=${rT1.s} T2=${rT2.s}`)

  const rB = await api('/wms/production/batches', 'POST', {
    warehouse_id: WC, material_id: MAT, tank_ids: [T1.id, T2.id], prod_date: todayVN, cycle: 'G3', shift: 'Ca 1', planned_qty: 400,
  })
  const B = rB.j?.data
  check('Mở mẻ 2 bồn', rB.s === 201 && !!B?.id, `s=${rB.s} err=${JSON.stringify(rB.j)}`)

  const f1 = await api(`/wms/production/tanks/${T1.id}/fill`, 'POST', { batch_id: B.id, qty: 200 })
  const f2 = await api(`/wms/production/tanks/${T2.id}/fill`, 'POST', { batch_id: B.id, qty: 200 })
  check('Nạp 200L vào T1 & 200L vào T2', f1.s === 200 && f2.s === 200, `f1=${f1.s} f2=${f2.s}`)

  const q2 = await api(`/wms/production/tanks/${T2.id}/qa`, 'POST', { qa_status: 'REJECTED', note: 'GEM6 không đạt T2' })
  const q1 = await api(`/wms/production/tanks/${T1.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  check('QA T2=REJECTED rồi T1=RELEASED đều 200', q2.s === 200 && q1.s === 200, `q2=${q2.s} q1=${q1.s}`)

  const [batchRow] = await restAll('production_batch', `select=id,batch_code,qa_status,qa_note&id=eq.${B.id}`)
  const lots = await restAll('tank_lot', `select=tank_id,qa_status,qty_remaining,status&batch_id=eq.${B.id}&status=eq.ACTIVE`)
  const lot1 = lots.find(l => l.tank_id === T1.id)
  const lot2 = lots.find(l => l.tank_id === T2.id)
  console.log('DB_CHECK:', JSON.stringify({ batch: batchRow, lot1, lot2 }))

  const bugReproduced = lot1?.qa_status === 'RELEASED' && lot2?.qa_status === 'REJECTED' && batchRow?.qa_status === 'RELEASED'
  check('TÁI HIỆN MES-03: lot2=REJECTED nhưng production_batch.qa_status bị ghi đè thành RELEASED', bugReproduced,
    `batch=${batchRow?.qa_status}, lot1=${lot1?.qa_status}, lot2=${lot2?.qa_status}`)
} finally {
  await cleanup()
  const left = await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`).catch(() => [])
  check('Dọn sạch GEM6_M3', left.length === 0, `left=${left.length}`)
}
finish()
