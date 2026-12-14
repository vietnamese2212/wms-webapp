// G5-01 (MỚI): matchWeighTicket cho gắn chéo kho, IDOR gỡ phiếu cân của kho khác khi warehouse_id=null, và đua C8 cướp phiếu cân
import { randomUUID } from 'node:crypto'
import { login, api, check, finish, BASE, resolveFixtures, restAll, restWrite } from '../lib.mjs'

const TAG = 'GEM_G5_N1'
const now = () => new Date().toISOString()
const DAY = '2026-12-21'

await login()
await resolveFixtures()
const bcrypt = (await import('../../../backend/node_modules/bcrypt/bcrypt.js')).default
const whs = await restAll('Warehouse', 'select=id,code&is_active=eq.true&parent_warehouse_id=is.null&limit=2')
const whA = whs[0], whB = whs[1]

const jtId = randomUUID(), empId = randomUUID(), uwaId = randomUUID()
const gdoA = randomUUID(), gdoB = randomUUID()
const tkCross = randomUUID(), tkNull = randomUUID(), tkRace = randomUUID()
const email = `${TAG.toLowerCase()}@test.local`, pw = 'GemTest#1234'

try {
  // 1. User chỉ thuộc kho A, có quyền weigh_station.match
  await restWrite('JobTitle', 'POST', '', [{
    id: jtId, name: `${TAG} CanWhA`, updated_at: now(),
    module_permissions: { weigh_station: ['view', 'match'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: empId, employee_code: `${TAG}01`, name: `${TAG} NV WhA`, email,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jtId,
    warehouse_id: whA.id, warehouse_scope: 'ASSIGNED', updated_at: now(),
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: uwaId, employee_id: empId, warehouse_id: whA.id }])

  // 2. 2 chuyến (whA, whB) + 3 phiếu cân
  await restWrite('GroupDeliveryOrder', 'POST', '', [
    { id: gdoA, group_code: `${TAG}_GA`, warehouse_id: whA.id, planned_date: DAY, delivery_date: DAY, status: 'IN_PROGRESS', updated_at: now() },
    { id: gdoB, group_code: `${TAG}_GB`, warehouse_id: whB.id, planned_date: DAY, delivery_date: DAY, status: 'IN_PROGRESS', updated_at: now() },
  ])
  await restWrite('WeighTicket', 'POST', '', [
    { id: tkCross, station_code: `${TAG}_ST`, source_id: 1, warehouse_id: whA.id, gdo_id: null, license_plate: '29A10001', updated_at: now() },
    { id: tkNull,  station_code: `${TAG}_ST`, source_id: 2, warehouse_id: null,   gdo_id: gdoB, license_plate: '29A10002', updated_at: now() },
    { id: tkRace,  station_code: `${TAG}_ST`, source_id: 3, warehouse_id: whA.id, gdo_id: null, license_plate: '29A10003', updated_at: now() },
  ])

  // 3. [BUG-1] Gắn chéo kho: phiếu cân whA gắn vào chuyến whB
  const rCross = await api(`/wms/weigh-tickets/${tkCross}/match`, 'PATCH', { gdo_id: gdoB })
  const [tkCrossDb] = await restAll('WeighTicket', `select=id,warehouse_id,gdo_id&id=eq.${tkCross}`)

  // 4. [BUG-2] IDOR: user chỉ thuộc whA gỡ phiếu cân (warehouse_id=null) đang gắn chuyến whB
  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: pw }),
  })
  const tk = (await lr.json())?.data?.token
  const rUnmatch = await fetch(`${BASE}/api/wms/weigh-tickets/${tkNull}/match`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
    body: JSON.stringify({ gdo_id: null }),
  })
  const [tkNullDb] = await restAll('WeighTicket', `select=id,gdo_id&id=eq.${tkNull}`)

  // 5. [BUG-3] Đua C8: 8 request song song gắn cùng phiếu cân tkRace cho 2 chuyến khác nhau (gdoA vs gdoB)
  const targets = [gdoA, gdoB, gdoA, gdoB, gdoA, gdoB, gdoA, gdoB]
  const raceRes = await Promise.all(targets.map(g => api(`/wms/weigh-tickets/${tkRace}/match`, 'PATCH', { gdo_id: g }).then(r => ({ g, s: r.s }))))
  const okA = raceRes.filter(x => x.g === gdoA && x.s === 200).length
  const okB = raceRes.filter(x => x.g === gdoB && x.s === 200).length
  const [tkRaceDb] = await restAll('WeighTicket', `select=id,gdo_id&id=eq.${tkRace}`)

  console.log('DB_MEASURED:', JSON.stringify({
    crossWh: { s: rCross.s, ticketWh: tkCrossDb?.warehouse_id, matchedGdo: tkCrossDb?.gdo_id, gdoBWh: whB.id },
    idorUnmatch: { s: rUnmatch.status, gdoAfter: tkNullDb?.gdo_id },
    race: { okA, okB, statuses: raceRes.map(x => `${x.g === gdoA ? 'A' : 'B'}:${x.s}`), finalGdo: tkRaceDb?.gdo_id },
  }))

  check('[BUG-1] Gắn chéo kho: phiếu cân whA gắn được vào chuyến whB', rCross.s === 200 && tkCrossDb?.gdo_id === gdoB, `s=${rCross.s}`)
  check('[BUG-2] IDOR: user whA gỡ được phiếu cân đang gắn chuyến whB', rUnmatch.status === 200 && tkNullDb?.gdo_id === null, `s=${rUnmatch.status}`)
  check('[BUG-3] Đua C8: cả 2 chuyến A và B cùng nhận 200 trên 1 phiếu cân', okA > 0 && okB > 0, `okA=${okA} okB=${okB}`)
} finally {
  await restWrite('WeighTicket', 'DELETE', `station_code=eq.${TAG}_ST`).catch(() => {})
  await restWrite('GroupDeliveryOrder', 'DELETE', `id=in.(${gdoA},${gdoB})`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `id=eq.${uwaId}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${empId}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jtId}`).catch(() => {})
}

finish('g5-new01')
