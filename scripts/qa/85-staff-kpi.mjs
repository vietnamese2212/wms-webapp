// GÓI 85 — KPI nhân viên + Quy định & ôn đầu ca (19/12/2026). docs/modules/staff_kpi.md · docs/modules/hr_rules.md
// Đi trọn luồng bằng BA VAI THẬT (không superadmin): quản lý kho (cấu hình, duyệt, chốt, mở lại) · trưởng nhóm (chỉ ghi) · lái xe
// nâng (điểm của tôi, quy định, ôn đầu ca). Bảng tình huống: https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc
// Dữ liệu tự seed có tag trên kho mốc QA (là Kho Ba Vì — kho có số liệu KPI thật từ 2026), nên tháng thử là 2020-01 với một bộ luật
// riêng của gói (chép tham số bộ luật 2026, hiệu lực từ 2020-01): không bao giờ trùng tháng thật, dọn dẹp không chạm điểm thật.
// Công tắc module của kho được trả về như cũ.
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite } from './lib.mjs'

const TAG = 'QA85KPI'
await login()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const now = () => new Date().toISOString()
const WA = FIX.WH_QR.id
const TM = '2020-01'                        // tháng thử: không có số liệu thật (KPI trong app bắt đầu từ 2026)
const D = (d) => `${TM}-${String(d).padStart(2, '0')}`
const PW = 'Kpi' + randomUUID().slice(0, 10) + '7!'
const hash = await bcrypt.hash(PW, 10)
const jtMgr = randomUUID(), jtLead = randomUUID(), jtDrv = randomUUID()
const E = {}
const prevEnabled = (await restAll('Warehouse', `select=kpi_enabled&id=eq.${WA}`))[0]?.kpi_enabled === true

async function cleanup() {
  const emps = (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).map(e => e.id)
  await restWrite('kpi_months', 'DELETE', `warehouse_id=eq.${WA}&month=eq.${TM}`)          // mở khoá trước: trigger chặn xoá trong tháng đã chốt
  await restWrite('kpi_month_scores', 'DELETE', `warehouse_id=eq.${WA}&month=eq.${TM}`)
  await restWrite('kpi_team_results', 'DELETE', `warehouse_id=eq.${WA}&month=eq.${TM}`)
  for (const e of emps) {
    for (const t of ['kpi_events', 'kpi_bonus', 'kpi_month_exclusions', 'kpi_month_scores', 'hr_quiz_days', 'hr_quiz_state', 'hr_rule_acks', 'UserWarehouseAccess', 'Attendance', 'EmployeeSkill']) await restWrite(t, 'DELETE', `employee_id=eq.${e}`)
  }
  for (const t of await restAll('kpi_teams', `select=id&name=like.${TAG}*`)) await restWrite('kpi_teams', 'DELETE', `id=eq.${t.id}`)
  for (const s of await restAll('kpi_criteria_sets', `select=id&name=like.${TAG}*`)) await restWrite('kpi_criteria_sets', 'DELETE', `id=eq.${s.id}`)
  for (const r of await restAll('kpi_rulesets', `select=id&name=like.${TAG}*`)) await restWrite('kpi_rulesets', 'DELETE', `id=eq.${r.id}`)
  for (const r of await restAll('hr_rules', `select=id&title=like.${TAG}*`)) await restWrite('hr_rules', 'DELETE', `id=eq.${r.id}`)
  await restWrite('hr_rule_categories', 'DELETE', `name=like.${TAG}*`)
  for (const e of emps) { await restWrite('auth_login_events', 'DELETE', `employee_id=eq.${e}`).catch(() => {}); await restWrite('Employee', 'DELETE', `id=eq.${e}`) }
  for (const j of [jtDrv, jtLead, jtMgr]) await restWrite('JobTitle', 'DELETE', `id=eq.${j}`).catch(() => {})
  await restWrite('Warehouse', 'PATCH', `id=eq.${WA}`, { kpi_enabled: prevEnabled })
}
const mkEmp = (key, jt) => { E[key] = randomUUID(); return { id: E[key], employee_code: `${TAG}_${key}`, name: `${TAG} ${key}`, email: `${TAG}_${key}@test.local`.toLowerCase(), password: hash, is_active: true, job_title_id: jt, warehouse_id: WA, warehouse_scope: 'ASSIGNED', updated_at: now(), created_at: '2019-12-01T00:00:00Z' } }
const as = async (key) => {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${TAG}_${key}@test.local`.toLowerCase(), password: PW }) })
  const tk = (await r.json())?.data?.token
  const call = async (path, method = 'GET', body) => {
    const x = await fetch(`${BASE}/api${path}`, { method, headers: { Authorization: `Bearer ${tk}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { s: x.status, j: await x.json().catch(() => null) }
  }
  call.status = r.status
  return call
}
const near = (a, b) => Math.abs(Number(a) - b) < 1e-6

await cleanup()
try {
  await restWrite('JobTitle', 'POST', '', [{ id: jtMgr, name: `${TAG}_MGR`, parent_id: null, updated_at: now(), module_permissions: {
    staff_kpi: ['view', 'log', 'approve', 'score_bonus', 'team_result', 'close_month', 'reopen_month', 'configure', 'export'], hr_rules: ['manage', 'report'], attendance: ['view', 'report'] } }])
  await restWrite('JobTitle', 'POST', '', [
    { id: jtLead, name: `${TAG}_LEAD`, parent_id: jtMgr, updated_at: now(), module_permissions: { staff_kpi: ['view', 'log'], hr_rules: ['report'] } },
    { id: jtDrv, name: `${TAG}_DRV`, parent_id: jtMgr, updated_at: now(), module_permissions: { attendance: ['self_log'] } },
  ])
  // bộ luật và bộ tiêu chí dùng chung mọi kho ⇒ người Toàn quốc khai (28/12); quản lý theo kho giữ mọi việc còn lại
  const emps = [mkEmp('MGR', jtMgr), mkEmp('LEAD', jtLead), mkEmp('D1', jtDrv), mkEmp('D2', jtDrv), { ...mkEmp('HQ', jtMgr), warehouse_scope: 'NATIONAL' }]
  await restWrite('Employee', 'POST', '', emps)
  await restWrite('UserWarehouseAccess', 'POST', '', emps.map(e => ({ id: randomUUID(), employee_id: e.id, warehouse_id: WA })))
  const mgr = await as('MGR'), lead = await as('LEAD'), d1 = await as('D1'), hq = await as('HQ')
  check('Dựng dữ liệu + đăng nhập ba vai', mgr.status === 200 && lead.status === 200 && d1.status === 200, `${mgr.status}/${lead.status}/${d1.status}`)

  // ── A. Công tắc theo kho ──
  let r = await d1('/hr/rules/mine')
  const flags0 = await d1('/hr/self/flags')
  check('[A1] Kho chưa bật module → nhân viên không thấy quy định, menu "Của tôi" ẩn', prevEnabled || (r.j?.data?.enabled === false && flags0.j?.data?.kpi_enabled === false), JSON.stringify(r.j?.data ?? r.j).slice(0, 120))
  r = await d1(`/hr/kpi/warehouses/${WA}/enabled`, 'PUT', { enabled: true })
  check('[A2] Lái xe không bật được module (403)', r.s === 403, `s=${r.s}`)
  r = await mgr(`/hr/kpi/warehouses/${WA}/enabled`, 'PUT', { enabled: true })
  const flags1 = await d1('/hr/self/flags')
  check('[A3] Quản lý bật module cho kho → menu "Của tôi" hiện', r.j?.data?.kpi_enabled === true && flags1.j?.data?.kpi_enabled === true, JSON.stringify(r.j).slice(0, 160))

  // ── Cấu hình: bộ luật · quy định · bộ tiêu chí · nhóm ──
  r = await mgr('/hr/kpi/rulesets', 'POST', { name: `${TAG} hỏng`, effective_from: '2099-01', params: { levels: [] } })
  check('[CFG0] Quản lý chỉ được giao một kho: có quyền cấu hình cũng không khai được bộ luật chung (403)', r.s === 403 && r.j?.error?.code === 'SCOPE_LIMITED', `s=${r.s} ${r.j?.error?.code}`)
  r = await hq('/hr/kpi/rulesets', 'POST', { name: `${TAG} hỏng`, effective_from: '2099-01', params: { levels: [] } })
  check('[CFG1] Bộ luật sai cấu trúc bị chặn (400)', r.s === 400, `s=${r.s}`)
  const cfg0 = await mgr('/hr/kpi/config')
  const rs26 = cfg0.j?.data?.rulesets?.find(x => x.effective_from === '2026-01')
  r = await hq('/hr/kpi/rulesets', 'POST', { name: `${TAG} luật thử`, effective_from: '2099-01', params: rs26?.params })
  const rsId = r.j?.data?.id
  r = await hq(`/hr/kpi/rulesets/${rsId}`, 'PUT', { name: `${TAG} luật thử 2`, effective_from: '2099-02', params: rs26?.params })
  const rsAfter = (await restAll('kpi_rulesets', `select=effective_from&id=eq.${rsId}`))[0]
  r = await hq(`/hr/kpi/rulesets/${rsId}`, 'DELETE')
  check('[CFG2] Thêm / sửa / xoá bộ luật', !!rsId && rsAfter?.effective_from === '2099-02' && r.s === 200, `${rsId} · ${rsAfter?.effective_from} · s=${r.s}`)
  r = await hq('/hr/kpi/rulesets', 'POST', { name: `${TAG} luật tháng thử`, effective_from: TM, params: rs26?.params })
  check('[CFG2b] Bộ luật riêng cho tháng thử (chép luật 2026)', !!r.j?.data?.id && !!rs26, JSON.stringify(r.j).slice(0, 120))

  r = await mgr('/hr/rules', 'POST', { title: `${TAG} Kiểm date trước khi bốc`, body: 'Xem date trên tem trước khi bốc pallet.', warehouse_ids: [WA], job_title_ids: [jtDrv], skill_ids: [],
    screen_key: 'outbound', reminder: 'Kiểm date trước khi bốc',
    questions: [{ question: 'Trước khi bốc pallet phải làm gì?', options: ['Kiểm date trên tem', 'Bốc ngay'], correct_index: 0 }, { question: 'Pallet sai date thì sao?', options: ['Vẫn xuất', 'Báo giám sát'], correct_index: 1 }] })
  const ruleId = r.j?.data?.id
  check('[B1] Viết quy định có 2 câu ôn', r.j?.data?.version === 1, JSON.stringify(r.j).slice(0, 160))
  r = await lead('/hr/rules', 'POST', { title: `${TAG} x`, body: 'x', warehouse_ids: [WA], job_title_ids: [], skill_ids: [] })
  check('[B1b] Trưởng nhóm không viết được quy định (403)', r.s === 403, `s=${r.s}`)
  r = await mgr(`/hr/rules/${ruleId}`)
  check('[B1c] Quản lý xem quy định kèm đáp án', r.j?.data?.questions?.length === 2 && r.j.data.questions.every(q => typeof q.correct_index === 'number'), JSON.stringify(r.j).slice(0, 160))
  r = await mgr('/hr/rules')
  check('[B1d] Danh sách quy định có số câu ôn', r.j?.data?.find(x => x.id === ruleId)?.question_count === 2, '')
  r = await d1(`/hr/rules/mine/${ruleId}/board`)
  const otherBoard = await lead(`/hr/rules/mine/${ruleId}/board`)
  check('[B12] Khung quy trình: người thuộc phạm vi đọc được đủ ý, người ngoài phạm vi 404', r.j?.data?.[0]?.lines?.length === 2 && r.j.data[0].lines[0].then === 'Kiểm date trên tem' && otherBoard.s === 404, `${JSON.stringify(r.j).slice(0, 140)} · ngoài phạm vi ${otherBoard.s}`)
  {
    // [B1e] 22/12 (đóng vai vận hành): quy định áp cả kho ngoài phạm vi ⇒ quản lý một kho không sửa được (trước đây sửa được, đè luôn phần của kho kia)
    const other = (await restAll('Warehouse', `select=id&id=neq.${WA}&limit=1`))[0]?.id
    const shared = await mgr('/hr/rules', 'POST', { title: `${TAG} dùng chung 2 kho`, body: 'x', warehouse_ids: [WA], job_title_ids: [], skill_ids: [] })
    const sid = shared.j?.data?.id
    await restWrite('hr_rules', 'PATCH', `id=eq.${sid}`, { warehouse_ids: [WA, other] })
    const put = await mgr(`/hr/rules/${sid}`, 'PUT', { title: `${TAG} dùng chung 2 kho — sửa`, body: 'y', warehouse_ids: [WA], job_title_ids: [], skill_ids: [] })
    const after = (await restAll('hr_rules', `select=title,warehouse_ids&id=eq.${sid}`))[0]
    check('[B1e] Quy định áp cả kho khác: quản lý một kho không sửa được (403, không đổi)', !!other && put.s === 403 && after?.warehouse_ids?.length === 2 && !after.title.endsWith('sửa'), `s=${put.s} kho=${after?.warehouse_ids?.length}`)
  }

  const setBody = { name: `${TAG} Lái xe nâng`, title_ids: [jtDrv], groups: [
    { name: 'Quy trình', weight: 0.6, criteria: [{ name: 'Không kiểm date', default_level: 'NN', rule_id: ruleId }, { name: 'Lỗi khác', default_level: 'NN', is_other: true }] },
    { name: 'An toàn', weight: 0.4, criteria: [{ name: 'Không làm checklist', default_level: 'PB' }] }] }
  r = await hq('/hr/kpi/criteria-sets', 'POST', setBody)
  const setId = r.j?.data?.id
  r = await hq('/hr/kpi/criteria-sets', 'POST', { ...setBody, name: `${TAG} trùng` })
  check('[CFG3] Một chức danh không vào hai bộ tiêu chí (409)', !!setId && r.s === 409 && r.j?.error?.code === 'KPI_TITLE_TAKEN', `s=${r.s} ${r.j?.error?.code}`)
  r = await hq(`/hr/kpi/criteria-sets/${setId}`, 'PUT', setBody)
  check('[CFG4] Sửa bộ tiêu chí (giữ id tiêu chí khi gửi lại)', r.s === 200, `s=${r.s}`)
  r = await hq('/hr/kpi/criteria-sets', 'POST', { name: `${TAG} tạm`, title_ids: [], groups: [{ name: 'g', weight: 1, criteria: [] }] })
  const tmpSet = r.j?.data?.id
  r = await hq(`/hr/kpi/criteria-sets/${tmpSet}`, 'DELETE')
  check('[CFG5] Xoá bộ tiêu chí', r.s === 200, `s=${r.s}`)
  r = await mgr('/hr/kpi/teams', 'POST', { warehouse_id: WA, name: `${TAG} Đội xe nâng`, title_ids: [jtDrv], metrics: [{ name: 'Móp méo', unit: 'thùng', op: 'le', threshold: 150 }] })
  const teamId = r.j?.data?.id
  r = await mgr(`/hr/kpi/teams/${teamId}`, 'PUT', { warehouse_id: WA, name: `${TAG} Đội xe nâng`, title_ids: [jtDrv], metrics: [{ name: 'Móp méo', unit: 'thùng', op: 'le', threshold: 150 }] })
  check('[E1] Tạo + sửa nhóm KPI', !!teamId && r.s === 200, `s=${r.s}`)
  r = await mgr('/hr/kpi/teams', 'POST', { warehouse_id: WA, name: `${TAG} tạm`, title_ids: [], metrics: [{ name: 'x', op: 'ge', threshold: 1 }] })
  const tmpTeam = r.j?.data?.id
  r = await mgr(`/hr/kpi/teams/${tmpTeam}`, 'DELETE')
  check('[E2] Xoá nhóm chưa có kết quả → xoá hẳn', r.j?.data?.deleted === true, JSON.stringify(r.j).slice(0, 120))
  const cfg = await lead('/hr/kpi/config')
  const crit = cfg.j?.data?.criteria_sets?.find(s => s.id === setId)?.groups.flatMap(g => g.criteria) ?? []
  const cDate = crit.find(c => c.name === 'Không kiểm date'), cOther = crit.find(c => c.is_other), cCheck = crit.find(c => c.name === 'Không làm checklist')
  const metricId = cfg.j?.data?.teams?.find(t => t.id === teamId)?.metrics?.[0]?.id
  check('[CFG6] Trưởng nhóm đọc được cấu hình (3 tiêu chí, 1 chỉ tiêu nhóm)', crit.length === 3 && !!metricId, `${crit.length} · ${metricId}`)

  // ── D. Ghi lỗi / khen ──
  r = await lead(`/hr/kpi/events/suggest?employee_id=${E.D1}&criterion_id=${cDate.id}&event_date=${D(10)}`)
  check('[D2] Gợi ý mức mặc định + báo người chưa xác nhận quy định (B10)', r.j?.data?.suggested === 'NN' && r.j?.data?.unacked === true, JSON.stringify(r.j?.data ?? r.j).slice(0, 160))
  r = await lead('/hr/kpi/events', 'POST', { employee_ids: [E.D1], event_date: '2099-01-01', kind: 'violation', criterion_id: cDate.id })
  check('[D3] Ngày sự việc ở tương lai bị chặn', r.s === 400, `s=${r.s}`)
  r = await lead('/hr/kpi/events', 'POST', { employee_ids: [E.D1], event_date: D(10), kind: 'violation', criterion_id: cOther.id })
  check('[D4] Tiêu chí "khác" phải mô tả', r.s === 400, `s=${r.s}`)
  r = await lead('/hr/kpi/events', 'POST', { employee_ids: [E.D1], event_date: D(10), kind: 'violation', criterion_id: cDate.id, level_code: 'HB' })
  check('[D5] Chọn mức khác gợi ý mà không ghi lý do bị chặn', r.s === 400 && r.j?.error?.code === 'KPI_OVERRIDE_REASON', `s=${r.s} ${r.j?.error?.code}`)
  r = await lead('/hr/kpi/events', 'POST', { employee_ids: [E.D1], event_date: D(10), kind: 'violation', criterion_id: cDate.id, description: 'không kiểm date' })
  const ev1 = r.j?.data?.[0]
  check('[D6] Trưởng nhóm ghi nhắc nhở → có hiệu lực ngay', ev1?.status === 'approved' && ev1?.level_code === 'NN', JSON.stringify(r.j).slice(0, 160))
  r = await lead('/hr/kpi/events', 'POST', { employee_ids: [E.D2], event_date: D(12), kind: 'violation', criterion_id: cCheck.id, level_code: 'HB', override_reason: 'thử xoá' })
  const evDel = r.j?.data?.[0]?.id
  r = await lead(`/hr/kpi/events/${evDel}`, 'DELETE')
  check('[D7] Người ghi xoá được sự việc đang chờ duyệt', r.s === 200, `s=${r.s}`)
  r = await lead('/hr/kpi/events', 'POST', { employee_ids: [E.D2], event_date: D(12), kind: 'violation', criterion_id: cCheck.id, level_code: 'HB', override_reason: 'Lặp lại nhiều lần' })
  const evHB = r.j?.data?.[0]
  const hbId = evHB?.id, ev1Id = ev1?.id
  check('[D8] Trưởng nhóm ghi hạ B → chờ duyệt', evHB?.status === 'pending', JSON.stringify(r.j).slice(0, 160))
  r = await lead(`/hr/kpi/events/${hbId}/decide`, 'PATCH', { decision: 'approve' })
  check('[D9] Trưởng nhóm không duyệt được (403)', r.s === 403, `s=${r.s}`)
  r = await mgr(`/hr/kpi/month?warehouse_id=${WA}&month=${TM}`)
  const pre2 = r.j?.data?.rows?.find(x => x.employee_id === E.D2)
  check('[D10] Hạ B đang chờ chưa trừ điểm', near(pre2?.total, 100) && r.j?.data?.pending_events === 1, `${pre2?.total} · chờ=${r.j?.data?.pending_events}`)
  r = await mgr(`/hr/kpi/events/${hbId}/decide`, 'PATCH', { decision: 'approve' })
  const twice = await mgr(`/hr/kpi/events/${hbId}/decide`, 'PATCH', { decision: 'approve' })
  check('[D11] Quản lý duyệt; duyệt lần hai bị chặn', r.j?.data?.status === 'approved' && twice.s === 409, `${r.j?.data?.status} · ${twice.s}`)
  r = await mgr('/hr/kpi/events', 'POST', { employee_ids: [E.D1], event_date: D(15), kind: 'commend', description: 'cứu hàng đổ' })
  check('[D12] Ghi khen', r.j?.data?.[0]?.status === 'approved', JSON.stringify(r.j).slice(0, 120))
  r = await d1(`/hr/kpi/events/${ev1Id}/feedback`, 'POST', { feedback: 'Em đã kiểm nhưng tem mờ' })
  const fbOther = await d1(`/hr/kpi/events/${hbId}/feedback`, 'POST', { feedback: 'không phải của tôi' })
  check('[D13] Nhân viên gửi giải trình cho lỗi của mình, không gửi được cho người khác', r.s === 200 && fbOther.s === 404, `${r.s} · ${fbOther.s}`)
  r = await mgr(`/hr/kpi/events?warehouse_id=${WA}&month=${TM}`)
  check('[D14] Sổ sự việc của kho có tên người và giải trình', r.j?.data?.some(e => e.id === ev1?.id && e.employee?.name && e.feedback), '')
  // 22/12 (đóng vai vận hành): người có quyền duyệt tự khen mình ⇒ 110 điểm hạng 1; tự huỷ lỗi của mình; tự chấm thưởng
  const selfCom = await mgr('/hr/kpi/events', 'POST', { employee_ids: [E.MGR], event_date: D(10), kind: 'commend' })
  const selfBonus = await mgr('/hr/kpi/bonus', 'PUT', { employee_id: E.MGR, month: TM, items: [] })
  const futBonus = await mgr('/hr/kpi/bonus', 'PUT', { employee_id: E.D1, month: '2099-01', items: [] })
  check('[D15] Không tự khen, không tự chấm thưởng cho mình; không chấm thưởng tháng chưa tới', selfCom.s === 403 && selfBonus.s === 403 && futBonus.s === 400, `${selfCom.s} · ${selfBonus.s} · ${futBonus.s}`)

  // ── E/F. KPI nhóm · thưởng · bảng điểm ──
  r = await mgr('/hr/kpi/team-results', 'PUT', { team_id: teamId, month: TM, values: {} })
  check('[E3] KPI nhóm thiếu số bị chặn', r.s === 400, `s=${r.s}`)
  r = await mgr('/hr/kpi/team-results', 'PUT', { team_id: teamId, month: TM, values: { [metricId]: 120 } })
  check('[E4] Nhập KPI nhóm 120 ≤ 150 → Đạt', r.j?.data?.met === true, JSON.stringify(r.j).slice(0, 120))
  r = await mgr('/hr/kpi/bonus', 'PUT', { employee_id: E.D2, month: TM, items: [{ code: 'FAST', example: 'Bốc nhanh ca đêm' }] })
  check('[E5] Chấm thưởng năng lực', r.s === 200, `s=${r.s}`)
  r = await mgr('/hr/kpi/exclusions', 'PUT', { employee_id: E.D2, month: TM, reason: 'Nghỉ thai sản' })
  const ex = await mgr(`/hr/kpi/month?warehouse_id=${WA}&month=${TM}`)
  const exRow = ex.j?.data?.rows?.find(x => x.employee_id === E.D2)
  r = await mgr(`/hr/kpi/exclusions?employee_id=${E.D2}&month=${TM}`, 'DELETE')
  check('[F14] Loại trừ một người khỏi tháng rồi bỏ loại trừ', exRow?.excluded === true && exRow?.total === null && r.s === 200, `${exRow?.excluded} · ${r.s}`)
  r = await mgr(`/hr/kpi/month?warehouse_id=${WA}&month=${TM}`)
  const m1 = r.j?.data?.rows?.find(x => x.employee_id === E.D1), m2 = r.j?.data?.rows?.find(x => x.employee_id === E.D2)
  check('[F1] Nhắc nhở nhóm 0,6 của 90 điểm (−5,4) + khen (+10) = 104,6', near(m1?.total, 104.6), `${m1?.total}`)
  check('[F2] Hạ B nhóm 0,4 của 90 điểm (−18) = 82, mất thưởng (luật 2026)', near(m2?.total, 82) && m2?.breakdown?.bonus?.applied === 0, `${m2?.total} · ${JSON.stringify(m2?.breakdown?.bonus)}`)
  check('[F18] Xếp hạng trong cùng bộ tiêu chí', m1?.rank === 1 && m2?.rank === 2, `${m1?.rank}/${m2?.rank}`)
  r = await d1(`/hr/kpi/month?warehouse_id=${WA}&month=${TM}`)
  check('[G3] Lái xe không xem được bảng điểm cả kho (403)', r.s === 403, `s=${r.s}`)

  // ── Chốt / mở lại ──
  r = await mgr('/hr/kpi/months/close', 'POST', { warehouse_id: WA, month: TM })
  check('[F15] Còn người chưa chấm thưởng → hỏi xác nhận', r.s === 409 && r.j?.error?.code === 'KPI_UNSCORED_BONUS', `s=${r.s} ${r.j?.error?.code}`)
  r = await lead('/hr/kpi/months/close', 'POST', { warehouse_id: WA, month: TM, confirm_unscored: true })
  check('[F16] Trưởng nhóm không chốt được (403)', r.s === 403, `s=${r.s}`)
  // Kho thử có thể đã có nhóm KPI thật (số liệu 2026): nhập Đạt cho các nhóm đó trong tháng thử để chốt được; cleanup xoá theo tháng.
  const cfgT = await mgr('/hr/kpi/config')
  for (const t of (cfgT.j?.data?.teams ?? []).filter(t => t.warehouse_id === WA && t.is_active && t.id !== teamId)) {
    const vals = Object.fromEntries((t.metrics ?? []).map(m => [m.id, Number(m.threshold)]))
    await mgr('/hr/kpi/team-results', 'PUT', { team_id: t.id, month: TM, values: vals })
  }
  r = await mgr('/hr/kpi/months/close', 'POST', { warehouse_id: WA, month: TM, confirm_unscored: true })
  check('[F17] Chốt tháng', r.s === 200, JSON.stringify(r.j).slice(0, 160))
  r = await lead('/hr/kpi/events', 'POST', { employee_ids: [E.D1], event_date: D(20), kind: 'violation', criterion_id: cDate.id })
  check('[F19] Tháng đã chốt → không ghi thêm được', r.s === 409 && r.j?.error?.code === 'KPI_MONTH_CLOSED', `s=${r.s} ${r.j?.error?.code}`)
  r = await mgr(`/hr/kpi/month?warehouse_id=${WA}&month=${TM}`)
  check('[F20] Tháng đã chốt đọc từ bản chụp, giữ đúng số', r.j?.data?.status === 'closed' && near(r.j.data.rows.find(x => x.employee_id === E.D1)?.total, 104.6), '')
  r = await mgr(`/hr/kpi/period?warehouse_id=${WA}&year=2020&quarter=1`)
  const p1 = r.j?.data?.rows?.find(x => x.employee_id === E.D2)
  check('[F21] Điểm quý từ tháng đã chốt; hạ B trừ thêm 8 (luật 2026)', r.j?.data?.closed?.includes(TM) && near(p1?.result?.score, 74), JSON.stringify(p1?.result))
  r = await mgr('/hr/kpi/months/reopen', 'POST', { warehouse_id: WA, month: TM, reason: 'Sửa lỗi ghi nhầm' })
  check('[F22] Mở lại tháng (cần lý do)', r.s === 200, JSON.stringify(r.j).slice(0, 120))

  // ── G. Điểm của tôi ──
  r = await d1('/hr/kpi/me?year=2020')
  check('[G1] Điểm của tôi: chỉ dữ liệu của chính mình', r.j?.data?.enabled === true && r.j.data.events.length >= 1 && r.j.data.events.every(e => e.employee_id === E.D1), JSON.stringify(r.j?.data ?? r.j).slice(0, 160))

  // ── B/C. Quy định · ôn đầu ca ──
  r = await d1('/hr/rules/mine')
  check('[B2] Quy định của tôi: cần đọc', r.j?.data?.rules?.find(x => x.id === ruleId)?.need_ack === true, '')
  r = await d1('/hr/rules/reminders?screen=outbound')
  check('[B8] Dòng nhắc ở màn Xuất kho', r.j?.data?.some(x => x.id === ruleId), '')
  r = await d1(`/hr/rules/${ruleId}/ack`, 'POST')
  check('[B2b] Xác nhận đã đọc', r.j?.data?.version === 1, JSON.stringify(r.j).slice(0, 120))
  r = await d1('/hr/quiz/today')
  const qs = r.j?.data?.questions ?? []
  const again = await d1('/hr/quiz/today')
  check('[C1] Ôn đầu ca có câu, không lộ đáp án; mở lại cùng bộ câu', qs.filter(q => q.rule_id === ruleId).length === 2 && qs.every(q => q.correct_index === undefined)
    && JSON.stringify(again.j?.data?.questions?.map(q => q.id)) === JSON.stringify(qs.map(q => q.id)), JSON.stringify(r.j).slice(0, 160))
  check('[C1b] Mở lại giữ nguyên cả thứ tự đáp án', JSON.stringify(again.j?.data?.questions) === JSON.stringify(qs), '')
  // Đáp án đã đảo ⇒ đáp án đúng đọc từ câu đã phát (hr_quiz_days.items), không phải vị trí trong quy định
  const today0 = r.j?.data?.work_date
  const served = async (emp) => (await restAll('hr_quiz_days', `select=items&employee_id=eq.${emp}&work_date=eq.${today0}`))[0]?.items ?? []
  const right = (await served(E.D1)).map(i => ({ question_id: i.question_id, choice: i.correct_index, n: i.options.length }))
  const ans = (who, x, choice = x.choice) => who('/hr/quiz/answer', 'POST', { question_id: x.question_id, choice })
  const dayRow = async () => (await restAll('hr_quiz_days', `select=completed_at,items,asked,correct&employee_id=eq.${E.D1}&work_date=eq.${today0}`))[0]
  r = await ans(d1, right[0])
  check('[C3] Trả lời một câu → thấy ngay đáp án + toàn văn quy định + clip', r.j?.data?.question?.correct_index === right[0].choice && !!r.j.data.question.rule_body && r.j.data.question.clip?.lines?.length > 0 && (right.length === 1 || r.j.data.result === null), JSON.stringify(r.j).slice(0, 200))
  check('[C13] Mới trả lời một phần → chưa tính là đã ôn', right.length > 1 && (await dayRow()).completed_at === null, '')
  r = await ans(d1, right[0], (right[0].choice + 1) % right[0].n)
  check('[C15] Đã thấy đáp án thì không đổi được lựa chọn', r.s === 200 && r.j?.data?.question?.choice === right[0].choice, `s=${r.s} ${r.j?.data?.question?.choice}`)
  r = await d1('/hr/quiz/practice')
  check('[C20] Chưa xong bài chính → không luyện thêm được (không xem trước đáp án)', r.s === 409 && r.j?.error?.code === 'QUIZ_NOT_DONE', `s=${r.s} ${r.j?.error?.code}`)
  r = await ans(d1, right[1], right[1].n)
  check('[C16] Đáp án ngoài danh sách → từ chối', r.s === 400, `s=${r.s}`)
  r = await d1('/hr/quiz/today')
  const mid = r.j?.data?.questions ?? []
  check('[C17] Thoát ra vào lại → giữ câu đã làm, câu chưa làm không lộ đáp án', mid.length === right.length && mid.filter(x => x.choice !== undefined).length === 1 && mid.every(x => (x.choice === undefined) === (x.correct_index === undefined) && (x.choice !== undefined || x.rule_body === undefined)), JSON.stringify(mid).slice(0, 200))
  // Hai máy trả lời các câu khác nhau cùng lúc ⇒ không mất câu nào, chốt đúng một lần
  const rs2 = await Promise.all(right.slice(1).map(x => ans(d1, x)))
  let dr = await dayRow()
  check('[C14] Trả lời đồng thời các câu còn lại → đủ câu, đúng hết, chốt bài', rs2.every(x => x.s === 200 || x.j?.error?.code === 'QUIZ_DONE') && !!dr.completed_at && dr.asked === right.length && dr.correct === right.length && dr.items.every(i => i.choice === i.correct_index), JSON.stringify({ s: rs2.map(x => x.s), asked: dr.asked, correct: dr.correct }))
  r = await ans(d1, right[0], (right[0].choice + 1) % right[0].n); dr = await dayRow()
  check('[C11] Ôn xong rồi thì trả lời nữa không được tính', r.s === 409 && r.j?.error?.code === 'QUIZ_DONE' && dr.correct === right.length, `s=${r.s} ${r.j?.error?.code}`)
  r = await d1('/hr/quiz/today')
  const oldPage = await d1('/hr/quiz/today', 'POST', { answers: [] })
  check('[C19] Trang bản cũ nộp cả bài → báo tải lại trang', oldPage.s === 409 && oldPage.j?.error?.code === 'APP_OUTDATED', `s=${oldPage.s}`)
  check('[C18] Ôn xong mở lại → xem lại được cả bài', !!r.j?.data?.completed_at && r.j.data.questions?.length === right.length && r.j.data.questions.every(x => x.choice === x.correct_index), JSON.stringify(r.j).slice(0, 160))
  const st0 = JSON.stringify([await dayRow(), await restAll('hr_quiz_state', `select=*&employee_id=eq.${E.D1}&order=question_id`)]), pr = await d1('/hr/quiz/practice'), luyen = pr.j?.data?.questions ?? []
  check('[C21] Xong bài → luyện thêm có câu kèm đáp án, không ghi gì', luyen.length > 0 && luyen.every(x => x.options[x.correct_index] !== undefined && x.choice === undefined && !!x.rule_body) && new Set(luyen.map(x => x.id)).size === luyen.length
    && st0 === JSON.stringify([await dayRow(), await restAll('hr_quiz_state', `select=*&employee_id=eq.${E.D1}&order=question_id`)]), `s=${pr.s} ${luyen.length} câu`)
  const own = qs.filter(q => q.rule_id === ruleId).map(q => q.id)   // kho thử có thể đang có quy định khác cùng áp cho người này
  const st = (await restAll('hr_quiz_state', `select=question_id,streak,priority&employee_id=eq.${E.D1}`)).filter(x => own.includes(x.question_id))
  check('[C6] Câu của quy định vừa vi phạm vẫn ưu tiên sau một lần đúng', st.length === 2 && st.some(s => s.streak === 1 && s.priority === true), JSON.stringify(st))
  r = await mgr(`/hr/rules/${ruleId}/acks`)
  check('[B3] Quản lý thấy số đã xác nhận / tổng', r.j?.data?.acked === 1 && r.j?.data?.total === 2, JSON.stringify(r.j?.data ?? r.j).slice(0, 160))
  r = await mgr(`/hr/quiz/report?warehouse_id=${WA}&from=2020-01-01&to=2099-12-31`)
  // Chỉ đếm câu của quy định gói này: kho thử dùng chung, người khác ôn cùng kho thì báo cáo có thêm câu (22/12 đỏ oan khi chạy song song)
  const ownQ = (r.j?.data?.questions ?? []).filter(x => x.rule_id === ruleId)
  check('[C12] Báo cáo ôn có người và câu', r.j?.data?.people?.some(p => p.employee_id === E.D1) && ownQ.length === 2, `${ownQ.length} câu của quy định · ${r.j?.data?.questions?.length ?? '?'} câu cả kho`)
  r = await mgr(`/hr/rules/${ruleId}`, 'PUT', { title: `${TAG} Kiểm date trước khi bốc`, body: 'Xem date và %Date trên tem.', warehouse_ids: [WA], job_title_ids: [jtDrv], skill_ids: [], screen_key: 'outbound', reminder: 'Kiểm date trước khi bốc', bump_version: true })
  const mine2 = await d1('/hr/rules/mine')
  check('[B4] Đổi cách làm → phiên bản 2, phải xác nhận lại', r.j?.data?.version === 2 && mine2.j?.data?.rules?.find(x => x.id === ruleId)?.need_ack === true, `${r.j?.data?.version}`)

  // ── H. Bộ quy định sinh câu hỏi (23/12) ──
  const N = (value) => ({ kind: 'number', question: 'PO-STO đi riêng, date', data: { value, unit: '%', op: 'min' } })
  const base = { title: `${TAG} Date PO-STO`, body: 'PO-STO đi riêng đi date trên 75%.', warehouse_ids: [WA], job_title_ids: [jtLead], skill_ids: [] }
  r = await d1('/hr/rules/preview', 'POST', { questions: [N(75)] })
  check('[H1] Lái xe không xem trước được câu hỏi kèm đáp án (403)', r.s === 403, `s=${r.s}`)
  r = await mgr('/hr/rules/preview', 'POST', { questions: [N(75), { kind: 'steps', question: 'Rút sạc', data: { steps: ['a', 'b'] } }] })
  check('[H2] Xem trước: sinh nhiều cách hỏi; ý thiếu báo lỗi riêng ý đó', r.j?.data?.[0]?.variants?.length >= 6 && !r.j.data[0].error && !!r.j.data[1].error, JSON.stringify(r.j).slice(0, 160))
  r = await mgr('/hr/rules', 'POST', { ...base, is_draft: true, review_note: 'Hỏi lại mức date', questions: [N(75)] })
  const ruleH = r.j?.data?.id
  let lm = await lead('/hr/rules/mine')
  check('[H3] Bản nháp: nhân viên chưa thấy', r.s === 200 && !lm.j?.data?.rules?.some(x => x.id === ruleH), JSON.stringify(r.j).slice(0, 120))
  check('[H3b] Bản nháp: khung quy trình cũng không đọc được', (await lead(`/hr/rules/mine/${ruleH}/board`)).s === 404, '')
  const got = (await mgr(`/hr/rules/${ruleH}`)).j?.data
  const qH = got?.questions?.[0]
  r = await mgr(`/hr/rules/${ruleH}`, 'PUT', { ...base, is_draft: false, review_note: 'Hỏi lại mức date', questions: [{ ...N(75), id: qH?.id }] })
  check('[H4] Còn ghi chú cần làm rõ → chưa phát hành được', r.s === 409 && r.j?.error?.code === 'RULE_NEEDS_REVIEW', `s=${r.s} ${r.j?.error?.code}`)
  r = await mgr(`/hr/rules/${ruleH}`, 'PUT', { ...base, is_draft: false, review_note: null, active_from: '2099-01-01', questions: [{ ...N(75), id: qH?.id }] })
  lm = await lead('/hr/rules/mine')
  check('[H5] Chưa tới ngày hiệu lực: nhân viên chưa thấy', r.s === 200 && !lm.j?.data?.rules?.some(x => x.id === ruleH), `s=${r.s}`)
  r = await mgr(`/hr/rules/${ruleH}`, 'PUT', { ...base, active_from: null, bump_version: true, questions: [{ ...N(75), id: qH?.id }] })
  lm = await lead('/hr/rules/mine')
  check('[H6] Phát hành → nhân viên thấy', r.s === 200 && lm.j?.data?.rules?.some(x => x.id === ruleH), `s=${r.s}`)
  check('[H12] Câu mang nhãn riêng / chung đúng theo đối tượng của quy định', qs.filter(q => q.rule_id === ruleId).every(q => q.common === false), '')
  // Kho thử có thể đang có nhiều quy định khác ⇒ đặt ưu tiên để câu của gói chắc chắn nằm trong buổi ôn
  await restWrite('hr_quiz_state', 'POST', '', [{ employee_id: E.LEAD, question_id: qH?.id, streak: 0, next_due: today0, priority: true, updated_at: now() }])
  await Promise.all([1, 2, 3, 4].map(() => lead('/hr/quiz/today')))
  const two = await Promise.all([lead('/hr/quiz/today'), lead('/hr/quiz/today')])
  const itH = (await served(E.LEAD)).find(i => i.rule_id === ruleH)
  check('[H7] Nhiều máy mở cùng lúc → cùng một bộ câu, đúng bộ dùng để chấm', !!itH && JSON.stringify(two[0].j?.data?.questions) === JSON.stringify(two[1].j?.data?.questions)
    && JSON.stringify(two[0].j.data.questions.find(x => x.rule_id === ruleH)?.options) === JSON.stringify(itH.options), JSON.stringify(two[0].j).slice(0, 160))
  await mgr(`/hr/rules/${ruleH}`, 'PUT', { ...base, bump_version: true, questions: [{ ...N(70), id: qH?.id }] })
  r = await ans(lead, { question_id: itH.question_id, choice: itH.correct_index })
  check('[H8] Quy định vừa sửa số trong lúc làm bài → không chấm theo số cũ', r.s === 409 && r.j?.error?.code === 'QUIZ_STALE', `s=${r.s} ${r.j?.error?.code}`)
  await lead('/hr/quiz/today')
  const itN = (await served(E.LEAD)).find(i => i.rule_id === ruleH)
  check('[H9] Tải lại → câu theo số mới 70%', !!itN && !/75%/.test(itN.options[itN.correct_index]) && itN.hash !== itH?.hash && itN.rule_version > itH?.rule_version, JSON.stringify(itN).slice(0, 200))
  r = await mgr(`/hr/quiz/report?warehouse_id=${WA}&from=2020-01-01&to=2020-01-02`)
  check('[H10] Người chưa mở bài ôn lần nào vẫn có tên trong báo cáo', r.j?.data?.people?.some(p => p.employee_id === E.LEAD && p.served === 0 && p.name), `${r.j?.data?.people?.length} người`)

  // ── P. Một quy định áp cho 2–3 vị trí (23/12) ──
  const d2 = await as('D2'), ask = [{ kind: 'who', question: 'Báo hàng hỏng', data: { who: 'Quản lý kho', others: ['Bảo vệ', 'Lái xe'] } }]
  const [sk1, sk2] = await restAll('Skill', 'select=id&is_active=eq.true&order=id&limit=2')
  const mkP = async (name, extra) => { const x = await mgr('/hr/rules', 'POST', { title: `${TAG} ${name}`, body: name, warehouse_ids: [WA], job_title_ids: [], skill_ids: [], questions: ask, ...extra }); return x.j?.data?.id }
  const p2 = await mkP('Hai chức danh', { job_title_ids: [jtDrv, jtLead] }), pS = await mkP('Hai vị trí', { skill_ids: [sk1.id, sk2.id] }), pAll = await mkP('Chung', {})
  await restWrite('EmployeeSkill', 'POST', '', [{ id: randomUUID(), employee_id: E.D2, skill_id: sk2.id, priority: 1, updated_at: now() }])
  const pq = await restAll('hr_rule_questions', `select=id,rule_id&rule_id=in.(${[p2, pS, pAll].join(',')})`)
  const got3 = {}
  for (const [k, who] of [['D2', d2], ['LEAD', lead], ['MGR', mgr]]) {
    await restWrite('hr_quiz_days', 'DELETE', `employee_id=eq.${E[k]}`); await restWrite('hr_quiz_state', 'DELETE', `employee_id=eq.${E[k]}`)
    await restWrite('hr_quiz_state', 'POST', '', pq.map(x => ({ employee_id: E[k], question_id: x.id, streak: 0, next_due: today0, priority: true, updated_at: now() })))
    const qz = (await who('/hr/quiz/today')).j?.data?.questions ?? []
    got3[k] = Object.fromEntries([['p2', p2], ['pS', pS], ['pAll', pAll]].map(([n, id]) => [n, qz.find(x => x.rule_id === id)?.common]))
  }
  check('[P1] Chọn hai chức danh → cả hai được hỏi, chức danh khác không', got3.D2.p2 === false && got3.LEAD.p2 === false && got3.MGR.p2 === undefined, JSON.stringify(got3))
  check('[P2] Chọn hai vị trí → người có một trong hai được hỏi dù hôm nay chưa phân công, người khác không', got3.D2.pS === false && got3.LEAD.pS === undefined && got3.MGR.pS === undefined, JSON.stringify(got3))
  check('[P3] Không chọn gì → quy định chung, ai cũng được hỏi', ['D2', 'LEAD', 'MGR'].every(k => got3[k].pAll === true), JSON.stringify(got3))
  r = await mgr('/hr/rule-categories')
  const catsH = r.j?.data ?? []
  const dup = await hq('/hr/rule-categories', 'PUT', { items: [...catsH, catsH[0]].map(({ name, weight, is_active }) => ({ name, weight, is_active })) })
  const d1c = await d1('/hr/rule-categories', 'PUT', { items: [{ name: 'x', weight: 1, is_active: true }] })
  check('[H11] Loại quy định: có sẵn ba loại, trùng tên bị chặn, lái xe không sửa được', catsH.length >= 3 && dup.s === 400 && d1c.s === 403, `${catsH.length} · ${dup.s} · ${d1c.s}`)

  // Số câu tối thiểu mỗi buổi của một loại (01/01/2027: lái xe nâng cần nhắc an toàn mỗi ngày) — kể cả khi chưa câu nào tới hạn
  const catM = { name: `${TAG} loại nhắc mỗi ngày`, weight: 0, is_active: true }
  await hq('/hr/rule-categories', 'PUT', { items: [{ ...catM, daily_min: 2 }] })
  const readM = async () => (await restAll('hr_rule_categories', `select=id,daily_min&name=eq.${encodeURIComponent(catM.name)}`))[0]
  const cM = await readM()
  const pM = await mkP('Nhắc mỗi ngày', { category_id: cM?.id, questions: [1, 2, 3].map(n => ({ kind: 'who', question: `Việc ${n} báo ai`, data: { who: 'Quản lý kho', others: ['Bảo vệ', 'Lái xe'] } })) })
  const qM = await restAll('hr_rule_questions', `select=id&rule_id=eq.${pM}&order=id`)
  await restWrite('hr_quiz_days', 'DELETE', `employee_id=eq.${E.D2}`)
  await restWrite('hr_quiz_state', 'POST', '', qM.map((x, i) => ({ employee_id: E.D2, question_id: x.id, streak: 2, next_due: '2099-01-01', priority: false, last_at: `2020-01-0${i + 1}T00:00:00Z`, updated_at: now() })))
  const inM = ((await d2('/hr/quiz/today')).j?.data?.questions ?? []).filter(x => x.rule_id === pM).map(x => x.id).sort()
  check('[H13] Loại đặt ít nhất 2 câu mỗi buổi → đủ 2 dù chưa tới hạn, lấy hai câu lâu chưa hỏi nhất', JSON.stringify(inM) === JSON.stringify([qM[0]?.id, qM[1]?.id].sort()), JSON.stringify({ inM, qM }))
  await hq('/hr/rule-categories', 'PUT', { items: [{ id: cM?.id, ...catM }] })
  check('[H14] Trang bản cũ lưu loại quy định không làm mất số câu tối thiểu', (await readM())?.daily_min === 2, '')
  await hq('/hr/rule-categories', 'PUT', { items: [{ id: cM?.id, ...catM, is_active: false, daily_min: 0 }] })

  // ── S. Chuyên cần + độ thuộc (23/12). Ngày của năm 2020 để không lẫn bài ôn thật; D1 có 4 ngày công + 1 nghỉ phép, ôn 3 ngày ──
  const sDay = (n) => `2020-05-${String(n).padStart(2, '0')}`
  const at = [4, 5, 6, 7].map(n => ({ kind: 'CA1', n })).concat([{ kind: 'LEAVE', n: 8 }])
  await restWrite('Attendance', 'POST', '', at.map(x => ({ id: randomUUID(), employee_id: E.D1, warehouse_id: WA, work_date: sDay(x.n), kind: x.kind, ot_hours: 0, early_leave_hours: 0, updated_at: now() })))
  const [qa, qb] = own
  const quizDay = (n, answers) => ({ id: randomUUID(), employee_id: E.D1, warehouse_id: WA, work_date: sDay(n), question_ids: answers.map(x => x.question_id), answers, asked: answers.length, correct: answers.filter(x => x.correct).length, completed_at: `${sDay(n)}T01:00:00Z`, updated_at: now() })
  const an = (question_id, correct, streak) => ({ question_id, correct, streak, choice: 0, correct_index: correct ? 0 : 1 })
  // qa: đúng, đúng ⇒ thuộc. qb: đúng, đúng rồi SAI ⇒ không còn thuộc dù từng đúng hai lần
  await restWrite('hr_quiz_days', 'POST', '', [quizDay(4, [an(qa, true, 1), an(qb, true, 1)]), quizDay(5, [an(qa, true, 2), an(qb, true, 2)]), quizDay(7, [an(qb, false, 0)])])
  r = await mgr(`/hr/quiz/report?warehouse_id=${WA}&from=2020-05-01&to=2020-05-31`)
  const s1 = r.j?.data?.people?.find(p => p.employee_id === E.D1)?.score
  check('[S1] Chuyên cần: 3 ngày ôn / 4 ngày đi làm, ngày nghỉ phép không tính', s1?.work_days === 4 && s1.done_days === 3 && s1.diligence === 75, JSON.stringify(s1))
  check('[S2] Độ thuộc: đúng hai lần liên tiếp mới thuộc, sai lại là mất; dưới số ý tối thiểu thì chưa kết luận', s1?.tested === 2 && s1.mastered === 1 && s1.mastery === null, JSON.stringify(s1))
  r = await mgr(`/hr/quiz/report?warehouse_id=${WA}&from=2020-05-01&to=2020-05-05`)
  const s2 = r.j?.data?.people?.find(p => p.employee_id === E.D1)?.score
  check('[S3] Tính lại một khoảng cũ ra đúng số lúc đó (chưa có câu sai ngày 7)', s2?.work_days === 2 && s2.mastered === 2, JSON.stringify(s2))
  const cfgS = (await mgr('/hr/kpi/config')).j?.data
  const rsNow = [...(cfgS?.rulesets ?? [])].filter(x => x.effective_from <= '2020-05').sort((x, y) => (x.effective_from < y.effective_from ? 1 : -1))[0]
  r = await mgr(`/hr/kpi/month?warehouse_id=${WA}&month=2020-05`)
  const mS = r.j?.data?.rows?.find(x => x.employee_id === E.D1)?.breakdown
  check('[S4] Bảng điểm KPI cùng số với báo cáo ôn, mặc định chỉ ghi nhận', !!rsNow && mS?.quiz?.done_days === 3 && mS.quiz.work_days === 4 && mS.quiz.points === 0 && mS.quiz.reason === 'record', JSON.stringify(mS?.quiz))
  // Bộ luật thử riêng cho tháng 05/2020 (không đụng bộ luật đang dùng); cleanup xoá theo tên
  const w = await hq('/hr/kpi/rulesets', 'POST', { name: `${TAG} luật ôn`, effective_from: '2020-05', params: { ...rsNow?.params, quiz: { ...rsNow?.params?.quiz, score: { count: true, points: 3, min_diligence: 75, min_mastery: 50, streak: 2, min_facts: 2 } } } })
  r = await mgr(`/hr/kpi/month?warehouse_id=${WA}&month=2020-05`)
  const mC = r.j?.data?.rows?.find(x => x.employee_id === E.D1)?.breakdown
  check('[S5] Bật tính điểm, đạt cả hai mốc → tổng tăng đúng số điểm cộng', w.s === 200 && mC?.quiz?.points === 3 && near(mC.total - mS.total, 3), `s=${w.s} ${mS?.total} → ${mC?.total}`)
  r = await d1('/hr/quiz/today')
  check('[S6] Ôn xong thấy kết quả tháng của chính mình', !!r.j?.data?.completed_at && typeof r.j.data.month?.done_days === 'number', JSON.stringify(r.j?.data?.month))
  const sv = (await restAll('hr_quiz_days', `select=answers&employee_id=eq.${E.D1}&work_date=eq.${today0}`))[0]?.answers
  check('[S7] Bài nộp lưu chuỗi đúng của từng câu', Array.isArray(sv) && sv.length > 0 && sv.every(x => x.streak >= 1), JSON.stringify(sv).slice(0, 140))
  r = await mgr(`/hr/rules/${ruleH}`, 'PUT', { ...base, clip_scene: 'charger' })
  const scn = (await mgr(`/hr/rules/${ruleH}`)).j?.data?.clip_scene
  await mgr(`/hr/rules/${ruleH}`, 'PUT', base)
  check('[S8] Cảnh hoạt hình lưu được; bản lưu không gửi khoá này thì giữ nguyên', scn === 'charger' && (await mgr(`/hr/rules/${ruleH}`)).j?.data?.clip_scene === 'charger', String(scn))

  // ── Bảng công có cột ôn ──
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
  r = await mgr(`/hr/attendance/matrix?warehouse_id=${WA}&date_from=${today}&date_to=${today}&page_size=500`)
  check('[C2] Bảng công trả kèm trạng thái ôn', r.j?.data?.quiz?.days?.some(d => d.employee_id === E.D1 && d.completed_at) && r.j.data.quiz.applicable.includes(E.D1), JSON.stringify(r.j?.data?.quiz ?? r.j).slice(0, 160))
} finally {
  await cleanup()
  const left = (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length + (await restAll('hr_rules', `select=id&title=like.${TAG}*`)).length
    + (await restAll('kpi_criteria_sets', `select=id&name=like.${TAG}*`)).length + (await restAll('kpi_months', `select=id&warehouse_id=eq.${WA}&month=eq.${TM}`)).length
  const en = (await restAll('Warehouse', `select=kpi_enabled&id=eq.${WA}`))[0]?.kpi_enabled === true
  check('Dọn 0 tàn dư, công tắc kho trả về như cũ', left === 0 && en === prevEnabled, `${left} · ${en}`)
}
finish('STAFF-KPI')
