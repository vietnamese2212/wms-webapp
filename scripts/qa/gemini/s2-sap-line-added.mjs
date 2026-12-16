// GEMINI NHÓM 2 — Kiểm tra bản sửa SAP thêm dòng (LINE_ADDED · chainSapLineChanges · resolveReconcileTask)
// Dữ liệu dựng mang tag GEM2A, dọn 0 sót trong finally.
import { randomUUID } from 'crypto'
import { login, api, check, finish, FIX, restAll, restWrite, resolveFixtures } from '../lib.mjs'

console.log('── GEMINI R2 · SAP THÊM DÒNG (LINE_ADDED) ──')
await login()
await resolveFixtures()
const now = () => new Date().toISOString()
const T = 'GEM2A', PL = 'GM2P', WH = '82820000-0000-4000-8000-000000000082'
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 160)}`

async function cleanup() {
  for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=like.${T}*`)) {
    for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`)
    await restWrite('OutboundDelivery', 'DELETE', `gdo_id=eq.${g.id}`)
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`)
  }
  await restWrite('reconcile_tasks', 'DELETE', `group_code=like.${T}*`)
  await restWrite('outbound_events', 'DELETE', `group_code=like.${T}*`)
  for (const o of await restAll('TmsOrder', `select=id&order_code=like.${T}*`)) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`)
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`)
  }
  await restWrite('khvc_lines', 'DELETE', `group_code=like.${T}*`)
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.${T}*`)
  await restWrite('Customer', 'DELETE', `ship_to_code=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WH}`)
}

await cleanup()
try {
  await restWrite('Warehouse', 'POST', null, { id: WH, code: T, name: `${T} — kho kiểm thử`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', sap_plant: PL, is_active: true, updated_at: now() })
  await restWrite('Customer', 'POST', null, { id: randomUUID(), ship_to_code: `${T}CUST`, name: `${T} khách`, is_active: true, auto_created: false, updated_at: now() })
  const mat = (await restAll('Material', `select=id,material_code,units_per_carton,base_unit,entry_unit&material_code=eq.${FIX.MAT_POOL}`))[0]
  const upc = Number(mat.units_per_carton) || 1
  const veh = (await restAll('VehicleType', 'select=name&is_active=eq.true&order=name&limit=1'))[0]?.name

  const doRow = (od, item, q, x = {}) => ({
    id: randomUUID(), od_number: od, od_item: item, plant: PL, storage_location: 'FG01',
    material_code: mat.material_code, material_name: `${T} hàng`, qty_sales: q, sales_unit: mat.entry_unit,
    qty_base: q * upc, base_unit: mat.base_unit, ship_to_code: `${T}CUST`, ship_to_name: `${T} khách`,
    delivery_date: '2026-12-20', source: 'MANUAL', sync_status: 'ACTIVE', flow: 'SALE',
    last_synced_at: now(), created_at: now(), updated_at: now(), ...x,
  })
  const addDo = (od, item, q, x = {}) => api('/external/do-sap', 'POST', {
    od_number: od, od_item: item, plant: PL, storage_location: 'FG01',
    material_code: mat.material_code, material_name: `${T} hàng`, qty_base: q * upc,
    base_unit: mat.base_unit, sales_unit: mat.entry_unit, qty_sales: q,
    ship_to_code: `${T}CUST`, ship_to_name: `${T} khách`, ...x,
  })
  const itemsOfGc = async (gc) => {
    const gs = await restAll('GroupDeliveryOrder', `select=id,status&group_code=eq.${gc}`)
    if (!gs.length) return { gdos: [], items: [] }
    const items = []
    for (const g of gs) {
      for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
        items.push(...await restAll('OutboundItem', `select=id,material_code_raw,cartons_ordered,od_refs&do_id=eq.${d.id}`))
      }
    }
    return { gdos: gs, items }
  }

  // ── CA 1: Dòng SAP thêm mang mã hàng CHƯA CÓ trong Material → bấm Áp SAP có đóng việc thành RESOLVED dù chuyến KHÔNG nhận được dòng? ──
  const od1 = `${T}D1`, gc1 = `${T}_X_201226_1`
  await restWrite('erp_outbound_orders', 'POST', null, doRow(od1, '10', 5))
  const kh1 = await api('/external/khvc', 'POST', { group_code: gc1, do_no: od1, warehouse_code: T, npp: `${T} khách`, veh_type: veh, booking_category: FIX.MAT_POOL_CAT, dvvt: '', export_date: '2026-12-20' })
  const [g1] = await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gc1}`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g1.id}`, { status: 'IN_PROGRESS', started_at: now(), updated_at: now() })
  const a1 = await addDo(od1, '20', 2, { material_code: `${T}_NOMAT`, material_name: 'Mã chưa khai' })
  const [tk1] = await restAll('reconcile_tasks', `select=id,status,change_type&group_code=eq.${gc1}&change_type=eq.LINE_ADDED`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g1.id}`, { status: 'PAUSED', updated_at: now() })
  const ap1 = await api(`/wms/outbound/reconcile-tasks/${tk1?.id}/resolve`, 'POST', { resolution: 'apply' })
  const [tk1After] = await restAll('reconcile_tasks', `select=status,resolution&id=eq.${tk1?.id}`)
  const st1 = await itemsOfGc(gc1)
  const hasNewLine1 = st1.items.some(i => i.material_code_raw === `${T}_NOMAT` || (i.od_refs ?? []).some(r => r.od_item === '20'))
  console.log(`  [CA1] kh=${kh1.s} add=${a1.s} apply=${err(ap1)} taskAfter=${JSON.stringify(tk1After)} items=${st1.items.length} hasNewLine=${hasNewLine1}`)
  check('[1] Áp SAP khi dòng mới lỗi (mã chưa có trong Material): KHÔNG được trả 200 / đóng việc khi chuyến chưa nhận dòng mới',
    ap1.s >= 400 && tk1After?.status === 'OPEN' && !hasNewLine1,
    `apply=${err(ap1)} task=${JSON.stringify(tk1After)} hasNewLine=${hasNewLine1}`)

  // ── CA 2: DO nằm trên 2 Số xe (G2a PAUSED + plan_dropped=true có việc LINE_ADDED; G2b PENDING có khvc_lines ACTIVE) → Áp SAP trên G2a ──
  const od2 = `${T}D2`, gc2a = `${T}_X_201226_21`, gc2b = `${T}_X_201226_22`
  await restWrite('erp_outbound_orders', 'POST', null, doRow(od2, '10', 5))
  const kh2a = await api('/external/khvc', 'POST', { group_code: gc2a, do_no: od2, warehouse_code: T, npp: `${T} khách`, veh_type: veh, booking_category: FIX.MAT_POOL_CAT, dvvt: '', export_date: '2026-12-20' })
  const [g2a] = await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gc2a}`)
  if (!g2a) throw new Error(`kh2a failed: ${err(kh2a)}`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g2a.id}`, { status: 'IN_PROGRESS', started_at: now(), updated_at: now() })
  const a2 = await addDo(od2, '20', 2)
  const [tk2] = await restAll('reconcile_tasks', `select=id,status&group_code=eq.${gc2a}&change_type=eq.LINE_ADDED`)
  // G2a bị bỏ khỏi kế hoạch (plan_dropped=true, PAUSED), trong khi G2b PENDING đang giữ DO od2 ở khvc_lines
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g2a.id}`, { status: 'PAUSED', plan_dropped: true, updated_at: now() })
  await restWrite('khvc_lines', 'PATCH', `group_code=eq.${gc2a}`, { sync_status: 'OBSOLETE', updated_at: now() })
  const kh2b = await api('/external/khvc', 'POST', { group_code: gc2b, do_no: od2, warehouse_code: T, npp: `${T} khách`, veh_type: veh, booking_category: FIX.MAT_POOL_CAT, dvvt: '', export_date: '2026-12-20' })
  const ap2 = await api(`/wms/outbound/reconcile-tasks/${tk2?.id}/resolve`, 'POST', { resolution: 'apply' })
  const [tk2After] = await restAll('reconcile_tasks', `select=status,resolution&id=eq.${tk2?.id}`)
  const st2a = await itemsOfGc(gc2a)
  const total2a = st2a.items.reduce((s, i) => s + Number(i.cartons_ordered), 0) / upc
  console.log(`  [CA2] kh2a=${kh2a.s} kh2b=${kh2b.s} add=${a2.s} apply=${err(ap2)} taskAfter=${JSON.stringify(tk2After)} total2a=${total2a}`)
  check('[2] Áp SAP trên chuyến G2a đã bỏ khỏi KHVC (trong khi G2b khác cầm cùng DO): KHÔNG được đóng việc G2a thành RESOLVED',
    ap2.s >= 400 && tk2After?.status === 'OPEN',
    `apply=${err(ap2)} task=${JSON.stringify(tk2After)} total2a=${total2a}`)

  // ── CA 3: Chuyến IN_PROGRESS → sinh LINE_ADDED → kho Bỏ bắt đầu về PENDING → bấm Áp SAP → kiểm tra gdo_id & dòng mới ──
  const od3 = `${T}D3`, gc3 = `${T}_X_201226_3`
  await restWrite('erp_outbound_orders', 'POST', null, doRow(od3, '10', 5))
  await api('/external/khvc', 'POST', { group_code: gc3, do_no: od3, warehouse_code: T, npp: `${T} khách`, veh_type: veh, booking_category: FIX.MAT_POOL_CAT, dvvt: '', export_date: '2026-12-20' })
  const [g3] = await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gc3}`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g3.id}`, { status: 'IN_PROGRESS', started_at: now(), updated_at: now() })
  await addDo(od3, '20', 2)
  const [tk3] = await restAll('reconcile_tasks', `select=id,gdo_id&group_code=eq.${gc3}&change_type=eq.LINE_ADDED`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g3.id}`, { status: 'PENDING', started_at: null, updated_at: now() })
  const ap3 = await api(`/wms/outbound/reconcile-tasks/${tk3?.id}/resolve`, 'POST', { resolution: 'apply' })
  const [tk3After] = await restAll('reconcile_tasks', `select=status,gdo_id&id=eq.${tk3?.id}`)
  const st3 = await itemsOfGc(gc3)
  const total3 = st3.items.reduce((s, i) => s + Number(i.cartons_ordered), 0) / upc
  const gdoExists3 = st3.gdos.some(g => g.id === tk3After?.gdo_id)
  console.log(`  [CA3] apply=${err(ap3)} oldGdo=${g3.id} newGdos=${st3.gdos.map(g => g.id)} taskGdo=${tk3After?.gdo_id} gdoExists=${gdoExists3} total3=${total3}`)
  check('[3] Chuyến về PENDING rồi Áp SAP: nhận đủ 7 thùng và gdo_id của việc còn khớp chuyến',
    ap3.s === 200 && total3 === 7 && gdoExists3,
    `apply=${err(ap3)} total3=${total3} gdoExists=${gdoExists3}`)

  // ── CA 4: Chuyến IN_PROGRESS → SAP thêm dòng 20 (tạo LINE_ADDED OPEN) → kho Tạm dừng → SAP sửa tiếp dòng 20 (tự replan PAUSED nhận đủ 8 thùng) → việc LINE_ADDED có còn kẹt OPEN? ──
  const od4 = `${T}D4`, gc4 = `${T}_X_201226_4`
  await restWrite('erp_outbound_orders', 'POST', null, doRow(od4, '10', 5))
  await api('/external/khvc', 'POST', { group_code: gc4, do_no: od4, warehouse_code: T, npp: `${T} khách`, veh_type: veh, booking_category: FIX.MAT_POOL_CAT, dvvt: '', export_date: '2026-12-20' })
  const [g4] = await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gc4}`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g4.id}`, { status: 'IN_PROGRESS', started_at: now(), updated_at: now() })
  await addDo(od4, '20', 2)
  const [r4_20] = await restAll('erp_outbound_orders', `select=id&od_number=eq.${od4}&od_item=eq.20`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g4.id}`, { status: 'PAUSED', updated_at: now() })
  const upd4 = await api(`/external/do-sap/${r4_20.id}`, 'PUT', { qty_base: 3 * upc, qty_sales: 3 })
  const st4 = await itemsOfGc(gc4)
  const total4 = st4.items.reduce((s, i) => s + Number(i.cartons_ordered), 0) / upc
  const open4 = await restAll('reconcile_tasks', `select=id,status,change_type&group_code=eq.${gc4}&status=eq.OPEN`)
  console.log(`  [CA4] upd=${err(upd4)} total4=${total4} openTasks=${JSON.stringify(open4)}`)
  check('[4] Chuyến PAUSED đã tự nhận dòng 20 (8 thùng) sau lần sửa SAP kế tiếp: việc LINE_ADDED không còn kẹt OPEN',
    upd4.s === 200 && total4 === 8 && open4.length === 0,
    `total4=${total4} open=${JSON.stringify(open4)}`)
} finally {
  await cleanup()
  const left = (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${T}*`)).length
    + (await restAll('reconcile_tasks', `select=id&group_code=like.${T}*`)).length
    + (await restAll('erp_outbound_orders', `select=id&od_number=like.${T}*`)).length
    + (await restAll('Customer', `select=id&ship_to_code=like.${T}*`)).length
    + (await restAll('Warehouse', `select=id&id=eq.${WH}`)).length
  check('[99] Dọn 0 sót', left === 0, `còn ${left}`)
}
finish('gemini-s2-sap-line-added')
