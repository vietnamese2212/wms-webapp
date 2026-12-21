// ── QUY ĐỊNH & ÔN ĐẦU CA (19/12/2026) ─────────────────────────────────────────────────────────────────────────────────────
// Cửa API của module `hr_rules`: sổ quy định (đọc + xác nhận), dòng nhắc tại màn làm việc, ôn ngắn đầu ca, báo cáo.
// Bảng tình huống B1–B10, C1–C12: https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc. Luật module: docs/modules/hr_rules.md.
//
// Phạm vi một quy định: kho (rỗng = mọi kho đã bật module) × đối tượng (chức danh ∪ vị trí công việc; cả hai rỗng = mọi người).
// Kho chưa bật "Quy định & KPI" (Warehouse.kpi_enabled) ⇒ nhân viên kho đó không thấy gì (A1–A3).
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { db } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { scopeWarehouseIdsOf } from '../../utils/categoryScope'
import { vnDayOf } from '../../utils/dates'
import { resolveActorName } from '../../utils/actor'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../../utils/pagination'
import { nextQuizState, pickQuestions, rulesetFor, type QuizState } from '../../utils/staffKpi'
import { loadRulesets } from '../../services/staffKpi'

type Rule = {
  id: string; title: string; body: string; version: number; warehouse_ids: string[]; job_title_ids: string[]; skill_ids: string[]
  screen_key: string | null; reminder: string | null; is_active: boolean; updated_at: string; updated_by_name: string | null; created_by_name: string | null; created_at: string
}
type Me = { id: string; name: string; warehouse_id: string | null; job_title_id: string | null }
type Ctx = { me: Me; enabled: boolean; skills: Set<string>; todaySkill: string | null; workDate: string }

const RULE_SELECT = 'id, title, body, version, warehouse_ids, job_title_ids, skill_ids, screen_key, reminder, is_active, updated_at, updated_by_name, created_by_name, created_at'
const todayVN = (): string => vnDayOf(new Date()) as string
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** Người đăng nhập + bối cảnh ngày làm việc: kho có bật module không, vị trí được phân công hôm nay, vị trí trong hồ sơ skill. */
async function contextOf(req: Request): Promise<Ctx | null> {
  const id = req.user?.sub
  if (!id) return null
  const { data: me, error } = await db.from('Employee').select('id, name, warehouse_id, job_title_id').eq('id', id).maybeSingle()
  if (error) throw error
  if (!me) return null
  const today = todayVN()
  if (!me.warehouse_id) return { me, enabled: false, skills: new Set(), todaySkill: null, workDate: today }
  const yesterday = addDays(today, -1)
  const [wh, skills, sheets] = await Promise.all([
    db.from('Warehouse').select('kpi_enabled').eq('id', me.warehouse_id).maybeSingle(),
    db.from('EmployeeSkill').select('skill_id').eq('employee_id', id),
    db.from('WorkAssignmentSheet').select('id, work_date').eq('warehouse_id', me.warehouse_id).in('work_date', [yesterday, today]),
  ])
  if (wh.error) throw wh.error
  if (skills.error) throw skills.error
  if (sheets.error) throw sheets.error
  const sheetDay = new Map((sheets.data ?? []).map(s => [s.id, s.work_date]))
  let byDay = new Map<string, string | null>()
  if (sheetDay.size) {
    const { data: asg, error: aErr } = await db.from('WorkAssignment').select('sheet_id, skill_id').eq('employee_id', id).in('sheet_id', [...sheetDay.keys()])
    if (aErr) throw aErr
    byDay = new Map((asg ?? []).map(a => [sheetDay.get(a.sheet_id) as string, a.skill_id]))
  }
  // C10: ca đêm qua 0h — trước 6 giờ sáng, người có phân công hôm qua mà chưa có phân công hôm nay thì vẫn tính cho ngày hôm qua
  const vnHour = (new Date().getUTCHours() + 7) % 24
  const workDate = vnHour < 6 && byDay.has(yesterday) && !byDay.has(today) ? yesterday : today
  return {
    me, enabled: wh.data?.kpi_enabled === true,
    skills: new Set((skills.data ?? []).map(s => s.skill_id)), todaySkill: byDay.get(workDate) ?? null, workDate,
  }
}

const inWarehouse = (r: Rule, wh: string | null) => !!wh && (r.warehouse_ids.length === 0 || r.warehouse_ids.includes(wh))
/** Quy định áp cho người này (đọc, xác nhận, dòng nhắc): đúng kho và đúng chức danh hoặc một vị trí của người đó. */
function appliesTo(r: Rule, c: Ctx): boolean {
  if (!r.is_active || !inWarehouse(r, c.me.warehouse_id)) return false
  if (!r.job_title_ids.length && !r.skill_ids.length) return true
  if (c.me.job_title_id && r.job_title_ids.includes(c.me.job_title_id)) return true
  return r.skill_ids.some(s => s === c.todaySkill || c.skills.has(s))
}
/** C1: câu ôn theo VỊ TRÍ được phân công hôm đó; không có phân công thì theo chức danh. */
function appliesForQuiz(r: Rule, c: Ctx): boolean {
  if (!r.is_active || !inWarehouse(r, c.me.warehouse_id)) return false
  if (r.skill_ids.length && c.todaySkill && r.skill_ids.includes(c.todaySkill)) return true
  if (c.me.job_title_id && r.job_title_ids.includes(c.me.job_title_id)) return true
  return !r.job_title_ids.length && !r.skill_ids.length
}

/** Đọc theo lô 300 id + phân trang trong từng lô (trần 1.000 dòng / phản hồi của PostgREST). */
const rowsIn = <T>(ids: string[], mk: Parameters<typeof fetchAllByIdChunks>[1]): Promise<T[]> => fetchAllByIdChunks(ids, mk) as Promise<T[]>

async function activeRules(): Promise<Rule[]> {
  return await fetchAllRowsParallel(() => db.from('hr_rules').select(RULE_SELECT).eq('is_active', true).order('id')) as Rule[]
}

/** Cờ cho menu: kho của người đăng nhập đã bật "Quy định & KPI" chưa (trang "Của tôi" chỉ hiện khi đã bật — kho chưa chạy
 *  thì nhân viên không thấy thêm gì). Hai lời đọc nhỏ, màn hình giữ kết quả lâu. */
export async function selfFlags(req: Request, res: Response) {
  const id = req.user?.sub
  if (!id) return ok(res, { kpi_enabled: false })
  const { data: me, error } = await db.from('Employee').select('warehouse_id').eq('id', id).maybeSingle()
  if (error) return fail(res, error)
  if (!me?.warehouse_id) return ok(res, { kpi_enabled: false })
  const { data: wh, error: wErr } = await db.from('Warehouse').select('kpi_enabled').eq('id', me.warehouse_id).maybeSingle()
  if (wErr) return fail(res, wErr)
  return ok(res, { kpi_enabled: wh?.kpi_enabled === true })
}

// ════ NHÂN VIÊN: QUY ĐỊNH CỦA TÔI · XÁC NHẬN · DÒNG NHẮC ══════════════════════════════════════════════════════════════
export async function myRules(req: Request, res: Response) {
  const c = await contextOf(req)
  if (!c || !c.enabled) return ok(res, { enabled: false, rules: [] })
  const rules = (await activeRules()).filter(r => appliesTo(r, c))
  const acks = new Map<string, number>()
  const mine = await rowsIn<{ rule_id: string; version: number }>(rules.map(r => r.id), chunk =>
    db.from('hr_rule_acks').select('rule_id, version').eq('employee_id', c.me.id).in('rule_id', chunk).order('id'))
  for (const a of mine) acks.set(a.rule_id, Math.max(acks.get(a.rule_id) ?? 0, a.version))
  return ok(res, {
    enabled: true,
    rules: rules.map(r => ({ id: r.id, title: r.title, body: r.body, version: r.version, reminder: r.reminder, screen_key: r.screen_key, updated_at: r.updated_at,
      acked_version: acks.get(r.id) ?? null, need_ack: (acks.get(r.id) ?? 0) < r.version }))
      .sort((a, b) => Number(b.need_ack) - Number(a.need_ack) || b.updated_at.localeCompare(a.updated_at)),
  })
}

export async function ackRule(req: Request, res: Response) {
  const c = await contextOf(req)
  if (!c || !c.enabled) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy định')
  const { data: r, error } = await db.from('hr_rules').select(RULE_SELECT).eq('id', String(req.params.id)).maybeSingle()
  if (error) return fail(res, error)
  if (!r || !appliesTo(r as Rule, c)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy định')
  // B2 / B4: mỗi phiên bản một lần xác nhận; xác nhận phiên bản cũ giữ trong lịch sử
  const { error: e2 } = await db.from('hr_rule_acks').upsert({
    id: randomUUID(), rule_id: r.id, version: r.version, employee_id: c.me.id, acked_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }, { onConflict: 'rule_id,version,employee_id', ignoreDuplicates: true })
  if (e2) return fail(res, e2)
  return ok(res, { rule_id: r.id, version: r.version })
}

/** B8: dòng nhắc ngắn ở màn làm việc cho người thuộc phạm vi. */
export async function reminders(req: Request, res: Response) {
  const screen = String((req.query as { screen?: string }).screen ?? '')
  const c = await contextOf(req)
  if (!c || !c.enabled || !screen) return ok(res, [])
  const rules = (await activeRules()).filter(r => r.screen_key === screen && r.reminder && appliesTo(r, c))
  return ok(res, rules.map(r => ({ id: r.id, title: r.title, reminder: r.reminder, body: r.body })))
}

// ════ QUẢN LÝ: SỔ QUY ĐỊNH ═══════════════════════════════════════════════════════════════════════════════════════════
/** Người quản lý thấy quy định có ít nhất một kho trong phạm vi được giao (quy định "mọi kho" thì ai cũng thấy). */
const ruleInScope = (req: Request, r: { warehouse_ids: string[] }): boolean => {
  const sc = scopeWarehouseIdsOf(req)
  return sc === null || r.warehouse_ids.length === 0 || r.warehouse_ids.some(w => sc.includes(w))
}

export async function listRules(req: Request, res: Response) {
  const all = (await fetchAllRowsParallel(() => db.from('hr_rules').select(RULE_SELECT).order('id')) as Rule[]).filter(r => ruleInScope(req, r))
  const qCount = new Map<string, number>()
  const ackCount = new Map<string, number>()
  const ruleIds = all.map(r => r.id)
  const [qs, acks] = await Promise.all([
    rowsIn<{ rule_id: string }>(ruleIds, chunk => db.from('hr_rule_questions').select('rule_id').eq('is_active', true).in('rule_id', chunk).order('id')),
    rowsIn<{ rule_id: string; version: number }>(ruleIds, chunk => db.from('hr_rule_acks').select('rule_id, version').in('rule_id', chunk).order('id')),
  ])
  for (const q of qs) qCount.set(q.rule_id, (qCount.get(q.rule_id) ?? 0) + 1)
  const ver = new Map(all.map(r => [r.id, r.version]))
  for (const a of acks) if (a.version === ver.get(a.rule_id)) ackCount.set(a.rule_id, (ackCount.get(a.rule_id) ?? 0) + 1)
  return ok(res, all.map(r => ({ ...r, question_count: qCount.get(r.id) ?? 0, ack_count: ackCount.get(r.id) ?? 0 }))
    .sort((a, b) => Number(b.is_active) - Number(a.is_active) || b.updated_at.localeCompare(a.updated_at)))
}

export async function getRule(req: Request, res: Response) {
  const { data: r, error } = await db.from('hr_rules').select(RULE_SELECT).eq('id', String(req.params.id)).maybeSingle()
  if (error) return fail(res, error)
  if (!r || !ruleInScope(req, r as Rule)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy định')
  const { data: qs, error: qErr } = await db.from('hr_rule_questions').select('id, question, options, correct_index, is_active').eq('rule_id', r.id).order('created_at')
  if (qErr) return fail(res, qErr)
  return ok(res, { ...r, questions: qs ?? [] })
}

type RuleBody = {
  title: string; body: string; warehouse_ids: string[]; job_title_ids: string[]; skill_ids: string[]; screen_key?: string | null; reminder?: string | null
  is_active?: boolean; bump_version?: boolean
  questions?: { id?: string; question: string; options: string[]; correct_index: number; is_active?: boolean }[]
}
export async function saveRule(req: Request, res: Response) {
  const b = req.body as RuleBody
  const sc = scopeWarehouseIdsOf(req)
  // Người quản lý một kho không viết quy định "mọi kho" hay cho kho ngoài phạm vi
  if (sc !== null && (b.warehouse_ids.length === 0 || b.warehouse_ids.some(w => !sc.includes(w)))) {
    return fail(res, 403, 'FORBIDDEN', 'Chỉ chọn được kho trong phạm vi được giao')
  }
  const id = typeof req.params.id === 'string' ? req.params.id : randomUUID()
  if (typeof req.params.id === 'string') {
    const { data: cur, error } = await db.from('hr_rules').select('warehouse_ids').eq('id', id).maybeSingle()
    if (error) return fail(res, error)
    if (!cur || !ruleInScope(req, cur)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy định')
    // Xem được khi chung ít nhất một kho, nhưng SỬA phải phủ mọi kho của quy định: 22/12 quản lý Ba Vì sửa quy định Ba Vì + Bàu Bàng
    // rồi gửi warehouse_ids = [Ba Vì] ⇒ nhân viên Bàu Bàng mất quy định và câu ôn. Quy định "mọi kho" chỉ người phạm vi toàn quốc sửa.
    if (sc !== null && (cur.warehouse_ids.length === 0 || cur.warehouse_ids.some((w: string) => !sc.includes(w)))) {
      return fail(res, 403, 'FORBIDDEN', 'Quy định này áp cả kho ngoài phạm vi của bạn — chỉ người quản lý các kho đó sửa được')
    }
  }
  for (const q of b.questions ?? []) {
    if (q.correct_index >= q.options.length) return fail(res, 400, 'VALIDATION', `Câu "${q.question}": đáp án đúng nằm ngoài danh sách lựa chọn`)
  }
  const payload = {
    id, title: b.title, body: b.body, warehouse_ids: b.warehouse_ids, job_title_ids: b.job_title_ids, skill_ids: b.skill_ids,
    screen_key: b.screen_key ?? null, reminder: b.reminder ?? null, is_active: b.is_active ?? true, bump_version: b.bump_version === true,
    by: resolveActorName(req),
    ...(b.questions ? { questions: b.questions.map(q => ({ id: q.id || randomUUID(), question: q.question, options: q.options, correct_index: q.correct_index, is_active: q.is_active ?? true })) } : {}),
  }
  const { data, error } = await db.rpc('hr_save_rule', { p: payload })
  if (error) return fail(res, error)
  return ok(res, { id, version: data })
}

/** B3: số người đã xác nhận phiên bản hiện tại / tổng số người trong phạm vi, kèm danh sách chưa xác nhận. */
export async function ruleAcks(req: Request, res: Response) {
  const { data: r, error } = await db.from('hr_rules').select(RULE_SELECT).eq('id', String(req.params.id)).maybeSingle()
  if (error) return fail(res, error)
  if (!r || !ruleInScope(req, r as Rule)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy định')
  const rule = r as Rule
  const sc = scopeWarehouseIdsOf(req)
  const { data: whs, error: wErr } = await db.from('Warehouse').select('id').eq('kpi_enabled', true)
  if (wErr) return fail(res, wErr)
  const whIds = (whs ?? []).map(w => w.id).filter(w => (rule.warehouse_ids.length === 0 || rule.warehouse_ids.includes(w)) && (sc === null || sc.includes(w)))
  if (!whIds.length) return ok(res, { version: rule.version, total: 0, acked: 0, people: [] })
  const emps = await rowsIn<Me & { employee_code: string | null }>(whIds, chunk => db.from('Employee').select('id, name, employee_code, warehouse_id, job_title_id')
    .in('warehouse_id', chunk).eq('is_active', true).is('deleted_at', null).order('id'))
  let skillOf = new Map<string, Set<string>>()
  if (rule.skill_ids.length) {
    const rows = await rowsIn<{ employee_id: string; skill_id: string }>(rule.skill_ids, chunk => db.from('EmployeeSkill').select('employee_id, skill_id').in('skill_id', chunk).order('id'))
    skillOf = rows.reduce((m, x) => m.set(x.employee_id, (m.get(x.employee_id) ?? new Set()).add(x.skill_id)), new Map<string, Set<string>>())
  }
  const people = emps.filter(e => appliesTo(rule, { me: e, enabled: true, skills: skillOf.get(e.id) ?? new Set(), todaySkill: null, workDate: '' }))
  const acked = new Map<string, string>()
  const acks = await fetchAllRowsParallel(() => db.from('hr_rule_acks').select('employee_id, acked_at').eq('rule_id', rule.id).eq('version', rule.version).order('id')) as { employee_id: string; acked_at: string }[]
  for (const a of acks) acked.set(a.employee_id, a.acked_at)
  return ok(res, {
    version: rule.version, total: people.length, acked: people.filter(p => acked.has(p.id)).length,
    people: people.map(p => ({ id: p.id, name: p.name, employee_code: p.employee_code, warehouse_id: p.warehouse_id, acked_at: acked.get(p.id) ?? null }))
      .sort((a, b) => Number(!!a.acked_at) - Number(!!b.acked_at) || a.name.localeCompare(b.name, 'vi')),
  })
}

// ════ ÔN ĐẦU CA ══════════════════════════════════════════════════════════════════════════════════════════════════════
type QRow = { id: string; rule_id: string; question: string; options: unknown; correct_index: number }

async function quizSetup(c: Ctx) {
  const rs = rulesetFor(await loadRulesets(), c.workDate.slice(0, 7))
  const rules = (await activeRules()).filter(r => appliesForQuiz(r, c))
  const ruleById = new Map(rules.map(r => [r.id, r]))
  const qs = await rowsIn<QRow>([...ruleById.keys()], chunk =>
    db.from('hr_rule_questions').select('id, rule_id, question, options, correct_index').eq('is_active', true).in('rule_id', chunk).order('id'))
  return { rs, ruleById, qs }
}

const statesOf = (empId: string, qids: string[]) => rowsIn<QuizState>(qids, chunk =>
  db.from('hr_quiz_state').select('question_id, streak, next_due, priority').eq('employee_id', empId).in('question_id', chunk).order('question_id'))

const publicQ = (q: QRow) => ({ id: q.id, rule_id: q.rule_id, question: q.question, options: q.options })

export async function quizToday(req: Request, res: Response) {
  const c = await contextOf(req)
  if (!c || !c.enabled) return ok(res, { enabled: false })
  const { data: day, error } = await db.from('hr_quiz_days').select('question_ids, answers, asked, correct, completed_at').eq('employee_id', c.me.id).eq('work_date', c.workDate).maybeSingle()
  if (error) return fail(res, error)
  const { rs, ruleById, qs } = await quizSetup(c)
  const qById = new Map(qs.map(q => [q.id, q]))
  if (day?.completed_at) {
    return ok(res, { enabled: true, work_date: c.workDate, completed_at: day.completed_at, asked: day.asked, correct: day.correct, questions: [] })
  }
  // Đã phát câu hôm nay (mở lại / máy thứ hai) ⇒ giữ đúng bộ câu cũ
  let ids = (day?.question_ids ?? []).filter(id => qById.has(id))
  if (!ids.length) {
    const states = new Map<string, QuizState>()
    for (const s of await statesOf(c.me.id, qs.map(q => q.id))) states.set(s.question_id, s)
    const n = rs?.params.quiz.per_shift ?? 3
    ids = pickQuestions(qs.map(q => ({ id: q.id, ruleUpdatedAt: ruleById.get(q.rule_id)?.updated_at ?? '' })), states, c.workDate, n)
    // C9: không có câu nào ⇒ không tạo dòng ngày (chấm công để trống, không tính "Chưa ôn")
    if (!ids.length) return ok(res, { enabled: true, work_date: c.workDate, completed_at: null, questions: [] })
    const { error: iErr } = await db.from('hr_quiz_days').upsert({
      id: randomUUID(), employee_id: c.me.id, work_date: c.workDate, warehouse_id: c.me.warehouse_id, question_ids: ids, updated_at: new Date().toISOString(),
    }, { onConflict: 'employee_id,work_date', ignoreDuplicates: true })
    if (iErr) return fail(res, iErr)
  }
  return ok(res, {
    enabled: true, work_date: c.workDate, completed_at: null,
    questions: ids.map(id => qById.get(id)).filter((q): q is QRow => !!q).map(q => ({ ...publicQ(q), rule_title: ruleById.get(q.rule_id)?.title ?? '' })),
  })
}

export async function quizSubmit(req: Request, res: Response) {
  const c = await contextOf(req)
  if (!c || !c.enabled) return fail(res, 409, 'KPI_DISABLED', 'Kho của bạn chưa bật Quy định & KPI')
  const answers = (req.body as { answers: { question_id: string; choice: number }[] }).answers
  const { rs, ruleById, qs } = await quizSetup(c)
  if (!rs) return fail(res, 409, 'KPI_NO_RULESET', 'Chưa có bộ luật cho tháng này')
  const qById = new Map(qs.map(q => [q.id, q]))
  const { data: day, error } = await db.from('hr_quiz_days').select('question_ids').eq('employee_id', c.me.id).eq('work_date', c.workDate).maybeSingle()
  if (error) return fail(res, error)
  const served = new Set(day?.question_ids ?? [])
  const valid = answers.filter(a => qById.has(a.question_id) && (served.size === 0 || served.has(a.question_id)))
  if (!valid.length) return fail(res, 400, 'VALIDATION', 'Câu trả lời không khớp câu hỏi hôm nay — tải lại trang')
  const prev = new Map<string, QuizState>()
  for (const s of await statesOf(c.me.id, valid.map(a => a.question_id))) prev.set(s.question_id, s)
  const results = valid.map(a => {
    const q = qById.get(a.question_id) as QRow
    return { question_id: q.id, choice: a.choice, correct_index: q.correct_index, correct: a.choice === q.correct_index }
  })
  const states = results.map(r => nextQuizState(rs.params, prev.get(r.question_id) ?? null, r.question_id, r.correct, c.workDate))
  const { data: accepted, error: rErr } = await db.rpc('hr_quiz_submit', {
    p_emp: c.me.id, p_day: c.workDate, p_wh: c.me.warehouse_id, p_qids: results.map(r => r.question_id),
    p_answers: results, p_correct: results.filter(r => r.correct).length, p_states: states,
  })
  if (rErr) return fail(res, rErr)
  // C3: trả đáp án đúng + toàn văn quy định để xem ngay; C11: lần nộp thứ hai không được tính
  return ok(res, {
    accepted: accepted === true, asked: results.length, correct: results.filter(r => r.correct).length,
    results: results.map(r => {
      const q = qById.get(r.question_id) as QRow
      const rule = ruleById.get(q.rule_id)
      return { ...r, question: q.question, options: q.options, rule_title: rule?.title ?? '', rule_body: rule?.body ?? '' }
    }),
  })
}

/** C12: tỉ lệ ôn theo người, theo vị trí; các câu hay sai nhất. */
export async function quizReport(req: Request, res: Response) {
  const q = req.query as { warehouse_id: string; from: string; to: string }
  const sc = scopeWarehouseIdsOf(req)
  if (sc !== null && !sc.includes(q.warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  const days = await fetchAllRowsParallel(() => db.from('hr_quiz_days').select('employee_id, work_date, asked, correct, completed_at, answers')
    .eq('warehouse_id', q.warehouse_id).gte('work_date', q.from).lte('work_date', q.to).order('id')) as
    { employee_id: string; work_date: string; asked: number; correct: number; completed_at: string | null; answers: unknown }[]
  const empIds = [...new Set(days.map(d => d.employee_id))]
  const emps = new Map<string, { name: string; employee_code: string | null; job_title_id: string | null }>()
  for (const e of await rowsIn<{ id: string; name: string; employee_code: string | null; job_title_id: string | null }>(empIds, chunk =>
    db.from('Employee').select('id, name, employee_code, job_title_id').in('id', chunk).order('id'))) emps.set(e.id, e)
  const byEmp = new Map<string, { served: number; done: number; asked: number; correct: number }>()
  const byQ = new Map<string, { asked: number; wrong: number }>()
  for (const d of days) {
    const x = byEmp.get(d.employee_id) ?? { served: 0, done: 0, asked: 0, correct: 0 }
    x.served++
    if (d.completed_at) { x.done++; x.asked += d.asked; x.correct += d.correct }
    byEmp.set(d.employee_id, x)
    for (const a of (Array.isArray(d.answers) ? d.answers : []) as { question_id: string; correct: boolean }[]) {
      const y = byQ.get(a.question_id) ?? { asked: 0, wrong: 0 }
      y.asked++
      if (!a.correct) y.wrong++
      byQ.set(a.question_id, y)
    }
  }
  const qIds = [...byQ.keys()]
  const qText = new Map<string, { question: string; rule_id: string }>()
  for (const x of await rowsIn<{ id: string; question: string; rule_id: string }>(qIds, chunk =>
    db.from('hr_rule_questions').select('id, question, rule_id').in('id', chunk).order('id'))) qText.set(x.id, x)
  return ok(res, {
    people: [...byEmp].map(([id, x]) => ({ employee_id: id, ...emps.get(id), ...x })).sort((a, b) => a.done / a.served - b.done / b.served),
    questions: [...byQ].map(([id, x]) => ({ question_id: id, question: qText.get(id)?.question ?? '', rule_id: qText.get(id)?.rule_id ?? null, ...x }))
      .sort((a, b) => b.wrong / b.asked - a.wrong / a.asked).slice(0, 50),
  })
}

/** Cột "Ôn quy định" của bảng chấm công (C2, C5, C8, C9) cho đúng trang đang xem.
 *  - days: dòng ôn theo người × ngày (đã ôn: giờ + số câu đúng).
 *  - applicable: người ở kho đã bật module và có ít nhất một câu ôn (theo chức danh / vị trí trong hồ sơ) — ngày có công mà
 *    không có dòng ôn hoàn thành thì màn chấm công hiện "Chưa ôn"; người không có câu nào để trống (C9). */
export async function quizStatusFor(empIds: string[], from: string | undefined, to: string | undefined) {
  type Day = { employee_id: string; work_date: string; asked: number; correct: number; completed_at: string | null }
  // Chưa kho nào bật module ⇒ một lời gọi rồi thôi (bảng công là màn đông người xem)
  const { count: anyOn, error: oErr } = await db.from('Warehouse').select('id', { count: 'exact', head: true }).eq('kpi_enabled', true)
  if (oErr) throw oErr
  if (!anyOn || !empIds.length) return { days: [] as Day[], applicable: [] as string[] }
  const [days, emps] = await Promise.all([
    rowsIn<Day>(empIds, chunk => {
      let x = db.from('hr_quiz_days').select('employee_id, work_date, asked, correct, completed_at').in('employee_id', chunk)
      if (from) x = x.gte('work_date', from)
      if (to) x = x.lte('work_date', to)
      return x.order('id')
    }),
    rowsIn<Me>(empIds, chunk => db.from('Employee').select('id, name, warehouse_id, job_title_id').in('id', chunk).order('id')),
  ])
  const whIds = [...new Set(emps.map(e => e.warehouse_id).filter((w): w is string => !!w))]
  if (!whIds.length) return { days, applicable: [] as string[] }
  const wh = await rowsIn<{ id: string }>(whIds, chunk => db.from('Warehouse').select('id').in('id', chunk).eq('kpi_enabled', true).order('id'))
  const enabled = new Set(wh.map(w => w.id))
  if (!enabled.size) return { days, applicable: [] as string[] }
  const rules = await activeRules()
  const withQ = new Set((await rowsIn<{ rule_id: string }>(rules.map(r => r.id), chunk =>
    db.from('hr_rule_questions').select('rule_id').eq('is_active', true).in('rule_id', chunk).order('id'))).map(q => q.rule_id))
  const quizRules = rules.filter(r => withQ.has(r.id))
  const cand = emps.filter(e => e.warehouse_id && enabled.has(e.warehouse_id))
  const skillOf = new Map<string, Set<string>>()
  for (const x of await rowsIn<{ employee_id: string; skill_id: string }>(cand.map(e => e.id), chunk =>
    db.from('EmployeeSkill').select('employee_id, skill_id').in('employee_id', chunk).order('id'))) {
    skillOf.set(x.employee_id, (skillOf.get(x.employee_id) ?? new Set()).add(x.skill_id))
  }
  const applicable = cand.filter(e => quizRules.some(r => appliesTo(r, { me: e, enabled: true, skills: skillOf.get(e.id) ?? new Set(), todaySkill: null, workDate: '' })))
  return { days, applicable: applicable.map(e => e.id) }
}
