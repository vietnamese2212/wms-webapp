// Tái hiện MES-07: mes_consumption_raw (part=fill) xuất qty theo LÍT nhưng cột unit lại lấy Material.base_unit = KG
import { login, api, check, finish, restAll, restWrite, blankRecipe } from '../lib.mjs'

const WP = 'GEM6_M7_P', WC = 'GEM6_M7_CB', MAT = 'GEM6_M7_BTP'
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

  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'GEM6M7P', name: 'GEM6 M7 Parent', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'G', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'GEM6M7CB', name: 'GEM6 M7 CB', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, updated_at: ts() })
  await restWrite('Material', 'POST', null, {
    id: MAT, material_code: 'GEM6M7BTP', material_description: 'GEM6 BTP KG', short_name: 'GEM6 BTP KG',
    base_unit: 'KG', is_semi_finished: true, liters_per_kg: 1.5, tank_hold_hours: 48, updated_at: ts(),
  })
  await blankRecipe(MAT)   // 16/12: máy chủ chặn mở mẻ khi mã chưa có công thức

  const rT = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'GEM6-T7', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
  const T = rT.j?.data
  check('Tạo bồn GEM6-T7 (1000L)', rT.s === 201 && !!T?.id, `s=${rT.s}`)

  const rB = await api('/wms/production/batches', 'POST', {
    warehouse_id: WC, material_id: MAT, tank_id: T.id, prod_date: todayVN, cycle: 'G7', shift: 'Ca 1', planned_qty: 200,
  })
  const B = rB.j?.data
  check('Mở mẻ BTP tính KG (planned_qty=200 KG, 1 KG=1.5 L)', rB.s === 201 && !!B?.id, `s=${rB.s} err=${JSON.stringify(rB.j)}`)

  const rF = await api(`/wms/production/tanks/${T.id}/fill`, 'POST', { batch_id: B.id, qty: 300 })
  check('Nạp 300 L vào bồn GEM6-T7', rF.s === 200, `s=${rF.s} err=${JSON.stringify(rF.j)}`)

  const rExp = await api(`/wms/production/consumption-raw/export?warehouse_id=${WC}&cycle=G7&part=fill`)
  const rows = rExp.j?.data?.rows ?? []
  const row = rows.find(r => r.batch_id === B.id)

  const [mv] = await restAll('tank_movement', `select=id,qty,kind&batch_id=eq.${B.id}&kind=eq.FILL`)
  const [mat] = await restAll('Material', `select=material_code,base_unit,liters_per_kg&id=eq.${MAT}`)
  console.log('DB_AND_API:', JSON.stringify({ db_mv: mv, db_mat: mat, api_row: row ? { qty: row.qty, unit: row.unit, planned_qty: row.planned_qty } : null }))

  const bugReproduced = rExp.s === 200 && Number(mv?.qty) === 300 && Number(row?.qty) === 300 && row?.unit === 'KG'
  check('TÁI HIỆN MES-07: part=fill xuất qty=300 (LÍT) nhưng ghi unit=KG (sai đơn vị 1.5x)', bugReproduced,
    `api_qty=${row?.qty} api_unit=${row?.unit} db_mv_qty=${mv?.qty} db_base_unit=${mat?.base_unit}`)
} finally {
  await cleanup()
  const left = await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`).catch(() => [])
  check('Dọn sạch GEM6_M7', left.length === 0, `left=${left.length}`)
}
finish()
