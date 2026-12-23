// ── KPI NHÂN VIÊN — NẠP CẤU HÌNH + SỐ LIỆU, GỌI KHUNG TÍNH ĐIỂM (utils/staffKpi.ts) ────────────────────────────────────
// MỘT chỗ dựng "điểm tháng của một kho" cho mọi cửa: bảng điểm tháng, chốt tháng, điểm quý / năm, "Điểm của tôi", xuất Excel —
// lớp lỗi lặp nhiều nhất của app là hai cửa cùng một sổ mà khác luật, nên các cửa này KHÔNG tự tính lại.
import { db } from '../lib/supabase'
import { chunkForIn, fetchAllByIdChunks, fetchAllRowsParallel } from '../utils/pagination'
import type { Json } from '../types/database'
import {
  zKpiParams, type KpiParams, type KpiGroup, type QuizStats, type MonthEvent, type MonthBreakdown, type TeamMetric,
  monthScore, periodScore, rankRows, rulesetFor, teamMet, monthsOfPeriod, round4, type PeriodResult,
} from '../utils/staffKpi'

export type Ruleset = { id: string; name: string; effective_from: string; params: KpiParams }
export type CriteriaSet = {
  id: string; name: string; is_active: boolean; title_ids: string[]
  groups: (KpiGroup & { sort_order: number; criteria: Criterion[] })[]
}
export type Criterion = { id: string; group_id: string; name: string; default_level: string; rule_id: string | null; is_other: boolean; is_active: boolean; sort_order: number }
export type Team = { id: string; warehouse_id: string; name: string; is_active: boolean; title_ids: string[]; metrics: (TeamMetric & { name: string; unit: string | null; sort_order: number })[] }
export type StaffRow = { id: string; name: string; employee_code: string | null; job_title_id: string | null; warehouse_id: string | null; is_active: boolean | null; deleted_at: string | null; created_at: string | null }

const nextMonth = (m: string): string => {
  const [y, mo] = m.split('-').map(Number)
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`
}
const monthStartIso = (m: string): string => `${m}-01T00:00:00+07:00`

// ── CẤU HÌNH ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function loadRulesets(): Promise<Ruleset[]> {
  const { data, error } = await db.from('kpi_rulesets').select('id, name, effective_from, params').order('effective_from')
  if (error) throw error
  const out: Ruleset[] = []
  for (const r of data ?? []) {
    const p = zKpiParams.safeParse(r.params)
    if (p.success) out.push({ id: r.id, name: r.name, effective_from: r.effective_from, params: p.data })
  }
  return out
}

export async function loadCriteriaSets(): Promise<CriteriaSet[]> {
  const [sets, titles, groups, crits] = await Promise.all([
    db.from('kpi_criteria_sets').select('id, name, is_active').order('name'),
    db.from('kpi_criteria_set_titles').select('job_title_id, set_id'),
    db.from('kpi_criteria_groups').select('id, set_id, name, weight, sort_order').order('sort_order'),
    fetchAllRowsParallel(() => db.from('kpi_criteria').select('id, group_id, name, default_level, rule_id, is_other, is_active, sort_order').order('sort_order').order('id')),
  ])
  for (const r of [sets, titles, groups]) if (r.error) throw r.error
  const critByGroup = new Map<string, Criterion[]>()
  for (const c of crits as Criterion[]) {
    const arr = critByGroup.get(c.group_id) ?? []
    arr.push(c)
    critByGroup.set(c.group_id, arr)
  }
  return (sets.data ?? []).map(s => ({
    id: s.id, name: s.name, is_active: s.is_active,
    title_ids: (titles.data ?? []).filter(t => t.set_id === s.id).map(t => t.job_title_id),
    groups: (groups.data ?? []).filter(g => g.set_id === s.id)
      .map(g => ({ id: g.id, name: g.name, weight: Number(g.weight), sort_order: g.sort_order, criteria: critByGroup.get(g.id) ?? [] })),
  }))
}

export async function loadTeams(warehouseIds: string[] | null): Promise<Team[]> {
  // Nhóm KPI: vài nhóm mỗi kho ⇒ đọc hết rồi lọc phạm vi kho ở đây, không đưa danh sách kho lên URL
  const all = await fetchAllRowsParallel(() => db.from('kpi_teams').select('id, warehouse_id, name, is_active').order('name').order('id')) as
    { id: string; warehouse_id: string; name: string; is_active: boolean }[]
  const teams = warehouseIds ? all.filter(t => warehouseIds.includes(t.warehouse_id)) : all
  const ids = teams.map(t => t.id)
  if (!ids.length) return []
  const [titleRows, metricRows] = await Promise.all([
    fetchAllByIdChunks(ids, chunk => db.from('kpi_team_titles').select('team_id, job_title_id').in('team_id', chunk).order('job_title_id')) as Promise<{ team_id: string; job_title_id: string }[]>,
    fetchAllByIdChunks(ids, chunk => db.from('kpi_team_metrics').select('id, team_id, name, unit, op, threshold, sort_order').in('team_id', chunk).order('sort_order').order('id')) as
      Promise<{ id: string; team_id: string; name: string; unit: string | null; op: string; threshold: number; sort_order: number }[]>,
  ])
  const titles = { data: titleRows }
  const metrics = { data: metricRows }
  return teams.map(t => ({
    ...t,
    title_ids: (titles.data ?? []).filter(x => x.team_id === t.id).map(x => x.job_title_id),
    metrics: (metrics.data ?? []).filter(m => m.team_id === t.id)
      .map(m => ({ id: m.id, name: m.name, unit: m.unit, op: m.op as TeamMetric['op'], threshold: Number(m.threshold), sort_order: m.sort_order })),
  }))
}

// ── NHÂN VIÊN THUỘC BẢNG ĐIỂM CỦA MỘT KHO TRONG THÁNG ────────────────────────────────────────────────────────────────
/** Người có kho chính = kho này, chức danh có bộ tiêu chí (A2/A3), đã vào làm trước hết tháng (A5) và chưa nghỉ trước đầu tháng (A7). */
export async function staffOf(warehouseId: string, month: string, setTitleIds: Set<string>): Promise<StaffRow[]> {
  if (!setTitleIds.size) return []
  const rows = await fetchAllRowsParallel(() => db.from('Employee')
    .select('id, name, employee_code, job_title_id, warehouse_id, is_active, deleted_at, created_at')
    .eq('warehouse_id', warehouseId).in('job_title_id', [...setTitleIds]).order('id')) as StaffRow[]
  const start = Date.parse(monthStartIso(month))
  const end = Date.parse(monthStartIso(nextMonth(month)))
  return rows.filter(e =>
    (!e.created_at || Date.parse(e.created_at) < end) &&
    (!e.deleted_at || Date.parse(e.deleted_at) >= start))
}

type EventRow = { id: string; employee_id: string; month: string; kind: string; group_id: string | null; group_name: string | null; level_code: string | null; status: string }
async function eventsOf(employeeIds: string[], months: string[]): Promise<EventRow[]> {
  const out: EventRow[] = []
  for (const chunk of chunkForIn(employeeIds)) {
    const rows = await fetchAllRowsParallel(() => db.from('kpi_events')
      .select('id, employee_id, month, kind, group_id, group_name, level_code, status')
      .in('employee_id', chunk).in('month', months).order('id')) as EventRow[]
    out.push(...rows)
  }
  return out
}

// ── KẾT QUẢ ÔN ĐẦU CA (chuyên cần + độ thuộc) ─────────────────────────────────────────────────────────────────────────
/** MỘT cửa đọc số liệu ôn cho báo cáo ôn, bảng điểm KPI và "Của tôi" — đếm ở DB (RPC hr_quiz_scores), không kéo câu trả lời về. */
export async function quizStatsOf(employeeIds: string[], from: string, to: string, params: KpiParams): Promise<Map<string, QuizStats>> {
  const out = new Map<string, QuizStats>()
  for (let i = 0; i < employeeIds.length; i += 500) {
    const { data, error } = await db.rpc('hr_quiz_scores', { p_emps: employeeIds.slice(i, i + 500), p_from: from, p_to: to, p_streak: params.quiz.score.streak })
    if (error) throw error
    for (const { employee_id, ...s } of (data ?? []) as (QuizStats & { employee_id: string })[]) out.set(employee_id, s)
  }
  return out
}
export const lastDayOf = (month: string): string => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10)

// ── ĐIỂM THÁNG CỦA MỘT KHO ───────────────────────────────────────────────────────────────────────────────────────────
export type MonthRow = {
  employee_id: string; name: string; employee_code: string | null; job_title_id: string | null
  criteria_set_id: string | null; criteria_set_name: string | null; team_id: string | null; team_name: string | null
  excluded: boolean; exclude_reason: string | null
  bonus_scored: boolean; bonus_items: unknown[]
  breakdown: MonthBreakdown | null; total: number | null; rank: number | null
}
export type MonthView = {
  warehouse_id: string; month: string; status: 'open' | 'closed'; closed_by_name: string | null; closed_at: string | null
  reopen_log: unknown; ruleset: Ruleset | null; rows: MonthRow[]
  teams: { id: string; name: string; title_ids: string[]; metrics: Team['metrics']; result: { values: Record<string, unknown>; met: boolean; note: string | null; entered_by_name: string | null; updated_at: string } | null }[]
  pending_events: number; unscored_bonus: number
}

export async function monthView(warehouseId: string, month: string): Promise<MonthView> {
  const [rulesets, sets, teams, monthRow, results] = await Promise.all([
    loadRulesets(), loadCriteriaSets(), loadTeams([warehouseId]),
    db.from('kpi_months').select('status, closed_by_name, closed_at, reopen_log').eq('warehouse_id', warehouseId).eq('month', month).maybeSingle(),
    db.from('kpi_team_results').select('team_id, values, met, note, entered_by_name, updated_at').eq('warehouse_id', warehouseId).eq('month', month),
  ])
  if (monthRow.error) throw monthRow.error
  if (results.error) throw results.error
  const rs = rulesetFor(rulesets, month)
  const status = (monthRow.data?.status ?? 'open') as 'open' | 'closed'
  const setByTitle = new Map<string, CriteriaSet>()
  for (const s of sets) if (s.is_active) for (const t of s.title_ids) setByTitle.set(t, s)
  const activeTeams = teams.filter(t => t.is_active)
  const teamByTitle = new Map<string, Team>()
  for (const t of activeTeams) for (const ti of t.title_ids) teamByTitle.set(ti, t)
  const resByTeam = new Map((results.data ?? []).map(r => [r.team_id, r]))
  const teamsOut = activeTeams.map(t => {
    const r = resByTeam.get(t.id)
    return { id: t.id, name: t.name, title_ids: t.title_ids, metrics: t.metrics,
      result: r ? { values: (r.values ?? {}) as Record<string, unknown>, met: r.met, note: r.note, entered_by_name: r.entered_by_name, updated_at: r.updated_at } : null }
  })

  const base: Omit<MonthView, 'rows' | 'pending_events' | 'unscored_bonus'> = {
    warehouse_id: warehouseId, month, status, closed_by_name: monthRow.data?.closed_by_name ?? null,
    closed_at: monthRow.data?.closed_at ?? null, reopen_log: monthRow.data?.reopen_log ?? [], ruleset: rs, teams: teamsOut,
  }

  if (status === 'closed') {
    const snap = await fetchAllRowsParallel(() => db.from('kpi_month_scores')
      .select('employee_id, job_title_id, criteria_set_id, team_id, total, breakdown').eq('warehouse_id', warehouseId).eq('month', month).order('id')) as
      { employee_id: string; job_title_id: string | null; criteria_set_id: string | null; team_id: string | null; total: number; breakdown: MonthBreakdown & { excluded?: boolean; exclude_reason?: string | null; name?: string; employee_code?: string | null } }[]
    const rows: MonthRow[] = snap.map(s => ({
      employee_id: s.employee_id, name: s.breakdown?.name ?? '', employee_code: s.breakdown?.employee_code ?? null, job_title_id: s.job_title_id,
      criteria_set_id: s.criteria_set_id, criteria_set_name: sets.find(x => x.id === s.criteria_set_id)?.name ?? null,
      team_id: s.team_id, team_name: teams.find(t => t.id === s.team_id)?.name ?? null,
      excluded: !!s.breakdown?.excluded, exclude_reason: s.breakdown?.exclude_reason ?? null,
      bonus_scored: (s.breakdown?.bonus?.scored ?? 0) > 0, bonus_items: [],
      breakdown: s.breakdown?.excluded ? null : s.breakdown, total: s.breakdown?.excluded ? null : Number(s.total), rank: null,
    }))
    rankInto(rows)
    return { ...base, rows, pending_events: 0, unscored_bonus: 0 }
  }

  const staff = await staffOf(warehouseId, month, new Set(setByTitle.keys()))
  const ids = staff.map(s => s.id)
  // Một kho vài chục người ⇒ bảng thưởng / loại trừ của kho-tháng nhỏ: lọc theo kho + tháng rồi giữ người trong danh sách
  const idSet = new Set(ids)
  const [events, bonus, excl, quizBy] = await Promise.all([
    ids.length ? eventsOf(ids, [month]) : Promise.resolve([] as EventRow[]),
    db.from('kpi_bonus').select('employee_id, items, points').eq('warehouse_id', warehouseId).eq('month', month),
    db.from('kpi_month_exclusions').select('employee_id, reason').eq('warehouse_id', warehouseId).eq('month', month),
    rs && ids.length ? quizStatsOf(ids, `${month}-01`, lastDayOf(month), rs.params) : Promise.resolve(new Map<string, QuizStats>()),
  ])
  if (bonus.error) throw bonus.error
  if (excl.error) throw excl.error
  const bonusBy = new Map((bonus.data ?? []).filter(b => idSet.has(b.employee_id)).map(b => [b.employee_id, b]))
  const exclBy = new Map((excl.data ?? []).filter(x => idSet.has(x.employee_id)).map(x => [x.employee_id, x.reason]))
  const evBy = new Map<string, EventRow[]>()
  for (const e of events) { const a = evBy.get(e.employee_id) ?? []; a.push(e); evBy.set(e.employee_id, a) }

  const rows: MonthRow[] = staff.map(s => {
    const set = setByTitle.get(s.job_title_id ?? '') ?? null
    const team = teamByTitle.get(s.job_title_id ?? '') ?? null
    const b = bonusBy.get(s.id)
    const excluded = exclBy.has(s.id)
    const res = resByTeam.get(team?.id ?? '')
    const breakdown = rs && set && !excluded ? monthScore({
      params: rs.params, groups: set.groups, teamMember: !!team, teamMet: team ? (res ? res.met : null) : null,
      events: (evBy.get(s.id) ?? []).map(toMonthEvent), bonusPoints: Number(b?.points ?? 0),
      quiz: quizBy.get(s.id) ?? null,
    }) : null
    return {
      employee_id: s.id, name: s.name, employee_code: s.employee_code, job_title_id: s.job_title_id,
      criteria_set_id: set?.id ?? null, criteria_set_name: set?.name ?? null, team_id: team?.id ?? null, team_name: team?.name ?? null,
      excluded, exclude_reason: exclBy.get(s.id) ?? null,
      bonus_scored: !!b, bonus_items: (b?.items ?? []) as unknown[],
      breakdown, total: breakdown ? breakdown.total : null, rank: null,
    }
  })
  rankInto(rows)
  return {
    ...base, rows,
    pending_events: events.filter(e => e.status === 'pending').length,
    unscored_bonus: rows.filter(r => !r.excluded && !r.bonus_scored).length,
  }
}

const toMonthEvent = (e: EventRow): MonthEvent => ({
  kind: e.kind === 'commend' ? 'commend' : 'violation', group_id: e.group_id, group_name: e.group_name, level_code: e.level_code,
  status: (e.status === 'approved' || e.status === 'rejected' ? e.status : 'pending'),
})

/** Hạng trong cùng bộ tiêu chí (lái xe nâng so với lái xe nâng — F18). */
function rankInto(rows: MonthRow[]): void {
  const bySet = new Map<string, MonthRow[]>()
  for (const r of rows) if (r.total !== null) { const k = r.criteria_set_id ?? '-'; const a = bySet.get(k) ?? []; a.push(r); bySet.set(k, a) }
  for (const group of bySet.values()) {
    const ranks = rankRows(group.map(r => ({ key: r.employee_id, total: r.total as number, bonus: r.breakdown?.bonus.applied ?? 0, violations: r.breakdown?.violations ?? 0 })))
    for (const r of group) r.rank = ranks.get(r.employee_id) ?? null
  }
}

/** Bản chụp gửi RPC chốt tháng (cả người bị loại trừ — giữ lý do trong breakdown để xem lại). */
export function snapshotOf(view: MonthView): Json {
  return view.rows.map(r => ({
    employee_id: r.employee_id, job_title_id: r.job_title_id, criteria_set_id: r.criteria_set_id, team_id: r.team_id,
    ruleset_id: view.ruleset?.id ?? null, total: r.total ?? 0,
    breakdown: { ...(r.breakdown ?? {}), name: r.name, employee_code: r.employee_code, excluded: r.excluded || !r.breakdown, exclude_reason: r.exclude_reason },
  }))
}

// ── ĐIỂM QUÝ / NĂM (chỉ tháng ĐÃ CHỐT — F17) ─────────────────────────────────────────────────────────────────────────
export type PeriodRow = {
  employee_id: string; name: string; employee_code: string | null; criteria_set_id: string | null; criteria_set_name: string | null
  months: Record<string, number | null>; result: PeriodResult | null; levelCounts: Record<string, number>; commends: number; rank: number | null
}
export async function periodView(warehouseId: string, year: number, quarter: number | null): Promise<{ months: string[]; closed: string[]; ruleset: Ruleset | null; rows: PeriodRow[] }> {
  const months = monthsOfPeriod(year, quarter)
  const [rulesets, sets, monthRows, snaps] = await Promise.all([
    loadRulesets(), loadCriteriaSets(),
    // Tháng của một kỳ là một dải liền ⇒ lọc gte/lte thay vì liệt kê
    db.from('kpi_months').select('month, status').eq('warehouse_id', warehouseId).gte('month', months[0]).lte('month', months[months.length - 1]),
    fetchAllRowsParallel(() => db.from('kpi_month_scores').select('employee_id, month, criteria_set_id, total, breakdown')
      .eq('warehouse_id', warehouseId).gte('month', months[0]).lte('month', months[months.length - 1]).order('id')),
  ])
  if (monthRows.error) throw monthRows.error
  const closed = (monthRows.data ?? []).filter(m => m.status === 'closed').map(m => m.month).sort()
  const closedSet = new Set(closed)
  // Bộ luật của kỳ = bộ hiệu lực ở tháng cuối kỳ có điểm (năm 2026 → luật 2026)
  const rs = rulesetFor(rulesets, closed[closed.length - 1] ?? months[months.length - 1])
  type Snap = { employee_id: string; month: string; criteria_set_id: string | null; total: number; breakdown: { name?: string; employee_code?: string | null; excluded?: boolean } }
  const byEmp = new Map<string, Snap[]>()
  for (const s of snaps as Snap[]) {
    if (!closedSet.has(s.month)) continue
    const a = byEmp.get(s.employee_id) ?? []; a.push(s); byEmp.set(s.employee_id, a)
  }
  const ids = [...byEmp.keys()]
  const events = ids.length ? await eventsOf(ids, closed) : []
  const rows: PeriodRow[] = ids.map(id => {
    const list = byEmp.get(id) ?? []
    const last = [...list].sort((a, b) => b.month.localeCompare(a.month))[0]
    const monthsOut: Record<string, number | null> = {}
    const totals: number[] = []
    for (const m of months) {
      const s = list.find(x => x.month === m)
      const v = s && !s.breakdown?.excluded ? Number(s.total) : null
      monthsOut[m] = v
      if (v !== null) totals.push(v)
    }
    const levelCounts: Record<string, number> = {}
    let commends = 0
    for (const e of events) {
      if (e.employee_id !== id || e.status !== 'approved') continue
      if (e.kind === 'commend') commends++
      else if (e.level_code) levelCounts[e.level_code] = (levelCounts[e.level_code] ?? 0) + 1
    }
    return {
      employee_id: id, name: last?.breakdown?.name ?? '', employee_code: last?.breakdown?.employee_code ?? null,
      criteria_set_id: last?.criteria_set_id ?? null, criteria_set_name: sets.find(x => x.id === last?.criteria_set_id)?.name ?? null,
      months: monthsOut, result: rs ? periodScore(rs.params, totals, levelCounts, commends) : null, levelCounts, commends, rank: null,
    }
  })
  const bySet = new Map<string, PeriodRow[]>()
  for (const r of rows) if (r.result) { const k = r.criteria_set_id ?? '-'; const a = bySet.get(k) ?? []; a.push(r); bySet.set(k, a) }
  for (const g of bySet.values()) {
    const ranks = rankRows(g.map(r => ({ key: r.employee_id, total: r.result?.score ?? 0, bonus: 0, violations: Object.values(r.levelCounts).reduce((a, b) => a + b, 0) })))
    for (const r of g) r.rank = ranks.get(r.employee_id) ?? null
  }
  rows.sort((a, b) => (a.criteria_set_name ?? '').localeCompare(b.criteria_set_name ?? '') || (a.rank ?? 9e9) - (b.rank ?? 9e9))
  return { months, closed, ruleset: rs, rows }
}

export { teamMet, round4 }
