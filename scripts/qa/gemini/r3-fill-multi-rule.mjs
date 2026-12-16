// R3-01: Kiểm lại ST-32 (commit f7728f89) — Fill hàng với mã có ≥ 2 mức %Date khi đã có lệnh Fill đang treo.
// Nghi vấn: withLotCheck() đã chia nhóm mức %Date cho tồn ô lẻ (ok), nhưng pending_base (FillTask PENDING) và
// plan gợi ý (want = g.demand - g.covered) vẫn tính gộp toàn mã, không theo từng nhóm luật %Date.
import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── R3-01: FILL NHIỀU MỨC %DATE + LỆNH FILL ĐANG TREO (ST-32) ──')
await login()
await resolveFixtures()

const TAG = `GEMR3F-${Math.floor(Math.random() * 1e6)}`
const DAY = '2026-12-28'
const nowIso = new Date().toISOString()
const dayShift = (d) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)
const prod60 = dayShift(-40), exp60 = dayShift(60)   // ~60% date (shelf_life = 100)
const prod90 = dayShift(-10), exp90 = dayShift(90)   // ~90% date (shelf_life = 100)

const cleanup = { fillTasks: [], fillOrders: [], items: [], dos: [], gdos: [], entries: [], mats: [] }

try {
  // Tìm 1 ô nhặt lẻ và 1 ô kệ thường cùng kho
  const pickFaces = await restAll('Location', 'select=id,warehouse_id,location_code,categories&is_pick_face=eq.true&is_active=eq.true&kind=eq.STORAGE&limit=10')
  const pf = pickFaces.find(l => l.warehouse_id)
  if (!pf) throw new Error('Không tìm thấy ô nhặt lẻ trên DB tại máy')
  const whId = pf.warehouse_id
  const cat = (Array.isArray(pf.categories) && pf.categories.length) ? pf.categories[0] : 'FG01'
  const [rackLoc] = await restAll('Location', `select=id,location_code&warehouse_id=eq.${whId}&is_pick_face=eq.false&is_active=eq.true&kind=eq.STORAGE&limit=1`)
  if (!rackLoc) throw new Error(`Không tìm thấy ô kệ thường ở kho ${whId}`)

  // Tạo mã hàng riêng để không đụng tồn thật
  const matId = randomUUID()
  await restWrite('Material', 'POST', null, [{
    id: matId, material_code: TAG, material_description: `Test ${TAG}`, short_name: `Test ${TAG}`, category: cat,
    base_unit: 'CAR', shelf_life_days: 100, is_active: true, created_at: nowIso, updated_at: nowIso,
  }])
  cleanup.mats.push(matId)

  // Tạo 2 pallet trên kệ thường: 1 lô 60%, 1 lô 90%
  const e60 = randomUUID(), e90 = randomUUID()
  await restWrite('InventoryEntry', 'POST', null, [
    {
      id: e60, material_id: matId, pallet_code: `${TAG}_P60`, warehouse_id: whId, location_id: rackLoc.id,
      status: 'IN_STOCK', cartons_imported: 100, cartons_remaining: 100, cartons_reserved: 0,
      production_date: prod60, expiry_date: exp60, import_date: dayShift(-1), stack_layer: 1,
      notes: TAG, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: e90, material_id: matId, pallet_code: `${TAG}_P90`, warehouse_id: whId, location_id: rackLoc.id,
      status: 'IN_STOCK', cartons_imported: 100, cartons_remaining: 100, cartons_reserved: 0,
      production_date: prod90, expiry_date: exp90, import_date: dayShift(-1), stack_layer: 1,
      notes: TAG, created_at: nowIso, updated_at: nowIso,
    },
  ])
  cleanup.entries.push(e60, e90)

  // Tạo chuyến + 2 dòng nhặt lẻ cùng mã: dòng 1 đòi >=50% (20), dòng 2 đòi >=80% (20)
  const gdoId = randomUUID(), doId = randomUUID(), it1 = randomUUID(), it2 = randomUUID()
  await restWrite('GroupDeliveryOrder', 'POST', null, [{
    id: gdoId, group_code: TAG, warehouse_id: whId, warehouse_type: cat, delivery_date: DAY, planned_date: DAY,
    status: 'PENDING', plan_dropped: false, awaiting_sap: false, created_at: nowIso, updated_at: nowIso,
  }])
  cleanup.gdos.push(gdoId)
  await restWrite('OutboundDelivery', 'POST', null, [{
    id: doId, gdo_id: gdoId, delivery_code: `${TAG}-DO`, distributor_name: `NPP ${TAG}`,
    created_at: nowIso, updated_at: nowIso,
  }])
  cleanup.dos.push(doId)
  await restWrite('OutboundItem', 'POST', null, [
    {
      id: it1, do_id: doId, material_id: matId, material_code_raw: TAG, material_type: cat,
      cartons_ordered: 20, cartons_scanned: 0, loose_picking: 20,
      date_rule: { kind: 'PCT', value: 50 }, date_required: 50, status: 'PENDING',
      created_at: nowIso, updated_at: nowIso,
    },
    {
      id: it2, do_id: doId, material_id: matId, material_code_raw: TAG, material_type: cat,
      cartons_ordered: 20, cartons_scanned: 0, loose_picking: 20,
      date_rule: { kind: 'PCT', value: 80 }, date_required: 80, status: 'PENDING',
      created_at: nowIso, updated_at: nowIso,
    },
  ])
  cleanup.items.push(it1, it2)

  // Baseline: chưa có lệnh fill -> phải thiếu 40 và gợi ý cả 2 pallet (lô 60% + lô 90%)
  const r0 = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${DAY}`)
  const row0 = (r0.j?.data?.rows ?? []).find(x => x.material_id === matId)
  console.log('[Baseline] demand=', row0?.demand_base, 'ok=', row0?.pick_face_ok_base, 'pending=', row0?.pending_base, 'short=', row0?.short_base, 'sugs=', (row0?.suggestions ?? []).map(s => s.pallet_code))
  check('[0] Baseline chưa có lệnh fill: demand=40, short=40, gợi ý đủ 2 lô',
    r0.s === 200 && Number(row0?.demand_base) === 40 && Number(row0?.short_base) === 40 && (row0?.suggestions ?? []).length === 2,
    JSON.stringify({ s: r0.s, row0 }))

  // CA A: Đã có lệnh Fill PENDING 40 thùng LÔ 60% (không đạt >=80%)
  const fo1 = randomUUID(), ft1 = randomUUID()
  await restWrite('FillOrder', 'POST', null, [{
    id: fo1, order_code: `${TAG}-FO1`, warehouse_id: whId, warehouse_type: cat, target_date: DAY,
    status: 'PENDING', created_by: 'Hệ thống', created_at: nowIso, updated_at: nowIso,
  }])
  cleanup.fillOrders.push(fo1)
  await restWrite('FillTask', 'POST', null, [{
    id: ft1, fill_order_id: fo1, warehouse_id: whId, target_date: DAY, material_id: matId,
    material_code: TAG, material_name: `Test ${TAG}`,
    required_date: prod60, required_expiry: exp60, qty_base: 40, qty_done_base: 0, required_pallets: 1,
    from_location_code: rackLoc.location_code, to_location_id: pf.id, to_location_code: pf.location_code,
    status: 'PENDING', created_by: 'Hệ thống', created_at: nowIso, updated_at: nowIso,
  }])
  cleanup.fillTasks.push(ft1)

  const rA = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${DAY}`)
  const rowA = (rA.j?.data?.rows ?? []).find(x => x.material_id === matId)
  const dbFtA = await restAll('FillTask', `select=id,required_date,qty_base,status&id=eq.${ft1}`)
  console.log('[Ca A] DB FillTask=', dbFtA, 'API rowA=', {
    demand: rowA?.demand_base, ok: rowA?.pick_face_ok_base, pending: rowA?.pending_base,
    stale: rowA?.stale_pending_base, short: rowA?.short_base, sugs: (rowA?.suggestions ?? []).map(s => s.pallet_code),
  })
  check('[1] Ca A (lệnh 40 lô 60% che dòng >=80%): kỳ vọng short>=20 và gợi ý P90, thực tế đo được',
    Number(rowA?.short_base) >= 20 && (rowA?.suggestions ?? []).some(s => s.pallet_code === `${TAG}_P90`),
    `THỰC TẾ: short_base=${rowA?.short_base}, stale=${rowA?.stale_pending_base}, sugs=${JSON.stringify((rowA?.suggestions ?? []).map(s => s.pallet_code))}`)

  // CA B: Đổi lệnh fill sang 20 thùng LÔ 90% (đủ cho dòng >=80%, còn dòng >=50% thiếu 20)
  await restWrite('FillTask', 'PATCH', `id=eq.${ft1}`, { required_date: prod90, required_expiry: exp90, qty_base: 20 })
  const rB = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${DAY}`)
  const rowB = (rB.j?.data?.rows ?? []).find(x => x.material_id === matId)
  console.log('[Ca B] API rowB=', {
    demand: rowB?.demand_base, ok: rowB?.pick_face_ok_base, pending: rowB?.pending_base,
    short: rowB?.short_base, sugs: (rowB?.suggestions ?? []).map(s => s.pallet_code),
  })
  check('[2] Ca B (lệnh 20 lô 90% đủ cho >=80%, dòng >=50% thiếu 20): kỳ vọng gợi ý P60 (không phải P90)',
    Number(rowB?.short_base) === 20 && (rowB?.suggestions ?? []).some(s => s.pallet_code === `${TAG}_P60`),
    `THỰC TẾ: short_base=${rowB?.short_base}, sugs=${JSON.stringify((rowB?.suggestions ?? []).map(s => s.pallet_code))}`)
} finally {
  for (const id of cleanup.fillTasks) await restWrite('FillTask', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of cleanup.fillOrders) await restWrite('FillOrder', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of cleanup.items) await restWrite('OutboundItem', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of cleanup.dos) await restWrite('OutboundDelivery', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of cleanup.gdos) await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of cleanup.entries) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of cleanup.mats) await restWrite('Material', 'DELETE', `id=eq.${id}`).catch(() => {})
  const leftM = await restAll('Material', `select=id&material_code=eq.${TAG}`)
  const leftG = await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${TAG}`)
  check('[9] Dọn sạch dữ liệu GEM 0 sót', leftM.length === 0 && leftG.length === 0, `mats=${leftM.length} gdos=${leftG.length}`)
}
finish('R3-FILL-MULTI-RULE')
