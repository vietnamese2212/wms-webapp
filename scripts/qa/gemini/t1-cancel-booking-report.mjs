// Kiểm lại nhóm 1 (đợt 2): đặt khung trên lệnh đã huỷ · huỷ lệnh gom xe · huỷ lệnh nhập trên Báo cáo nhập · sửa biển cổng về rỗng
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, resolveFixtures } from '../lib.mjs'

console.log('── T1B · ĐẶT KHUNG LỆNH HUỶ · GOM XE · BÁO CÁO NHẬP · XOÁ BIỂN CỔNG ──')
await login()
await resolveFixtures()
const T = 'GEM1B', now = () => new Date().toISOString()
const WH = '91000000-0000-4000-8000-000000000011'
const VN = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const D1 = VN(15)

async function cleanup() {
  await restWrite('gate_registrations', 'DELETE', `license_plate=like.${T}*`)
  await restWrite('gate_registrations', 'DELETE', `warehouse_id=eq.${WH}`)
  for (const o of await restAll('TmsOrder', `select=id&warehouse_id=eq.${WH}`)) {
    await restWrite('inbound_plan_lines', 'DELETE', `tms_order_id=eq.${o.id}`)
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`)
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`)
  }
  await restWrite('DeliverySlot', 'DELETE', `warehouse_id=eq.${WH}`)
  await restWrite('VehicleType', 'DELETE', `code=like.${T}*`)
  await restWrite('TransportCompany', 'DELETE', `code=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WH}`)
}

await cleanup()
try {
  await restWrite('Warehouse', 'POST', null, { id: WH, code: `${T}W`, name: `${T} kho test`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now() })
  const VT = randomUUID(), CO = randomUUID()
  await restWrite('VehicleType', 'POST', null, { id: VT, code: `${T}VT`, name: `${T} xe`, is_active: true, updated_at: now() })
  await restWrite('TransportCompany', 'POST', null, { id: CO, code: `${T}CO`, name: `${T} ĐVVT`, is_active: true, updated_at: now() })
  const sl = (await restWrite('DeliverySlot', 'POST', null, {
    id: randomUUID(), warehouse_id: WH, vehicle_type_id: VT, cargo_type: 'ALL',
    date: D1, time_from: '08:00', time_to: '09:00', max_vehicles: 5, booked_count: 0, status: 'OPEN', created_at: now(), updated_at: now(),
  }))[0]

  // ── [1] Đặt khung giờ trên lệnh ĐÃ HUỶ (không cần đua) ──
  const o1 = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'OUTBOUND', warehouse_type: 'FG01', vehicle_type: `${T} xe` })).j?.data
  const v1 = o1.vehicle_slots[0]
  const c1 = await api(`/tms/orders/${o1.id}`, 'PATCH', { status: 'CANCELLED' })
  const bkAfterCancel = await api(`/tms/vehicle-slots/${v1.id}`, 'PATCH', { slot_id: sl.id, license_plate: `${T}001`, driver_name: 'Tài Xế Sau Huỷ' })
  const slDb1 = (await restAll('DeliverySlot', `select=booked_count&id=eq.${sl.id}`))[0]
  const v1Db  = (await restAll('TmsVehicleSlot', `select=slot_id,status,license_plate&id=eq.${v1.id}`))[0]
  console.log('[1] Book on CANCELLED order:', { cancel: c1.s, book: bkAfterCancel.s, booked_count: slDb1?.booked_count, v1Db })
  check('[1] Lệnh đã CANCELLED không được đặt lại khung giờ (tránh chiếm chỗ ma)',
    bkAfterCancel.s >= 400 && slDb1?.booked_count === 0 && v1Db?.slot_id === null,
    `book=${bkAfterCancel.s} booked_count=${slDb1?.booked_count} vslot=${JSON.stringify(v1Db)}`)

  // Nhả lại để kiểm test tiếp
  await api(`/tms/vehicle-slots/${v1.id}/release`, 'PATCH', {})

  // ── [2] Huỷ lệnh nhập ⇒ inbound_plan_lines còn PENDING và vẫn hiện trên Báo cáo nhập ──
  const mat = (await restAll('Material', 'select=id,material_code,units_per_carton,entry_unit&is_active=eq.true&limit=1'))[0]
  const oIn = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'INBOUND', warehouse_type: null })).j?.data
  await restWrite('inbound_plan_lines', 'POST', null, {
    id: randomUUID(), date: D1, warehouse_id: WH, ncc_id: CO, material_id: mat.id,
    planned_boxes: 100, tms_order_id: oIn.id, status: 'PENDING', created_at: now(), updated_at: now(),
  })
  const cIn = await api(`/tms/orders/${oIn.id}`, 'PATCH', { status: 'CANCELLED' })
  const plDb = (await restAll('inbound_plan_lines', `select=status,planned_boxes&tms_order_id=eq.${oIn.id}`))[0]
  const rpt = await api(`/tms/reports/inbound?date_from=${D1}&date_to=${D1}&warehouse_id=${WH}`)
  const rptRows = (rpt.j?.data ?? []).filter(r => r.material_code === mat.material_code)
  console.log('[2] Cancel INBOUND order report:', { cancel: cIn.s, plDb, rptCount: rptRows.length, rptRow: rptRows[0] })
  check('[2] Huỷ lệnh nhập ⇒ dòng kế hoạch nhập không còn hiện trong Báo cáo nhập',
    plDb?.status === 'CANCELLED' && rptRows.length === 0,
    `plan_line=${JSON.stringify(plDb)} reportRows=${rptRows.length} planned=${rptRows[0]?.planned_boxes}`)

  // ── [3] Huỷ lệnh CHÍNH trong nhóm gom xe chạy chung (consolidation_group_id) ──
  const oP = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'OUTBOUND', warehouse_type: 'FG01', vehicle_type: `${T} xe` })).j?.data
  const oS = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'OUTBOUND', warehouse_type: 'FG01', vehicle_type: `${T} xe` })).j?.data
  const bkConsol = await api(`/tms/vehicle-slots/${oP.vehicle_slots[0].id}`, 'PATCH', {
    slot_id: sl.id, license_plate: `${T}888`, driver_name: 'Tài Xế Gom', driver_phone: '0908889999',
    consolidation_order_ids: [oS.id],
  })
  const cP = await api(`/tms/orders/${oP.id}`, 'PATCH', { status: 'CANCELLED' })
  const vPDb = (await restAll('TmsVehicleSlot', `select=slot_id,status,driver_name,consolidation_group_id,is_consolidation_primary&id=eq.${oP.vehicle_slots[0].id}`))[0]
  const vSDb = (await restAll('TmsVehicleSlot', `select=slot_id,status,consolidation_group_id,is_consolidation_primary&id=eq.${oS.vehicle_slots[0].id}`))[0]
  console.log('[3] Cancel consolidated primary:', { bkConsol: bkConsol.s, cP: cP.s, vPDb, vSDb })
  check('[3] Huỷ lệnh chính đang gom xe ⇒ tách nhóm gom + xoá driver_name trên lệnh huỷ + lệnh phụ không bị mồ côi nhóm',
    vPDb?.consolidation_group_id === null && vPDb?.driver_name === null && vSDb?.consolidation_group_id === null,
    `primary=${JSON.stringify(vPDb)} secondary=${JSON.stringify(vSDb)}`)

  // ── [4] updateGateRegistration: xoá trắng license_plate trên lượt cổng đang nối lệnh ──
  const oG = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'OUTBOUND', warehouse_type: 'FG01', vehicle_type: `${T} xe` })).j?.data
  await api(`/tms/vehicle-slots/${oG.vehicle_slots[0].id}`, 'PATCH', { slot_id: sl.id, license_plate: `${T}777` })
  const g = (await api('/tms/gate-registrations', 'POST', {
    date: D1, warehouse_id: WH, license_plate: `${T}777`, direction: 'OUTBOUND',
    warehouse_type: 'FG01', vehicle_type: `${T} xe`, company_id: CO, driver_name: T,
  })).j?.data
  const clearPlate = await api(`/tms/gate-registrations/${g.id}`, 'PATCH', { license_plate: '' })
  const gAfter = (await restAll('gate_registrations', `select=license_plate,tms_order_id,tms_vehicle_slot_id&id=eq.${g.id}`))[0]
  const oGAfter = (await restAll('TmsOrder', `select=export_status&id=eq.${oG.id}`))[0]
  console.log('[4] Clear gate plate:', { clearPlate: clearPlate.s, gAfter, oGAfter })
  check('[4] Sửa biển số lượt cổng về rỗng ⇒ phải gỡ nối tms_order_id hoặc từ chối 400',
    clearPlate.s >= 400 || gAfter?.tms_order_id === null,
    `http=${clearPlate.s} gate=${JSON.stringify(gAfter)} order=${JSON.stringify(oGAfter)}`)
} finally {
  await cleanup()
  const left = (await restAll('gate_registrations', `select=id&warehouse_id=eq.${WH}`)).length
    + (await restAll('TmsOrder', `select=id&warehouse_id=eq.${WH}`)).length
    + (await restAll('Warehouse', `select=id&id=eq.${WH}`)).length
  check('[99] Dọn 0 sót', left === 0, `còn ${left}`)
}
finish('t1-cancel-booking-report')
