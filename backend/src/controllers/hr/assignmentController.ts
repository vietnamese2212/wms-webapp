import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { fetchAllRowsParallel } from '../../utils/pagination'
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
    const { data: layouts } = lIds.length ? await supabase.from('WorkLayout').select('id, name').in('id', lIds) : { data: [] }
    const lMap = new Map((layouts ?? []).map((l: { id: string; name: string }) => [l.id, l.name]))
    // tên kho
    const wIds = [...new Set(sheets.map(s => s.warehouse_id).filter(Boolean))]
    const { data: whs } = wIds.length ? await supabase.from('Warehouse').select('id, name').in('id', wIds) : { data: [] }
    const wMap = new Map((whs ?? []).map((w: { id: string; name: string }) => [w.id, w.name]))

    // đếm demand + assignment cho từng sheet — phân trang (khoảng ngày rộng × NV/ngày dễ >1000 → đếm thiếu)
    const [demands, asgs] = await Promise.all([
      fetchAllRowsParallel(() => supabase.from('WorkAssignmentDemand')
        .select('sheet_id, required_count').in('sheet_id', ids).order('id')),
      fetchAllRowsParallel(() => supabase.from('WorkAssignment')
        .select('sheet_id, status').in('sheet_id', ids).order('id')),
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

    const [{ data: demands }, { data: asgs }, skills] = await Promise.all([
      supabase.from('WorkAssignmentDemand').select('id, skill_id, required_count, note').eq('sheet_id', id),
      supabase.from('WorkAssignment').select('id, employee_id, skill_id, status, is_manual, note').eq('sheet_id', id),
      sheetSkills((sheet as { layout_id: string | null }).layout_id),
    ])

    // gắn thông tin NV
    const empIds = [...new Set(((asgs ?? []) as { employee_id: string }[]).map(a => a.employee_id))]
    const { data: emps } = empIds.length
      ? await supabase.from('Employee').select('id, name, employee_code, job_title_id').in('id', empIds)
      : { data: [] as { id: string; name: string; employee_code: string; job_title_id: string | null }[] }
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

    // kho lấy từ layout
    const { data: layout } = await supabase.from('WorkLayout').select('id, warehouse_id').eq('id', layout_id).maybeSingle()
    if (!layout) return fail(res, 'Không tìm thấy layout', 404)
    const warehouse_id = (layout as { warehouse_id: string }).warehouse_id
    if (!whInHrScope(req, warehouse_id)) return fail(res, HR_WH_DENY, 403)

    // tìm phiếu sẵn có (ngày + layout) — mỗi layout chỉ 1 phiếu/ngày
    const { data: existing } = await supabase.from('WorkAssignmentSheet').select('id, status')
      .eq('work_date', work_date).eq('layout_id', layout_id).maybeSingle()
    // tạo mới: nếu đã có phiếu cho (ngày+layout) → chặn, không tạo trùng
    if (create_only && existing) return fail(res, 'Ngày này đã có phiếu cho layout đã chọn — không thể tạo trùng.', 409)

    let sheetId: string
    const isNew = !existing
    if (existing) {
      // KHOÁ PHÁT HÀNH phải kín ở MỌI cửa. Ba đường xếp người đã trả 409 đúng, riêng đường này để
      // lọt: sửa được ghi chú và XOÁ SẠCH yêu cầu vị trí của phiếu đã phát hành — người đã đọc lịch
      // phân công thấy một đằng, phiếu thành một nẻo (đo 06/09, gói QA 51 phép [44]).
      if ((existing as { status: string }).status === 'PUBLISHED')
        return fail(res, 'Phiếu đã phát hành — Hoàn tác trước khi sửa', 409)
      sheetId = (existing as { id: string }).id
      await supabase.from('WorkAssignmentSheet').update({ note: note ?? null, updated_at: now(), updated_by: u.name || null }).eq('id', sheetId)
    } else {
      sheetId = randomUUID()
      const { error } = await supabase.from('WorkAssignmentSheet').insert({
        id: sheetId, work_date, warehouse_id, layout_id, status: 'DRAFT', note: note ?? null,
        created_at: now(), updated_at: now(), created_by: u.name || null, updated_by: u.name || null,
      })
      if (error) return fail(res, error)
    }

    // demands: dùng demands truyền lên; nếu tạo mới mà không truyền → đổ từ layout
    let demandRows: { skill_id: string; required_count: number; note?: string }[] | undefined = demands
    if (demandRows === undefined && isNew) {
      const ls = await layoutSkillsDetailed(layout_id)
      demandRows = ls.map(r => ({ skill_id: r.skill_id, required_count: r.required_count, note: r.note ?? undefined }))
    }
    if (demandRows !== undefined) {
      await supabase.from('WorkAssignmentDemand').delete().eq('sheet_id', sheetId)
      const valid = demandRows.filter(d => d.skill_id && d.required_count > 0)
      if (valid.length) {
        await supabase.from('WorkAssignmentDemand').insert(valid.map(d => ({
          id: randomUUID(), sheet_id: sheetId, skill_id: d.skill_id, required_count: d.required_count,
          note: d.note || null, created_at: now(), updated_at: now(),
        })))
      }
    }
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
      .select('id')
    if (!claimed?.length) return fail(res, 'Phiếu đang được người khác thao tác — tải lại rồi thử lại', 409)

    // Gộp lưu yêu cầu vào luôn (1 round-trip): nếu body có demands → cập nhật trước khi xếp
    const bodyDemands = (req.body as { demands?: { skill_id: string; required_count: number; note?: string }[] })?.demands
    if (Array.isArray(bodyDemands)) {
      await supabase.from('WorkAssignmentDemand').delete().eq('sheet_id', id)
      const valid = bodyDemands.filter(d => d.skill_id && d.required_count > 0)
      if (valid.length) await supabase.from('WorkAssignmentDemand').insert(valid.map(d => ({
        id: randomUUID(), sheet_id: id, skill_id: d.skill_id, required_count: d.required_count, note: d.note || null, created_at: now(), updated_at: now(),
      })))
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
    const available = candidateIds.filter((eid: string) => !onLeave.has(eid))

    // empSkills: empId -> Map(skillId -> priority) (chỉ NV ứng viên + skill trong layout)
    const empSkills = new Map<string, Map<string, number>>()
    for (const r of (esRows ?? []) as { employee_id: string; skill_id: string; priority: number }[]) {
      if (!candidateSet.has(r.employee_id) || !scopeSkillIds.has(r.skill_id)) continue
      const m = empSkills.get(r.employee_id) ?? new Map<string, number>()
      m.set(r.skill_id, r.priority)
      empSkills.set(r.employee_id, m)
    }

    // ── 4. Giữ các dòng xếp tay (is_manual) → khóa NV + giảm demand ──
    const { data: prevAsg } = await supabase.from('WorkAssignment').select('employee_id, skill_id, status, is_manual').eq('sheet_id', id)
    const prevRows = (prevAsg ?? []) as { employee_id: string; skill_id: string | null; status: string; is_manual: boolean }[]
    const manualRows = prevRows.filter(a => a.is_manual && a.status === 'ASSIGNED' && a.skill_id)
    // "Bỏ người này" (dòng thủ công UNASSIGNED) cũng là một QUYẾT ĐỊNH của người điều hành, y như
    // xếp tay — bản cũ chỉ khoá người được xếp tay nên bước xếp tự động vẫn nhặt họ vào, để lại
    // phiếu TỰ MÂU THUẪN: cùng một người vừa "bỏ" vừa "được xếp" (gói QA 51 phép [39]). Người đọc
    // phiếu không có cách nào biết dòng nào mới là thật.
    const lockedEmp = new Set([
      ...manualRows.map(a => a.employee_id),
      ...prevRows.filter(a => a.is_manual && a.status === 'UNASSIGNED').map(a => a.employee_id),
    ])
    const remainingNeed = new Map<string, number>()
    for (const d of demandList) remainingNeed.set(d.skill_id, d.required_count)
    for (const a of manualRows) if (a.skill_id) remainingNeed.set(a.skill_id, (remainingNeed.get(a.skill_id) ?? 0) - 1)

    // ── 4b. Ràng buộc nghỉ giữa ca: ca ngày D-1 cấm 1 số ca ngày D (đọc từ ShiftRestRule) ──
    const shiftTagOf = new Map(layoutSkills.map(s => [s.skill_id, s.shift_tag]))
    const restRules = await loadShiftRuleMap()   // from_shift -> Set(to_shift bị cấm)
    const empPrevShifts = new Map<string, Set<string>>()
    if (restRules.size && candidateIds.length) {
      const prevDate = (() => { const d = new Date(`${work_date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10) })()
      const { data: pSheets } = await supabase.from('WorkAssignmentSheet').select('id').eq('warehouse_id', warehouse_id).eq('work_date', prevDate)
      const pSheetIds = (pSheets ?? []).map((s: { id: string }) => s.id)
      if (pSheetIds.length) {
        // Chunk candidateIds + phân trang (nhân sự đông → phân công ngày trước >1000 dòng)
        const pAsg = await fetchByChunks(candidateIds, chunk => supabase.from('WorkAssignment')
          .select('employee_id, skill_id')
          .in('sheet_id', pSheetIds).eq('status', 'ASSIGNED').in('employee_id', chunk).order('id'))
        const pSkillIds = [...new Set(((pAsg ?? []) as { skill_id: string | null }[]).map(a => a.skill_id).filter(Boolean))] as string[]
        const { data: pSkills } = pSkillIds.length ? await supabase.from('Skill').select('id, shift_tag').in('id', pSkillIds) : { data: [] }
        const pShiftOf = new Map(((pSkills ?? []) as { id: string; shift_tag: string | null }[]).map(s => [s.id, s.shift_tag]))
        for (const a of (pAsg ?? []) as { employee_id: string; skill_id: string | null }[]) {
          const tag = a.skill_id ? pShiftOf.get(a.skill_id) : null
          if (!tag) continue
          const set = empPrevShifts.get(a.employee_id) ?? new Set<string>()
          set.add(tag); empPrevShifts.set(a.employee_id, set)
        }
      }
    }
    const violatesRest = (eid: string, todayTag: string | null): boolean => {
      if (!todayTag) return false
      const prev = empPrevShifts.get(eid)
      if (!prev) return false
      for (const f of prev) if (restRules.get(f)?.has(todayTag)) return true
      return false
    }

    // ── 4c. Tải tháng theo ca (để cân bằng công bằng) ──
    // Đếm số lần mỗi ứng viên đã được xếp từng shift_tag trong THÁNG của work_date,
    // cùng kho, mọi phiếu (DRAFT+PUBLISHED), trừ chính phiếu này. Dùng làm tie-breaker.
    const monthLoad = new Map<string, Map<string, number>>() // empId -> (shift_tag -> count)
    if (candidateIds.length) {
      const [yy, mm] = work_date.split('-').map(Number)
      const pad = (n: number) => String(n).padStart(2, '0')
      const monthStart = `${yy}-${pad(mm)}-01`
      const nextMonthStart = mm === 12 ? `${yy + 1}-01-01` : `${yy}-${pad(mm + 1)}-01`
      const { data: mSheets } = await supabase.from('WorkAssignmentSheet').select('id')
        .eq('warehouse_id', warehouse_id).gte('work_date', monthStart).lt('work_date', nextMonthStart).neq('id', id)
      const mSheetIds = (mSheets ?? []).map((s: { id: string }) => s.id)
      if (mSheetIds.length) {
        // Chunk + phân trang (NV × ngày trong tháng dễ >1000 → cân bằng tải tháng tính sai)
        const mAsg = await fetchByChunks(candidateIds, chunk => supabase.from('WorkAssignment')
          .select('employee_id, skill_id')
          .in('sheet_id', mSheetIds).eq('status', 'ASSIGNED').in('employee_id', chunk).order('id'))
        const mSkillIds = [...new Set(((mAsg ?? []) as { skill_id: string | null }[]).map(a => a.skill_id).filter(Boolean))] as string[]
        const { data: mSkills } = mSkillIds.length ? await supabase.from('Skill').select('id, shift_tag').in('id', mSkillIds) : { data: [] }
        const mShiftOf = new Map(((mSkills ?? []) as { id: string; shift_tag: string | null }[]).map(s => [s.id, s.shift_tag]))
        for (const a of (mAsg ?? []) as { employee_id: string; skill_id: string | null }[]) {
          const tag = a.skill_id ? mShiftOf.get(a.skill_id) : null
          if (!tag) continue
          const m = monthLoad.get(a.employee_id) ?? new Map<string, number>()
          m.set(tag, (m.get(tag) ?? 0) + 1)
          monthLoad.set(a.employee_id, m)
        }
      }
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

    // ── 6. Ghi DB: xóa các dòng auto cũ (giữ manual), tạo mới ──
    await supabase.from('WorkAssignment').delete().eq('sheet_id', id).eq('is_manual', false)
    const rows: Record<string, unknown>[] = []
    // auto assigned (1 dòng / vị trí)
    for (const { eid, sid } of autoRows)
      rows.push({ id: randomUUID(), sheet_id: id, employee_id: eid, skill_id: sid, status: 'ASSIGNED', is_manual: false, created_at: now(), updated_at: now() })
    // nghỉ phép
    for (const eid of candidateIds.filter((x: string) => onLeave.has(x)))
      rows.push({ id: randomUUID(), sheet_id: id, employee_id: eid, skill_id: null, status: 'LEAVE', is_manual: false, created_at: now(), updated_at: now() })
    // chưa phân (available nhưng không được xếp & không bị khóa)
    for (const eid of available)
      if (!assignedEmp.has(eid))
        rows.push({ id: randomUUID(), sheet_id: id, employee_id: eid, skill_id: null, status: 'UNASSIGNED', is_manual: false, created_at: now(), updated_at: now() })
    if (rows.length) await supabase.from('WorkAssignment').insert(rows)

    // shortfalls
    const shortfalls = demandList.map(d => ({
      skill_id: d.skill_id, required: d.required_count, short: Math.max(0, remainingNeed.get(d.skill_id) ?? 0),
    })).filter(s => s.short > 0)

    await supabase.from('WorkAssignmentSheet').update({ updated_at: now(), updated_by: userOf(req).name || null }).eq('id', id)
    return ok(res, { assigned: assignedEmp.size, on_leave: onLeave.size, shortfalls })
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

    // KHÔNG dùng `.maybeSingle()` ở đây: một người CÓ THỂ giữ nhiều vị trí trong cùng một phiếu
    // (đo staging 07/09: 11/79 dòng thuộc cặp (phiếu, người) có >1 dòng, do bước xếp tự động).
    // Gặp 2 dòng thì `.maybeSingle()` trả data=null KÈM error — mà error không được đọc — nên nhánh
    // dưới INSERT thêm dòng thứ ba: bấm "gán 1 vị trí" lại ĐẺ RA vị trí (gói QA 51 phép [40]).
    const { data: rows } = await supabase.from('WorkAssignment').select('id, status, skill_id')
      .eq('sheet_id', id).eq('employee_id', employee_id).order('created_at')
    const list = (rows ?? []) as { id: string; status: string; skill_id: string | null }[]
    // Ưu tiên đúng dòng của vị trí đang gán (thao tác lặp không đổi gì), sau đó mới tới dòng đầu —
    // giữ nguyên ngữ nghĩa cũ "gán vị trí = ĐỔI chỗ của người này", không phải thêm chỗ.
    const existing = list.find(r => (r.skill_id ?? null) === (skill_id || null)) ?? list[0] ?? null
    const status = skill_id ? 'ASSIGNED' : 'UNASSIGNED'
    if (existing) {
      // không cho ghi đè dòng nghỉ phép tự động
      await supabase.from('WorkAssignment').update({ skill_id: skill_id || null, status, is_manual: true, updated_at: now() }).eq('id', existing.id)
    } else {
      await supabase.from('WorkAssignment').insert({
        id: randomUUID(), sheet_id: id, employee_id, skill_id: skill_id || null, status, is_manual: true, created_at: now(), updated_at: now(),
      })
    }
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

    // thay toàn bộ phân công của NV này trong phiếu bằng danh sách vị trí mới (mỗi vị trí 1 dòng)
    await supabase.from('WorkAssignment').delete().eq('sheet_id', id).eq('employee_id', employee_id)
    const ids = [...new Set((skill_ids ?? []).filter(Boolean))]
    const ts = now()
    if (ids.length) {
      await supabase.from('WorkAssignment').insert(ids.map(sk => ({
        id: randomUUID(), sheet_id: id, employee_id, skill_id: sk, status: 'ASSIGNED', is_manual: true, created_at: ts, updated_at: ts,
      })))
    } else {
      await supabase.from('WorkAssignment').insert({
        id: randomUUID(), sheet_id: id, employee_id, skill_id: null, status: 'UNASSIGNED', is_manual: true, created_at: ts, updated_at: ts,
      })
    }
    await supabase.from('WorkAssignmentSheet').update({ updated_at: ts, updated_by: userOf(req).name || null }).eq('id', id)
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
    if (!(await sheetInScope(req, res, id))) return
    const { error } = await supabase.from('WorkAssignmentSheet').delete().eq('id', id)
    if (error) return fail(res, error)
    return ok(res, { deleted: true })
  } catch (e) { return fail(res, String(e)) }
}
