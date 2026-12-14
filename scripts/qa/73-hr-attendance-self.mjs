// GÓI 73 — chỉ có quyền tự chấm công thì chỉ xem công của chính mình — G7-03
// Gemini viết khi test nhóm 7 (14/12, docs/plans/gemini-test-2026-12-14/g7.md) — phép kiểm khẳng định HÀNH VI ĐÚNG, Claude nâng thành gói hồi quy.
// G7-03 — attendanceController: listAttendance không kiểm quyền attendance.view, tài khoản chỉ có self_log đọc được công của mọi người khác
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite } from './lib.mjs'

const TAG = 'QA73AT'
await login()

let bcrypt
try { bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m) }
catch { console.error('Không load được bcrypt của backend'); process.exit(1) }

const now = () => new Date().toISOString()
const ids = { jts: [], emps: [], atts: [] }

async function cleanup() {
  for (const a of ids.atts) await restWrite('Attendance', 'DELETE', `id=eq.${a}`).catch(() => {})
  for (const e of ids.emps) {
    await restWrite('Attendance', 'DELETE', `employee_id=eq.${e}`).catch(() => {})
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e}`).catch(() => {})
  }
  for (const j of ids.jts) await restWrite('JobTitle', 'DELETE', `id=eq.${j}`).catch(() => {})
}

try {
  const jtSelf = randomUUID()
  ids.jts.push(jtSelf)
  // Chỉ có attendance.self_log — KHÔNG có attendance.view, edit, report
  await restWrite('JobTitle', 'POST', '', [
    { id: jtSelf, name: `${TAG}_SELFLOG`, module_permissions: { attendance: ['self_log'] }, updated_at: now() },
  ])

  const empSelf = randomUUID(), empOther = randomUUID()
  ids.emps.push(empSelf, empOther)
  const pw = 'Gem' + randomUUID().slice(0, 10) + '9!'
  const hash = await bcrypt.hash(pw, 10)

  await restWrite('Employee', 'POST', '', [
    { id: empSelf, employee_code: `${TAG}01`, name: `${TAG} SelfOnly`, email: `${TAG.toLowerCase()}01@test.local`, password: hash, is_active: true, job_title_id: jtSelf, warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED', updated_at: now() },
    { id: empOther, employee_code: `${TAG}02`, name: `${TAG} OtherUser`, email: `${TAG.toLowerCase()}02@test.local`, password: hash, is_active: true, job_title_id: jtSelf, warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED', updated_at: now() },
  ])
  await restWrite('UserWarehouseAccess', 'POST', '', [
    { id: randomUUID(), employee_id: empSelf, warehouse_id: FIX.WH_QR.id },
    { id: randomUUID(), employee_id: empOther, warehouse_id: FIX.WH_QR.id },
  ])

  const attDay = '2026-12-10'
  const attId = randomUUID()
  ids.atts.push(attId)
  await restWrite('Attendance', 'POST', '', [
    { id: attId, employee_id: empOther, warehouse_id: FIX.WH_QR.id, work_date: attDay, kind: 'CA1', ot_hours: 3, early_leave_hours: 0, note: `${TAG}_PRIVATE_NOTE`, created_at: now(), updated_at: now() },
  ])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}01@test.local`, password: pw }),
  })
  const tk = (await lr.json())?.data?.token
  check('Đăng nhập tài khoản chỉ có attendance.self_log', !!tk, `http=${lr.status}`)

  const call = async (path) => {
    const r = await fetch(`${BASE}/api${path}`, { headers: { Authorization: `Bearer ${tk}` } })
    return { s: r.status, j: await r.json().catch(() => null) }
  }

  const dbCheck = await restAll('Attendance', `select=id,employee_id,ot_hours,note&id=eq.${attId}`)
  const rAll = await call(`/hr/attendance?date_from=${attDay}&date_to=${attDay}`)
  const leakedAll = (rAll.j?.data ?? []).filter(r => r.employee_id === empOther)
  const rTarget = await call(`/hr/attendance?employee_id=${empOther}&date_from=${attDay}&date_to=${attDay}`)
  const leakedTarget = (rTarget.j?.data ?? []).filter(r => r.employee_id === empOther)

  console.log(`  [MEASURE] DB_other_rows=${dbCheck.length} | list_all HTTP=${rAll.s} total=${(rAll.j?.data ?? []).length} leaked_other=${leakedAll.length} | list_by_empId HTTP=${rTarget.s} leaked=${leakedTarget.length} note=${leakedTarget[0]?.note ?? 'none'}`)
  check('G7-03a: self_log gọi GET /hr/attendance KHÔNG lộ công người khác', leakedAll.length === 0, `lộ=${leakedAll.length} (tổng trả về=${(rAll.j?.data ?? []).length})`)
  check('G7-03b: self_log gọi GET /hr/attendance?employee_id=người_khác KHÔNG lộ công người khác', leakedTarget.length === 0, `HTTP=${rTarget.s} lộ=${leakedTarget.length} ot=${leakedTarget[0]?.ot_hours} note=${leakedTarget[0]?.note}`)
} finally {
  await cleanup()
  const leftEmp = await restAll('Employee', `select=id&employee_code=like.${TAG}*`)
  const leftAtt = await restAll('Attendance', `select=id&note=like.${TAG}*`)
  console.log(`  [CLEANUP] left: emp=${leftEmp.length} att=${leftAtt.length}`)
}
finish('HR-ATTENDANCE-SELF')
