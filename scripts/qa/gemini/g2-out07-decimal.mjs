// Tái hiện OUT-07: Đơn vị đo thập phân (KG/L) bị Math.round() ở manualCompleteItem & manualLooseItem
import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures, teardownGdo } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GEM OUT-07: Số thập phân (KG) ở manualCompleteItem & manualLooseItem ──')
await login()
await resolveFixtures()

const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const TAG = `GEM-OUT07-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
let matId = null, invId = null, gdoId = null

try {
  // 1. Tạo mã hàng đo theo KG (không entry_unit → cho phép thập phân) + no_qr_tracking = true
  matId = randomUUID()
  await restWrite('Material', 'POST', null, [{
    id: matId, material_code: TAG, material_description: `${TAG} KG Test`, short_name: TAG,
    category: 'FG01', base_unit: 'KG', entry_unit: null, units_per_carton: null,
    no_qr_tracking: true, is_active: true, created_at: nowIso, updated_at: nowIso,
  }])

  // 2. Tạo tồn kho 50 KG
  invId = randomUUID()
  await restWrite('InventoryEntry', 'POST', null, [{
    id: invId, material_id: matId, pallet_code: TAG, warehouse_id: FIX.WH_QTY.id,
    location_id: null, stack_layer: 1, cartons_imported: 50, cartons_remaining: 50,
    cartons_reserved: 0, status: 'IN_STOCK', import_date: vnToday,
    production_date: '2026-01-01', notes: TAG, created_at: nowIso, updated_at: nowIso,
  }])

  // 3. Tạo chuyến xuất kho QTY với kế hoạch 12.5 KG + Bắt đầu
  const gdo = await api('/wms/outbound', 'POST', {
    delivery_date: FIX.EXEC_DATE, warehouse_id: FIX.WH_QTY.id, dvvt: FIX.DVVT_TAG,
    customer_name: `${TAG} NPP`, delivery_code: TAG,
    items: [{ material_code: TAG, cartons_ordered: 12.5 }],
  })
  gdoId = gdo.j?.data?.id
  check('[0] Tạo chuyến 12.5 KG', gdo.s === 201 || gdo.s === 200, `s=${gdo.s} ${JSON.stringify(gdo.j?.error ?? '')}`)
  const st = await api(`/wms/outbound/${gdoId}/start`, 'POST', { license_plate: 'GEM07A' })
  check('[0] Bắt đầu chuyến', st.s === 200, `s=${st.s} ${JSON.stringify(st.j?.error ?? '')}`)
  const item = ((await api(`/wms/outbound/${gdoId}`)).j?.data?.delivery_orders ?? []).flatMap(x => x.items ?? [])[0]
  check('[0] Item có cartons_ordered = 12.5 trong DB', Number(item?.cartons_ordered) === 12.5, `ordered=${item?.cartons_ordered}`)

  // 4. Test A: manualCompleteItem gửi đúng 12.5 KG → bị Math.round(12.5)=13 > 12.5 ⇒ 400 EXCEEDS_PLAN!
  const mc125 = await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-complete`, 'POST', { cartons: 12.5, qty_semantics: 'base' })
  console.log(`  [A] manual-complete(12.5) → HTTP ${mc125.s} code=${mc125.j?.error?.code} msg=${mc125.j?.error?.message}`)
  check('[A] Bắt lỗi OUT-07a: gửi đúng 12.5 KG bị chặn EXCEEDS_PLAN do Math.round(12.5)=13',
    mc125.s === 400 && mc125.j?.error?.code === 'EXCEEDS_PLAN',
    `s=${mc125.s} code=${mc125.j?.error?.code}`)

  // 5. Test B: manualCompleteItem gửi 10.4 KG → bị làm tròn thành 10, mất 0.4 KG
  const mc104 = await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-complete`, 'POST', { cartons: 10.4, qty_semantics: 'base' })
  const [itAfterB] = await restAll('OutboundItem', `select=cartons_scanned&id=eq.${item.id}`)
  const [invAfterB] = await restAll('InventoryEntry', `select=cartons_remaining&id=eq.${invId}`)
  console.log(`  [B] manual-complete(10.4) → HTTP ${mc104.s} DB item.scanned=${itAfterB?.cartons_scanned} inv.rem=${invAfterB?.cartons_remaining}`)
  check('[B] Bắt lỗi OUT-07b: gửi 10.4 KG bị làm tròn xuống 10 (mất 0.4 KG)',
    mc104.s === 200 && Number(itAfterB?.cartons_scanned) === 10 && Number(invAfterB?.cartons_remaining) === 40,
    `scanned=${itAfterB?.cartons_scanned} rem=${invAfterB?.cartons_remaining}`)
  // Hoàn về 0 trước Test C
  await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-complete`, 'POST', { cartons: 0, qty_semantics: 'base' })

  // 6. Test C: manualLooseItem với 2.6 KG → bị Math.round(2.6)=3
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: 5 })
  const ml26 = await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-loose`, 'POST', { cartons: 2.6, qty_semantics: 'base' })
  const [invAfterC] = await restAll('InventoryEntry', `select=cartons_reserved&id=eq.${invId}`)
  const scansC = await restAll('OutboundScanEntry', `select=cartons_scanned&item_id=eq.${item.id}&is_loose_picking=eq.true`)
  console.log(`  [C] manual-loose(2.6) → HTTP ${ml26.s} DB scan=${scansC[0]?.cartons_scanned} inv.reserved=${invAfterC?.cartons_reserved}`)
  check('[C] Bắt lỗi OUT-07c: manual-loose(2.6) bị làm tròn lên 3 (lệch +0.4 KG giữ chỗ)',
    ml26.s === 200 && Number(scansC[0]?.cartons_scanned) === 3 && Number(invAfterC?.cartons_reserved) === 3,
    `scan=${scansC[0]?.cartons_scanned} reserved=${invAfterC?.cartons_reserved}`)
  // Nhả loose về 0
  await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-loose`, 'POST', { cartons: 0, qty_semantics: 'base' })
} finally {
  if (gdoId) {
    const [g] = await restAll('GroupDeliveryOrder', `select=status&id=eq.${gdoId}`)
    await teardownGdo(gdoId, g?.status)
  }
  if (invId) await restWrite('InventoryEntry', 'DELETE', `id=eq.${invId}`).catch(() => {})
  if (matId) await restWrite('Material', 'DELETE', `id=eq.${matId}`).catch(() => {})
  const leftM = matId ? await restAll('Material', `select=id&id=eq.${matId}`) : []
  const leftI = invId ? await restAll('InventoryEntry', `select=id&id=eq.${invId}`) : []
  const leftG = gdoId ? await restAll('GroupDeliveryOrder', `select=id&id=eq.${gdoId}`) : []
  check('[9] Dọn 0 sót', leftM.length === 0 && leftI.length === 0 && leftG.length === 0,
    `M=${leftM.length} I=${leftI.length} G=${leftG.length}`)
}
finish('GEM-OUT07')
