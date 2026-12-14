// Tái hiện OUT-16: resolveReconcileTask so sánh trên task.scanned cũ (cho ghi ordered < scanned) & không chặn chuyến COMPLETED
import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures, teardownGdo } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GEM OUT-16: resolveReconcileTask (task.scanned cũ & chuyến COMPLETED) ──')
await login()
await resolveFixtures()

const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const TAG = `GEM-OUT16-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
let matId = null, invId = null, gdoId = null
const taskIds = []

try {
  // 1. Tạo mã hàng no-QR + tồn kho 20
  matId = randomUUID()
  await restWrite('Material', 'POST', null, [{
    id: matId, material_code: TAG, material_description: `${TAG} Reconcile Test`, short_name: TAG,
    category: 'FG01', base_unit: 'THUNG', entry_unit: null, units_per_carton: null,
    no_qr_tracking: true, is_active: true, created_at: nowIso, updated_at: nowIso,
  }])
  invId = randomUUID()
  await restWrite('InventoryEntry', 'POST', null, [{
    id: invId, material_id: matId, pallet_code: TAG, warehouse_id: FIX.WH_QTY.id,
    location_id: null, stack_layer: 1, cartons_imported: 20, cartons_remaining: 20,
    cartons_reserved: 0, status: 'IN_STOCK', import_date: vnToday,
    production_date: '2026-01-01', notes: TAG, created_at: nowIso, updated_at: nowIso,
  }])

  // 2. Tạo chuyến kế hoạch 10 + Bắt đầu + xuất 8 thùng
  const gdo = await api('/wms/outbound', 'POST', {
    delivery_date: FIX.EXEC_DATE, warehouse_id: FIX.WH_QTY.id, dvvt: FIX.DVVT_TAG,
    customer_name: `${TAG} NPP`, delivery_code: TAG,
    items: [{ material_code: TAG, cartons_ordered: 10 }],
  })
  gdoId = gdo.j?.data?.id
  const groupCode = gdo.j?.data?.group_code ?? TAG
  await api(`/wms/outbound/${gdoId}/start`, 'POST', { license_plate: 'GEM16A' })
  const item = ((await api(`/wms/outbound/${gdoId}`)).j?.data?.delivery_orders ?? []).flatMap(x => x.items ?? [])[0]
  const mc8 = await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-complete`, 'POST', { cartons: 8, qty_semantics: 'base' })
  check('[0] Đã xuất 8/10 thùng', mc8.s === 200, `s=${mc8.s}`)

  // 3. Test A: Tạo reconcile_task chụp scanned=0 (trước lúc kho xuất), new_ordered=5 (< 8 đang có trong DB!)
  const t1Id = randomUUID()
  taskIds.push(t1Id)
  await restWrite('reconcile_tasks', 'POST', null, [{
    id: t1Id, item_id: item.id, gdo_id: gdoId, group_code: groupCode,
    material_code: TAG, material_name: TAG, change_type: 'QTY_DECREASE', zone: 'Z2',
    action: 'NEEDS_REVIEW', status: 'OPEN', old_ordered: 10, new_ordered: 5, scanned: 0,
    detail: TAG, actor: 'GEM-TEST', created_at: nowIso, updated_at: nowIso,
  }])
  const resA = await api(`/wms/outbound/reconcile-tasks/${t1Id}/resolve`, 'POST', { resolution: 'apply' })
  const [itA] = await restAll('OutboundItem', `select=cartons_ordered,cartons_scanned,status&id=eq.${item.id}`)
  console.log(`  [A] resolve(apply) new_ordered=5 khi item.scanned=8 (task.scanned=0) → HTTP ${resA.s} DB ordered=${itA?.cartons_ordered} scanned=${itA?.cartons_scanned} status=${itA?.status}`)
  check('[A] Bắt lỗi OUT-16a: áp SAP ghi ordered=5 < scanned=8 do chỉ so với task.scanned cũ (=0)',
    resA.s === 200 && Number(itA?.cartons_ordered) === 5 && Number(itA?.cartons_scanned) === 8,
    `s=${resA.s} ordered=${itA?.cartons_ordered} scanned=${itA?.cartons_scanned}`)

  // 4. Test B: Chuyến đã COMPLETED vẫn cho resolve(apply) sửa cartons_ordered!
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { status: 'COMPLETED', completed_at: nowIso })
  const t2Id = randomUUID()
  taskIds.push(t2Id)
  await restWrite('reconcile_tasks', 'POST', null, [{
    id: t2Id, item_id: item.id, gdo_id: gdoId, group_code: groupCode,
    material_code: TAG, material_name: TAG, change_type: 'QTY_INCREASE', zone: 'Z2',
    action: 'NEEDS_REVIEW', status: 'OPEN', old_ordered: 5, new_ordered: 12, scanned: 8,
    detail: TAG, actor: 'GEM-TEST', created_at: nowIso, updated_at: nowIso,
  }])
  const resB = await api(`/wms/outbound/reconcile-tasks/${t2Id}/resolve`, 'POST', { resolution: 'apply' })
  const [itB] = await restAll('OutboundItem', `select=cartons_ordered,cartons_scanned,status&id=eq.${item.id}`)
  console.log(`  [B] resolve(apply) trên chuyến COMPLETED → HTTP ${resB.s} DB ordered=${itB?.cartons_ordered} status=${itB?.status}`)
  check('[B] Bắt lỗi OUT-16b: chuyến COMPLETED vẫn áp SAP đổi cartons_ordered=12 (không gọi closedTripError)',
    resB.s === 200 && Number(itB?.cartons_ordered) === 12,
    `s=${resB.s} ordered=${itB?.cartons_ordered}`)
} finally {
  for (const id of taskIds) await restWrite('reconcile_tasks', 'DELETE', `id=eq.${id}`).catch(() => {})
  if (gdoId) {
    // Đưa về IN_PROGRESS để teardownGdo dọn sạch cả tồn đã xuất
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { status: 'IN_PROGRESS', completed_at: null }).catch(() => {})
    await teardownGdo(gdoId, 'IN_PROGRESS')
  }
  if (invId) await restWrite('InventoryEntry', 'DELETE', `id=eq.${invId}`).catch(() => {})
  if (matId) await restWrite('Material', 'DELETE', `id=eq.${matId}`).catch(() => {})
  const leftT = taskIds.length ? await restAll('reconcile_tasks', `select=id&id=in.(${taskIds.join(',')})`) : []
  const leftG = gdoId ? await restAll('GroupDeliveryOrder', `select=id&id=eq.${gdoId}`) : []
  const leftI = invId ? await restAll('InventoryEntry', `select=id&id=eq.${invId}`) : []
  const leftM = matId ? await restAll('Material', `select=id&id=eq.${matId}`) : []
  check('[9] Dọn 0 sót', leftT.length === 0 && leftG.length === 0 && leftI.length === 0 && leftM.length === 0,
    `T=${leftT.length} G=${leftG.length} I=${leftI.length} M=${leftM.length}`)
}
finish('GEM-OUT16')
