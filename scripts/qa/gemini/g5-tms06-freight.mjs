// TMS-06: Sai cước thực xuất ACTUAL khi cartons_scanned=0, im lặng khi phường thiếu cước, cộng đúp phụ phí
import { randomUUID } from 'node:crypto'
import { login, api, check, finish, FIX, resolveFixtures, restAll, restWrite } from '../lib.mjs'

const TAG = 'GEM_G5_06'
const now = () => new Date().toISOString()
const DAY = '2026-12-20'

await login()
await resolveFixtures()

const whId = FIX.WH_QR.id
const [co] = await restAll('TransportCompany', 'select=id,code,name&is_active=eq.true&limit=1')
const [mat] = await restAll('Material', 'select=id,material_code,cartons_per_pallet&cartons_per_pallet=gt.0&limit=1')
const cpp = Number(mat.cartons_per_pallet)

const vmId = randomUUID(), gdoId = randomUUID(), do1Id = randomUUID(), do2Id = randomUUID()
const it1Id = randomUUID(), it2Id = randomUUID()
const tarId = randomUUID(), surGenId = randomUUID(), surSpecId = randomUUID()
const GC = `${TAG}_GC`, DO1 = `${TAG}_DO1`, DO2 = `${TAG}_DO2`
const SHIP1 = `${TAG}S1`, SHIP2 = `${TAG}S2`
const WARD_A = `${TAG}_WA`, WARD_B = `${TAG}_WB`

try {
  // 1. Dòng xe PER_PALLET + 1 bảng cước cho WARD_A (WARD_B cố tình thiếu cước) + 2 phụ phí cùng kind
  await restWrite('vehicle_model', 'POST', '', [{
    id: vmId, sap_code: `${TAG}_VM`, name: `${TAG} Pallet Truck`,
    tariff_unit: 'PER_PALLET', capacity_mode: 'PALLET', max_pallets: 10, is_active: true, updated_at: now(),
  }])
  await restWrite('freight_tariff', 'POST', '', [{
    id: tarId, from_warehouse_id: whId, transport_company_id: co.id, vehicle_model_id: vmId,
    ward_code: WARD_A, price: 1_000_000, distance_km: 50, effective_from: '2026-01-01', effective_to: null, is_active: true, updated_at: now(),
  }])
  await restWrite('freight_surcharge', 'POST', '', [
    { id: surGenId, from_warehouse_id: whId, transport_company_id: co.id, vehicle_model_id: null,
      kind: 'DROP_POINT', amount: 200_000, per: 'PER_TRIP', count_mode: 'ALL_STOPS', min_stops: 2, effective_from: '2026-01-01', is_active: true, updated_at: now() },
    { id: surSpecId, from_warehouse_id: whId, transport_company_id: co.id, vehicle_model_id: vmId,
      kind: 'DROP_POINT', amount: 250_000, per: 'PER_TRIP', count_mode: 'ALL_STOPS', min_stops: 2, effective_from: '2026-01-01', is_active: true, updated_at: now() },
  ])

  // 2. Chuyến COMPLETED (basis=ACTUAL): 2 DO (WARD_A + WARD_B); item 1 quét đủ 1 pallet, item 2 đặt 1 pallet nhưng quét 0
  await restWrite('GroupDeliveryOrder', 'POST', '', [{
    id: gdoId, group_code: GC, warehouse_id: whId, dvvt: co.code, vehicle_model_id: vmId,
    planned_date: DAY, delivery_date: DAY, status: 'COMPLETED', shipto_party: SHIP1, updated_at: now(),
  }])
  await restWrite('OutboundDelivery', 'POST', '', [
    { id: do1Id, gdo_id: gdoId, delivery_code: DO1, updated_at: now() },
    { id: do2Id, gdo_id: gdoId, delivery_code: DO2, updated_at: now() },
  ])
  await restWrite('erp_outbound_orders', 'POST', '', [
    { id: randomUUID(), od_number: DO1, od_item: '10', material_code: mat.material_code, qty_base: cpp, ship_to_code: SHIP1, ward_code: WARD_A, sync_status: 'ACTIVE', updated_at: now() },
    { id: randomUUID(), od_number: DO2, od_item: '10', material_code: mat.material_code, qty_base: cpp, ship_to_code: SHIP2, ward_code: WARD_B, sync_status: 'ACTIVE', updated_at: now() },
  ])
  await restWrite('OutboundItem', 'POST', '', [
    { id: it1Id, do_id: do1Id, material_id: mat.id, material_code_raw: mat.material_code, cartons_ordered: cpp, cartons_scanned: cpp, updated_at: now() },
    { id: it2Id, do_id: do2Id, material_id: mat.id, material_code_raw: mat.material_code, cartons_ordered: cpp, cartons_scanned: 0, updated_at: now() },
  ])

  // 3. Gọi API thật POST /tms/freight/recompute
  const r = await api('/tms/freight/recompute', 'POST', { warehouse_id: whId, date_from: DAY, date_to: DAY })
  check('recompute trả 200', r.s === 200, `s=${r.s} ${JSON.stringify(r.j)}`)

  // 4. Đọc lại từ DB làm chuẩn
  const [gdo] = await restAll('GroupDeliveryOrder', `select=id,freight_estimated,freight_detail&id=eq.${gdoId}`)
  const d = gdo?.freight_detail ?? {}
  const surSum = (d.surcharges ?? []).reduce((a, x) => a + Number(x.total || 0), 0)
  console.log('DB_MEASURED:', JSON.stringify({
    basis: d.basis, pallets: d.pallets, billed_pallets: d.billed_pallets, base: d.base,
    surcharges: d.surcharges, surSum, total: gdo?.freight_estimated,
    wards: d.wards, ward: d.ward, reason: d.reason, missing_wards: d.missing_wards ?? null,
  }))

  check('[BUG-1] ACTUAL cartons_scanned=0 bị tính theo ordered (billed_pallets=2 thay vì 1)', d.basis === 'ACTUAL' && d.billed_pallets === 2, `billed=${d.billed_pallets}`)
  check('[BUG-2] Phường WARD_B thiếu cước nhưng không báo missing_wards và reason=null', d.wards?.includes(WARD_B) && !d.missing_wards && d.reason === null, `reason=${d.reason}`)
  check('[BUG-3] Cộng đúp phụ phí cùng kind DROP_POINT (2 dòng = 450.000 thay vì 250.000)', (d.surcharges ?? []).length === 2 && surSum === 450_000, `count=${d.surcharges?.length} sum=${surSum}`)
} finally {
  await restWrite('OutboundItem', 'DELETE', `id=in.(${it1Id},${it2Id})`).catch(() => {})
  await restWrite('OutboundDelivery', 'DELETE', `id=in.(${do1Id},${do2Id})`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=in.(${DO1},${DO2})`).catch(() => {})
  await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${gdoId}`).catch(() => {})
  await restWrite('freight_surcharge', 'DELETE', `id=in.(${surGenId},${surSpecId})`).catch(() => {})
  await restWrite('freight_tariff', 'DELETE', `id=eq.${tarId}`).catch(() => {})
  await restWrite('vehicle_model', 'DELETE', `id=eq.${vmId}`).catch(() => {})
}

finish('g5-tms06')
