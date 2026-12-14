// GÓI 66 — CỬA GHI TAY TRÊN CHUYẾN (rà Gemini nhóm 2, 14/12 — docs/plans/gemini-test-2026-12-14/g2.md):
// [1] OUT-07: "Lưu thủ công" / "Ghi nhặt lẻ" KHÔNG làm tròn số của mã đo (KG) — 12,5 là 12,5, 2,6 là 2,6
// [2] OUT-10: hai cửa đó theo mức %Date của dòng đơn (đơn ≥ 80 % không trừ / giữ dòng tồn còn 10 %);
//     nhặt lẻ chọn dòng tồn trong dòng LẤY ĐƯỢC (dòng QA giữ nhiều hàng hơn không thắng dòng sạch)
// [3] OUT-16: "Cần xử lý → Áp SAP" so với số ĐÃ QUÉT HIỆN TẠI (không phải số chụp lúc tạo việc), chặn chuyến đã hoàn thành
// [4] G2-01: Việc cần làm (đường đi nhặt lẻ · sắp lại) cắt theo LOẠI KHO của chuyến, không sắp lại chuyến đã hoàn thành
// Mã hàng / dòng tồn / tài khoản dựng riêng, tag QA65, dọn 0 sót.
import { login, api, check, finish, FIX, BASE, restAll, restWrite, resolveFixtures, teardownGdo } from './lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GÓI CỬA GHI TAY TRÊN CHUYẾN (số đo thập phân · mức date · Áp SAP · loại kho Việc cần làm) ──')
await login()
await resolveFixtures()

const TAG = `QA65-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
const vnDay = (daysAgo) => new Date(Date.now() - daysAgo * 86400e3).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const num = (v) => Number(v ?? 0)
const mats = [], invs = [], gdos = [], tasks = []
const jid = randomUUID(), eid = randomUUID(), pw = 'Qa65' + randomUUID().slice(0, 10) + '!'
let userMade = false

async function mat(code, o) {
  const id = randomUUID()
  await restWrite('Material', 'POST', null, [{ id, material_code: code, material_description: code, short_name: code, category: FIX.MAT_POOL_CAT,
    entry_unit: null, units_per_carton: null, no_qr_tracking: true, is_active: true, created_at: nowIso, updated_at: nowIso, ...o }])
  mats.push(id); return id
}
async function inv(code, matId, o) {
  const id = randomUUID()
  await restWrite('InventoryEntry', 'POST', null, [{ id, material_id: matId, pallet_code: code, warehouse_id: FIX.WH_QTY.id, location_id: null,
    stack_layer: 1, cartons_reserved: 0, status: 'IN_STOCK', qa_status_id: null, import_date: vnDay(0), notes: TAG,
    created_at: nowIso, updated_at: nowIso, ...o }])
  invs.push(id); return id
}
async function trip(code, ordered, plate) {
  const g = await api('/wms/outbound', 'POST', { delivery_date: FIX.EXEC_DATE, warehouse_id: FIX.WH_QTY.id, dvvt: FIX.DVVT_TAG,
    customer_name: `${TAG} NPP`, delivery_code: `${TAG}-${plate}`, items: [{ material_code: code, cartons_ordered: ordered }] })
  const id = g.j?.data?.id
  if (id) gdos.push(id)
  const st = await api(`/wms/outbound/${id}/start`, 'POST', { license_plate: plate })
  const item = ((await api(`/wms/outbound/${id}`)).j?.data?.delivery_orders ?? []).flatMap(x => x.items ?? [])[0]
  return { id, item, ok: (g.s === 200 || g.s === 201) && st.s === 200, why: `tạo=${g.s} bắt đầu=${st.s} ${JSON.stringify(st.j?.error ?? g.j?.error ?? '')}` }
}
const remOf = async (id) => num((await restAll('InventoryEntry', `select=cartons_remaining&id=eq.${id}`))[0]?.cartons_remaining)
const resOf = async (id) => num((await restAll('InventoryEntry', `select=cartons_reserved&id=eq.${id}`))[0]?.cartons_reserved)
const mc = (t, n) => api(`/wms/outbound/${t.id}/items/${t.item?.id}/manual-complete`, 'POST', { cartons: n, qty_semantics: 'base' })
const ml = (t, n) => api(`/wms/outbound/${t.id}/items/${t.item?.id}/manual-loose`, 'POST', { cartons: n, qty_semantics: 'base' })

try {
  // ── [1] OUT-07: mã KG không làm tròn ────────────────────────────────────────────────────────────────────────────
  {
    const code = `${TAG}-KG`
    const m = await mat(code, { base_unit: 'KG' })
    const e = await inv(code, m, { cartons_imported: 50, cartons_remaining: 50, production_date: vnDay(1) })
    const t = await trip(code, 12.5, 'QA65A')
    check('[1] Dựng chuyến 12,5 KG + Bắt đầu', t.ok, t.why)
    const a = await mc(t, 12.5)
    const remA = await remOf(e)
    check('[1a] Lưu thủ công đúng 12,5 KG ⇒ 200, tồn 50 → 37,5 (cũ: 400 EXCEEDS_PLAN vì làm tròn thành 13)',
      a.s === 200 && remA === 37.5, `s=${a.s} ${a.j?.error?.code ?? ''} tồn=${remA}`)
    await mc(t, 0)
    await restWrite('OutboundItem', 'PATCH', `id=eq.${t.item?.id}`, { loose_picking: 5 })
    const b = await ml(t, 2.6)
    const resB = await resOf(e)
    check('[1b] Ghi nhặt lẻ 2,6 KG ⇒ giữ đúng 2,6 (cũ: làm tròn thành 3)', b.s === 200 && resB === 2.6, `s=${b.s} ${b.j?.error?.code ?? ''} giữ=${resB}`)
    await ml(t, 0)
  }

  // ── [2] OUT-10: mức %Date + dòng QA giữ ở hai cửa ghi tay ────────────────────────────────────────────────────────
  {
    const [qaHold] = await restAll('QAStatus', 'select=id,code&code=neq.OK&limit=1')
    const code = `${TAG}-DT`
    const m = await mat(code, { base_unit: 'THUNG', shelf_life_days: 100 })
    const eOld = await inv(code, m, { cartons_imported: 20, cartons_remaining: 20, production_date: vnDay(90), import_date: vnDay(90) })   // ~10 % HSD
    const t = await trip(code, 10, 'QA65B')
    check('[2] Dựng chuyến + Bắt đầu', t.ok, t.why)
    await restWrite('OutboundItem', 'PATCH', `id=eq.${t.item?.id}`, { date_rule: { kind: 'MIN_PCT', value: 80 }, date_required: 80, loose_picking: 5 })
    const a = await mc(t, 5)
    check('[2a] Lưu thủ công trên đơn ≥ 80 % khi tồn chỉ còn dòng 10 % ⇒ chặn, tồn không đổi (cũ: 200 trừ 20 → 15)',
      a.s >= 400 && await remOf(eOld) === 20, `s=${a.s} ${a.j?.error?.code ?? ''} ${a.j?.error?.message ?? ''}`)
    const b = await ml(t, 5)
    check('[2b] Ghi nhặt lẻ trên đơn ≥ 80 % khi tồn chỉ còn dòng 10 % ⇒ 422, không giữ chỗ (cũ: 200 giữ 5)',
      b.s === 422 && await resOf(eOld) === 0, `s=${b.s} ${b.j?.error?.code ?? ''}`)
    // Dòng sạch đạt mức (NSX hôm qua) 20 + dòng QA giữ 50 ⇒ nhặt lẻ chọn dòng sạch
    const eGood = await inv(code, m, { cartons_imported: 20, cartons_remaining: 20, production_date: vnDay(1), import_date: vnDay(1) })
    if (qaHold) await inv(code, m, { cartons_imported: 50, cartons_remaining: 50, production_date: vnDay(0), qa_status_id: qaHold.id })
    const c = await ml(t, 5)
    check('[2c] Ghi nhặt lẻ chọn dòng sạch đạt mức, bỏ dòng QA giữ nhiều hàng hơn ⇒ 200, giữ 5 ở dòng sạch (cũ: chọn dòng QA giữ ⇒ 400 oan)',
      c.s === 200 && await resOf(eGood) === 5, `s=${c.s} ${c.j?.error?.message ?? ''} giữ dòng sạch=${await resOf(eGood)}`)
    await ml(t, 0)
    const d = await mc(t, 5)
    check('[2d] Lưu thủ công trừ đúng dòng đạt mức (20 → 15), dòng 10 % giữ nguyên',
      d.s === 200 && await remOf(eGood) === 15 && await remOf(eOld) === 20, `s=${d.s} ${d.j?.error?.message ?? ''} sạch=${await remOf(eGood)} cũ=${await remOf(eOld)}`)
    await mc(t, 0)
  }

  // ── [3] OUT-16: Áp SAP so với số đã quét HIỆN TẠI, chặn chuyến đã hoàn thành ────────────────────────────────────────
  {
    const code = `${TAG}-RC`
    const m = await mat(code, { base_unit: 'THUNG' })
    await inv(code, m, { cartons_imported: 20, cartons_remaining: 20, production_date: vnDay(1) })
    const t = await trip(code, 10, 'QA65C')
    const m8 = await mc(t, 8)
    check('[3] Dựng chuyến 10, đã xuất 8', t.ok && m8.s === 200, `${t.why} lưu8=${m8.s}`)
    const mkTask = async (o) => {
      const id = randomUUID(); tasks.push(id)
      await restWrite('reconcile_tasks', 'POST', null, [{ id, item_id: t.item?.id, gdo_id: t.id, group_code: TAG, material_code: code, material_name: code,
        zone: 'Z2', action: 'NEEDS_REVIEW', status: 'OPEN', detail: TAG, actor: TAG, created_at: nowIso, updated_at: nowIso, ...o }])
      return id
    }
    const t1 = await mkTask({ change_type: 'QTY_DECREASE', old_ordered: 10, new_ordered: 5, scanned: 0 })
    const a = await api(`/wms/outbound/reconcile-tasks/${t1}/resolve`, 'POST', { resolution: 'apply' })
    const [itA] = await restAll('OutboundItem', `select=cartons_ordered,cartons_scanned&id=eq.${t.item?.id}`)
    check('[3a] SAP hạ 10 → 5 khi kho đã quét 8 (việc chụp lúc 0) ⇒ 422, kế hoạch giữ 10 (cũ: 200 ghi "kế hoạch 5, đã quét 8")',
      a.s === 422 && num(itA?.cartons_ordered) === 10, `s=${a.s} kế hoạch=${itA?.cartons_ordered} đã quét=${itA?.cartons_scanned}`)
    const t2 = await mkTask({ change_type: 'QTY_INCREASE', old_ordered: 10, new_ordered: 12, scanned: 8 })
    const b = await api(`/wms/outbound/reconcile-tasks/${t2}/resolve`, 'POST', { resolution: 'apply' })
    const [itB] = await restAll('OutboundItem', `select=cartons_ordered,status&id=eq.${t.item?.id}`)
    check('[3b] SAP nâng 10 → 12 ⇒ 200, kế hoạch 12, dòng "đang xuất"', b.s === 200 && num(itB?.cartons_ordered) === 12 && itB?.status === 'IN_PROGRESS',
      `s=${b.s} ${b.j?.error?.message ?? ''} kế hoạch=${itB?.cartons_ordered} trạng thái=${itB?.status}`)
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${t.id}`, { status: 'COMPLETED' })
    const t3 = await mkTask({ change_type: 'QTY_INCREASE', old_ordered: 12, new_ordered: 15, scanned: 8 })
    const c = await api(`/wms/outbound/reconcile-tasks/${t3}/resolve`, 'POST', { resolution: 'apply' })
    const [itC] = await restAll('OutboundItem', `select=cartons_ordered&id=eq.${t.item?.id}`)
    check('[3c] Chuyến đã HOÀN THÀNH ⇒ 409 TRIP_CLOSED, kế hoạch giữ 12 (cũ: 200 ghi 15)', c.s === 409 && num(itC?.cartons_ordered) === 12,
      `s=${c.s} ${c.j?.error?.code ?? ''} kế hoạch=${itC?.cartons_ordered}`)
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${t.id}`, { status: 'IN_PROGRESS' })
  }

  // ── [4] G2-01: Việc cần làm cắt theo loại kho của chuyến ──────────────────────────────────────────────────────────
  {
    const t = await trip(FIX.MAT_POOL, 10, 'QA65D')
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${t.id}`, { warehouse_type: 'QA65LOAI_A', updated_at: nowIso })
    const bc = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
    await restWrite('JobTitle', 'POST', '', [{ id: jid, name: `${TAG} chức danh`, updated_at: nowIso,
      module_permissions: { directed_work: ['view', 'replan', 'confirm'], loosepicking: ['view'] } }])
    await restWrite('Employee', 'POST', '', [{ id: eid, employee_code: TAG, name: `${TAG} nv`, email: `${TAG.toLowerCase()}@test.local`,
      password: await bc.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: FIX.WH_QTY.id, warehouse_scope: 'ASSIGNED',
      allowed_categories: ['QA65LOAI_B'], updated_at: nowIso }])
    await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QTY.id }])
    userMade = true
    const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${TAG.toLowerCase()}@test.local`, password: pw }) })
    const tk = (await lr.json().catch(() => null))?.data?.token
    check('[4] Đăng nhập tài khoản đúng kho, khác loại kho', !!tk && t.ok, `login=${lr.status} ${t.why}`)
    const call = async (path, method = 'GET') => {
      const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` }, body: method === 'POST' ? '{}' : undefined })
      return { s: r.status }
    }
    const a = await call(`/wms/directed/loose-route?gdo_id=${t.id}`)
    check('[4a] Đường đi nhặt lẻ của chuyến loại kho khác ⇒ 403 (cũ: 200 lộ dòng hàng)', a.s === 403, `s=${a.s}`)
    const b = await call(`/wms/directed/gdos/${t.id}/replan`, 'POST')
    check('[4b] Sắp lại việc của chuyến loại kho khác ⇒ 403 (cũ: 200)', b.s === 403, `s=${b.s}`)
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${t.id}`, { status: 'COMPLETED' })
    const c = await api(`/wms/directed/gdos/${t.id}/replan`, 'POST')
    check('[4c] Sắp lại chuyến đã HOÀN THÀNH ⇒ 409 (cũ: 200)', c.s === 409, `s=${c.s} ${c.j?.error?.message ?? ''}`)
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${t.id}`, { status: 'IN_PROGRESS' })
  }
} finally {
  for (const id of tasks) await restWrite('reconcile_tasks', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of gdos) {
    const [g] = await restAll('GroupDeliveryOrder', `select=status&id=eq.${id}`)
    await teardownGdo(id, g?.status).catch(() => {})
  }
  for (const id of invs) await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=eq.${id}`).catch(() => {})
  for (const id of invs) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of mats) await restWrite('Material', 'DELETE', `id=eq.${id}`).catch(() => {})
  if (userMade) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
    await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  }
  const left = [
    ...(gdos.length ? await restAll('GroupDeliveryOrder', `select=id&id=in.(${gdos.join(',')})`) : []),
    ...(invs.length ? await restAll('InventoryEntry', `select=id&id=in.(${invs.join(',')})`) : []),
    ...(mats.length ? await restAll('Material', `select=id&id=in.(${mats.join(',')})`) : []),
    ...(tasks.length ? await restAll('reconcile_tasks', `select=id&id=in.(${tasks.join(',')})`) : []),
    ...await restAll('Employee', `select=id&id=eq.${eid}`),
  ]
  check('[9] Dọn 0 sót', left.length === 0, `còn ${left.length}`)
}
finish('TRIP-MANUAL-DOORS')
