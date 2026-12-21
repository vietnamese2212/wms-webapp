// GÓI 72 — gán tay vào phiếu phân công chỉ người được giao kho của phiếu — G7-02
// Gemini viết khi test nhóm 7 (14/12, docs/plans/gemini-test-2026-12-14/g7.md) — phép kiểm khẳng định HÀNH VI ĐÚNG, Claude nâng thành gói hồi quy.
// G7-02 — assignmentController: assignOne & setPositions chỉ kiểm kho phiếu, không kiểm kho của employee_id đích
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite } from './lib.mjs'

const TAG = 'QA72AS'
await login()

let bcrypt
try { bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m) }
catch { console.error('Không load được bcrypt của backend'); process.exit(1) }

const now = () => new Date().toISOString()
const ids = { jts: [], emps: [], skills: [], layouts: [], sheets: [] }

async function cleanup() {
  for (const sh of ids.sheets) {
    await restWrite('WorkAssignment', 'DELETE', `sheet_id=eq.${sh}`).catch(() => {})
    await restWrite('WorkAssignmentSheet', 'DELETE', `id=eq.${sh}`).catch(() => {})
  }
  for (const l of ids.layouts) {
    await restWrite('WorkLayoutSkill', 'DELETE', `layout_id=eq.${l}`).catch(() => {})
    await restWrite('WorkLayout', 'DELETE', `id=eq.${l}`).catch(() => {})
  }
  for (const e of ids.emps) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e}`).catch(() => {})
  }
  for (const s of ids.skills) await restWrite('Skill', 'DELETE', `id=eq.${s}`).catch(() => {})
  for (const j of [...ids.jts].reverse()) await restWrite('JobTitle', 'DELETE', `id=eq.${j}`).catch(() => {})
}

try {
  const jtMgr = randomUUID(), jtSub = randomUUID()
  ids.jts.push(jtMgr, jtSub)
  await restWrite('JobTitle', 'POST', '', [
    { id: jtMgr, name: `${TAG}_MGR`, parent_id: null, module_permissions: { work_assignment: ['view', 'create', 'edit', 'manage_shift_rules'] }, updated_at: now() },
    { id: jtSub, name: `${TAG}_SUB`, parent_id: jtMgr, module_permissions: {}, updated_at: now() },
  ])

  const skId = randomUUID()
  ids.skills.push(skId)
  await restWrite('Skill', 'POST', '', [
    { id: skId, name: `${TAG}_SK1`, job_title_id: jtSub, is_active: true, created_at: now(), updated_at: now() },
  ])

  const mgrA = randomUUID(), empB = randomUUID()
  ids.emps.push(mgrA, empB)
  const pw = 'Gem' + randomUUID().slice(0, 10) + '9!'
  const hash = await bcrypt.hash(pw, 10)

  await restWrite('Employee', 'POST', '', [
    { id: mgrA, employee_code: `${TAG}M1`, name: `${TAG} Mgr A`, email: `${TAG.toLowerCase()}m1@test.local`, password: hash, is_active: true, job_title_id: jtMgr, warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED', updated_at: now() },
    { id: empB, employee_code: `${TAG}B1`, name: `${TAG} Emp Kho B`, email: `${TAG.toLowerCase()}b1@test.local`, password: hash, is_active: true, job_title_id: jtSub, warehouse_id: FIX.WH_QTY.id, warehouse_scope: 'ASSIGNED', updated_at: now() },
  ])
  await restWrite('UserWarehouseAccess', 'POST', '', [
    { id: randomUUID(), employee_id: mgrA, warehouse_id: FIX.WH_QR.id },
    { id: randomUUID(), employee_id: empB, warehouse_id: FIX.WH_QTY.id },
  ])

  const layA = randomUUID(), sheetA = randomUUID()
  ids.layouts.push(layA)
  ids.sheets.push(sheetA)
  await restWrite('WorkLayout', 'POST', '', [
    { id: layA, name: `${TAG}_LAY_A`, warehouse_id: FIX.WH_QR.id, is_active: true, created_at: now(), updated_at: now() },
  ])
  await restWrite('WorkAssignmentSheet', 'POST', '', [
    { id: sheetA, work_date: '2026-12-20', warehouse_id: FIX.WH_QR.id, layout_id: layA, status: 'DRAFT', created_at: now(), updated_at: now() },
  ])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}m1@test.local`, password: pw }),
  })
  const tk = (await lr.json())?.data?.token
  check('Đăng nhập tài khoản Mgr Kho A', !!tk, `http=${lr.status}`)

  const call = async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, {
      method, headers: { Authorization: `Bearer ${tk}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { s: r.status, j: await r.json().catch(() => null) }
  }

  // 1) assign-one nhân viên CHỈ thuộc Kho B vào phiếu Kho A
  const r1 = await call(`/hr/sheets/${sheetA}/assign-one`, 'POST', { employee_id: empB, skill_id: skId })
  const db1 = await restAll('WorkAssignment', `select=id,employee_id,skill_id,status&sheet_id=eq.${sheetA}&employee_id=eq.${empB}`)
  console.log(`  [MEASURE] assign-one empB vào sheetA: HTTP=${r1.s} DB_rows=${db1.length}`)
  check('G7-02a: assign-one từ chối nhân viên ngoài kho (kỳ vọng 403/422)', r1.s === 403 || r1.s === 422, `HTTP=${r1.s} DB_rows=${db1.length}`)

  // 2) assign-positions nhân viên CHỈ thuộc Kho B vào phiếu Kho A
  const r2 = await call(`/hr/sheets/${sheetA}/assign-positions`, 'POST', { employee_id: empB, skill_ids: [skId] })
  const db2 = await restAll('WorkAssignment', `select=id,employee_id,skill_id,status&sheet_id=eq.${sheetA}&employee_id=eq.${empB}`)
  console.log(`  [MEASURE] assign-positions empB vào sheetA: HTTP=${r2.s} DB_rows=${db2.length}`)
  check('G7-02b: assign-positions từ chối nhân viên ngoài kho (kỳ vọng 403/422)', r2.s === 403 || r2.s === 422, `HTTP=${r2.s} DB_rows=${db2.length}`)

  // 3) 22/12 (đóng vai vận hành): quy tắc ca dùng CHUNG mọi kho — quản lý một kho có quyền manage_shift_rules vẫn không thêm / xoá được
  const before = await restAll('ShiftRestRule', 'select=id')
  const r3 = await call('/hr/shift-rules', 'POST', { from_shift: 'CA2', to_shift: 'HC' })
  const after = await restAll('ShiftRestRule', 'select=id')
  if (r3.j?.data?.id) await restWrite('ShiftRestRule', 'DELETE', `id=eq.${r3.j.data.id}`).catch(() => {})
  const r4 = await call(`/hr/shift-rules/${before[0]?.id ?? randomUUID()}`, 'DELETE')
  check('G7-03: quản lý một kho không thêm / xoá quy tắc ca dùng chung (403, không ghi)', r3.s === 403 && r4.s === 403 && after.length === before.length, `POST=${r3.s} DELETE=${r4.s} số quy tắc ${before.length}→${after.length}`)
} finally {
  await cleanup()
  const leftEmp = await restAll('Employee', `select=id&employee_code=like.${TAG}*`)
  const leftLay = await restAll('WorkLayout', `select=id&name=like.${TAG}*`)
  console.log(`  [CLEANUP] left: emp=${leftEmp.length} lay=${leftLay.length}`)
}
finish('HR-ASSIGN-SCOPE')
