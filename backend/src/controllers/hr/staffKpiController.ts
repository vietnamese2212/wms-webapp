// ── KPI NHÂN VIÊN (19/12/2026) ─────────────────────────────────────────────────────────────────────────────────────────
// Cửa API của module `staff_kpi`. Khung tính điểm: utils/staffKpi.ts · nạp số liệu + dựng bảng điểm: services/staffKpi.ts.
// Bảng tình huống user duyệt: https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc (A–H). Luật module: docs/modules/staff_kpi.md.
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { db } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { hasPerm } from '../../middlewares/auth'
import { scopeWarehouseIdsOf } from '../../utils/categoryScope'
import { vnDayOf } from '../../utils/dates'
import { resolveActorName, actorUuid } from '../../utils/actor'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../../utils/pagination'
import {
  zKpiParams, levelOf, suggestLevel, repeatWindowStart, bonusPointsOf, teamMet, rulesetFor, type BonusItem,
} from '../../utils/staffKpi'
import { loadRulesets, loadCriteriaSets, loadTeams, monthView, periodView, snapshotOf, type CriteriaSet } from '../../services/staffKpi'

const todayVN = (): string => vnDayOf(new Date()) as string
const monthOfDay = (d: string): string => d.slice(0, 7)
const whAllowed = (req: Request, wh: string | null | undefined): boolean => {
  if (!wh) return false
  const sc = scopeWarehouseIdsOf(req)
  return sc === null || sc.includes(wh)
}

type Emp = { id: string; name: string; employee_code: string | null; warehouse_id: string | null; job_title_id: string | null }
async function employeesById(ids: string[]): Promise<Map<string, Emp>> {
  const rows = await fetchAllByIdChunks(ids, chunk => db.from('Employee').select('id, name, employee_code, warehouse_id, job_title_id').in('id', chunk).order('id')) as Emp[]
  return new Map(rows.map(e => [e.id, e]))
}
async function warehouseEnabled(wh: string): Promise<boolean> {
  const { data, error } = await db.from('Warehouse').select('kpi_enabled').eq('id', wh).maybeSingle()
  if (error) throw error
  return data?.kpi_enabled === true
}
const setOfTitle = (sets: CriteriaSet[], titleId: string | null): CriteriaSet | null =>
  sets.find(s => s.is_active && !!titleId && s.title_ids.includes(titleId)) ?? null

// ════ CẤU HÌNH ══════════════════════════════════════════════════════════════════════════════════════════════════════
export async function getConfig(req: Request, res: Response) {
  const sc = scopeWarehouseIdsOf(req)
  // Kho trong phạm vi: lọc ở máy chủ ứng dụng (danh mục kho chỉ vài chục dòng), không đưa danh sách id lên URL
  const whQ = db.from('Warehouse').select('id, code, name, kpi_enabled, is_active').eq('is_active', true).order('name')
  const [wh, rulesets, sets, teams, titles, rules] = await Promise.all([
    whQ, loadRulesets(), loadCriteriaSets(), loadTeams(sc),
    db.from('JobTitle').select('id, name').eq('is_active', true).order('name'),
    db.from('hr_rules').select('id, title, is_active').eq('is_draft', false).order('title'),
  ])
  if (wh.error) return fail(res, wh.error)
  if (titles.error) return fail(res, titles.error)
  if (rules.error) return fail(res, rules.error)
  return ok(res, { warehouses: (wh.data ?? []).filter(w => sc === null || sc.includes(w.id)), rulesets, criteria_sets: sets, teams, job_titles: titles.data ?? [], rules: rules.data ?? [], today: todayVN() })
}

export async function setWarehouseEnabled(req: Request, res: Response) {
  const id = String(req.params.id)
  if (!whAllowed(req, id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  const { data, error } = await db.from('Warehouse').update({ kpi_enabled: req.body.enabled === true, updated_at: new Date().toISOString() })
    .eq('id', id).select('id, kpi_enabled')
  if (error) return fail(res, error)
  if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kho')
  return ok(res, data[0])
}

export async function saveRuleset(req: Request, res: Response) {
  const p = zKpiParams.safeParse(req.body.params)
  if (!p.success) return fail(res, 400, 'VALIDATION', `Cấu hình luật: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`)
  const id = typeof req.params.id === 'string' ? req.params.id : randomUUID()
  const row = { id, name: req.body.name as string, effective_from: req.body.effective_from as string, params: p.data, updated_by_name: resolveActorName(req), updated_at: new Date().toISOString() }
  const { data, error } = await db.from('kpi_rulesets').upsert(row, { onConflict: 'id' }).select('id')
  if (error) return fail(res, error)
  return ok(res, data?.[0] ?? { id })
}

export async function deleteRuleset(req: Request, res: Response) {
  const id = String(req.params.id)
  const { count, error: cErr } = await db.from('kpi_month_scores').select('id', { count: 'exact', head: true }).eq('ruleset_id', id)
  if (cErr) return fail(res, cErr)
  if ((count ?? 0) > 0) return fail(res, 409, 'IN_USE', 'Bộ luật đã dùng cho tháng đã chốt — không xoá được (sửa tháng hiệu lực hoặc thêm bộ mới)')
  const { data, error } = await db.from('kpi_rulesets').delete().eq('id', id).select('id')
  if (error) return fail(res, error)
  if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bộ luật')
  return ok(res, { id })
}

type SetBody = { name: string; is_active?: boolean; title_ids: string[]; groups: { id?: string; name: string; weight: number; criteria: { id?: string; name: string; default_level: string; rule_id?: string | null; is_other?: boolean; is_active?: boolean }[] }[] }
export async function saveCriteriaSet(req: Request, res: Response) {
  const b = req.body as SetBody
  const rulesets = await loadRulesets()
  const codes = new Set(rulesets.flatMap(r => r.params.levels.map(l => l.code)))
  for (const g of b.groups) for (const c of g.criteria) {
    if (!codes.has(c.default_level)) return fail(res, 400, 'VALIDATION', `Tiêu chí "${c.name}": mức "${c.default_level}" không có trong bộ luật nào`)
  }
  const payload = {
    id: typeof req.params.id === 'string' ? req.params.id : randomUUID(),
    name: b.name, is_active: b.is_active ?? true, title_ids: b.title_ids, by: resolveActorName(req),
    groups: b.groups.map((g, gi) => ({
      id: g.id || randomUUID(), name: g.name, weight: g.weight, sort_order: gi,
      criteria: g.criteria.map((c, ci) => ({ id: c.id || randomUUID(), name: c.name, default_level: c.default_level, rule_id: c.rule_id || null,
        is_other: c.is_other ?? false, is_active: c.is_active ?? true, sort_order: ci })),
    })),
  }
  const { data, error } = await db.rpc('kpi_save_criteria_set', { p: payload })
  if (error) return fail(res, error)
  return ok(res, { id: data })
}

export async function deleteCriteriaSet(req: Request, res: Response) {
  const { data, error } = await db.from('kpi_criteria_sets').delete().eq('id', String(req.params.id)).select('id')
  if (error) return fail(res, error)
  if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bộ tiêu chí')
  return ok(res, { id: data[0].id })
}

type TeamBody = { warehouse_id: string; name: string; is_active?: boolean; title_ids: string[]; metrics: { id?: string; name: string; unit?: string | null; op: 'le' | 'lt' | 'ge' | 'gt'; threshold: number }[] }
export async function saveTeam(req: Request, res: Response) {
  const b = req.body as TeamBody
  const id = typeof req.params.id === 'string' ? req.params.id : randomUUID()
  if (typeof req.params.id === 'string') {
    const { data: cur, error } = await db.from('kpi_teams').select('warehouse_id').eq('id', id).maybeSingle()
    if (error) return fail(res, error)
    if (!cur) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy nhóm')
    if (!whAllowed(req, cur.warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  }
  if (!whAllowed(req, b.warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  const payload = {
    id, warehouse_id: b.warehouse_id, name: b.name, is_active: b.is_active ?? true, title_ids: b.title_ids, by: resolveActorName(req),
    metrics: b.metrics.map((m, i) => ({ id: m.id || randomUUID(), name: m.name, unit: m.unit ?? null, op: m.op, threshold: m.threshold, sort_order: i })),
  }
  const { data, error } = await db.rpc('kpi_save_team', { p: payload })
  if (error) return fail(res, error)
  return ok(res, { id: data })
}

export async function deleteTeam(req: Request, res: Response) {
  const id = String(req.params.id)
  const { data: cur, error: e1 } = await db.from('kpi_teams').select('warehouse_id').eq('id', id).maybeSingle()
  if (e1) return fail(res, e1)
  if (!cur) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy nhóm')
  if (!whAllowed(req, cur.warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  const { count } = await db.from('kpi_team_results').select('id', { count: 'exact', head: true }).eq('team_id', id)
  if ((count ?? 0) > 0) {
    // Đã có kết quả tháng ⇒ tắt thay vì xoá, để tháng cũ còn nhìn lại được
    const { error } = await db.from('kpi_teams').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', id)
    if (error) return fail(res, error)
    return ok(res, { id, deactivated: true })
  }
  const { error } = await db.from('kpi_teams').delete().eq('id', id)
  if (error) return fail(res, error)
  return ok(res, { id, deleted: true })
}

// ════ BẢNG ĐIỂM THÁNG ═════════════════════════════════════════════════════════════════════════════════════════════════
export async function getMonth(req: Request, res: Response) {
  const { warehouse_id, month } = req.query as { warehouse_id: string; month: string }
  if (!whAllowed(req, warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  return ok(res, await monthView(warehouse_id, month))
}

export async function getPeriod(req: Request, res: Response) {
  const q = req.query as unknown as { warehouse_id: string; year: number; quarter?: number }
  if (!whAllowed(req, q.warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  return ok(res, await periodView(q.warehouse_id, Number(q.year), q.quarter ? Number(q.quarter) : null))
}

export async function closeMonth(req: Request, res: Response) {
  const { warehouse_id, month, confirm_unscored } = req.body as { warehouse_id: string; month: string; confirm_unscored?: boolean }
  if (!whAllowed(req, warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  if (month > monthOfDay(todayVN())) return fail(res, 400, 'VALIDATION', 'Chưa tới tháng này — không chốt trước được')
  const view = await monthView(warehouse_id, month)
  if (view.status === 'closed') return fail(res, 409, 'KPI_ALREADY_CLOSED', `Tháng ${month} đã được chốt`)
  if (!view.ruleset) return fail(res, 409, 'KPI_NO_RULESET', `Chưa có bộ luật cho tháng ${month}`)
  // E14: người chưa chấm thưởng năng lực = 0 điểm thưởng; liệt kê để người chốt xác nhận
  if (view.unscored_bonus > 0 && view.ruleset.params.bonus.max_points > 0 && confirm_unscored !== true) {
    const names = view.rows.filter(r => !r.excluded && !r.bonus_scored).map(r => r.name)
    return res.status(409).json({ success: false, error: { code: 'KPI_UNSCORED_BONUS', message: `${names.length} người chưa chấm thưởng năng lực (tính là 0): ${names.slice(0, 15).join(', ')}${names.length > 15 ? '…' : ''}` }, data: { names } })
  }
  const { data, error } = await db.rpc('kpi_close_month', { p_wh: warehouse_id, p_month: month, p_scores: snapshotOf(view), p_by: resolveActorName(req) ?? '' })
  if (error) return fail(res, error)
  return ok(res, { month, rows: data })
}

export async function reopenMonth(req: Request, res: Response) {
  const { warehouse_id, month, reason } = req.body as { warehouse_id: string; month: string; reason: string }
  if (!whAllowed(req, warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  const { error } = await db.rpc('kpi_reopen_month', { p_wh: warehouse_id, p_month: month, p_reason: reason, p_by: resolveActorName(req) ?? '' })
  if (error) return fail(res, error)
  return ok(res, { month })
}

// ════ SỔ SỰ VIỆC ════════════════════════════════════════════════════════════════════════════════════════════════════
const EVENT_SELECT = 'id, employee_id, warehouse_id, event_date, month, kind, criterion_id, criterion_name, group_id, group_name, rule_id, level_code, suggested_level, intentional, repeat_index, override_reason, description, photo_path, status, decided_by_name, decided_at, decision_note, feedback, feedback_at, batch_id, source, created_by, created_by_name, created_at, updated_at'

export async function listEvents(req: Request, res: Response) {
  const q = req.query as { warehouse_id: string; month?: string; status?: string; employee_id?: string; from?: string; to?: string }
  if (!whAllowed(req, q.warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  const rows = await fetchAllRowsParallel(() => {
    let x = db.from('kpi_events').select(EVENT_SELECT).eq('warehouse_id', q.warehouse_id).order('event_date', { ascending: false }).order('id')
    if (q.month) x = x.eq('month', q.month)
    if (q.from) x = x.gte('event_date', q.from)
    if (q.to) x = x.lte('event_date', q.to)
    if (q.status) x = x.eq('status', q.status)
    if (q.employee_id) x = x.eq('employee_id', q.employee_id)
    return x
  }) as { employee_id: string }[]
  const emps = await employeesById([...new Set(rows.map(r => r.employee_id))])
  return ok(res, rows.map(r => ({ ...r, employee: emps.get(r.employee_id) ?? null })))
}

/** Đếm lỗi trước đó cùng người, cùng tiêu chí trong cửa sổ tái phạm (không tính lỗi bị từ chối — D12). */
async function priorViolations(employeeId: string, criterionId: string, eventDay: string, windowStart: string | null) {
  if (!windowStart) return [] as { id: string; event_date: string; level_code: string | null }[]
  const { data, error } = await db.from('kpi_events').select('id, event_date, level_code')
    .eq('employee_id', employeeId).eq('criterion_id', criterionId).eq('kind', 'violation').neq('status', 'rejected')
    .gte('event_date', windowStart).lt('event_date', eventDay).order('event_date')
  if (error) throw error
  return data ?? []
}

export async function suggestEvent(req: Request, res: Response) {
  const q = req.query as unknown as { employee_id: string; criterion_id: string; event_date: string; intentional?: boolean }
  const [emps, sets, rulesets] = await Promise.all([employeesById([q.employee_id]), loadCriteriaSets(), loadRulesets()])
  const emp = emps.get(q.employee_id)
  if (!emp || !whAllowed(req, emp.warehouse_id)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy nhân viên trong phạm vi kho')
  const rs = rulesetFor(rulesets, monthOfDay(q.event_date))
  if (!rs) return fail(res, 409, 'KPI_NO_RULESET', 'Chưa có bộ luật cho tháng này')
  const crit = setOfTitle(sets, emp.job_title_id)?.groups.flatMap(g => g.criteria).find(c => c.id === q.criterion_id)
  if (!crit) return fail(res, 400, 'VALIDATION', 'Tiêu chí không thuộc chức danh của nhân viên')
  const prior = await priorViolations(emp.id, crit.id, q.event_date, repeatWindowStart(rs.params, q.event_date))
  const s = suggestLevel(rs.params, crit.default_level, String(q.intentional) === 'true', prior.length)
  return ok(res, { suggested: s.code, repeat_index: s.repeatIndex, steps: s.steps, prior, levels: rs.params.levels, unacked: await unackedRule(emp.id, crit.rule_id) })
}

/** B10: người chưa xác nhận quy định gắn với tiêu chí — chỉ để hiện dòng nhắc, lỗi vẫn tính. */
async function unackedRule(employeeId: string, ruleId: string | null): Promise<boolean> {
  if (!ruleId) return false
  const { data: r } = await db.from('hr_rules').select('version').eq('id', ruleId).maybeSingle()
  if (!r) return false
  const { count } = await db.from('hr_rule_acks').select('id', { count: 'exact', head: true }).eq('rule_id', ruleId).eq('version', r.version).eq('employee_id', employeeId)
  return (count ?? 0) === 0
}

type EventBody = {
  employee_ids: string[]; event_date: string; kind: 'violation' | 'commend'; criterion_id?: string | null; level_code?: string | null
  intentional?: boolean; override_reason?: string | null; description?: string | null; photo_path?: string | null
}
export async function createEvents(req: Request, res: Response) {
  const b = req.body as EventBody
  if (b.event_date > todayVN()) return fail(res, 400, 'VALIDATION', 'Ngày sự việc không được ở tương lai')
  // 22/12 (đóng vai vận hành): người có quyền duyệt tự khen mình ⇒ lên 110 điểm, hạng 1. Như nghỉ phép: không tự chấm cho mình.
  if (b.kind === 'commend' && b.employee_ids.includes(String(req.user?.sub))) return fail(res, 403, 'KPI_SELF', 'Không tự ghi khen cho chính mình — nhờ cấp trên ghi')
  const month = monthOfDay(b.event_date)
  const [emps, sets, rulesets] = await Promise.all([employeesById([...new Set(b.employee_ids)]), loadCriteriaSets(), loadRulesets()])
  const rs = rulesetFor(rulesets, month)
  if (!rs) return fail(res, 409, 'KPI_NO_RULESET', `Chưa có bộ luật cho tháng ${month}`)
  const canApprove = hasPerm(req, 'staff_kpi', 'approve')
  const now = new Date().toISOString()
  const actor = resolveActorName(req)
  const batch = b.employee_ids.length > 1 ? randomUUID() : null
  const enabledCache = new Map<string, boolean>()
  const rows = []
  for (const empId of new Set(b.employee_ids)) {
    const emp = emps.get(empId)
    if (!emp || !emp.warehouse_id || !whAllowed(req, emp.warehouse_id)) return fail(res, 403, 'FORBIDDEN', 'Có nhân viên ngoài phạm vi kho được giao')
    if (!enabledCache.has(emp.warehouse_id)) enabledCache.set(emp.warehouse_id, await warehouseEnabled(emp.warehouse_id))
    if (!enabledCache.get(emp.warehouse_id)) return fail(res, 409, 'KPI_DISABLED', `Kho của ${emp.name} chưa bật Quy định & KPI`)
    const set = setOfTitle(sets, emp.job_title_id)
    if (!set) return fail(res, 409, 'KPI_NO_CRITERIA', `${emp.name}: chức danh chưa có bảng tiêu chí KPI`)
    const base = {
      id: randomUUID(), employee_id: emp.id, warehouse_id: emp.warehouse_id, event_date: b.event_date, month, kind: b.kind,
      description: b.description?.trim() || null, photo_path: b.photo_path || null, batch_id: batch, source: 'app',
      created_by: actorUuid(req), created_by_name: actor, updated_at: now,
    }
    if (b.kind === 'commend') {
      const needs = rs.params.commend.needs_approval && !canApprove
      rows.push({ ...base, status: needs ? 'pending' : 'approved', ...(needs ? {} : { decided_by_name: actor, decided_at: now }) })
      continue
    }
    const group = set.groups.find(g => g.criteria.some(c => c.id === b.criterion_id))
    const crit = group?.criteria.find(c => c.id === b.criterion_id)
    if (!group || !crit || !crit.is_active) return fail(res, 400, 'VALIDATION', `${emp.name}: tiêu chí không thuộc chức danh của nhân viên`)
    if (crit.is_other && !base.description) return fail(res, 400, 'VALIDATION', 'Tiêu chí "khác" phải mô tả sự việc')
    const prior = await priorViolations(emp.id, crit.id, b.event_date, repeatWindowStart(rs.params, b.event_date))
    const sug = suggestLevel(rs.params, crit.default_level, b.intentional === true, prior.length)
    const level = b.level_code || sug.code
    const lv = levelOf(rs.params, level)
    if (!lv) return fail(res, 400, 'VALIDATION', `Mức "${level}" không có trong bộ luật`)
    if (level !== sug.code && !b.override_reason?.trim()) return fail(res, 400, 'KPI_OVERRIDE_REASON', `${emp.name}: chọn mức khác mức gợi ý (${levelOf(rs.params, sug.code)?.name}) phải ghi lý do`)
    const needs = lv.needs_approval && !canApprove
    rows.push({
      ...base, criterion_id: crit.id, criterion_name: crit.name, group_id: group.id, group_name: group.name, rule_id: crit.rule_id,
      level_code: level, suggested_level: sug.code, intentional: b.intentional === true, repeat_index: sug.repeatIndex,
      override_reason: level !== sug.code ? b.override_reason?.trim() ?? null : null,
      status: needs ? 'pending' : 'approved', ...(needs ? {} : { decided_by_name: actor, decided_at: now }),
    })
  }
  const { data, error } = await db.from('kpi_events').insert(rows).select('id, employee_id, status, level_code')
  if (error) return fail(res, error)
  return ok(res, data ?? [])
}

async function eventInScope(req: Request, id: string) {
  const { data, error } = await db.from('kpi_events').select('id, warehouse_id, status, employee_id, month, created_by, created_at, kind').eq('id', id).maybeSingle()
  if (error) throw error
  if (!data || !whAllowed(req, data.warehouse_id)) return null
  return data
}

export async function decideEvent(req: Request, res: Response) {
  const id = String(req.params.id)
  const b = req.body as { decision: 'approve' | 'reject'; level_code?: string | null; note?: string | null }
  const ev = await eventInScope(req, id)
  if (!ev) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy sự việc trong phạm vi kho')
  if (ev.employee_id === req.user?.sub) return fail(res, 403, 'KPI_SELF', 'Không tự duyệt hay huỷ sự việc của chính mình — nhờ cấp trên')
  if (ev.status === 'rejected') return fail(res, 409, 'KPI_ALREADY_REJECTED', 'Sự việc đã bị huỷ')
  if (b.decision === 'approve' && ev.status === 'approved' && !b.level_code) return fail(res, 409, 'KPI_ALREADY_APPROVED', 'Sự việc đã được duyệt')
  const patch: { status: string; decided_by_name: string | null; decided_at: string; decision_note: string | null; updated_at: string; level_code?: string } = {
    status: b.decision === 'approve' ? 'approved' : 'rejected', decided_by_name: resolveActorName(req), decided_at: new Date().toISOString(),
    decision_note: b.note?.trim() || null, updated_at: new Date().toISOString(),
  }
  if (b.decision === 'approve' && b.level_code && ev.kind === 'violation') {
    const rs = rulesetFor(await loadRulesets(), ev.month)
    if (!rs || !levelOf(rs.params, b.level_code)) return fail(res, 400, 'VALIDATION', 'Mức không có trong bộ luật')
    patch.level_code = b.level_code
  }
  // Ghi có điều kiện "trạng thái vẫn như lúc đọc": hai người duyệt cùng lúc thì người sau nhận 409
  const { data, error } = await db.from('kpi_events').update(patch).eq('id', id).eq('status', ev.status).select('id, status, level_code')
  if (error) return fail(res, error)
  if (!data?.length) return fail(res, 409, 'KPI_CHANGED', 'Sự việc vừa được người khác xử lý — tải lại trang')
  return ok(res, data[0])
}

export async function deleteEvent(req: Request, res: Response) {
  const id = String(req.params.id)
  const ev = await eventInScope(req, id)
  if (!ev) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy sự việc trong phạm vi kho')
  if (ev.status !== 'pending') return fail(res, 409, 'KPI_NOT_PENDING', 'Chỉ xoá được sự việc đang chờ duyệt — sự việc đã duyệt thì dùng "Huỷ" để giữ lịch sử')
  if (ev.created_by !== actorUuid(req) && !hasPerm(req, 'staff_kpi', 'approve')) return fail(res, 403, 'FORBIDDEN', 'Chỉ người ghi hoặc người duyệt mới xoá được')
  const { data, error } = await db.from('kpi_events').delete().eq('id', id).eq('status', 'pending').select('id')
  if (error) return fail(res, error)
  if (!data?.length) return fail(res, 409, 'KPI_CHANGED', 'Sự việc vừa được người khác xử lý — tải lại trang')
  return ok(res, { id })
}

/** D11: người bị ghi lỗi gửi giải trình trong số ngày cấu hình — chỉ sự việc của CHÍNH MÌNH. */
export async function feedbackEvent(req: Request, res: Response) {
  const id = String(req.params.id)
  const { data: ev, error } = await db.from('kpi_events').select('id, employee_id, month, created_at, status').eq('id', id).maybeSingle()
  if (error) return fail(res, error)
  if (!ev || ev.employee_id !== req.user?.sub) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy sự việc của bạn')
  const rs = rulesetFor(await loadRulesets(), ev.month)
  const days = rs?.params.feedback_days ?? 3
  if (Date.now() - Date.parse(ev.created_at) > days * 86_400_000) return fail(res, 409, 'KPI_FEEDBACK_CLOSED', `Đã quá ${days} ngày gửi giải trình`)
  const { data, error: uErr } = await db.from('kpi_events').update({ feedback: String(req.body.feedback).trim(), feedback_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', id).eq('employee_id', ev.employee_id).select('id')
  if (uErr) return fail(res, uErr)
  if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy sự việc của bạn')
  return ok(res, { id })
}

// ════ THƯỞNG NĂNG LỰC · KPI NHÓM · LOẠI TRỪ ══════════════════════════════════════════════════════════════════════════
export async function putBonus(req: Request, res: Response) {
  const b = req.body as { employee_id: string; month: string; items: BonusItem[] }
  if (b.employee_id === req.user?.sub) return fail(res, 403, 'KPI_SELF', 'Không tự chấm thưởng cho chính mình — nhờ cấp trên')
  if (b.month > monthOfDay(todayVN())) return fail(res, 400, 'VALIDATION', 'Chưa tới tháng này — không chấm thưởng trước')
  const emp = (await employeesById([b.employee_id])).get(b.employee_id)
  if (!emp?.warehouse_id || !whAllowed(req, emp.warehouse_id)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy nhân viên trong phạm vi kho')
  const rs = rulesetFor(await loadRulesets(), b.month)
  if (!rs) return fail(res, 409, 'KPI_NO_RULESET', `Chưa có bộ luật cho tháng ${b.month}`)
  for (const it of b.items) {
    if (!it.example.trim()) return fail(res, 400, 'VALIDATION', 'Mỗi tiêu chí thưởng phải ghi ví dụ cụ thể')
    if (rs.params.bonus.mode === 'criteria' && !rs.params.bonus.criteria.some(c => c.code === it.code)) return fail(res, 400, 'VALIDATION', `Tiêu chí thưởng "${it.code}" không có trong bộ luật`)
  }
  if (!b.items.length) {
    const { error } = await db.from('kpi_bonus').delete().eq('employee_id', emp.id).eq('month', b.month)
    if (error) return fail(res, error)
    return ok(res, { employee_id: emp.id, month: b.month, points: 0 })
  }
  const points = bonusPointsOf(rs.params, b.items)
  const { data, error } = await db.from('kpi_bonus').upsert({
    id: randomUUID(), employee_id: emp.id, warehouse_id: emp.warehouse_id, month: b.month, items: b.items, points,
    scored_by_name: resolveActorName(req), updated_at: new Date().toISOString(),
  }, { onConflict: 'employee_id,month' }).select('employee_id, month, points')
  if (error) return fail(res, error)
  return ok(res, data?.[0] ?? null)
}

export async function putTeamResult(req: Request, res: Response) {
  const b = req.body as { team_id: string; month: string; values: Record<string, number>; note?: string | null }
  const [team] = (await loadTeams(null)).filter(t => t.id === b.team_id)
  if (!team || !whAllowed(req, team.warehouse_id)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy nhóm trong phạm vi kho')
  const met = teamMet(team.metrics, b.values)
  if (met === null) return fail(res, 400, 'VALIDATION', 'Nhập đủ số của mọi chỉ tiêu')
  const { data, error } = await db.from('kpi_team_results').upsert({
    id: randomUUID(), team_id: team.id, warehouse_id: team.warehouse_id, month: b.month, values: b.values, met,
    note: b.note?.trim() || null, entered_by_name: resolveActorName(req), updated_at: new Date().toISOString(),
  }, { onConflict: 'team_id,month' }).select('team_id, month, met')
  if (error) return fail(res, error)
  return ok(res, data?.[0] ?? null)
}

export async function putExclusion(req: Request, res: Response) {
  const b = req.body as { employee_id: string; month: string; reason: string }
  const emp = (await employeesById([b.employee_id])).get(b.employee_id)
  if (!emp?.warehouse_id || !whAllowed(req, emp.warehouse_id)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy nhân viên trong phạm vi kho')
  const { error } = await db.from('kpi_month_exclusions').upsert({
    employee_id: emp.id, month: b.month, warehouse_id: emp.warehouse_id, reason: b.reason.trim(), created_by_name: resolveActorName(req), updated_at: new Date().toISOString(),
  }, { onConflict: 'employee_id,month' })
  if (error) return fail(res, error)
  return ok(res, { employee_id: emp.id, month: b.month })
}

export async function deleteExclusion(req: Request, res: Response) {
  const { employee_id, month } = req.query as { employee_id: string; month: string }
  const emp = (await employeesById([employee_id])).get(employee_id)
  if (!emp?.warehouse_id || !whAllowed(req, emp.warehouse_id)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy nhân viên trong phạm vi kho')
  const { error } = await db.from('kpi_month_exclusions').delete().eq('employee_id', employee_id).eq('month', month)
  if (error) return fail(res, error)
  return ok(res, { employee_id, month })
}

// ════ ĐIỂM CỦA TÔI (G1–G2) — chỉ dữ liệu của chính người đăng nhập ═══════════════════════════════════════════════════
export async function getMine(req: Request, res: Response) {
  const me = req.user?.sub
  if (!me) return fail(res, 401, 'UNAUTHORIZED', 'Chưa đăng nhập')
  const year = Number((req.query as { year?: string }).year) || Number(todayVN().slice(0, 4))
  const emp = (await employeesById([me])).get(me)
  if (!emp?.warehouse_id || !(await warehouseEnabled(emp.warehouse_id))) return ok(res, { enabled: false })
  const sets = await loadCriteriaSets()
  const set = setOfTitle(sets, emp.job_title_id)
  if (!set) return ok(res, { enabled: false })
  const curMonth = monthOfDay(todayVN())
  const [period, events, bonus, current] = await Promise.all([
    periodView(emp.warehouse_id, year, null),
    db.from('kpi_events').select(EVENT_SELECT).eq('employee_id', me).gte('month', `${year}-01`).lte('month', `${year}-12`).order('event_date', { ascending: false }),
    db.from('kpi_bonus').select('month, items, points').eq('employee_id', me).gte('month', `${year}-01`).lte('month', `${year}-12`),
    curMonth.startsWith(String(year)) ? monthView(emp.warehouse_id, curMonth) : Promise.resolve(null),
  ])
  if (events.error) return fail(res, events.error)
  if (bonus.error) return fail(res, bonus.error)
  const mineP = period.rows.find(r => r.employee_id === me) ?? null
  const mineC = current?.rows.find(r => r.employee_id === me) ?? null
  return ok(res, {
    enabled: true, year, employee: { id: emp.id, name: emp.name, employee_code: emp.employee_code }, criteria_set: { id: set.id, name: set.name },
    months: period.months, closed: period.closed, period: mineP,
    current: mineC ? { month: curMonth, status: current?.status, total: mineC.total, breakdown: mineC.breakdown, rank: mineC.rank, peers: current?.rows.filter(r => r.criteria_set_id === mineC.criteria_set_id && r.total !== null).length ?? 0 } : null,
    events: events.data ?? [], bonus: bonus.data ?? [], ruleset: period.ruleset,
  })
}
