// G4 — IN-11: findOrCreateTmsOrder gắn dòng kế hoạch mới vào TmsOrder đã CANCELLED
import { login, api, check, finish, FIX, resolveFixtures, restAll, restWrite } from '../lib.mjs'

const TAG = 'GEMIN11'
const DATE = '2026-12-28'
const VT = `${TAG}_VT`

await login()
await resolveFixtures()

const createdOrderIds = new Set()
const createdLineIds = []

try {
  // 1. Tạo dòng kế hoạch L1 -> sinh TmsOrder A (PENDING)
  const r1 = await api('/wms/inbound-plan', 'POST', {
    date: DATE, warehouse_id: FIX.WH_QR.id, warehouse_type: 'TP', vehicle_type: VT,
    po_number: `${TAG}_1`, planned_boxes: 10, planned_pallets: 1, qty_semantics: 'base',
  })
  const l1 = r1.j?.data
  if (l1?.id) createdLineIds.push(l1.id)
  if (l1?.tms_order_id) createdOrderIds.add(l1.tms_order_id)
  check('[1] Tạo dòng L1 thành công và gắn TmsOrder A', r1.s === 201 && !!l1?.tms_order_id, `http=${r1.s} order=${l1?.tms_order_id}`)

  // 2. Huỷ dòng L1 -> recalcTmsOrder chuyển TmsOrder A sang CANCELLED
  const rc = await api(`/wms/inbound-plan/${l1.id}/cancel`, 'PATCH', { cancel_reason: TAG })
  const [ordAfterCancel] = await restAll('TmsOrder', `select=id,status,planned_boxes&id=eq.${l1.tms_order_id}`)
  check('[2] Huỷ L1 chuyển TmsOrder A sang CANCELLED', rc.s === 200 && ordAfterCancel?.status === 'CANCELLED',
    `http=${rc.s} status=${ordAfterCancel?.status}`)

  // 3. Tạo dòng L2 CÙNG nhóm (date, warehouse_id, warehouse_type, vehicle_type, ncc_id=null)
  const r2 = await api('/wms/inbound-plan', 'POST', {
    date: DATE, warehouse_id: FIX.WH_QR.id, warehouse_type: 'TP', vehicle_type: VT,
    po_number: `${TAG}_2`, planned_boxes: 20, planned_pallets: 2, qty_semantics: 'base',
  })
  const l2 = r2.j?.data
  if (l2?.id) createdLineIds.push(l2.id)
  if (l2?.tms_order_id) createdOrderIds.add(l2.tms_order_id)

  // 4. Đọc lại DB: L2 có gắn vào chính TmsOrder A đang CANCELLED không?
  const [l2Db] = l2?.id ? await restAll('inbound_plan_lines', `select=id,status,tms_order_id,planned_boxes&id=eq.${l2.id}`) : [null]
  const [ordAfterL2] = l2Db?.tms_order_id ? await restAll('TmsOrder', `select=id,status,planned_boxes,planned_pallets&id=eq.${l2Db.tms_order_id}`) : [null]

  console.log(`MEASURE IN-11: L1_order=${l1?.tms_order_id} L2_order=${l2Db?.tms_order_id} same_order=${l1?.tms_order_id === l2Db?.tms_order_id} L2_status=${l2Db?.status} order_status=${ordAfterL2?.status} order_boxes=${ordAfterL2?.planned_boxes}`)
  check('[3] Tái hiện IN-11: L2 (ACTIVE) bị gắn vào đúng TmsOrder A đang CANCELLED',
    r2.s === 201 && l2Db?.tms_order_id === l1?.tms_order_id && ordAfterL2?.status === 'CANCELLED',
    `http=${r2.s} same=${l2Db?.tms_order_id === l1?.tms_order_id} ordStatus=${ordAfterL2?.status} boxes=${ordAfterL2?.planned_boxes}`)
} finally {
  for (const lid of createdLineIds) await restWrite('inbound_plan_lines', 'DELETE', `id=eq.${lid}`).catch(() => {})
  for (const oid of createdOrderIds) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${oid}`).catch(() => {})
    await restWrite('TmsOrder', 'DELETE', `id=eq.${oid}`).catch(() => {})
  }
  const leftL = await restAll('inbound_plan_lines', `select=id&po_number=like.${TAG}*`)
  const leftO = await restAll('TmsOrder', `select=id&vehicle_type=eq.${VT}`)
  check('[9] Dọn dữ liệu GEMIN11 0 sót', leftL.length === 0 && leftO.length === 0, `lines=${leftL.length} orders=${leftO.length}`)
}
finish('G4-IN11')
