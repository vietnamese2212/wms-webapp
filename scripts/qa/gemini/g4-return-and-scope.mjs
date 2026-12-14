// G4 — Tái hiện G4-01 (lọt allowed_categories ở return-loose & by-order), IN-06 (lệch inbound_return_scan khi sửa pallet), IN-08 (hở GET /manufacturers/:id)
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, FIX, resolveFixtures, restAll, restWrite } from '../lib.mjs'

const bcrypt = await import('../../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const TAG = 'GEMG4'
const now = () => new Date().toISOString()

await login()
await resolveFixtures()

const jid = randomUUID(), eid = randomUUID(), pw = 'Gem' + randomUUID().slice(0, 10) + '!'
let mfrId = null, returnId = null, importOrderId = null, entryId = null
const matIds = []

try {
  // Lấy 1 dòng InventoryEntry có pallet_code thật và location ở WH_QR để đảm bảo QR & location khớp 100%
  const sampleEntries = await restAll('InventoryEntry', `select=pallet_code,material_id,location_id&warehouse_id=eq.${FIX.WH_QR.id}&location_id=not.is.null&pallet_code=like.*-*&limit=20`)
  let matQr = null, srcPallet = null, locId = null
  for (const e of sampleEntries) {
    if (!e.pallet_code || e.pallet_code.includes('.')) continue
    const [m] = await restAll('Material', `select=id,material_code,category,no_qr_tracking&id=eq.${e.material_id}&is_active=eq.true`)
    if (m && !m.no_qr_tracking && m.category && e.pallet_code.startsWith(m.material_code)) {
      matQr = m; srcPallet = e.pallet_code; locId = e.location_id; break
    }
  }
  const reasons = await restAll('LookupValue', 'select=value,meta&type=eq.return_reason')
  const reason = reasons.find(r => !r.meta?.requires_recall) ?? reasons[0]
  check('[0] Có mã hàng QR, tem gốc hợp lệ, lý do trả, vị trí kho', !!(matQr?.id && srcPallet && reason?.value && locId),
    `mat=${matQr?.material_code}(${matQr?.category}) qr=${srcPallet} reason=${reason?.value} loc=${locId}`)

  // Dựng nhà máy + 2 mã hàng cho IN-08
  mfrId = randomUUID()
  await restWrite('Manufacturer', 'POST', '', [{ id: mfrId, code: TAG, name: `${TAG} MFR`, is_active: true, updated_at: now() }])
  for (const [idx, cat] of [[1, 'TP'], [2, 'NVL']]) {
    const mid = randomUUID()
    await restWrite('Material', 'POST', '', [{
      id: mid, material_code: `${TAG}M${idx}`, material_description: `${TAG} Mat ${idx}`,
      category: cat, manufacturer_id: mfrId, is_active: true, updated_at: now(),
    }])
    matIds.push(mid)
  }

  // Tạo tài khoản GEMG4: thuộc kho WH_QR, allowed_categories=['GEM_ONLY_NONE'], có quyền inbound (KHÔNG có quyền materials)
  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} chuc danh`, updated_at: now(),
    module_permissions: { inbound: ['view', 'create', 'scan', 'edit_pallet', 'putaway_override'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: eid, employee_code: TAG, name: `${TAG} nv`, email: `${TAG.toLowerCase()}@test.local`,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid,
    warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED',
    allowed_categories: ['GEM_ONLY_NONE'], updated_at: now(),
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QR.id }])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}@test.local`, password: pw }),
  })
  const tk = (await lr.json().catch(() => null))?.data?.token
  check('[1] Đăng nhập tài khoản GEMG4 thành công', !!tk, `http=${lr.status}`)
  const callAs = async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
      body: body ? JSON.stringify(body) : undefined,
    })
    let j = null; try { j = JSON.parse(await r.text()) } catch {}
    return { s: r.status, j }
  }

  // ── PHẦN A: IN-08 ──
  const matDetailBlocked = await callAs(`/masterdata/materials/${matIds[0]}`)
  const matListRes = await callAs(`/masterdata/materials?search=${TAG}`)
  const matListItems = matListRes.j?.data?.items ?? matListRes.j?.data ?? []
  const mfrRes = await callAs(`/masterdata/manufacturers/${mfrId}`)
  const mfrMats = mfrRes.j?.data?.materials ?? []
  console.log(`MEASURE IN-08: mat_detail_http=${matDetailBlocked.s} mat_list_len=${Array.isArray(matListItems) ? matListItems.length : -1} mfr_http=${mfrRes.s} returned=${mfrMats.length}/2 cats=${JSON.stringify(mfrMats.map(m => m.category))}`)
  check('[IN-08] Không quyền materials (/materials/:id=403, /materials=0 dòng theo allowed_categories) nhưng GET /manufacturers/:id=200 lộ đủ 2 Material',
    matDetailBlocked.s === 403 && Array.isArray(matListItems) && matListItems.length === 0 && mfrRes.s === 200 && mfrMats.length === 2,
    `detail=${matDetailBlocked.s} listLen=${matListItems?.length} mfr=${mfrRes.s} len=${mfrMats.length}`)

  // ── PHẦN B: G4-01 (lọt allowed_categories ở inbound-returns/by-order & return-loose) ──
  const crBlocked = await callAs('/wms/inbound-returns', 'POST', {
    qty_semantics: 'base', warehouse_id: FIX.WH_QR.id, ship_to_name: `${TAG} KH`,
    reason_code: reason.value, reason: TAG, qa_hold: false,
    lines: [{ material_id: matQr.id, qty_base: 10 }],
  })
  // Admin tạo phiếu trả về cho matQr (thuộc category thật != GEM_ONLY_NONE)
  const crAdmin = await api('/wms/inbound-returns', 'POST', {
    qty_semantics: 'base', warehouse_id: FIX.WH_QR.id, ship_to_name: `${TAG} KH`,
    reason_code: reason.value, reason: TAG, qa_hold: false,
    lines: [{ material_id: matQr.id, qty_base: 10 }],
  })
  returnId = crAdmin.j?.data?.return_id ?? null
  importOrderId = crAdmin.j?.data?.imports?.[0]?.import_order_id ?? crAdmin.j?.data?.imports?.[0]?.id ?? null
  if (returnId && !importOrderId) {
    const imps = await restAll('ProductionImport', `select=id&return_id=eq.${returnId}`)
    importOrderId = imps[0]?.id ?? null
  }
  check('[2] Đối chứng: GEMG4 bị chặn 403 khi tạo phiếu trả về ngoài allowed_categories; admin tạo thành công',
    crBlocked.s === 403 && !!returnId && !!importOrderId,
    `blocked=${crBlocked.s} admin=${crAdmin.s} ret=${returnId} imp=${importOrderId}`)

  // GEMG4 đọc chi tiết và GHI nhận hàng lẻ vào phiếu ngoài allowed_categories
  const byOrdG4 = await callAs(`/wms/inbound-returns/by-order/${importOrderId}`)
  const looseG4 = await callAs(`/wms/inbound-orders/${importOrderId}/return-loose`, 'POST', {
    qty_semantics: 'base', source_pallet_code: srcPallet, qty_base: 10,
    location_id: locId, production_date: '2026-12-01', putaway_override_reason: TAG,
  })
  entryId = looseG4.j?.data?.entry_id ?? null
  const [entryDb] = entryId ? await restAll('InventoryEntry', `select=id,cartons_imported&id=eq.${entryId}`) : [null]
  const [scanDb] = entryId ? await restAll('inbound_return_scan', `select=id,qty_base&entry_id=eq.${entryId}`) : [null]
  console.log(`MEASURE G4-01: mat_cat=${matQr.category} user_cats=[GEM_ONLY_NONE] create_http=${crBlocked.s} by_order_http=${byOrdG4.s} loose_http=${looseG4.s} entry_qty=${entryDb?.cartons_imported} scan_qty=${scanDb?.qty_base}`)
  check('[G4-01] GEMG4 vượt rào allowed_categories: đọc by-order (200) và ghi return-loose (201) tạo tồn kho + return_scan',
    byOrdG4.s === 200 && looseG4.s === 201 && Number(entryDb?.cartons_imported) === 10 && Number(scanDb?.qty_base) === 10,
    `byOrd=${byOrdG4.s} loose=${looseG4.s} entry=${entryDb?.cartons_imported} scan=${scanDb?.qty_base}`)

  // ── PHẦN C: IN-06 (sửa số lượng pallet từ 10 -> 4 không đồng bộ inbound_return_scan) ──
  const up = await api(`/wms/inbound-orders/${importOrderId}/entries/${entryId}`, 'PATCH', {
    qty_semantics: 'base', cartons_imported: 4,
  })
  const [entryAfter] = await restAll('InventoryEntry', `select=id,cartons_imported,cartons_remaining&id=eq.${entryId}`)
  const [scanAfter] = await restAll('inbound_return_scan', `select=id,qty_base&entry_id=eq.${entryId}`)
  const repApi = await api(`/wms/inbound-returns/by-order/${importOrderId}`)
  const repSum = (repApi.j?.data?.scans ?? []).reduce((s, x) => s + Number(x.qty_base ?? 0), 0)
  console.log(`MEASURE IN-06: patch_http=${up.s} entry_imported=${entryAfter?.cartons_imported} entry_remaining=${entryAfter?.cartons_remaining} return_scan_qty=${scanAfter?.qty_base} api_by_order_sum=${repSum}`)
  check('[IN-06] Sửa pallet 10->4: InventoryEntry=4 nhưng inbound_return_scan vẫn là 10 (lệch 6)',
    up.s === 200 && Number(entryAfter?.cartons_imported) === 4 && Number(scanAfter?.qty_base) === 10 && repSum === 10,
    `patch=${up.s} entry=${entryAfter?.cartons_imported} scan=${scanAfter?.qty_base} apiSum=${repSum}`)
} finally {
  if (entryId) await restWrite('InventoryEntry', 'DELETE', `id=eq.${entryId}`).catch(() => {})
  // Dọn mọi phiếu trả về mang tag GEMG4 (kể cả lần chạy trước nếu có)
  const tagRets = await restAll('inbound_return', `select=id&ship_to_name=eq.${encodeURIComponent(TAG + ' KH')}`)
  for (const r of tagRets) {
    const imps = await restAll('ProductionImport', `select=id&return_id=eq.${r.id}`)
    for (const imp of imps) {
      await restWrite('InventoryEntry', 'DELETE', `import_order_id=eq.${imp.id}`).catch(() => {})
      await restWrite('ProductionImport', 'DELETE', `id=eq.${imp.id}`).catch(() => {})
    }
    await restWrite('inbound_return_scan', 'DELETE', `return_id=eq.${r.id}`).catch(() => {})
    await restWrite('inbound_return_line', 'DELETE', `return_id=eq.${r.id}`).catch(() => {})
    await restWrite('inbound_return', 'DELETE', `id=eq.${r.id}`).catch(() => {})
  }
  for (const mid of matIds) await restWrite('Material', 'DELETE', `id=eq.${mid}`).catch(() => {})
  if (mfrId) await restWrite('Manufacturer', 'DELETE', `id=eq.${mfrId}`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  const lE = await restAll('Employee', `select=id&employee_code=eq.${TAG}`)
  const lM = await restAll('Material', `select=id&material_code=like.${TAG}*`)
  const lMf = await restAll('Manufacturer', `select=id&code=eq.${TAG}`)
  const lR = await restAll('inbound_return', `select=id&ship_to_name=eq.${encodeURIComponent(TAG + ' KH')}`)
  const lI = entryId ? await restAll('InventoryEntry', `select=id&id=eq.${entryId}`) : []
  check('[9] Dọn sạch dữ liệu GEMG4 0 sót', lE.length === 0 && lM.length === 0 && lMf.length === 0 && lR.length === 0 && lI.length === 0,
    `emp=${lE.length} mat=${lM.length} mfr=${lMf.length} ret=${lR.length} inv=${lI.length}`)
}
finish('G4-RETURN-SCOPE')
