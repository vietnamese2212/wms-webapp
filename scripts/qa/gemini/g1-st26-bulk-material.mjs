// ST-26: bulkTransferMaterial (PATCH /wms/inventory/bulk-material)
// [1] Lọt phạm vi Loại kho (allowed_categories) ở mã đích: user chỉ có quyền trên catA đổi pallet sang mã thuộc catB ngoài phạm vi -> 200 & DB đổi sang matB
// [2] Đổi mã pallet đang LOOSE_PICKING có cartons_reserved=4 -> 200 & DB đổi material_id trong khi giữ nguyên cartons_reserved=4
// [3] Đổi mã pallet số lẻ (12.5) sang mã có entry_unit (bắt buộc nguyên) -> 200 & DB tồn 12.5 trên mã nguyên
import { randomUUID } from 'crypto'
import { login, api, check, finish, FIX, BASE, restAll, restWrite, resolveFixtures } from '../lib.mjs'

await login()
await resolveFixtures()

const TAG = `GEM-ST26-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const seededEntries = []
const jid = randomUUID()
const eid = randomUUID()

const bcrypt = await import('../../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)

async function callAs(token, path, method, body) {
  const r = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  const j = await r.json().catch(() => null)
  return { s: r.status, j }
}

try {
  // Tìm 2 mã hàng thuộc 2 category khác nhau (ưu tiên matB có entry_unit để kiểm luôn case số lẻ)
  const mats = await restAll('Material', 'select=id,material_code,category,base_unit,entry_unit,units_per_carton&category=not.is.null&limit=200')
  const matA = mats.find(m => m.category)
  const matB = mats.find(m => m.category && m.category !== matA.category && m.entry_unit)
    ?? mats.find(m => m.category && m.category !== matA.category)
  check('[0] Tìm được 2 mã hàng khác category', !!(matA && matB), `matA=${matA?.material_code}(${matA?.category}) matB=${matB?.material_code}(${matB?.category},entry=${matB?.entry_unit})`)

  // Tạo user chỉ có quyền kho WH_QTY + duy nhất category của matA
  const pw = 'Gem' + randomUUID().slice(0, 10) + '!'
  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} JT`, updated_at: nowIso,
    module_permissions: { inventory: ['view', 'recode'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: eid, employee_code: `${TAG}`, name: `${TAG} NV`, email: `${TAG.toLowerCase()}@test.local`,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid,
    warehouse_id: FIX.WH_QTY.id, warehouse_scope: 'ASSIGNED',
    allowed_categories: [matA.category], updated_at: nowIso,
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QTY.id }])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}@test.local`, password: pw }),
  })
  const lj = await lr.json()
  const token = lj?.data?.token
  check('[0] Đăng nhập user hẹp loại kho thành công', !!token, `http=${lr.status}`)

  // Dựng 2 pallet thuộc matA trong WH_QTY
  const e1 = randomUUID(), e2 = randomUUID()
  await restWrite('InventoryEntry', 'POST', null, [
    {
      id: e1, material_id: matA.id, pallet_code: `${TAG}-P1`, warehouse_id: FIX.WH_QTY.id, location_id: null,
      stack_layer: 1, cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 4, status: 'LOOSE_PICKING',
      import_date: vnToday, production_date: '2001-02-01', notes: TAG, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: e2, material_id: matA.id, pallet_code: `${TAG}-P2`, warehouse_id: FIX.WH_QTY.id, location_id: null,
      stack_layer: 1, cartons_imported: 12.5, cartons_remaining: 12.5, cartons_reserved: 0, status: 'IN_STOCK',
      import_date: vnToday, production_date: '2001-02-02', notes: TAG, created_at: nowIso, updated_at: nowIso,
    },
  ])
  seededEntries.push(e1, e2)

  // [1] + [2]: User chỉ có allowed_categories=[matA.category] đổi e1 (đang LOOSE_PICKING, cartons_reserved=4) sang matB (khác category!)
  const r1 = await callAs(token, '/wms/inventory/bulk-material', 'PATCH', { ids: [e1], material_id: matB.id })
  const [db1] = await restAll('InventoryEntry', `select=id,material_id,cartons_remaining,cartons_reserved,status&id=eq.${e1}`)
  console.log('ST26 [1+2] HTTP:', r1.s, 'db1:', JSON.stringify(db1))
  check('[1+2] LỖI THẬT: bulkTransferMaterial cho user đổi sang mã ngoài allowed_categories VÀ bỏ qua cartons_reserved=4 (LOOSE_PICKING)',
    r1.s === 200 && db1?.material_id === matB.id && Number(db1?.cartons_reserved) === 4 && db1?.status === 'LOOSE_PICKING',
    `http=${r1.s} mat=${db1?.material_id === matB.id ? 'matB' : 'other'} reserved=${db1?.cartons_reserved} status=${db1?.status}`)

  // [3]: Đổi e2 (cartons_remaining=12.5) sang matB (có entry_unit -> bắt buộc nguyên)
  const r2 = await api('/wms/inventory/bulk-material', 'PATCH', { ids: [e2], material_id: matB.id })
  const [db2] = await restAll('InventoryEntry', `select=id,material_id,cartons_remaining&id=eq.${e2}`)
  console.log('ST26 [3] HTTP:', r2.s, 'db2:', JSON.stringify(db2), 'matB.entry_unit:', matB.entry_unit)
  check('[3] LỖI THẬT: bulkTransferMaterial đổi pallet số lẻ 12.5 sang mã entry_unit mà không chặn',
    r2.s === 200 && db2?.material_id === matB.id && Number(db2?.cartons_remaining) === 12.5,
    `http=${r2.s} rem=${db2?.cartons_remaining} matB.entry_unit=${matB.entry_unit}`)
} finally {
  for (const id of seededEntries) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  const leftE = seededEntries.length ? await restAll('InventoryEntry', `select=id&id=in.(${seededEntries.join(',')})`) : []
  const leftU = await restAll('Employee', `select=id&id=eq.${eid}`)
  check('[9] Dọn GEM-ST26 0 sót', leftE.length === 0 && leftU.length === 0, `entries=${leftE.length} emp=${leftU.length}`)
}
finish('GEM-ST26')
