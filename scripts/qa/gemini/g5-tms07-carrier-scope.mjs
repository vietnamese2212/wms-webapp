// TMS-07: Tài khoản ĐVVT lọt kiểm phạm vi công ty ở orderController & tripFlowController
import { randomUUID } from 'node:crypto'
import { login, check, finish, FIX, BASE, resolveFixtures, restAll, restWrite } from '../lib.mjs'

const TAG = 'GEM_G5_07'
const now = () => new Date().toISOString()
const DAY1 = '2026-12-21', DAY2 = '2026-12-22'

await login()
await resolveFixtures()
const bcrypt = (await import('../../../backend/node_modules/bcrypt/bcrypt.js')).default
const whId = FIX.WH_QR.id
const cos = await restAll('TransportCompany', 'select=id,code&is_active=eq.true&limit=2')
const [mat] = await restAll('Material', 'select=id,material_code&limit=1')

const jtId = randomUUID(), empId = randomUUID()
const ordB1 = randomUUID(), ordB2 = randomUUID(), lineB1 = randomUUID()
const ordNull = randomUUID(), slotNull = randomUUID(), gdoNull = randomUUID()
const GC_NULL = `${TAG}_NULL`
const email = `${TAG.toLowerCase()}@test.local`, pw = 'GemTest#1234'

try {
  // 1. Tạo tài khoản ĐVVT A (cos[0])
  await restWrite('JobTitle', 'POST', '', [{
    id: jtId, name: `${TAG} DVVT`, updated_at: now(),
    module_permissions: { tms_plan: ['view', 'change_date', 'confirm_delivery'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: empId, employee_code: `${TAG}01`, name: `${TAG} DVVT A`, email,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jtId,
    warehouse_id: whId, warehouse_scope: 'ASSIGNED', ncc_id: cos[0].id, updated_at: now(),
  }])

  // 2. Dữ liệu thuộc ĐVVT B (cos[1]): 2 lệnh cùng ngày + 1 dòng inbound_plan_lines
  await restWrite('TmsOrder', 'POST', '', [
    { id: ordB1, order_code: `${TAG}_B1`, date: DAY1, warehouse_id: whId, direction: 'INBOUND', status: 'PENDING', ncc_id: cos[1].id, updated_at: now() },
    { id: ordB2, order_code: `${TAG}_B2`, date: DAY1, warehouse_id: whId, direction: 'INBOUND', status: 'PENDING', ncc_id: cos[1].id, updated_at: now() },
    { id: ordNull, order_code: GC_NULL, date: DAY1, warehouse_id: whId, direction: 'OUTBOUND', status: 'PENDING', ncc_id: null, updated_at: now() },
  ])
  await restWrite('inbound_plan_lines', 'POST', '', [{
    id: lineB1, date: DAY1, warehouse_id: whId, ncc_id: cos[1].id, material_id: mat.id,
    planned_boxes: 100, tms_order_id: ordB1, status: 'OPEN', updated_at: now(),
  }])
  await restWrite('GroupDeliveryOrder', 'POST', '', [{
    id: gdoNull, group_code: GC_NULL, warehouse_id: whId, planned_date: DAY1, delivery_date: DAY1, status: 'COMPLETED', updated_at: now(),
  }])
  await restWrite('TmsVehicleSlot', 'POST', '', [{
    id: slotNull, order_id: ordNull, status: 'BOOKED', license_plate: '29A99999', updated_at: now(),
  }])

  // 3. Đăng nhập ĐVVT A
  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: pw }),
  })
  const tk = (await lr.json())?.data?.token
  const asA = async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { s: r.status, j: await r.json().catch(() => null) }
  }

  // 4. Bắn 4 cửa trên lệnh ĐVVT B & lệnh ncc_id=null
  const rCon = await asA(`/tms/orders/consolidatable?order_id=${ordB1}`)
  const rMat = await asA('/tms/orders/material-summary', 'POST', { order_ids: [ordB1] })
  const rBulk = await asA('/tms/orders/bulk-date', 'PATCH', { ids: [ordB1], date: DAY2 })
  const rDel = await asA(`/tms/vehicle-slots/${slotNull}/delivered`, 'POST', { note: 'GEM test' })

  // 5. Đọc lại DB làm chuẩn
  const [ordAfter] = await restAll('TmsOrder', `select=id,date&id=eq.${ordB1}`)
  const [slotAfter] = await restAll('TmsVehicleSlot', `select=id,delivered_at&id=eq.${slotNull}`)
  console.log('DB_MEASURED:', JSON.stringify({
    consolidatable: { s: rCon.s, count: rCon.j?.data?.length ?? 0 },
    materialSummary: { s: rMat.s, count: rMat.j?.data?.length ?? 0 },
    bulkDate: { s: rBulk.s, dbDate: ordAfter?.date },
    confirmDeliveredNullNcc: { s: rDel.s, delivered_at: slotAfter?.delivered_at },
  }))

  check('[BUG-1] consolidatable lộ lệnh ĐVVT B', rCon.s === 200 && (rCon.j?.data?.length ?? 0) >= 1, `s=${rCon.s} n=${rCon.j?.data?.length}`)
  check('[BUG-2] material-summary lộ hàng của ĐVVT B', rMat.s === 200 && (rMat.j?.data?.length ?? 0) >= 1, `s=${rMat.s} n=${rMat.j?.data?.length}`)
  check('[BUG-3] bulk-date cho ĐVVT A đổi ngày lệnh ĐVVT B trong DB', rBulk.s === 200 && ordAfter?.date === DAY2, `s=${rBulk.s} date=${ordAfter?.date}`)
  check('[BUG-4] confirmDelivered cho ĐVVT A chốt Đã giao lệnh ncc_id=null', rDel.s === 200 && !!slotAfter?.delivered_at, `s=${rDel.s} del=${slotAfter?.delivered_at}`)
} finally {
  await restWrite('outbound_events', 'DELETE', `group_code=eq.${GC_NULL}`).catch(() => {})
  await restWrite('TmsVehicleSlot', 'DELETE', `id=eq.${slotNull}`).catch(() => {})
  await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${gdoNull}`).catch(() => {})
  await restWrite('inbound_plan_lines', 'DELETE', `id=eq.${lineB1}`).catch(() => {})
  await restWrite('TmsOrder', 'DELETE', `id=in.(${ordB1},${ordB2},${ordNull})`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${empId}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jtId}`).catch(() => {})
}

finish('g5-tms07')
