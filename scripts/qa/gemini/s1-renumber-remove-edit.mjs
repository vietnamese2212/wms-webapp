// GEMINI NHÓM 1 (commit e3a51255) — Script 1: SAP-08 (đổi số / gỡ DO xe đã chốt), SAP-09 (tách 1→N), xe mở khoá, Ngoài app, thuê kế hoạch.
// Dữ liệu thử mang tag GEM1*, dọn sạch trong finally và kiểm 0 sót.
import { login, api, restAll, restWrite, resolveFixtures, FIX, check, finish } from '../lib.mjs'

const PACK = 'gemini/s1-renumber-remove-edit'
const DAY = '2027-04-16'
const DAY2 = '2027-04-17'
const WH_ID = '6e610000-0000-4000-8000-000000000001'
const WH_CODE = 'GEM1WH'
const PLANT = 'GEM1P'
const PREFIX = `${WH_CODE}_X_160427_`
const W1 = 'GEM1-W1', W2 = 'GEM1-W2', REGION = 'GEM1R'
const SAP_VM = 'GEM1V09'
const CO_DA = 'GEM1DA', CO_HA = 'GEM1HA'
const OD1 = 'GEM1OD1', OD2 = 'GEM1OD2', OD3 = 'GEM1OD3'
const SPB = 'GEM1SPB', SPC = 'GEM1SPC'
const SHIP1 = 'GEM1SH1', SHIP2 = 'GEM1SH2', SHIP3 = 'GEM1SH3'
const nowIso = () => new Date().toISOString()

await login()
await resolveFixtures()

const mat = (await restAll('Material', `select=id,units_per_carton,cartons_per_pallet,base_unit,entry_unit&material_code=eq.${FIX.MAT_POOL}`))[0]
const perPallet = Number(mat.units_per_carton) * Number(mat.cartons_per_pallet)
const XEPALLET = ((await api('/tms/vehicle-types')).j?.data ?? []).find(p => p.code === 'XEPALLET')

async function cleanupTrips() {
  const gdos = await restAll('GroupDeliveryOrder', `select=id&group_code=like.${PREFIX}*`)
  const gids = gdos.map(g => g.id)
  if (gids.length) {
    const csv = `(${gids.join(',')})`
    const dos = await restAll('OutboundDelivery', `select=id&gdo_id=in.${csv}`)
    if (dos.length) {
      const doCsv = `(${dos.map(d => d.id).join(',')})`
      const items = await restAll('OutboundItem', `select=id&do_id=in.${doCsv}`)
      if (items.length) await restWrite('OutboundScanEntry', 'DELETE', `item_id=in.(${items.map(i => i.id).join(',')})`).catch(() => {})
      await restWrite('OutboundItem', 'DELETE', `do_id=in.${doCsv}`).catch(() => {})
      await restWrite('OutboundDelivery', 'DELETE', `gdo_id=in.${csv}`).catch(() => {})
    }
    await restWrite('wms_tasks', 'DELETE', `gdo_id=in.${csv}`).catch(() => {})
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=in.${csv}`).catch(() => {})
  }
  await restWrite('reconcile_tasks', 'DELETE', `group_code=like.${PREFIX}*`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `group_code=like.${PREFIX.replace(/_$/, '')}*`).catch(() => {})
  for (const o of await restAll('TmsOrder', `select=id&order_code=like.${PREFIX}*`)) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`).catch(() => {})
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`).catch(() => {})
  }
  await restWrite('khvc_lines', 'DELETE', `group_code=like.${PREFIX}*`).catch(() => {})
  await restWrite('dispatch_plan', 'DELETE', `warehouse_id=eq.${WH_ID}`).catch(() => {})
  await restWrite('dispatch_od_hold', 'DELETE', `warehouse_id=eq.${WH_ID}`).catch(() => {})
  await restWrite('dispatch_od_outside', 'DELETE', `warehouse_id=eq.${WH_ID}`).catch(() => {})
  await restWrite('dispatch_od_segment', 'DELETE', `warehouse_id=eq.${WH_ID}`).catch(() => {})
  await restWrite('od_lineage', 'DELETE', `old_od=like.GEM1*`).catch(() => {})
}

async function cleanupAll() {
  await cleanupTrips()
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.GEM1*`).catch(() => {})
  await restWrite('Customer', 'DELETE', `ship_to_code=like.GEM1*`).catch(() => {})
  await restWrite('freight_tariff', 'DELETE', `ward_code=like.GEM1*`).catch(() => {})
  const vms = await restAll('vehicle_model', `select=id&sap_code=like.GEM1*`)
  if (vms.length) {
    await restWrite('freight_tariff', 'DELETE', `vehicle_model_id=in.(${vms.map(v => v.id).join(',')})`).catch(() => {})
    await restWrite('vehicle_model', 'DELETE', `id=in.(${vms.map(v => v.id).join(',')})`).catch(() => {})
  }
  await restWrite('carrier_allocation', 'DELETE', `from_warehouse_id=eq.${WH_ID}`).catch(() => {})
  const cos = await restAll('TransportCompany', `select=id&code=in.(${CO_DA},${CO_HA})`)
  if (cos.length) {
    const ids = cos.map(c => c.id).join(',')
    await restWrite('freight_tariff', 'DELETE', `transport_company_id=in.(${ids})`).catch(() => {})
    await restWrite('TransportCompany', 'DELETE', `id=in.(${ids})`).catch(() => {})
  }
  await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${WH_ID}`).catch(() => {})
  await restWrite('Location', 'DELETE', `warehouse_id=eq.${WH_ID}`).catch(() => {})
  await restWrite('Warehouse', 'DELETE', `id=eq.${WH_ID}`).catch(() => {})
}

await cleanupAll()

const planOf = async (id) => (await api(`/tms/dispatch/plans/${id}`)).j?.data
const mkPlan = async (body) => {
  const c = await api('/tms/dispatch/plan', 'POST', body)
  if (c.s !== 201) return c
  const r = await api(`/tms/dispatch/plans/${c.j.data.id}/reoptimize`, 'POST', { review_all: true })
  if (r.s === 422 && r.j?.error?.code === 'NOTHING_TO_OPTIMIZE') return c
  if (r.s !== 200) return { s: r.s, j: r.j }
  return { s: 201, j: { ...r.j, data: { ...r.j.data, in_plan: c.j.data.in_plan } } }
}
const tripOfOd = (plan, od) => plan?.trips?.find(t => t.ods.some(o => o.od_number === od))

try {
  // ── Setup fixture GEM1 ──
  const t0 = nowIso()
  await restWrite('Warehouse', 'POST', null, {
    id: WH_ID, code: WH_CODE, name: 'GEM1 Kho kiểm thử', warehouse_type: 'CENTRAL',
    inventory_mode: 'QR', sap_plant: PLANT, is_active: true, updated_at: t0,
  })
  const loc = (await restWrite('Location', 'POST', null, {
    id: crypto.randomUUID(), location_code: 'GEM1-L1', row: 'GEM1', shelf: '1', sub_code: '1',
    warehouse_id: WH_ID, kind: 'STORAGE', is_active: true, categories: [], updated_at: t0,
  }))[0]
  await restWrite('InventoryEntry', 'POST', null, {
    id: crypto.randomUUID(), pallet_code: 'GEM1-P1', material_id: mat.id, warehouse_id: WH_ID,
    location_id: loc.id, cartons_imported: perPallet * 20, cartons_remaining: perPallet * 20,
    status: 'IN_STOCK', import_date: '2026-01-01', updated_at: t0,
  })

  const [rDa, rHa] = await Promise.all([
    api('/tms/transport-companies', 'POST', { code: CO_DA, name: 'GEM1 ĐVVT DA', type: 'ĐVVT' }),
    api('/tms/transport-companies', 'POST', { code: CO_HA, name: 'GEM1 ĐVVT HA', type: 'ĐVVT' }),
  ])
  const DA = rDa.j.data, HA = rHa.j.data
  const conds = (await restAll('LookupValue', 'select=value&type=eq.storage_condition')).map(x => x.value)
  const vmRes = await api('/tms/vehicle-models', 'POST', {
    sap_code: SAP_VM, name: 'GEM1 Xe 9P', parent_type_id: XEPALLET.id,
    storage_conditions: conds, capacity_mode: 'PALLET', max_pallets: 9,
    tariff_unit: 'PER_PALLET', max_drops: 3, allow_multi_vehicle: false,
  })
  const VM = vmRes.j?.data
  if (!VM?.id) throw new Error(`VM failed: ${vmRes.s} ${JSON.stringify(vmRes.j)}`)
  for (const [co, ward, price] of [[DA, W1, 200_000], [HA, W1, 250_000], [DA, W2, 220_000], [HA, W2, 210_000]]) {
    const tr = await api('/tms/freight/tariffs', 'POST', {
      from_warehouse_id: WH_ID, transport_company_id: co.id,
      vehicle_model_id: VM.id, ward_code: ward, price, distance_km: 20,
    })
    if (tr.s !== 201) throw new Error(`Tariff failed: ${tr.s} ${JSON.stringify(tr.j)}`)
  }
  const ALLV = { '*': [VM.id] }
  for (const [code, ward] of [[SHIP1, W1], [SHIP2, W1], [SHIP3, W2]]) {
    await restWrite('Customer', 'POST', null, {
      id: crypto.randomUUID(), ship_to_code: code, name: `Khách ${code}`,
      ward_code: ward, region_code: REGION, dispatch_vehicles: ALLV,
      max_customers_per_trip: 3, is_active: true, auto_created: true, updated_at: t0,
    })
  }
  const mkOd = (od, ship, ward, pal, so) => restWrite('erp_outbound_orders', 'POST', null, {
    id: crypto.randomUUID(), od_number: od, od_item: '10', so_number: so, so_item: '10',
    plant: PLANT, ship_to_code: ship, ship_to_name: `Khách ${ship}`, ward_code: ward, region_code: REGION,
    material_code: FIX.MAT_POOL, qty_base: pal * perPallet,
    sap_pallets: pal, gross_weight_kg: pal * 500, delivery_date: DAY, flow: 'SALE',
    source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
  })
  await mkOd(OD1, SHIP1, W1, 4, 'GEM1SO1')
  await mkOd(OD2, SHIP2, W1, 3, 'GEM1SO2')
  await mkOd(OD3, SHIP3, W2, 3, 'GEM1SO3')

  // ── H1: outsideOdsInner trên xe đã chốt đang mở khoá (còn xe đã chốt khác) → syncPlanStatus chốt nhầm CONFIRMED khi khvc_lines còn xe ma! ──
  {
    const p = await mkPlan({ warehouse_id: WH_ID, plan_date: DAY })
    const pid = p.j?.data?.id
    const cf = await api(`/tms/dispatch/plans/${pid}/confirm`, 'POST', {})
    const P0 = await planOf(pid)
    const tA = tripOfOd(P0, OD1), tC = tripOfOd(P0, OD3)
    const gcC = tC?.group_code
    // Mở khoá xe C (chỉ có OD3), giữ xe A CONFIRMED
    const ro = await api(`/tms/dispatch/plans/${pid}/reopen`, 'POST', { trip_ids: [tC.id] })
    const out = await api(`/tms/dispatch/plans/${pid}/outside`, 'POST', { od_numbers: [OD3], reason: 'GEM1 tự đi' })
    const planDb = (await restAll('dispatch_plan', `select=status&id=eq.${pid}`))[0]
    const editDb = await restAll('dispatch_plan_edit', `select=plan_id&plan_id=eq.${pid}`)
    const khvcC = await restAll('khvc_lines', `select=id,do_no,group_code&group_code=eq.${gcC}&sync_status=neq.OBSOLETE`)
    const gdoC = await restAll('GroupDeliveryOrder', `select=id,status,plan_dropped&group_code=eq.${gcC}`)
    const tripC = await restAll('dispatch_trip', `select=id,status&id=eq.${tC.id}`)
    console.log('[H1]', { cf: cf.s, ro: ro.s, out: out.s, planStatus: planDb?.status, editRows: editDb.length, tripC: tripC.length, khvcC: khvcC.length, gdoC })
    check('H1. Ngoài app rút hết đơn của xe đã chốt đang mở khoá (còn xe A đã chốt): plan.status KHÔNG bị đặt CONFIRMED khi xe C vẫn còn sống ở khvc_lines/GDO',
      planDb?.status !== 'CONFIRMED' || (khvcC.length === 0 && editDb.length === 0),
      `plan.status=${planDb?.status} editRows=${editDb.length} tripC=${tripC.length} khvcC=${khvcC.length} gdoC=${JSON.stringify(gdoC)}`)
    // Thử Lưu lại xem confirmPlan có dọn được không
    const sv = await api(`/tms/dispatch/plans/${pid}/confirm`, 'POST', {})
    const khvcAfter = await restAll('khvc_lines', `select=id&group_code=eq.${gcC}&sync_status=neq.OBSOLETE`)
    check('H1b. Lưu sau đó ⇒ 200, Kế hoạch xuất của xe đã rút hết đơn được gỡ', sv.s === 200 && khvcAfter.length === 0, `http=${sv.s} ${sv.j?.error?.message ?? ''} còn=${khvcAfter.length}`)
    await cleanupTrips()
  }

  // (H2 — DO chia hai xe — kiểm ở s1-fleet-heal-resync H11; máy ghép không tự chia DO 14 pallet nên ca này không dựng được ở đây)

  // ── H3 & H4: renumberKhvc tách 1→2 (A → B + C), chọn chỉ C ở lại xe, B về TO_POOL + kiểm tra B có điều được ở kế hoạch mới không; + kiểm refresh-pool thiếu ownGcs ──
  {
    const p = await mkPlan({ warehouse_id: WH_ID, plan_date: DAY })
    const pid = p.j?.data?.id
    const cf = await api(`/tms/dispatch/plans/${pid}/confirm`, 'POST', {})
    const P0 = await planOf(pid)
    const tC = tripOfOd(P0, OD3), gcC = tC.group_code
    await mkOd(SPB, SHIP3, W2, 2, 'GEM1SO3')
    await mkOd(SPC, SHIP3, W2, 1, 'GEM1SO3')
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD3}`, { sync_status: 'OBSOLETE', replaced_by_od: SPB, replaced_at: nowIso(), updated_at: nowIso() })
    for (const n of [SPB, SPC]) await restWrite('od_lineage', 'POST', null, { id: crypto.randomUUID(), old_od: OD3, new_od: n, kind: 'SPLIT', so_number: 'GEM1SO3', so_item: '10', updated_at: nowIso() })

    // H5: mở khoá xe C, gọi replace-od OD3 → SPB, rồi gọi refresh-pool xem SPC có về pool hay bị chặn bởi chính gcC!
    const ro = await api(`/tms/dispatch/plans/${pid}/reopen`, 'POST', { trip_ids: [tC.id] })
    const rp = await api(`/tms/dispatch/plans/${pid}/replace-od`, 'POST', { od_number: OD3, new_od: SPB })
    const rf = await api(`/tms/dispatch/plans/${pid}/refresh-pool`, 'POST', {})
    const exRf = (rf.j?.data?.params?.excluded ?? []).filter(x => x.od_number === SPC)
    const inPoolC = (rf.j?.data?.pool ?? []).some(o => o.od_number === SPC)
    console.log('[H5 refresh-pool]', { ro: ro.s, rp: rp.s, rf: rf.s, inPoolC, exRf })
    check('H5. Xe mở khoá đã replace-od A→B: refresh-pool đưa C vào khung chờ (không chặn bởi chính gcC đang sửa)',
      inPoolC && !exRf.some(x => x.kind === 'REDO_DISPATCHED'),
      `inPoolC=${inPoolC} exRf=${JSON.stringify(exRf)}`)

    // Khôi phục lại xe C về OD3 để test H4 (đổi số chọn chỉ SPC, SPB về TO_POOL)
    await api(`/tms/dispatch/plans/${pid}/edit`, 'POST', { action: 'restore' })
    const rn = await api('/tms/dispatch/khvc/renumber', 'POST', { warehouse_id: WH_ID, od_number: OD3, group_code: gcC, new_ods: [SPC] })
    const p2 = await mkPlan({ warehouse_id: WH_ID, plan_date: DAY2 })
    const bOnP2 = !!(p2.j?.data?.trips ?? []).find(t => t.ods.some(o => o.od_number === SPB)) || (p2.j?.data?.pool ?? []).some(o => o.od_number === SPB)
    const bEx2 = (p2.j?.data?.params?.excluded ?? []).filter(x => x.od_number === SPB)
    const edgesAfter = await restAll('od_replacement_edges', `select=old_od,new_od&old_od=eq.${OD3}`)
    console.log('[H4 renumber C only]', { rn: rn.s, toPool: rn.j?.data?.to_pool, bOnP2, bEx2, edgesAfter })
    check('H4. Đổi số A → [C] (B về TO_POOL): B điều được ở kế hoạch mới (không bị REDO_DISPATCHED)',
      rn.s === 200 && bOnP2 && !bEx2.length,
      `rn=${rn.s} bOnP2=${bOnP2} bEx2=${JSON.stringify(bEx2)} edges=${JSON.stringify(edgesAfter)}`)
    if (p2.j?.data?.id) await api(`/tms/dispatch/plans/${p2.j.data.id}`, 'DELETE')

    // H6: Concurrency — bắn song song removeFromKhvc + PATCH /trips/:id trên cùng kế hoạch → kiểm withGroupPlanLease & busy_until nhả sạch
    const tA = tripOfOd(P0, OD1)
    const [c1, c2] = await Promise.all([
      api('/tms/dispatch/khvc/remove', 'POST', { warehouse_id: WH_ID, od_number: SPC, group_code: gcC, reason: 'GEM1 race' }),
      api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { transport_company_id: HA.id }),
    ])
    const leaseLeft = (await restAll('dispatch_plan', `select=busy_until,busy_token&id=eq.${pid}`))[0]
    console.log('[H6 concurrency]', { c1: c1.s, c1e: c1.j?.error?.code, c2: c2.s, c2e: c2.j?.error?.code, leaseLeft })
    check('H6. Bắn song song khvc/remove + PATCH trip: không đua hỏng dữ liệu & nhả busy_until/busy_token = null (SAP-N2)',
      [200, 409].includes(c1.s) && [200, 409].includes(c2.s) && (c1.s === 200 || c2.s === 200) && leaseLeft?.busy_until === null && leaseLeft?.busy_token === null,
      `c1=${c1.s}/${c1.j?.error?.code} c2=${c2.s}/${c2.j?.error?.code} lease=${JSON.stringify(leaseLeft)}`)

    await restWrite('erp_outbound_orders', 'DELETE', `od_number=in.(${SPB},${SPC})`).catch(() => {})
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD3}`, { sync_status: 'ACTIVE', replaced_by_od: null, updated_at: nowIso() })
    await cleanupTrips()
  }
} finally {
  await cleanupAll()
  // Kiểm 0 sót
  const left = {
    wh: (await restAll('Warehouse', `select=id&id=eq.${WH_ID}`)).length,
    od: (await restAll('erp_outbound_orders', `select=id&od_number=like.GEM1*`)).length,
    khvc: (await restAll('khvc_lines', `select=id&group_code=like.${PREFIX}*`)).length,
    plan: (await restAll('dispatch_plan', `select=id&warehouse_id=eq.${WH_ID}`)).length,
    lin: (await restAll('od_lineage', `select=id&old_od=like.GEM1*`)).length,
  }
  console.log('[CLEANUP LEFT]', left)
  check('Dọn sạch 100% dữ liệu GEM1', Object.values(left).every(n => n === 0), JSON.stringify(left))
}

finish(PACK)
