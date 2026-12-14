// Tái hiện OUT-10: manualCompleteItem & manualLooseItem bỏ qua luật %Date; manualLooseItem không lọc QA giữ khi chọn dòng tồn
import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures, teardownGdo } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GEM OUT-10: Luật %Date & chọn dòng QA giữ ở manualCompleteItem / manualLooseItem ──')
await login()
await resolveFixtures()

const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const oldDate = new Date(Date.now() - 90 * 86400e3).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const TAG = `GEM-OUT10-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
let matId = null, invOldId = null, invQaId = null, gdoId = null

try {
  const [qaHold] = await restAll('QAStatus', 'select=id,code&code=neq.OK&limit=1')
  check('[0] Có trạng thái QA giữ', !!qaHold?.id, `qa=${qaHold?.code}`)

  // 1. Tạo mã hàng no-QR có HSD = 100 ngày
  matId = randomUUID()
  await restWrite('Material', 'POST', null, [{
    id: matId, material_code: TAG, material_description: `${TAG} Date/QA Test`, short_name: TAG,
    category: 'FG01', base_unit: 'THUNG', entry_unit: null, units_per_carton: null,
    shelf_life_days: 100, no_qr_tracking: true, is_active: true, created_at: nowIso, updated_at: nowIso,
  }])

  // 2. Dòng tồn 1: NSX 90 ngày trước (~10% HSD còn lại), sạch (20 thùng)
  //    Dòng tồn 2: NSX hôm nay (100% HSD), QA GIỮ (50 thùng — nhiều hơn dòng sạch)
  invOldId = randomUUID()
  invQaId = randomUUID()
  await restWrite('InventoryEntry', 'POST', null, [
    {
      id: invOldId, material_id: matId, pallet_code: TAG, warehouse_id: FIX.WH_QTY.id,
      location_id: null, stack_layer: 1, cartons_imported: 20, cartons_remaining: 20,
      cartons_reserved: 0, status: 'IN_STOCK', qa_status_id: null, import_date: oldDate,
      production_date: oldDate, notes: TAG, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: invQaId, material_id: matId, pallet_code: TAG, warehouse_id: FIX.WH_QTY.id,
      location_id: null, stack_layer: 1, cartons_imported: 50, cartons_remaining: 50,
      cartons_reserved: 0, status: 'IN_STOCK', qa_status_id: qaHold.id, import_date: vnToday,
      production_date: vnToday, notes: TAG, created_at: nowIso, updated_at: nowIso,
    },
  ])

  // 3. Tạo chuyến xuất + bắt đầu + gắn quy định %Date ≥ 80%
  const gdo = await api('/wms/outbound', 'POST', {
    delivery_date: FIX.EXEC_DATE, warehouse_id: FIX.WH_QTY.id, dvvt: FIX.DVVT_TAG,
    customer_name: `${TAG} NPP`, delivery_code: TAG,
    items: [{ material_code: TAG, cartons_ordered: 10 }],
  })
  gdoId = gdo.j?.data?.id
  await api(`/wms/outbound/${gdoId}/start`, 'POST', { license_plate: 'GEM10A' })
  const item = ((await api(`/wms/outbound/${gdoId}`)).j?.data?.delivery_orders ?? []).flatMap(x => x.items ?? [])[0]
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, {
    date_rule: { kind: 'MIN_PCT', value: 80 }, date_required: 80, loose_picking: 5,
  })

  // 4. Test A: manualCompleteItem xuất 5 thùng → KHÔNG kiểm date_rule, trừ thẳng lô ~10% HSD!
  const mc = await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-complete`, 'POST', { cartons: 5, qty_semantics: 'base' })
  const [oldAfterA] = await restAll('InventoryEntry', `select=cartons_remaining&id=eq.${invOldId}`)
  const [qaAfterA] = await restAll('InventoryEntry', `select=cartons_remaining&id=eq.${invQaId}`)
  console.log(`  [A] manual-complete(5) với date_required=80% trên lô 10% → HTTP ${mc.s} old.rem=${oldAfterA?.cartons_remaining} qa.rem=${qaAfterA?.cartons_remaining}`)
  check('[A] Bắt lỗi OUT-10a: manualCompleteItem bỏ qua luật %Date (trừ lô 10% khi đòi ≥80%)',
    mc.s === 200 && Number(oldAfterA?.cartons_remaining) === 15 && Number(qaAfterA?.cartons_remaining) === 50,
    `s=${mc.s} old.rem=${oldAfterA?.cartons_remaining} qa.rem=${qaAfterA?.cartons_remaining}`)
  await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-complete`, 'POST', { cartons: 0, qty_semantics: 'base' })

  // 5. Test B: manualLooseItem khi có dòng QA giữ (50) > dòng sạch (20) → chọn nhầm dòng QA giữ ⇒ 409 oan!
  const mlQa = await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-loose`, 'POST', { cartons: 5, qty_semantics: 'base' })
  console.log(`  [B] manual-loose(5) khi có QA(50) + sạch(20) → HTTP ${mlQa.s} msg=${mlQa.j?.error?.message}`)
  check('[B] Bắt lỗi OUT-10b: manualLooseItem không lọc QA giữ trước khi chọn dòng tồn ⇒ 409 oan dù dòng sạch còn 20',
    mlQa.s === 409, `s=${mlQa.s} msg=${mlQa.j?.error?.message}`)

  // 6. Test C: Xoá dòng QA giữ, chỉ còn lô 10% HSD → manualLooseItem vẫn giữ 5 thùng (bỏ qua luật %Date ≥ 80%)!
  await restWrite('InventoryEntry', 'DELETE', `id=eq.${invQaId}`)
  invQaId = null
  const mlOld = await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-loose`, 'POST', { cartons: 5, qty_semantics: 'base' })
  const [oldAfterC] = await restAll('InventoryEntry', `select=cartons_reserved&id=eq.${invOldId}`)
  console.log(`  [C] manual-loose(5) trên lô 10% (đòi ≥80%) → HTTP ${mlOld.s} old.reserved=${oldAfterC?.cartons_reserved}`)
  check('[C] Bắt lỗi OUT-10c: manualLooseItem bỏ qua luật %Date (giữ chỗ 5 thùng trên lô 10% khi đòi ≥80%)',
    mlOld.s === 200 && Number(oldAfterC?.cartons_reserved) === 5,
    `s=${mlOld.s} reserved=${oldAfterC?.cartons_reserved}`)
  await api(`/wms/outbound/${gdoId}/items/${item.id}/manual-loose`, 'POST', { cartons: 0, qty_semantics: 'base' })
} finally {
  if (gdoId) {
    const [g] = await restAll('GroupDeliveryOrder', `select=status&id=eq.${gdoId}`)
    await teardownGdo(gdoId, g?.status)
  }
  if (invOldId) await restWrite('InventoryEntry', 'DELETE', `id=eq.${invOldId}`).catch(() => {})
  if (invQaId) await restWrite('InventoryEntry', 'DELETE', `id=eq.${invQaId}`).catch(() => {})
  if (matId) await restWrite('Material', 'DELETE', `id=eq.${matId}`).catch(() => {})
  const leftM = matId ? await restAll('Material', `select=id&id=eq.${matId}`) : []
  const leftI = await restAll('InventoryEntry', `select=id&notes=eq.${TAG}`)
  const leftG = gdoId ? await restAll('GroupDeliveryOrder', `select=id&id=eq.${gdoId}`) : []
  check('[9] Dọn 0 sót', leftM.length === 0 && leftI.length === 0 && leftG.length === 0,
    `M=${leftM.length} I=${leftI.length} G=${leftG.length}`)
}
finish('GEM-OUT10')
