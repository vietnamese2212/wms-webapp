// GÓI 71 — skill nhân viên theo phạm vi hồ sơ nhân sự (kho được giao ∩ cấp dưới + chính mình) — G7-01
// Gemini viết khi test nhóm 7 (14/12, docs/plans/gemini-test-2026-12-14/g7.md) — phép kiểm khẳng định HÀNH VI ĐÚNG, Claude nâng thành gói hồi quy.
// G7-01 — skillController: getEmployeeSkills & setEmployeeSkills thiếu phạm vi kho và cho sửa đồng cấp
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite } from './lib.mjs'

const TAG = 'QA71SK'
await login()

let bcrypt
try { bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m) }
catch { console.error('Không load được bcrypt của backend'); process.exit(1) }

const now = () => new Date().toISOString()
const ids = { jts: [], emps: [], skills: [] }

async function cleanup() {
  for (const e of ids.emps) {
    await restWrite('EmployeeSkill', 'DELETE', `employee_id=eq.${e}`).catch(() => {})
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
    { id: jtMgr, name: `${TAG}_MGR`, parent_id: null, module_permissions: { work_skill: ['view', 'assign'] }, updated_at: now() },
    { id: jtSub, name: `${TAG}_SUB`, parent_id: jtMgr, module_permissions: {}, updated_at: now() },
  ])

  const skSub1 = randomUUID(), skSub2 = randomUUID(), skMgr1 = randomUUID()
  ids.skills.push(skSub1, skSub2, skMgr1)
  await restWrite('Skill', 'POST', '', [
    { id: skSub1, name: `${TAG}_SK1`, job_title_id: jtSub, is_active: true, created_at: now(), updated_at: now() },
    { id: skSub2, name: `${TAG}_SK2`, job_title_id: jtSub, is_active: true, created_at: now(), updated_at: now() },
    { id: skMgr1, name: `${TAG}_SKM`, job_title_id: jtMgr, is_active: true, created_at: now(), updated_at: now() },
  ])

  const mgrA = randomUUID(), subB = randomUUID(), peerB = randomUUID()
  ids.emps.push(mgrA, subB, peerB)
  const pw = 'Gem' + randomUUID().slice(0, 10) + '9!'
  const hash = await bcrypt.hash(pw, 10)

  await restWrite('Employee', 'POST', '', [
    { id: mgrA, employee_code: `${TAG}M1`, name: `${TAG} Mgr A`, email: `${TAG.toLowerCase()}m1@test.local`, password: hash, is_active: true, job_title_id: jtMgr, warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED', updated_at: now() },
    { id: subB, employee_code: `${TAG}S2`, name: `${TAG} Sub B`, email: `${TAG.toLowerCase()}s2@test.local`, password: hash, is_active: true, job_title_id: jtSub, warehouse_id: FIX.WH_QTY.id, warehouse_scope: 'ASSIGNED', updated_at: now() },
    { id: peerB, employee_code: `${TAG}P2`, name: `${TAG} Peer B`, email: `${TAG.toLowerCase()}p2@test.local`, password: hash, is_active: true, job_title_id: jtMgr, warehouse_id: FIX.WH_QTY.id, warehouse_scope: 'ASSIGNED', updated_at: now() },
  ])
  await restWrite('UserWarehouseAccess', 'POST', '', [
    { id: randomUUID(), employee_id: mgrA, warehouse_id: FIX.WH_QR.id },
    { id: randomUUID(), employee_id: subB, warehouse_id: FIX.WH_QTY.id },
    { id: randomUUID(), employee_id: peerB, warehouse_id: FIX.WH_QTY.id },
  ])
  await restWrite('EmployeeSkill', 'POST', '', [
    { id: randomUUID(), employee_id: subB, skill_id: skSub1, priority: 1, created_at: now(), updated_at: now() },
    { id: randomUUID(), employee_id: peerB, skill_id: skMgr1, priority: 1, created_at: now(), updated_at: now() },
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

  // 1) Đọc & ghi đè skill của cấp dưới ở KHO B (ngoài phạm vi kho)
  const gSub = await call(`/hr/employees/${subB}/skills`)
  const pSub = await call(`/hr/employees/${subB}/skills`, 'PUT', { skills: [{ skill_id: skSub2, priority: 2 }] })
  const dbSub = await restAll('EmployeeSkill', `select=skill_id,priority&employee_id=eq.${subB}`)
  console.log(`  [MEASURE] subB (Kho B): GET=${gSub.s} PUT=${pSub.s} DB_after=${JSON.stringify(dbSub)}`)
  check('G7-01a: Mgr Kho A đọc được skill cấp dưới Kho B (kỳ vọng 403)', gSub.s === 403, `thực tế=${gSub.s}`)
  check('G7-01b: Mgr Kho A ghi đè được skill cấp dưới Kho B (kỳ vọng 403)', pSub.s === 403 && dbSub.some(r => r.skill_id === skSub1), `PUT=${pSub.s} DB_skills=${dbSub.map(r => r.skill_id).join(',')}`)

  // 2) Đọc & xoá sạch skill của ĐỒNG CẤP (cùng JobTitle) ở KHO B
  const gPeer = await call(`/hr/employees/${peerB}/skills`)
  const pPeer = await call(`/hr/employees/${peerB}/skills`, 'PUT', { skills: [] })
  const dbPeer = await restAll('EmployeeSkill', `select=skill_id,priority&employee_id=eq.${peerB}`)
  console.log(`  [MEASURE] peerB (cùng chức danh, Kho B): GET=${gPeer.s} PUT=${pPeer.s} DB_after_count=${dbPeer.length}`)
  check('G7-01c: Mgr Kho A đọc được skill đồng cấp Kho B (kỳ vọng 403)', gPeer.s === 403, `thực tế=${gPeer.s}`)
  check('G7-01d: Mgr Kho A xoá sạch skill đồng cấp Kho B (kỳ vọng 403)', pPeer.s === 403 && dbPeer.length === 1, `PUT=${pPeer.s} DB_count=${dbPeer.length}`)
} finally {
  await cleanup()
  const leftEmp = await restAll('Employee', `select=id&employee_code=like.${TAG}*`)
  const leftJt = await restAll('JobTitle', `select=id&name=like.${TAG}*`)
  const leftSk = await restAll('Skill', `select=id&name=like.${TAG}*`)
  console.log(`  [CLEANUP] left: emp=${leftEmp.length} jt=${leftJt.length} sk=${leftSk.length}`)
}
finish('HR-SKILL-SCOPE')
