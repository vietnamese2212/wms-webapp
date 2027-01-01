// ── QUY ĐỊNH & ÔN ĐẦU CA (19/12/2026) ─────────────────────────────────────────────────────────────────────────────────────
// Cửa API của module `hr_rules`: sổ quy định (đọc + xác nhận), dòng nhắc tại màn làm việc, ôn ngắn đầu ca, báo cáo.
// Bảng tình huống B1–B10, C1–C12: https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc. Luật module: docs/modules/hr_rules.md.
//
// Phạm vi một quy định: kho (rỗng = mọi kho đã bật module) × đối tượng (chức danh ∪ vị trí công việc; cả hai rỗng = mọi người).
// Kho chưa bật "Quy định & KPI" (Warehouse.kpi_enabled) ⇒ nhân viên kho đó không thấy gì (A1–A3).
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { db } from '../../lib/supabase'
import type { Json } from '../../types/database'
import { ok, fail } from '../../utils/response'
import { scopeWarehouseIdsOf } from '../../utils/categoryScope'
import { vnDayOf } from '../../utils/dates'
import { resolveActorName } from '../../utils/actor'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../../utils/pagination'
import { createHash } from 'crypto'
import { nextQuizState, pickQuestions, quizScoreOf, rulesetFor, type KpiParams, type QuizState, type QuizStats } from '../../utils/staffKpi'
import { boardOf, chooseVariant, clipOf, factHash, parseFact, pushRecent, serve, shuffled, variantsOf, whyOf, type Fact, type FactKind } from '../../utils/ruleQuiz'
import { loadRulesets, quizStatsOf } from '../../services/staffKpi'

type Rule = {
  id: string; title: string; body: string; version: number; warehouse_ids: string[]; job_title_ids: string[]; skill_ids: string[]
  screen_key: string | null; reminder: string | null; is_active: boolean; updated_at: string; updated_by_name: string | null; created_by_name: string | null; created_at: string
  category_id: string | null; is_draft: boolean; active_from: string | null; active_to: string | null; clip_url: string | null; clip_scene: string | null; review_note: string | null
}
type Me = { id: string; name: string; warehouse_id: string | null; job_title_id: string | null }
type Ctx = { me: Me; enabled: boolean; skills: Set<string>; todaySkill: string | null; workDate: string }

const RULE_SELECT = 'id, title, body, version, warehouse_ids, job_title_ids, skill_ids, screen_key, reminder, is_active, updated_at, updated_by_name, created_by_name, created_at, category_id, is_draft, active_from, active_to, clip_url, clip_scene, review_note'
const todayVN = (): string => vnDayOf(new Date()) as string
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** Người đăng nhập + bối cảnh ngày làm việc: kho có bật module không, vị trí được phân công hôm nay, vị trí trong hồ sơ skill. */
async function contextOf(req: Request): Promise<Ctx | null> {
  const id = req.user?.sub
  if (!id) return null
  const { data: self, error } = await db.from('Employee').select('id, name, warehouse_id, job_title_id').eq('id', id).maybeSingle()
  if (error) throw error
  if (!self) return null
  const sim = req.user?.sim   // đang giả lập vai trò: quy định và câu ôn theo chức danh + kho của vai
  const me = sim ? { ...self, warehouse_id: sim.warehouse_ids[0] ?? null, job_title_id: sim.job_title_id } : self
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
/** Đang phát cho nhân viên: đang áp dụng, không còn là nháp, trong khoảng ngày hiệu lực. */
const isLive = (r: Rule, day: string) => r.is_active && !r.is_draft && (!r.active_from || r.active_from <= day) && (!r.active_to || r.active_to >= day)
/** Quy định áp cho người này (đọc, xác nhận, dòng nhắc): đúng kho và đúng chức danh hoặc một vị trí của người đó. */
function appliesTo(r: Rule, c: Ctx): boolean {
  if (!isLive(r, c.workDate || todayVN()) || !inWarehouse(r, c.me.warehouse_id)) return false
  if (!r.job_title_ids.length && !r.skill_ids.length) return true
  if (c.me.job_title_id && r.job_title_ids.includes(c.me.job_title_id)) return true
  return r.skill_ids.some(s => s === c.todaySkill || c.skills.has(s))
}
/** C1: câu ôn theo VỊ TRÍ được phân công hôm đó, và theo chức danh. Hôm đó chưa có phân công ⇒ lấy các vị trí trong hồ sơ
 *  (cùng cách `quizApplicable` tính ai phải ôn — lệch nhau thì người không có câu nào vẫn bị ghi "Chưa ôn"). */
function appliesForQuiz(r: Rule, c: Ctx): boolean {
  if (!isLive(r, c.workDate || todayVN()) || !inWarehouse(r, c.me.warehouse_id)) return false
  if (r.skill_ids.some(k => c.todaySkill ? k === c.todaySkill : c.skills.has(k))) return true
  if (c.me.job_title_id && r.job_title_ids.includes(c.me.job_title_id)) return true
  return !r.job_title_ids.length && !r.skill_ids.length
}

/** Đọc theo lô 300 id + phân trang trong từng lô (trần 1.000 dòng / phản hồi của PostgREST). */
const rowsIn = <T>(ids: string[], mk: Parameters<typeof fetchAllByIdChunks>[1]): Promise<T[]> => fetchAllByIdChunks(ids, mk) as Promise<T[]>

async function activeRules(): Promise<Rule[]> {
  return await fetchAllRowsParallel(() => db.from('hr_rules').select(RULE_SELECT).eq('is_active', true).eq('is_draft', false).order('id')) as Rule[]
}

/** Cờ cho menu: kho của người đăng nhập đã bật "Quy định & KPI" chưa (trang "Của tôi" chỉ hiện khi đã bật — kho chưa chạy
 *  thì nhân viên không thấy thêm gì). Hai lời đọc nhỏ, màn hình giữ kết quả lâu. */
export async function selfFlags(req: Request, res: Response) {
  const id = req.user?.sub
  if (!id) return ok(res, { kpi_enabled: false })
  const { data: me, error } = await db.from('Employee').select('warehouse_id').eq('id', id).maybeSingle()
  if (error) return fail(res, error)
  const whId = req.user?.sim ? req.user.sim.warehouse_ids[0] ?? null : me?.warehouse_id
  if (!whId) return ok(res, { kpi_enabled: false })
  const { data: wh, error: wErr } = await db.from('Warehouse').select('kpi_enabled').eq('id', whId).maybeSingle()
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
    rules: rules.map(r => ({ id: r.id, clip_scene: r.clip_scene, title: r.title, body: r.body, version: r.version, reminder: r.reminder, screen_key: r.screen_key, updated_at: r.updated_at,
      acked_version: acks.get(r.id) ?? null, need_ack: (acks.get(r.id) ?? 0) < r.version }))
      .sort((a, b) => Number(b.need_ack) - Number(a.need_ack) || b.updated_at.localeCompare(a.updated_at)),
  })
}

/** Khung quy trình của một quy định áp cho tôi — đọc khi mở quy định, không gửi kèm cả danh sách. */
export async function myRuleBoard(req: Request, res: Response) {
  const c = await contextOf(req)
  if (!c || !c.enabled) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy định')
  const rule = (await activeRules()).find(r => r.id === String(req.params.id))
  if (!rule || !appliesTo(rule, c)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy định')
  const { data, error } = await db.from('hr_rule_questions').select('id, rule_id, kind, data, question, options, correct_index, sort_order').eq('rule_id', rule.id).eq('is_active', true).order('sort_order').limit(100)
  if (error) return fail(res, error)
  return ok(res, boardOfRule(rule, (data ?? []) as QRow[]))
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
  const { data: qs, error: qErr } = await db.from('hr_rule_questions').select('id, kind, data, question, options, correct_index, is_active').eq('rule_id', r.id).order('sort_order').order('created_at')
  if (qErr) return fail(res, qErr)
  return ok(res, { ...r, questions: qs ?? [] })
}

type FactBody = { id?: string; kind?: FactKind; data?: unknown; question: string; options?: string[]; correct_index?: number; is_active?: boolean }
type RuleBody = {
  title: string; body: string; warehouse_ids: string[]; job_title_ids: string[]; skill_ids: string[]; screen_key?: string | null; reminder?: string | null
  is_active?: boolean; bump_version?: boolean; category_id?: string | null; is_draft?: boolean; active_from?: string | null; active_to?: string | null
  clip_url?: string | null; clip_scene?: string | null; review_note?: string | null; questions?: FactBody[]
}
export async function saveRule(req: Request, res: Response) {
  const b = req.body as RuleBody
  const sc = scopeWarehouseIdsOf(req)
  // Người quản lý một kho không viết quy định "mọi kho" hay cho kho ngoài phạm vi
  if (sc !== null && (b.warehouse_ids.length === 0 || b.warehouse_ids.some(w => !sc.includes(w)))) {
    return fail(res, 403, 'FORBIDDEN', 'Chỉ chọn được kho trong phạm vi được giao')
  }
  const id = typeof req.params.id === 'string' ? req.params.id : randomUUID()
  let wasDraft = false
  if (typeof req.params.id === 'string') {
    const { data: cur, error } = await db.from('hr_rules').select('warehouse_ids, is_draft, review_note').eq('id', id).maybeSingle()
    if (error) return fail(res, error)
    if (!cur || !ruleInScope(req, cur)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy định')
    // Xem được khi chung ít nhất một kho, nhưng SỬA phải phủ mọi kho của quy định: 22/12 quản lý Ba Vì sửa quy định Ba Vì + Bàu Bàng
    // rồi gửi warehouse_ids = [Ba Vì] ⇒ nhân viên Bàu Bàng mất quy định và câu ôn. Quy định "mọi kho" chỉ người phạm vi toàn quốc sửa.
    if (sc !== null && (cur.warehouse_ids.length === 0 || cur.warehouse_ids.some((w: string) => !sc.includes(w)))) {
      return fail(res, 403, 'FORBIDDEN', 'Quy định này áp cả kho ngoài phạm vi của bạn — chỉ người quản lý các kho đó sửa được')
    }
    wasDraft = cur.is_draft
    if (b.is_draft === undefined) b.is_draft = cur.is_draft
    if (b.review_note === undefined) b.review_note = cur.review_note
  }
  if (b.active_from && b.active_to && b.active_from > b.active_to) return fail(res, 400, 'VALIDATION', 'Ngày hết hiệu lực phải sau ngày bắt đầu')
  // Còn chỗ chưa rõ thì chưa phát cho nhân viên: đáp án sai mà đem hỏi mỗi ngày thì học sai cả kho
  if (!b.is_draft && b.review_note?.trim()) return fail(res, 409, 'RULE_NEEDS_REVIEW', 'Quy định còn ghi chú "cần làm rõ" — xử lý và xoá ghi chú rồi mới phát hành')
  const facts: { id: string; kind: FactKind; data: Json; question: string; options: string[]; correct_index: number; is_active: boolean }[] = []
  for (const q of b.questions ?? []) {
    const kind = q.kind ?? 'manual'
    const p = parseFact({ ...q, kind })
    if (!p.ok) return fail(res, 400, 'VALIDATION', p.message)
    const f = { id: q.id || randomUUID(), kind, data: p.data as Json, question: q.question, options: kind === 'manual' ? q.options ?? [] : [], correct_index: kind === 'manual' ? q.correct_index ?? 0 : 0, is_active: q.is_active ?? true }
    if (f.is_active && !variantsOf(f).length) return fail(res, 400, 'VALIDATION', `"${q.question}": mọi cách hỏi đều đang tắt — bật lại một cách, hoặc tắt cả ý`)
    facts.push(f)
  }
  const payload = {
    id, title: b.title, body: b.body, warehouse_ids: b.warehouse_ids, job_title_ids: b.job_title_ids, skill_ids: b.skill_ids,
    screen_key: b.screen_key ?? null, reminder: b.reminder ?? null, is_active: b.is_active ?? true, bump_version: b.bump_version === true && !wasDraft,
    by: resolveActorName(req),
    // Trường không gửi thì giữ giá trị đang có (RPC đọc theo khoá có mặt)
    ...Object.fromEntries((['category_id', 'is_draft', 'active_from', 'active_to', 'clip_url', 'clip_scene', 'review_note'] as const).filter(k => b[k] !== undefined).map(k => [k, b[k]])),
    ...(b.questions ? { questions: facts } : {}),
  }
  const { data, error } = await db.rpc('hr_save_rule', { p: payload })
  if (error) return fail(res, error)
  return ok(res, { id, version: data })
}

/** Xem trước mọi cách hỏi + clip mà app sẽ sinh từ các ý đang khai (chưa lưu). Không chạm DB. */
export async function previewFacts(req: Request, res: Response) {
  const qs = (req.body as { questions: FactBody[] }).questions
  return ok(res, qs.map(q => {
    const kind = q.kind ?? 'manual'
    const p = parseFact({ ...q, kind })
    if (!p.ok) return { error: p.message, variants: [], clip: null }
    const f: Fact = { id: '', kind, data: p.data, question: q.question, options: q.options ?? [], correct_index: q.correct_index ?? 0 }
    const auto = new Map(variantsOf({ ...f, data: { ...p.data, text: undefined } }, true).map(v => [v.key, v.question]))
    const off = new Set((p.data.off as string[] | undefined) ?? [])
    return { error: null, clip: clipOf(f), variants: variantsOf(f, true).map(v => ({ key: v.key, auto: auto.get(v.key) ?? v.question, wrong_pool: v.wrongs.length, off: off.has(v.key), ...serve(v, 4, Math.random) })) }
  }))
}

// ── Loại quy định + tỷ lệ câu trong một buổi ôn ──
export async function listCategories(_req: Request, res: Response) {
  const { data, error } = await db.from('hr_rule_categories').select('id, name, weight, daily_min, sort_order, is_active').order('sort_order').order('id')
  if (error) return fail(res, error)
  return ok(res, data ?? [])
}
export async function saveCategories(req: Request, res: Response) {
  const items = (req.body as { items: { id?: string; name: string; weight: number; daily_min?: number; is_active: boolean }[] }).items
  const names = items.map(i => i.name.toLowerCase())
  if (new Set(names).size !== names.length) return fail(res, 400, 'VALIDATION', 'Có hai loại trùng tên')
  const now = new Date().toISOString()
  // Trang bản cũ không gửi daily_min ⇒ giữ số đang lưu, không đưa về 0
  const { data: cur, error: cErr } = await db.from('hr_rule_categories').select('id, daily_min')
  if (cErr) return fail(res, cErr)
  const minOf = new Map((cur ?? []).map(x => [x.id, x.daily_min]))
  const { error } = await db.from('hr_rule_categories').upsert(items.map((i, k) => ({
    id: i.id || randomUUID(), name: i.name, weight: i.weight, daily_min: i.daily_min ?? minOf.get(i.id ?? '') ?? 0, is_active: i.is_active, sort_order: k + 1, updated_by_name: resolveActorName(req), updated_at: now,
  })), { onConflict: 'id' })
  if (error) return fail(res, error)
  return listCategories(req, res)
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
type QRow = Fact & { rule_id: string; sort_order: number }
/** Khung quy trình của một quy định, ý xếp đúng thứ tự người quản lý khai. */
const boardOfRule = (r: { id: string; body: string } | undefined, qs: QRow[], focus?: { id: string; variant: string }) =>
  (r ? boardOf(qs.filter(q => q.rule_id === r.id).sort((a, b) => a.sort_order - b.sort_order), r.body, focus) : [])
/** Một câu đã phát, nguyên văn: đây là thứ nhân viên nhìn thấy và là căn cứ khi đối chiếu đánh giá. `hash` = nội dung ý lúc phát. */
type Item = { question_id: string; rule_id: string; variant: string; hash: string; question: string; options: string[]; correct_index: number; rule_title: string; rule_version: number
  /** true = quy định chung cả kho, false = riêng theo chức danh / vị trí. */ common?: boolean
  /** Đáp án nhân viên đã chọn. Có giá trị = đã chấm, đã thấy đáp án, không đổi được nữa. */ choice?: number }
type StateRow = QuizState & { recent: string[] }

async function quizSetup(c: Ctx) {
  const rs = rulesetFor(await loadRulesets(), c.workDate.slice(0, 7))
  const rules = (await activeRules()).filter(r => appliesForQuiz(r, c))
  const ruleById = new Map(rules.map(r => [r.id, r]))
  const qs = await rowsIn<QRow>([...ruleById.keys()], chunk =>
    db.from('hr_rule_questions').select('id, rule_id, kind, data, question, options, correct_index, sort_order').eq('is_active', true).in('rule_id', chunk).order('id'))
  return { rs, ruleById, qs }
}

const statesOf = (empId: string, qids: string[]) => rowsIn<StateRow>(qids, chunk =>
  db.from('hr_quiz_state').select('question_id, streak, next_due, priority, recent, last_at').eq('employee_id', empId).in('question_id', chunk).order('question_id'))
const stateMap = async (empId: string, qids: string[]) => new Map((await statesOf(empId, qids)).map(s => [s.question_id, s]))

const DAY_SELECT = 'items, answers, asked, correct, completed_at, updated_at'
const dayOf = (c: Ctx) => db.from('hr_quiz_days').select(DAY_SELECT).eq('employee_id', c.me.id).eq('work_date', c.workDate).maybeSingle()
const itemsOf = (x: unknown): Item[] => (Array.isArray(x) ? x as Item[] : [])
const answered = (i: Item): i is Item & { choice: number } => i.choice !== undefined

/** Câu gửi cho nhân viên. Đáp án đúng chỉ đi kèm câu ĐÃ trả lời. */
const viewOf = (i: Item) => ({
  id: i.question_id, rule_id: i.rule_id, question: i.question, options: i.options, rule_title: i.rule_title, common: i.common,
  ...(answered(i) ? { choice: i.choice, correct_index: i.correct_index } : {}),
})

/** Mọi câu đã trả lời ⇒ chốt bài: ghi kết quả, lịch ôn từng ý. Gọi lại nhiều lần vô hại (hr_quiz_submit chỉ nhận lần đầu). */
async function finishDay(c: Ctx, params: KpiParams, items: (Item & { choice: number })[]) {
  const prev = await stateMap(c.me.id, items.map(i => i.question_id))
  const results = items.map(i => ({ question_id: i.question_id, choice: i.choice, correct_index: i.correct_index, correct: i.choice === i.correct_index }))
  const states = results.map((r, k) => ({
    ...nextQuizState(params, prev.get(r.question_id) ?? null, r.question_id, r.correct, c.workDate),
    recent: pushRecent(prev.get(r.question_id)?.recent ?? [], items[k].variant),
  }))
  const correct = results.filter(r => r.correct).length
  const { error } = await db.rpc('hr_quiz_submit', {
    p_emp: c.me.id, p_day: c.workDate, p_wh: c.me.warehouse_id as string, p_qids: results.map(r => r.question_id),
    // streak = chuỗi đúng SAU câu này: căn cứ tính độ thuộc của tháng, không phụ thuộc lịch ôn về sau
    p_answers: results.map((r, k) => ({ ...r, streak: states[k].streak })), p_correct: correct, p_states: states,
  })
  if (error) throw error
  return { asked: results.length, correct }
}

/** Kết quả ôn tháng này của một người, hiện cho chính họ sau khi ôn xong. */
async function myQuizMonth(empId: string, day: string) {
  const rs = rulesetFor(await loadRulesets(), day.slice(0, 7))
  if (!rs) return null
  const s = (await quizStatsOf([empId], `${day.slice(0, 7)}-01`, day, rs.params)).get(empId)
  return s ? { ...quizScoreOf(rs.params, s), min_facts: rs.params.quiz.score.min_facts } : null
}

export async function quizToday(req: Request, res: Response) {
  const c = await contextOf(req)
  if (!c || !c.enabled) return ok(res, { enabled: false })
  const { data: day, error } = await dayOf(c)
  if (error) return fail(res, error)
  // Ôn xong ⇒ trả lại cả bài để xem lại. Bài nộp trước 23/12 chưa có `choice` trong câu: lấy từ answers
  const done = async (d: { completed_at: string | null; asked: number; correct: number; items: unknown; answers: unknown }) => {
    const chose = new Map((Array.isArray(d.answers) ? d.answers as { question_id: string; choice: number }[] : []).map(a => [a.question_id, a.choice]))
    return ok(res, { enabled: true, work_date: c.workDate, completed_at: d.completed_at, asked: d.asked, correct: d.correct,
      questions: itemsOf(d.items).map(i => viewOf({ ...i, choice: i.choice ?? chose.get(i.question_id) })), month: await myQuizMonth(c.me.id, c.workDate) })
  }
  if (day?.completed_at) return done(day)

  const { rs, ruleById, qs } = await quizSetup(c)
  const qById = new Map(qs.map(q => [q.id, q]))
  const optionCount = rs?.params.quiz.options ?? 4
  const make = (q: QRow, recent: string[]): Item | null => {
    const v = chooseVariant(variantsOf(q), recent, Math.random)
    const rule = ruleById.get(q.rule_id)
    return v && rule ? { question_id: q.id, rule_id: q.rule_id, variant: v.key, hash: factHash(q), rule_title: rule.title, rule_version: rule.version, common: !rule.job_title_ids.length && !rule.skill_ids.length, ...serve(v, optionCount, Math.random) } : null
  }
  // Đã phát hôm nay (mở lại / máy thứ hai) ⇒ giữ đúng bộ câu, đúng thứ tự đáp án. Ý vừa bị sửa ⇒ chỉ câu đó phát lại; ý vừa bị gỡ ⇒ bỏ câu.
  // Câu đã trả lời thì giữ nguyên: đó là kết quả của nhân viên.
  const old = itemsOf(day?.items)
  const fresh = (i: Item) => { if (answered(i)) return true; const q = qById.get(i.question_id); return !!q && factHash(q) === i.hash }
  let items = old
  if (!old.length || old.some(i => !fresh(i))) {
    const usable = qs.filter(q => variantsOf(q).length > 0)
    const states = await stateMap(c.me.id, usable.map(q => q.id))
    items = old.map(i => { const q = qById.get(i.question_id); return fresh(i) ? i : !q ? null : make(q, states.get(q.id)?.recent ?? []) }).filter((i): i is Item => !!i)
    if (!items.length) {
      const { data: cats, error: cErr } = await db.from('hr_rule_categories').select('id, weight, daily_min').eq('is_active', true).order('sort_order')
      if (cErr) return fail(res, cErr)
      const ids = pickQuestions(usable.map(q => ({ id: q.id, ruleId: q.rule_id, categoryId: ruleById.get(q.rule_id)?.category_id, ruleUpdatedAt: ruleById.get(q.rule_id)?.updated_at ?? '' })),
        states, c.workDate, rs?.params.quiz.per_shift ?? 3, {
          fill: rs?.params.quiz.always_fill ?? true, weights: new Map((cats ?? []).map(x => [x.id, x.weight])),
          dailyMin: new Map((cats ?? []).filter(x => x.daily_min > 0).map(x => [x.id, x.daily_min])),
          tie: id => createHash('sha1').update(c.me.id + id).digest('hex'),
        })
      items = shuffled(ids.map(id => make(qById.get(id) as QRow, states.get(id)?.recent ?? [])).filter((i): i is Item => !!i), Math.random)
    }
    // C9: không có câu nào ⇒ không tạo dòng ngày (chấm công để trống, không tính "Chưa ôn")
    if (!items.length) return ok(res, { enabled: true, work_date: c.workDate, completed_at: null, questions: [] })
    const now = new Date().toISOString()
    const { error: iErr } = await db.from('hr_quiz_days').upsert({
      id: randomUUID(), employee_id: c.me.id, work_date: c.workDate, warehouse_id: c.me.warehouse_id, question_ids: items.map(i => i.question_id), items, updated_at: now,
    }, { onConflict: 'employee_id,work_date', ignoreDuplicates: true })
    if (iErr) return fail(res, iErr)
    if (day) {
      const { error: uErr } = await db.from('hr_quiz_days').update({ items, question_ids: items.map(i => i.question_id), updated_at: now })
        // Máy khác vừa trả lời một câu ⇒ dòng đã đổi ⇒ không ghi đè; đọc lại ở dưới
        .eq('employee_id', c.me.id).eq('work_date', c.workDate).is('completed_at', null).eq('updated_at', day.updated_at)
      if (uErr) return fail(res, uErr)
    }
    // Đọc lại: hai máy cùng mở lần đầu thì chỉ một bộ câu được giữ, máy kia phải hiện đúng bộ đó (đáp án chấm theo bộ đã lưu)
    const { data: saved, error: sErr } = await dayOf(c)
    if (sErr) return fail(res, sErr)
    if (saved?.completed_at) return done(saved)
    items = itemsOf(saved?.items)
  }
  // Trả lời hết rồi mà chưa chốt (mất mạng đúng lúc câu cuối, hoặc câu còn lại vừa bị gỡ) ⇒ chốt luôn
  if (rs && items.length && items.every(answered)) {
    await finishDay(c, rs.params, items)
    const { data: d, error: dErr } = await dayOf(c)
    if (dErr) return fail(res, dErr)
    if (d?.completed_at) return done(d)
  }
  return ok(res, {
    enabled: true, work_date: c.workDate, completed_at: null,
    questions: items.map(i => (answered(i) ? { ...viewOf(i), ...revealOf(i, ruleById.get(i.rule_id), qById.get(i.question_id), qs) } : viewOf(i))),
  })
}

/** C3: phần giải thích sau khi trả lời — toàn văn quy định + clip. */
const revealOf = (i: Item, rule: Rule | undefined, q: QRow | undefined, qs: QRow[]) => ({
  board: boardOfRule(rule, qs, { id: i.question_id, variant: i.variant }),
  rule_body: rule?.body ?? '', clip: q ? clipOf(q, i.variant) : null, why: q ? whyOf(q, i) : [], clip_url: rule?.clip_url ?? null, clip_scene: rule?.clip_scene ?? null,
})

/** Trả lời MỘT câu: chấm ngay, khoá lựa chọn, trả đáp án + giải thích. Câu cuối ⇒ chốt bài trong cùng lời gọi. */
export async function quizAnswer(req: Request, res: Response) {
  const c = await contextOf(req)
  if (!c || !c.enabled) return fail(res, 409, 'KPI_DISABLED', 'Kho của bạn chưa bật Quy định & KPI')
  const { question_id, choice } = req.body as { question_id: string; choice: number }
  const { rs, ruleById, qs } = await quizSetup(c)
  if (!rs) return fail(res, 409, 'KPI_NO_RULESET', 'Chưa có bộ luật cho tháng này')
  const { data: day, error } = await dayOf(c)
  if (error) return fail(res, error)
  if (day?.completed_at) return fail(res, 409, 'QUIZ_DONE', 'Hôm nay bạn đã ôn xong')
  // Chấm theo đúng câu đã phát (thứ tự đáp án của từng người khác nhau), không theo thứ tự trong quy định
  const item = itemsOf(day?.items).find(i => i.question_id === question_id)
  if (!item) return fail(res, 409, 'QUIZ_STALE', 'Bài ôn vừa thay đổi, đã tải lại câu mới')
  if (choice >= item.options.length) return fail(res, 400, 'VALIDATION', 'Đáp án không có trong câu này')
  const q = qs.find(x => x.id === question_id)
  if (!answered(item) && (!q || factHash(q) !== item.hash)) return fail(res, 409, 'QUIZ_STALE', 'Quy định vừa được sửa, đã tải lại câu mới')
  const { data: saved, error: aErr } = await db.rpc('hr_quiz_answer', { p_emp: c.me.id, p_day: c.workDate, p_qid: question_id, p_hash: item.hash, p_choice: choice })
  if (aErr) return fail(res, aErr)
  const items = itemsOf(saved)
  const mine = items.find(i => i.question_id === question_id)
  if (!mine || !answered(mine)) return fail(res, 409, 'QUIZ_STALE', 'Quy định vừa được sửa, đã tải lại câu mới')
  const result = items.every(answered) ? await finishDay(c, rs.params, items) : null
  return ok(res, { question: { ...viewOf(mine), ...revealOf(mine, ruleById.get(mine.rule_id), q, qs) }, result })
}

/** Luyện thêm sau khi đã ôn xong bài trong ngày: bộ câu ngẫu nhiên mới mỗi lần, máy tự chấm. KHÔNG ghi gì (điểm, độ thuộc, lịch ôn giữ nguyên)
 *  nên gửi kèm đáp án. Chưa xong bài chính thì không cho, để không xem trước đáp án. */
export async function quizPractice(req: Request, res: Response) {
  const c = await contextOf(req)
  if (!c || !c.enabled) return fail(res, 409, 'KPI_DISABLED', 'Kho của bạn chưa bật Quy định & KPI')
  const { data: day, error } = await dayOf(c)
  if (error) return fail(res, error)
  if (!day?.completed_at) return fail(res, 409, 'QUIZ_NOT_DONE', 'Làm xong bài ôn hôm nay rồi mới luyện thêm được')
  const { rs, ruleById, qs } = await quizSetup(c)
  const n = rs?.params.quiz.per_shift ?? 3
  const pool = shuffled(qs.filter(q => variantsOf(q).length > 0), Math.random)
  // Mỗi quy định một câu trước, thiếu mới lấy câu thứ hai của cùng quy định
  const seen = new Set<string>()
  const firsts = pool.filter(q => !seen.has(q.rule_id) && !!seen.add(q.rule_id))
  const picked = [...firsts, ...pool.filter(q => !firsts.includes(q))].slice(0, n)
  return ok(res, { questions: picked.flatMap(q => {
    const v = chooseVariant(variantsOf(q), [], Math.random), rule = ruleById.get(q.rule_id)
    if (!v || !rule) return []
    const i: Item = { question_id: q.id, rule_id: q.rule_id, variant: v.key, hash: '', rule_title: rule.title, rule_version: rule.version, common: !rule.job_title_ids.length && !rule.skill_ids.length, ...serve(v, rs?.params.quiz.options ?? 4, Math.random) }
    return [{ ...viewOf(i), correct_index: i.correct_index, ...revealOf(i, rule, q, qs) }]
  }) })
}

export const quizOldPage = (_req: Request, res: Response) => fail(res, 409, 'APP_OUTDATED', 'App vừa có bản mới, bài ôn làm từng câu. Tải lại trang rồi làm lại, câu hỏi hôm nay vẫn giữ nguyên')

/** C12: tỉ lệ ôn theo người, theo vị trí; các câu hay sai nhất. */
export async function quizReport(req: Request, res: Response) {
  const q = req.query as { warehouse_id: string; from: string; to: string }
  const sc = scopeWarehouseIdsOf(req)
  if (sc !== null && !sc.includes(q.warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  const days = await fetchAllRowsParallel(() => db.from('hr_quiz_days').select('employee_id, work_date, asked, correct, completed_at, answers')
    .eq('warehouse_id', q.warehouse_id).gte('work_date', q.from).lte('work_date', q.to).order('id')) as
    { employee_id: string; work_date: string; asked: number; correct: number; completed_at: string | null; answers: unknown }[]
  // Người chưa mở bài ôn lần nào không có dòng ngày: vẫn phải có tên trong báo cáo
  const staff = await fetchAllRowsParallel(() => db.from('Employee').select('id').eq('warehouse_id', q.warehouse_id).eq('is_active', true).is('deleted_at', null).order('id')) as { id: string }[]
  const expected = await quizApplicable(staff.map(e => e.id))
  const empIds = [...new Set([...days.map(d => d.employee_id), ...expected])]
  const emps = new Map<string, { name: string; employee_code: string | null; job_title_id: string | null }>()
  for (const e of await rowsIn<{ id: string; name: string; employee_code: string | null; job_title_id: string | null }>(empIds, chunk =>
    db.from('Employee').select('id, name, employee_code, job_title_id').in('id', chunk).order('id'))) emps.set(e.id, e)
  const byEmp = new Map<string, { served: number; done: number; asked: number; correct: number }>()
  for (const id of expected) byEmp.set(id, { served: 0, done: 0, asked: 0, correct: 0 })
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
  const rs = rulesetFor(await loadRulesets(), q.to.slice(0, 7))
  const stats = rs ? await quizStatsOf(empIds, q.from, q.to, rs.params) : new Map<string, QuizStats>()
  const scoreOf = (id: string) => { const s = stats.get(id); return rs && s ? quizScoreOf(rs.params, s) : null }
  const qIds = [...byQ.keys()]
  const qText = new Map<string, { question: string; rule_id: string }>()
  for (const x of await rowsIn<{ id: string; question: string; rule_id: string }>(qIds, chunk =>
    db.from('hr_rule_questions').select('id, question, rule_id').in('id', chunk).order('id'))) qText.set(x.id, x)
  return ok(res, {
    people: [...byEmp].map(([id, x]) => ({ employee_id: id, ...emps.get(id), ...x, score: scoreOf(id) }))
      .sort((a, b) => (a.score?.diligence ?? (a.served ? 100 : -1)) - (b.score?.diligence ?? (b.served ? 100 : -1)) || (a.name ?? '').localeCompare(b.name ?? '', 'vi')),
    targets: rs?.params.quiz.score ?? null,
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
  const [days, applicable] = await Promise.all([
    rowsIn<Day>(empIds, chunk => {
      let x = db.from('hr_quiz_days').select('employee_id, work_date, asked, correct, completed_at').in('employee_id', chunk)
      if (from) x = x.gte('work_date', from)
      if (to) x = x.lte('work_date', to)
      return x.order('id')
    }),
    quizApplicable(empIds),
  ])
  return { days, applicable }
}

/** Trong các người này, ai có ít nhất một câu ôn (kho đã bật module + quy định đang phát áp cho họ). */
async function quizApplicable(empIds: string[]): Promise<string[]> {
  const emps = await rowsIn<Me>(empIds, chunk => db.from('Employee').select('id, name, warehouse_id, job_title_id').in('id', chunk).order('id'))
  const whIds = [...new Set(emps.map(e => e.warehouse_id).filter((w): w is string => !!w))]
  if (!whIds.length) return []
  const wh = await rowsIn<{ id: string }>(whIds, chunk => db.from('Warehouse').select('id').in('id', chunk).eq('kpi_enabled', true).order('id'))
  const enabled = new Set(wh.map(w => w.id))
  if (!enabled.size) return []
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
  return cand.filter(e => quizRules.some(r => appliesTo(r, { me: e, enabled: true, skills: skillOf.get(e.id) ?? new Set(), todaySkill: null, workDate: '' }))).map(e => e.id)
}
