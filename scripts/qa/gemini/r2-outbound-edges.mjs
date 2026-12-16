// R2-3 — Kiểm lại commit 7cfdc370 (OUT-09/12/18/20: chuyến đã đóng đứng yên + phiếu Cân Nhập không ghép chuyến xuất).
// Ba nghi vấn sót cửa:
//   [1] POST /wms/outbound/:id/unassign không kiểm status ⇒ chuyến đã CANCELLED (có assigned_at, chưa started_at) bị hồi sinh về PENDING.
//   [2] POST /wms/outbound/:id/weigh-waive (và gate-waive / DELETE) không kiểm status ⇒ sửa được dấu vết duyệt trên chuyến đã COMPLETED.
//   [3] startGDO → checkWeighGate không lọc direction 'Cân Nhập' ⇒ xe có phiếu Cân Nhập vượt qua require_weigh_on_start và tự gắn phiếu Cân Nhập vào chuyến xuất (matched_by='auto-start').
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, restAll, restWrite, api } from '../lib.mjs'

const TAG = 'GEMR2C'
await login()
const now = () => new Date().toISOString()
const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)

async function clean() {
  for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)) {
    await restWrite('WeighTicket', 'DELETE', `gdo_id=eq.${g.id}`).catch(() => {})
    await restWrite('wms_tasks', 'DELETE', `gdo_id=eq.${g.id}`).catch(() => {})
    for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
      await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`).catch(() => {})
      await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`).catch(() => {})
    }
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`).catch(() => {})
  }
  await restWrite('WeighTicket', 'DELETE', `station_code=eq.${TAG}`).catch(() => {})
  for (const w of await restAll('Warehouse', `select=id&code=like.${TAG}*`)) {
    await restWrite('Warehouse', 'DELETE', `id=eq.${w.id}`).catch(() => {})
  }
}
await clean()

const wh = FIX.WH_QR
const gCancel = randomUUID(), gDone = randomUUID()
const whTest = randomUUID(), gWeigh = randomUUID(), tkWeigh = randomUUID()
const plate = '29C99203'

try {
  // [1] Chuyến CANCELLED đã từng giao đơn (assigned_at != null, started_at = null)
  await restWrite('GroupDeliveryOrder', 'POST', '', [{
    id: gCancel, group_code: `${TAG}-CAN`, warehouse_id: wh.id, status: 'CANCELLED',
    planned_date: today, delivery_date: today, assigned_at: now(), started_at: null, updated_at: now(),
  }])
  const rUn = await api(`/wms/outbound/${gCancel}/unassign`, 'POST', {})
  const dbCan = (await restAll('GroupDeliveryOrder', `select=status,assigned_at&id=eq.${gCancel}`))[0]
  console.log(`  [MEASURE 1] unassign CANCELLED trip: http=${rUn.s} · DB status=${dbCan?.status} assigned_at=${dbCan?.assigned_at}`)
  check('[1] Gỡ giao đơn chuyến đã huỷ ⇒ 409, không hồi sinh',
    rUn.s === 409 && dbCan?.status === 'CANCELLED', `http=${rUn.s} dbStatus=${dbCan?.status}`)

  // [2] Chuyến COMPLETED → gọi weigh-waive
  await restWrite('GroupDeliveryOrder', 'POST', '', [{
    id: gDone, group_code: `${TAG}-DONE`, warehouse_id: wh.id, status: 'COMPLETED',
    planned_date: today, delivery_date: today, started_at: now(), completed_at: now(),
    license_plate: '29C99202', updated_at: now(),
  }])
  const rW = await api(`/wms/outbound/${gDone}/weigh-waive`, 'POST', { reason: `${TAG} tamper` })
  const dbDone = (await restAll('GroupDeliveryOrder', `select=status,weigh_waived_at,weigh_waive_reason&id=eq.${gDone}`))[0]
  console.log(`  [MEASURE 2] weigh-waive COMPLETED trip: http=${rW.s} · DB reason=${dbDone?.weigh_waive_reason}`)
  check('[2] Duyệt bỏ qua cân trên chuyến đã hoàn thành ⇒ 409, không ghi vết',
    rW.s === 409 && !dbDone?.weigh_waive_reason, `http=${rW.s} reason=${dbDone?.weigh_waive_reason}`)

  // [3] Kho bật require_weigh_on_start + phiếu cân chiều 'Cân Nhập' → startGDO
  await restWrite('Warehouse', 'POST', '', [{
    id: whTest, code: `${TAG}WH`, name: `${TAG} Kho cân`, inventory_mode: 'QTY',
    require_weigh_on_start: true, require_gate_on_start: false, is_active: true, updated_at: now(),
  }])
  await restWrite('GroupDeliveryOrder', 'POST', '', [{
    id: gWeigh, group_code: `${TAG}-WG`, warehouse_id: whTest, status: 'PENDING',
    planned_date: today, delivery_date: today, updated_at: now(),
  }])
  await restWrite('WeighTicket', 'POST', '', [{
    id: tkWeigh, station_code: TAG, source_id: 9920301, ticket_no: `${TAG}-T1`,
    warehouse_id: whTest, weigh_date: today, license_plate: plate, license_plate_norm: plate,
    direction: 'Cân Nhập', is_complete: false, in_time: now(), updated_at: now(),
  }])
  const rStart = await api(`/wms/outbound/${gWeigh}/start`, 'POST', { license_plate: plate })
  const dbWg = (await restAll('GroupDeliveryOrder', `select=status,license_plate&id=eq.${gWeigh}`))[0]
  const dbTk = (await restAll('WeighTicket', `select=gdo_id,matched_by,direction&id=eq.${tkWeigh}`))[0]
  console.log(`  [MEASURE 3] startGDO với phiếu Cân Nhập: http=${rStart.s} · GDO status=${dbWg?.status} · Ticket gdo_id=${dbTk?.gdo_id === gWeigh} matched_by=${dbTk?.matched_by} dir=${dbTk?.direction}`)
  check('[3] Phiếu Cân Nhập không qua được cổng cân của chuyến xuất',
    rStart.s === 422 && dbWg?.status === 'PENDING' && !dbTk?.gdo_id,
    `http=${rStart.s} gdoStatus=${dbWg?.status} tkGdo=${dbTk?.gdo_id} matched_by=${dbTk?.matched_by}`)
} finally {
  await clean()
  const left = (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)).length
    + (await restAll('WeighTicket', `select=id&station_code=eq.${TAG}`)).length
    + (await restAll('Warehouse', `select=id&code=like.${TAG}*`)).length
  console.log(`  [CLEANUP] ${TAG} còn sót = ${left}`)
}
finish('R2-OUTBOUND-EDGES')
