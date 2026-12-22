// GÓI 81 — CỔNG XE · LỆNH VẬN CHUYỂN · KHUNG GIỜ (rà Gemini nhóm TMS, sửa 16/12 — docs/plans/APP_REVIEW_2026-12-10.md TMS-09 … TMS-Q3)
// Dữ liệu dựng riêng: kho QA81W (+ kho nhận QA81N), loại xe / ĐVVT / lệnh / biển số mang tiền tố QA81. Dọn 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, FIX, restAll, restWrite, restRpc, resolveFixtures } from './lib.mjs'

console.log('── GÓI 81 · CỔNG XE · LỆNH VẬN CHUYỂN · KHUNG GIỜ ──')
await login()
await resolveFixtures()
const T = 'QA81', now = () => new Date().toISOString()
const WH = '81000000-0000-4000-8000-000000000081', WN = '81000000-0000-4000-8000-000000000082'
const VN = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const TODAY = VN(), D1 = VN(12), D2 = VN(19)   // D2 cùng thứ với D1
const dowOf = d => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).getUTCDay() }
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 110)}`
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)

async function cleanup() {
  await restWrite('GroupDeliveryOrder', 'PATCH', `group_code=like.${T}*`, { gate_registration_id: null }).catch(() => {})
  await restWrite('gate_registrations', 'DELETE', `license_plate=like.${T}*`)
  for (const i of await restAll('ProductionImport', `select=id&warehouse_id=in.(${WH},${WN})`)) await restWrite('ProductionImport', 'DELETE', `id=eq.${i.id}`)
  for (const o of await restAll('TmsOrder', `select=id&warehouse_id=in.(${WH},${WN})`)) {
    await restWrite('inbound_plan_lines', 'DELETE', `tms_order_id=eq.${o.id}`)
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`); await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`)
  }
  await restWrite('GroupDeliveryOrder', 'DELETE', `group_code=like.${T}*`)
  await restWrite('DeliverySlot', 'DELETE', `warehouse_id=in.(${WH},${WN})`)
  await restWrite('SlotTemplate', 'DELETE', `warehouse_id=in.(${WH},${WN})`)
  for (const p of await restAll('dispatch_plan', `select=id&warehouse_id=eq.${WH}`)) { for (const t of ['dispatch_trip_od', 'dispatch_trip']) await restWrite(t, 'DELETE', `plan_id=eq.${p.id}`); await restWrite('dispatch_plan', 'DELETE', `id=eq.${p.id}`) }
  for (const t of ['freight_tariff', 'freight_surcharge']) await restWrite(t, 'DELETE', `from_warehouse_id=eq.${WH}`)
  await restWrite('carrier_share_target', 'DELETE', `from_warehouse_id=eq.${WH}`)
  await restWrite('Customer', 'DELETE', `ship_to_code=like.${T}*`)
  await restWrite('vehicle_model', 'DELETE', `sap_code=like.${T}*`)
  await restWrite('Vehicle', 'DELETE', `license_plate=like.${T}*`)
  await restWrite('VehicleType', 'DELETE', `code=like.${T}*`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('TransportCompany', 'DELETE', `code=like.${T}*`)
  await restWrite('JobTitle', 'DELETE', `name=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `id=in.(${WH},${WN})`)
}
let userN = 0
async function user(perms, wh, cats = [], extra = {}) {
  const jid = randomUUID(), eid = randomUUID(), pw = 'Qa81' + randomUUID().slice(0, 10) + '!', tag = `${T}U${++userN}`, email = `${tag.toLowerCase()}-${randomUUID().slice(0, 6)}@test.local`
  await restWrite('JobTitle', 'POST', null, { id: jid, name: tag, updated_at: now(), module_permissions: perms })
  await restWrite('Employee', 'POST', null, { id: eid, employee_code: tag, name: tag, email, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: wh, warehouse_scope: 'ASSIGNED', allowed_categories: cats, updated_at: now(), ...extra })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: wh })
  const tk = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) })).json().catch(() => null))?.data?.token
  return async (p, method = 'GET', body) => { const r = await fetch(`${BASE}/api${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, j: await r.json().catch(() => null) } }
}
const gate = async (plate, x = {}) => (await api('/tms/gate-registrations', 'POST', { date: TODAY, warehouse_id: WH, license_plate: plate, direction: 'OUTBOUND', driver_name: 'QA81', ...x })).j?.data
const act = (id, a, body = {}) => api(`/tms/gate-registrations/${id}/${a}`, 'PATCH', body)
const gOf = async id => (await restAll('gate_registrations', `select=*&id=eq.${id}`))[0]

await cleanup()
try {
  for (const [id, code] of [[WH, 'QA81W'], [WN, 'QA81N']]) await restWrite('Warehouse', 'POST', null, { id, code, name: `${code} — kho kiểm thử`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now() })
  const VT = randomUUID(), CO = ['A', 'B', 'C'].map(k => ({ id: randomUUID(), code: `${T}${k}` }))
  await restWrite('VehicleType', 'POST', null, { id: VT, code: `${T}VT`, name: `${T} loại xe`, is_active: true, updated_at: now() })
  await restWrite('TransportCompany', 'POST', null, CO.map(c => ({ id: c.id, code: c.code, name: `${c.code} vận tải`, is_active: true, updated_at: now() })))
  const gatePerm = { gate_registration: ['view', 'create', 'edit', 'call', 'entry', 'exit', 'delete'] }

  // ── CỔNG ──
  const gMix = await gate(`${T}001`, { warehouse_type: 'FG01+PM01' }), gPm = await gate(`${T}002`, { warehouse_type: 'PM01' })
  const uFg = await user(gatePerm, WH, ['FG01'])
  const tree = await uFg(`/tms/gate-registrations/tree?date=${TODAY}&warehouse_id=${WH}`), lv = await uFg(`/tms/gate-registrations/leaves?date=${TODAY}&warehouse_id=${WH}&warehouse_type=FG01`)
  const flat = await uFg(`/tms/gate-registrations?date=${TODAY}&warehouse_id=${WH}&warehouse_type=FG01`)
  check('[1] Người chỉ được giao FG01 thấy xe chở lẫn FG01+PM01 ở cây, danh sách và khi lọc FG01 (cũ: mất hẳn), không thấy xe PM01',
    tree.s === 200 && tree.j?.data?.totals?.total === 1 && (lv.j?.data?.rows ?? []).map(r => r.id).join() === gMix?.id && (flat.j?.data ?? []).map(r => r.id).join() === gMix?.id,
    `cây=${tree.j?.data?.totals?.total} lá=${lv.j?.data?.rows?.length} phẳng=${flat.j?.data?.length}`)
  const cPm = await uFg(`/tms/gate-registrations/${gPm?.id}/call`, 'PATCH', {}), dPm = await uFg(`/tms/gate-registrations/${gPm?.id}`, 'DELETE'), cMix = await uFg(`/tms/gate-registrations/${gMix?.id}/call`, 'PATCH', {})
  check('[2] Người chỉ được giao FG01 gọi / xoá lượt cổng PM01 ⇒ 403 (cũ: 200) · xe chở lẫn vẫn thao tác được', cPm.s === 403 && dPm.s === 403 && cMix.s === 200, `${err(cPm)} · ${err(dPm)} · lẫn=${err(cMix)}`)

  const g3 = await gate(`${T}003`)
  const rx = await act(g3?.id, 'revert-exit'), rc = await act(g3?.id, 'revert-call'), re = await act(g3?.id, 'revert-entry')
  const s0 = (await gOf(g3?.id))?.status
  const en = await Promise.all(Array.from({ length: 6 }, () => act(g3?.id, 'entry')))
  const ca = await act(g3?.id, 'call'), ex = await act(g3?.id, 'exit'), ca2 = await act(g3?.id, 'call'), rx2 = await act(g3?.id, 'revert-exit')
  check('[3] Cổng chỉ đi từ đúng trạng thái: xe mới đăng ký mà Huỷ ra / Huỷ gọi / Huỷ vào ⇒ 409 (cũ: nhảy thẳng vào kho) · 6 người cùng bấm Vào ⇒ một người được · Gọi xe đã ra ⇒ 409 · Huỷ ra đúng lúc ⇒ 200',
    [rx, rc, re].every(r => r.s === 409) && s0 === 'REGISTERED' && en.filter(r => r.s === 200).length === 1 && en.filter(r => r.s === 409).length === 5 && ca.s === 409 && ex.s === 200 && ca2.s === 409 && rx2.s === 200 && (await gOf(g3?.id))?.status === 'IN',
    `huỷ=${rx.s}/${rc.s}/${re.s} st=${s0} vào=${en.map(r => r.s)} gọi=${ca.s}/${ca2.s} ra=${ex.s} huỷ ra=${rx2.s}`)
  const [gdo] = await restWrite('GroupDeliveryOrder', 'POST', null, { id: randomUUID(), group_code: `${T}_X_010101_1`, warehouse_id: WH, delivery_date: TODAY, planned_date: TODAY, status: 'IN_PROGRESS', gate_registration_id: g3?.id, created_at: now(), updated_at: now() })
  const re2 = await act(g3?.id, 'revert-entry')
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdo.id}`, { gate_registration_id: null })
  const re3 = await act(g3?.id, 'revert-entry')
  check('[4] Huỷ vào khi chuyến xuất đang dùng lượt cổng này ⇒ 422 GATE_IN_USE (cũ: xoá mất giờ vào) · gỡ khỏi chuyến thì được', re2.s === 422 && re2.j?.error?.code === 'GATE_IN_USE' && re3.s === 200, `${err(re2)} · gỡ=${err(re3)}`)

  // ── LỆNH VẬN CHUYỂN ──
  const mkOrder = (x = {}) => api('/tms/orders', 'POST', { date: D1, warehouse_id: WH, ncc_id: CO[0].id, direction: 'OUTBOUND', warehouse_type: 'FG01', vehicle_type: `${T} loại xe`, ...x })
  const os = []
  for (let i = 0; i < 10; i++) os.push((await mkOrder()).j?.data)
  const del5 = await api(`/tms/orders/${os[4]?.id}`, 'DELETE')
  const o11 = await mkOrder()
  const race = await Promise.all(Array.from({ length: 8 }, () => mkOrder()))
  const codes = [o11, ...race].map(r => r.j?.data?.order_code)
  const [yy, mm, dd] = D1.split('-')
  check('[5] Tạo 10 lệnh, xoá một, tạo tiếp ⇒ 201 số 11 (cũ: 409 mãi tới hết ngày) · 8 người cùng tạo ⇒ 8 mã khác nhau, mã mang đúng ngày của lệnh',
    del5.s === 200 && o11.s === 201 && codes[0] === `QA81W_X_${dd}${mm}${yy.slice(2)}_11` && race.every(r => r.s === 201) && new Set(codes).size === 9 && (o11.j?.data?.vehicle_slots ?? []).length === 1,
    `xoá=${err(del5)} o11=${err(o11)} ${codes[0]} đua=${race.map(r => r.s)} khác=${new Set(codes).size}`)

  // khung giờ: hai cụm FG01 / PM01 cùng loại xe
  const dow = dowOf(D1)
  const batch = (cargo, slots) => ({ warehouse_id: WH, vehicle_type_id: VT, cargo_type: cargo, days_of_week: [dow], time_slots: slots })
  const bF = await api('/tms/slot-templates/batch', 'POST', batch('FG01', [{ time_from: '08:00', time_to: '09:00', max_vehicles: 2 }, { time_from: '09:00', time_to: '10:00', max_vehicles: 2 }]))
  const bP = await api('/tms/slot-templates/batch', 'POST', batch('PM01', [{ time_from: '08:00', time_to: '09:00', max_vehicles: 2 }]))
  const gen = await Promise.all(Array.from({ length: 5 }, () => api('/tms/slots/generate', 'POST', { warehouse_id: WH, dates: [D1, D2] })))
  const slots = async () => await restAll('DeliverySlot', `select=*&warehouse_id=eq.${WH}&order=date,cargo_type,time_from`)
  const s1 = await slots()
  check('[6] 5 người cùng mở lịch chưa sinh ⇒ 5 × 200 (cũ: 409), mỗi khung một bản', bF.s === 200 && bP.s === 200 && gen.every(r => r.s === 200) && s1.length === 6, `batch=${bF.s}/${bP.s} gen=${gen.map(r => r.s)} khung=${s1.length}`)

  const oP = os[0], vP = (await restAll('TmsVehicleSlot', `select=id&order_id=eq.${oP?.id}`))[0]
  const pmD1 = s1.find(s => s.date === D1 && s.cargo_type === 'PM01'), pmD2 = s1.find(s => s.date === D2 && s.cargo_type === 'PM01')
  await restWrite('TmsOrder', 'PATCH', `id=eq.${oP?.id}`, { warehouse_type: 'PM01' })   // lệnh PM01 mới đặt được khung PM01 (máy chủ gác như ô chọn khung — 22/12)
  const bk = await api(`/tms/vehicle-slots/${vP?.id}`, 'PATCH', { slot_id: pmD1?.id, license_plate: `${T}900`, driver_name: 'Nguyễn Văn Tài', driver_phone: '0900000081' })
  const ed = await api('/tms/slot-templates/batch', 'POST', batch('FG01', [{ time_from: '08:00', time_to: '09:00', max_vehicles: 5 }]))
  const s2 = await slots()
  const infoF = await api(`/tms/slot-templates/apply-info?warehouse_id=${WH}&vehicle_type_id=${VT}&cargo_type=FG01`), infoP = await api(`/tms/slot-templates/apply-info?warehouse_id=${WH}&vehicle_type_id=${VT}&cargo_type=PM01`)
  check('[7] Xe đặt khung PM01 ngày D1; sửa cụm FG01 ⇒ FG01 áp ngay cả D1 (cũ: cả ngày bị chặn), khung PM01 giữ nguyên bản cũ cả hai ngày (cũ: xoá sinh lại)',
    bk.s === 200 && ed.s === 200 && s2.filter(s => s.cargo_type === 'FG01').length === 2 && s2.filter(s => s.cargo_type === 'FG01').every(s => s.max_vehicles === 5) && s2.some(s => s.id === pmD1?.id && s.booked_count === 1) && s2.some(s => s.id === pmD2?.id)
    && !infoF.j?.data?.nearest_blocked && infoP.j?.data?.nearest_blocked?.date === D1,
    `đặt=${err(bk)} sửa=${err(ed)} FG=${s2.filter(s => s.cargo_type === 'FG01').map(s => `${s.date}:${s.max_vehicles}`)} PM=${s2.filter(s => s.cargo_type === 'PM01').length} chặn=${infoF.j?.data?.nearest_blocked?.date}/${infoP.j?.data?.nearest_blocked?.date}`)

  // đặt xe đua với sửa cụm: không 500, không khung nào lệch sổ đếm
  const vs = []; for (const o of os.slice(1, 4)) vs.push((await restAll('TmsVehicleSlot', `select=id&order_id=eq.${o.id}`))[0])
  const fgD1 = s2.find(s => s.cargo_type === 'FG01' && s.date === D1)
  const duel = await Promise.all([...vs.map((v, i) => api(`/tms/vehicle-slots/${v.id}`, 'PATCH', { slot_id: fgD1?.id, license_plate: `${T}91${i}` })), ...[6, 7, 8].map(m => api('/tms/slot-templates/batch', 'POST', batch('FG01', [{ time_from: '08:00', time_to: '09:00', max_vehicles: m }])))])
  const after = await slots(); let drift = 0
  for (const s of after) { const l = await restAll('TmsVehicleSlot', `select=license_plate&slot_id=eq.${s.id}&status=in.(BOOKED,ARRIVED,DONE)`); if (new Set(l.map(x => x.license_plate)).size !== s.booked_count) drift++ }
  check('[8] Ba xe đặt khung đúng lúc ba người sửa cụm ⇒ không ai nhận lỗi hệ thống, sổ đếm mọi khung khớp, mỗi khung một bản', duel.every(r => r.s < 500) && duel.slice(3).every(r => r.s === 200) && drift === 0 && after.filter(s => s.cargo_type === 'FG01').length === 2,
    `http=${duel.map(r => r.s)} lệch=${drift} FG=${after.filter(s => s.cargo_type === 'FG01').length}`)

  const tF = (await restAll('SlotTemplate', `select=id&warehouse_id=eq.${WH}&cargo_type=eq.FG01&is_active=eq.true`))[0]
  const add = await api('/tms/slot-templates', 'POST', { ...batch('FG01'), time_slots: undefined, days_of_week: [dow], time_from: '13:00', time_to: '14:00', max_vehicles: 1 })
  const u1 = await api(`/tms/slot-templates/${tF?.id}`, 'PUT', { time_from: '22:00', time_to: '08:00' }), u2 = await api(`/tms/slot-templates/${tF?.id}`, 'PUT', { max_vehicles: -1 }), u3 = await api(`/tms/slot-templates/${tF?.id}`, 'PUT', { time_from: '13:00', time_to: '14:00' })
  const u4 = await api(`/tms/slot-templates/${tF?.id}`, 'PUT', { max_vehicles: 4 })
  check('[9] Sửa lẻ khung giờ: giờ ngược / số xe âm ⇒ 400, trùng khung đã có ⇒ 409 (cũ: 200, sức chứa gấp đôi) · sửa hợp lệ ⇒ 200', add.s === 201 && u1.s === 400 && u2.s === 400 && u3.s === 409 && u4.s === 200, `${err(u1)} · ${err(u2)} · ${err(u3)} · ${err(u4)}`)
  const uC = await user({ tms_slots: ['view', 'create'] }, WH), uE = await user({ tms_slots: ['view', 'edit'] }, WH)
  const pC = await uC('/tms/slot-templates/batch', 'POST', batch('PM01', [{ time_from: '08:00', time_to: '09:00', max_vehicles: 9 }])), pN = await uC('/tms/slot-templates/batch', 'POST', batch('FG02', [{ time_from: '08:00', time_to: '09:00', max_vehicles: 1 }]))
  const pE = await uE('/tms/slot-templates/batch', 'POST', batch('PM01', [{ time_from: '08:00', time_to: '09:00', max_vehicles: 3 }]))
  check('[10] Chỉ có quyền Thêm: sửa cụm đã có ⇒ 403 (cũ: 200), tạo cụm mới ⇒ 200 · chỉ có quyền Sửa: sửa cụm ⇒ 200 (cũ: 403)', pC.s === 403 && pN.s === 200 && pE.s === 200, `${err(pC)} · ${err(pN)} · ${err(pE)}`)

  // trả khung / huỷ lệnh / đổi kho
  const whHeld = await api(`/tms/orders/${oP.id}`, 'PATCH', { warehouse_id: WN })
  await restWrite('TmsVehicleSlot', 'PATCH', `id=eq.${vP.id}`, { status: 'ARRIVED' })
  const rA = await api(`/tms/vehicle-slots/${vP.id}/release`, 'PATCH', {}), cA = await api(`/tms/orders/${oP.id}`, 'PATCH', { status: 'CANCELLED' })
  await restWrite('TmsVehicleSlot', 'PATCH', `id=eq.${vP.id}`, { status: 'BOOKED' })
  const rB = await api(`/tms/vehicle-slots/${vP.id}/release`, 'PATCH', {})
  const vAfter = (await restAll('TmsVehicleSlot', `select=*&id=eq.${vP.id}`))[0]
  check('[11] Xe đang giữ khung: đổi kho của lệnh ⇒ 422 · xe đã đến: Trả lại / Huỷ lệnh bị chặn · Trả lại khi mới đặt ⇒ 200 và xoá cả tên tài xế (cũ: tên dính sang xe sau)',
    whHeld.s === 422 && rA.s === 400 && cA.s === 409 && rB.s === 200 && vAfter?.slot_id === null && vAfter?.driver_name === null && vAfter?.driver_phone === null, `kho=${err(whHeld)} trả=${err(rA)} huỷ=${err(cA)} trả2=${err(rB)} tài xế=${vAfter?.driver_name}`)
  const bk2 = await api(`/tms/vehicle-slots/${vP.id}`, 'PATCH', { slot_id: pmD1?.id, license_plate: `${T}900` }), held = (await restAll('DeliverySlot', `select=booked_count&id=eq.${pmD1?.id}`))[0]?.booked_count
  const cB = await api(`/tms/orders/${oP.id}`, 'PATCH', { status: 'CANCELLED' })
  check('[12] Huỷ lệnh đang giữ khung ⇒ khung được nhả (cũ: lệnh huỷ vẫn chiếm chỗ)', bk2.s === 200 && held === 1 && cB.s === 200 && (await restAll('DeliverySlot', `select=booked_count&id=eq.${pmD1?.id}`))[0]?.booked_count === 0, `đặt=${err(bk2)} giữ=${held} huỷ=${err(cB)}`)

  // hai dòng xe cuối xoá cùng lúc
  const oV = os[5], v1 = (await restAll('TmsVehicleSlot', `select=id&order_id=eq.${oV.id}`))[0], v2 = (await api(`/tms/orders/${oV.id}/vehicle-slots`, 'POST', {})).j?.data
  const dd2 = await Promise.all([v1, v2].map(v => api(`/tms/vehicle-slots/${v?.id}`, 'DELETE')))
  check('[13] Hai người cùng xoá hai dòng xe cuối ⇒ lệnh còn đúng một dòng', dd2.filter(r => r.s === 200).length === 1 && (await restAll('TmsVehicleSlot', `select=id&order_id=eq.${oV.id}`)).length === 1, `http=${dd2.map(r => r.s)}`)

  // ── KẾ HOẠCH NHẬP + BÁO CÁO NHẬP ──
  const matNo = (await restAll('Material', 'select=id,material_code,units_per_carton,entry_unit&no_qr_tracking=eq.true&is_active=eq.true&limit=1'))[0]
  const oIn = (await mkOrder({ direction: 'INBOUND', warehouse_type: null })).j?.data
  await restWrite('inbound_plan_lines', 'POST', null, { id: randomUUID(), date: D1, warehouse_id: WH, ncc_id: CO[0].id, material_id: matNo.id, planned_boxes: 100, tms_order_id: oIn.id, status: 'PENDING', created_at: now(), updated_at: now() })
  const mvD = await api(`/tms/orders/${oIn.id}`, 'PATCH', { date: D2, warehouse_id: WN })
  const ln = (await restAll('inbound_plan_lines', `select=date,warehouse_id&tms_order_id=eq.${oIn.id}`))[0]
  await restWrite('ProductionImport', 'POST', null, { id: randomUUID(), import_code: `${T}IMP`, warehouse_id: WN, material_id: matNo.id, tms_order_id: oIn.id, import_date: D2, posm_cartons: 100, planned_cartons: 100, status: 'COMPLETED', source_type: 'NCC', created_at: now(), updated_at: now() })
  const rp = await api(`/tms/reports/inbound?date_from=${D2}&date_to=${D2}&warehouse_id=${WN}`)
  const row = (rp.j?.data ?? []).find(r => r.material_code === matNo.material_code)
  check('[14] Đổi ngày + kho của lệnh nhập ⇒ dòng kế hoạch đi theo · Báo cáo nhập: mã không tem đã nhận đủ ⇒ 100 % (cũ: thực nhận 0)', mvD.s === 200 && ln?.date === D2 && ln?.warehouse_id === WN && row?.pct === 100, `đổi=${err(mvD)} dòng=${JSON.stringify(ln)} báo cáo=${rp.s} ${JSON.stringify(row ?? null)?.slice(0, 160)}`)

  // huỷ lệnh nhập rồi khôi phục: dòng huỷ CÙNG lệnh sống lại, dòng người huỷ riêng từ trước thì không
  const own = randomUUID()
  await restWrite('inbound_plan_lines', 'POST', null, { id: own, date: D2, warehouse_id: WN, ncc_id: CO[0].id, material_id: matNo.id, planned_boxes: 5, tms_order_id: oIn.id, status: 'CANCELLED', cancel_reason: 'QA81 bỏ riêng', created_at: now(), updated_at: now() })
  const cI = await api(`/tms/orders/${oIn.id}`, 'PATCH', { status: 'CANCELLED' }), l1 = await restAll('inbound_plan_lines', `select=id,status&tms_order_id=eq.${oIn.id}`)
  const rI = await api(`/tms/orders/${oIn.id}`, 'PATCH', { status: 'PENDING' }), l2 = await restAll('inbound_plan_lines', `select=id,status&tms_order_id=eq.${oIn.id}`)
  check('[14b] Huỷ lệnh nhập ⇒ dòng kế hoạch huỷ theo; khôi phục lệnh ⇒ dòng sống lại, dòng đã bỏ riêng từ trước vẫn huỷ', cI.s === 200 && l1.every(x => x.status === 'CANCELLED') && rI.s === 200 && l2.filter(x => x.status === 'ACTIVE').length === 1 && l2.find(x => x.id === own)?.status === 'CANCELLED',
    `huỷ=${err(cI)} ${l1.map(x => x.status)} khôi phục=${err(rI)} ${l2.map(x => x.status)}`)

  // ── GỢI Ý BOOKING · XẾP LẠI NHÓM CŨ ──
  const DT = VN(1)
  await restWrite('SlotTemplate', 'DELETE', `warehouse_id=eq.${WN}`)
  const sl = await restWrite('DeliverySlot', 'POST', null, { id: randomUUID(), warehouse_id: WH, vehicle_type_id: VT, cargo_type: 'ALL', date: DT, time_from: '20:00', time_to: '21:00', max_vehicles: 5, booked_count: 0, status: 'OPEN', created_at: now(), updated_at: now() })
  const oG = (await mkOrder({ date: DT })).j?.data
  const bG = await api(`/tms/vehicle-slots/${oG?.vehicle_slots?.[0]?.id}`, 'PATCH', { slot_id: sl[0].id, license_plate: `${T}700` })
  const sug = await api(`/tms/gate-registrations/suggest-booking?date=${DT}&license_plate=${encodeURIComponent('qa81-700')}&warehouse_id=${WH}&direction=OUTBOUND&warehouse_type=FG01`)
  const key = { date: DT, warehouse_type: 'FG01', vehicle_type: `${T} loại xe`, company_id: CO[0].id }
  const r1 = await gate(`${T}700`, key), r2 = await gate(`${T}700`, key)
  const before = [(await gOf(r1?.id))?.tms_order_id, (await gOf(r2?.id))?.tms_order_id]
  const up = await api(`/tms/gate-registrations/${r1?.id}`, 'PATCH', { company_id: CO[1].id })
  const aft = [(await gOf(r1?.id))?.tms_order_id, (await gOf(r2?.id))?.tms_order_id]
  check('[15] Gõ biển "qa81-700" vẫn gợi ý đúng booking (cũ: trống) · sửa công ty của lượt #1 ⇒ lượt #2 nhận booking của nhóm cũ (cũ: đứng trống)',
    bG.s === 200 && sug.j?.data?.[0]?.tms_order_id === oG?.id && before[0] === oG?.id && !before[1] && up.s === 200 && !aft[0] && aft[1] === oG?.id, `đặt=${err(bG)} gợi ý=${sug.j?.data?.length} trước=${before.map(x => !!x)} sửa=${err(up)} sau=${aft.map(x => !!x)}`)
  await act(r2?.id, 'entry')
  const st1 = (await restAll('TmsOrder', `select=export_status&id=eq.${oG?.id}`))[0]?.export_status
  await api(`/tms/gate-registrations/${r2?.id}`, 'DELETE')
  const st2 = (await restAll('TmsOrder', `select=export_status&id=eq.${oG?.id}`))[0]?.export_status
  check('[16] Xe vào cổng ⇒ lệnh "Đang xuất"; xoá lượt cổng cuối ⇒ lệnh về trống', st1 === 'Đang xuất' && !st2, `vào=${st1} xoá=${st2}`)

  // ── TỶ TRỌNG ĐVVT ──
  const sh = (i, pct, x = {}) => api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: CO[i].id, share_pct: pct, ...x })
  const a = await sh(0, 40), b = await sh(1, 40), c = await sh(2, 30, { is_active: false })
  const on = await api(`/tms/freight/shares/${c.j?.data?.id}`, 'PUT', { is_active: true }), low = await api(`/tms/freight/shares/${c.j?.data?.id}`, 'PUT', { is_active: true, share_pct: 20 })
  check('[17] Tỷ trọng 40 + 40, bật lại dòng 30 đang tắt ⇒ 400 (cũ: tổng 110 %) · thêm dòng TẮT không bị tính · bật lại kèm hạ xuống 20 ⇒ 200', a.s === 201 && b.s === 201 && c.s === 201 && on.s === 400 && low.s === 200, `thêm=${a.s}/${b.s}/${err(c)} bật=${err(on)} hạ=${err(low)}`)

  // ── CHUỖI TÌNH TRẠNG XE CHO KHO NHẬN ──
  const gcT = `${T}_X_010101_2`
  const [gT] = await restWrite('GroupDeliveryOrder', 'POST', null, { id: randomUUID(), group_code: gcT, warehouse_id: WH, delivery_date: TODAY, planned_date: TODAY, status: 'COMPLETED', created_at: now(), updated_at: now() })
  await restWrite('TmsOrder', 'POST', null, { id: randomUUID(), order_code: `${T}TRF`, date: TODAY, warehouse_id: WH, destination_warehouse_id: WN, transfer_gdo_id: gT.id, source_type: 'TRANSFER', direction: 'INBOUND', status: 'PENDING', created_at: now(), updated_at: now() })
  const uN = await user({ tms_plan: ['view'] }, WN), uK = await user({ tms_plan: ['view'] }, FIX.WH_QTY.id)
  const fN = await uN(`/tms/trip-flow?codes=${gcT}`), fK = await uK(`/tms/trip-flow?codes=${gcT}`)
  check('[18] Người kho NHẬN xem được chuỗi tình trạng của xe chuyển kho tới mình (cũ: trống) · kho không liên quan thì không', fN.s === 200 && fN.j?.data?.flows?.length === 1 && fK.j?.data?.flows?.length === 0, `nhận=${err(fN)} n=${fN.j?.data?.flows?.length} khác=${fK.j?.data?.flows?.length}`)

  // ── XOÁ DÒNG XE / LOẠI XE ĐANG DÙNG ──
  const vm = randomUUID()
  await restWrite('vehicle_model', 'POST', null, { id: vm, sap_code: `${T}X1`, name: `${T} dòng xe`, parent_type_id: VT, is_active: true, updated_at: now() })
  await restWrite('Customer', 'POST', null, { id: randomUUID(), ship_to_code: `${T}KH`, name: `${T} khách`, is_active: true, auto_created: false, dispatch_vehicles: { '*': [vm] }, updated_at: now() })
  const VT2 = randomUUID(), vm2 = randomUUID()
  await restWrite('VehicleType', 'POST', null, { id: VT2, code: `${T}V2`, name: `${T} loại 2`, is_active: true, updated_at: now() })
  await restWrite('vehicle_model', 'POST', null, { id: vm2, sap_code: `${T}X2`, name: `${T} dòng 2`, parent_type_id: VT2, is_active: true, updated_at: now() })
  const dm = await api(`/tms/vehicle-models/${vm}`, 'DELETE'), dt = await api(`/tms/vehicle-types/${VT2}`, 'DELETE'), dm2 = await api(`/tms/vehicle-models/${vm2}`, 'DELETE'), dt2 = await api(`/tms/vehicle-types/${VT2}`, 'DELETE')
  check('[19] Xoá dòng xe mà khách đang khai "được vào" ⇒ 409 nêu nơi dùng (cũ: xoá, cấu hình khách còn mã ma) · xoá loại xe còn dòng xe con ⇒ 409 · hết nơi dùng thì xoá được',
    dm.s === 409 && /khách hàng/.test(dm.j?.error?.message ?? '') && dt.s === 409 && dm2.s === 200 && dt2.s === 200, `${err(dm)} · ${err(dt)} · ${dm2.s}/${dt2.s}`)

  // ── RÀ VẬN HÀNH 22/12: dòng xe · nhà xe · lượt cổng (F1–F6, F11) ──
  const DX = VN(3), VT3 = randomUUID()
  await restWrite('VehicleType', 'POST', null, { id: VT3, code: `${T}V3`, name: `${T} loại 3`, is_active: true, updated_at: now() })
  const mkSlot = async x => (await restWrite('DeliverySlot', 'POST', null, { id: randomUUID(), warehouse_id: WH, vehicle_type_id: VT, cargo_type: 'FG01', date: DX, max_vehicles: 5, booked_count: 0, status: 'OPEN', created_at: now(), updated_at: now(), ...x }))[0]
  const S1 = await mkSlot({ time_from: '10:00', time_to: '11:00', max_vehicles: 1 }), S2 = await mkSlot({ time_from: '11:00', time_to: '12:00' })
  const S3 = await mkSlot({ time_from: '12:00', time_to: '13:00', vehicle_type_id: VT3 }), S4 = await mkSlot({ time_from: '13:00', time_to: '14:00', cargo_type: 'PM01' })
  const carrierPerm = { tms_plan: ['view', 'book', 'release', 'edit'], gate_registration: ['view'] }
  const xA = await user(carrierPerm, WH, [], { ncc_id: CO[0].id }), xB = await user(carrierPerm, WH, [], { ncc_id: CO[1].id })
  const mkO = async ncc => { const o = (await mkOrder({ date: DX, ncc_id: ncc })).j?.data; return { o, v: o?.vehicle_slots?.[0]?.id } }
  const A1 = await mkO(CO[0].id), A2 = await mkO(CO[0].id), A3 = await mkO(CO[0].id), B1 = await mkO(CO[1].id), B2 = await mkO(CO[1].id)
  const vRow = async id => (await restAll('TmsVehicleSlot', `select=*&id=eq.${id}`))[0]
  const is4 = r => r.s >= 400 && r.s < 500

  const f2a = await xA(`/tms/vehicle-slots/${A1.v}`, 'PATCH', { status: 'BOOKED' }), v2a = await vRow(A1.v)
  const f2b = await xA(`/tms/vehicle-slots/${A1.v}`, 'PATCH', { slot_id: S2.id, license_plate: `${T}A01` })
  const f2c = await xA(`/tms/vehicle-slots/${A1.v}`, 'PATCH', { status: 'DONE' }), f2d = await xA(`/tms/vehicle-slots/${A1.v}`, 'PATCH', { status: 'ARRIVED' })
  const f2e = await xA(`/tms/vehicle-slots/${A1.v}`, 'PATCH', { status: 'PENDING' }), f2f = await xA(`/tms/vehicle-slots/${A1.v}`, 'PATCH', { status: 'CANCELLED' })
  const v20 = await vRow(A1.v)
  check('[20] Dòng xe: BOOKED khi chưa có khung ⇒ 4xx · nhà xe tự đặt DONE / ARRIVED / PENDING / CANCELLED khi đang giữ khung ⇒ 4xx (cũ: 200, DONE khoá chỗ vĩnh viễn) · đặt khung đúng ⇒ 200',
    is4(f2a) && v2a?.status === 'PENDING' && f2b.s === 200 && [f2c, f2d, f2e, f2f].every(is4) && v20?.status === 'BOOKED' && v20?.slot_id === S2.id,
    `chưa khung=${err(f2a)}→${v2a?.status} đặt=${err(f2b)} DONE=${f2c.s} ARRIVED=${f2d.s} PENDING=${f2e.s} CANCELLED=${f2f.s} còn=${v20?.status}/${v20?.slot_id === S2.id}`)

  const gA = await gate(`${T}A01`, { date: DX, warehouse_type: 'FG01', vehicle_type: `${T} loại xe`, company_id: CO[0].id })
  const linked = (await gOf(gA?.id))?.tms_vehicle_slot_id, en21 = await act(gA?.id, 'entry'), entryAt = (await vRow(A1.v))?.gate_entry_at
  const rel21 = await xA(`/tms/vehicle-slots/${A1.v}/release`, 'PATCH', {}), can21 = await api(`/tms/orders/${A1.o?.id}`, 'PATCH', { status: 'CANCELLED' })
  const v21 = await vRow(A1.v), o21 = (await restAll('TmsOrder', `select=status&id=eq.${A1.o?.id}`))[0]
  check('[21] Xe đã vào cổng: nhà xe Trả lại khung ⇒ 400, quản lý huỷ lệnh ⇒ 409 (cũ: 200 cả hai — xe trong kho mất lệnh)',
    linked === A1.v && en21.s === 200 && !!entryAt && rel21.s === 400 && can21.s === 409 && v21?.slot_id === S2.id && o21?.status === 'PENDING',
    `nối=${linked === A1.v} vào=${en21.s} entry=${!!entryAt} trả=${err(rel21)} huỷ=${err(can21)} khung=${v21?.slot_id === S2.id} lệnh=${o21?.status}`)

  // (user chốt 22/12) nhà xe không thấy tỷ trọng chia chuyến giữa các nhà xe
  {
    const PL = randomUUID()
    await restWrite('dispatch_plan', 'POST', null, { id: PL, warehouse_id: WH, plan_date: DX, status: 'DRAFT', updated_at: now(),
      params: { carriers: CO.slice(0, 2).map(c => ({ id: c.id, code: c.code, name: c.code })), share_targets: CO.slice(0, 2).map((c, i) => ({ transport_company_id: c.id, share_pct: i ? 40 : 60, basis: 'TRIPS' })), share_base: {} } })
    const vp = { dispatch: ['view'], freight: ['view'] }
    const xC = await user(vp, WH, [], { ncc_id: CO[0].id }), st = await user(vp, WH)
    const urls = [`/tms/freight/allocations?warehouse_id=${WH}`, `/tms/dispatch/plans/${PL}`]
    const cr = [], sr = []; for (const u of urls) { cr.push(await xC(u)); sr.push(await st(u)) }
    const leak = r => /"(share_pct|target_pct)":\s*\d/.test(JSON.stringify(r.j ?? ''))
    check('[20b] Tài khoản nhà xe mở Điều vận / Cước: không có tỷ trọng của nhà xe nào (cũ: thấy 60 / 40) · nhân viên kho vẫn thấy',
      cr.every(r => r.s === 200 && !leak(r)) && sr.every(r => r.s === 200 && leak(r)), `nhà xe=${cr.map(r => r.s + (leak(r) ? ' LỘ' : ' kín'))} nhân viên=${sr.map(r => r.s + (leak(r) ? ' thấy' : ' KHÔNG'))}`)
    // (user chốt 22/12) và không thấy GIÁ CƯỚC của nhà xe khác ở mọi cửa: kế hoạch · bảng chọn ĐVVT · bảng giá · phụ phí · chuyến xuất
    const MD = randomUUID(), TR = CO.slice(0, 2).map(() => randomUUID()), G = CO.slice(0, 2).map(() => randomUUID()), PR = [811111, 822222]
    await restWrite('vehicle_model', 'POST', null, { id: MD, sap_code: `${T}CUOC`, name: `${T} dòng xe cước`, tariff_unit: 'PER_TRIP', is_active: true, updated_at: now() })
    for (const i of [0, 1]) {
      await restWrite('freight_tariff', 'POST', null, { id: randomUUID(), from_warehouse_id: WH, transport_company_id: CO[i].id, vehicle_model_id: MD, ward_code: `${T}P`, price: PR[i], effective_from: TODAY, is_active: true, updated_at: now() })
      await restWrite('freight_surcharge', 'POST', null, { id: randomUUID(), from_warehouse_id: WH, transport_company_id: CO[i].id, kind: 'ROT_DIEM', amount: PR[i], per: 'PER_STOP', effective_from: TODAY, is_active: true, updated_at: now() })
      await restWrite('dispatch_trip', 'POST', null, { id: TR[i], plan_id: PL, seq: i + 1, group_code: `${T}C${i}`, vehicle_model_id: MD, transport_company_id: CO[i].id, status: 'DRAFT', freight_estimated: PR[i], updated_at: now(),
        detail: { carrier: { id: CO[i].id, code: CO[i].code, name: CO[i].code }, freight: { total: PR[i], base: PR[i], surcharges: [], reason: null }, vehicles: [], warnings: [], carrier_reasons: [], categories: [], conditions: [], load: {} } })
      await restWrite('dispatch_trip_od', 'POST', null, { id: randomUUID(), plan_id: PL, trip_id: TR[i], od_number: `${T}OD${i}`, ship_to_code: `${T}S`, ward_code: `${T}P`, pallets: 1, tons: 1, updated_at: now() })
      await restWrite('GroupDeliveryOrder', 'POST', null, { id: G[i], group_code: `${T}C${i}`, warehouse_id: WH, delivery_date: DX, planned_date: DX, dvvt: `${CO[i].code} vận tải`, status: 'PENDING', freight_estimated: PR[i], updated_at: now() })
    }
    const vq = { ...vp, outbound: ['view'] }, xF = await user(vq, WH, [], { ncc_id: CO[0].id }), sF = await user(vq, WH)
    const doors = [`/tms/dispatch/plans/${PL}`, `/tms/dispatch/trips/${TR[0]}/carriers`, `/tms/dispatch/trips/${TR[1]}/carriers`, `/tms/freight/tariffs?warehouse_id=${WH}`, `/tms/freight/surcharges?warehouse_id=${WH}`, `/wms/outbound?warehouse_id=${WH}&date_from=${DX}&date_to=${DX}`, `/wms/outbound/${G[1]}`]
    const has = (r, n) => JSON.stringify(r.j ?? '').includes(String(n)), seen = []
    for (const u of doors) { const c = await xF(u), s = await sF(u); seen.push({ u: u.replace(/[0-9a-f-]{36}/g, '…').slice(0, 44), c: c.s, s: s.s, leak: has(c, PR[1]), own: has(c, PR[0]), staff: has(s, PR[1]) }) }
    const last = seen.length - 1
    check('[20c] Tài khoản nhà xe: 7 cửa Điều vận / Cước / Xuất kho không lộ giá của nhà xe khác (cũ: lộ), vẫn thấy giá của mình · nhân viên kho thấy đủ',
      seen.every((x, i) => x.c === 200 && x.s === 200 && !x.leak && x.staff && (i === last || x.own)), seen.map(x => `${x.u}: ${x.c}/${x.s} ${x.leak ? 'LỘ' : 'kín'} mình=${x.own ? 1 : 0} nv=${x.staff ? 1 : 0}`).join(' | '))
    for (const t of ['freight_tariff', 'freight_surcharge']) await restWrite(t, 'DELETE', `from_warehouse_id=eq.${WH}`)
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=in.(${G})`)
    await restWrite('dispatch_trip_od', 'DELETE', `plan_id=eq.${PL}`); await restWrite('dispatch_trip', 'DELETE', `plan_id=eq.${PL}`)
    await restWrite('dispatch_plan', 'DELETE', `id=eq.${PL}`)
  }

  const bA2 = await xA(`/tms/vehicle-slots/${A2.v}`, 'PATCH', { slot_id: S1.id, license_plate: `${T}A02` })
  const gA2 = await gate(`${T}A02`, { date: DX, warehouse_type: 'FG01', vehicle_type: `${T} loại xe`, company_id: CO[0].id })
  const g22a = (await gOf(gA2?.id))?.tms_vehicle_slot_id
  const bB1 = await xB(`/tms/vehicle-slots/${B1.v}`, 'PATCH', { slot_id: S1.id, license_plate: `${T}A02` })
  const bA3 = await xA(`/tms/vehicle-slots/${A3.v}`, 'PATCH', { slot_id: S1.id, license_plate: `${T}A02` })
  await restWrite('Vehicle', 'POST', null, { id: randomUUID(), ncc_id: CO[0].id, license_plate: `${T}Q01`, vehicle_type_id: VT, is_active: true, created_at: now(), updated_at: now() })
  const bFleet = await xB(`/tms/vehicle-slots/${B2.v}`, 'PATCH', { slot_id: S2.id, license_plate: `${T}Q01` })
  const vB1 = await vRow(B1.v), g22b = (await gOf(gA2?.id))?.tms_vehicle_slot_id
  check('[22] Khung đầy (1 chỗ) của xe nhà xe A: nhà xe B đặt bằng chính biển đó ⇒ 409 (cũ: 200, chiếm chỗ + cướp lượt cổng của A) · biển thuộc đội xe A ⇒ 409 · A đặt thêm lệnh cùng xe ⇒ 200',
    bA2.s === 200 && g22a === A2.v && bB1.s === 409 && !vB1?.slot_id && [A2.v, A3.v].includes(g22b) && bA3.s === 200 && bFleet.s === 409,
    `A=${err(bA2)} B cùng biển=${err(bB1)} khung B=${!!vB1?.slot_id} cổng còn của A=${g22b === A2.v} (trước=${g22a === A2.v}, nay A3=${g22b === A3.v}) A thêm=${err(bA3)} biển đội A=${err(bFleet)}`)

  const bVt = await xB(`/tms/vehicle-slots/${B2.v}`, 'PATCH', { slot_id: S3.id, license_plate: `${T}B99` })
  const bCg = await xB(`/tms/vehicle-slots/${B2.v}`, 'PATCH', { slot_id: S4.id, license_plate: `${T}B99` })
  const bOk = await xB(`/tms/vehicle-slots/${B2.v}`, 'PATCH', { slot_id: S2.id, license_plate: `${T}B99` })
  check('[23] Lệnh tay loại xe / loại kho FG01: đặt khung loại xe khác ⇒ 422, khung PM01 ⇒ 422 (cũ: 200 — ô chọn ẩn nhưng API nhận) · khung đúng ⇒ 200',
    bVt.s === 422 && bCg.s === 422 && bOk.s === 200, `loại xe=${err(bVt)} loại kho=${err(bCg)} đúng=${err(bOk)}`)

  const e1 = await xA(`/tms/orders/${A3.o?.id}`, 'PATCH', { status: 'DONE' }), e2 = await xA(`/tms/orders/${A3.o?.id}`, 'PATCH', { ncc_id: CO[1].id })
  const e3 = await xA(`/tms/orders/${A3.o?.id}`, 'PATCH', { warehouse_id: WN }), e4 = await xA(`/tms/orders/${A3.o?.id}`, 'PATCH', { planned_pallets: 99, date: VN(4) })
  const e5 = await xA(`/tms/orders/${A3.o?.id}`, 'PATCH', { notes: `${T} nhà xe ghi chú` })
  const o24 = (await restAll('TmsOrder', `select=status,ncc_id,warehouse_id,planned_pallets,date,notes&id=eq.${A3.o?.id}`))[0]
  check('[24] Nhà xe sửa lệnh của mình: Hoàn thành / chuyển ĐVVT / đổi kho / đổi kế hoạch ⇒ 403 (cũ: 200) · ghi chú ⇒ 200',
    [e1, e2, e3, e4].every(r => r.s === 403) && e5.s === 200 && o24?.status === 'PENDING' && o24?.ncc_id === CO[0].id && o24?.warehouse_id === WH && o24?.date === DX && o24?.notes === `${T} nhà xe ghi chú`,
    `${e1.s}/${e2.s}/${e3.s}/${e4.s} ghi chú=${err(e5)} lệnh=${JSON.stringify(o24)}`)

  const gB = await gate(`${T}B99`, { date: DX, warehouse_type: 'FG01', vehicle_type: `${T} loại xe`, company_id: CO[1].id })
  const l25 = await xA(`/tms/gate-registrations?date=${DX}&warehouse_id=${WH}`), t25 = await xA(`/tms/gate-registrations/tree?date=${DX}&warehouse_id=${WH}`)
  const lv25 = await xA(`/tms/gate-registrations/leaves?date=${DX}&warehouse_id=${WH}`), lvB = await xA(`/tms/gate-registrations/leaves?date=${DX}&warehouse_id=${WH}&company_id=${CO[1].id}`)
  const sgQ = `/tms/gate-registrations/suggest-booking?date=${DX}&license_plate=${T}B99&warehouse_id=${WH}&direction=OUTBOUND&warehouse_type=FG01&company_id=${CO[1].id}&exclude_gate_id=${gB?.id}`
  const sg25 = await xA(sgQ), sgAdm = await api(sgQ)
  const ownRows = rows => rows.length > 0 && rows.every(g => g.company_id === CO[0].id)
  check('[25] Nhà xe A chỉ thấy lượt cổng của A (danh sách · cây · lá · gợi ý booking) — không thấy biển / tài xế nhà xe B (cũ: thấy hết)',
    !!gB?.id && ownRows(l25.j?.data ?? []) && t25.j?.data?.totals?.total === 2 && ownRows(lv25.j?.data?.rows ?? []) && (lvB.j?.data?.rows ?? []).length === 0 && (sg25.j?.data ?? []).length === 0 && (sgAdm.j?.data ?? []).length === 1,
    `ds=${(l25.j?.data ?? []).length}/${ownRows(l25.j?.data ?? [])} cây=${t25.j?.data?.totals?.total} lá=${(lv25.j?.data?.rows ?? []).length} lá B=${(lvB.j?.data?.rows ?? []).length} gợi ý=${(sg25.j?.data ?? []).length} (quản lý ${(sgAdm.j?.data ?? []).length})`)

  const bad = await Promise.all([{ direction: 'XYZ' }, { company_id: 'abc' }, { date: 'hello' }, { vehicle_id: 'abc' }, { license_plate: ' - . - ' }]
    .map(x => api('/tms/gate-registrations', 'POST', { date: DX, warehouse_id: WH, license_plate: `${T}X01`, direction: 'OUTBOUND', ...x })))
  check('[26] Tạo lượt cổng sai đầu vào (chiều XYZ · công ty / xe không phải id · ngày "hello") ⇒ 400 (cũ: 500) · biển chỉ có dấu phân cách ⇒ 400 PLATE_REQUIRED (cũ: tạo lượt không biển)',
    bad.every(r => r.s === 400) && bad[4].j?.error?.code === 'PLATE_REQUIRED', bad.map(err).join(' · '))
} finally {
  await cleanup()
  const left = (await restAll('gate_registrations', `select=id&license_plate=like.${T}*`)).length + (await restAll('TmsOrder', `select=id&warehouse_id=in.(${WH},${WN})`)).length + (await restAll('Warehouse', `select=id&id=in.(${WH},${WN})`)).length
  check('[99] Dọn 0 sót', left === 0, `còn ${left}`)
}
finish('81-tms-review')
