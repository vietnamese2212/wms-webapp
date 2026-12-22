import { Request, Response } from 'express'
import { visibleEmployeeIds } from '../masterdata/employeeController'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { parseListParam } from '../../utils/httpQuery'
import { scopeWarehouseIdsOf } from '../../utils/categoryScope'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../../utils/pagination'

type Actor = string | null
const actorOf = (req: Request): Actor => (req as { user?: { name?: string } }).user?.name ?? null
const SKILL_SELECT = 'id, job_title_id, name, shift_tag, sort_order, is_active, created_at, updated_at'

// chức danh thuộc 1 phòng ban
async function jobTitleIdsOfDept(department_id: string): Promise<string[]> {
  const { data } = await supabase.from('JobTitle').select('id').eq('department_id', department_id)
  return (data ?? []).map((j: { id: string }) => j.id)
}

// chức danh root + TẤT CẢ chức danh cấp dưới (theo sơ đồ tổ chức parent_id)
// → cấp trên có thể được gán skill của cấp dưới
async function scopeJobTitleIds(rootJtId: string): Promise<string[]> {
  const { data } = await supabase.from('JobTitle').select('id, parent_id')
  const rows = (data ?? []) as { id: string; parent_id: string | null }[]
  const childrenOf = new Map<string, string[]>()
  for (const r of rows) {
    if (!r.parent_id) continue
    const arr = childrenOf.get(r.parent_id) ?? []
    arr.push(r.id); childrenOf.set(r.parent_id, arr)
  }
  const out = new Set<string>([rootJtId])
  const stack = [rootJtId]
  while (stack.length) {
    const cur = stack.pop() as string
    for (const c of childrenOf.get(cur) ?? []) if (!out.has(c)) { out.add(c); stack.push(c) }
  }
  return [...out]
}

// Non-superadmin chỉ được sửa Danh mục Vị trí/Skill của chức danh CẤP DƯỚI mình.
// Trả Set chức danh được phép (cấp dưới, KHÔNG gồm chức danh của chính mình); null = superadmin (không giới hạn).
async function writableJobTitleIds(req: Request): Promise<Set<string> | null> {
  const u = (req as { user?: { is_superadmin?: boolean; sub?: string } }).user
  if (u?.is_superadmin === true) return null
  const { data: emp } = await supabase.from('Employee').select('job_title_id').eq('id', u?.sub ?? '').maybeSingle()
  const jtId = (emp as { job_title_id: string | null } | null)?.job_title_id
  if (!jtId) return new Set<string>()
  const scope = await scopeJobTitleIds(jtId)        // gồm cả chức danh của mình
  return new Set(scope.filter(id => id !== jtId))    // chỉ giữ cấp dưới
}

// Nhân viên caller quản được (CHÍNH MÌNH + cấp dưới theo sơ đồ) — giới hạn xem/gán skill của
// NHÂN VIÊN đích (khác writableJobTitleIds chỉ cấp-dưới cho sửa DANH MỤC skill). null = superadmin.
async function manageableJobTitleIds(req: Request): Promise<Set<string> | null> {
  const u = (req as { user?: { is_superadmin?: boolean; sub?: string } }).user
  if (u?.is_superadmin === true) return null
  const { data: emp } = await supabase.from('Employee').select('job_title_id').eq('id', u?.sub ?? '').maybeSingle()
  const jtId = (emp as { job_title_id: string | null } | null)?.job_title_id
  if (!jtId) return new Set<string>()
  return new Set(await scopeJobTitleIds(jtId))   // self + cấp dưới
}

/** Skill là danh mục DÙNG CHUNG: sửa / ẩn / xoá ở kho này đổi luôn phân công của kho khác. User chốt 22/12: chỉ người phụ trách đủ các kho đang dùng
 *  skill (cùng luật Quy định nhiều kho). Đang dùng = có trong layout của kho, hoặc gán cho người chỉ làm ở kho ngoài phạm vi. Trả câu lỗi / null. */
async function skillOutsideScope(req: Request, skillId: string): Promise<string | null> {
  const sc = scopeWarehouseIdsOf(req)
  if (sc === null) return null
  const mine = new Set(sc), out = new Set<string>()
  const { data: ls, error } = await supabase.from('WorkLayoutSkill').select('layout_id').eq('skill_id', skillId).limit(1000)
  if (error) throw error
  const lays = await fetchAllByIdChunks([...new Set((ls ?? []).map(l => l.layout_id as string))], c => supabase.from('WorkLayout').select('id, warehouse_id').in('id', c).order('id')) as { warehouse_id: string }[]
  for (const l of lays) if (!mine.has(l.warehouse_id)) out.add(l.warehouse_id)
  const es = await fetchAllRowsParallel(() => supabase.from('EmployeeSkill').select('employee_id').eq('skill_id', skillId).order('id')) as { employee_id: string }[]
  const acc = await fetchAllByIdChunks([...new Set(es.map(e => e.employee_id))], c => supabase.from('UserWarehouseAccess').select('employee_id, warehouse_id').in('employee_id', c).order('id')) as { employee_id: string; warehouse_id: string }[]
  const whsOf = new Map<string, string[]>()
  for (const a of acc) whsOf.set(a.employee_id, [...(whsOf.get(a.employee_id) ?? []), a.warehouse_id])
  for (const whs of whsOf.values()) if (!whs.some(w => mine.has(w))) whs.forEach(w => out.add(w))
  if (!out.size) return null
  const { data: names } = await supabase.from('Warehouse').select('name').in('id', [...out].slice(0, 5))
  return `Vị trí này đang dùng ở kho khác (${(names ?? []).map(n => n.name).join(', ')}) — chỉ người phụ trách đủ các kho đó sửa / xóa được. Cần khác đi thì tạo vị trí mới.`
}

/** Ca của vị trí: rỗng = không gắn ca; mã lạ thì xếp tự động không xếp vào tầng nào ⇒ vị trí thiếu người mãi. */
const SHIFT_TAGS = ['CA1', 'CA2', 'CA3', 'HC']
const badShift = (t: unknown): boolean => !(t === undefined || t === null || t === '' || SHIFT_TAGS.includes(String(t)))
const NO_PERM_MSG = 'Chỉ được sửa Danh mục Vị trí/Skill của chức danh cấp dưới bạn'

// ─── Skill (Vị trí phân công / kỹ năng) — thuộc Chức danh ────────────────────

export async function listSkills(req: Request, res: Response) {
  try {
    const { job_title_id, job_title_ids, department_id, include_inactive, with_descendants } = req.query as Record<string, string>
    let jtIds: string[] | null = null
    if (job_title_ids) {
      const base = parseListParam(job_title_ids) ?? []
      jtIds = with_descendants === 'true'
        ? [...new Set((await Promise.all(base.map(scopeJobTitleIds))).flat())]
        : base
    } else if (job_title_id) {
      jtIds = with_descendants === 'true' ? await scopeJobTitleIds(job_title_id) : [job_title_id]
    } else if (department_id) jtIds = await jobTitleIdsOfDept(department_id)

    let q = supabase.from('Skill').select(SKILL_SELECT).order('sort_order').order('name')
    if (jtIds) q = q.in('job_title_id', jtIds.length ? jtIds : ['__none__'])
    if (include_inactive !== 'true') q = q.eq('is_active', true)
    const { data, error } = await q
    if (error) return fail(res, error)

    // gắn tên chức danh (phục vụ nhãn "Vị trí phân công" khi phân công)
    const skills = (data ?? []) as { job_title_id: string | null }[]
    const ids = [...new Set(skills.map(s => s.job_title_id).filter(Boolean))] as string[]
    const { data: jts } = ids.length ? await supabase.from('JobTitle').select('id, name').in('id', ids) : { data: [] }
    const jtMap = new Map((jts ?? []).map((j: { id: string; name: string }) => [j.id, j.name]))
    return ok(res, skills.map(s => ({ ...s, job_title: s.job_title_id ? jtMap.get(s.job_title_id) ?? null : null })))
  } catch (e) { return fail(res, String(e)) }
}

export async function createSkill(req: Request, res: Response) {
  try {
    const { job_title_id, name, shift_tag, sort_order } = req.body as {
      job_title_id?: string; name?: string; shift_tag?: string | null; sort_order?: number
    }
    if (!job_title_id || typeof name !== 'string' || !name.trim()) return fail(res, 'job_title_id và name là bắt buộc', 400)
    if (badShift(shift_tag)) return fail(res, `Ca không hợp lệ (chỉ nhận: ${SHIFT_TAGS.join(', ')})`, 400)
    const allowed = await writableJobTitleIds(req)
    if (allowed && !allowed.has(job_title_id)) return fail(res, NO_PERM_MSG, 403)
    const now = new Date().toISOString()
    const actor = actorOf(req)
    const { data, error } = await supabase.from('Skill').insert({
      id: randomUUID(), job_title_id, name: name.trim(),
      shift_tag: shift_tag || null, sort_order: sort_order ?? 0, is_active: true,
      created_at: now, updated_at: now, created_by: actor, updated_by: actor,
    }).select(SKILL_SELECT).single()
    if (error) return fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return fail(res, String(e)) }
}

export async function updateSkill(req: Request, res: Response) {
  try {
    const { id } = req.params
    const allowed = await writableJobTitleIds(req)
    if (allowed) {
      const { data: sk } = await supabase.from('Skill').select('job_title_id').eq('id', id).maybeSingle()
      const jt = (sk as { job_title_id: string | null } | null)?.job_title_id
      if (!jt || !allowed.has(jt)) return fail(res, NO_PERM_MSG, 403)
    }
    const outside = await skillOutsideScope(req, id)
    if (outside) return fail(res, outside, 403)
    const { name, shift_tag, sort_order, is_active } = req.body as {
      name?: string; shift_tag?: string | null; sort_order?: number; is_active?: boolean
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) return fail(res, 'Tên vị trí không được để trống', 400)
    if (badShift(shift_tag)) return fail(res, `Ca không hợp lệ (chỉ nhận: ${SHIFT_TAGS.join(', ')})`, 400)
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: actorOf(req) }
    if (name       !== undefined) updates.name       = name.trim()
    if (shift_tag  !== undefined) updates.shift_tag  = shift_tag || null
    if (sort_order !== undefined) updates.sort_order = sort_order
    if (is_active  !== undefined) updates.is_active  = is_active
    const { data, error } = await supabase.from('Skill').update(updates).eq('id', id).select(SKILL_SELECT).maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 'Không tìm thấy kỹ năng', 404)
    return ok(res, data)
  } catch (e) { return fail(res, String(e)) }
}

export async function deleteSkill(req: Request, res: Response) {
  try {
    const { id } = req.params
    const allowed = await writableJobTitleIds(req)
    if (allowed) {
      const { data: sk } = await supabase.from('Skill').select('job_title_id').eq('id', id).maybeSingle()
      const jt = (sk as { job_title_id: string | null } | null)?.job_title_id
      if (!jt || !allowed.has(jt)) return fail(res, NO_PERM_MSG, 403)
    }
    const outside = await skillOutsideScope(req, id)
    if (outside) return fail(res, outside, 403)
    const uses = await Promise.all([
      supabase.from('EmployeeSkill').select('id', { count: 'exact', head: true }).eq('skill_id', id),
      supabase.from('WorkAssignmentDemand').select('id', { count: 'exact', head: true }).eq('skill_id', id),
      // layout mẫu và phiếu cũ cũng là "đang dùng": xoá cứng thì vị trí rụng khỏi layout không ai biết
      supabase.from('WorkLayoutSkill').select('id', { count: 'exact', head: true }).eq('skill_id', id),
      supabase.from('WorkAssignment').select('id', { count: 'exact', head: true }).eq('skill_id', id),
    ])
    const bad = uses.find(u => u.error)
    if (bad?.error) return fail(res, bad.error)   // không đếm được thì không được xoá
    if (uses.some(u => (u.count ?? 0) > 0)) {
      const { error } = await supabase.from('Skill')
        .update({ is_active: false, updated_at: new Date().toISOString(), updated_by: actorOf(req) }).eq('id', id)
      if (error) return fail(res, error)
      return ok(res, { deleted: 'soft', message: 'Vị trí đang được sử dụng — đã ẩn' })
    }
    const { error } = await supabase.from('Skill').delete().eq('id', id)
    if (error) return fail(res, error)
    return ok(res, { deleted: 'hard' })
  } catch (e) { return fail(res, String(e)) }
}

// ─── EmployeeSkill (NV pick skill từ chức danh của mình, có ưu tiên) ─────────

// Skill của chức danh NV + ưu tiên hiện có
export async function getEmployeeSkills(req: Request, res: Response) {
  try {
    const { id } = req.params
    const { data: emp } = await supabase.from('Employee').select('id, job_title_id').eq('id', id).maybeSingle()
    if (!emp) return fail(res, 'Không tìm thấy nhân viên', 404)
    const jtId = (emp as { job_title_id: string | null }).job_title_id
    if (!jtId) return ok(res, { job_title_id: null, skills: [] })
    // G7-01 (14/12, rà Gemini nhóm 7): CÙNG phạm vi của hồ sơ nhân sự (visibleEmployeeIds — kho được giao ∩ cấp dưới + chính mình).
    // Bản cũ chỉ so chức danh (gồm cả chức danh của mình) và bỏ qua kho ⇒ quản lý kho A sửa / xoá skill của đồng cấp và cấp dưới kho B.
    const vis = await visibleEmployeeIds(req)
    if (vis !== null && !vis.has(id)) return fail(res, 'Ngoài phạm vi quản lý — không xem được skill nhân viên này', 403)

    // scope = chức danh NV + chức danh cấp dưới (cấp trên được dùng skill cấp dưới)
    const scopeJts = await scopeJobTitleIds(jtId)
    const { data: skills } = await supabase.from('Skill').select(SKILL_SELECT)
      .in('job_title_id', scopeJts).eq('is_active', true).order('sort_order').order('name')
    const { data: es } = await supabase.from('EmployeeSkill').select('skill_id, priority').eq('employee_id', id)
    const priMap = new Map((es ?? []).map((r: { skill_id: string; priority: number }) => [r.skill_id, r.priority]))
    // tên chức danh để nhóm (skill của mình vs cấp dưới)
    const { data: jts } = await supabase.from('JobTitle').select('id, name').in('id', scopeJts)
    const jtMap = new Map((jts ?? []).map((j: { id: string; name: string }) => [j.id, j.name]))
    return ok(res, {
      job_title_id: jtId,
      skills: (skills ?? []).map((s: { id: string; job_title_id: string | null }) => ({
        ...s, job_title: s.job_title_id ? jtMap.get(s.job_title_id) ?? null : null, priority: priMap.get(s.id) ?? 0,
      })),
    })
  } catch (e) { return fail(res, String(e)) }
}

// Thay toàn bộ skill của NV (scope = skill của chức danh NV)
export async function setEmployeeSkills(req: Request, res: Response) {
  try {
    const { id } = req.params
    const { skills } = req.body as { skills?: { skill_id: string; priority: number }[] }
    // Thiếu trường này mà coi là danh sách rỗng thì một lượt gọi lỗi xoá sạch kỹ năng của người ta
    if (!Array.isArray(skills)) return fail(res, 'skills phải là mảng vị trí (mảng rỗng = bỏ hết)', 400)

    const { data: emp } = await supabase.from('Employee').select('job_title_id').eq('id', id).maybeSingle()
    // Phân biệt "không có người này" với "người này chưa có chức danh": bản cũ trả cùng một câu
    // "Nhân viên chưa có chức danh" cho cả hai, nên người dùng đi sửa hồ sơ của một nhân viên không
    // tồn tại (gói QA 51 phép [7]).
    if (!emp) return fail(res, 'Không tìm thấy nhân viên — có thể đã bị xoá, hãy tải lại trang', 404)
    const jtId = (emp as { job_title_id: string | null }).job_title_id
    if (!jtId) return fail(res, 'Nhân viên chưa có chức danh', 400)
    // G7-01 (14/12, rà Gemini nhóm 7): CÙNG phạm vi của hồ sơ nhân sự (visibleEmployeeIds — kho được giao ∩ cấp dưới + chính mình).
    // Bản cũ chỉ so chức danh (gồm cả chức danh của mình) và bỏ qua kho ⇒ quản lý kho A sửa / xoá skill của đồng cấp và cấp dưới kho B.
    const vis = await visibleEmployeeIds(req)
    if (vis !== null && !vis.has(id)) return fail(res, 'Ngoài phạm vi quản lý — không gán được skill nhân viên này', 403)

    const scopeJts = await scopeJobTitleIds(jtId)
    const { data: scopeSkills } = await supabase.from('Skill').select('id, is_active').in('job_title_id', scopeJts)
    const scopeRows = (scopeSkills ?? []) as { id: string; is_active: boolean | null }[]
    const scopeIds = new Set(scopeRows.map(s => s.id))
    // Vị trí đã ẨN thì màn hình chọn không hiện nữa — đường ghi phải theo cùng luật, nếu không thì
    // gọi thẳng API vẫn gán được vị trí đã khai tử (gói QA 51 phép [4]). Vẫn XOÁ được dòng cũ của
    // vị trí ẩn (scopeIds giữ nguyên cho bước delete) — ẩn vị trí không được khoá luôn đường dọn.
    const assignableIds = new Set(scopeRows.filter(s => s.is_active !== false).map(s => s.id))

    // Gửi trùng cùng một vị trí (bấm 2 lần / danh sách lặp) là ý muốn GÁN MỘT LẦN, không phải lỗi
    // hệ thống — bản cũ để nguyên rồi vấp khoá trùng ở DB (phép [6]).
    const seen = new Set<string>()
    const valid = skills.filter(s => {
      if (!assignableIds.has(s.skill_id) || !(s.priority > 0) || seen.has(s.skill_id)) return false
      seen.add(s.skill_id)
      return true
    })
    const { error } = await supabase.rpc('hr_employee_set_skills', { p_employee: id, p_scope: [...scopeIds], p_skills: valid.map(s => ({ skill_id: s.skill_id, priority: Math.min(3, Math.round(Number(s.priority))) })) })
    if (error) return fail(res, error)
    return ok(res, { employee_id: id, count: valid.length })
  } catch (e) { return fail(res, String(e)) }
}
