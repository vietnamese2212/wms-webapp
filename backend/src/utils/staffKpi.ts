// ── KPI NHÂN VIÊN — KHUNG TÍNH ĐIỂM (19/12/2026) ───────────────────────────────────────────────────────────────────────
//
// User 19/12: "config dễ dàng khi kpi thay đổi, chỉ hard code cái khung thôi". File này là KHUNG — cách các phần cộng trừ với nhau;
// MỌI con số đến từ `KpiParams` (bảng `kpi_rulesets`, sửa trong app) và bảng tiêu chí / nhóm (cũng là cấu hình):
//
//   Điểm tháng = Σ nhóm tiêu chí [điểm nhóm − Σ (% mức lỗi × điểm nhóm)]       (điểm nhóm = trọng số / Σ trọng số × phần Tuân thủ;
//                + KPI nhóm (Đạt: team_points, không: 0)                          phần Tuân thủ = 100, hoặc 100 − team_points nếu
//                + thưởng (nếu đủ điều kiện) + khen × số lần (tối đa / tháng)     chức danh thuộc một nhóm). Điểm nhóm ĐƯỢC ÂM.
//                + điểm ôn quy định (chỉ khi `quiz.score.count` bật và đạt cả hai mốc)
//   Điểm kỳ (quý / năm) = trung bình các tháng có điểm − khoản trừ theo mức (từng lần hoặc theo bậc) + bù khen (một lần, không quá khoản trừ)
//   Xếp loại = bậc đầu tiên trong `rating` mà điểm kỳ vượt mốc.
//
// Bảng tình huống user duyệt (A–H): https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc · test: tests/unit/staffKpi.test.ts (mỗi dòng F/D/E là
// một phép kiểm) · luật 2026 tái tạo đúng 401/402 điểm tháng và 40/40 điểm năm của file Excel (scratch kiểm 18/12).
import { z } from 'zod'

// ── CẤU HÌNH ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const zCode = z.string().trim().regex(/^[A-Z0-9_]{1,20}$/, 'mã chỉ gồm chữ in hoa, số, gạch dưới')
const zLevel = z.object({
  code: zCode,
  name: z.string().trim().min(1).max(40),
  pct: z.number().finite().min(0).max(1000),
  needs_approval: z.boolean(),
})
export const zKpiParams = z.object({
  levels: z.array(zLevel).min(1).max(10),
  escalation: z.object({
    intentional_steps: z.number().int().min(0).max(5),
    repeat_window_days: z.number().int().min(0).max(3650),
    repeat_steps: z.number().int().min(0).max(5),
  }),
  commend: z.object({
    points: z.number().finite().min(0).max(100),
    max_per_month: z.number().int().min(0).max(99),
    needs_approval: z.boolean(),
    reasons: z.array(z.string().trim().min(1).max(200)).max(50),
  }),
  team_points: z.number().finite().min(0).max(100),
  bonus: z.object({
    mode: z.enum(['flat', 'criteria']),
    flat_points: z.number().finite().min(0).max(100),
    points_each: z.number().finite().min(0).max(100),
    max_points: z.number().finite().min(0).max(100),
    criteria: z.array(z.object({ code: zCode, name: z.string().trim().min(1).max(60) })).max(20),
    requires_no_violation: z.boolean(),
    requires_team_met: z.boolean(),
    allow_with_commend: z.boolean(),
  }),
  period: z.object({
    deduction_mode: z.enum(['per_occurrence', 'tiers']),
    per_occurrence: z.record(z.string(), z.number().finite().min(0).max(100)),
    tiers: z.array(z.object({ requires: z.array(zCode).min(1).max(10), amount: z.number().finite().min(0).max(100) })).max(10),
    commend_offset: z.number().finite().min(0).max(100),
  }),
  rating: z.array(z.object({ grade: z.number().int().min(1).max(10), min: z.number().finite(), inclusive: z.boolean() })).min(1).max(10),
  official_period: z.enum(['year', 'quarter']),
  feedback_days: z.number().int().min(0).max(60),
  quiz: z.object({
    per_shift: z.number().int().min(1).max(10),
    wrong_retry_days: z.number().int().min(0).max(60),
    spacing_days: z.array(z.number().int().min(1).max(365)).min(1).max(10),
    priority_correct_needed: z.number().int().min(1).max(10),
    // 23/12: thêm sau ⇒ có mặc định, bộ luật lưu trước đó vẫn đọc được
    options: z.number().int().min(2).max(6).default(4),        // số đáp án mỗi câu, đáp án sai rút từ kho của ý
    always_fill: z.boolean().default(true),                    // hết câu tới hạn thì ôn sớm câu gần hạn nhất, ngày nào cũng có bài
    // Đánh giá kết quả ôn. count=false ⇒ chỉ ghi nhận, điểm tháng không đổi. Chỉ CỘNG khi đạt cả hai mốc, không trừ theo từng câu sai
    score: z.object({
      count: z.boolean(),
      points: z.number().finite().min(0).max(100),
      min_diligence: z.number().finite().min(0).max(100),      // % ngày đi làm có ôn
      min_mastery: z.number().finite().min(0).max(100),        // % ý đã thuộc
      streak: z.number().int().min(1).max(5),                  // đúng liên tiếp mấy lần thì tính là thuộc
      min_facts: z.number().int().min(1).max(200),             // hỏi đủ chừng này ý mới kết luận độ thuộc
    }).default({ count: false, points: 2, min_diligence: 80, min_mastery: 70, streak: 2, min_facts: 5 }),
  }),
}).superRefine((p, ctx) => {
  const codes = new Set<string>()
  for (const l of p.levels) {
    if (codes.has(l.code)) ctx.addIssue({ code: 'custom', path: ['levels'], message: `mã mức trùng: ${l.code}` })
    codes.add(l.code)
  }
  for (const k of Object.keys(p.period.per_occurrence)) {
    if (!codes.has(k)) ctx.addIssue({ code: 'custom', path: ['period', 'per_occurrence'], message: `mã mức không có: ${k}` })
  }
  for (const t of p.period.tiers) for (const k of t.requires) {
    if (!codes.has(k)) ctx.addIssue({ code: 'custom', path: ['period', 'tiers'], message: `mã mức không có: ${k}` })
  }
  const bc = new Set<string>()
  for (const c of p.bonus.criteria) {
    if (bc.has(c.code)) ctx.addIssue({ code: 'custom', path: ['bonus', 'criteria'], message: `mã tiêu chí thưởng trùng: ${c.code}` })
    bc.add(c.code)
  }
})
export type KpiParams = z.infer<typeof zKpiParams>
export type KpiLevel = KpiParams['levels'][number]

export const levelOf = (p: KpiParams, code: string | null | undefined): KpiLevel | null =>
  p.levels.find(l => l.code === code) ?? null

// ── MỨC GỢI Ý (D2–D5) ─────────────────────────────────────────────────────────────────────────────────────────────────
/** Mức gợi ý = mức vô ý khai sẵn của tiêu chí, + bậc cố ý, + bậc tái phạm × số lần đã có trong cửa sổ; tối đa là mức nặng nhất.
 *  `priorCount` = số lỗi (chờ duyệt hoặc đã duyệt) cùng người, cùng tiêu chí, trong `repeat_window_days` trước ngày sự việc. */
export function suggestLevel(p: KpiParams, defaultLevel: string, intentional: boolean, priorCount: number): { code: string; repeatIndex: number; steps: number } {
  const base = Math.max(0, p.levels.findIndex(l => l.code === defaultLevel))
  const repeatOn = p.escalation.repeat_window_days > 0
  const prior = repeatOn ? Math.max(0, Math.floor(priorCount)) : 0
  const steps = (intentional ? p.escalation.intentional_steps : 0) + prior * p.escalation.repeat_steps
  const idx = Math.min(p.levels.length - 1, base + steps)
  return { code: p.levels[idx].code, repeatIndex: prior + 1, steps }
}

/** Mốc bắt đầu cửa sổ tái phạm (ngày VN 'YYYY-MM-DD'), hoặc null nếu tắt tái phạm. */
export function repeatWindowStart(p: KpiParams, eventDay: string): string | null {
  if (p.escalation.repeat_window_days <= 0) return null
  const t = Date.parse(`${eventDay}T00:00:00Z`) - p.escalation.repeat_window_days * 86_400_000
  return new Date(t).toISOString().slice(0, 10)
}

// ── KPI NHÓM (E2–E3) ──────────────────────────────────────────────────────────────────────────────────────────────────
export type TeamMetric = { id: string; op: 'le' | 'lt' | 'ge' | 'gt'; threshold: number }
/** Đạt khi MỌI chỉ tiêu có số và thoả mốc. Thiếu số của một chỉ tiêu = chưa đủ để kết luận ⇒ trả null. */
export function teamMet(metrics: TeamMetric[], values: Record<string, unknown>): boolean | null {
  if (!metrics.length) return null
  let all = true
  for (const m of metrics) {
    const raw = values[m.id]
    const v = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
    if (!Number.isFinite(v)) return null
    const ok = m.op === 'le' ? v <= m.threshold : m.op === 'lt' ? v < m.threshold : m.op === 'ge' ? v >= m.threshold : v > m.threshold
    if (!ok) all = false
  }
  return all
}

// ── THƯỞNG ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type BonusItem = { code: string; example: string }
/** Điểm thưởng từ phần đã chấm: kiểu "criteria" = số tiêu chí có ví dụ × điểm mỗi tiêu chí (tối đa max); kiểu "flat" = có chấm là flat_points. */
export function bonusPointsOf(p: KpiParams, items: BonusItem[]): number {
  const valid = items.filter(i => i.example.trim().length > 0 && (p.bonus.mode === 'flat' || p.bonus.criteria.some(c => c.code === i.code)))
  if (p.bonus.mode === 'flat') return valid.length ? p.bonus.flat_points : 0
  const uniq = new Set(valid.map(i => i.code))
  return round4(Math.min(p.bonus.max_points, uniq.size * p.bonus.points_each))
}

// ── ĐIỂM THÁNG ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type KpiGroup = { id: string; name: string; weight: number }
export type MonthEvent = { kind: 'violation' | 'commend'; group_id: string | null; group_name: string | null; level_code: string | null; status: 'pending' | 'approved' | 'rejected' }
export type MonthInput = {
  params: KpiParams
  groups: KpiGroup[]
  teamMember: boolean
  /** null = chưa nhập kết quả nhóm: tạm tính coi như Đạt, cờ `team.pending` */
  teamMet: boolean | null
  events: MonthEvent[]
  bonusPoints: number
  /** Số liệu ôn của tháng; vắng = không đọc (bản cũ) ⇒ không có phần ôn trong bảng điểm */
  quiz?: QuizStats | null
}
export type MonthBreakdown = {
  base: number
  groups: { id: string; name: string; points: number; deducted: number; score: number }[]
  team: { member: boolean; met: boolean | null; pending: boolean; points: number }
  violations: number
  pendingEvents: number
  levelCounts: Record<string, number>
  commends: number
  commendPoints: number
  bonus: { scored: number; applied: number; reason: 'ok' | 'none' | 'violation' | 'team' | 'commend' }
  quiz?: QuizScore
  total: number
}

// ── KẾT QUẢ ÔN CỦA THÁNG ─────────────────────────────────────────────────────────────────────────────────────────────
/** Số đếm từ RPC hr_quiz_scores. */
export type QuizStats = { work_days: number; done_days: number; tested: number; mastered: number }
export type QuizScore = QuizStats & { diligence: number | null; mastery: number | null; points: number; reason: 'record' | 'no_data' | 'below' | 'ok' }
/** Chuyên cần, độ thuộc (%) và điểm cộng. Chưa đủ dữ liệu để kết luận thì null, không coi là 0%. */
export function quizScoreOf(p: KpiParams, s: QuizStats): QuizScore {
  const c = p.quiz.score
  const diligence = s.work_days > 0 ? s.done_days * 100 / s.work_days : null
  const mastery = s.tested >= c.min_facts ? s.mastered * 100 / s.tested : null
  const reason: QuizScore['reason'] = !c.count ? 'record' : diligence === null || mastery === null ? 'no_data'
    : diligence >= c.min_diligence && mastery >= c.min_mastery ? 'ok' : 'below'
  return { ...s, diligence: diligence === null ? null : round4(diligence), mastery: mastery === null ? null : round4(mastery), points: reason === 'ok' ? c.points : 0, reason }
}

export const round4 = (n: number): number => Math.round(n * 10_000) / 10_000
/** Điểm kỳ giữ 6 chữ số: trung bình 11 tháng ra số lẻ vô hạn (100,1818…); làm tròn 4 chữ số có thể đẩy điểm qua mốc xếp loại. */
export const round6 = (n: number): number => Math.round(n * 1_000_000) / 1_000_000

export function monthScore(inp: MonthInput): MonthBreakdown {
  const { params: p } = inp
  const base = inp.teamMember ? 100 - p.team_points : 100
  const sumW = inp.groups.reduce((a, g) => a + g.weight, 0) || 1
  // Tính bằng số ĐỦ, chỉ làm tròn số hiển thị: làm tròn từng nhóm rồi cộng ⇒ trọng số 0,2/0,3/0,3/0,1 không lỗi ra 99,9999 thay vì 100
  // (22/12, đóng vai vận hành) — lệch ở mốc xếp loại là rơi bậc. exact[i] song song với groups[i].
  const exact = inp.groups.map(g => ({ points: g.weight / sumW * base, deducted: 0 }))
  const groups = inp.groups.map((g, i) => ({ id: g.id, name: g.name, points: round4(exact[i].points), deducted: 0, score: 0 }))
  const exactOf = new Map(groups.map((g, i) => [g, exact[i]]))
  const byId = new Map(groups.map(g => [g.id, g]))
  const byName = new Map(groups.map(g => [g.name.trim().toLowerCase(), g]))
  // Lỗi ghi theo nhóm không còn trong bộ hiện tại (đổi chức danh giữa tháng — A8): khớp theo tên, không khớp thì vào nhóm trọng số lớn nhất
  const heaviest = [...groups].sort((a, b) => b.points - a.points)[0]

  const counted = inp.events.filter(e => e.status === 'approved')
  const levelCounts: Record<string, number> = {}
  let violations = 0
  let commends = 0
  for (const e of counted) {
    if (e.kind === 'commend') { commends++; continue }
    const lv = levelOf(p, e.level_code)
    if (!lv) continue
    violations++
    levelCounts[lv.code] = (levelCounts[lv.code] ?? 0) + 1
    const g = (e.group_id && byId.get(e.group_id)) || (e.group_name && byName.get(e.group_name.trim().toLowerCase())) || heaviest
    const x = g && exactOf.get(g)
    if (g && x) { x.deducted += lv.pct / 100 * x.points; g.deducted = round4(x.deducted) }
  }
  for (const g of groups) { const x = exactOf.get(g)!; g.score = round4(x.points - x.deducted) }

  const pending = inp.teamMember && inp.teamMet === null
  const met = inp.teamMember ? (inp.teamMet ?? true) : null
  const teamPts = inp.teamMember && met ? p.team_points : 0

  const commendPoints = round4(Math.min(commends, p.commend.max_per_month) * p.commend.points)
  let reason: MonthBreakdown['bonus']['reason'] = 'ok'
  if (inp.bonusPoints <= 0) reason = 'none'
  else if (p.bonus.requires_no_violation && violations > 0) reason = 'violation'
  else if (p.bonus.requires_team_met && inp.teamMember && met === false) reason = 'team'
  else if (!p.bonus.allow_with_commend && commends > 0) reason = 'commend'
  const applied = reason === 'ok' ? inp.bonusPoints : 0

  const quiz = inp.quiz ? quizScoreOf(p, inp.quiz) : undefined
  const total = round4(exact.reduce((a, x) => a + x.points - x.deducted, 0) + teamPts + applied + commendPoints + (quiz?.points ?? 0))
  return {
    base, groups,
    team: { member: inp.teamMember, met, pending, points: teamPts },
    violations,
    pendingEvents: inp.events.filter(e => e.status === 'pending').length,
    levelCounts, commends, commendPoints,
    bonus: { scored: inp.bonusPoints, applied, reason },
    ...(quiz ? { quiz } : {}),
    total,
  }
}

// ── ĐIỂM KỲ VÀ XẾP LOẠI (F11–F17) ─────────────────────────────────────────────────────────────────────────────────────
export function gradeOf(p: KpiParams, score: number): number {
  const steps = [...p.rating].sort((a, b) => b.min - a.min)
  for (const s of steps) if (s.inclusive ? score >= s.min : score > s.min) return s.grade
  return Math.max(1, Math.min(...p.rating.map(r => r.grade)) - 1)   // dưới mốc thấp nhất = bậc kế dưới (mốc 2026: dưới 80 → 1)
}

export type PeriodResult = { months: number; avg: number; deduction: number; offset: number; score: number; grade: number }
/** `monthTotals`: điểm các tháng có điểm (tháng loại trừ không đưa vào); `levelCounts` / `commends`: lỗi đã duyệt / khen trong kỳ. */
export function periodScore(p: KpiParams, monthTotals: number[], levelCounts: Record<string, number>, commends: number): PeriodResult | null {
  if (!monthTotals.length) return null
  const avg = round6(monthTotals.reduce((a, b) => a + b, 0) / monthTotals.length)
  let deduction = 0
  if (p.period.deduction_mode === 'per_occurrence') {
    for (const [code, amount] of Object.entries(p.period.per_occurrence)) deduction += (levelCounts[code] ?? 0) * amount
  } else {
    const tier = p.period.tiers.find(t => t.requires.every(c => (levelCounts[c] ?? 0) > 0))
    deduction = tier ? tier.amount : 0
  }
  const offset = commends > 0 ? Math.min(p.period.commend_offset, deduction) : 0
  const score = round6(avg - deduction + offset)
  return { months: monthTotals.length, avg, deduction, offset, score, grade: gradeOf(p, score) }
}

// ── XẾP HẠNG TRONG VỊ TRÍ (F18) ──────────────────────────────────────────────────────────────────────────────────────
export type RankRow = { key: string; total: number; bonus: number; violations: number }
/** Điểm cao trước; bằng điểm thì thưởng cao hơn, rồi ít lỗi hơn. Bằng cả ba thì cùng hạng. */
export function rankRows(rows: RankRow[]): Map<string, number> {
  const sorted = [...rows].sort((a, b) => b.total - a.total || b.bonus - a.bonus || a.violations - b.violations)
  const out = new Map<string, number>()
  let prev: RankRow | null = null
  let rank = 0
  sorted.forEach((r, i) => {
    if (!prev || prev.total !== r.total || prev.bonus !== r.bonus || prev.violations !== r.violations) rank = i + 1
    out.set(r.key, rank)
    prev = r
  })
  return out
}

// ── KỲ ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const isMonth = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s)
export function monthsOfPeriod(year: number, quarter: number | null): string[] {
  const ms = quarter ? [1, 2, 3].map(i => (quarter - 1) * 3 + i) : Array.from({ length: 12 }, (_, i) => i + 1)
  return ms.map(m => `${year}-${String(m).padStart(2, '0')}`)
}
/** Bộ luật hiệu lực cho tháng: effective_from lớn nhất ≤ tháng. */
export function rulesetFor<T extends { effective_from: string }>(sets: T[], month: string): T | null {
  return [...sets].filter(s => s.effective_from <= month).sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1))[0] ?? null
}

// ── ÔN ĐẦU CA (C1–C7) ────────────────────────────────────────────────────────────────────────────────────────────────
export type QuizState = { question_id: string; streak: number; next_due: string; priority: boolean; last_at?: string | null }
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** Sau một câu trả lời: sai → hỏi lại sau `wrong_retry_days`; đúng → giãn theo `spacing_days`; câu ưu tiên (vừa bị ghi lỗi) hết ưu tiên khi đúng đủ số lần liên tiếp. */
export function nextQuizState(p: KpiParams, prev: QuizState | null, questionId: string, correct: boolean, today: string): QuizState {
  // Ôn sớm (buổi hết câu tới hạn nên lấy thêm) mà đúng ⇒ giữ nguyên lịch: trả lời dồn trong vài ngày không được tính là đã thuộc
  if (correct && prev && !prev.priority && today < prev.next_due) return { ...prev }
  if (!correct) return { question_id: questionId, streak: 0, next_due: addDays(today, p.quiz.wrong_retry_days), priority: prev?.priority ?? false }
  const streak = (prev?.streak ?? 0) + 1
  const gap = p.quiz.spacing_days[Math.min(streak - 1, p.quiz.spacing_days.length - 1)]
  const priority = (prev?.priority ?? false) && streak < p.quiz.priority_correct_needed
  return { question_id: questionId, streak, next_due: priority ? addDays(today, 1) : addDays(today, gap), priority }
}

export type QuizCand = { id: string; ruleUpdatedAt: string; ruleId?: string; categoryId?: string | null }
export type PickOpts = { fill?: boolean; weights?: Map<string, number>; dailyMin?: Map<string, number>; tie?: (id: string) => string }
/** Chọn câu cho buổi ôn: câu ưu tiên (vừa bị ghi lỗi) → câu chưa hỏi lần nào, của quy định mới / vừa sửa trước → câu tới hạn, hạn cũ trước
 *  → (`fill`) câu gần tới hạn nhất. Trong mỗi bậc: giữ tỷ lệ loại quy định (`weights`), mỗi quy định một câu trước đã. `dailyMin` = số câu tối thiểu mỗi buổi của một
 *  loại: giữ chỗ trước khi chia tỷ lệ, hết câu tới hạn thì lấy câu lâu chưa hỏi nhất. `tie` = thứ tự riêng
 *  của từng người khi ngang nhau (31 quy định nạp cùng ngày thì mỗi người vẫn gặp một thứ tự khác). */
export function pickQuestions(cands: QuizCand[], states: Map<string, QuizState>, today: string, n: number, o: PickOpts = {}): string[] {
  const tie = o.tie ?? (() => '')
  type C = QuizCand & { k: string; t: string }
  const pri: C[] = [], fresh: C[] = [], due: C[] = [], early: C[] = []
  for (const c of cands) {
    const s = states.get(c.id), t = tie(c.id)
    if (!s) fresh.push({ ...c, k: o.tie ? c.ruleUpdatedAt.slice(0, 10) : c.ruleUpdatedAt, t })
    else if (s.next_due > today) early.push({ ...c, k: s.next_due, t })
    else (s.priority ? pri : due).push({ ...c, k: s.next_due, t })
  }
  const asc = (a: C, b: C) => a.k.localeCompare(b.k) || a.t.localeCompare(b.t)
  pri.sort(asc); due.sort(asc); early.sort(asc)
  fresh.sort((a, b) => b.k.localeCompare(a.k) || a.t.localeCompare(b.t))
  const out = pri.slice(0, n)
  const ruleUsed = new Set(out.map(c => c.ruleId).filter(Boolean))
  const cat = (c: C) => c.categoryId ?? ''
  const take = (pool: C[]) => {
    const left = n - out.length
    if (left <= 0) return
    // Chia chỗ theo tỷ lệ cho các loại còn câu trong bậc này (phần dư lớn nhất)
    const cats = [...new Set(pool.map(cat))].filter(c => (o.weights?.get(c) ?? 0) > 0)
    const sum = cats.reduce((a, c) => a + (o.weights?.get(c) ?? 0), 0)
    const share = cats.map(c => ({ c, x: left * (o.weights?.get(c) ?? 0) / sum })).map(q => ({ ...q, n: Math.floor(q.x) }))
    let rest = left - share.reduce((a, q) => a + q.n, 0)
    for (const q of [...share].sort((a, b) => (b.x - b.n) - (a.x - a.n))) if (rest > 0 && sum > 0) { q.n++; rest-- }
    const quota = new Map(share.map(q => [q.c, q.n]))
    const pass = (byQuota: boolean, newRule: boolean) => {
      for (const c of pool) {
        if (out.length >= n) return
        if (out.includes(c) || (newRule && c.ruleId && ruleUsed.has(c.ruleId))) continue
        if (byQuota) { const k = quota.get(cat(c)) ?? 0; if (k <= 0) continue; quota.set(cat(c), k - 1) }
        out.push(c); if (c.ruleId) ruleUsed.add(c.ruleId)
      }
    }
    if (sum > 0) { pass(true, true); pass(true, false) }
    pass(false, true); pass(false, false)
  }
  for (const [c, min] of o.dailyMin ?? []) {
    let need = min - out.filter(x => cat(x) === c).length
    const old = [...early].sort((a, b) => (states.get(a.id)?.last_at ?? '').localeCompare(states.get(b.id)?.last_at ?? '') || asc(a, b))
    const pool = [...fresh, ...due, ...old].filter(x => cat(x) === c)
    for (const newRule of [true, false]) for (const x of pool) {
      if (need <= 0 || out.length >= n) break
      if (out.includes(x) || (newRule && x.ruleId && ruleUsed.has(x.ruleId))) continue
      out.push(x); need--; if (x.ruleId) ruleUsed.add(x.ruleId)
    }
  }
  take([...fresh, ...due])
  if (o.fill) take(early)
  return out.map(c => c.id)
}
