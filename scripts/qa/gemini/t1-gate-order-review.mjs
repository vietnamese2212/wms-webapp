// Kiểm lại nhóm 1 (commit 25f7b5b3) — Cổng xe · Lệnh vận chuyển · Báo cáo nhập · Chuỗi tình trạng xe
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, FIX, restAll, restWrite, resolveFixtures } from '../lib.mjs'

console.log('── T1 · KIỂM LẠI NHÓM 1 (CỔNG · LỆNH VC · BÁO CÁO NHẬP · TRIP FLOW) ──')
await login()
await resolveFixtures()
const T = 'GEM1', now = () => new Date().toISOString()
const WH = '91000000-0000-4000-8000-000000000001', WN = '91000000-0000-4000-8000-000000000002'
const VN = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const TODAY = VN(), D1 = VN(14)
const bcrypt = await import('../../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)

async function cleanup() {
  await restWrite('GroupDeliveryOrder', 'PATCH', `group_code=like.${T}*`, { gate_registration_id: null }).catch(() => {})
  await restWrite('gate_registrations', 'DELETE', `license_plate=like.${T}*`)
  for (const i of await restAll('ProductionImport', `select=id&warehouse_id=in.(${WH},${WN})`)) await restWrite('ProductionImport', 'DELETE', `id=eq.${i.id}`)
  for (const o of await restAll('TmsOrder', `select=id&warehouse_id=in.(${WH},${WN})`)) {
    await restWrite('inbound_plan_lines', 'DELETE', `tms_order_id=eq.${o.id}`)
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`)
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`)
  }
  await restWrite('GroupDeliveryOrder', 'DELETE', `group_code=like.${T}*`)
  await restWrite('DeliverySlot', 'DELETE', `warehouse_id=in.(${WH},${WN})`)
  await restWrite('SlotTemplate', 'DELETE', `warehouse_id=in.(${WH},${WN})`)
  await restWrite('VehicleType', 'DELETE', `code=like.${T}*`)
  await restWrite('TransportCompany', 'DELETE', `code=like.${T}*`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`)
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`)
  }
  await restWrite('JobTitle', 'DELETE', `name=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `id=in.(${WH},${WN})`)
}

let userN = 0
async function mkUser(perms, wh, cats = []) {
  const jid = randomUUID(), eid = randomUUID(), pw = 'Gem1' + randomUUID().slice(0, 10) + '!'
  const tag = `${T}U${++userN}`, email = `${tag.toLowerCase()}-${randomUUID().slice(0, 6)}@test.local`
  await restWrite('JobTitle', 'POST', null, { id: jid, name: tag, updated_at: now(), module_permissions: perms })
  await restWrite('Employee', 'POST', null, {
    id: eid, employee_code: tag, name: tag, email, password: await bcrypt.hash(pw, 10),
    is_active: true, job_title_id: jid, warehouse_id: wh, warehouse_scope: 'ASSIGNED',
    allowed_categories: cats, updated_at: now(),
  })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: wh })
  const tk = (await (await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }),
  })).json().catch(() => null))?.data?.token
  return async (p, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${p}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { s: r.status, j: await r.json().catch(() => null) }
  }
}

const gate = async (plate, x = {}) => (await api('/tms/gate-registrations', 'POST', { date: TODAY, warehouse_id: WH, license_plate: plate, direction: 'OUTBOUND', driver_name: T, ...x })).j?.data
const act = (id, a, body = {}) => api(`/tms/gate-registrations/${id}/${a}`, 'PATCH', body)

await cleanup()
try {
  for (const [id, code] of [[WH, `${T}W`], [WN, `${T}N`]]) {
    await restWrite('Warehouse', 'POST', null, { id, code, name: `${code} kho test`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now() })
  }
  const VT = randomUUID(), CO = randomUUID()
  await restWrite('VehicleType', 'POST', null, { id: VT, code: `${T}VT`, name: `${T} xe`, is_active: true, updated_at: now() })
  await restWrite('TransportCompany', 'POST', null, { id: CO, code: `${T}CO`, name: `${T} ĐVVT`, is_active: true, updated_at: now() })

  // ── [A] listGateRegistrations: double .or() khi có cả scopeCats và filter warehouse_type ──
  const gMix = await gate(`${T}001`, { warehouse_type: 'FG01+PM01' })
  const gPm  = await gate(`${T}002`, { warehouse_type: 'PM01' })
  const gFg  = await gate(`${T}003`, { warehouse_type: 'FG01' })
  const uFg = await mkUser({ gate_registration: ['view'] }, WH, ['FG01'])

  const flatPm = await uFg(`/tms/gate-registrations?date=${TODAY}&warehouse_id=${WH}&warehouse_type=PM01`)
  const treePm = await uFg(`/tms/gate-registrations/tree?date=${TODAY}&warehouse_id=${WH}&warehouse_type=PM01`)
  const lvPm   = await uFg(`/tms/gate-registrations/leaves?date=${TODAY}&warehouse_id=${WH}&warehouse_type=PM01`)
  const flatPmIds = (flatPm.j?.data ?? []).map(r => `${r.license_plate}:${r.warehouse_type}`)
  const lvPmIds   = (lvPm.j?.data?.rows ?? []).map(r => `${r.license_plate}:${r.warehouse_type}`)
  console.log('[A] uFg filter PM01:', { flatPm: flatPmIds, treeTotal: treePm.j?.data?.totals?.total, lvPm: lvPmIds })
  check('[A1] uFg (chỉ FG01) lọc GET /gate-registrations?warehouse_type=PM01 không được thấy xe thuần PM01',
    !(flatPm.j?.data ?? []).some(r => r.id === gPm.id),
    `flat trả về: ${flatPmIds.join(', ')} (tree=${treePm.j?.data?.totals?.total}, leaves=${lvPmIds.join(', ')})`)

  // ── [B] TmsOrder.export_status khi 1 lệnh có 2 lượt cổng (Gate 1 COMPLETED, Gate 2 IN → entry / revert-entry / revert-exit) ──
  const sl1 = (await restWrite('DeliverySlot', 'POST', null, {
    id: randomUUID(), warehouse_id: WH, vehicle_type_id: VT, cargo_type: 'ALL',
    date: D1, time_from: '08:00', time_to: '09:00', max_vehicles: 5, booked_count: 0, status: 'OPEN', created_at: now(), updated_at: now(),
  }))[0]
  const sl2 = (await restWrite('DeliverySlot', 'POST', null, {
    id: randomUUID(), warehouse_id: WH, vehicle_type_id: VT, cargo_type: 'ALL',
    date: D1, time_from: '09:00', time_to: '10:00', max_vehicles: 5, booked_count: 0, status: 'OPEN', created_at: now(), updated_at: now(),
  }))[0]
  const oMulti = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'OUTBOUND', warehouse_type: 'FG01', vehicle_type: `${T} xe` })).j?.data
  const vs1 = oMulti.vehicle_slots[0]
  const vs2 = (await api(`/tms/orders/${oMulti.id}/vehicle-slots`, 'POST', {})).j?.data
  await api(`/tms/vehicle-slots/${vs1.id}`, 'PATCH', { slot_id: sl1.id, license_plate: `${T}101` })
  await api(`/tms/vehicle-slots/${vs2.id}`, 'PATCH', { slot_id: sl2.id, license_plate: `${T}102` })
  const g1 = await gate(`${T}101`, { date: D1, warehouse_type: 'FG01', vehicle_type: `${T} xe`, company_id: CO })
  const g2 = await gate(`${T}102`, { date: D1, warehouse_type: 'FG01', vehicle_type: `${T} xe`, company_id: CO })
  await act(g1.id, 'entry')
  await act(g1.id, 'exit')
  const stAfterG1Exit = (await restAll('TmsOrder', `select=export_status&id=eq.${oMulti.id}`))[0]?.export_status
  await act(g2.id, 'entry')
  const stAfterG2Entry = (await restAll('TmsOrder', `select=export_status&id=eq.${oMulti.id}`))[0]?.export_status
  await act(g2.id, 'revert-entry')
  const stAfterG2RevEntry = (await restAll('TmsOrder', `select=export_status&id=eq.${oMulti.id}`))[0]?.export_status
  console.log('[B] 2 gates export_status:', { stAfterG1Exit, stAfterG2Entry, stAfterG2RevEntry })
  check('[B1] Lệnh có 2 lượt cổng: Gate 1 đã ra (Đã xuất), Gate 2 vào rồi huỷ vào ⇒ export_status vẫn phải giữ "Đã xuất"',
    stAfterG1Exit === 'Đã xuất' && stAfterG2Entry === 'Đã xuất' && stAfterG2RevEntry === 'Đã xuất',
    `sau G1 ra=${stAfterG1Exit}, sau G2 vào=${stAfterG2Entry}, sau G2 huỷ vào=${stAfterG2RevEntry}`)

  // ── [C] Huỷ lệnh (PATCH /orders/:id status=CANCELLED): kiểm driver_name, inbound_plan_lines, báo cáo nhập ──
  const mat = (await restAll('Material', 'select=id,material_code&is_active=eq.true&limit=1'))[0]
  const oCan = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'INBOUND', warehouse_type: null, vehicle_type: `${T} xe` })).j?.data
  const vCan = oCan.vehicle_slots[0]
  await api(`/tms/vehicle-slots/${vCan.id}`, 'PATCH', { slot_id: sl1.id, license_plate: `${T}201`, driver_name: 'Tài Xế Huỷ', driver_phone: '0901112222' })
  await restWrite('inbound_plan_lines', 'POST', null, {
    id: randomUUID(), date: D1, warehouse_id: WH, ncc_id: CO, material_id: mat.id,
    planned_boxes: 77, tms_order_id: oCan.id, status: 'PENDING', created_at: now(), updated_at: now(),
  })
  const canRes = await api(`/tms/orders/${oCan.id}`, 'PATCH', { status: 'CANCELLED' })
  const vCanAfter = (await restAll('TmsVehicleSlot', `select=slot_id,status,license_plate,driver_name,driver_phone&id=eq.${vCan.id}`))[0]
  const plCanAfter = (await restAll('inbound_plan_lines', `select=status,planned_boxes&tms_order_id=eq.${oCan.id}`))[0]
  const rptCan = await api(`/tms/reports/inbound?date_from=${D1}&date_to=${D1}&warehouse_id=${WH}`)
  const rptRow = (rptCan.j?.data ?? []).find(r => r.material_code === mat.material_code && r.planned_boxes === 77)
  console.log('[C] Cancel order:', { status: canRes.s, vCanAfter, plCanAfter, inReport: !!rptRow })
  check('[C1] Huỷ lệnh nhập đang giữ khung ⇒ xoá sạch driver_name/driver_phone (giống nút Trả lại)',
    canRes.s === 200 && vCanAfter?.slot_id === null && vCanAfter?.driver_name === null && vCanAfter?.driver_phone === null,
    `vslot=${JSON.stringify(vCanAfter)}`)
  check('[C2] Huỷ lệnh nhập ⇒ inbound_plan_lines cũng huỷ / không còn hiện trong Báo cáo nhập',
    plCanAfter?.status === 'CANCELLED' && !rptRow,
    `plan_line=${JSON.stringify(plCanAfter)} inReport=${!!rptRow}`)

  // ── [D] Đua C8: PATCH /orders/:id (đổi kho) đua với PATCH /vehicle-slots/:id (đặt khung ở kho cũ) ──
  let raceHitWh = 0, raceHitCancel = 0
  for (let i = 0; i < 4; i++) {
    const oR = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'OUTBOUND', warehouse_type: 'FG01', vehicle_type: `${T} xe` })).j?.data
    const vR = oR.vehicle_slots[0]
    const [rBook, rWh] = await Promise.all([
      api(`/tms/vehicle-slots/${vR.id}`, 'PATCH', { slot_id: sl1.id, license_plate: `${T}30${i}` }),
      api(`/tms/orders/${oR.id}`, 'PATCH', { warehouse_id: WN }),
    ])
    const oDb = (await restAll('TmsOrder', `select=warehouse_id&id=eq.${oR.id}`))[0]
    const vDb = (await restAll('TmsVehicleSlot', `select=slot_id,status&id=eq.${vR.id}`))[0]
    if (oDb?.warehouse_id === WN && vDb?.slot_id === sl1.id) {
      raceHitWh++
      console.log(`[D-wh #${i}] RACE HIT! book=${rBook.s} chWh=${rWh.s} order.wh=${oDb.warehouse_id} vslot.slot=${vDb.slot_id}`)
    }
  }
  for (let i = 0; i < 4; i++) {
    const oR = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'OUTBOUND', warehouse_type: 'FG01', vehicle_type: `${T} xe` })).j?.data
    const vR = oR.vehicle_slots[0]
    const [rBook, rCan] = await Promise.all([
      api(`/tms/vehicle-slots/${vR.id}`, 'PATCH', { slot_id: sl2.id, license_plate: `${T}40${i}` }),
      api(`/tms/orders/${oR.id}`, 'PATCH', { status: 'CANCELLED' }),
    ])
    const oDb = (await restAll('TmsOrder', `select=status&id=eq.${oR.id}`))[0]
    const vDb = (await restAll('TmsVehicleSlot', `select=slot_id,status&id=eq.${vR.id}`))[0]
    if (oDb?.status === 'CANCELLED' && vDb?.slot_id === sl2.id) {
      raceHitCancel++
      console.log(`[D-can #${i}] RACE HIT! book=${rBook.s} cancel=${rCan.s} order.st=${oDb.status} vslot.slot=${vDb.slot_id}`)
    }
  }
  check('[D1] Đua đổi kho lệnh vs đặt khung ở kho cũ ⇒ không để lệnh ở kho mới mà giữ khung kho cũ', raceHitWh === 0, `dính ${raceHitWh}/4 lần`)
  check('[D2] Đua huỷ lệnh vs đặt khung ⇒ không để lệnh CANCELLED mà vẫn giữ slot_id', raceHitCancel === 0, `dính ${raceHitCancel}/4 lần`)

  // ── [E] deleteVehicleSlot trên dòng xe đang BOOKED ⇒ kiểm booked_count ──
  const sl3 = (await restWrite('DeliverySlot', 'POST', null, {
    id: randomUUID(), warehouse_id: WH, vehicle_type_id: VT, cargo_type: 'ALL',
    date: D1, time_from: '10:00', time_to: '11:00', max_vehicles: 5, booked_count: 0, status: 'OPEN', created_at: now(), updated_at: now(),
  }))[0]
  const oDelV = (await api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO, direction: 'OUTBOUND', warehouse_type: 'FG01' })).j?.data
  const vDel2 = (await api(`/tms/orders/${oDelV.id}/vehicle-slots`, 'POST', {})).j?.data
  await api(`/tms/vehicle-slots/${vDel2.id}`, 'PATCH', { slot_id: sl3.id, license_plate: `${T}501` })
  const bcBefore = (await restAll('DeliverySlot', `select=booked_count&id=eq.${sl3.id}`))[0]?.booked_count
  const delVRes = await api(`/tms/vehicle-slots/${vDel2.id}`, 'DELETE')
  const bcAfter = (await restAll('DeliverySlot', `select=booked_count&id=eq.${sl3.id}`))[0]?.booked_count
  check('[E1] Xoá dòng xe đang BOOKED qua tms_vehicle_slot_delete ⇒ booked_count giảm về 0', delVRes.s === 200 && bcBefore === 1 && bcAfter === 0, `del=${delVRes.s} before=${bcBefore} after=${bcAfter}`)

  // ── [F] TripFlow khi hỏi bằng order_code của lệnh chuyển kho ──
  const gcT = `${T}_X_010101_2`
  const [gT] = await restWrite('GroupDeliveryOrder', 'POST', null, { id: randomUUID(), group_code: gcT, warehouse_id: WH, delivery_date: TODAY, planned_date: TODAY, status: 'COMPLETED', created_at: now(), updated_at: now() })
  await restWrite('TmsOrder', 'POST', null, { id: randomUUID(), order_code: `${T}TRF`, date: TODAY, warehouse_id: WH, destination_warehouse_id: WN, transfer_gdo_id: gT.id, source_type: 'TRANSFER', direction: 'INBOUND', status: 'PENDING', created_at: now(), updated_at: now() })
  const uN = await mkUser({ tms_plan: ['view'] }, WN)
  const fByGdo = await uN(`/tms/trip-flow?codes=${gcT}`)
  const fByTrf = await uN(`/tms/trip-flow?codes=${T}TRF`)
  console.log('[F] TripFlow uN:', { byGdo: fByGdo.j?.data?.flows?.length, byTrf: fByTrf.j?.data?.flows?.length })
  check('[F1] Người kho nhận hỏi chuỗi tình trạng theo Số xe của chuyến (đúng cách màn hình gọi)', (fByGdo.j?.data?.flows?.length ?? 0) === 1, `byGdo=${fByGdo.j?.data?.flows?.length} byTrf=${fByTrf.j?.data?.flows?.length}`)
} finally {
  await cleanup()
  const left = (await restAll('gate_registrations', `select=id&license_plate=like.${T}*`)).length
    + (await restAll('TmsOrder', `select=id&warehouse_id=in.(${WH},${WN})`)).length
    + (await restAll('Warehouse', `select=id&id=in.(${WH},${WN})`)).length
  check('[99] Dọn 0 sót', left === 0, `còn ${left}`)
}
finish('t1-gate-order-review')
