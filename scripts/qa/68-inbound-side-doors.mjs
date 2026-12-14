// GÓI 68 — CỬA PHỤ CỦA NHẬP KHO (rà Gemini nhóm 4, 14/12 — docs/plans/gemini-test-2026-12-14/g4.md):
// [1] IN-11: dòng kế hoạch nhập mới KHÔNG gắn vào lệnh vận chuyển đã huỷ cùng nhóm
// [2] IN-08: chi tiết nhà máy (kèm danh sách mã hàng) cần quyền xem Mã hàng như chi tiết mã hàng
// [3] G4-01: xem phiếu trả về + nhận hàng lẻ trả về cắt theo loại kho như cửa lập phiếu trả
// Dữ liệu dựng mang tag QA68, dọn 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, FIX, resolveFixtures, restAll, restWrite } from './lib.mjs'

console.log('── GÓI 68 · CỬA PHỤ NHẬP KHO (lệnh đã huỷ · chi tiết nhà máy · phiếu trả về theo loại kho) ──')
await login()
await resolveFixtures()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const TAG = `QA68_${Math.floor(Math.random() * 1e5)}`
const now = () => new Date().toISOString()
const VT = `${TAG}_VT`
const jid = randomUUID(), eid = randomUUID(), pw = 'Qa68' + randomUUID().slice(0, 10) + '!'
const lineIds = [], orderIds = new Set()
let mfrId = null
const matIds = []

try {
  // ── [1] IN-11 ──
  {
    const body = (po, boxes) => ({ date: '2026-12-28', warehouse_id: FIX.WH_QR.id, warehouse_type: 'TP', vehicle_type: VT, po_number: `${TAG}_${po}`,
      planned_boxes: boxes, planned_pallets: 1, qty_semantics: 'base' })
    const r1 = await api('/wms/inbound-plan', 'POST', body(1, 10))
    const l1 = r1.j?.data
    if (l1?.id) lineIds.push(l1.id)
    if (l1?.tms_order_id) orderIds.add(l1.tms_order_id)
    const rc = await api(`/wms/inbound-plan/${l1?.id}/cancel`, 'PATCH', { cancel_reason: TAG })
    const [o1] = await restAll('TmsOrder', `select=status&id=eq.${l1?.tms_order_id}`)
    check('[1] Dựng: dòng L1 + huỷ ⇒ lệnh A đã huỷ', r1.s === 201 && rc.s === 200 && o1?.status === 'CANCELLED', `tạo=${r1.s} huỷ=${rc.s} lệnh=${o1?.status}`)
    const r2 = await api('/wms/inbound-plan', 'POST', body(2, 20))
    const l2 = r2.j?.data
    if (l2?.id) lineIds.push(l2.id)
    if (l2?.tms_order_id) orderIds.add(l2.tms_order_id)
    const [o2] = l2?.tms_order_id ? await restAll('TmsOrder', `select=status,planned_boxes&id=eq.${l2.tms_order_id}`) : [null]
    check('[1a] Dòng L2 cùng nhóm ⇒ gắn lệnh MỚI đang chờ, không vào lệnh đã huỷ (cũ: gắn lệnh A đã huỷ)',
      r2.s === 201 && !!l2?.tms_order_id && l2.tms_order_id !== l1?.tms_order_id && o2?.status === 'PENDING',
      `tạo=${r2.s} lệnh L2=${l2?.tms_order_id === l1?.tms_order_id ? 'TRÙNG lệnh A' : 'mới'} trạng thái=${o2?.status}`)
  }

  // ── tài khoản theo kho QR, loại kho không khớp mã nào, có quyền Nhập kho nhưng KHÔNG có quyền Mã hàng ──
  await restWrite('JobTitle', 'POST', '', [{ id: jid, name: `${TAG} chức danh`, updated_at: now(),
    module_permissions: { inbound: ['view', 'create', 'scan', 'edit_pallet', 'putaway_override'] } }])
  await restWrite('Employee', 'POST', '', [{ id: eid, employee_code: TAG, name: `${TAG} nv`, email: `${TAG.toLowerCase()}@test.local`,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED',
    allowed_categories: ['QA68LOAI'], updated_at: now() }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QR.id }])
  const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}@test.local`, password: pw }) })
  const tk = (await lr.json().catch(() => null))?.data?.token
  check('[0] Đăng nhập tài khoản theo kho + loại kho hẹp', !!tk, `http=${lr.status}`)
  const callAs = async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` }, body: body ? JSON.stringify(body) : undefined })
    let j = null; try { j = JSON.parse(await r.text()) } catch {}
    return { s: r.status, j }
  }

  // ── [2] IN-08 ──
  mfrId = randomUUID()
  await restWrite('Manufacturer', 'POST', '', [{ id: mfrId, code: TAG, name: `${TAG} MFR`, is_active: true, updated_at: now() }])
  for (const [i, cat] of [[1, 'TP'], [2, 'NVL']]) {
    const mid = randomUUID()
    await restWrite('Material', 'POST', '', [{ id: mid, material_code: `${TAG}M${i}`, material_description: `${TAG} Mat ${i}`, category: cat, manufacturer_id: mfrId, is_active: true, updated_at: now() }])
    matIds.push(mid)
  }
  const mf = await callAs(`/masterdata/manufacturers/${mfrId}`)
  check('[2a] Chi tiết nhà máy với tài khoản không có quyền xem Mã hàng ⇒ 403 (cũ: 200 kèm đủ mã hàng)', mf.s === 403, `http=${mf.s} mã=${mf.j?.data?.materials?.length}`)
  const mfAdmin = await api(`/masterdata/manufacturers/${mfrId}`)
  check('[2b] Chi tiết nhà máy với quyền xem Mã hàng vẫn đủ 2 mã', mfAdmin.s === 200 && (mfAdmin.j?.data?.materials ?? []).length === 2, `http=${mfAdmin.s}`)

  // ── [3] G4-01 ──
  {
    const reasons = await restAll('LookupValue', 'select=value,meta&type=eq.return_reason')
    const reason = reasons.find(r => !r.meta?.requires_recall) ?? reasons[0]
    const [mat] = await restAll('Material', 'select=id,material_code,category&is_active=eq.true&no_qr_tracking=eq.false&category=not.is.null&limit=1')
    const cr = await api('/wms/inbound-returns', 'POST', { qty_semantics: 'base', warehouse_id: FIX.WH_QR.id, ship_to_name: `${TAG} KH`,
      reason_code: reason?.value, reason: TAG, qa_hold: false, lines: [{ material_id: mat?.id, qty_base: 10 }] })
    let impId = cr.j?.data?.imports?.[0]?.import_order_id ?? cr.j?.data?.imports?.[0]?.id ?? null
    const retId = cr.j?.data?.return_id ?? null
    if (retId && !impId) impId = (await restAll('ProductionImport', `select=id&return_id=eq.${retId}`))[0]?.id ?? null
    check('[3] Dựng phiếu trả về (quản trị)', !!impId, `http=${cr.s} ${JSON.stringify(cr.j?.error ?? '')}`)
    const a = await callAs(`/wms/inbound-returns/by-order/${impId}`)
    check('[3a] Xem phiếu trả về của mã ngoài loại kho được giao ⇒ 403 (cũ: 200)', a.s === 403, `http=${a.s}`)
    const b = await callAs(`/wms/inbound-orders/${impId}/return-loose`, 'POST', { qty_semantics: 'base', source_pallet_code: `${mat?.material_code}_X`, qty_base: 1,
      location_id: randomUUID(), putaway_override_reason: TAG })
    check('[3b] Nhận hàng lẻ trả về của mã ngoài loại kho được giao ⇒ 403 trước mọi kiểm khác (cũ: qua cổng phạm vi)', b.s === 403, `http=${b.s} ${b.j?.error?.code ?? ''}`)
  }
} finally {
  for (const id of lineIds) await restWrite('inbound_plan_lines', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of orderIds) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${id}`).catch(() => {})
    await restWrite('TmsOrder', 'DELETE', `id=eq.${id}`).catch(() => {})
  }
  for (const r of await restAll('inbound_return', `select=id&ship_to_name=eq.${encodeURIComponent(TAG + ' KH')}`)) {
    for (const imp of await restAll('ProductionImport', `select=id&return_id=eq.${r.id}`)) {
      await restWrite('InventoryEntry', 'DELETE', `import_order_id=eq.${imp.id}`).catch(() => {})
      await restWrite('ProductionImport', 'DELETE', `id=eq.${imp.id}`).catch(() => {})
    }
    await restWrite('inbound_return_scan', 'DELETE', `return_id=eq.${r.id}`).catch(() => {})
    await restWrite('inbound_return_line', 'DELETE', `return_id=eq.${r.id}`).catch(() => {})
    await restWrite('inbound_return', 'DELETE', `id=eq.${r.id}`).catch(() => {})
  }
  for (const id of matIds) await restWrite('Material', 'DELETE', `id=eq.${id}`).catch(() => {})
  if (mfrId) await restWrite('Manufacturer', 'DELETE', `id=eq.${mfrId}`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  const left = [
    ...await restAll('inbound_plan_lines', `select=id&po_number=like.${TAG}*`),
    ...await restAll('TmsOrder', `select=id&vehicle_type=eq.${VT}`),
    ...await restAll('inbound_return', `select=id&ship_to_name=eq.${encodeURIComponent(TAG + ' KH')}`),
    ...await restAll('Material', `select=id&material_code=like.${TAG}*`),
    ...await restAll('Manufacturer', `select=id&code=eq.${TAG}`),
    ...await restAll('Employee', `select=id&id=eq.${eid}`),
  ]
  check('[9] Dọn 0 sót', left.length === 0, `còn ${left.length}`)
}
finish('INBOUND-SIDE-DOORS')
