// GÓI 67 — CỬA NGUỒN CỦA KẾ HOẠCH XUẤT (rà Gemini nhóm 3, 14/12 — docs/plans/gemini-test-2026-12-14/g3.md):
// [1]–[5] SAP-05: tài khoản theo kho A không đọc được Kế hoạch xuất / ô lọc / DO SAP / sổ SO / lịch sử phiên bản DO của kho B
// [6]–[8] G3-01: thêm dòng Kế hoạch xuất cho kho B bị chặn kể cả khi viết tiền tố Số xe chữ thường hoặc khai cột Kho riêng
// [10]    SAP-10: sửa dòng (PUT) qua cùng chốt của Thêm / Xoá — không đổi sang DO trả hàng, không rút dòng khỏi chuyến đã hoàn thành,
//         không ghi cột hệ thống source / sync_status
// [11]    SAP-11: lập kế hoạch điều vận / lấy đơn sang mảng bấm song song không nổ "giá trị đã tồn tại", không đẻ hai nháp
// Dữ liệu dựng mang tag QA67, dọn 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, FIX, restAll, restWrite, resolveFixtures, teardownGdo } from './lib.mjs'

console.log('── GÓI 67 · CỬA NGUỒN KẾ HOẠCH XUẤT (phạm vi kho · sửa dòng · bấm song song) ──')
await login()
await resolveFixtures()
const TAG = `QA67_${Math.floor(Math.random() * 1e5)}`
const now = () => new Date().toISOString()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const whs = await restAll('Warehouse', 'select=id,code,sap_plant&sap_plant=not.is.null&limit=50')
const whA = whs[0]
const whB = whs.find(w => w.id !== whA?.id && w.sap_plant && String(w.sap_plant).toUpperCase() !== String(whA?.sap_plant).toUpperCase())
const [catRow] = await restAll('LookupValue', 'select=value&type=eq.warehouse_type&limit=1')
const bcat = catRow?.value ?? 'KHÔ'
check('[0] Có 2 kho khác plant', !!(whA && whB), `${whA?.code}/${whA?.sap_plant} vs ${whB?.code}/${whB?.sap_plant}`)

const jid = randomUUID(), eid = randomUUID(), pw = 'Qa67' + randomUUID().slice(0, 10) + '!'
const email = `${TAG.toLowerCase()}@test.local`
const plantB = String(whB.sap_plant).trim().toUpperCase()
const ids = { khvcB: randomUUID(), doB: randomUUID(), soB: randomUUID(), verB: randomUUID(), doRet: randomUUID(), khvcA: randomUUID(), doSeg: randomUUID() }
const verOd = `${TAG}_VER`
let gdoId = null
const planDate = '2028-12-29'
let segWh = null

try {
  // ── tài khoản theo kho A ──
  await restWrite('JobTitle', 'POST', '', [{ id: jid, name: `${TAG}_ROLE`, updated_at: now(),
    module_permissions: { external_khvc: ['view', 'create', 'edit'], external_do_sap: ['view'], dispatch: ['view'] } }])
  await restWrite('Employee', 'POST', '', [{ id: eid, employee_code: TAG, name: TAG, email, password: await bcrypt.hash(pw, 10),
    is_active: true, job_title_id: jid, warehouse_id: whA.id, warehouse_scope: 'ASSIGNED', updated_at: now() }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: whA.id }])
  const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) })
  const tk = (await lr.json().catch(() => null))?.data?.token
  check('[0] Đăng nhập tài khoản theo kho A', !!tk, `http=${lr.status}`)
  const scoped = async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` }, body: body ? JSON.stringify(body) : undefined })
    let j = null; try { j = JSON.parse(await r.text()) } catch {}
    return { s: r.status, j }
  }

  // ── dữ liệu kho B ──
  const gcB = `${whB.code}_20261228_${TAG}`
  await restWrite('khvc_lines', 'POST', '', [{ id: ids.khvcB, group_code: gcB, do_no: `${TAG}_DO1`, warehouse_code: whB.code, npp: `${TAG}_NPP_B`,
    veh_type: '8T', export_date: '2026-12-28', booking_category: bcat, source: 'MANUAL', sync_status: 'ACTIVE', created_at: now(), updated_at: now() }])
  await restWrite('erp_outbound_orders', 'POST', '', [{ id: ids.doB, od_number: `${TAG}_DO2`, od_item: '10', plant: plantB, material_code: `${TAG}_MAT`,
    qty_sales: 10, sales_unit: 'CS', qty_base: 10, ship_to_code: `${TAG}_SHIPB`, ship_to_name: `${TAG}_SHIPNAME_B`, source: 'MANUAL', sync_status: 'ACTIVE', flow: 'SALE', created_at: now(), updated_at: now() }])
  await restWrite('erp_so_lines', 'POST', '', [{ id: ids.soB, so_number: `${TAG}_SO1`, so_item: '10', plant: plantB, material_code: `${TAG}_MAT`,
    ship_to_code: `${TAG}_SHIPB`, ship_to_name: `${TAG}_SHIPNAME_B`, delivery_date: '2026-12-28', status: 'OPEN', sync_status: 'ACTIVE', flow: 'SALE', created_at: now(), updated_at: now() }])
  await restWrite('erp_od_versions', 'POST', '', [{ id: ids.verB, erp_id: randomUUID(), od_number: verOd, od_item: '10', changed_at: now(), updated_at: now(), new_status: 'DELETED',
    old_row: { od_number: verOd, plant: plantB, ship_to_name: `${TAG}_SECRET_B`, qty_base: 99 } }])

  // ── [1]–[5] SAP-05: đọc ──
  const r1 = await scoped(`/external/khvc?group_code=${encodeURIComponent(gcB)}`)
  check('[1] Kế hoạch xuất: dòng kho B không hiện với tài khoản kho A (cũ: hiện)', r1.s === 200 && !(r1.j?.data?.items ?? []).some(x => x.id === ids.khvcB),
    `http=${r1.s} items=${r1.j?.data?.items?.length}`)
  const r2 = await scoped('/external/khvc/facets')
  check('[2] Ô lọc Kế hoạch xuất không mang mã kho B / NPP kho B (cũ: có)',
    r2.s === 200 && !(r2.j?.data?.warehouses ?? []).includes(whB.code) && !(r2.j?.data?.npps ?? []).includes(`${TAG}_NPP_B`), `http=${r2.s}`)
  const r3 = await scoped('/external/do-sap/facets')
  check('[3] Ô lọc DO SAP không mang khách giao của plant kho B (cũ: có)', r3.s === 200 && !(r3.j?.data?.shiptos ?? []).some(x => x.code === `${TAG}_SHIPB`), `http=${r3.s}`)
  const r4 = await scoped(`/external/so-lines?plant=${encodeURIComponent(plantB)}&q=${encodeURIComponent(TAG)}`)
  check('[4] Sổ SO lọc ?plant= của kho B ⇒ 403 (cũ: 200, ô tổng đếm trọn plant B)', r4.s === 403, `http=${r4.s} summary.rows=${r4.j?.data?.summary?.rows}`)
  const r5 = await scoped(`/external/do-sap/versions?od_number=${encodeURIComponent(verOd)}`)
  check('[5] Lịch sử phiên bản DO kho B (DO đã bị xoá, chỉ còn bản cũ) ⇒ 403 (cũ: 200 lộ bản cũ)', r5.s === 403, `http=${r5.s}`)

  // ── [6]–[8] G3-01: ghi ──
  const base = { export_date: '2026-12-28', booking_category: bcat, veh_type: '8T' }
  const g0 = await scoped('/external/khvc', 'POST', { ...base, group_code: `${whB.code}_20261228_${TAG}0`, do_no: `${TAG}_G0` })
  check('[6] Thêm dòng Số xe kho B (tiền tố viết hoa) ⇒ 403', g0.s === 403, `http=${g0.s}`)
  const g1 = await scoped('/external/khvc', 'POST', { ...base, group_code: `${String(whB.code).toLowerCase()}_20261228_${TAG}1`, do_no: `${TAG}_G1` })
  check('[7] Tiền tố Số xe kho B viết thường ⇒ 403 (cũ: 201 ghi dòng)', g1.s === 403, `http=${g1.s}`)
  const g2 = await scoped('/external/khvc', 'POST', { ...base, group_code: `${TAG}_20261228_2`, do_no: `${TAG}_G2`, warehouse_code: whB.code })
  check('[8] Số xe lạ + cột Kho = kho B ⇒ 403 (cũ: 201 ghi dòng mang kho B)', g2.s === 403, `http=${g2.s}`)

  // ── [10] SAP-10: PUT qua cùng chốt Thêm / Xoá ──
  {
    const wh = FIX.WH_QTY
    const gc1 = `${wh.code}_20261228_${TAG}1`, gc2 = `${wh.code}_20261228_${TAG}2`
    const doRet = `${TAG}_DORET`
    const [whRow] = await restAll('Warehouse', `select=sap_plant&id=eq.${wh.id}`)
    await restWrite('erp_outbound_orders', 'POST', '', [{ id: ids.doRet, od_number: doRet, od_item: '10', plant: whRow?.sap_plant ?? '2101', material_code: FIX.MAT_POOL,
      qty_sales: 5, sales_unit: 'CS', qty_base: 5, ship_to_code: `${TAG}_SH`, ship_to_name: `${TAG}_SH`, source: 'MANUAL', sync_status: 'ACTIVE', flow: 'RETURN', created_at: now(), updated_at: now() }])
    await restWrite('khvc_lines', 'POST', '', [{ id: ids.khvcA, group_code: gc1, do_no: `${TAG}_DOA`, warehouse_code: wh.code, npp: `${TAG}_NPP`, veh_type: '8T',
      export_date: '2026-12-28', booking_category: bcat, source: 'MANUAL', sync_status: 'ACTIVE', created_at: now(), updated_at: now() }])
    const rowA = async () => (await restAll('khvc_lines', `select=do_no,group_code,source,sync_status&id=eq.${ids.khvcA}`))[0]
    const a = await api(`/external/khvc/${ids.khvcA}`, 'PUT', { do_no: doRet })
    check('[10a] Sửa dòng sang DO trả hàng ⇒ 400, dòng giữ DO cũ (cũ: 200)', a.s === 400 && (await rowA())?.do_no === `${TAG}_DOA`, `http=${a.s} ${a.j?.error?.message ?? ''}`)
    const c = await api(`/external/khvc/${ids.khvcA}`, 'PUT', { source: 'DISPATCH', sync_status: 'OBSOLETE' })
    const rc = await rowA()
    check('[10c] Sửa cột hệ thống source / sync_status ⇒ không nhận (dòng vẫn MANUAL / ACTIVE; cũ: ghi DISPATCH / OBSOLETE)',
      c.s >= 400 && rc?.source === 'MANUAL' && rc?.sync_status === 'ACTIVE', `http=${c.s} db=${JSON.stringify(rc)}`)
    const gdo = await api('/wms/outbound', 'POST', { delivery_date: '2026-12-28', warehouse_id: wh.id, dvvt: FIX.DVVT_TAG, customer_name: `${TAG} NPP`, delivery_code: gc1,
      items: [{ material_code: FIX.MAT_POOL, cartons_ordered: 1 }] })
    gdoId = gdo.j?.data?.id
    if (gdoId) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { status: 'COMPLETED', group_code: gc1 })
    const b = await api(`/external/khvc/${ids.khvcA}`, 'PUT', { group_code: gc2 })
    check('[10b] Sửa dòng rời chuyến đã HOÀN THÀNH ⇒ 409, dòng giữ Số xe cũ (cũ: 200)', !!gdoId && b.s === 409 && (await rowA())?.group_code === gc1,
      `gdo=${gdo.s} http=${b.s} ${b.j?.error?.code ?? ''}`)
  }

  // ── [11] SAP-11: bấm song song ──
  {
    segWh = whs.find(w => String(w.code).startsWith('QA')) ?? whA
    const clearPlans = async () => {
      for (const p of await restAll('dispatch_plan', `select=id&warehouse_id=eq.${segWh.id}&plan_date=eq.${planDate}&segment=eq.SALES`)) {
        await restWrite('dispatch_trip_od', 'DELETE', `plan_id=eq.${p.id}`).catch(() => {})
        await restWrite('dispatch_trip', 'DELETE', `plan_id=eq.${p.id}`).catch(() => {})
        await restWrite('dispatch_plan', 'DELETE', `id=eq.${p.id}`).catch(() => {})
      }
    }
    await clearPlans()
    const pr = await Promise.all(Array.from({ length: 6 }, () => api('/tms/dispatch/plan', 'POST', { warehouse_id: segWh.id, plan_date: planDate, segment: 'SALES', force: true })))
    const drafts = (await restAll('dispatch_plan', `select=id,status&warehouse_id=eq.${segWh.id}&plan_date=eq.${planDate}&segment=eq.SALES`)).filter(p => p.status === 'DRAFT')
    const generic = pr.filter(r => r.s === 409 && !['PLAN_BUSY', 'PLAN_RECENTLY_EDITED'].includes(r.j?.error?.code))
    check('[11a] 6 lượt "Lập kế hoạch" song song ⇒ đúng 1 nháp; lượt thua nhận 409 PLAN_BUSY, không 500 / "giá trị đã tồn tại" (cũ: 4 × 409 chung)',
      drafts.length === 1 && pr.every(r => [200, 201, 409].includes(r.s)) && generic.length === 0,
      `statuses=[${pr.map(r => r.s + (r.j?.error?.code ? ':' + r.j.error.code : '')).join(',')}] nháp=${drafts.length}`)
    await clearPlans()
    await restWrite('erp_outbound_orders', 'POST', '', [{ id: ids.doSeg, od_number: `${TAG}_OD1`, od_item: '10', plant: String(segWh.sap_plant).trim().toUpperCase(), material_code: `${TAG}_MAT`,
      qty_sales: 5, sales_unit: 'CS', qty_base: 5, ship_to_code: `${TAG}_SH`, ship_to_name: `${TAG}_SH`, source: 'MANUAL', sync_status: 'ACTIVE', flow: 'SALE', created_at: now(), updated_at: now() }])
    const sr = await Promise.all(Array.from({ length: 8 }, () => api('/tms/dispatch/segment/take', 'POST', { warehouse_id: segWh.id, od_numbers: [`${TAG}_OD1`], segment: 'TRANSFER' })))
    const segs = await restAll('dispatch_od_segment', `select=id&warehouse_id=eq.${segWh.id}&od_number=eq.${TAG}_OD1`)
    check('[11b] 8 lượt "Lấy đơn sang mảng" cùng OD song song ⇒ tất cả 200, sổ 1 dòng (cũ: 7 × 409 "giá trị đã tồn tại")',
      sr.every(r => r.s === 200) && segs.length === 1, `statuses=[${sr.map(r => r.s).join(',')}] dòng=${segs.length}`)
  }
} finally {
  await restWrite('khvc_lines', 'DELETE', `do_no=like.${TAG}*`).catch(() => {})
  await restWrite('khvc_lines', 'DELETE', `group_code=like.*${TAG}*`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `group_code=like.*${TAG}*`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `do_number=like.${TAG}*`).catch(() => {})
  if (gdoId) {
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { status: 'PENDING' }).catch(() => {})
    await teardownGdo(gdoId, 'PENDING').catch(() => {})
  }
  if (segWh) {
    await restWrite('dispatch_od_segment', 'DELETE', `od_number=eq.${TAG}_OD1`).catch(() => {})
    for (const p of await restAll('dispatch_plan', `select=id&warehouse_id=eq.${segWh.id}&plan_date=eq.${planDate}`)) {
      await restWrite('dispatch_trip_od', 'DELETE', `plan_id=eq.${p.id}`).catch(() => {})
      await restWrite('dispatch_trip', 'DELETE', `plan_id=eq.${p.id}`).catch(() => {})
      await restWrite('dispatch_plan', 'DELETE', `id=eq.${p.id}`).catch(() => {})
    }
  }
  for (const t of ['erp_outbound_orders', 'erp_so_lines', 'erp_od_versions']) for (const id of Object.values(ids)) await restWrite(t, 'DELETE', `id=eq.${id}`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  const left = [
    ...await restAll('khvc_lines', `select=id&do_no=like.${TAG}*`),
    ...await restAll('erp_outbound_orders', `select=id&od_number=like.${TAG}*`),
    ...await restAll('erp_so_lines', `select=id&so_number=like.${TAG}*`),
    ...await restAll('erp_od_versions', `select=id&od_number=like.${TAG}*`),
    ...await restAll('dispatch_od_segment', `select=id&od_number=like.${TAG}*`),
    ...(gdoId ? await restAll('GroupDeliveryOrder', `select=id&id=eq.${gdoId}`) : []),
    ...await restAll('Employee', `select=id&id=eq.${eid}`),
  ]
  check('[9] Dọn 0 sót', left.length === 0, `còn ${left.length}`)
}
finish('PLAN-SOURCE-DOORS')
