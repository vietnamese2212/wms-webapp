// TMS-08: Kho xuất bấm Nhận hàng hộ kho nhận; confirmTransferReceipt kẹt CAS RECEIVING; createOneInbound tắc 409 sau huỷ phiếu
import { randomUUID } from 'node:crypto'
import { login, api, check, finish, FIX, BASE, resolveFixtures, restAll, restWrite } from '../lib.mjs'

const TAG = 'GEM_G5_08'
const now = () => new Date().toISOString()
const DAY = '2026-12-21'

await login()
await resolveFixtures()
const bcrypt = (await import('../../../backend/node_modules/bcrypt/bcrypt.js')).default
const whs = await restAll('Warehouse', 'select=id,code&is_active=eq.true&parent_warehouse_id=is.null&limit=2')
const whSrc = whs[0], whDst = whs[1]
const [mat] = await restAll('Material', 'select=id,material_code&limit=1')

const jtId = randomUUID(), empId = randomUUID(), uwaId = randomUUID()
const gdo1 = randomUUID(), do1 = randomUUID(), it1 = randomUUID(), ord1 = randomUUID(), slot1 = randomUUID()
const gdo2 = randomUUID(), ord2 = randomUUID(), slot2 = randomUUID()
const email = `${TAG.toLowerCase()}@test.local`, pw = 'GemTest#1234'

try {
  // 1. User chỉ thuộc KHO XUẤT (whSrc), KHÔNG có whDst, có quyền tms_plan.confirm_receipt
  await restWrite('JobTitle', 'POST', '', [{
    id: jtId, name: `${TAG} KhoXuat`, updated_at: now(),
    module_permissions: { tms_plan: ['view', 'confirm_receipt'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: empId, employee_code: `${TAG}01`, name: `${TAG} NV KhoXuat`, email,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jtId,
    warehouse_id: whSrc.id, warehouse_scope: 'ASSIGNED', updated_at: now(),
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: uwaId, employee_id: empId, warehouse_id: whSrc.id }])

  // 2. Lệnh chuyển kho 1 (có DO + item): whSrc -> whDst, IN_TRANSIT, đủ booking
  await restWrite('GroupDeliveryOrder', 'POST', '', [
    { id: gdo1, group_code: `${TAG}_G1`, warehouse_id: whSrc.id, planned_date: DAY, delivery_date: DAY, status: 'COMPLETED', transfer_status: 'IN_TRANSIT', updated_at: now() },
    { id: gdo2, group_code: `${TAG}_G2`, warehouse_id: whSrc.id, planned_date: DAY, delivery_date: DAY, status: 'COMPLETED', transfer_status: 'IN_TRANSIT', updated_at: now() },
  ])
  await restWrite('OutboundDelivery', 'POST', '', [{ id: do1, gdo_id: gdo1, delivery_code: `${TAG}_DO1`, updated_at: now() }])
  await restWrite('OutboundItem', 'POST', '', [{ id: it1, do_id: do1, material_id: mat.id, material_code_raw: mat.material_code, cartons_ordered: 10, cartons_scanned: 10, updated_at: now() }])
  await restWrite('TmsOrder', 'POST', '', [
    { id: ord1, order_code: `${TAG}_O1`, date: DAY, warehouse_id: whSrc.id, destination_warehouse_id: whDst.id, transfer_gdo_id: gdo1, source_type: 'TRANSFER', direction: 'OUTBOUND', status: 'PENDING', eta: now(), updated_at: now() },
    { id: ord2, order_code: `${TAG}_O2`, date: DAY, warehouse_id: whSrc.id, destination_warehouse_id: whDst.id, transfer_gdo_id: gdo2, source_type: 'TRANSFER', direction: 'OUTBOUND', status: 'PENDING', eta: now(), updated_at: now() },
  ])
  await restWrite('TmsVehicleSlot', 'POST', '', [
    { id: slot1, order_id: ord1, status: 'BOOKED', license_plate: '29A11111', driver_phone: '0901234567', updated_at: now() },
    { id: slot2, order_id: ord2, status: 'BOOKED', license_plate: '29A22222', driver_phone: '0901234567', updated_at: now() },
  ])

  // 3. Đăng nhập user KHO XUẤT -> bấm confirm-receipt hộ KHO NHẬN
  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: pw }),
  })
  const tk = (await lr.json())?.data?.token
  const rSrc = await fetch(`${BASE}/api/tms/orders/${ord1}/confirm-receipt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
  })
  const jSrc = await rSrc.json().catch(() => null)
  const imps1 = await restAll('ProductionImport', `select=id,status,warehouse_id&tms_order_id=eq.${ord1}`)
  const [gdo1After] = await restAll('GroupDeliveryOrder', `select=id,transfer_status&id=eq.${gdo1}`)

  // 4. Case 2: confirm-receipt trên gdo2 (0 DO) -> trả 400 nhưng DB kẹt RECEIVING
  const rEmpty = await api(`/tms/orders/${ord2}/confirm-receipt`, 'POST')
  const [gdo2After] = await restAll('GroupDeliveryOrder', `select=id,transfer_status&id=eq.${gdo2}`)

  // 5. Case 3: Huỷ phiếu nhập của ord1 (status=CANCELLED) rồi gọi create-one-inbound -> tắc 409
  if (imps1.length) await restWrite('ProductionImport', 'PATCH', `id=eq.${imps1[0].id}`, { status: 'CANCELLED', updated_at: now() })
  const rOne = await api(`/tms/orders/${ord1}/create-one-inbound`, 'POST', { material_id: mat.id })

  console.log('DB_MEASURED:', JSON.stringify({
    srcConfirm: { s: rSrc.status, created: jSrc?.data?.created, gdo1Status: gdo1After?.transfer_status, impWh: imps1[0]?.warehouse_id, dstWh: whDst.id },
    emptyConfirm: { s: rEmpty.s, gdo2Status: gdo2After?.transfer_status },
    recreateAfterCancel: { s: rOne.s, msg: rOne.j?.error?.message ?? rOne.j?.message },
  }))

  check('[BUG-1] Kho xuất bấm confirm-receipt hộ kho nhận trả 200 & tạo phiếu ở kho đích', rSrc.status === 200 && imps1.length === 1 && imps1[0].warehouse_id === whDst.id, `s=${rSrc.status}`)
  check('[BUG-2] confirm-receipt GDO 0 DO trả 400 nhưng transfer_status kẹt RECEIVING', rEmpty.s === 400 && gdo2After?.transfer_status === 'RECEIVING', `s=${rEmpty.s} st=${gdo2After?.transfer_status}`)
  check('[BUG-3] create-one-inbound sau khi huỷ phiếu bị tắc 409', rOne.s === 409, `s=${rOne.s}`)
} finally {
  await restWrite('ProductionImport', 'DELETE', `tms_order_id=in.(${ord1},${ord2})`).catch(() => {})
  await restWrite('TmsVehicleSlot', 'DELETE', `id=in.(${slot1},${slot2})`).catch(() => {})
  await restWrite('TmsOrder', 'DELETE', `id=in.(${ord1},${ord2})`).catch(() => {})
  await restWrite('OutboundItem', 'DELETE', `id=eq.${it1}`).catch(() => {})
  await restWrite('OutboundDelivery', 'DELETE', `id=eq.${do1}`).catch(() => {})
  await restWrite('GroupDeliveryOrder', 'DELETE', `id=in.(${gdo1},${gdo2})`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `id=eq.${uwaId}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${empId}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jtId}`).catch(() => {})
}

finish('g5-tms08')
