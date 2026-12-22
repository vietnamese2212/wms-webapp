// GÓI 83 — rà logic Nhân sự (16/12): nghỉ phép · chấm công · phân công · kỹ năng · tài khoản · phiên đăng nhập.
// Mỗi phép khẳng định HÀNH VI ĐÚNG và đã đỏ trên bản trước 16/12. Dữ liệu tự seed có tag, dọn sạch.
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, api, restAll, restWrite } from './lib.mjs'

const TAG = 'QA83HR'
await login()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const now = () => new Date().toISOString()
const WA = FIX.WH_QR.id
const day = (n) => { const d = new Date(Date.now() + 7 * 3600_000); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const TODAY = day(0)
const PW = 'Gem' + randomUUID().slice(0, 10) + '9!'
const hash = await bcrypt.hash(PW, 10)

const jtMgr = randomUUID(), jtSub = randomUUID(), dept = (await restAll('Department', 'select=id&limit=1'))[0]?.id
const E = {}   // tên → id
const skA = randomUUID(), skB = randomUUID(), skC = randomUUID()

async function cleanup() {
  const emps = (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).map(e => e.id)
  const layIds = (await restAll('WorkLayout', `select=id&name=like.${TAG}*`)).map(l => l.id)
  for (const l of layIds) { await restWrite('WorkAssignmentSheet', 'DELETE', `layout_id=eq.${l}`); await restWrite('WorkLayout', 'DELETE', `id=eq.${l}`) }
  for (const e of emps) {
    for (const t of ['Attendance', 'LeaveRequest', 'WorkAssignment', 'EmployeeSkill', 'UserWarehouseAccess']) await restWrite(t, 'DELETE', `employee_id=eq.${e}`)
    await restWrite('auth_login_events', 'DELETE', `employee_id=eq.${e}`).catch(() => {})
    await restWrite('admin_audit_events', 'DELETE', `target_id=eq.${e}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e}`)
  }
  for (const s of [skA, skB, skC]) await restWrite('Skill', 'DELETE', `id=eq.${s}`).catch(() => {})
  for (const j of await restAll('JobTitle', `select=id&name=like.${TAG}*&order=parent_id.asc.nullslast`)) { await restWrite('admin_audit_events', 'DELETE', `target_id=eq.${j.id}`).catch(() => {}); await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`) }
}
const mkEmp = (key, jt, over = {}) => { E[key] = randomUUID(); return { id: E[key], employee_code: `${TAG}_${key}`, name: `${TAG} ${key}`, email: `${TAG}_${key}@test.local`.toLowerCase(), password: hash, is_active: true, job_title_id: jt, warehouse_id: null, warehouse_scope: 'ASSIGNED', updated_at: now(), created_at: now(), ...over } }
const as = async (key) => {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${TAG}_${key}@test.local`.toLowerCase(), password: PW }) })
  const j = await r.json()
  const tk = j?.data?.token
  const call = async (path, method = 'GET', body) => {
    const x = await fetch(`${BASE}/api${path}`, { method, headers: { Authorization: `Bearer ${tk}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { s: x.status, j: await x.json().catch(() => null) }
  }
  call.user = j?.data?.user; call.status = r.status
  return call
}
const att = (emp, from, to = from) => restAll('Attendance', `select=*&employee_id=eq.${emp}&work_date=gte.${from}&work_date=lte.${to}&order=work_date`)
const leaveRow = async (id) => (await restAll('LeaveRequest', `select=*&id=eq.${id}`))[0] ?? {}

await cleanup()
try {
  await restWrite('JobTitle', 'POST', '', [
    { id: jtMgr, name: `${TAG}_MGR`, parent_id: null, module_permissions: { leave: ['view', 'request', 'approve', 'delete'], attendance: ['view', 'self_log', 'edit', 'report'], work_assignment: ['view', 'create', 'edit', 'publish', 'delete', 'manage_layout'], work_skill: ['view', 'create', 'edit', 'delete', 'assign'], user_admin: ['view', 'delete'] }, updated_at: now() },
  ])
  await restWrite('JobTitle', 'POST', '', [
    { id: jtSub, name: `${TAG}_SUB`, parent_id: jtMgr, module_permissions: { leave: ['view', 'request', 'delete'], attendance: ['view', 'self_log'] }, updated_at: now() },
  ])
  const old = new Date(Date.now() - 90 * 86_400_000).toISOString()
  const emps = [mkEmp('M1', jtMgr), mkEmp('M2', jtMgr), mkEmp('N1', jtSub), mkEmp('N2', jtSub), mkEmp('N3', jtSub), mkEmp('N4', jtSub), mkEmp('LEFT', jtSub, { is_active: false }), mkEmp('WORKED', jtSub), mkEmp('TYPO', jtSub)]
  await restWrite('Employee', 'POST', '', emps)
  const whB = (await restAll('Warehouse', `select=id&id=neq.${WA}&is_active=eq.true&limit=1`))[0].id
  await restWrite('UserWarehouseAccess', 'POST', '', emps.map(e => ({ id: randomUUID(), employee_id: e.id, warehouse_id: WA })))
  const mgr = await as('M1'), mgr2 = await as('M2'), n1 = await as('N1')
  check('Dựng dữ liệu + đăng nhập quản lý / nhân viên', mgr.status === 200 && n1.status === 200, `${mgr.status}/${n1.status}`)

  // ── Nghỉ phép ──
  const D1 = day(20), D3 = day(22)
  const two = await Promise.all(Array.from({ length: 6 }, () => n1('/hr/leaves', 'POST', { date_from: D1, date_to: D3 })))
  const n1Leaves = await restAll('LeaveRequest', `select=id&employee_id=eq.${E.N1}`)
  check('[1] Bấm Gửi đơn 6 lượt cùng lúc → đúng MỘT đơn', n1Leaves.length === 1 && two.filter(r => r.s === 201).length === 1 && two.every(r => [201, 409].includes(r.s)), `đơn=${n1Leaves.length} · ${two.map(r => r.s)}`)
  const LV = n1Leaves[0]?.id
  for (const x of n1Leaves.slice(1)) await restWrite('LeaveRequest', 'DELETE', `id=eq.${x.id}`)   // bản lỗi đẻ ra nhiều đơn: dọn để các phép sau đo đúng việc của mình

  let r = await mgr(`/hr/leaves/${LV}/decide`, 'PATCH', { status: 'REJECTED' })
  r = await n1('/hr/leaves', 'POST', { date_from: D1, date_to: D1 })
  const LV2 = r.j?.data?.id
  r = await mgr(`/hr/leaves/${LV}/decide`, 'PATCH', { status: 'APPROVED' })
  check('[2] Duyệt lại đơn đã Từ chối khi đã có đơn mới trùng ngày → chặn, nói rõ ngày', r.s === 409 && /trùng ngày/.test(r.j?.error?.message ?? ''), `s=${r.s} "${r.j?.error?.message ?? ''}"`)

  await restWrite('LeaveRequest', 'PATCH', `id=eq.${LV}`, { status: 'REJECTED' })
  r = await mgr(`/hr/leaves/${LV2}/decide`, 'PATCH', { status: 'APPROVED' })
  r = await n1(`/hr/leaves/${LV2}`, 'PUT', { leave_type: 'UNPAID' })
  check('[3] Nhân viên tự đổi LOẠI NGHỈ của đơn đã duyệt → chặn (như đổi ngày)', r.s === 403 && (await leaveRow(LV2)).leave_type === 'ANNUAL', `s=${r.s} loại=${(await leaveRow(LV2)).leave_type}`)

  // hai quản lý bấm ngược nhau
  r = await n1('/hr/leaves', 'POST', { date_from: day(30), date_to: day(31) })
  const LV3 = r.j?.data?.id
  const duel = await Promise.all([mgr(`/hr/leaves/${LV3}/decide`, 'PATCH', { status: 'APPROVED', expect: 'PENDING' }), mgr2(`/hr/leaves/${LV3}/decide`, 'PATCH', { status: 'REJECTED', expect: 'PENDING' })])
  const st3 = (await leaveRow(LV3)).status, a3 = (await att(E.N1, day(30), day(31))).length
  check('[4] Hai quản lý bấm Duyệt và Từ chối cùng lúc → một người được, người kia bị báo, bảng công khớp trạng thái', duel.filter(x => x.s === 200).length === 1 && duel.some(x => x.s === 409) && a3 === (st3 === 'APPROVED' ? 2 : 0), `${duel.map(x => x.s)} · ${st3} · công=${a3}`)

  // công bị đè được trả lại
  const PAST = day(-3)
  await restWrite('Attendance', 'POST', '', [{ id: randomUUID(), employee_id: E.N2, warehouse_id: WA, work_date: PAST, kind: 'CA2', ot_hours: 3, early_leave_hours: 0, note: 'làm thật', created_at: now(), updated_at: now() }])
  r = await mgr('/hr/leaves', 'POST', { employee_id: E.N2, date_from: PAST, date_to: day(-2) })
  const LV4 = r.j?.data?.id
  r = await mgr(`/hr/leaves/${LV4}/decide`, 'PATCH', { status: 'APPROVED' })
  const during = await att(E.N2, PAST, day(-2))
  const conf = r.j?.data?.conflicts ?? []
  await mgr(`/hr/leaves/${LV4}/decide`, 'PATCH', { status: 'REJECTED' })
  const after = await att(E.N2, PAST, day(-2))
  check('[5] Duyệt nhầm rồi gỡ duyệt → công thật (Ca 2 + 3 giờ tăng ca) trở lại nguyên vẹn', during.length === 2 && during.every(a => a.kind === 'LEAVE') && conf.length === 1 && after.length === 1 && after[0].kind === 'CA2' && Number(after[0].ot_hours) === 3 && after[0].note === 'làm thật', `lúc nghỉ=${during.map(a => a.kind)} · sau=${after.map(a => `${a.kind}+${a.ot_hours}`)}`)

  r = await mgr('/hr/leaves', 'POST', { employee_id: E.N2, date_from: day(40), date_to: '2062-01-01' })
  check('[6] Gõ nhầm năm (nghỉ tới 2062) → chặn 400', r.s === 400, `s=${r.s}`)

  // (user chốt 22/12) lý do + loại nghỉ là chuyện riêng: đồng nghiệp chỉ thấy "nghỉ ngày nào"
  {
    const secret = `${TAG} khám bệnh`
    const lp = (await n1('/hr/leaves', 'POST', { date_from: day(45), date_to: day(45), leave_type: 'SICK', reason: secret })).j?.data?.id
    const n2 = await as('N2')
    const see = async (who, q = '&page=1&page_size=200') => { const x = await who(`/hr/leaves?date_from=${day(45)}&date_to=${day(45)}${q}`); const d = x.j?.data; return (Array.isArray(d) ? d : d?.items ?? []).find(l => l.id === lp) }
    const [oth, oth2, self, boss] = [await see(n2), await see(n2, ''), await see(n1), await see(mgr)]
    check('[6b] Đồng nghiệp thấy ai nghỉ ngày nào nhưng KHÔNG thấy lý do / loại nghỉ (cũ: thấy cả) · chính mình và người duyệt vẫn đọc được',
      [oth, oth2].every(l => l && l.reason === null && l.leave_type === null) && self?.reason === secret && boss?.reason === secret && boss?.leave_type === 'SICK',
      `đồng nghiệp=${JSON.stringify([oth, oth2].map(l => l && [l.reason, l.leave_type]))} mình=${self?.reason} sếp=${boss?.reason}`)
    await mgr(`/hr/leaves/${lp}/decide`, 'PATCH', { status: 'REJECTED' })
    const re = await n1(`/hr/leaves/${lp}`, 'PUT', { reason: 'đổi lý do' })
    check('[6c] Sửa đơn đã bị Từ chối ⇒ 409 (cũ: 200)', re.s === 409 && (await leaveRow(lp)).reason === secret, `s=${re.s}`)
  }

  // lọc kho + chờ tôi duyệt
  r = await n1('/hr/leaves', 'POST', { date_from: day(50), date_to: day(50) })
  const LV5 = r.j?.data?.id
  r = await api(`/hr/leaves?page=1&page_size=200&warehouse_id=${WA}&date_from=${day(50)}&date_to=${day(50)}`)
  check('[7] Đơn tự nộp (không khai kho) vẫn hiện khi lọc theo Kho của người nghỉ', (r.j?.data?.items ?? []).some(x => x.id === LV5), `${(r.j?.data?.items ?? []).length} đơn`)
  r = await mgr('/hr/leaves?page=1&page_size=200&to_approve=true&status=PENDING')
  const ids = (r.j?.data?.items ?? []).map(x => x.employee_id)
  const own = await mgr('/hr/leaves', 'POST', { date_from: day(51), date_to: day(51) })
  const r2 = await mgr('/hr/leaves?page=1&page_size=200&to_approve=true&status=PENDING')
  check('[8] "Chờ tôi duyệt" phân trang ở máy chủ: có đơn cấp dưới, KHÔNG có đơn của chính mình', typeof r.j?.data?.total === 'number' && ids.includes(E.N1) && own.s === 201 && !(r2.j?.data?.items ?? []).some(x => x.employee_id === E.M1), `${ids.length} đơn · tổng=${r.j?.data?.total}`)

  // ── Chấm công ──
  r = await n1('/hr/attendance', 'POST', { work_date: TODAY, kind: 'LEAVE' })
  check('[9] Tự chấm "Nghỉ phép" khi chưa gửi đơn → chặn (màn hình cũng không cho chọn)', r.s === 409 && (await att(E.N1, TODAY)).length === 0, `s=${r.s}`)
  r = await n1('/hr/attendance', 'POST', { work_date: TODAY, kind: 'CA1' })
  const wToday = (await att(E.N1, TODAY))[0]
  check('[10] Tài khoản không có "kho chính" tự chấm công → công vẫn gắn kho được giao (Năng suất kho không thiếu người)', [200, 201].includes(r.s) && wToday?.warehouse_id === WA, `s=${r.s} kho=${wToday?.warehouse_id ?? 'trống'}`)
  r = await mgr('/hr/attendance', 'POST', { employee_id: E.N3, work_date: day(-1), kind: 'CA1', warehouse_id: whB })
  check('[11] Khai công ở kho người đó KHÔNG được giao → ghi về kho được giao', (await att(E.N3, day(-1)))[0]?.warehouse_id === WA, `kho=${(await att(E.N3, day(-1)))[0]?.warehouse_id}`)
  await restWrite('Attendance', 'POST', '', [{ id: randomUUID(), employee_id: E.LEFT, warehouse_id: WA, work_date: day(-5), kind: 'CA1', ot_hours: 2, early_leave_hours: 0, created_at: now(), updated_at: now() }])
  r = await mgr(`/hr/attendance/matrix?page=1&page_size=500&date_from=${day(-6)}&date_to=${day(-4)}&work_dates=${day(-5)}&search=${TAG}`)
  const left = (r.j?.data?.employees ?? []).find(e => e.id === E.LEFT)
  check('[12] Người nghỉ việc giữa kỳ vẫn có trong Bảng công của kỳ đó, không bị tính thiếu công', !!left && left.left === true && (r.j?.data?.rows ?? []).some(a => a.employee_id === E.LEFT), `hiện=${!!left} · ${r.j?.data?.employees?.length} người`)
  r = await mgr(`/hr/attendance/matrix?page=1&page_size=500&date_from=${day(10)}&date_to=${day(11)}&work_dates=${day(10)}&search=${TAG}`)
  check('[12b] Người đã nghỉ việc KHÔNG hiện ở kỳ họ không có công', !(r.j?.data?.employees ?? []).some(e => e.id === E.LEFT))
  r = await mgr(`/hr/attendance/report?date_from=${day(-6)}&date_to=${TODAY}`)
  const repLeft = (r.j?.data ?? []).find(x => x.employee_id === E.LEFT)
  check('[13] Báo cáo công cộng ở DB ra đúng số', r.s === 200 && repLeft?.work_days === 1 && repLeft?.ca1 === 1 && Number(repLeft?.ot_hours) === 2, JSON.stringify(repLeft ?? null).slice(0, 120))

  // ── Phân công ──
  await restWrite('Skill', 'POST', '', [[skA, 'CA1'], [skB, 'CA3'], [skC, null]].map(([id, t], i) => ({ id, job_title_id: jtSub, name: `${TAG} vị trí ${i}`, shift_tag: t, sort_order: i, is_active: true, created_at: now(), updated_at: now() })))
  for (const k of ['N1', 'N2', 'N3', 'N4']) await restWrite('EmployeeSkill', 'POST', '', [skA, skB].map(s => ({ id: randomUUID(), employee_id: E[k], skill_id: s, priority: 1, created_at: now(), updated_at: now() })))
  const mkLay = async (n, skills) => { const x = await mgr('/hr/layouts', 'POST', { warehouse_id: WA, name: `${TAG} ${n}` }); const id = x.j?.data?.id; await mgr(`/hr/layouts/${id}/skills`, 'PUT', { skills }); return id }
  const L1 = await mkLay('L1', [{ skill_id: skA, required_count: 2 }, { skill_id: skB, required_count: 1 }])
  const L2 = await mkLay('L2', [{ skill_id: skA, required_count: 3 }])
  const WD = day(60)
  const creates = await Promise.all(Array.from({ length: 6 }, () => mgr('/hr/sheets', 'POST', { layout_id: L1, work_date: WD, create_only: true })))
  const sheets = await restAll('WorkAssignmentSheet', `select=id&layout_id=eq.${L1}&work_date=eq.${WD}`)
  const dem0 = await restAll('WorkAssignmentDemand', `select=skill_id,required_count&sheet_id=eq.${sheets[0]?.id}`)
  check('[14] Tạo phiếu 6 lượt cùng lúc → một phiếu, người sau nhận 409 rõ nghĩa, yêu cầu đổ đủ từ layout', sheets.length === 1 && creates.filter(x => x.s === 201).length === 1 && creates.every(x => x.s === 201 || (x.s === 409 && /đã có phiếu/.test(x.j?.error?.message ?? ''))) && dem0.length === 2, `${creates.map(x => x.s)} · yêu cầu=${dem0.length}`)
  const S1 = sheets[0]?.id
  r = await mgr(`/hr/sheets/${S1}/auto-assign`, 'POST', {})
  const s1Emps = new Set((await restAll('WorkAssignment', `select=employee_id&sheet_id=eq.${S1}&status=eq.ASSIGNED`)).map(a => a.employee_id))
  const S2 = (await mgr('/hr/sheets', 'POST', { layout_id: L2, work_date: WD })).j?.data?.id
  r = await mgr(`/hr/sheets/${S2}/auto-assign`, 'POST', {})
  const s2Emps = (await restAll('WorkAssignment', `select=employee_id&sheet_id=eq.${S2}&status=eq.ASSIGNED`)).map(a => a.employee_id)
  check('[15] Hai phiếu cùng ngày (hai layout) → máy không xếp một người vào cả hai', s1Emps.size === 3 && s2Emps.length >= 1 && !s2Emps.some(e => s1Emps.has(e)) && r.j?.data?.busy_elsewhere === 3, `phiếu 1=${s1Emps.size} người · phiếu 2=${s2Emps.length} · trùng=${s2Emps.filter(e => s1Emps.has(e)).length}`)

  // xếp tay rồi mới nghỉ phép
  const S3 = (await mgr('/hr/sheets', 'POST', { layout_id: L1, work_date: day(61) })).j?.data?.id
  await mgr(`/hr/sheets/${S3}/assign-positions`, 'POST', { employee_id: E.N4, skill_ids: [skA] })
  r = await mgr('/hr/leaves', 'POST', { employee_id: E.N4, date_from: day(61), date_to: day(61) })
  r = await mgr(`/hr/leaves/${r.j?.data?.id}/decide`, 'PATCH', { status: 'APPROVED' })
  check('[16] Duyệt nghỉ cho người đang có lịch → trả về phiếu bị ảnh hưởng để xếp lại', (r.j?.data?.scheduled ?? []).some(x => x.work_date === day(61)), JSON.stringify(r.j?.data?.scheduled ?? null))
  r = await mgr(`/hr/sheets/${S3}/auto-assign`, 'POST', {})
  const n4 = await restAll('WorkAssignment', `select=status,is_manual&sheet_id=eq.${S3}&employee_id=eq.${E.N4}`)
  check('[17] Tự xếp lại → người đó chỉ còn dòng "Nghỉ phép" (không vừa có việc vừa nghỉ)', n4.length === 1 && n4[0].status === 'LEAVE', JSON.stringify(n4))
  r = await mgr(`/hr/sheets/${S3}/assign-positions`, 'POST', { employee_id: E.N4, skill_ids: [skA] })
  check('[18] Xếp tay người đang nghỉ phép đã duyệt → chặn', r.s === 409 && /nghỉ đã duyệt/.test(r.j?.error?.message ?? ''), `s=${r.s}`)
  r = await mgr(`/hr/sheets/${S3}/assign-positions`, 'POST', { employee_id: E.N3, skill_ids: [skC] })
  check('[19] Xếp tay vào vị trí không thuộc layout → chặn', r.s === 409, `s=${r.s}`)
  await mgr(`/hr/sheets/${S3}/assign-positions`, 'POST', { employee_id: E.N3, skill_ids: [] })
  r = await mgr(`/hr/sheets/${S3}/auto-assign`, 'POST', {})
  const real = new Set((await restAll('WorkAssignment', `select=employee_id&sheet_id=eq.${S3}&status=eq.ASSIGNED`)).map(a => a.employee_id)).size
  check('[20] Số người "đã xếp" trả về không đếm người bị quản lý bỏ ra', r.j?.data?.assigned === real, `app=${r.j?.data?.assigned} thật=${real}`)

  await mgr(`/hr/sheets/${S3}/publish`, 'POST', { publish: true })
  r = await mgr(`/hr/sheets/${S3}`, 'DELETE')
  check('[21] Xoá phiếu đã phát hành → chặn, phải Hoàn tác trước', r.s === 409 && (await restAll('WorkAssignmentSheet', `select=id&id=eq.${S3}`)).length === 1, `s=${r.s}`)

  // luật nghỉ ca nhìn cả hôm sau
  const rules = await restAll('ShiftRestRule', 'select=from_shift,to_shift&from_shift=eq.CA3&to_shift=eq.CA1')
  if (rules.length) {
    const S5 = (await mgr('/hr/sheets', 'POST', { layout_id: L2, work_date: day(71) })).j?.data?.id
    for (const k of ['N1', 'N2', 'N3']) await mgr(`/hr/sheets/${S5}/assign-positions`, 'POST', { employee_id: E[k], skill_ids: [skA] })   // hôm sau làm CA1
    const S4 = (await mgr('/hr/sheets', 'POST', { layout_id: L1, work_date: day(70), demands: [{ skill_id: skB, required_count: 4 }] })).j?.data?.id
    await mgr(`/hr/sheets/${S4}/auto-assign`, 'POST', {})
    const ca3 = (await restAll('WorkAssignment', `select=employee_id&sheet_id=eq.${S4}&status=eq.ASSIGNED`)).map(a => a.employee_id)
    check('[22] Xếp Ca 3 hôm nay khi hôm sau đã xếp Ca 1 → không chọn những người đó', ca3.length === 1 && ca3[0] === E.N4, `${ca3.length} người`)
  } else check('[22] Xếp Ca 3 khi hôm sau đã có Ca 1 (không có luật CA3→CA1 trong DB)', true, 'bỏ qua')

  // layout
  r = await mgr(`/hr/layouts/${L1}/skills`, 'PUT', { skills: [{ skill_id: skA, required_count: 1 }, { skill_id: skA, required_count: 2 }, { skill_id: skB, required_count: 1 }] })
  let ls = await restAll('WorkLayoutSkill', `select=skill_id,required_count&layout_id=eq.${L1}`)
  check('[23] Lưu layout có vị trí gửi trùng → không mất vị trí nào', r.s === 200 && ls.length === 2, `s=${r.s} còn ${ls.length} vị trí`)
  r = await mgr(`/hr/layouts/${L1}/skills`, 'PUT', { keep_others: true, skills: [{ skill_id: skA, required_count: 5 }] })
  ls = await restAll('WorkLayoutSkill', `select=skill_id,required_count&layout_id=eq.${L1}`)
  check('[24] Lưu từ phiếu một ngày: vị trí hôm đó để 0 KHÔNG bị gỡ khỏi layout mẫu', ls.length === 2 && ls.find(x => x.skill_id === skA)?.required_count === 5, JSON.stringify(ls.map(x => x.required_count)))
  r = await mgr(`/hr/layouts/${L1}/skills`, 'PUT', {})
  const rs = await mgr(`/hr/employees/${E.N1}/skills`, 'PUT', {})
  const nSk = (await restAll('EmployeeSkill', `select=id&employee_id=eq.${E.N1}`)).length
  check('[25] Gọi lưu thiếu danh sách → 400, không xoá sạch kỹ năng / vị trí', r.s === 400 && rs.s === 400 && nSk === 2, `${r.s}/${rs.s} · kỹ năng còn ${nSk}`)
  {
    const jm = (await restAll('JobTitle', `select=module_permissions&id=eq.${jtMgr}`))[0].module_permissions
    const LB = randomUUID(), LS = randomUUID()
    await restWrite('WorkLayout', 'POST', '', [{ id: LB, warehouse_id: whB, name: `${TAG} LB`, is_active: true, created_at: now(), updated_at: now() }])
    await restWrite('WorkLayoutSkill', 'POST', '', [{ id: LS, layout_id: LB, skill_id: skC, required_count: 1, created_at: now(), updated_at: now() }])
    const e1 = await mgr(`/hr/skills/${skC}`, 'PUT', { name: `${TAG} đổi tên` }), d1 = await mgr(`/hr/skills/${skC}`, 'DELETE')
    const kept = (await restAll('Skill', `select=name,is_active&id=eq.${skC}`))[0]
    const e2 = await mgr(`/hr/skills/${skA}`, 'PUT', { name: `${TAG} vị trí 0` })
    check('[25b] Vị trí đang dùng ở kho khác: quản lý kho này sửa / xoá ⇒ 403 (cũ: đổi luôn của kho kia) · vị trí chỉ kho mình dùng ⇒ 200',
      e1.s === 403 && d1.s === 403 && kept?.is_active === true && kept?.name !== `${TAG} đổi tên` && e2.s === 200, `sửa=${e1.s} xoá=${d1.s} kho mình=${e2.s} quyền=${JSON.stringify(jm?.work_skill ?? null)}`)
    await restWrite('WorkLayout', 'DELETE', `id=eq.${LB}`)
  }
  r = await mgr(`/hr/skills/${skB}`, 'DELETE')
  check('[26] Xoá vị trí đang nằm trong layout → chỉ ẩn, layout không rụng vị trí', r.j?.data?.deleted === 'soft' && (await restAll('WorkLayoutSkill', `select=id&layout_id=eq.${L1}`)).length === 2, JSON.stringify(r.j?.data ?? r.j?.error ?? null).slice(0, 90))

  // ── Tài khoản ──
  await restWrite('Attendance', 'POST', '', [{ id: randomUUID(), employee_id: E.WORKED, warehouse_id: WA, work_date: day(-8), kind: 'CA1', ot_hours: 0, early_leave_hours: 0, created_at: now(), updated_at: now() }])
  r = await mgr(`/masterdata/employees/${E.WORKED}`, 'DELETE')
  check('[27] Xoá nhân viên chỉ có bảng công → ẨN, bảng công còn nguyên', r.j?.data?.deleted === 'soft' && (await att(E.WORKED, day(-8))).length === 1, `${r.j?.data?.deleted} · công còn ${(await att(E.WORKED, day(-8))).length}`)
  r = await mgr(`/masterdata/employees/${E.TYPO}`, 'DELETE')
  check('[28] Tài khoản vừa tạo nhầm, chưa có gì → xoá hẳn được', r.j?.data?.deleted === 'hard', JSON.stringify(r.j?.data ?? r.j?.error))
  r = await mgr(`/masterdata/employees/${E.M1}`, 'DELETE')
  check('[29] Tự xoá tài khoản đang đăng nhập → chặn', r.s === 400 && (await restAll('Employee', `select=deleted_at&id=eq.${E.M1}`))[0]?.deleted_at === null, `s=${r.s}`)

  r = await api(`/masterdata/employees/${E.N2}/warehouses`, 'PUT', { warehouse_ids: [WA, WA, whB] })
  let wa = await restAll('UserWarehouseAccess', `select=warehouse_id&employee_id=eq.${E.N2}`)
  check('[30] Đặt phạm vi kho gửi trùng kho → không mất sạch kho', r.s === 200 && wa.length === 2, `s=${r.s} còn ${wa.length} kho`)
  await restWrite('Employee', 'PATCH', `id=eq.${E.N2}`, { phone: '0900000000' })
  r = await api(`/masterdata/employees/${E.N2}`, 'PATCH', { phone: null, email: `  ${TAG}_N2@test.local ` })
  const e2 = (await restAll('Employee', `select=phone,email&id=eq.${E.N2}`))[0]
  check('[31] Xoá trắng số điện thoại + tên đăng nhập dính khoảng trắng → lưu đúng, vẫn đăng nhập được', e2.phone === null && e2.email === `${TAG}_N2@test.local` && (await as('N2')).status === 200, JSON.stringify(e2))
  r = await api(`/masterdata/employees/${randomUUID()}`, 'PATCH', { phone: '1' })
  check('[32] Sửa hồ sơ của người không tồn tại → 404', r.s === 404, `s=${r.s}`)
  r = await api('/masterdata/employees', 'POST', { name: `${TAG} DUP`, employee_code: `${TAG}_DUP`, email: `${TAG}_n3@TEST.local`, job_title_id: jtSub, warehouse_ids: [WA] })
  check('[33] Tên đăng nhập trùng chỉ khác hoa thường → chặn 409', r.s === 409, `s=${r.s}`)
  r = await api('/masterdata/job-titles', 'POST', { name: `${TAG}_DRIVER`, department_id: dept, is_driver: true })
  check('[34] Tạo chức danh có tick "Tài xế" → lưu đúng cờ', r.j?.data?.is_driver === true, `is_driver=${r.j?.data?.is_driver}`)

  // kho chính cũ không còn được giao
  await restWrite('Employee', 'PATCH', `id=eq.${E.N3}`, { warehouse_id: whB })
  const n3 = await as('N3')
  check('[35] Người đã chuyển kho: phiên đăng nhập không mang "kho chính" cũ', n3.user?.warehouse_id === null && (n3.user?.warehouse_ids ?? []).includes(WA), `kho chính=${n3.user?.warehouse_id}`)

} finally {
  await cleanup()
  const left = (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length + (await restAll('WorkLayout', `select=id&name=like.${TAG}*`)).length + (await restAll('JobTitle', `select=id&name=like.${TAG}*`)).length
  check('Dọn 0 tàn dư', left === 0, `${left}`)
}
finish('HR-REVIEW')
