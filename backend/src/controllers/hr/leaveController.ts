import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { fetchAllByIdChunks, fetchAllRowsParallel, fetchUpTo, LIST_TOO_LARGE_MSG, rowCapForBytes, isQueryTimeout, QUERY_TIMEOUT_MSG } from '../../utils/pagination'
import { isLeaveType, DEFAULT_LEAVE_TYPE, LEAVE_TYPE_VALUES } from '../../config/leaveTypes'
import { isDay } from '../../utils/dates'
import type { JwtPayload } from '../../middlewares/auth'

type ReqUser = { sub?: string; name?: string; warehouse_scope?: string; warehouse_ids?: string[]; is_superadmin?: boolean }
const userOf = (req: Request): ReqUser => (req as { user?: ReqUser }).user ?? {}

const LEAVE_SELECT = 'id, employee_id, warehouse_id, date_from, date_to, leave_type, reason, status, approved_by, approved_at, created_at, updated_at'

// gắn thông tin NV (tên, mã, phòng, chức danh)
async function attachEmployees<T extends { employee_id: string }>(rows: T[]) {
  if (!rows.length) return rows.map(r => ({ ...r, employee: null }))
  const ids = [...new Set(rows.map(r => r.employee_id))]
  // Chunk 300 + phân trang — vài trăm/nghìn NV nhồi 1 .in() = URL quá dài + cap-1000 cắt thiếu tên âm thầm
  const emps = await fetchAllByIdChunks(ids, chunk => supabase.from('Employee')
    .select('id, name, employee_code, department_id, job_title_id, warehouse_scope').in('id', chunk).order('id'))
  const empList = (emps ?? []) as { id: string; job_title_id: string | null }[]
  // join tên chức danh
  const jtIds = [...new Set(empList.map(e => e.job_title_id).filter((x): x is string => !!x))]
  const jts = await fetchAllByIdChunks(jtIds, chunk => supabase.from('JobTitle')
    .select('id, name').in('id', chunk).order('id'))
  const jtMap = new Map(((jts ?? []) as { id: string; name: string }[]).map(j => [j.id, j.name]))
  const map = new Map(empList.map(e => [e.id, { ...e, job_title: jtMap.get(e.job_title_id ?? '') ?? null }]))
  return rows.map(r => ({ ...r, employee: map.get(r.employee_id) ?? null }))
}

// ── Quyền duyệt: chức danh cấp trên (TRỰC TIẾP hoặc CAO HƠN) của người xin + CHUNG KHO ──
type ApproverCtx = { sub: string | null; job_title_id: string | null; scope: string | null; whs: Set<string> }
async function approverContext(u?: Pick<JwtPayload, 'sub' | 'sim'>): Promise<ApproverCtx> {
  const sub = u?.sub
  if (!sub) return { sub: null, job_title_id: null, scope: null, whs: new Set() }
  if (u?.sim) return { sub, job_title_id: u.sim.job_title_id, scope: u.sim.warehouse_scope, whs: new Set(u.sim.warehouse_ids) }   // đang giả lập vai trò
  const { data: a } = await supabase.from('Employee').select('job_title_id, warehouse_scope').eq('id', sub).maybeSingle()
  const { data: wa } = await supabase.from('UserWarehouseAccess').select('warehouse_id').eq('employee_id', sub)
  const e = a as { job_title_id: string | null; warehouse_scope: string | null } | null
  return { sub, job_title_id: e?.job_title_id ?? null, scope: e?.warehouse_scope ?? null, whs: new Set((wa ?? []).map((r: { warehouse_id: string }) => r.warehouse_id)) }
}
// map chức danh -> cấp trên trực tiếp (1 query)
async function loadParentMap(): Promise<Map<string, string | null>> {
  const { data } = await supabase.from('JobTitle').select('id, parent_id')
  return new Map(((data ?? []) as { id: string; parent_id: string | null }[]).map(j => [j.id, j.parent_id]))
}
// jt có nằm dưới quyền ancestorJt? directOnly = chỉ cấp dưới trực tiếp
function jtUnder(pm: Map<string, string | null>, ancestorJt: string, jt: string | null, directOnly: boolean): boolean {
  if (!jt) return false
  if (directOnly) return pm.get(jt) === ancestorJt
  let cur = pm.get(jt) ?? null
  const seen = new Set<string>()
  while (cur) { if (cur === ancestorJt) return true; if (seen.has(cur)) break; seen.add(cur); cur = pm.get(cur) ?? null }
  return false
}
// chung kho (NATIONAL = mọi kho)
function sharesKho(ctx: ApproverCtx, empScope: string | null, empWhs: Set<string>): boolean {
  if (ctx.scope === 'NATIONAL' || empScope === 'NATIONAL') return true
  for (const w of ctx.whs) if (empWhs.has(w)) return true
  return false
}
/** Trần độ dài một đơn: mỗi ngày của đơn sinh một dòng công khi duyệt, gõ nhầm năm (2026 → 2062) là đẻ hàng vạn dòng. */
const MAX_LEAVE_DAYS = 366
const leaveDays = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
const tooLong = (from: string, to: string): string | null =>
  leaveDays(from, to) > MAX_LEAVE_DAYS ? `Một đơn nghỉ tối đa ${MAX_LEAVE_DAYS} ngày — kiểm tra lại năm của Đến ngày` : null

/** Nhân viên mà người này DUYỆT được: chức danh cấp dưới (directOnly = chỉ trực tiếp) ∩ chung kho — cùng luật canApprove, tính MỘT lượt cho cả
 *  danh sách. Trước 16/12 danh sách "Chờ tôi duyệt" hỏi từng đơn (2 lượt gọi DB mỗi đơn, trên toàn bộ đơn từ trước tới nay). */
async function approvableEmployeeIds(u: Pick<JwtPayload, 'sub' | 'sim'> | undefined, directOnly: boolean): Promise<string[]> {
  const ctx = await approverContext(u)
  if (!ctx.job_title_id) return []
  const pm = await loadParentMap()
  const jts = [...pm.keys()].filter(jt => jtUnder(pm, ctx.job_title_id as string, jt, directOnly))
  if (!jts.length) return []
  const emps = await fetchAllByIdChunks(jts, chunk => supabase.from('Employee').select('id, warehouse_scope').in('job_title_id', chunk).order('id')) as { id: string; warehouse_scope: string | null }[]
  if (ctx.scope === 'NATIONAL') return emps.map(e => e.id)
  const whs = [...ctx.whs]
  const access = whs.length
    ? await fetchAllRowsParallel(() => supabase.from('UserWarehouseAccess').select('employee_id').in('warehouse_id', whs).order('id')) as { employee_id: string }[]
    : []
  const inWh = new Set(access.map(a => a.employee_id))
  return emps.filter(e => e.warehouse_scope === 'NATIONAL' || inWh.has(e.id)).map(e => e.id)
}

// 1 nhân viên có dưới quyền duyệt của approver không
async function canApprove(ctx: ApproverCtx, employeeId: string, pm: Map<string, string | null>, directOnly: boolean): Promise<boolean> {
  if (!ctx.job_title_id) return false
  const { data: emp } = await supabase.from('Employee').select('job_title_id, warehouse_scope').eq('id', employeeId).maybeSingle()
  const e = emp as { job_title_id: string | null; warehouse_scope: string | null } | null
  if (!jtUnder(pm, ctx.job_title_id, e?.job_title_id ?? null, directOnly)) return false
  const { data: wa } = await supabase.from('UserWarehouseAccess').select('warehouse_id').eq('employee_id', employeeId)
  return sharesKho(ctx, e?.warehouse_scope ?? null, new Set((wa ?? []).map((r: { warehouse_id: string }) => r.warehouse_id)))
}

// Non-admin chỉ được thao tác đơn của CHÍNH MÌNH hoặc cấp dưới (chức danh dưới + chung kho).
async function guardLeaveTarget(req: Request, res: Response, empId?: string | null): Promise<boolean> {
  const u = userOf(req)
  if (u.is_superadmin === true) return true
  if (!empId) { fail(res, 'Thiếu nhân viên', 400); return false }
  if (empId === u.sub) return true
  const ctx = await approverContext(req.user)
  const pm  = await loadParentMap()
  if (await canApprove(ctx, empId, pm, false)) return true
  fail(res, 'Bạn chỉ được tạo/sửa đơn nghỉ cho chính mình hoặc cấp dưới', 403)
  return false
}
// SỬA/XÓA: lấy employee_id của đơn rồi áp guardLeaveTarget.
async function guardLeaveScope(req: Request, res: Response, leaveId: string): Promise<boolean> {
  if (userOf(req).is_superadmin === true) return true
  const { data: lv } = await supabase.from('LeaveRequest').select('employee_id').eq('id', leaveId).maybeSingle()
  const empId = (lv as { employee_id: string } | null)?.employee_id
  if (!empId) { fail(res, 'Không tìm thấy đơn', 404); return false }
  return guardLeaveTarget(req, res, empId)
}

// Scope kho của người gọi → danh sách id nhân sự được phép xem đơn (null = không giới hạn).
// Tách riêng để nhánh phân trang và nhánh mảng dùng CHUNG một luật — đơn nghỉ có cột LÝ DO
// (dữ liệu cá nhân) nên lệch luật giữa 2 đường là rò dữ liệu.
async function leaveScopeEmpIds(req: Request, warehouse_id?: string): Promise<string[] | null | 'FORBIDDEN'> {
  const uL = userOf(req)
  if (uL.is_superadmin === true || uL.warehouse_scope === 'NATIONAL') return null
  const myWhs = (uL.warehouse_ids ?? []) as string[]
  if (warehouse_id && !myWhs.includes(warehouse_id)) return 'FORBIDDEN'
  const whIds = warehouse_id ? [warehouse_id] : myWhs
  const access = whIds.length
    ? await fetchAllRowsParallel(() => supabase.from('UserWarehouseAccess').select('employee_id').in('warehouse_id', whIds).order('id'))
    : []
  return [...new Set([...((access ?? []) as { employee_id: string }[]).map(a => a.employee_id), ...(uL.sub ? [uL.sub] : [])])]
}

/** LÝ DO và LOẠI NGHỈ là chuyện riêng (user chốt 22/12): chỉ chính mình, người có quyền Duyệt nghỉ và cấp trên cùng kho đọc được. Người khác
 *  vẫn thấy AI nghỉ NGÀY NÀO để xếp việc. Che ở máy chủ, một hàm cho mọi cửa đọc danh sách (bảng · Excel · ô "ai đang nghỉ" của form). */
async function hidePrivateLeave<T>(req: Request, rows: T[]): Promise<T[]> {
  const u = userOf(req)
  if (u.is_superadmin === true || (req.user?.module_permissions ?? {})['leave']?.includes('approve')) return rows
  const foreign = (r: T) => (r as { employee_id?: string }).employee_id !== u.sub
  if (!rows.some(foreign)) return rows
  const subs = new Set(await approvableEmployeeIds(req.user, false))
  return rows.map(r => (foreign(r) && !subs.has(String((r as { employee_id?: string }).employee_id)) ? { ...r, reason: null, leave_type: null, private: true } : r))
}

// Tab Nghỉ phép — PHÂN TRANG SERVER (?page=). Bộ lọc NGÀY mặc định của trang là CẢ NĂM: đo 28/07
// với 6.001 đơn = 3.812KB, sát trần 4,5MB của Vercel ⇒ công ty vài nghìn người là vượt trần ngay
// ở màn hình mặc định. Hàng rào `rowCapForBytes` chặn đúng nhưng lại chặn chính màn hình đó.
// Lọc CHỨC DANH cũng xuống SQL (trước lọc client = lọc trên đúng 1 trang, 4 ô tổng cũng sai).
async function listLeavesPaged(req: Request, res: Response) {
  const q = req.query as Record<string, string | undefined>
  const pageNum  = Math.max(1, parseInt(String(q.page ?? '1'), 10) || 1)
  const pageSize = Math.min(500, Math.max(1, parseInt(String(q.page_size ?? '100'), 10) || 100))
  let scope = await leaveScopeEmpIds(req, q.warehouse_id)
  if (scope === 'FORBIDDEN') return fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao')
  // "Chờ tôi duyệt": chỉ đơn của người mình duyệt được (superadmin duyệt được mọi đơn)
  if (q.to_approve === 'true' && userOf(req).is_superadmin !== true) {
    const mine = await approvableEmployeeIds(req.user, q.direct === 'true')
    const inScope = scope === null ? null : new Set(scope)
    scope = inScope ? mine.filter(id => inScope.has(id)) : mine
  }

  const { data, error } = await supabase.rpc('hr_leaves_page', {
    p_scope_emp_ids: scope,
    p_warehouse: q.warehouse_id || null,
    p_dept:      q.department_id || null,
    p_employee:  q.employee_id || null,
    p_jt_name:   q.jt || null,
    p_status:    q.status || null,
    p_from:      q.date_from || null,
    p_to:        q.date_to || null,
    p_offset:    (pageNum - 1) * pageSize,
    p_limit:     pageSize,
  })
  // Timeout (statement_timeout 8s CỐ ĐỊNH của role PostgREST) → 400 CÓ HƯỚNG DẪN thu hẹp khoảng ngày
  if (error) return isQueryTimeout(error) ? fail(res, 400, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG) : fail(res, error)
  const p = (data ?? {}) as { ids?: string[]; rows?: unknown[]; total?: number; pending?: number; approved?: number; rejected?: number }
  const ids = p.ids ?? []
  const meta = {
    total: p.total ?? 0, pending: p.pending ?? 0, approved: p.approved ?? 0, rejected: p.rejected ?? 0,
    page: pageNum, page_size: pageSize,
  }
  if (!ids.length) return ok(res, { items: [], ...meta })
  // RPC trả THẲNG rows + employee embed (migration 20260729) ⇒ 1 request thay vì 4
  // (trước: nạp LeaveRequest chunk + attachEmployees = Employee + JobTitle).
  if (p.rows) return ok(res, { items: await hidePrivateLeave(req, p.rows), ...meta })
  // Nhánh dự phòng cửa sổ triển khai (code mới chạy trước khi migration được apply)
  const rows = await fetchAllByIdChunks(ids, chunk =>
    supabase.from('LeaveRequest').select(LEAVE_SELECT).in('id', chunk)) as { id: string; employee_id: string }[]
  const withEmp = await attachEmployees(rows)
  // `.in()` không giữ thứ tự → sắp lại theo thứ tự RPC đã trả (date_from desc, id)
  const byId = new Map(withEmp.map(r => [(r as { id: string }).id, r]))
  return ok(res, { items: await hidePrivateLeave(req, ids.map(id => byId.get(id)).filter(Boolean)), ...meta })
}

export async function listLeaves(req: Request, res: Response) {
  try {
    if (req.query.page) return await listLeavesPaged(req, res)
    const { warehouse_id, department_id, employee_id, status, date_from, date_to } = req.query as Record<string, string>
    // SCOPE KHO (RULE user): chỉ thấy đơn của NV thuộc kho được giao + đơn của chính mình.
    // Thiếu lớp này thì ai có `leave.view` (10/19 chức danh) đọc được đơn nghỉ + LÝ DO của toàn công ty
    // (verify runtime 26/07 đã rò thật). Superadmin / NATIONAL → không giới hạn.
    const sc = await leaveScopeEmpIds(req, warehouse_id)
    if (sc === 'FORBIDDEN') return fail(res, 'Ngoài phạm vi kho được giao', 403)
    // superadmin / toàn quốc mà lọc Kho: vẫn lọc theo kho ĐƯỢC GIAO của người nghỉ (đơn tự nộp thường không khai kho)
    const scopeEmpIds: string[] | null = sc === null && warehouse_id
      ? [...new Set((await fetchAllRowsParallel(() => supabase.from('UserWarehouseAccess').select('employee_id').eq('warehouse_id', warehouse_id).order('id')) as { employee_id: string }[]).map(a => a.employee_id))]
      : sc
    const buildQuery = () => {
      let q = supabase.from('LeaveRequest').select(LEAVE_SELECT).order('date_from', { ascending: false })
      if (employee_id)  q = q.eq('employee_id', employee_id)
      if (status)       q = q.eq('status', status)
      // overlap khoảng ngày: date_from <= to AND date_to >= from
      if (date_to)      q = q.lte('date_from', date_to)
      if (date_from)    q = q.gte('date_to', date_from)
      return q
    }
    // Trần dòng: FE render toàn bộ đơn nghỉ ở client → vượt trần thì BÁO RÕ để user thu hẹp,
    // KHÔNG cắt âm thầm (luật CLAUDE.md).
    // Trần tính theo BYTE, không theo số dòng: đo 28/07 dòng đơn nghỉ ≈ 650 B ⇒ trần cũ 10.000
    // dòng ≈ 6,2MB, tức VƯỢT trần 4,5MB của Vercel TRƯỚC KHI hàng rào kịp chặn (user chỉ thấy
    // trang lỗi trắng, không thấy câu "hãy thu hẹp khoảng ngày" mà ta cố tình viết ra).
    const CAP = rowCapForBytes(650)
    const { rows: data, truncated } = await fetchUpTo(buildQuery, CAP)
    if (truncated) return fail(res, 400, 'RANGE_TOO_WIDE', LIST_TOO_LARGE_MSG(CAP))

    let rows = (data ?? []) as { employee_id: string; [k: string]: unknown }[]
    if (scopeEmpIds !== null) {
      const allow = new Set(scopeEmpIds)
      rows = rows.filter(r => allow.has(r.employee_id))
    }
    let withEmp = await attachEmployees(rows)
    if (department_id) {
      withEmp = withEmp.filter(r => (r.employee as { department_id?: string } | null)?.department_id === department_id)
    }
    return ok(res, await hidePrivateLeave(req, withEmp))
  } catch (e) { return fail(res, String(e)) }
}

export async function createLeave(req: Request, res: Response) {
  try {
    const u = userOf(req)
    const { employee_id, warehouse_id, date_from, date_to, leave_type, reason } = req.body as {
      employee_id?: string; warehouse_id?: string; date_from?: string; date_to?: string
      leave_type?: string; reason?: string
    }
    const empId = employee_id || u.sub
    if (!empId || !date_from || !date_to) return fail(res, 'employee_id, date_from, date_to là bắt buộc', 400)
    // Ngày phải CÓ THẬT và đúng dạng. Bỏ kiểm thì '10-12-2026' (10/12 kiểu Việt) được Postgres đọc
    // theo kiểu Mỹ và lưu ÊM thành 2026-10-12 — đơn nghỉ nhảy sang tháng khác, không lỗi, không
    // cảnh báo (đo 06/09, gói QA 51 phép [11]).
    for (const [k, v] of [['Từ ngày', date_from], ['Đến ngày', date_to]] as const)
      if (!isDay(v)) return fail(res, `${k} phải theo dạng NĂM-THÁNG-NGÀY (2026-09-07) và là ngày có thật`, 400)
    if (!(await guardLeaveTarget(req, res, empId))) return
    if (date_to < date_from) return fail(res, 'Đến ngày phải >= Từ ngày', 400)
    // Loại nghỉ lạ: đường SỬA đã trả 400, đường TẠO thì âm thầm đổi thành "nghỉ phép năm" ⇒ trừ
    // nhầm quỹ phép. Hai cửa cùng một sổ phải nói cùng một luật (gói QA 51 phép [12]).
    if (leave_type !== undefined && leave_type !== null && leave_type !== '' && !isLeaveType(leave_type))
      return fail(res, `Loại nghỉ không hợp lệ (chỉ nhận: ${LEAVE_TYPE_VALUES.join(', ')})`, 400)

    const long = tooLong(date_from, date_to)
    if (long) return fail(res, long, 400)
    // Kho ghi trên đơn phải trong phạm vi người nộp; trùng ngày với đơn khác do trigger `leave_no_overlap` chặn (409 LEAVE_OVERLAP) — hai lượt bấm cùng lúc cũng chỉ một đơn vào được
    if (warehouse_id && !(u.is_superadmin === true || u.warehouse_scope === 'NATIONAL' || (u.warehouse_ids ?? []).includes(warehouse_id)))
      return fail(res, 'Ngoài phạm vi kho được giao', 403)

    const now = new Date().toISOString()
    const { data, error } = await supabase.from('LeaveRequest').insert({
      id: randomUUID(),
      employee_id: empId,
      warehouse_id: warehouse_id || null,
      date_from, date_to,
      leave_type: isLeaveType(leave_type) ? leave_type : DEFAULT_LEAVE_TYPE,
      reason: reason || null,
      status: 'PENDING',
      created_at: now, updated_at: now,
      created_by: u.name || null, updated_by: u.name || null,
    }).select(LEAVE_SELECT).single()
    if (error) return fail(res, error)
    const [withEmp] = await attachEmployees([data as { employee_id: string }])
    return ok(res, withEmp, 201)
  } catch (e) { return fail(res, String(e)) }
}

export async function updateLeave(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await guardLeaveScope(req, res, id))) return
    const { date_from, date_to, leave_type, reason } = req.body as {
      date_from?: string; date_to?: string; leave_type?: string; reason?: string
    }
    for (const [k, v] of [['Từ ngày', date_from], ['Đến ngày', date_to]] as const)
      if (v !== undefined && !isDay(v))
        return fail(res, `${k} phải theo dạng NĂM-THÁNG-NGÀY (2026-09-07) và là ngày có thật`, 400)
    if (leave_type !== undefined && !isLeaveType(leave_type))
      return fail(res, `Loại nghỉ không hợp lệ (chỉ nhận: ${LEAVE_TYPE_VALUES.join(', ')})`, 400)
    const { data: cur } = await supabase.from('LeaveRequest').select('employee_id, date_from, date_to').eq('id', id).maybeSingle()
    if (!cur) return fail(res, 'Không tìm thấy đơn nghỉ', 404)
    const c = cur as { employee_id: string; date_from: string; date_to: string }
    const long = tooLong(date_from ?? c.date_from, date_to ?? c.date_to)
    if (long) return fail(res, long, 400)
    const u = userOf(req)
    const mayApprove = u.is_superadmin === true
      || (await canApprove(await approverContext(req.user), c.employee_id, await loadParentMap(), false))
    // Đơn ĐÃ DUYỆT mà đổi khoảng ngày HOẶC LOẠI NGHỈ (không lương → phép năm) là đổi thứ đã được duyệt: chỉ người duyệt được, và đơn về
    // CHỜ DUYỆT + gỡ công nghỉ đã sinh — tất cả trong một giao dịch (gói QA 51 [16][16b], gói 83 [3]).
    const patch: Record<string, string> = {}
    if (date_from  !== undefined) patch.date_from  = date_from
    if (date_to    !== undefined) patch.date_to    = date_to
    if (leave_type !== undefined) patch.leave_type = leave_type
    if (reason     !== undefined) patch.reason     = String(reason ?? '')
    const { data: r, error } = await supabase.rpc('leave_update', { p_id: id, p_patch: patch, p_may_approve: mayApprove, p_actor: u.name || null })
    if (error) return fail(res, error)
    if (!r) return fail(res, 'Không tìm thấy đơn nghỉ', 404)
    const why = (r as { error?: string }).error
    if (why === 'RANGE') return fail(res, 'Đến ngày phải >= Từ ngày', 400)
    if (why === 'REJECTED') return fail(res, 'Đơn đã bị từ chối — không sửa được nữa, hãy tạo đơn mới', 409)
    if (why) return fail(res, 'Đơn đã được duyệt — không tự đổi ngày / loại nghỉ được. '
      + 'Hãy nhờ người duyệt đơn sửa, hoặc huỷ đơn rồi tạo đơn mới cho khoảng ngày cần nghỉ.', 403)
    const { data, error: readErr } = await supabase.from('LeaveRequest').select(LEAVE_SELECT).eq('id', id).single()
    if (readErr) return fail(res, readErr)
    const [withEmp] = await attachEmployees([data as { employee_id: string }])
    return ok(res, withEmp)
  } catch (e) { return fail(res, String(e)) }
}

// Duyệt / Từ chối
export async function decideLeave(req: Request, res: Response) {
  try {
    const { id } = req.params
    // expect = trạng thái người bấm đang nhìn: hai quản lý bấm ngược nhau thì người sau được báo, không đè im
    const { status, expect } = req.body as { status?: 'APPROVED' | 'REJECTED'; expect?: string }
    if (status !== 'APPROVED' && status !== 'REJECTED') return fail(res, 'status phải là APPROVED hoặc REJECTED', 400)
    const u = userOf(req)

    // chỉ cấp trên trực tiếp (theo chức danh) + chung kho, hoặc superadmin
    if (u.is_superadmin !== true) {
      const { data: lv } = await supabase.from('LeaveRequest').select('employee_id').eq('id', id).maybeSingle()
      const empId = (lv as { employee_id: string } | null)?.employee_id
      if (!empId) return fail(res, 'Không tìm thấy đơn', 404)
      const ctx = await approverContext(req.user)
      const pm = await loadParentMap()
      if (!(await canApprove(ctx, empId, pm, false))) return fail(res, 'Chỉ cấp trên (cùng kho) của nhân viên này mới được duyệt', 403)
    }

    // Đổi trạng thái + ghi / gỡ công nghỉ trong MỘT giao dịch; công đã chấm bị đè được giữ lại và trả về khi gỡ duyệt
    const { data: r, error } = await supabase.rpc('leave_decide', { p_id: id, p_status: status, p_expect: typeof expect === 'string' ? expect : null, p_actor: u.name || null })
    if (error) return fail(res, error)
    if (!r) return fail(res, 'Không tìm thấy đơn', 404)
    const { conflicts, scheduled } = r as { conflicts: { work_date: string; prev_kind: string }[]; scheduled: { work_date: string; layout: string | null; published: boolean }[] }
    const { data, error: readErr } = await supabase.from('LeaveRequest').select(LEAVE_SELECT).eq('id', id).single()
    if (readErr) return fail(res, readErr)

    const [withEmp] = await attachEmployees([data as { employee_id: string }])
    return ok(res, { ...withEmp, conflicts, scheduled })
  } catch (e) { return fail(res, String(e)) }
}

export async function deleteLeave(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await guardLeaveScope(req, res, id))) return
    // Xoá đơn ĐÃ DUYỆT gỡ luôn công nghỉ đã sinh — cùng giao dịch
    const { data: gone, error } = await supabase.rpc('leave_delete', { p_id: id })
    if (error) return fail(res, error)
    if (!gone) return fail(res, 'Không tìm thấy đơn', 404)
    return ok(res, { deleted: true })
  } catch (e) { return fail(res, String(e)) }
}
