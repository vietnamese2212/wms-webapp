// R3-02: Kiểm lại ST-37 + ST-38 (commit 60298fe6):
// [1] ST-37/38: warehouseTypeUsage quên đếm SlottingPlan.categories (cột mới thêm cùng commit vào rename_warehouse_type) -> xoá lọt Loại kho đang có SlottingPlan.
// [2] ST-38: createPlan chỉ kiểm Loại kho theo line.material_id do client gửi, không kiểm pallet thật (entry_ids) thuộc loại nào -> user catA lập kế hoạch trỏ pallet catB.
import { login, api, check, finish, restAll, restWrite, FIX, BASE } from '../lib.mjs'
import { randomUUID } from 'crypto'
import bcrypt from '../../../backend/node_modules/bcrypt/bcrypt.js'

console.log('── R3-02: XOÁ LOẠI KHO ĐANG CÓ SLOTTING PLAN & PHẠM VI CREATE PLAN (ST-37/38) ──')
await login()

const TAG = `GEMR3S${Math.floor(Math.random() * 1e5)}`
const nowIso = new Date().toISOString()
const wh = FIX.WH_QR
const cleanup = { plans: [], lookups: [], entries: [], emps: [], jts: [] }

try {
  // ── [1] ST-37/38: Tạo Loại kho mới + 1 SlottingPlan ACTIVE dùng Loại kho đó -> gọi DELETE /wms/lookups/:id
  const crLk = await api('/wms/lookup', 'POST', { type: 'warehouse_type', value: TAG, label: `Test ${TAG}` })
  const lkId = crLk.j?.data?.id
  if (lkId) cleanup.lookups.push(lkId)
  check('[1a] Tạo Loại kho tạm để thử', crLk.s === 201 || crLk.s === 200, `s=${crLk.s} ${JSON.stringify(crLk.j?.error ?? '')}`)

  const planId1 = randomUUID()
  await restWrite('SlottingPlan', 'POST', '', [{
    id: planId1, warehouse_id: wh.id, name: `${TAG}-PLAN1`, status: 'ACTIVE',
    level: 'EASY', principle: 'FEFO', note: TAG, window_days: 30, n_lines: 0,
    categories: [TAG], created_by: TAG, updated_by: TAG, updated_at: nowIso,
  }])
  cleanup.plans.push(planId1)

  const delLk = await api(`/wms/lookup/${lkId}`, 'DELETE')
  const dbLk = await restAll('LookupValue', `select=id,value&id=eq.${lkId}`)
  const dbPl = await restAll('SlottingPlan', `select=id,categories,status&id=eq.${planId1}`)
  console.log('[1] DELETE lookup:', { s: delLk.s, err: delLk.j?.error, dbLk, dbPl })
  check('[1b] Xoá Loại kho đang có SlottingPlan ACTIVE: kỳ vọng bị chặn 409, thực tế đo được',
    delLk.s === 409 && dbLk.length === 1,
    `THỰC TẾ: http=${delLk.s}, LookupValue còn=${dbLk.length}, SlottingPlan.categories=${JSON.stringify(dbPl[0]?.categories)}`)

  // ── [2] ST-38: User chỉ được giao catA tạo SlottingPlan trỏ entry_ids thuộc catB
  const mats = await restAll('Material', 'select=id,material_code,category&category=not.is.null&limit=2000')
  const byCat = new Map()
  for (const m of mats) if (!byCat.has(m.category)) byCat.set(m.category, m)
  const [mA, mB] = [...byCat.values()]
  const [loc1, loc2] = await restAll('Location', `select=id,location_code&warehouse_id=eq.${wh.id}&is_active=eq.true&kind=eq.STORAGE&limit=2`)
  if (!mA || !mB || !loc1 || !loc2) throw new Error('Thiếu fixture 2 loại kho hoặc 2 vị trí')

  const eB = randomUUID()
  await restWrite('InventoryEntry', 'POST', '', [{
    id: eB, material_id: mB.id, pallet_code: `${TAG}_PB`, warehouse_id: wh.id, location_id: loc1.id,
    status: 'IN_STOCK', cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 0,
    import_date: nowIso.slice(0, 10), stack_layer: 1, notes: TAG, created_at: nowIso, updated_at: nowIso,
  }])
  cleanup.entries.push(eB)

  const jid = randomUUID(), empId = randomUUID()
  const pw = 'Gem' + randomUUID().slice(0, 8) + '!1'
  await restWrite('JobTitle', 'POST', '', [{ id: jid, name: `${TAG} slotting`, updated_at: nowIso, module_permissions: { slotting: ['view', 'plan'] } }])
  cleanup.jts.push(jid)
  const hash = await bcrypt.hash(pw, 10)
  await restWrite('Employee', 'POST', '', [{
    id: empId, employee_code: `${TAG}01`, name: `${TAG} ${mA.category}`, email: `${TAG.toLowerCase()}@test.local`,
    password: hash, is_active: true, job_title_id: jid, warehouse_id: wh.id,
    warehouse_scope: 'ASSIGNED', allowed_categories: [mA.category], updated_at: nowIso,
  }])
  cleanup.emps.push(empId)
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: empId, warehouse_id: wh.id }])

  const loginRes = await (await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}@test.local`, password: pw }),
  })).json()
  const tkA = loginRes?.data?.token
  check('[2a] Đăng nhập user giới hạn loại A', !!tkA, `catA=${mA.category} catB=${mB.category}`)

  const crPlan = await fetch(`${BASE}/api/wms/slotting/plans`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tkA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      warehouse_id: wh.id, name: `${TAG}-CROSSCAT`, level: 'EASY', principle: 'FEFO',
      lines: [{
        material_id: mA.id, material_code: mA.material_code,
        from_location_id: loc1.id, from_location_code: loc1.location_code,
        to_location_id: loc2.id, to_location_code: loc2.location_code,
        entry_ids: [eB],
      }],
    }),
  })
  const crPlanJ = await crPlan.json().catch(() => null)
  const planId2 = crPlanJ?.data?.id
  if (planId2) cleanup.plans.push(planId2)
  const dbLines2 = planId2 ? await restAll('SlottingPlanLine', `select=id,material_id,entry_ids&plan_id=eq.${planId2}`) : []
  console.log('[2] createPlan cross-cat:', { s: crPlan.status, id: planId2, err: crPlanJ?.error, dbLines2 })
  check('[2b] User loại A tạo SlottingPlan trỏ pallet loại B (giả material_id=A): kỳ vọng chặn 403/422, thực tế đo được',
    crPlan.status === 403 || crPlan.status === 422,
    `THỰC TẾ: http=${crPlan.status}, planId=${planId2 ?? 'none'}, entry_ids trong DB=${JSON.stringify(dbLines2[0]?.entry_ids ?? [])}`)
} finally {
  for (const id of cleanup.plans) {
    await restWrite('SlottingPlanLine', 'DELETE', `plan_id=eq.${id}`).catch(() => {})
    await restWrite('SlottingPlan', 'DELETE', `id=eq.${id}`).catch(() => {})
  }
  for (const id of cleanup.entries) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of cleanup.emps) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${id}`).catch(() => {})
  }
  for (const id of cleanup.jts) await restWrite('JobTitle', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of cleanup.lookups) await restWrite('LookupValue', 'DELETE', `id=eq.${id}`).catch(() => {})
  await restWrite('warehouse_type_configs', 'DELETE', `type_code=eq.${TAG}`).catch(() => {})

  const l1 = await restAll('SlottingPlan', `select=id&name=like.${TAG}*`)
  const l2 = await restAll('Employee', `select=id&employee_code=like.${TAG}*`)
  const l3 = await restAll('LookupValue', `select=id&value=eq.${TAG}`)
  const l4 = await restAll('InventoryEntry', `select=id&pallet_code=like.${TAG}*`)
  check('[9] Dọn sạch dữ liệu GEM 0 sót', l1.length === 0 && l2.length === 0 && l3.length === 0 && l4.length === 0,
    `plans=${l1.length} emps=${l2.length} lks=${l3.length} ents=${l4.length}`)
}
finish('R3-SLOTTING-WT')
