import { Request, Response } from 'express'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../../utils/pagination'
import { layoutSkillsDetailed, layoutJobTitleIds, whInHrScope, hrScopeWhIds, HR_WH_DENY } from './layoutController'
import { loadShiftRuleMap } from './shiftRuleController'
import { isDay } from '../../utils/dates'

type ReqUser = { sub?: string; name?: string }
const userOf = (req: Request): ReqUser => (req as { user?: ReqUser }).user ?? {}
const now = () => new Date().toISOString()

/**
 * Lấy phiếu phân công + gác PHẠM VI KHO. Trả null nếu đã trả lời lỗi.
 * Cả controller này trước đây không đọc `warehouse_ids` lần nào: tài khoản chỉ có kho B mở được
 * phiếu của kho A kèm danh sách tên nhân sự kho A (đo 06/09, gói QA 51 phép [65]).
 */
/** G7-02 (14/12, rà Gemini nhóm 7): người gán TAY vào phiếu phải được giao kho của phiếu — cùng luật pool ứng viên của xếp tự động
 *  (UserWarehouseAccess của kho phiếu). Bản cũ chỉ kiểm phiếu thuộc phạm vi người bấm, nên gán được nhân sự kho khác. Trả câu lỗi hoặc null. */
async function employeeNotInSheetWarehouse(employeeId: string, warehouseId: string): Promise<string | null> {
  const { data } = await supabase.from('UserWarehouseAccess').select('employee_id').eq('employee_id', employeeId).eq('warehouse_id', warehouseId).limit(1)
  return (data ?? []).length ? null : 'Nhân viên này không được giao kho của phiếu — không gán vào phiếu được'
}

async function sheetInScope(req: Request, res: Response, id: string): Promise<{ id: string; warehouse_id: string; layout_id: string | null; status: string } | null> {
  const { data } = await supabase.from('WorkAssignmentSheet')
    .select('id, warehouse_id, layout_id, status').eq('id', id).maybeSingle()
  if (!data) { fail(res, 'Không tìm thấy phiếu', 404); return null }
  const row = data as { id: string; warehouse_id: string; layout_id: string | null; status: string }
  if (!whInHrScope(req, row.warehouse_id)) { fail(res, HR_WH_DENY, 403); return null }
  return row
}

// .in() trên danh sách id lớn: chunk 300 (URL dài) + phân trang từng chunk (cap ~1000/response)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchByChunks(ids: string[], make: (chunk: string[]) => any): Promise<any[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = []
  for (let i = 0; i < ids.length; i += 300)
    out.push(...await fetchAllRowsParallel(() => make(ids.slice(i, i + 300))))
  return out
}

const SHEET_SELECT = 'id, work_date, warehouse_id, layout_id, status, note, published_at, created_at, updated_at, created_by, updated_by'

// Vị trí (skill) của phiếu = skill trong layout. Trả {id: skill_id, name, shift_tag, sort_order, job_title}
async function sheetSkills(layout_id: string | null) {
  if (!layout_id) return [] as { id: string; name: string; shift_tag: string | null; sort_order: number; job_title: string | null }[]
  const rows = await layoutSkillsDetailed(layout_id)
  return rows.map(r => ({ id: r.skill_id, name: r.name, shift_tag: r.shift_tag, sort_order: r.sort_order, job_title: r.job_title }))
}

// ─── List phiếu phân công ───────────────────────────────────────────────────
export async function listSheets(req: Request, res: Response) {
  try {
    const { warehouse_id, layout_id, date_from, date_to, status } = req.query as Record<string, string>
    const myWhs = hrScopeWhIds(req)
    if (warehouse_id && !whInHrScope(req, warehouse_id)) return fail(res, HR_WH_DENY, 403)
    if (myWhs && !myWhs.length) return ok(res, [])
    // Phân trang né cap ~1000 dòng/response (khoảng ngày rộng × nhiều layout dễ vượt)
    const data = await fetchAllRowsParallel(() => {
      let q = supabase.from('WorkAssignmentSheet').select(SHEET_SELECT).order('work_date', { ascending: false }).order('id')
      if (warehouse_id) q = q.eq('warehouse_id', warehouse_id)
      else if (myWhs) q = q.in('warehouse_id', myWhs)
      if (layout_id)    q = q.eq('layout_id', layout_id)
      if (status)       q = q.eq('status', status)
      if (date_from)    q = q.gte('work_date', date_from)
      if (date_to)      q = q.lte('work_date', date_to)
      return q
    })

    const sheets = (data ?? []) as { id: string; layout_id: string | null; warehouse_id: string }[]
    if (!sheets.length) return ok(res, [])
    const ids = sheets.map(s => s.id)
    // tên layout
    const lIds = [...new Set(sheets.map(s => s.layout_id).filter(Boolean))] as string[]
    const layouts = await fetchAllByIdChunks(lIds, chunk => supabase.from('WorkLayout').select('id, name').in('id', chunk).order('id')) as { id: string; name: string }[]
    const lMap = new Map(layouts.map(l => [l.id, l.name]))
    // tên kho
    const wIds = [...new Set(sheets.map(s => s.warehouse_id).filter(Boolean))]
    const whs = await fetchAllByIdChunks(wIds, chunk => supabase.from('Warehouse').select('id, name').in('id', chunk).order('id')) as { id: string; name: string }[]
    const wMap = new Map(whs.map(w => [w.id, w.name]))

    // đếm demand + assignment cho từng sheet — phân trang (khoảng ngày rộng × NV/ngày dễ >1000 → đếm thiếu)
    const [demands, asgs] = await Promise.all([
      fetchAllByIdChunks(ids, chunk => supabase.from('WorkAssignmentDemand')
        .select('sheet_id, required_count').in('sheet_id', chunk).order('id')),
      fetchAllByIdChunks(ids, chunk => supabase.from('WorkAssignment')
        .select('sheet_id, status').in('sheet_id', chunk).order('id')),
    ])
    const demandBy = new Map<string, number>()
    for (const d of (demands ?? []) as { sheet_id: string; required_count: number }[])
      demandBy.set(d.sheet_id, (demandBy.get(d.sheet_id) ?? 0) + d.required_count)
    const asgBy = new Map<string, number>()
    const leaveBy = new Map<string, number>()
    for (const a of (asgs ?? []) as { sheet_id: string; status: string }[]) {
      if (a.status === 'ASSIGNED') asgBy.set(a.sheet_id, (asgBy.get(a.sheet_id) ?? 0) + 1)
      else if (a.status === 'LEAVE') leaveBy.set(a.sheet_id, (leaveBy.get(a.sheet_id) ?? 0) + 1)
    }

    return ok(res, sheets.map(s => ({
      ...s,
      layout_name: s.layout_id ? lMap.get(s.layout_id) ?? null : null,
      warehouse_name: wMap.get(s.warehouse_id) ?? null,
      total_required: demandBy.get(s.id) ?? 0,
      total_assigned: asgBy.get(s.id) ?? 0,
      total_on_leave: leaveBy.get(s.id) ?? 0,
    })))
  } catch (e) { return fail(res, String(e)) }
}

// ─── Chi tiết phiếu ─────────────────────────────────────────────────────────
export async function getSheet(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await sheetInScope(req, res, id))) return
    const { data: sheet, error } = await supabase.from('WorkAssignmentSheet').select(SHEET_SELECT).eq('id', id).maybeSingle()
    if (error) return fail(res, error)
    if (!sheet) return fail(res, 'Không tìm thấy phiếu', 404)

    // kho đông: một phiếu có thể > 1.000 dòng (cả người chưa phân) — đọc đủ trang, tra tên theo lô 300
    const [{ data: demands }, asgs, skills] = await Promise.all([
      supabase.from('WorkAssignmentDemand').select('id, skill_id, required_count, note').eq('sheet_id', id),
      fetchAllRowsParallel(() => supabase.from('WorkAssignment').select('id, employee_id, skill_id, status, is_manual, note').eq('sheet_id', id).order('id')),
      sheetSkills((sheet as { layout_id: string | null }).layout_id),
    ])

    // gắn thông tin NV
    const empIds = [...new Set(((asgs ?? []) as { employee_id: string }[]).map(a => a.employee_id))]
    const emps = await fetchAllByIdChunks(empIds, chunk => supabase.from('Employee').select('id, name, employee_code, job_title_id').in('id', chunk).order('id')) as { id: string; name: string; employee_code: string; job_title_id: string | null }[]
    const jtIds = [...new Set((emps ?? []).map((e: { job_title_id: string | null }) => e.job_title_id).filter(Boolean))] as string[]
    const { data: jts } = jtIds.length ? await supabase.from('JobTitle').select('id, name').in('id', jtIds) : { data: [] }
    const jtMap  = new Map((jts ?? []).map((j: { id: string; name: string }) => [j.id, j.name]))
    const empMap = new Map((emps ?? []).map((e: { id: string; name: string; employee_code: string; job_title_id: string | null }) =>
      [e.id, { id: e.id, name: e.name, employee_code: e.employee_code, job_title: e.job_title_id ? jtMap.get(e.job_title_id) ?? null : null }]))

    const layoutId = (sheet as { layout_id: string | null }).layout_id
    const { data: layout } = layoutId ? await supabase.from('WorkLayout').select('name').eq('id', layoutId).maybeSingle() : { data: null }

    return ok(res, {
      ...sheet,
      layout_name: (layout as { name: string } | null)?.name ?? null,
      skills: skills ?? [],
      demands: demands ?? [],
      assignments: ((asgs ?? []) as { employee_id: string }[]).map(a => ({ ...a, employee: empMap.get(a.employee_id) ?? null })),
    })
  } catch (e) { return fail(res, String(e)) }
}

// ─── Tạo / cập nhật phiếu (upsert theo ngày + layout) + demands ─────────────
export async function upsertSheet(req: Request, res: Response) {
  try {
    const u = userOf(req)
    const { layout_id, work_date, note, demands, create_only } = req.body as {
      layout_id?: string; work_date?: string; note?: string; create_only?: boolean
      demands?: { skill_id: string; required_count: number; note?: string }[]
    }
    if (!layout_id || !work_date) return fail(res, 'layout_id, work_date là bắt buộc', 400)
    if (!isDay(work_date)) return fail(res, 'Ngày làm việc phải theo dạng NĂM-THÁNG-NGÀY (2026-09-07) và là ngày có thật', 400)

    if (demands !== undefined && !Array.isArray(demands)) return fail(res, 'demands phải là mảng vị trí', 400)
    // kho lấy từ layout
    const { data: layout } = await supabase.from('WorkLayout').select('id, warehouse_id').eq('id', layout_id).maybeSingle()
    if (!layout) return fail(res, 'Không tìm thấy layout', 404)
    if (!whInHrScope(req, (layout as { warehouse_id: string }).warehouse_id)) return fail(res, HR_WH_DENY, 403)

    // Một giao dịch: tìm-hoặc-tạo phiếu (mỗi layout 1 phiếu/ngày) + thay yêu cầu vị trí. Phiếu ĐÃ PHÁT HÀNH bị khoá (409 SHEET_PUBLISHED),
    // create_only mà đã có ⇒ 409 SHEET_EXISTS. Tạo mới không gửi demands ⇒ đổ từ layout.
    const { data: r, error } = await supabase.rpc('hr_sheet_upsert', {
      p_layout: layout_id, p_date: work_date, p_create_only: create_only === true, p_set_note: note !== undefined, p_note: note ?? null,
      p_demands: demands ?? null, p_actor: u.name || null,
    })
    if (error) return fail(res, error)
    if (!r) return fail(res, 'Không tìm thấy layout', 404)
    const { id: sheetId, is_new: isNew } = r as { id: string; is_new: boolean }
    return ok(res, { id: sheetId }, isNew ? 201 : 200)
  } catch (e) { return fail(res, String(e)) }
}

// ─── Tự xếp người (greedy) ──────────────────────────────────────────────────
export async function autoAssign(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await sheetInScope(req, res, id))) return
    const { data: sheet } = await supabase.from('WorkAssignmentSheet').select(SHEET_SELECT).eq('id', id).maybeSingle()
    if (!sheet) return fail(res, 'Không tìm thấy phiếu', 404)
    const { warehouse_id, layout_id, work_date } = sheet as { warehouse_id: string; layout_id: string | null; work_date: string }
    if (!layout_id) return fail(res, 'Phiếu chưa gắn layout', 400)
    if ((sheet as { status: string }).status === 'PUBLISHED') return fail(res, 'Phiếu đã phát hành — Hoàn tác trước khi xếp lại', 409)

    // CHIẾM phiếu nguyên tử (CAS trên updated_at): 2 lượt auto-xếp cùng phiếu đồng thời
    // delete-then-insert chồng nhau → dòng trùng/thiếu. Chỉ lượt CAS thắng được chạy.
    const { data: claimed } = await supabase.from('WorkAssignmentSheet')
      .update({ updated_at: now() })
      .eq('id', id).eq('updated_at', (sheet as { updated_at: string }).updated_at)
      .select('updated_at')
    if (!claimed?.length) return fail(res, 'Phiếu đang được người khác thao tác — tải lại rồi thử lại', 409)
    let claim = (claimed[0] as { updated_at: string }).updated_at   // hr_sheet_apply_auto so lại mốc này: ai sửa / phát hành phiếu trong lúc máy tính thì lượt này bỏ

    // Gộp lưu yêu cầu vào luôn (1 round-trip): nếu body có demands → cập nhật trước khi xếp
    const bodyDemands = (req.body as { demands?: { skill_id: string; required_count: number; note?: string }[] })?.demands
    if (Array.isArray(bodyDemands)) {
      const { layout_id: lid, work_date: wd } = sheet as { layout_id: string; work_date: string }
      const { error: dmErr } = await supabase.rpc('hr_sheet_upsert', { p_layout: lid, p_date: wd, p_create_only: false, p_set_note: false, p_note: null, p_demands: bodyDemands, p_actor: userOf(req).name || null })
      if (dmErr) return fail(res, dmErr)
      const { data: again, error: agErr } = await supabase.from('WorkAssignmentSheet').select('updated_at').eq('id', id).single()
      if (agErr) return fail(res, agErr)
      claim = (again as { updated_at: string }).updated_at
    }

    const { data: demands } = await supabase.from('WorkAssignmentDemand').select('skill_id, required_count').eq('sheet_id', id)
    const demandList = (demands ?? []) as { skill_id: string; required_count: number }[]
    if (!demandList.length) return fail(res, 'Phiếu chưa có yêu cầu vị trí nào', 400)

    // ── 1. Skill thuộc layout (phạm vi vị trí) ──
    const layoutSkills = await layoutSkillsDetailed(layout_id)
    const scopeSkillIds = new Set(layoutSkills.map(s => s.skill_id))

    // ── 2. Ứng viên: NV có quyền truy cập kho + có ≥1 skill trong layout + đang hoạt động ──
    // Phân trang/chunk toàn bộ (NV × skill >1000 → pool ứng viên bị cắt âm thầm → auto-xếp thiếu người)
    const waRows = await fetchAllRowsParallel(() => supabase.from('UserWarehouseAccess')
      .select('employee_id').eq('warehouse_id', warehouse_id).order('id'))
    const accessSet = new Set((waRows ?? []).map((r: { employee_id: string }) => r.employee_id))
    const esRows = scopeSkillIds.size
      ? await fetchAllRowsParallel(() => supabase.from('EmployeeSkill')
          .select('employee_id, skill_id, priority').in('skill_id', [...scopeSkillIds]).order('id'))
      : [] as { employee_id: string; skill_id: string; priority: number }[]
    const empWithSkill = [...new Set(((esRows ?? []) as { employee_id: string }[]).map(r => r.employee_id))].filter(eid => accessSet.has(eid))
    const emps = empWithSkill.length
      ? await fetchByChunks(empWithSkill, chunk => supabase.from('Employee')
          .select('id, job_title_id').in('id', chunk).eq('is_active', true).is('deleted_at', null).order('id'))
      : [] as { id: string; job_title_id: string | null }[]
    // pool theo chức danh trong layout (nếu layout có khai báo chức danh) — "gọi đúng người"
    const ljtSet = new Set(await layoutJobTitleIds(layout_id))
    const candidateIds = ((emps ?? []) as { id: string; job_title_id: string | null }[])
      .filter(e => ljtSet.size === 0 || (e.job_title_id != null && ljtSet.has(e.job_title_id)))
      .map(e => e.id)
    const candidateSet = new Set(candidateIds)

    // ── 3. Nghỉ phép đã duyệt phủ work_date ── (chunk candidateIds tránh URL dài + cap)
    const leaves = candidateIds.length
      ? await fetchByChunks(candidateIds, chunk => supabase.from('LeaveRequest').select('employee_id')
          .eq('status', 'APPROVED').lte('date_from', work_date).gte('date_to', work_date).in('employee_id', chunk).order('id'))
      : []
    const onLeave = new Set((leaves ?? []).map((l: { employee_id: string }) => l.employee_id))

    // ── 3b. Ca đã xếp của các ứng viên ở PHIẾU KHÁC: cả tháng + một ngày hai đầu (luật nghỉ giữa ca nhìn cả hôm trước lẫn hôm sau) ──
    const dayShift = (n: number) => { const d = new Date(`${work_date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
    const prevDate = dayShift(-1), nextDate = dayShift(1)
    const [yy, mm] = work_date.split('-').map(Number)
    const monthStart = `${work_date.slice(0, 7)}-01`, monthEnd = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10)
    const { data: hist, error: histErr } = candidateIds.length
      ? await supabase.rpc('hr_shift_history', { p_employees: candidateIds, p_from: prevDate < monthStart ? prevDate : monthStart, p_to: nextDate > monthEnd ? nextDate : monthEnd, p_exclude: id })
      : { data: [], error: null }
    if (histErr) return fail(res, histErr)
    const history = (hist ?? []) as { e: string; d: string; w: string; s: string | null; n: number }[]
    // Cùng ngày đã có việc ở phiếu khác (layout khác / kho khác) ⇒ máy không xếp thêm: một người không đứng hai nơi. Muốn kiêm thì quản lý xếp tay.
    const busyElsewhere = new Set(history.filter(h => h.d === work_date).map(h => h.e))
    const available = candidateIds.filter((eid: string) => !onLeave.has(eid) && !busyElsewhere.has(eid))

    // empSkills: empId -> Map(skillId -> priority) (chỉ NV ứng viên + skill trong layout)
    const empSkills = new Map<string, Map<string, number>>()
    for (const r of (esRows ?? []) as { employee_id: string; skill_id: string; priority: number }[]) {
      if (!candidateSet.has(r.employee_id) || !scopeSkillIds.has(r.skill_id)) continue
      const m = empSkills.get(r.employee_id) ?? new Map<string, number>()
      m.set(r.skill_id, r.priority)
      empSkills.set(r.employee_id, m)
    }

    // ── 4. Giữ các dòng xếp tay (is_manual) → khóa NV + giảm demand ──
    const prevAsg = await fetchAllRowsParallel(() => supabase.from('WorkAssignment').select('employee_id, skill_id, status, is_manual').eq('sheet_id', id).order('id'))
    const prevRows = (prevAsg ?? []) as { employee_id: string; skill_id: string | null; status: string; is_manual: boolean }[]
    // Đơn nghỉ duyệt SAU khi xếp tay: người đó thành "Nghỉ phép", chỗ xếp tay bỏ ra cho người khác (trước đây vừa được xếp vừa ghi nghỉ)
    const dropManual = [...new Set(prevRows.filter(a => a.is_manual && onLeave.has(a.employee_id)).map(a => a.employee_id))]
    const manualRows = prevRows.filter(a => a.is_manual && a.status === 'ASSIGNED' && a.skill_id && !onLeave.has(a.employee_id))
    // "Bỏ người này" (dòng thủ công UNASSIGNED) cũng là một QUYẾT ĐỊNH của người điều hành, y như
    // xếp tay — bản cũ chỉ khoá người được xếp tay nên bước xếp tự động vẫn nhặt họ vào, để lại
    // phiếu TỰ MÂU THUẪN: cùng một người vừa "bỏ" vừa "được xếp" (gói QA 51 phép [39]). Người đọc
    // phiếu không có cách nào biết dòng nào mới là thật.
    const lockedEmp = new Set([
      ...manualRows.map(a => a.employee_id),
      ...prevRows.filter(a => a.is_manual && a.status === 'UNASSIGNED' && !onLeave.has(a.employee_id)).map(a => a.employee_id),
    ])
    const remainingNeed = new Map<string, number>()
    for (const d of demandList) remainingNeed.set(d.skill_id, d.required_count)
    for (const a of manualRows) if (a.skill_id) remainingNeed.set(a.skill_id, (remainingNeed.get(a.skill_id) ?? 0) - 1)

    // ── 4b. Ràng buộc nghỉ giữa ca: ca ngày D-1 cấm 1 số ca ngày D (đọc từ ShiftRestRule) ──
    const shiftTagOf = new Map(layoutSkills.map(s => [s.skill_id, s.shift_tag]))
    const restRules = await loadShiftRuleMap()   // from_shift -> Set(to_shift bị cấm)
    const empPrevShifts = new Map<string, Set<string>>(), empNextShifts = new Map<string, Set<string>>()
    if (restRules.size) for (const h of history) {
      if (!h.s || (h.d !== prevDate && h.d !== nextDate)) continue
      const m = h.d === prevDate ? empPrevShifts : empNextShifts
      m.set(h.e, (m.get(h.e) ?? new Set<string>()).add(h.s))
    }
    const violatesRest = (eid: string, todayTag: string | null): boolean => {
      if (!todayTag) return false
      for (const f of empPrevShifts.get(eid) ?? []) if (restRules.get(f)?.has(todayTag)) return true
      for (const t of empNextShifts.get(eid) ?? []) if (restRules.get(todayTag)?.has(t)) return true   // lịch hôm sau đã xếp trước
      return false
    }

    // ── 4c. Tải tháng theo ca (để cân bằng công bằng) ──
    // Đếm số lần mỗi ứng viên đã được xếp từng shift_tag trong THÁNG của work_date,
    // cùng kho, mọi phiếu (DRAFT+PUBLISHED), trừ chính phiếu này. Dùng làm tie-breaker.
    const monthLoad = new Map<string, Map<string, number>>() // empId -> (shift_tag -> count)
    for (const h of history) {
      if (!h.s || h.w !== warehouse_id || h.d < monthStart || h.d > monthEnd) continue
      const m = monthLoad.get(h.e) ?? new Map<string, number>()
      m.set(h.s, (m.get(h.s) ?? 0) + Number(h.n))
      monthLoad.set(h.e, m)
    }
    const tagLoad = (eid: string, tag: string | null) => (tag ? (monthLoad.get(eid)?.get(tag) ?? 0) : 0)
    const caLoad = (eid: string) => tagLoad(eid, 'CA1') + tagLoad(eid, 'CA2') + tagLoad(eid, 'CA3')   // tổng ngày ĐI CA trong tháng
    const hcLoad = (eid: string) => tagLoad(eid, 'HC')
    const didCA3Yesterday = (eid: string) => (empPrevShifts.get(eid)?.has('CA3') ? 1 : 0)   // trực CA3 hôm qua → dư:nghỉ · đủ:CA2 · thiếu:CA3

    // ── 5. Ghép TỐI ĐA theo TẦNG ƯU TIÊN PHỦ + CÂN BẰNG ──
    // Tầng phủ: lấp CA1+CA2 trước → CA3 → HC. Thiếu người thì hụt rơi vào HC/CA3, KHÔNG hụt CA1/CA2.
    // Cân bằng: mỗi tầng xét người theo tải ÍT nhất của tầng đó (CA3 theo số CA3 → luân phiên ca đêm);
    //           tầng ca thêm tie-break tổng-ngày-đi-ca để cân "đi ca vs HC". Vẫn theo rule skill (priority) + nghỉ ca.
    const skillOrder = new Map(layoutSkills.map(s => [s.skill_id, s.sort_order]))
    const people = available.filter(eid => !lockedEmp.has(eid))
    const totalNeed = [...remainingNeed.values()].reduce((s, n) => s + Math.max(0, n), 0)
    const short   = people.length < totalNeed    // THIẾU người
    const surplus = people.length > totalNeed     // DƯ người
    const exact   = !short && !surplus            // vừa ĐỦ người = nhu cầu
    const slotsOfSkill = new Map<string, string[]>()
    for (const [sid, n] of remainingNeed) if (n > 0) slotsOfSkill.set(sid, Array.from({ length: n }, (_, k) => `${sid}#${k}`))
    const skillOfSlot = (slot: string) => slot.slice(0, slot.lastIndexOf('#'))
    // Vị trí KHÔNG KHAI CA (`Skill.shift_tag` rỗng) vẫn là vị trí cần người. Bản cũ trả null ở đây,
    // mà vòng ghép chỉ nhận slot có ca nằm trong `allow` ⇒ những vị trí đó KHÔNG BAO GIỜ được xếp:
    // màn hình báo "thiếu người" trong khi người rảnh đủ kỹ năng vẫn đứng đó (gói QA 51 phép [36]).
    // Cho nó một nhãn riêng để đi qua đúng bộ máy ghép, xếp ở tầng cuối cùng.
    const NO_SHIFT = '__NOSHIFT__'
    const tagOfSlot = (slot: string) => shiftTagOf.get(skillOfSlot(slot)) ?? NO_SHIFT
    // adjacency người → slot đủ điều kiện; trong 1 người: priority → (CA3 hôm qua: thiếu→ưu tiên CA3, đủ→ưu tiên CA2) → cân bằng từng-ca → thứ tự vị trí
    const adj = new Map<string, string[]>()
    for (const eid of people) {
      const sk = empSkills.get(eid)
      if (!sk) continue
      const wantCA3 = short && didCA3Yesterday(eid) === 1   // THIẾU người + trực CA3 hôm qua → làm tiếp CA3
      const wantCA2 = exact && didCA3Yesterday(eid) === 1   // ĐỦ người + trực CA3 hôm qua → xuống CA2
      const quals = [...sk.entries()]
        .filter(([sid]) => slotsOfSkill.has(sid) && !violatesRest(eid, shiftTagOf.get(sid) ?? null))
        .sort(([sa, pa], [sb, pb]) => {
          const ta = shiftTagOf.get(sa) ?? null, tb = shiftTagOf.get(sb) ?? null
          return pa - pb
            || (wantCA3 ? ((tb === 'CA3' ? 1 : 0) - (ta === 'CA3' ? 1 : 0)) : 0)
            || (wantCA2 ? ((tb === 'CA2' ? 1 : 0) - (ta === 'CA2' ? 1 : 0)) : 0)
            || tagLoad(eid, ta) - tagLoad(eid, tb)
            || (skillOrder.get(sa) ?? 9999) - (skillOrder.get(sb) ?? 9999)
        })
      const slots: string[] = []
      for (const [sid] of quals) slots.push(...(slotsOfSkill.get(sid) ?? []))
      if (slots.length) adj.set(eid, slots)
    }
    const slotMatch = new Map<string, string>()  // slot -> empId
    const empSlot = new Map<string, string>()     // empId -> slot
    const frozen = new Set<string>()              // người đã chốt ở tầng CA → tầng HC KHÔNG được đẩy ra (giữ liên tục CA + ưu tiên ca)
    const augment = (eid: string, seen: Set<string>, allow: Set<string>): boolean => {
      for (const slot of adj.get(eid) ?? []) {
        const tag = tagOfSlot(slot)
        if (!allow.has(tag) || seen.has(slot)) continue
        seen.add(slot)
        const occ = slotMatch.get(slot)
        if (occ !== undefined && frozen.has(occ)) continue   // không bứng người đã chốt
        if (occ === undefined || augment(occ, seen, allow)) { slotMatch.set(slot, eid); empSlot.set(eid, slot); return true }
      }
      return false
    }
    const TIERS: { tags: string[]; key: (e: string) => number; ca: boolean; isCA3?: boolean }[] = [
      { tags: ['CA1', 'CA2'], key: e => tagLoad(e, 'CA1') + tagLoad(e, 'CA2'), ca: true },
      { tags: ['CA3'],        key: e => tagLoad(e, 'CA3'),                     ca: true, isCA3: true },
      { tags: ['HC'],         key: e => hcLoad(e),                            ca: false },
      // Tầng cuối: vị trí chưa khai ca — xếp sau khi mọi ca đã có người, bằng số người còn lại.
      { tags: [NO_SHIFT],     key: () => 0,                                   ca: false },
    ]
    const allow = new Set<string>()
    for (const tier of TIERS) {
      for (const tg of tier.tags) allow.add(tg)
      if (!tier.ca) for (const e of empSlot.keys()) frozen.add(e)   // vào tầng HC: chốt mọi người đã xếp ca (không bị HC bứng ra)
      if (tier.isCA3 && exact) for (const e of empSlot.keys()) if (didCA3Yesterday(e) === 1) frozen.add(e)   // ĐỦ người: giữ CA3-hôm-qua đã xuống CA2, không cho tầng CA3 bứng về CA3
      const order = [...people].sort((a, b) => {
        // CA3 hôm qua xếp theo trạng thái người:
        //  Dư    → xét SAU mọi tầng (được nghỉ).
        //  Đủ    → tầng có CA2 xét TRƯỚC (xuống CA2); tầng CA3 xét SAU (nhường CA3 cho người mới).
        //  Thiếu → tầng CA3 xét TRƯỚC (làm tiếp CA3); tầng khác xét SAU (để DÀNH họ cho CA3).
        const r = surplus ? (didCA3Yesterday(a) - didCA3Yesterday(b))
          : exact ? (tier.tags.includes('CA2') ? (didCA3Yesterday(b) - didCA3Yesterday(a))
                                                : (didCA3Yesterday(a) - didCA3Yesterday(b)))
          : tier.isCA3 ? (didCA3Yesterday(b) - didCA3Yesterday(a))
          : (didCA3Yesterday(a) - didCA3Yesterday(b))
        return r
          || tier.key(a) - tier.key(b)
          || (tier.ca ? caLoad(a) - caLoad(b) : 0)            // tầng ca: cân thêm "đi ca vs HC"
          || (adj.get(a)?.length ?? 0) - (adj.get(b)?.length ?? 0)
          || (a < b ? -1 : 1)
      })
      for (const eid of order) if (!empSlot.has(eid)) augment(eid, new Set(), allow)
    }

    // ── 5b. THIẾU người: cho người CA1 ôm thêm CA2 (1 người 2 vị trí) để giải phóng
    //        người đang ở CA2 xuống lấp vị trí trống (HC…). Lặp đến hết chỗ trống = "vừa đủ bù thiếu". ──
    if (short) {
      const allSlots = [...slotsOfSkill.values()].flat()
      const ca1Slots = allSlots.filter(s => tagOfSlot(s) === 'CA1')
      const ca2Slots = allSlots.filter(s => tagOfSlot(s) === 'CA2')
      const onCA1 = (e: string) => ca1Slots.some(c => slotMatch.get(c) === e)
      const onCA2 = (e: string) => ca2Slots.some(c => slotMatch.get(c) === e)
      let progress = true
      while (progress) {
        progress = false
        const empty = allSlots.filter(s => !slotMatch.has(s))
        if (!empty.length) break
        for (const ca2 of ca2Slots) {
          const B = slotMatch.get(ca2)
          if (!B || onCA1(B)) continue   // B phải là người CA2 thuần (không phải người đã ôm 2 ca)
          // B (đang CA2) lấp được vị trí trống nào (đủ skill + nghỉ-ca ok)?
          const fillE = empty.find(e => (empSkills.get(B)?.has(skillOfSlot(e)) ?? false) && !violatesRest(B, tagOfSlot(e)))
          if (!fillE) continue
          // A đang ở CA1, chưa ôm CA2, có skill của slot CA2 này + nghỉ-ca ok → ôm thêm CA2
          const A = ca1Slots.map(s => slotMatch.get(s)).find(a =>
            !!a && a !== B && !onCA2(a) &&
            (empSkills.get(a)?.has(skillOfSlot(ca2)) ?? false) && !violatesRest(a, 'CA2'))
          if (!A) continue
          slotMatch.set(ca2, A)      // A giữ CA1 + ôm thêm CA2
          slotMatch.set(fillE, B)    // B xuống lấp vị trí trống
          progress = true
          break
        }
      }
    }

    // kết quả + cập nhật nhu cầu còn thiếu (cho shortfalls). 1 dòng / vị trí → 1 người có thể nhiều vị trí.
    const assignedEmp = new Set<string>(lockedEmp)
    const autoRows: { eid: string; sid: string }[] = []
    const filledBySkill = new Map<string, number>()
    for (const [slot, eid] of slotMatch) {
      const sid = skillOfSlot(slot)
      autoRows.push({ eid, sid }); assignedEmp.add(eid)
      filledBySkill.set(sid, (filledBySkill.get(sid) ?? 0) + 1)
    }
    for (const [sid, n] of remainingNeed) remainingNeed.set(sid, n - (filledBySkill.get(sid) ?? 0))

    // ── 6. Ghi DB trong MỘT giao dịch: xoá dòng auto cũ (giữ manual) + ghi dòng mới; phiếu đã phát hành / vừa bị sửa ⇒ 409, không ghi gì ──
    const rows: { employee_id: string; skill_id: string | null; status: string }[] = []
    // auto assigned (1 dòng / vị trí)
    for (const { eid, sid } of autoRows)
      rows.push({ employee_id: eid, skill_id: sid, status: 'ASSIGNED' })
    // nghỉ phép
    for (const eid of candidateIds.filter((x: string) => onLeave.has(x)))
      rows.push({ employee_id: eid, skill_id: null, status: 'LEAVE' })
    // chưa phân (available nhưng không được xếp & không bị khóa)
    for (const eid of available)
      if (!assignedEmp.has(eid))
        rows.push({ employee_id: eid, skill_id: null, status: 'UNASSIGNED' })
    const { error: apErr } = await supabase.rpc('hr_sheet_apply_auto', { p_sheet: id, p_claim: claim, p_rows: rows, p_drop_manual: dropManual, p_actor: userOf(req).name || null })
    if (apErr) return fail(res, apErr)

    // shortfalls
    const shortfalls = demandList.map(d => ({
      skill_id: d.skill_id, required: d.required_count, short: Math.max(0, remainingNeed.get(d.skill_id) ?? 0),
    })).filter(s => s.short > 0)

    // assigned = người THẬT SỰ có việc (không đếm người bị quản lý bỏ ra); busy_elsewhere = đủ điều kiện nhưng đã có việc ở phiếu khác cùng ngày
    const working = new Set([...manualRows.map(a => a.employee_id), ...autoRows.map(a => a.eid)])
    return ok(res, { assigned: working.size, on_leave: onLeave.size, busy_elsewhere: busyElsewhere.size, shortfalls })
  } catch (e) { return fail(res, String(e)) }
}

// ─── Sửa tay: gán 1 NV vào 1 vị trí (hoặc bỏ) ───────────────────────────────
export async function assignOne(req: Request, res: Response) {
  try {
    const { id } = req.params // sheet_id
    const { employee_id, skill_id } = req.body as { employee_id?: string; skill_id?: string | null }
    if (!employee_id) return fail(res, 'employee_id là bắt buộc', 400)

    // Phiếu phải CÓ THẬT: bản cũ nhận id lạ rồi insert vấp khoá ngoại, lỗi bị nuốt và vẫn trả
    // "đã gán" trong khi 0 dòng được ghi (đo 06/09, gói QA 51 phép [41]).
    const sh = await sheetInScope(req, res, id)
    if (!sh) return
    if (sh.status === 'PUBLISHED') return fail(res, 'Phiếu đã phát hành — Hoàn tác trước khi sửa', 409)
    { const notIn = await employeeNotInSheetWarehouse(employee_id, sh.warehouse_id); if (notIn) return fail(res, notIn, 422) }   // G7-02

    // Ngữ nghĩa giữ nguyên: "gán vị trí" = ĐỔI chỗ của người này, không thêm chỗ. Người đang giữ nhiều vị trí thì giữ các vị trí khác, đổi đúng một
    // (đúng vị trí đang gán nếu đã có, không thì vị trí đầu) — gói QA 51 phép [40]. Ghi qua cùng một hàm DB với nút nhiều vị trí.
    const { data: rows } = await supabase.from('WorkAssignment').select('skill_id')
      .eq('sheet_id', id).eq('employee_id', employee_id).eq('status', 'ASSIGNED').order('created_at')
    const held = ((rows ?? []) as { skill_id: string | null }[]).map(r => r.skill_id).filter((x): x is string => !!x)
    const next = !skill_id ? held.slice(1) : held.includes(skill_id) ? held : [skill_id, ...held.slice(1)]
    const { error } = await supabase.rpc('hr_sheet_set_positions', { p_sheet: id, p_employee: employee_id, p_skills: next, p_actor: userOf(req).name || null })
    if (error) return fail(res, error)
    return ok(res, { employee_id, skill_id: skill_id || null })
  } catch (e) { return fail(res, String(e)) }
}

// ─── Sửa tay: đặt DANH SÁCH vị trí cho 1 NV (1 người có thể làm nhiều vị trí) ──
export async function setPositions(req: Request, res: Response) {
  try {
    const { id } = req.params // sheet_id
    const { employee_id, skill_ids } = req.body as { employee_id?: string; skill_ids?: string[] }
    if (!employee_id) return fail(res, 'employee_id là bắt buộc', 400)

    const sh = await sheetInScope(req, res, id)
    if (!sh) return
    if (sh.status === 'PUBLISHED') return fail(res, 'Phiếu đã phát hành — Hoàn tác trước khi sửa', 409)
    { const notIn = await employeeNotInSheetWarehouse(employee_id, sh.warehouse_id); if (notIn) return fail(res, notIn, 422) }   // G7-02

    // Thay toàn bộ vị trí của người này trong MỘT giao dịch (khoá phiếu, kiểm chưa phát hành, chặn người đang nghỉ phép, vị trí phải thuộc layout)
    if (!Array.isArray(skill_ids)) return fail(res, 'skill_ids phải là mảng vị trí (mảng rỗng = bỏ người này)', 400)
    const ids = [...new Set(skill_ids.filter(Boolean))]
    const { error } = await supabase.rpc('hr_sheet_set_positions', { p_sheet: id, p_employee: employee_id, p_skills: ids, p_actor: userOf(req).name || null })
    if (error) return fail(res, error)
    return ok(res, { employee_id, count: ids.length })
  } catch (e) { return fail(res, String(e)) }
}

// ─── Phát hành ──────────────────────────────────────────────────────────────
export async function publishSheet(req: Request, res: Response) {
  try {
    const { id } = req.params
    // Bản cũ update thẳng, không kiểm phiếu tồn tại: phát hành một phiếu KHÔNG CÓ THẬT vẫn nhận
    // "đã phát hành" (đo 06/09, gói QA 51 phép [42]).
    if (!(await sheetInScope(req, res, id))) return
    const { publish } = req.body as { publish?: boolean }
    const status = publish === false ? 'DRAFT' : 'PUBLISHED'
    const { error } = await supabase.from('WorkAssignmentSheet').update({
      status, published_at: status === 'PUBLISHED' ? now() : null, updated_at: now(), updated_by: userOf(req).name || null,
    }).eq('id', id)
    if (error) return fail(res, error)
    return ok(res, { id, status })
  } catch (e) { return fail(res, String(e)) }
}

export async function deleteSheet(req: Request, res: Response) {
  try {
    const { id } = req.params
    const sh = await sheetInScope(req, res, id)
    if (!sh) return
    // Khoá phát hành kín cả cửa XOÁ: người ta đang làm theo lịch này — điều kiện nằm trong chính câu xoá
    const { data: gone, error } = await supabase.from('WorkAssignmentSheet').delete().eq('id', id).neq('status', 'PUBLISHED').select('id')
    if (error) return fail(res, error)
    if (!gone?.length) return fail(res, 'Phiếu đã phát hành — Hoàn tác trước khi xoá', 409)
    return ok(res, { deleted: true })
  } catch (e) { return fail(res, String(e)) }
}
