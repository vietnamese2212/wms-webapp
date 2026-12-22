// GÓI 69 — CỬA PHỤ CỦA TMS / CÂN / CƯỚC (rà Gemini nhóm 5, 14/12 — docs/plans/gemini-test-2026-12-14/g5.md):
// [1] G5-01: gắn phiếu cân — không gắn chéo kho, không gỡ phiếu đang gắn chuyến kho khác, hai chuyến không cùng gắn một phiếu
// [2] TMS-07: tài khoản ĐVVT không đọc / đổi ngày / chốt "Đã giao" lệnh của hãng khác (hoặc lệnh chưa gán hãng không phải chuyển kho)
// [3] TMS-08: nhận hàng chuyển kho chỉ người của kho nhận; lỗi sau khi chiếm không để chuyến kẹt "Đang nhận"; phiếu đã huỷ không chặn tạo lại
// [4] TMS-06: cước thực xuất theo số đã quét từng dòng (dòng quét 0 không tính), phường thiếu cước được ghi ra
// Tag QA69, dọn 0 sót.
import { randomUUID } from 'node:crypto'
import { login, api, check, finish, BASE, FIX, resolveFixtures, restAll, restWrite } from './lib.mjs'

console.log('── GÓI 69 · CỬA PHỤ TMS / CÂN / CƯỚC ──')
await login()
await resolveFixtures()
const TAG = `QA69_${Math.floor(Math.random() * 1e5)}`
const now = () => new Date().toISOString()
const [DAY, DAY2] = [31, 32].map(n => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10))
const bcrypt = (await import('../../backend/node_modules/bcrypt/bcrypt.js')).default
const pw = 'Qa69#' + randomUUID().slice(0, 8)
const made = { jt: [], emp: [], gdo: [], do: [], item: [], ord: [], slot: [], tk: [], line: [], vm: [], tar: [], sur: [], erp: [] }
async function mkUser(code, perms, o) {
  const jt = randomUUID(), emp = randomUUID(), email = `${TAG.toLowerCase()}_${code}@test.local`
  await restWrite('JobTitle', 'POST', '', [{ id: jt, name: `${TAG} ${code}`, updated_at: now(), module_permissions: perms }])
  await restWrite('Employee', 'POST', '', [{ id: emp, employee_code: `${TAG}_${code}`, name: `${TAG} ${code}`, email, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt, updated_at: now(), ...o }])
  if (o.warehouse_id) await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: emp, warehouse_id: o.warehouse_id }])
  made.jt.push(jt); made.emp.push(emp)
  const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) })
  const tk = (await lr.json().catch(() => null))?.data?.token
  return async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` }, body: body ? JSON.stringify(body) : undefined })
    return { s: r.status, j: await r.json().catch(() => null) }
  }
}

try {
  const whs = await restAll('Warehouse', 'select=id,code&is_active=eq.true&parent_warehouse_id=is.null&limit=2')
  const whA = whs[0], whB = whs[1]

  // ── [1] G5-01 phiếu cân ──
  {
    const gA = randomUUID(), gB = randomUUID(), tkCross = randomUUID(), tkNull = randomUUID(), tkRace = randomUUID()
    made.gdo.push(gA, gB); made.tk.push(tkCross, tkNull, tkRace)
    await restWrite('GroupDeliveryOrder', 'POST', '', [
      { id: gA, group_code: `${TAG}_GA`, warehouse_id: whA.id, planned_date: DAY, delivery_date: DAY, status: 'IN_PROGRESS', updated_at: now() },
      { id: gB, group_code: `${TAG}_GB`, warehouse_id: whB.id, planned_date: DAY, delivery_date: DAY, status: 'IN_PROGRESS', updated_at: now() }])
    await restWrite('WeighTicket', 'POST', '', [
      { id: tkCross, station_code: `${TAG}_ST`, source_id: 1, warehouse_id: whA.id, gdo_id: null, license_plate: 'QA69A1', updated_at: now() },
      { id: tkNull, station_code: `${TAG}_ST`, source_id: 2, warehouse_id: null, gdo_id: gB, license_plate: 'QA69A2', updated_at: now() },
      { id: tkRace, station_code: `${TAG}_ST`, source_id: 3, warehouse_id: null, gdo_id: null, license_plate: 'QA69A3', updated_at: now() }])
    const a = await api(`/wms/weigh-tickets/${tkCross}/match`, 'PATCH', { gdo_id: gB })
    const [ta] = await restAll('WeighTicket', `select=gdo_id&id=eq.${tkCross}`)
    check('[1a] Gắn phiếu cân kho A vào chuyến kho B ⇒ 422, phiếu không gắn (cũ: 200)', a.s === 422 && !ta?.gdo_id, `http=${a.s}`)
    const asA = await mkUser('CAN', { weigh_station: ['view', 'match'] }, { warehouse_id: whA.id, warehouse_scope: 'ASSIGNED' })
    const b = await asA(`/wms/weigh-tickets/${tkNull}/match`, 'PATCH', { gdo_id: null })
    const [tb] = await restAll('WeighTicket', `select=gdo_id&id=eq.${tkNull}`)
    check('[1b] Người kho A gỡ phiếu (không mang kho) đang gắn chuyến kho B ⇒ 403, phiếu vẫn gắn (cũ: 200 gỡ được)', b.s === 403 && tb?.gdo_id === gB, `http=${b.s}`)
    const rs = await Promise.all([gA, gB, gA, gB, gA, gB, gA, gB].map(g => api(`/wms/weigh-tickets/${tkRace}/match`, 'PATCH', { gdo_id: g }).then(r => ({ g, s: r.s }))))
    const okA = rs.filter(x => x.g === gA && x.s === 200).length, okB = rs.filter(x => x.g === gB && x.s === 200).length
    check('[1c] 8 lượt gắn cùng một phiếu cho hai chuyến song song ⇒ chỉ MỘT chuyến được 200 (cũ: cả hai)', (okA === 0) !== (okB === 0) && rs.every(x => [200, 409].includes(x.s)),
      `A=${okA} B=${okB} [${rs.map(x => x.s).join(',')}]`)
  }

  // ── [2] TMS-07 ĐVVT ──
  {
    const whId = FIX.WH_QR.id
    const cos = await restAll('TransportCompany', 'select=id,code&is_active=eq.true&limit=2')
    const [mat] = await restAll('Material', 'select=id,material_code&limit=1')
    const ordB1 = randomUUID(), ordB2 = randomUUID(), ordNull = randomUUID(), lineB1 = randomUUID(), gNull = randomUUID(), slotNull = randomUUID()
    made.ord.push(ordB1, ordB2, ordNull); made.line.push(lineB1); made.gdo.push(gNull); made.slot.push(slotNull)
    await restWrite('TmsOrder', 'POST', '', [
      { id: ordB1, order_code: `${TAG}_B1`, date: DAY, warehouse_id: whId, direction: 'INBOUND', status: 'PENDING', ncc_id: cos[1].id, updated_at: now() },
      { id: ordB2, order_code: `${TAG}_B2`, date: DAY, warehouse_id: whId, direction: 'INBOUND', status: 'PENDING', ncc_id: cos[1].id, updated_at: now() },
      { id: ordNull, order_code: `${TAG}_NULL`, date: DAY, warehouse_id: whId, direction: 'OUTBOUND', status: 'PENDING', ncc_id: null, updated_at: now() }])
    await restWrite('inbound_plan_lines', 'POST', '', [{ id: lineB1, date: DAY, warehouse_id: whId, ncc_id: cos[1].id, material_id: mat.id, planned_boxes: 100, tms_order_id: ordB1, status: 'OPEN', updated_at: now() }])
    await restWrite('GroupDeliveryOrder', 'POST', '', [{ id: gNull, group_code: `${TAG}_NULL`, warehouse_id: whId, planned_date: DAY, delivery_date: DAY, status: 'COMPLETED', updated_at: now() }])
    await restWrite('TmsVehicleSlot', 'POST', '', [{ id: slotNull, order_id: ordNull, status: 'BOOKED', license_plate: 'QA69B1', updated_at: now() }])
    const asCo = await mkUser('DVVT', { tms_plan: ['view', 'change_date', 'confirm_delivery'] }, { warehouse_id: whId, warehouse_scope: 'ASSIGNED', ncc_id: cos[0].id })
    const c = await asCo(`/tms/orders/consolidatable?order_id=${ordB1}`)
    check('[2a] Lệnh gộp được của lệnh hãng khác ⇒ rỗng (cũ: lộ lệnh hãng B)', c.s === 200 && (c.j?.data?.length ?? 0) === 0, `http=${c.s} n=${c.j?.data?.length}`)
    const m = await asCo('/tms/orders/material-summary', 'POST', { order_ids: [ordB1] })
    check('[2b] Tổng hợp hàng lệnh hãng khác ⇒ rỗng (cũ: lộ)', m.s === 200 && (m.j?.data?.length ?? 0) === 0, `http=${m.s} n=${m.j?.data?.length}`)
    const d = await asCo('/tms/orders/bulk-date', 'PATCH', { ids: [ordB1], date: DAY2 })
    const [oB] = await restAll('TmsOrder', `select=date&id=eq.${ordB1}`)
    check('[2c] Đổi ngày lệnh hãng khác ⇒ 403, ngày giữ nguyên (cũ: 200 đổi ngày)', d.s === 403 && oB?.date === DAY, `http=${d.s} ngày=${oB?.date}`)
    const e = await asCo(`/tms/vehicle-slots/${slotNull}/delivered`, 'POST', { note: TAG })
    const [sN] = await restAll('TmsVehicleSlot', `select=delivered_at&id=eq.${slotNull}`)
    check('[2d] "Đã giao" lệnh chưa gán hãng (không phải chuyển kho) ⇒ 403 (cũ: 200 chốt được)', e.s === 403 && !sN?.delivered_at, `http=${e.s}`)
  }

  // ── [3] TMS-08 nhận hàng chuyển kho ──
  {
    const [mat] = await restAll('Material', 'select=id,material_code&limit=1')
    const g1 = randomUUID(), g2 = randomUUID(), do1 = randomUUID(), it1 = randomUUID(), o1 = randomUUID(), o2 = randomUUID(), s1 = randomUUID(), s2 = randomUUID()
    made.gdo.push(g1, g2); made.do.push(do1); made.item.push(it1); made.ord.push(o1, o2); made.slot.push(s1, s2)
    await restWrite('GroupDeliveryOrder', 'POST', '', [
      { id: g1, group_code: `${TAG}_T1`, warehouse_id: whA.id, planned_date: DAY, delivery_date: DAY, status: 'COMPLETED', transfer_status: 'IN_TRANSIT', updated_at: now() },
      { id: g2, group_code: `${TAG}_T2`, warehouse_id: whA.id, planned_date: DAY, delivery_date: DAY, status: 'COMPLETED', transfer_status: 'IN_TRANSIT', updated_at: now() }])
    await restWrite('OutboundDelivery', 'POST', '', [{ id: do1, gdo_id: g1, delivery_code: `${TAG}_DO1`, updated_at: now() }])
    await restWrite('OutboundItem', 'POST', '', [{ id: it1, do_id: do1, material_id: mat.id, material_code_raw: mat.material_code, cartons_ordered: 10, cartons_scanned: 10, updated_at: now() }])
    await restWrite('TmsOrder', 'POST', '', [
      { id: o1, order_code: `${TAG}_O1`, date: DAY, warehouse_id: whA.id, destination_warehouse_id: whB.id, transfer_gdo_id: g1, source_type: 'TRANSFER', direction: 'OUTBOUND', status: 'PENDING', eta: now(), updated_at: now() },
      { id: o2, order_code: `${TAG}_O2`, date: DAY, warehouse_id: whA.id, destination_warehouse_id: whB.id, transfer_gdo_id: g2, source_type: 'TRANSFER', direction: 'OUTBOUND', status: 'PENDING', eta: now(), updated_at: now() }])
    await restWrite('TmsVehicleSlot', 'POST', '', [
      { id: s1, order_id: o1, status: 'BOOKED', license_plate: 'QA69C1', driver_phone: '0901234567', updated_at: now() },
      { id: s2, order_id: o2, status: 'BOOKED', license_plate: 'QA69C2', driver_phone: '0901234567', updated_at: now() }])
    const asSrc = await mkUser('XUAT', { tms_plan: ['view', 'confirm_receipt'] }, { warehouse_id: whA.id, warehouse_scope: 'ASSIGNED' })
    const a = await asSrc(`/tms/orders/${o1}/confirm-receipt`, 'POST')
    const imps0 = await restAll('ProductionImport', `select=id&tms_order_id=eq.${o1}`)
    const [g1a] = await restAll('GroupDeliveryOrder', `select=transfer_status&id=eq.${g1}`)
    check('[3a] Người chỉ thuộc kho XUẤT bấm nhận hàng hộ kho nhận ⇒ 403, không tạo phiếu (cũ: 200 tạo phiếu ở kho nhận)',
      a.s === 403 && imps0.length === 0 && g1a?.transfer_status === 'IN_TRANSIT', `http=${a.s} phiếu=${imps0.length} tt=${g1a?.transfer_status}`)
    const b = await api(`/tms/orders/${o2}/confirm-receipt`, 'POST')
    const [g2a] = await restAll('GroupDeliveryOrder', `select=transfer_status&id=eq.${g2}`)
    check('[3b] Nhận chuyến không có đơn ⇒ 400 và chuyến về lại "Đang giao" (cũ: kẹt "Đang nhận")', b.s === 400 && g2a?.transfer_status === 'IN_TRANSIT', `http=${b.s} tt=${g2a?.transfer_status}`)
    const c = await api(`/tms/orders/${o1}/confirm-receipt`, 'POST')
    const imps = await restAll('ProductionImport', `select=id&tms_order_id=eq.${o1}`)
    if (imps[0]) await restWrite('ProductionImport', 'PATCH', `id=eq.${imps[0].id}`, { status: 'CANCELLED', updated_at: now() })
    const d = await api(`/tms/orders/${o1}/create-one-inbound`, 'POST', { material_id: mat.id })
    check('[3c] Huỷ phiếu nhận rồi tạo lại phiếu cho mã ⇒ được (cũ: 409 vì phiếu đã huỷ vẫn tính trùng)', c.s === 200 && imps.length === 1 && [200, 201].includes(d.s),
      `nhận=${c.s} phiếu=${imps.length} tạo lại=${d.s} ${d.j?.error?.message ?? ''}`)
  }

  // ── [4] TMS-06 cước thực xuất ──
  {
    const whId = FIX.WH_QR.id
    const [co] = await restAll('TransportCompany', 'select=id,code&is_active=eq.true&limit=1')
    const [mat] = await restAll('Material', 'select=id,material_code,cartons_per_pallet&cartons_per_pallet=gt.0&limit=1')
    const cpp = Number(mat.cartons_per_pallet)
    const vm = randomUUID(), g = randomUUID(), d1 = randomUUID(), d2 = randomUUID(), i1 = randomUUID(), i2 = randomUUID(), tar = randomUUID()
    made.vm.push(vm); made.gdo.push(g); made.do.push(d1, d2); made.item.push(i1, i2); made.tar.push(tar)
    const WA = `${TAG}_WA`, WB = `${TAG}_WB`
    await restWrite('vehicle_model', 'POST', '', [{ id: vm, sap_code: `${TAG}_VM`, name: `${TAG} xe`, tariff_unit: 'PER_PALLET', capacity_mode: 'PALLET', max_pallets: 10, is_active: true, updated_at: now() }])
    await restWrite('freight_tariff', 'POST', '', [{ id: tar, from_warehouse_id: whId, transport_company_id: co.id, vehicle_model_id: vm, ward_code: WA, price: 1_000_000, distance_km: 50, effective_from: '2026-01-01', effective_to: null, is_active: true, updated_at: now() }])
    await restWrite('GroupDeliveryOrder', 'POST', '', [{ id: g, group_code: `${TAG}_FR`, warehouse_id: whId, dvvt: co.code, vehicle_model_id: vm, planned_date: DAY, delivery_date: DAY, status: 'COMPLETED', shipto_party: `${TAG}S1`, updated_at: now() }])
    await restWrite('OutboundDelivery', 'POST', '', [{ id: d1, gdo_id: g, delivery_code: `${TAG}_FD1`, updated_at: now() }, { id: d2, gdo_id: g, delivery_code: `${TAG}_FD2`, updated_at: now() }])
    await restWrite('erp_outbound_orders', 'POST', '', [
      { id: randomUUID(), od_number: `${TAG}_FD1`, od_item: '10', material_code: mat.material_code, qty_base: cpp, ship_to_code: `${TAG}S1`, ward_code: WA, sync_status: 'ACTIVE', updated_at: now() },
      { id: randomUUID(), od_number: `${TAG}_FD2`, od_item: '10', material_code: mat.material_code, qty_base: cpp, ship_to_code: `${TAG}S2`, ward_code: WB, sync_status: 'ACTIVE', updated_at: now() }])
    await restWrite('OutboundItem', 'POST', '', [
      { id: i1, do_id: d1, material_id: mat.id, material_code_raw: mat.material_code, cartons_ordered: cpp, cartons_scanned: cpp, updated_at: now() },
      { id: i2, do_id: d2, material_id: mat.id, material_code_raw: mat.material_code, cartons_ordered: 10 * cpp, cartons_scanned: 0, updated_at: now() }])   // dòng KHÔNG đi, kế hoạch lớn
    const r = await api('/tms/freight/recompute', 'POST', { warehouse_id: whId, date_from: DAY, date_to: DAY })
    const [gr] = await restAll('GroupDeliveryOrder', `select=freight_detail&id=eq.${g}`)
    const dt = gr?.freight_detail ?? {}
    // Oracle tuyến tính: tải tỷ lệ với số thùng. Đúng luật ⇒ nhân đôi số ĐÃ QUÉT của dòng 1 thì tải nhân đôi (p2/p1 = 2).
    // Bản cũ cộng thêm 10 × cpp của dòng quét 0 vào cả hai lần ⇒ p2/p1 = 12/11.
    await restWrite('OutboundItem', 'PATCH', `id=eq.${i1}`, { cartons_ordered: 2 * cpp, cartons_scanned: 2 * cpp, updated_at: now() })
    await api('/tms/freight/recompute', 'POST', { warehouse_id: whId, date_from: DAY, date_to: DAY })
    const [gr2] = await restAll('GroupDeliveryOrder', `select=freight_detail&id=eq.${g}`)
    const p1 = Number(dt.pallets), p2 = Number(gr2?.freight_detail?.pallets)
    check('[4a] Cước thực xuất: dòng quét 0 không góp tải (nhân đôi số quét dòng 1 ⇒ tải nhân đôi; cũ: 12/11)',
      r.s === 200 && dt.basis === 'ACTUAL' && p1 > 0 && Math.abs(p2 / p1 - 2) < 0.02, `http=${r.s} basis=${dt.basis} p1=${p1} p2=${p2} tỷ lệ=${(p2 / p1).toFixed(3)}`)
    check('[4b] Phường thiếu cước được ghi ở missing_wards (cũ: im lặng)', (dt.missing_wards ?? []).includes(WB), `missing=${JSON.stringify(dt.missing_wards ?? null)}`)
  }
} finally {
  for (const tbl of ['outbound_events']) await restWrite(tbl, 'DELETE', `group_code=like.${TAG}*`).catch(() => {})
  await restWrite('WeighTicket', 'DELETE', `station_code=eq.${TAG}_ST`).catch(() => {})
  if (made.ord.length) await restWrite('ProductionImport', 'DELETE', `tms_order_id=in.(${made.ord.join(',')})`).catch(() => {})
  for (const id of made.slot) await restWrite('TmsVehicleSlot', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of made.line) await restWrite('inbound_plan_lines', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of made.ord) await restWrite('TmsOrder', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of made.item) await restWrite('OutboundItem', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of made.do) await restWrite('OutboundDelivery', 'DELETE', `id=eq.${id}`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.${TAG}*`).catch(() => {})
  for (const id of made.gdo) await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of made.tar) await restWrite('freight_tariff', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of made.vm) await restWrite('vehicle_model', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of made.emp) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${id}`).catch(() => {}); await restWrite('Employee', 'DELETE', `id=eq.${id}`).catch(() => {}) }
  for (const id of made.jt) await restWrite('JobTitle', 'DELETE', `id=eq.${id}`).catch(() => {})
  const left = [
    ...(made.gdo.length ? await restAll('GroupDeliveryOrder', `select=id&id=in.(${made.gdo.join(',')})`) : []),
    ...(made.ord.length ? await restAll('TmsOrder', `select=id&id=in.(${made.ord.join(',')})`) : []),
    ...await restAll('WeighTicket', `select=id&station_code=eq.${TAG}_ST`),
    ...await restAll('erp_outbound_orders', `select=id&od_number=like.${TAG}*`),
    ...(made.emp.length ? await restAll('Employee', `select=id&id=in.(${made.emp.join(',')})`) : []),
  ]
  check('[9] Dọn 0 sót', left.length === 0, `còn ${left.length}`)
}
finish('TMS-SIDE-DOORS')
