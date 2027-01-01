// KPI nhân viên + Quy định & ôn đầu ca (19/12/2026) — gọi /api/hr/kpi/*, /api/hr/rules*, /api/hr/quiz*.
// Luật: docs/modules/staff_kpi.md · docs/modules/hr_rules.md. Realtime: TABLE_QUERY_MAP (api/realtimeEvents.ts) theo các khoá dưới.
import { useMutation, useQuery, useQueryClient, keepPreviousData, type QueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import type { ClipCard } from '@/components/hr/RuleClip'
import type { BoardSection } from '@/components/hr/RuleBoard'
import { TODAY } from '@/utils/kpiPeriods'

// ── Kiểu dữ liệu (khớp backend/src/services/staffKpi.ts + controllers/hr/*) ──
export type KpiLevel = { code: string; name: string; pct: number; needs_approval: boolean }
export type KpiParams = {
  levels: KpiLevel[]
  escalation: { intentional_steps: number; repeat_window_days: number; repeat_steps: number }
  commend: { points: number; max_per_month: number; needs_approval: boolean; reasons: string[] }
  team_points: number
  bonus: { mode: 'flat' | 'criteria'; flat_points: number; points_each: number; max_points: number; criteria: { code: string; name: string }[]; requires_no_violation: boolean; requires_team_met: boolean; allow_with_commend: boolean }
  period: { deduction_mode: 'per_occurrence' | 'tiers'; per_occurrence: Record<string, number>; tiers: { requires: string[]; amount: number }[]; commend_offset: number }
  rating: { grade: number; min: number; inclusive: boolean }[]
  official_period: 'year' | 'quarter'
  feedback_days: number
  quiz: { per_shift: number; wrong_retry_days: number; spacing_days: number[]; priority_correct_needed: number; options?: number; always_fill?: boolean; score?: QuizScoreRule }
}
export type QuizScoreRule = { count: boolean; points: number; min_diligence: number; min_mastery: number; streak: number; min_facts: number }
export type QuizScore = { work_days: number; done_days: number; tested: number; mastered: number; diligence: number | null; mastery: number | null; points: number; reason: 'record' | 'no_data' | 'below' | 'ok' }
export type Ruleset = { id: string; name: string; effective_from: string; params: KpiParams }
export type KpiCriterion = { id: string; group_id: string; name: string; default_level: string; rule_id: string | null; is_other: boolean; is_active: boolean; sort_order: number }
export type KpiGroup = { id: string; name: string; weight: number; sort_order: number; criteria: KpiCriterion[] }
export type CriteriaSet = { id: string; name: string; is_active: boolean; title_ids: string[]; groups: KpiGroup[] }
export type TeamMetric = { id: string; name: string; unit: string | null; op: 'le' | 'lt' | 'ge' | 'gt'; threshold: number; sort_order: number }
export type KpiTeam = { id: string; warehouse_id: string; name: string; is_active: boolean; title_ids: string[]; metrics: TeamMetric[] }
export type KpiConfig = {
  warehouses: { id: string; code: string | null; name: string; kpi_enabled: boolean }[]
  rulesets: Ruleset[]; criteria_sets: CriteriaSet[]; teams: KpiTeam[]
  job_titles: { id: string; name: string }[]; rules: { id: string; title: string; is_active: boolean }[]; today: string
}
export type MonthBreakdown = {
  base: number
  groups: { id: string; name: string; points: number; deducted: number; score: number }[]
  team: { member: boolean; met: boolean | null; pending: boolean; points: number }
  violations: number; pendingEvents: number; levelCounts: Record<string, number>
  commends: number; commendPoints: number
  bonus: { scored: number; applied: number; reason: 'ok' | 'none' | 'violation' | 'team' | 'commend' }
  quiz?: QuizScore
  total: number
}
export type MonthRow = {
  employee_id: string; name: string; employee_code: string | null; job_title_id: string | null
  criteria_set_id: string | null; criteria_set_name: string | null; team_id: string | null; team_name: string | null
  excluded: boolean; exclude_reason: string | null; bonus_scored: boolean; bonus_items: { code: string; example: string }[]
  breakdown: MonthBreakdown | null; total: number | null; rank: number | null
}
export type MonthView = {
  warehouse_id: string; month: string; status: 'open' | 'closed'; closed_by_name: string | null; closed_at: string | null
  reopen_log: { at: string; by: string; reason: string }[]; ruleset: Ruleset | null; rows: MonthRow[]
  teams: { id: string; name: string; title_ids: string[]; metrics: TeamMetric[]; result: { values: Record<string, number>; met: boolean; note: string | null; entered_by_name: string | null; updated_at: string } | null }[]
  pending_events: number; unscored_bonus: number
}
export type PeriodResult = { months: number; avg: number; deduction: number; offset: number; score: number; grade: number }
export type PeriodRow = {
  employee_id: string; name: string; employee_code: string | null; criteria_set_id: string | null; criteria_set_name: string | null
  months: Record<string, number | null>; result: PeriodResult | null; levelCounts: Record<string, number>; commends: number; rank: number | null
}
export type PeriodView = { months: string[]; closed: string[]; ruleset: Ruleset | null; rows: PeriodRow[] }
export type KpiEvent = {
  id: string; employee_id: string; warehouse_id: string; event_date: string; month: string; kind: 'violation' | 'commend'
  criterion_id: string | null; criterion_name: string | null; group_id: string | null; group_name: string | null; rule_id: string | null
  level_code: string | null; suggested_level: string | null; intentional: boolean; repeat_index: number; override_reason: string | null
  description: string | null; status: 'pending' | 'approved' | 'rejected'; decided_by_name: string | null; decided_at: string | null
  decision_note: string | null; feedback: string | null; feedback_at: string | null; source: 'app' | 'import'
  created_by_name: string | null; created_at: string
  employee?: { id: string; name: string; employee_code: string | null; job_title_id: string | null } | null
}
export type Suggestion = { suggested: string; repeat_index: number; steps: number; prior: { id: string; event_date: string; level_code: string | null }[]; levels: KpiLevel[]; unacked: boolean }

// ── Khoá truy vấn (TABLE_QUERY_MAP dùng đúng các khoá này) ──
export const KPI_KEYS = {
  config: ['kpi-config'], month: ['kpi-month'], period: ['kpi-period'], events: ['kpi-events'], me: ['kpi-me'],
  flags: ['hr-self-flags'], rules: ['hr-rules'], rulesMine: ['hr-rules-mine'], ruleAcks: ['hr-rule-acks'], quiz: ['hr-quiz'], quizReport: ['hr-quiz-report'],
} as const
const inval = (qc: QueryClient, ...keys: readonly (readonly string[])[]) => { for (const k of keys) void qc.invalidateQueries({ queryKey: [...k] }) }

const get = async <T,>(url: string, params?: Record<string, unknown>) => (await apiClient.get(url, { params })).data.data as T

// ── Cấu hình ──
export const useKpiConfig = (enabled = true) => useQuery({ queryKey: [...KPI_KEYS.config], enabled, staleTime: 60_000, queryFn: () => get<KpiConfig>('/hr/kpi/config') })
export function useKpiConfigMutations() {
  const qc = useQueryClient()
  const done = () => inval(qc, KPI_KEYS.config, KPI_KEYS.month, KPI_KEYS.flags)
  return {
    setEnabled: useMutation({ mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => apiClient.put(`/hr/kpi/warehouses/${id}/enabled`, { enabled }), onSettled: done }),
    saveSet: useMutation({ mutationFn: ({ id, body }: { id?: string; body: unknown }) => id ? apiClient.put(`/hr/kpi/criteria-sets/${id}`, body) : apiClient.post('/hr/kpi/criteria-sets', body), onSettled: done }),
    deleteSet: useMutation({ mutationFn: (id: string) => apiClient.delete(`/hr/kpi/criteria-sets/${id}`), onSettled: done }),
    saveTeam: useMutation({ mutationFn: ({ id, body }: { id?: string; body: unknown }) => id ? apiClient.put(`/hr/kpi/teams/${id}`, body) : apiClient.post('/hr/kpi/teams', body), onSettled: done }),
    deleteTeam: useMutation({ mutationFn: (id: string) => apiClient.delete(`/hr/kpi/teams/${id}`), onSettled: done }),
    saveRuleset: useMutation({ mutationFn: ({ id, body }: { id?: string; body: unknown }) => id ? apiClient.put(`/hr/kpi/rulesets/${id}`, body) : apiClient.post('/hr/kpi/rulesets', body), onSettled: done }),
    deleteRuleset: useMutation({ mutationFn: (id: string) => apiClient.delete(`/hr/kpi/rulesets/${id}`), onSettled: done }),
  }
}

// ── Bảng điểm ──
export const useKpiMonth = (warehouseId: string, month: string) => useQuery({
  queryKey: [...KPI_KEYS.month, warehouseId, month], enabled: !!warehouseId && !!month, placeholderData: keepPreviousData,
  queryFn: () => get<MonthView>('/hr/kpi/month', { warehouse_id: warehouseId, month }),
})
export const useKpiPeriod = (warehouseId: string, year: number, quarter: number | null) => useQuery({
  queryKey: [...KPI_KEYS.period, warehouseId, year, quarter], enabled: !!warehouseId, placeholderData: keepPreviousData,
  queryFn: () => get<PeriodView>('/hr/kpi/period', { warehouse_id: warehouseId, year, ...(quarter ? { quarter } : {}) }),
})
export const useKpiEvents = (params: { warehouse_id: string; month?: string; status?: string }) => useQuery({
  queryKey: [...KPI_KEYS.events, params], enabled: !!params.warehouse_id, placeholderData: keepPreviousData,
  queryFn: () => get<KpiEvent[]>('/hr/kpi/events', params),
})
export const fetchSuggestion = (p: { employee_id: string; criterion_id: string; event_date: string; intentional: boolean }) => get<Suggestion>('/hr/kpi/events/suggest', p)

export function useKpiMutations() {
  const qc = useQueryClient()
  const done = () => inval(qc, KPI_KEYS.month, KPI_KEYS.events, KPI_KEYS.period, KPI_KEYS.me)
  return {
    createEvents: useMutation({ mutationFn: (body: unknown) => apiClient.post('/hr/kpi/events', body).then(r => r.data.data as { id: string; status: string }[]), onSettled: done }),
    decide: useMutation({ mutationFn: ({ id, ...body }: { id: string; decision: 'approve' | 'reject'; level_code?: string | null; note?: string | null }) => apiClient.patch(`/hr/kpi/events/${id}/decide`, body), onSettled: done }),
    deleteEvent: useMutation({ mutationFn: (id: string) => apiClient.delete(`/hr/kpi/events/${id}`), onSettled: done }),
    feedback: useMutation({ mutationFn: ({ id, feedback }: { id: string; feedback: string }) => apiClient.post(`/hr/kpi/events/${id}/feedback`, { feedback }), onSettled: done }),
    bonus: useMutation({ mutationFn: (body: { employee_id: string; month: string; items: { code: string; example: string }[] }) => apiClient.put('/hr/kpi/bonus', body), onSettled: done }),
    teamResult: useMutation({ mutationFn: (body: { team_id: string; month: string; values: Record<string, number>; note?: string | null }) => apiClient.put('/hr/kpi/team-results', body), onSettled: done }),
    exclude: useMutation({ mutationFn: (body: { employee_id: string; month: string; reason: string }) => apiClient.put('/hr/kpi/exclusions', body), onSettled: done }),
    unexclude: useMutation({ mutationFn: (p: { employee_id: string; month: string }) => apiClient.delete('/hr/kpi/exclusions', { params: p }), onSettled: done }),
    close: useMutation({ mutationFn: (body: { warehouse_id: string; month: string; confirm_unscored?: boolean }) => apiClient.post('/hr/kpi/months/close', body), onSettled: done }),
    reopen: useMutation({ mutationFn: (body: { warehouse_id: string; month: string; reason: string }) => apiClient.post('/hr/kpi/months/reopen', body), onSettled: done }),
  }
}

// ── Của tôi ──
export type MyKpi = { enabled: false } | {
  enabled: true; year: number; employee: { id: string; name: string; employee_code: string | null }; criteria_set: { id: string; name: string }
  months: string[]; closed: string[]; period: PeriodRow | null
  current: { month: string; status: string; total: number | null; breakdown: MonthBreakdown | null; rank: number | null; peers: number } | null
  events: KpiEvent[]; bonus: { month: string; items: { code: string; example: string }[]; points: number }[]; ruleset: Ruleset | null
}
export const useSelfFlags = () => useQuery({ queryKey: [...KPI_KEYS.flags], staleTime: 10 * 60_000, queryFn: () => get<{ kpi_enabled: boolean }>('/hr/self/flags') })
export const useMyKpi = (year: number) => useQuery({ queryKey: [...KPI_KEYS.me, year], queryFn: () => get<MyKpi>('/hr/kpi/me', { year }) })

// ── Quy định ──
export type HrRule = {
  id: string; title: string; body: string; version: number; warehouse_ids: string[]; job_title_ids: string[]; skill_ids: string[]
  screen_key: string | null; reminder: string | null; is_active: boolean; updated_at: string; updated_by_name: string | null; created_by_name: string | null
  category_id: string | null; is_draft: boolean; active_from: string | null; active_to: string | null; clip_url: string | null; clip_scene: string | null; review_note: string | null
  question_count?: number; ack_count?: number
}
export type FactKind = 'manual' | 'number' | 'cases' | 'steps' | 'dos' | 'who'
export type HrQuestion = { id: string; kind: FactKind; data: unknown; question: string; options: string[]; correct_index: number; is_active: boolean }
export type RuleCategory = { id: string; name: string; weight: number; daily_min: number; sort_order: number; is_active: boolean }
export type FactPreview = { error: string | null; clip: ClipCard | null; variants: { key: string; auto: string; wrong_pool: number; off: boolean; question: string; options: string[]; correct_index: number }[] }
export const previewFacts = (questions: unknown[]) => apiClient.post('/hr/rules/preview', { questions }).then(r => r.data.data as FactPreview[])
export const useRuleCategories = () => useQuery({ queryKey: [...KPI_KEYS.rules, 'categories'], queryFn: () => get<RuleCategory[]>('/hr/rule-categories') })
export type MyRule = { id: string; title: string; body: string; version: number; reminder: string | null; screen_key: string | null; updated_at: string; acked_version: number | null; need_ack: boolean; clip_scene?: string | null }
export const useHrRules = (enabled = true) => useQuery({ queryKey: [...KPI_KEYS.rules], enabled, queryFn: () => get<HrRule[]>('/hr/rules') })
export const useHrRule = (id: string | null) => useQuery({ queryKey: [...KPI_KEYS.rules, id], enabled: !!id, queryFn: () => get<HrRule & { questions: HrQuestion[] }>(`/hr/rules/${id}`) })
export const useRuleAcks = (id: string | null) => useQuery({
  queryKey: [...KPI_KEYS.ruleAcks, id], enabled: !!id,
  queryFn: () => get<{ version: number; total: number; acked: number; people: { id: string; name: string; employee_code: string | null; warehouse_id: string | null; acked_at: string | null }[] }>(`/hr/rules/${id}/acks`),
})
export const useMyRules = (enabled = true) => useQuery({ queryKey: [...KPI_KEYS.rulesMine], enabled, queryFn: () => get<{ enabled: boolean; rules: MyRule[] }>('/hr/rules/mine') })
/** Khung quy trình của một quy định, đọc khi mở quy định đó. updated_at trong khoá: quy định vừa sửa thì đọc lại. */
export const useRuleBoard = (r: Pick<MyRule, 'id' | 'updated_at'>) => useQuery({ queryKey: [...KPI_KEYS.rulesMine, 'board', r.id, r.updated_at], staleTime: 5 * 60_000, queryFn: () => get<BoardSection[]>(`/hr/rules/mine/${r.id}/board`) })
export const useRuleReminders = (screen: string, enabled = true) => useQuery({
  queryKey: [...KPI_KEYS.rulesMine, 'reminders', screen], enabled: enabled && !!screen, staleTime: 5 * 60_000,
  queryFn: () => get<{ id: string; title: string; reminder: string; body: string }[]>('/hr/rules/reminders', { screen }),
})
export function useRuleMutations() {
  const qc = useQueryClient()
  return {
    save: useMutation({ mutationFn: ({ id, body }: { id?: string; body: unknown }) => (id ? apiClient.put(`/hr/rules/${id}`, body) : apiClient.post('/hr/rules', body)).then(r => r.data.data as { id: string; version: number }),
      onSettled: () => inval(qc, KPI_KEYS.rules, KPI_KEYS.rulesMine, KPI_KEYS.ruleAcks, KPI_KEYS.config) }),
    saveCategories: useMutation({ mutationFn: (items: unknown[]) => apiClient.put('/hr/rule-categories', { items }), onSettled: () => inval(qc, KPI_KEYS.rules) }),
    ack: useMutation({ mutationFn: (id: string) => apiClient.post(`/hr/rules/${id}/ack`), onSettled: () => inval(qc, KPI_KEYS.rulesMine, KPI_KEYS.ruleAcks, KPI_KEYS.rules) }),
  }
}

// ── Ôn đầu ca ──
/** choice / correct_index / phần giải thích chỉ có ở câu ĐÃ trả lời. common: true = quy định chung cả kho. */
export type QuizQuestion = { id: string; rule_id: string; question: string; options: string[]; rule_title: string; common?: boolean; choice?: number; correct_index?: number
  rule_body?: string; why?: string[]; clip?: ClipCard | null; board?: BoardSection[]; clip_url?: string | null; clip_scene?: string | null }
export type QuizToday = { enabled: false } | { enabled: true; work_date: string; completed_at: string | null; asked?: number; correct?: number; questions: QuizQuestion[]; month?: (QuizScore & { min_facts: number }) | null }
export type QuizAnswerResult = { question: QuizQuestion; result: { asked: number; correct: number } | null }
/** App để mở qua đêm vẫn giữ bài hôm qua ("Đã ôn") ⇒ người đó tưởng đã ôn mà bảng công ghi "Chưa ôn". Bài khác ngày hôm nay thì
 *  coi là cũ: mở lại màn, quay lại app là hỏi lại máy chủ. Ca đêm trước 6 giờ sáng bài mang ngày hôm qua là đúng, chỉ tốn thêm một lời đọc nhỏ. */
const quizFromPast = (d: QuizToday | undefined) => d?.enabled === true && d.work_date !== TODAY()
export const useQuizToday = (enabled = true) => useQuery({
  queryKey: [...KPI_KEYS.quiz], enabled, queryFn: () => get<QuizToday>('/hr/quiz/today'),
  staleTime: q => (quizFromPast(q.state.data as QuizToday | undefined) ? 0 : 5 * 60_000),
  refetchOnWindowFocus: q => quizFromPast(q.state.data as QuizToday | undefined),
})
/** Bộ câu luyện thêm (kèm đáp án, không ghi kết quả). */
export const useQuizPractice = () => useMutation({ mutationFn: () => apiClient.get('/hr/quiz/practice').then(r => r.data.data.questions as QuizQuestion[]) })
/** Trả lời một câu. Câu cuối chốt bài ⇒ làm mới báo cáo, bảng công, KPI; câu giữa chỉ làm mới bài ôn. */
export function useQuizAnswer() {
  const qc = useQueryClient()
  return useMutation({
    // Lượt tải bài đang bay mang dữ liệu trước câu này, về sau thì đè mất kết quả vừa chấm
    onMutate: () => qc.cancelQueries({ queryKey: KPI_KEYS.quiz }),
    mutationFn: (b: { question_id: string; choice: number }) => apiClient.post('/hr/quiz/answer', b).then(r => r.data.data as QuizAnswerResult),
    onSuccess: r => {
      qc.setQueryData<QuizToday>(KPI_KEYS.quiz, d => (d?.enabled ? { ...d, questions: d.questions.map(x => (x.id === r.question.id ? r.question : x)) } : d))
      if (r.result) inval(qc, KPI_KEYS.quiz, KPI_KEYS.quizReport, KPI_KEYS.me, ['hr-attendance-matrix'])
    },
  })
}
export const useQuizReport = (p: { warehouse_id: string; from: string; to: string }, enabled = true) => useQuery({
  queryKey: [...KPI_KEYS.quizReport, p], enabled: enabled && !!p.warehouse_id,
  queryFn: () => get<{ people: { employee_id: string; name?: string; employee_code?: string | null; job_title_id?: string | null; served: number; done: number; asked: number; correct: number; score: QuizScore | null }[]; targets: QuizScoreRule | null; questions: { question_id: string; question: string; rule_id: string | null; asked: number; wrong: number }[] }>('/hr/quiz/report', p),
})

// Thu hẹp kiểu "bật / tắt" một chỗ (TS không thu hẹp qua `query.data` của useQuery)
export type QuizOn = Extract<QuizToday, { enabled: true }>
export type MyKpiOn = Extract<MyKpi, { enabled: true }>
export const quizOn = (d: QuizToday | undefined): QuizOn | null => (d && d.enabled === true ? d : null)
export const myKpiOn = (d: MyKpi | undefined): MyKpiOn | null => (d && d.enabled === true ? d : null)
