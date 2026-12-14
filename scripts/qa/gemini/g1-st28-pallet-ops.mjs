// ST-28: Toàn bộ module pallet_ops thiếu kiểm tra phạm vi Loại kho (allowed_categories)
// User chỉ có allowed_categories=[catA] trong kho WH_QTY, thử thao tác trên pallet thuộc catB (ngoài phạm vi):
// [1] POST /wms/pallet-ops/merge -> 200 & DB gán parent_pallet_code
// [2] GET  /wms/pallet-ops?search=TAG -> 200 & lộ lịch sử thao tác catB
// [3] POST /wms/pallet-ops/ungroup -> 200 & DB gỡ parent_pallet_code
// [4] POST /wms/pallet-ops/split -> 200 & DB trừ tồn gốc + sinh pallet con
// [5] POST /wms/pallet-ops/:id/undo -> 200 & DB hoàn tác tách trên pallet ngoài phạm vi
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite, resolveFixtures } from '../lib.mjs'

await login()
await resolveFixtures()

const TAG = `GEM-ST28-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const jid = randomUUID()
const eid = randomUUID()
const p1Id = randomUUID(), p2Id = randomUUID()
let p1Code = '', p2Code = ''

const bcrypt = await import('../../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)

async function callAs(token, path, method = 'GET', body) {
  const r = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const j = await r.json().catch(() => null)
  return { s: r.status, j }
}

try {
  const mats = await restAll('Material', 'select=id,material_code,category&category=not.is.null&limit=200')
  const matA = mats.find(m => m.category)
  const matB = mats.find(m => m.category && m.category !== matA.category)
  check('[0] Tìm 2 mã khác category', !!(matA && matB), `catA=${matA?.category} catB=${matB?.category}`)
  p1Code = `190826_${matB.material_code}_${TAG}_M1_901_B`
  p2Code = `190826_${matB.material_code}_${TAG}_M1_902_B`

  const pw = 'Gem' + randomUUID().slice(0, 10) + '!'
  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} JT`, updated_at: nowIso,
    module_permissions: { pallet_ops: ['view', 'merge', 'ungroup', 'split'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: eid, employee_code: TAG, name: `${TAG} NV`, email: `${TAG.toLowerCase()}@test.local`,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid,
    warehouse_id: FIX.WH_QTY.id, warehouse_scope: 'ASSIGNED',
    allowed_categories: [matA.category], updated_at: nowIso,
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QTY.id }])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}@test.local`, password: pw }),
  })
  const token = (await lr.json())?.data?.token
  check('[0] Đăng nhập user chỉ có catA', !!token, `http=${lr.status}`)

  // Dựng 2 pallet thuộc matB (catB ngoài phạm vi user) trong WH_QTY
  await restWrite('InventoryEntry', 'POST', null, [
    {
      id: p1Id, material_id: matB.id, pallet_code: p1Code, warehouse_id: FIX.WH_QTY.id, location_id: null,
      stack_layer: 1, cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 0, status: 'IN_STOCK',
      import_date: vnToday, production_date: '2001-03-01', notes: TAG, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: p2Id, material_id: matB.id, pallet_code: p2Code, warehouse_id: FIX.WH_QTY.id, location_id: null,
      stack_layer: 1, cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 0, status: 'IN_STOCK',
      import_date: vnToday, production_date: '2001-03-02', notes: TAG, created_at: nowIso, updated_at: nowIso,
    },
  ])

  // [1] MERGE pallet ngoài phạm vi loại hàng
  const m = await callAs(token, '/wms/pallet-ops/merge', 'POST', {
    target_pallet_code: p1Code, child_pallet_codes: [p2Code], warehouse_id: FIX.WH_QTY.id,
  })
  const [p2AfterMerge] = await restAll('InventoryEntry', `select=parent_pallet_code&id=eq.${p2Id}`)
  check('[1] LỖI THẬT: mergePallets cho dồn pallet ngoài allowed_categories',
    m.s === 200 && p2AfterMerge?.parent_pallet_code === p1Code,
    `http=${m.s} parent=${p2AfterMerge?.parent_pallet_code} err=${m.j?.error?.message ?? ''}`)

  // [2] LIST OPS đọc được thao tác của pallet ngoài phạm vi loại hàng
  const ls = await callAs(token, `/wms/pallet-ops?limit=50`, 'GET')
  const items = (ls.j?.data?.items ?? ls.j?.data ?? []).filter(o => o.operated_by === eid || (o.target_codes ?? []).includes(p1Code))
  check('[2] LỖI THẬT: listOps trả lịch sử thao tác pallet ngoài allowed_categories',
    ls.s === 200 && items.length >= 1,
    `http=${ls.s} count=${items.length}`)

  // [3] UNGROUP pallet ngoài phạm vi loại hàng
  const ug = await callAs(token, '/wms/pallet-ops/ungroup', 'POST', {
    pallet_codes: [p2Code], warehouse_id: FIX.WH_QTY.id,
  })
  const [p2AfterUg] = await restAll('InventoryEntry', `select=parent_pallet_code&id=eq.${p2Id}`)
  check('[3] LỖI THẬT: ungroupPallets cho gỡ dồn pallet ngoài allowed_categories',
    ug.s === 200 && p2AfterUg?.parent_pallet_code === null,
    `http=${ug.s} parent=${p2AfterUg?.parent_pallet_code}`)

  // [4] SPLIT pallet ngoài phạm vi loại hàng
  const sp = await callAs(token, '/wms/pallet-ops/split', 'POST', {
    source_pallet_code: p1Code, children: [{ qty: 3 }], warehouse_id: FIX.WH_QTY.id, qty_semantics: 'base',
  })
  const [p1AfterSplit] = await restAll('InventoryEntry', `select=cartons_remaining&id=eq.${p1Id}`)
  const childRows = await restAll('InventoryEntry', `select=id,pallet_code,cartons_remaining&pallet_code=like.*${TAG}*&id=neq.${p1Id}&id=neq.${p2Id}`)
  check('[4] LỖI THẬT: splitPallet cho tách pallet ngoài allowed_categories (10->7 + con 3)',
    sp.s === 200 && Number(p1AfterSplit?.cartons_remaining) === 7 && childRows.length === 1 && Number(childRows[0]?.cartons_remaining) === 3,
    `http=${sp.s} srcRem=${p1AfterSplit?.cartons_remaining} children=${childRows.length} err=${sp.j?.error?.message ?? ''}`)

  // [5] UNDO SPLIT ngoài phạm vi loại hàng
  const ops = await restAll('PalletOperation', `select=id,type&operated_by=eq.${eid}&type=eq.SPLIT&order=created_at.desc&limit=1`)
  const splitOpId = ops[0]?.id
  const un = splitOpId ? await callAs(token, `/wms/pallet-ops/${splitOpId}/undo`, 'POST', {}) : { s: 0 }
  const [p1AfterUndo] = await restAll('InventoryEntry', `select=cartons_remaining&id=eq.${p1Id}`)
  check('[5] LỖI THẬT: undoOp cho hoàn tác tách pallet ngoài allowed_categories (7->10)',
    un.s === 200 && Number(p1AfterUndo?.cartons_remaining) === 10,
    `http=${un.s} srcRem=${p1AfterUndo?.cartons_remaining} err=${un.j?.error?.message ?? ''}`)
} finally {
  await restWrite('PalletOperation', 'DELETE', `operated_by=eq.${eid}`).catch(() => {})
  const allEntries = await restAll('InventoryEntry', `select=id&pallet_code=like.*${TAG}*`)
  for (const r of allEntries) await restWrite('InventoryEntry', 'DELETE', `id=eq.${r.id}`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  const leftE = await restAll('InventoryEntry', `select=id&pallet_code=like.*${TAG}*`)
  const leftOp = await restAll('PalletOperation', `select=id&operated_by=eq.${eid}`)
  const leftU = await restAll('Employee', `select=id&id=eq.${eid}`)
  check('[9] Dọn GEM-ST28 0 sót', leftE.length === 0 && leftOp.length === 0 && leftU.length === 0,
    `entries=${leftE.length} ops=${leftOp.length} emp=${leftU.length}`)
}
finish('GEM-ST28')
