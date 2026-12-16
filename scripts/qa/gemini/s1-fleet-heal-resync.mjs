// GEMINI NHÓM 1 (commit e3a51255) — Script 2: SAP-13 (dispatch_apply_fleet đa xe / cước null / đua đồng thời),
// SAP-N1 (dispatch_trip_khvc_heal trong chế độ Sửa), SAP-N3 (resync-outbound bỏ xe DRAFT + chuyến COMPLETED),
// SAP-09 (dispatch_marked_ods ẩn cả B lẫn C), SAP-08 (DO tách 2 xe đã chốt bị deadlock khi đổi số).
import { login, api, restAll, restWrite, resolveFixtures, FIX, check, finish } from '../lib.mjs'

const PACK = 'gemini/s1-fleet-heal-resync'
const DAY = '2027-04-18'
const WH_ID = '6e610000-0000-4000-8000-000000000002'
const WH_CODE = 'GEM2WH'
const PLANT = 'GEM2P'
const PREFIX = `${WH_CODE}_X_180427_`
const W1 = 'GEM2-W1', W2 = 'GEM2-W2', REGION = 'GEM2R'
const SAP_VM = 'GEM2V09'
const CO_DA = 'GEM2DA', CO_HA = 'GEM2HA', CO_NT = 'GEM2NT'
const OD1 = 'GEM2OD1', OD2 = 'GEM2OD2', OD3 = 'GEM2OD3'
const SPB = 'GEM2SPB', SPC = 'GEM2SPC'
const SHIP1 = 'GEM2SH1', SHIP2 = 'GEM2SH2', SHIP3 = 'GEM2SH3'
const nowIso = () => new Date().toISOString()

await login()
await resolveFixtures()

const mat = (await restAll('Material', `select=id,units_per_carton,cartons_per_pallet&material_code=eq.${FIX.MAT_POOL}`))[0]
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
  await restWrite('od_lineage', 'DELETE', `old_od=like.GEM2*`).catch(() => {})
}

async function cleanupAll() {
  await cleanupTrips()
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.GEM2*`).catch(() => {})
  await restWrite('Customer', 'DELETE', `ship_to_code=like.GEM2*`).catch(() => {})
  await restWrite('freight_tariff', 'DELETE', `ward_code=like.GEM2*`).catch(() => {})
  const vms = await restAll('vehicle_model', `select=id&sap_code=like.GEM2*`)
  if (vms.length) {
    await restWrite('freight_tariff', 'DELETE', `vehicle_model_id=in.(${vms.map(v => v.id).join(',')})`).catch(() => {})
    await restWrite('vehicle_model', 'DELETE', `id=in.(${vms.map(v => v.id).join(',')})`).catch(() => {})
  }
  await restWrite('carrier_allocation', 'DELETE', `from_warehouse_id=eq.${WH_ID}`).catch(() => {})
  const cos = await restAll('TransportCompany', `select=id&code=in.(${CO_DA},${CO_HA},${CO_NT})`)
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
  const t0 = nowIso()
  await restWrite('Warehouse', 'POST', null, {
    id: WH_ID, code: WH_CODE, name: 'GEM2 Kho kiểm thử', warehouse_type: 'CENTRAL',
    inventory_mode: 'QR', sap_plant: PLANT, is_active: true, updated_at: t0,
  })
  const loc = (await restWrite('Location', 'POST', null, {
    id: crypto.randomUUID(), location_code: 'GEM2-L1', row: 'GEM2', shelf: '1', sub_code: '1',
    warehouse_id: WH_ID, kind: 'STORAGE', is_active: true, categories: [], updated_at: t0,
  }))[0]
  await restWrite('InventoryEntry', 'POST', null, {
    id: crypto.randomUUID(), pallet_code: 'GEM2-P1', material_id: mat.id, warehouse_id: WH_ID,
    location_id: loc.id, cartons_imported: perPallet * 20, cartons_remaining: perPallet * 20,
    status: 'IN_STOCK', import_date: '2026-01-01', updated_at: t0,
  })

  const [rDa, rHa, rNt] = await Promise.all([
    api('/tms/transport-companies', 'POST', { code: CO_DA, name: 'GEM2 ĐVVT DA', type: 'ĐVVT' }),
    api('/tms/transport-companies', 'POST', { code: CO_HA, name: 'GEM2 ĐVVT HA', type: 'ĐVVT' }),
    api('/tms/transport-companies', 'POST', { code: CO_NT, name: 'GEM2 ĐVVT KhongCuoc', type: 'ĐVVT' }),
  ])
  const DA = rDa.j.data, HA = rHa.j.data, NT = rNt.j.data
  const conds = (await restAll('LookupValue', 'select=value&type=eq.storage_condition')).map(x => x.value)
  const vmRes = await api('/tms/vehicle-models', 'POST', {
    sap_code: SAP_VM, name: 'GEM2 Xe 9P', parent_type_id: XEPALLET.id,
    storage_conditions: conds, capacity_mode: 'PALLET', max_pallets: 9,
    tariff_unit: 'PER_PALLET', max_drops: 3, allow_multi_vehicle: true,
  })
  const VM = vmRes.j.data
  for (const [co, ward, price] of [[DA, W1, 200_000], [HA, W1, 250_000], [DA, W2, 220_000], [HA, W2, 210_000]]) {
    await api('/tms/freight/tariffs', 'POST', {
      from_warehouse_id: WH_ID, transport_company_id: co.id,
      vehicle_model_id: VM.id, ward_code: ward, price, distance_km: 20,
    })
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
  await mkOd(OD1, SHIP1, W1, 4, 'GEM2SO1')
  await mkOd(OD2, SHIP2, W1, 3, 'GEM2SO2')
  await mkOd(OD3, SHIP3, W2, 3, 'GEM2SO3')

  const p = await mkPlan({ warehouse_id: WH_ID, plan_date: DAY })
  const pid = p.j.data.id
  const cf = await api(`/tms/dispatch/plans/${pid}/confirm`, 'POST', {})
  const P0 = await planOf(pid)
  const tA = tripOfOd(P0, OD1), tC = tripOfOd(P0, OD3)
  const gcA = tA.group_code, gcC = tC.group_code

  // ── H7a: SAP-13 — PATCH /dispatch/trips/:id trên xe đã chốt với thẻ nhiều xe [VM, VM] (extra_vehicle_model_ids: uuid[]) ──
  {
    const mv = await api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { vehicle_model_ids: [VM.id, VM.id] })
    const trDb = (await restAll('dispatch_trip', `select=vehicle_model_id,extra_vehicle_model_ids,freight_estimated&id=eq.${tA.id}`))[0]
    const khDb = await restAll('khvc_lines', `select=vehicle_model_id,extra_vehicle_model_ids&group_code=eq.${gcA}&sync_status=neq.OBSOLETE`)
    const gdoDb = (await restAll('GroupDeliveryOrder', `select=id,vehicle_model_id,freight_estimated,freight_detail&group_code=eq.${gcA}&plan_dropped=eq.false`))[0]
    console.log('[H7a multi-vehicle]', { s: mv.s, err: mv.j?.error, trExtra: trDb?.extra_vehicle_model_ids, khExtra: khDb[0]?.extra_vehicle_model_ids, trF: trDb?.freight_estimated, gdoF: gdoDb?.freight_estimated })
    check('H7a. PATCH xe đã chốt đổi sang thẻ nhiều xe [VM, VM]: dispatch_apply_fleet ghi đúng extra_vehicle_model_ids ở dispatch_trip + khvc_lines và khớp cước GDO',
      mv.s === 200 && (trDb?.extra_vehicle_model_ids ?? []).length === 1 && khDb.every(k => (k.extra_vehicle_model_ids ?? []).length === 1)
      && Number(trDb?.freight_estimated) === Number(gdoDb?.freight_estimated),
      `http=${mv.s} ${mv.j?.error?.message ?? ''} trExtra=${JSON.stringify(trDb?.extra_vehicle_model_ids)} khExtra=${JSON.stringify(khDb[0]?.extra_vehicle_model_ids)} cước=${trDb?.freight_estimated}/${gdoDb?.freight_estimated}`)
    // trả về 1 xe
    await api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { vehicle_model_id: VM.id })
  }

  // ── H7b: SAP-13 — PATCH xe đã chốt đổi sang ĐVVT không có bảng cước → freight_estimated bên GDO phải xoá về null (không giữ cước ĐVVT cũ) ──
  {
    const sw = await api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { transport_company_id: NT.id })
    const trDb = (await restAll('dispatch_trip', `select=transport_company_id,freight_estimated&id=eq.${tA.id}`))[0]
    const gdoDb = (await restAll('GroupDeliveryOrder', `select=dvvt,freight_estimated,freight_detail&group_code=eq.${gcA}&plan_dropped=eq.false`))[0]
    const khDb = await restAll('khvc_lines', `select=dvvt&group_code=eq.${gcA}&sync_status=neq.OBSOLETE`)
    const tmsDb = (await restAll('TmsOrder', `select=ncc_id&order_code=eq.${gcA}&plan_dropped=eq.false`))[0]
    console.log('[H7b no-tariff]', { s: sw.s, trF: trDb?.freight_estimated, gdoF: gdoDb?.freight_estimated, dvvt: gdoDb?.dvvt, ncc: tmsDb?.ncc_id === NT.id })
    check('H7b. Đổi xe đã chốt sang ĐVVT không có cước: 4 sổ khớp ĐVVT mới và GDO.freight_estimated về null (không giữ cước cũ)',
      sw.s === 200 && trDb?.transport_company_id === NT.id && khDb.every(k => k.dvvt === NT.name) && gdoDb?.dvvt === NT.name && tmsDb?.ncc_id === NT.id
      && trDb?.freight_estimated === null && gdoDb?.freight_estimated === null,
      `http=${sw.s} trF=${trDb?.freight_estimated} gdoF=${gdoDb?.freight_estimated} dvvt=${gdoDb?.dvvt} ncc=${tmsDb?.ncc_id === NT.id}`)
  }

  // ── H7c: SAP-13 — 6 lời gọi PATCH đổi ĐVVT đồng thời trên cùng xe đã chốt → 4 sổ luôn khớp nhau 100%, không lệch, nhả lease sạch ──
  {
    const targets = [DA.id, HA.id, DA.id, HA.id, DA.id, HA.id]
    const rs = await Promise.all(targets.map(cid => api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { transport_company_id: cid })))
    const trDb = (await restAll('dispatch_trip', `select=transport_company_id,freight_estimated&id=eq.${tA.id}`))[0]
    const khDb = await restAll('khvc_lines', `select=dvvt&group_code=eq.${gcA}&sync_status=neq.OBSOLETE`)
    const gdoDb = (await restAll('GroupDeliveryOrder', `select=dvvt,freight_estimated&group_code=eq.${gcA}&plan_dropped=eq.false`))[0]
    const tmsDb = (await restAll('TmsOrder', `select=ncc_id&order_code=eq.${gcA}&plan_dropped=eq.false`))[0]
    const planDb = (await restAll('dispatch_plan', `select=busy_until,busy_token&id=eq.${pid}`))[0]
    const wantName = trDb.transport_company_id === DA.id ? DA.name : HA.name
    console.log('[H7c concurrent]', { codes: rs.map(r => r.s), trCo: trDb.transport_company_id === DA.id ? 'DA' : 'HA', kh: khDb[0]?.dvvt, gdo: gdoDb?.dvvt, tmsOk: tmsDb?.ncc_id === trDb.transport_company_id, cước: `${trDb.freight_estimated}/${gdoDb?.freight_estimated}`, lease: planDb })
    check('H7c. 6 lượt PATCH đổi ĐVVT đồng thời trên xe đã chốt: 4 sổ khớp nhau 100% và nhả lease sạch',
      rs.some(r => r.s === 200) && khDb.every(k => k.dvvt === wantName) && gdoDb?.dvvt === wantName && tmsDb?.ncc_id === trDb.transport_company_id
      && Number(trDb.freight_estimated) === Number(gdoDb?.freight_estimated) && planDb?.busy_until === null && planDb?.busy_token === null,
      `codes=${rs.map(r => r.s)} want=${wantName} kh=${khDb[0]?.dvvt} gdo=${gdoDb?.dvvt} cước=${trDb.freight_estimated}/${gdoDb?.freight_estimated}`)
  }

  // ── H8: SAP-N1 — dispatch_trip_khvc_heal trong chế độ Sửa KHÔNG bật xe DRAFT (đang mở khoá, còn khvc_lines) về CONFIRMED ──
  {
    const ro = await api(`/tms/dispatch/plans/${pid}/reopen`, 'POST', { trip_ids: [tC.id] })
    const sy = await api(`/tms/dispatch/plans/${pid}/sync`)
    const stC = (await restAll('dispatch_trip', `select=status&id=eq.${tC.id}`))[0]?.status
    await api(`/tms/dispatch/plans/${pid}/edit`, 'POST', { action: 'restore' })
    check('H8. /sync tự chữa trong chế độ Sửa: xe đang mở khoá (DRAFT nhưng còn khvc_lines) giữ nguyên DRAFT',
      ro.s === 200 && sy.s === 200 && stC === 'DRAFT', `ro=${ro.s} sy=${sy.s} stC=${stC}`)
  }

  // ── H9: SAP-N3 — resync-outbound bỏ qua xe DRAFT chưa từng chốt + xử lý êm chuyến COMPLETED ──
  {
    // Thêm 1 xe DRAFT chưa từng chốt (confirmed_at = null) vào kế hoạch
    const draftId = crypto.randomUUID()
    await restWrite('dispatch_trip', 'POST', null, {
      id: draftId, plan_id: pid, seq: 99, group_code: `${PREFIX}99`, status: 'DRAFT',
      vehicle_model_id: VM.id, transport_company_id: DA.id, stops: 0, wards: [], pallets: 0, tons: 0,
      confirmed_at: null, created_at: nowIso(), updated_at: nowIso(),
    })
    const gdoA = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gcA}&plan_dropped=eq.false`))[0]
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoA.id}`, { status: 'COMPLETED', completed_at: nowIso(), updated_at: nowIso() })
    const tk0 = (await restAll('reconcile_tasks', `select=id&group_code=like.${PREFIX}*`)).length
    const rr = await api(`/tms/dispatch/plans/${pid}/resync-outbound`, 'POST', {})
    const tk1 = (await restAll('reconcile_tasks', `select=id&group_code=like.${PREFIX}*`)).length
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoA.id}`, { status: 'PENDING', completed_at: null, updated_at: nowIso() })
    await restWrite('dispatch_trip', 'DELETE', `id=eq.${draftId}`)
    console.log('[H9 resync-outbound]', { s: rr.s, data: rr.j?.data, tk: `${tk0}→${tk1}` })
    check('H9. resync-outbound bỏ xe DRAFT (group_codes = 2, không tính xe 99) và chuyến COMPLETED không lỗi / 0 việc đối soát mới',
      rr.s === 200 && rr.j?.data?.group_codes === 2 && !rr.j?.data?.replan_error && tk1 === tk0,
      `s=${rr.s} gcs=${rr.j?.data?.group_codes} err=${rr.j?.data?.replan_error} tk=${tk0}→${tk1}`)
  }

  // ── H10: SAP-09 — dispatch_marked_ods ẩn CẢ B lẫn C khi A còn ở khvc_lines và cả B lẫn C đều có dấu Không điều ──
  {
    await mkOd(SPB, SHIP3, W2, 2, 'GEM2SO3')
    await mkOd(SPC, SHIP3, W2, 1, 'GEM2SO3')
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD3}`, { sync_status: 'OBSOLETE', replaced_by_od: SPB, replaced_at: nowIso(), updated_at: nowIso() })
    for (const n of [SPB, SPC]) {
      await restWrite('od_lineage', 'POST', null, { id: crypto.randomUUID(), old_od: OD3, new_od: n, kind: 'SPLIT', so_number: 'GEM2SO3', so_item: '10', updated_at: nowIso() })
      await restWrite('dispatch_od_hold', 'POST', null, { id: crypto.randomUUID(), warehouse_id: WH_ID, od_number: n, hold_until: null, reason: 'GEM2 hold', created_by: 'GEM2', updated_at: nowIso() })
    }
    const mk = await api(`/tms/dispatch/plans/${pid}/marks`)
    const mkOds = (mk.j?.data?.items ?? mk.j?.data?.rows ?? (Array.isArray(mk.j?.data) ? mk.j.data : [])).map(x => x.od_number)
    console.log('[H10 dispatch_marked_ods]', { s: mk.s, mkOds })
    check('H10. dispatch_marked_ods ẩn CẢ B lẫn C khi A còn ở khvc_lines (SAP tách 1→2)',
      mk.s === 200 && !mkOds.includes(SPB) && !mkOds.includes(SPC), `s=${mk.s} mkOds=${JSON.stringify(mkOds)}`)
    await restWrite('dispatch_od_hold', 'DELETE', `warehouse_id=eq.${WH_ID}`)
  }

  // ── H11: SAP-08 — DO chia lên 2 xe đã chốt (gcC + gcC2) → renumberKhvc bị deadlock 409 NEW_OD_NOT_AVAILABLE trên CẢ HAI xe! ──
  {
    // Giả lập trạng thái sau khi 1 DO được chia lên 2 xe đã chốt cùng ngày (hợp lệ khi 1 DO > sức chứa 1 xe)
    const gcC2 = `${PREFIX}98`
    const tC2Id = crypto.randomUUID()
    await restWrite('dispatch_trip', 'POST', null, {
      id: tC2Id, plan_id: pid, seq: 98, group_code: gcC2, status: 'CONFIRMED',
      vehicle_model_id: VM.id, transport_company_id: HA.id, stops: 1, wards: [W2], pallets: 1, tons: 0.5,
      confirmed_at: nowIso(), created_at: nowIso(), updated_at: nowIso(),
    })
    const od3Row = (await restAll('dispatch_trip_od', `select=*&trip_id=eq.${tC.id}&od_number=eq.${OD3}`))[0]
    const { id: _oid, trip_id: _tid, ...od3Rest } = od3Row
    await restWrite('dispatch_trip_od', 'POST', null, { ...od3Rest, id: crypto.randomUUID(), trip_id: tC2Id, updated_at: nowIso() })
    const kh3 = (await restAll('khvc_lines', `select=*&group_code=eq.${gcC}&do_no=eq.${OD3}`))[0]
    const { id: _kid, group_code: _kgc, ...kh3Rest } = kh3
    await restWrite('khvc_lines', 'POST', null, { ...kh3Rest, id: crypto.randomUUID(), group_code: gcC2, updated_at: nowIso() })

    const r1 = await api('/tms/dispatch/khvc/renumber', 'POST', { warehouse_id: WH_ID, od_number: OD3, group_code: gcC, new_ods: [SPB] })
    const r2 = await api('/tms/dispatch/khvc/renumber', 'POST', { warehouse_id: WH_ID, od_number: OD3, group_code: gcC2, new_ods: [SPC] })
    console.log('[H11 split-across-2-trips]', { r1: r1.s, r1c: r1.j?.error?.code, r1m: r1.j?.error?.message, r2: r2.s, r2c: r2.j?.error?.code, r2m: r2.j?.error?.message })
    check('H11. DO chia 2 xe đã chốt (gcC & gcC2), SAP tách A→B+C: đổi số xe 1→B hoặc xe 2→C KHÔNG bị deadlock 409 NEW_OD_NOT_AVAILABLE',
      r1.s === 200 && r2.s === 200,
      `xe1=${r1.s}/${r1.j?.error?.code} (${r1.j?.error?.message ?? ''}) | xe2=${r2.s}/${r2.j?.error?.code}`)
  }
} finally {
  await cleanupAll()
  const left = {
    wh: (await restAll('Warehouse', `select=id&id=eq.${WH_ID}`)).length,
    od: (await restAll('erp_outbound_orders', `select=id&od_number=like.GEM2*`)).length,
    khvc: (await restAll('khvc_lines', `select=id&group_code=like.${PREFIX}*`)).length,
    plan: (await restAll('dispatch_plan', `select=id&warehouse_id=eq.${WH_ID}`)).length,
    lin: (await restAll('od_lineage', `select=id&old_od=like.GEM2*`)).length,
  }
  console.log('[CLEANUP LEFT]', left)
  check('Dọn sạch 100% dữ liệu GEM2', Object.values(left).every(n => n === 0), JSON.stringify(left))
}

finish(PACK)
