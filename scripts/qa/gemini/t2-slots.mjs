// GEMINI R2-1 — Kiểm lại Khung giờ (slotTemplateController · slotController · 20261216i)
// Tag dữ liệu: GEM2S. Dọn sạch trong finally, kiểm 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, restAll, restWrite } from '../lib.mjs'

console.log('── GEMINI T2-SLOTS · KIỂM LẠI KHUNG GIỜ ──')
await login()

const T = 'GEM2S'
const now = () => new Date().toISOString()
const WH = '22000000-0000-4000-8000-000000000021'
const VN = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const D1 = VN(14), D2 = VN(21), D_PAST = VN(-2)
const dowOf = d => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).getUTCDay() }
const dow = dowOf(D1)
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 110)}`
const bcrypt = await import('../../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)

async function cleanup() {
  for (const o of await restAll('TmsOrder', `select=id&warehouse_id=eq.${WH}`)) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`)
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`)
  }
  await restWrite('DeliverySlot', 'DELETE', `warehouse_id=eq.${WH}`)
  await restWrite('SlotTemplate', 'DELETE', `warehouse_id=eq.${WH}`)
  await restWrite('VehicleType', 'DELETE', `code=like.${T}*`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`)
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`)
  }
  await restWrite('JobTitle', 'DELETE', `name=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WH}`)
}

let userN = 0
async function makeUser(perms, wh, cats = []) {
  const jid = randomUUID(), eid = randomUUID(), pw = 'Gem2s!' + randomUUID().slice(0, 10)
  const tag = `${T}U${++userN}`, email = `${tag.toLowerCase()}-${randomUUID().slice(0, 6)}@test.local`
  await restWrite('JobTitle', 'POST', null, { id: jid, name: tag, updated_at: now(), module_permissions: perms })
  await restWrite('Employee', 'POST', null, {
    id: eid, employee_code: tag, name: tag, email, password: await bcrypt.hash(pw, 10),
    is_active: true, job_title_id: jid, warehouse_id: wh, warehouse_scope: 'ASSIGNED',
    allowed_categories: cats, updated_at: now(),
  })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: wh })
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }),
  })
  const tk = (await res.json().catch(() => null))?.data?.token
  return async (p, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${p}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    return { s: r.status, j: await r.json().catch(() => null) }
  }
}

await cleanup()
try {
  await restWrite('Warehouse', 'POST', null, {
    id: WH, code: `${T}W`, name: `${T} Kho thử`, warehouse_type: 'CENTRAL',
    inventory_mode: 'QR', is_active: true, updated_at: now(),
  })
  const VT1 = randomUUID(), VT2 = randomUUID(), VT3 = randomUUID()
  await restWrite('VehicleType', 'POST', null, [
    { id: VT1, code: `${T}VT1`, name: `${T} Loại 1`, is_active: true, updated_at: now() },
    { id: VT2, code: `${T}VT2`, name: `${T} Loại 2`, is_active: true, updated_at: now() },
    { id: VT3, code: `${T}VT3`, name: `${T} Loại 3`, is_active: true, updated_at: now() },
  ])

  // ── [1] CA BIÊN QUYỀN LOẠI HÀNG Ở updateSlotTemplate: user chỉ có FG01 sửa khung của PM01 bằng cách gửi cargo_type='FG01' ──
  const bPm = await api('/tms/slot-templates/batch', 'POST', {
    warehouse_id: WH, vehicle_type_id: VT1, cargo_type: 'PM01', days_of_week: [dow],
    time_slots: [{ time_from: '08:00', time_to: '09:00', max_vehicles: 3 }],
  })
  const gen1 = await api('/tms/slots/generate', 'POST', { warehouse_id: WH, dates: [D1] })
  const pmTpl = (await restAll('SlotTemplate', `select=*&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT1}&cargo_type=eq.PM01`))[0]
  const pmSlotsBefore = await restAll('DeliverySlot', `select=id,cargo_type&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT1}&cargo_type=eq.PM01&date=eq.${D1}`)
  const uFg = await makeUser({ tms_slots: ['view', 'create', 'edit', 'delete'] }, WH, ['FG01'])
  const hijack = await uFg(`/tms/slot-templates/${pmTpl.id}`, 'PUT', { cargo_type: 'FG01', max_vehicles: 9 })
  const pmTplAfter = (await restAll('SlotTemplate', `select=id,cargo_type,max_vehicles&id=eq.${pmTpl.id}`))[0]
  const pmSlotsAfter = await restAll('DeliverySlot', `select=id,cargo_type&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT1}&cargo_type=eq.PM01&date=eq.${D1}`)
  check('[1] User chỉ có FG01 gọi PUT sửa khung PM01 sang FG01 phải bị chặn 403',
    hijack.s === 403 && pmTplAfter?.cargo_type === 'PM01' && pmSlotsAfter.length === 1,
    `http=${err(hijack)} tpl_cargo=${pmTplAfter?.cargo_type} max=${pmTplAfter?.max_vehicles} pmSlots=${pmSlotsBefore.length}->${pmSlotsAfter.length}`)

  // ── [2] ĐUA GHI batchUpsertSlotTemplates KHI TẠO CỤM MỚI / THÊM KHUNG MỚI ──
  const raceBatch = await Promise.all(Array.from({ length: 4 }, () =>
    api('/tms/slot-templates/batch', 'POST', {
      warehouse_id: WH, vehicle_type_id: VT2, cargo_type: 'FG01', days_of_week: [dow],
      time_slots: [{ time_from: '08:00', time_to: '09:00', max_vehicles: 2 }],
    }),
  ))
  await api('/tms/slots/generate', 'POST', { warehouse_id: WH, dates: [D2] })
  const dupTpls = await restAll('SlotTemplate', `select=id,time_from,time_to,max_vehicles,is_active&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT2}&cargo_type=eq.FG01&day_of_week=eq.${dow}`)
  const dupSlots = await restAll('DeliverySlot', `select=id,template_id,time_from,time_to,max_vehicles&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT2}&cargo_type=eq.FG01&date=eq.${D2}`)
  check('[2] 4 lời gọi POST /slot-templates/batch đồng thời trên cụm mới chỉ được tạo 1 SlotTemplate và 1 DeliverySlot',
    dupTpls.length === 1 && dupSlots.length === 1,
    `http=${raceBatch.map(r => r.s)} tpls=${dupTpls.length} slots=${dupSlots.length} sumMax=${dupSlots.reduce((s, x) => s + x.max_vehicles, 0)}`)

  // ── [3] ĐUA GHI createSlotTemplate (cửa lẻ) ──
  const raceSingle = await Promise.all(Array.from({ length: 4 }, () =>
    api('/tms/slot-templates', 'POST', {
      warehouse_id: WH, vehicle_type_id: VT2, cargo_type: 'PM01', days_of_week: [dow],
      time_from: '10:00', time_to: '11:00', max_vehicles: 3,
    }),
  ))
  const singleTpls = await restAll('SlotTemplate', `select=id&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT2}&cargo_type=eq.PM01&day_of_week=eq.${dow}&time_from=eq.10:00`)
  check('[3] 4 lời gọi POST /slot-templates (cửa lẻ) đồng thời chỉ được tạo 1 SlotTemplate',
    singleTpls.length === 1,
    `http=${raceSingle.map(r => r.s)} tpls=${singleTpls.length}`)

  // ── [4] updateSlotTemplate gửi cargo_type: "" (chuỗi rỗng) ──
  const b3 = await api('/tms/slot-templates/batch', 'POST', {
    warehouse_id: WH, vehicle_type_id: VT3, cargo_type: 'FG01', days_of_week: [dow],
    time_slots: [{ time_from: '08:00', time_to: '09:00', max_vehicles: 2 }],
  })
  await api('/tms/slots/generate', 'POST', { warehouse_id: WH, dates: [D1] })
  const t3 = (await restAll('SlotTemplate', `select=id&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT3}&cargo_type=eq.FG01`))[0]
  const uEmpty = await api(`/tms/slot-templates/${t3.id}`, 'PUT', { cargo_type: '' })
  const t3After = (await restAll('SlotTemplate', `select=id,cargo_type,is_active&id=eq.${t3.id}`))[0]
  const s3After = await restAll('DeliverySlot', `select=id,cargo_type&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT3}&date=eq.${D1}`)
  check('[4] PUT /slot-templates/:id với cargo_type="" không được lưu chuỗi rỗng hoặc làm mất DeliverySlot',
    uEmpty.s === 400 || (t3After?.cargo_type === 'ALL' && s3After.length === 1),
    `http=${err(uEmpty)} tpl_cargo=${JSON.stringify(t3After?.cargo_type)} slots_D1=${s3After.length}`)

  // ── [5] POST /slot-templates/batch quyền create trên cụm ĐÃ BỊ XOÁ MỀM (chỉ còn mẫu is_active=false) ──
  // Tạo slot quá khứ cho mẫu của VT3 để xoá cụm thành xoá mềm (is_active=false)
  await restWrite('SlotTemplate', 'PATCH', `id=eq.${t3.id}`, { cargo_type: 'FG02', is_active: true })
  await restWrite('DeliverySlot', 'POST', null, {
    id: randomUUID(), template_id: t3.id, warehouse_id: WH, vehicle_type_id: VT3, cargo_type: 'FG02',
    date: D_PAST, time_from: '08:00', time_to: '09:00', max_vehicles: 2, booked_count: 0, status: 'OPEN',
    created_at: now(), updated_at: now(),
  })
  const delCluster = await api(`/tms/slot-templates/cluster?warehouse_id=${WH}&vehicle_type_id=${VT3}&cargo_type=FG02`, 'DELETE')
  const t3Soft = (await restAll('SlotTemplate', `select=id,is_active&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT3}&cargo_type=eq.FG02`))
  const uCreateOnly = await makeUser({ tms_slots: ['view', 'create'] }, WH)
  const recreate = await uCreateOnly('/tms/slot-templates/batch', 'POST', {
    warehouse_id: WH, vehicle_type_id: VT3, cargo_type: 'FG02', days_of_week: [dow],
    time_slots: [{ time_from: '08:00', time_to: '09:00', max_vehicles: 4 }],
  })
  check('[5] Cụm đã xoá mềm (0 mẫu active): user chỉ có quyền create tạo lại cụm',
    recreate.s === 200,
    `del=${err(delCluster)} softRows=${t3Soft.length}(active=${t3Soft.filter(x => x.is_active).length}) recreate=${err(recreate)}`)

  // ── [6] POST /slot-templates (thêm lẻ) có áp xuống ngày tương lai đã sinh lịch không? ──
  const addSingle = await api('/tms/slot-templates', 'POST', {
    warehouse_id: WH, vehicle_type_id: VT2, cargo_type: 'FG01', days_of_week: [dow],
    time_from: '15:00', time_to: '16:00', max_vehicles: 2,
  })
  const d2Slots15 = await restAll('DeliverySlot', `select=id,time_from&warehouse_id=eq.${WH}&vehicle_type_id=eq.${VT2}&cargo_type=eq.FG01&date=eq.${D2}&time_from=eq.15:00`)
  check('[6] POST /slot-templates (thêm lẻ) áp ngay xuống ngày tương lai D2 đã sinh lịch (như cửa lưới)',
    addSingle.s === 201 && d2Slots15.length === 1,
    `add=${err(addSingle)} D2_slot_15h=${d2Slots15.length}`)

  // ── [7] slotShapeError chấp nhận giờ vô nghĩa 25:99–26:00 ──
  const badHour = await api('/tms/slot-templates', 'POST', {
    warehouse_id: WH, vehicle_type_id: VT3, cargo_type: 'ALL', days_of_week: [dow],
    time_from: '25:99', time_to: '26:00', max_vehicles: 1,
  })
  check('[7] Giờ vô nghĩa 25:99–26:00 phải bị chặn 400',
    badHour.s === 400,
    `http=${err(badHour)}`)
} finally {
  await cleanup()
  const left =
    (await restAll('Warehouse', `select=id&id=eq.${WH}`)).length +
    (await restAll('SlotTemplate', `select=id&warehouse_id=eq.${WH}`)).length +
    (await restAll('DeliverySlot', `select=id&warehouse_id=eq.${WH}`)).length +
    (await restAll('VehicleType', `select=id&code=like.${T}*`)).length +
    (await restAll('Employee', `select=id&employee_code=like.${T}*`)).length
  check('[99] Dọn sạch 0 sót', left === 0, `còn ${left}`)
}
finish('t2-slots')
