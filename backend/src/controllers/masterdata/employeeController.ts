import { Request, Response } from 'express'
import { randomUUID, randomInt } from 'crypto'
import bcrypt from 'bcrypt'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { fetchAllRowsParallel, fetchAllByIdChunks } from '../../utils/pagination'
import { safeSearch } from '../../utils/search'
import { utcMs } from '../../utils/dates'
import { passwordError } from '../../utils/passwordPolicy'
import { logAdmin, diffFields, ADMIN_AUDIT_ACTIONS } from '../../services/adminAudit'

// ─── Phân quyền: bảo vệ tài khoản Admin + giới hạn phạm vi thấy nhân sự ─────────
function isSuperadmin(req: Request): boolean {
  // Cờ is_superadmin trong token = cột Employee.is_superadmin (migration 20260813f) — không so tên
  return req.user?.is_superadmin === true
}

// Chống leo thang: non-superadmin không được gán cho tài khoản/chức danh quyền mà CHÍNH
// MÌNH không có. Trả message lỗi nếu vi phạm, null nếu hợp lệ. (Cùng logic departmentController.)
function escalationError(req: Request, perms?: Record<string, string[]>): string | null {
  if (isSuperadmin(req)) return null
  const mine: Record<string, string[]> = req.user?.module_permissions ?? {}
  for (const [mod, actions] of Object.entries(perms ?? {})) {
    for (const a of (actions ?? [])) {
      if (!mine[mod]?.includes(a)) return `Không thể cấp quyền vượt quá quyền của bạn: ${mod}.${a}`
    }
  }
  return null
}

// Chặn non-superadmin thao tác trên tài khoản superadmin (Admin). true = đã chặn (đã trả lỗi).
async function blockIfTargetSuperadmin(req: Request, res: Response): Promise<boolean> {
  if (isSuperadmin(req)) return false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await supabase.from('Employee')
    .select('is_superadmin').eq('id', req.params.id).maybeSingle()
  if (data?.is_superadmin === true) {
    fail(res, 'Chỉ Admin mới được thao tác trên tài khoản Admin', 403)
    return true
  }
  return false
}

// Chặn thao tác GHI (đặt MK / xóa / đổi sơ đồ / khôi phục) trên nhân viên NGOÀI phạm vi
// quản lý của người gọi. true = đã chặn (đã trả 403). Superadmin (visibleEmployeeIds=null) đi qua.
// Vá lỗ account-takeover: trước đây các hàm này chỉ chặn target-là-superadmin, KHÔNG kiểm scope
// → người có quyền set_password có thể đặt lại MK của BẤT KỲ ai rồi chiếm tài khoản.
async function blockIfOutOfScope(req: Request, res: Response, targetId: string): Promise<boolean> {
  const scope = await visibleEmployeeIds(req)
  if (scope === null) return false            // superadmin — toàn quyền
  if (!scope.has(targetId)) {
    fail(res, 'Không có quyền thao tác trên nhân viên ngoài phạm vi quản lý', 403)
    return true
  }
  return false
}

// Tập employee id được phép thấy: (cùng kho được gán) ∩ (cấp dưới theo sơ đồ chức danh + chính mình).
// Sơ đồ tổ chức nằm ở JobTitle.parent_id (KHÔNG phải Employee.manager_id). null = thấy tất cả (superadmin).
export async function visibleEmployeeIds(req: Request): Promise<Set<string> | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const u = req.user
  if (!u) return new Set<string>()
  if (u.is_superadmin === true) return null

  const self: string = u.sub
  const allowed = new Set<string>([self]) // luôn thấy chính mình

  // 1. Chức danh của người dùng (JWT không có job_title_id → đọc từ DB)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: me } = await supabase.from('Employee')
    .select('job_title_id').eq('id', self).maybeSingle()
  const myJt: string | null = me?.job_title_id ?? null

  if (myJt) {
    // Tập chức danh cấp dưới (đệ quy) của chức danh mình — không gồm chính chức danh mình (chỉ cấp dưới)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: jts } = await supabase.from('JobTitle').select('id, parent_id')
    const childrenOf = new Map<string, string[]>()
    for (const r of ((jts ?? []) as { id: string; parent_id: string | null }[])) {
      if (!r.parent_id) continue
      const arr = childrenOf.get(r.parent_id) ?? []
      arr.push(r.id); childrenOf.set(r.parent_id, arr)
    }
    const descJt = new Set<string>()
    const stack: string[] = [...(childrenOf.get(myJt) ?? [])]
    while (stack.length) {
      const cur = stack.pop() as string
      if (descJt.has(cur)) continue
      descJt.add(cur)
      for (const c of (childrenOf.get(cur) ?? [])) stack.push(c)
    }
    if (descJt.size) {
      // Phân trang (>1000 nhân sự cấp dưới thì list bị cắt → nhân viên biến mất khỏi scope)
      const subs = await fetchAllRowsParallel(() => supabase.from('Employee')
        .select('id').in('job_title_id', [...descJt]).order('id'))
      for (const s of ((subs ?? []) as { id: string }[])) allowed.add(s.id)
    }
  }

  // 2. Giao với phạm vi kho (nếu ASSIGNED — NATIONAL thì không giới hạn kho)
  if (u.warehouse_scope === 'ASSIGNED') {
    const whIds: string[] = u.warehouse_ids ?? []
    if (!whIds.length) return new Set<string>([self])
    // Phân trang (nhân sự × kho >1000 thì inWh thiếu → cắt oan khỏi scope)
    const wa = await fetchAllRowsParallel(() => supabase.from('UserWarehouseAccess')
      .select('employee_id').in('warehouse_id', whIds).order('employee_id').order('warehouse_id'))
    const inWh = new Set(((wa ?? []) as { employee_id: string }[]).map(r => r.employee_id))
    return new Set<string>([...allowed].filter(id => id === self || inWh.has(id)))
  }
  return allowed
}

// Mật khẩu tạm 12 ký tự (≥ PASSWORD_MIN của utils/passwordPolicy), nguồn ngẫu nhiên MẬT MÃ (randomInt) —
// Math.random đoán được theo seed. Bỏ ký tự dễ nhầm khi đọc/ghi tay (0/O, 1/l/I).
function generateTempPassword(): string {
  const upper  = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower  = 'abcdefghjkmnpqrstuvwxyz'
  const digits = '23456789'
  const pool   = upper + lower + digits
  const chars  = [
    upper[randomInt(upper.length)],
    digits[randomInt(digits.length)],
    ...Array.from({ length: 10 }, () => pool[randomInt(pool.length)]),
  ]
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

/** Ô chữ của hồ sơ: bỏ khoảng trắng hai đầu, rỗng ⇒ null. Đăng nhập tự bỏ khoảng trắng người dùng gõ, nên tên đăng nhập lưu kèm khoảng trắng
 *  là tài khoản không bao giờ vào được; và '' lưu hai lần thì vấp khoá duy nhất. */
const txt = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).trim() || null)

/** Kho của tài khoản: thay trọn danh sách trong MỘT giao dịch (hai lượt xoá + ghi hỏng giữa chừng là mất sạch kho). */
const setWarehousesOf = (empId: string, ids: string[]) => supabase.rpc('employee_set_warehouses', { p_employee: empId, p_warehouses: [...new Set(ids)] })

interface EmpRow {
  id: string; name: string; employee_code: string; email: string | null; phone: string | null
  department_id: string | null; job_title_id: string | null
  allowed_categories: string[] | null; warehouse_scope: string | null
  warehouse_id: string | null; is_active: boolean; created_at: string; deleted_at: string | null
  ncc_id: string | null; is_driver: boolean; manager_id: string | null
}

const EMP_BASE = [
  'id', 'name', 'employee_code', 'email', 'phone',
  'department_id', 'job_title_id',
  'allowed_categories', 'warehouse_scope',
  'warehouse_id', 'is_active', 'created_at', 'updated_at', 'deleted_at',
  'created_by', 'updated_by',
  'ncc_id', 'is_driver', 'manager_id',
].join(', ')

// `view=lite`: chỉ các cột đủ để DỰNG SƠ ĐỒ / ĐỔ DROPDOWN, không phải hồ sơ đầy đủ.
// Đo 28/07: dòng nhân sự đầy đủ ≈ 830 B ⇒ 1.539 người = 1.230KB và ~5.400 người là vượt trần
// 4,5MB của Vercel. Sơ đồ tổ chức chỉ cần tên + chức danh + kho; ô chọn chỉ cần tên + mã.
const EMP_LITE = ['id', 'name', 'employee_code', 'job_title_id', 'department_id', 'is_active'].join(', ')

// Fetch employees và join dept / job_title / warehouse_access thủ công
// (tránh Supabase FK join cho FK mới — PostgREST schema cache có thể chưa reload)
async function fetchFull(opts: {
  ids?: string[]
  department_id?: string
  is_active?: boolean
  search?: string
  include_deleted?: boolean
  lite?: boolean          // chỉ cột dựng sơ đồ / đổ dropdown (xem EMP_LITE)
}) {
  // Phân trang (cap ~1000 dòng/response) — Employee sẽ vượt 1000 khi thêm tài khoản lái xe;
  // scope lọc SAU fetch (listEmployees) nên bị cắt là mất người khỏi DS âm thầm.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const applyF = (q: any): any => {
    if (!opts.include_deleted) q = q.is('deleted_at', null)
    if (opts.department_id)    q = q.eq('department_id', opts.department_id)
    if (opts.is_active !== undefined) q = q.eq('is_active', opts.is_active)
    if (opts.search) { const s = safeSearch(opts.search); q = q.or(`name.ilike.%${s}%,employee_code.ilike.%${s}%,email.ilike.%${s}%`) }
    return q
  }
  // Có danh sách id (nạp đúng 1 trang) → CHUNK 300: trang 500 dòng nhồi 1 `.in()` là vỡ URL
  // PostgREST (trần ~300 uuid — xem [[id-list-url-limits]]). Không có id → phân trang cả bảng.
  const SEL = opts.lite ? EMP_LITE : EMP_BASE
  const emps = (opts.ids?.length
    ? await fetchAllByIdChunks(opts.ids, chunk => applyF(
        supabase.from('Employee').select(SEL).in('id', chunk)).order('name').order('id'))
    : await fetchAllRowsParallel(() => applyF(
        supabase.from('Employee').select(SEL)).order('name').order('id'))) as unknown as EmpRow[]
  if (!emps.length) return []

  // LITE: chỉ kèm danh sách id kho được gán (sơ đồ tổ chức lọc theo kho) — KHÔNG tra tên
  // phòng ban / chức danh / quản lý / tên kho. Bên gọi đã có sẵn danh mục đó (useJobTitles,
  // useDepartments, useScopedWarehouses) nên nhúng lại vào TỪNG dòng chỉ làm phình payload.
  if (opts.lite) {
    const waLite = await fetchAllByIdChunks(emps.map(e => e.id), chunk =>
      supabase.from('UserWarehouseAccess').select('employee_id, warehouse_id')
        .in('employee_id', chunk).order('employee_id')) as { employee_id: string; warehouse_id: string }[]
    const byEmp = new Map<string, { warehouse_id: string }[]>()
    for (const wa of waLite) {
      const l = byEmp.get(wa.employee_id) ?? []
      l.push({ warehouse_id: wa.warehouse_id })
      byEmp.set(wa.employee_id, l)
    }
    return emps.map(emp => ({ ...emp, warehouse_access: byEmp.get(emp.id) ?? [] }))
  }

  // ── Departments ────────────────────────────────────────────────────────────
  const deptIds = [...new Set(emps.map(e => e.department_id).filter((x): x is string => !!x))]
  const { data: depts } = deptIds.length
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ? await supabase.from('Department').select('id, name, code').in('id', deptIds)
    : { data: [] as { id: string; name: string; code: string }[] }

  // ── JobTitles ──────────────────────────────────────────────────────────────
  const jtIds = [...new Set(emps.map(e => e.job_title_id).filter((x): x is string => !!x))]
  const { data: jts } = jtIds.length
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ? await supabase.from('JobTitle').select('id, name').in('id', jtIds)
    : { data: [] as { id: string; name: string }[] }

  // ── Warehouse access ───────────────────────────────────────────────────────
  // CHUNK 300 id/lô: nhồi cả danh sách nhân sự vào 1 `.in()` là vỡ URL PostgREST — đo thật
  // 28/07 trên staging: 385 nhân sự còn chạy, **395 là đứt kết nối → HTTP 500 sau 8,5s**
  // (trang Quản lý người dùng + Bảng công trắng màn). Xem [[id-list-url-limits]]: trần ~300
  // uuid/11KB URL. fetchAllByIdChunks lo cả chunk id lẫn phân trang cap ~1000 trong mỗi lô.
  const empIds = emps.map(e => e.id)
  const waRows = await fetchAllByIdChunks(empIds, chunk => supabase.from('UserWarehouseAccess')
    .select('employee_id, warehouse_id')
    .in('employee_id', chunk)
    .order('employee_id').order('warehouse_id')) as { employee_id: string; warehouse_id: string }[]

  const wIds = [...new Set(((waRows ?? []) as { employee_id: string; warehouse_id: string }[]).map(r => r.warehouse_id))]
  const { data: whs } = wIds.length
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ? await supabase.from('Warehouse').select('id, code, name').in('id', wIds)
    : { data: [] as { id: string; code: string; name: string }[] }

  // ── Merge ──────────────────────────────────────────────────────────────────
  const deptMap = new Map(((depts ?? []) as { id: string; name: string; code: string }[]).map(d => [d.id, d]))
  const jtMap   = new Map(((jts   ?? []) as { id: string; name: string }[]).map(j => [j.id, j]))
  const whMap   = new Map(((whs   ?? []) as { id: string; code: string; name: string }[]).map(w => [w.id, w]))

  const waByEmp = new Map<string, { warehouse_id: string; warehouse: { id: string; code: string; name: string } | null }[]>()
  for (const wa of ((waRows ?? []) as { employee_id: string; warehouse_id: string }[])) {
    const list = waByEmp.get(wa.employee_id) ?? []
    list.push({ warehouse_id: wa.warehouse_id, warehouse: whMap.get(wa.warehouse_id) ?? null })
    waByEmp.set(wa.employee_id, list)
  }

  // ── Quản lý trực tiếp ────────────────────────────────────────────────────
  const mgrIds = [...new Set(emps.map(e => e.manager_id).filter((x): x is string => !!x))]
  // cũng chunk 300 — số quản lý ít hơn nhân sự nhưng vẫn tăng theo quy mô, đừng để vỡ URL
  const mgrs = mgrIds.length
    ? await fetchAllByIdChunks(mgrIds, chunk => supabase.from('Employee')
        .select('id, name, employee_code').in('id', chunk).order('id'))
    : ([] as { id: string; name: string; employee_code: string }[])
  const mgrMap = new Map(((mgrs ?? []) as { id: string; name: string; employee_code: string }[]).map(m => [m.id, m]))

  return emps.map(emp => ({
    ...emp,
    dept:             deptMap.get(emp.department_id ?? '') ?? null,
    job_title:        jtMap.get(emp.job_title_id ?? '')   ?? null,
    warehouse_access: waByEmp.get(emp.id)                 ?? [],
    manager:          mgrMap.get(emp.manager_id ?? '')    ?? null,
  }))
}

// ─── List ─────────────────────────────────────────────────────────────────────

// Trang Quản lý người dùng — phân trang SERVER (RPC `hr_employees_page`).
// Đo thật 28/07: trả cả bảng thì 3.000 nhân sự = 2.495KB (trần 4,5MB response của Vercel ở
// ~5.400 NV) và mọi bộ lọc/tìm kiếm chạy ở trình duyệt trên tập đã tải. Scope nhân sự vẫn
// resolve ở đây (kho ∩ cấp dưới theo JobTitle) rồi truyền xuống RPC bằng THAM SỐ MẢNG —
// POST body nên không dính trần ~300 id trên URL.
export async function listEmployeesPaged(req: Request, res: Response) {
  const q = req.query as Record<string, string | undefined>
  const pageNum  = Math.max(1, parseInt(String(q.page ?? '1'), 10) || 1)
  const pageSize = Math.min(500, Math.max(1, parseInt(String(q.page_size ?? '100'), 10) || 100))
  const scope = await visibleEmployeeIds(req)

  const { data, error } = await supabase.rpc('hr_employees_page', {
    p_scope_ids:    scope === null ? null : [...scope],
    p_dept:         q.department_id || null,
    p_jt_id:        q.job_title_id || null,
    p_wh:           q.warehouse_id || null,
    p_search:       q.search || null,
    p_active:       q.is_active === undefined || q.is_active === '' ? null : String(q.is_active),
    p_incl_deleted: q.include_deleted === 'true',
    p_status:       q.status || null,
    p_offset:       (pageNum - 1) * pageSize,
    p_limit:        pageSize,
  })
  if (error) return fail(res, error)
  const pd = (data ?? {}) as { ids?: string[]; total?: number; active?: number; paused?: number; hidden?: number }
  const ids = pd.ids ?? []
  // fetchFull chỉ nạp ĐÚNG nhân sự của trang này (đã chunk 300 bên trong)
  const rows = ids.length ? await fetchFull({ ids, include_deleted: true }) : []
  // Trạng thái KHOÁ đăng nhập (auth_attempts, 03/09) — 1 truy vấn cho cả trang (chunk 300 khoá), chỉ dòng đang khoá.
  const acctKeys = rows.map(r => r.email).filter((e): e is string => !!e).map(e => `acct:${e.trim().toLowerCase()}`)
  const nowIso = new Date().toISOString()
  const locks = acctKeys.length ? await fetchAllByIdChunks(acctKeys, chunk => supabase.from('auth_attempts')
    .select('key, locked_until').in('key', chunk).gt('locked_until', nowIso).order('key')) as { key: string; locked_until: string }[] : []
  const lockByKey = new Map(locks.map(l => [l.key, l.locked_until]))
  const byId = new Map(rows.map(r => [r.id, {
    ...r, locked_until: r.email ? lockByKey.get(`acct:${r.email.trim().toLowerCase()}`) ?? null : null,
  }]))
  return ok(res, {
    rows: ids.map(id => byId.get(id)).filter(Boolean),
    total: pd.total ?? 0, active: pd.active ?? 0, paused: pd.paused ?? 0, hidden: pd.hidden ?? 0,
    page: pageNum, page_size: pageSize,
  })
}

export async function listEmployees(req: Request, res: Response) {
  try {
    // Chế độ MẢNG giữ nguyên cho các consumer cần roster đầy đủ (Sơ đồ tổ chức, chọn người
    // trong Nhập kho, map tên ở Nghỉ phép) — chỉ trang Quản lý người dùng truyền ?page=.
    if (req.query.page) return await listEmployeesPaged(req, res)
    const { department_id, is_active, search, include_deleted, view } = req.query as Record<string, string>
    const scope = await visibleEmployeeIds(req)
    const data = await fetchFull({
      department_id: department_id || undefined,
      is_active: is_active !== undefined ? is_active === 'true' : undefined,
      search: search || undefined,
      include_deleted: include_deleted === 'true',
      // ?view=lite — chỉ cột dựng sơ đồ / đổ dropdown (Sơ đồ tổ chức, ô chọn NV ở Nghỉ phép).
      // Hồ sơ đầy đủ ≈ 830 B/dòng ⇒ vượt trần 4,5MB từ ~5.400 người.
      lite: view === 'lite',
    })
    return ok(res, scope === null ? data : data.filter(e => scope.has(e.id)))
  } catch (e) { return fail(res, String(e)) }
}

export async function getEmployee(req: Request, res: Response) {
  try {
    const scope = await visibleEmployeeIds(req)
    if (scope !== null && !scope.has(req.params.id)) return fail(res, 'Không có quyền xem nhân viên này', 403)
    const rows = await fetchFull({ ids: [req.params.id], include_deleted: true })
    if (!rows.length) return fail(res, 'Không tìm thấy nhân viên', 404)
    return ok(res, rows[0])
  } catch (e) { return fail(res, String(e)) }
}

// ─── Create ───────────────────────────────────────────────────────────────────

export async function createEmployee(req: Request, res: Response) {
  try {
    const {
      name, employee_code, email, phone,
      department_id, job_title_id,
      allowed_categories, warehouse_scope,
      warehouse_ids = [],
      ncc_id, is_driver = false, manager_id,
    } = req.body as {
      name: string; employee_code: string; email?: string; phone?: string
      department_id?: string | null; job_title_id?: string | null
      allowed_categories?: string[]; warehouse_scope?: string
      warehouse_ids?: string[]
      ncc_id?: string | null; is_driver?: boolean; manager_id?: string | null
    }

    if (!txt(name) || !txt(employee_code)) return fail(res, 'name và employee_code là bắt buộc', 400)
    // Tài khoản mới cũng phải có kho ngay từ đầu — xem emptyScopeError. `warehouse_ids` mặc định `[]`
    // nên nếu không chặn ở đây thì "tạo tài khoản rồi gán kho sau" chính là đường sinh ra kẽ hở.
    if (await emptyScopeError(res, '', warehouse_scope ?? 'ASSIGNED', warehouse_ids, allowed_categories)) return
    if (await badWarehouseError(res, warehouse_ids)) return

    // ── ỦY QUYỀN CÓ RÀO CHẮN (delegation, không leo thang) ──────────────────────
    // Quản lý đơn vị (có user_admin.create) TẠO ĐƯỢC tài khoản, nhưng KHÔNG được vượt
    // quyền/kho/loại của chính mình → tránh tự nâng cấp qua việc tạo tài khoản khác.
    const callerSuper = isSuperadmin(req)
    if (!callerSuper) {
      // 1. Không tạo tài khoản superadmin
      if (name === 'Admin' || employee_code === 'ADMIN')
        return fail(res, 'Không thể tạo tài khoản Admin', 403)
      // 2. Không đặt phạm vi toàn hệ thống (NATIONAL) — chỉ Admin
      if (warehouse_scope && warehouse_scope !== 'ASSIGNED')
        return fail(res, 'Chỉ Admin được đặt phạm vi kho toàn hệ thống', 403)
      // 3. Kho gán cho tài khoản mới ⊆ kho của người tạo
      const myWhs = new Set(req.user?.warehouse_ids ?? [])
      if (warehouse_ids.some(w => !myWhs.has(w)))
        return fail(res, 'Không thể gán kho ngoài phạm vi của bạn', 403)
      // 4. Loại hàng gán ⊆ loại của người tạo (nếu người tạo bị giới hạn loại)
      const myCats = req.user?.allowed_categories ?? []
      if (myCats.length && Array.isArray(allowed_categories) && allowed_categories.some(c => !myCats.includes(c)))
        return fail(res, 'Không thể gán loại hàng ngoài phạm vi của bạn', 403)
      // 5. Chống leo thang: quyền của CHỨC DANH gán cho tài khoản mới ⊆ quyền người tạo
      if (job_title_id) {
        const { data: jt } = await supabase.from('JobTitle').select('module_permissions').eq('id', job_title_id).maybeSingle()
        const escErr = escalationError(req, (jt as { module_permissions?: Record<string, string[]> } | null)?.module_permissions)
        if (escErr) return fail(res, escErr, 403)
      }
    }

    const empId = randomUUID()
    const tempPassword = generateTempPassword()
    const hashedPw = await bcrypt.hash(tempPassword, 10)

    // Default loại hàng: người tạo là Admin → toàn bộ danh mục; non-admin → GIỚI HẠN theo
    // loại của người tạo (không để tài khoản mới mặc định rộng hơn người tạo).
    let defaultCategories = allowed_categories
    if (defaultCategories === undefined) {
      if (!callerSuper && (req.user?.allowed_categories?.length ?? 0) > 0) {
        defaultCategories = req.user!.allowed_categories
      } else {
        const { data: whTypes } = await supabase.from('LookupValue')
          .select('value').eq('type', 'warehouse_type').order('sort_order')
        defaultCategories = ((whTypes ?? []) as { value: string }[]).map(t => t.value)
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const now = new Date().toISOString()
    const actor = req.user?.name || null
    const { error } = await supabase.from('Employee').insert({
      id: empId, name: String(name).trim(), employee_code: String(employee_code).trim(),
      email: txt(email), phone: txt(phone),
      department_id: department_id || null,
      job_title_id:  job_title_id  || null,
      allowed_categories: defaultCategories,
      warehouse_scope: warehouse_scope ?? 'ASSIGNED',
      ncc_id: ncc_id || null,
      is_driver: is_driver ?? false,
      manager_id: manager_id || null,
      password: hashedPw,
      is_active: true,
      created_at: now,
      updated_at: now,
      created_by: actor,
      updated_by: actor,
    })
    if (error) return fail(res, error)

    if (warehouse_ids.length > 0) {
      // KHÔNG nuốt lỗi: ghi kho hỏng mà vẫn trả 201 là đẻ ra tài khoản 0 kho — trạng thái mà
      // emptyScopeError vừa cấm ở ngay đầu hàm này.
      const { error: waErr } = await setWarehousesOf(empId, warehouse_ids)
      if (waErr) return fail(res, `Tạo tài khoản xong nhưng KHÔNG gán được kho: ${waErr.message}`, 500)
    }

    const rows = await fetchFull({ ids: [empId] })
    await logAdmin(req, { action: 'EMPLOYEE_CREATE', target_type: 'Employee', target_id: empId, target_label: `${employee_code} · ${name}`,
      after: { employee_code, name, email: email || null, job_title_id: job_title_id || null, warehouse_scope: warehouse_scope ?? 'ASSIGNED', warehouse_ids, allowed_categories: defaultCategories } })
    return ok(res, { ...rows[0], temp_password: tempPassword }, 201)
  } catch (e) { return fail(res, String(e)) }
}

// ─── Update ───────────────────────────────────────────────────────────────────

/**
 * CHẶN trạng thái "phạm vi ASSIGNED nhưng KHÔNG kho nào" — trạng thái này VÔ NGHĨA về nghiệp vụ
 * (người đó không làm được gì) và NGUY HIỂM về kỹ thuật: app đọc mảng kho rỗng theo HAI cách trái
 * ngược nhau — `[]` giữ nguyên ⇒ chặn sạch (Tồn kho ghi, Nhập, Xuất), nhưng `ids.length ? ids : null`
 * ⇒ null ⇒ **KHÔNG giới hạn** (Tổng quan, Truy xuất lô, Chi phí kho, facet Tồn kho, dồn/tách pallet).
 * Đo thật 30/08 trên staging: tài khoản chưa gán kho nào nhìn thấy ĐÚNG BẰNG superadmin ở 5 màn.
 *
 * Vá 15 chỗ đọc thì chắc chắn sót (chính lượt quét tay này đã sót 2 chỗ so với đo thực tế) — nên
 * chặn ở CỬA GHI để trạng thái đó không tồn tại; khi ấy hai cách đọc cho cùng một đáp án.
 * Cùng triết lý với loại hàng: `allowed_categories` bỏ trống thì tự điền CẢ danh mục (dòng ~378),
 * cũng là để mảng rỗng không bao giờ xuất hiện.
 *
 * Trả true nghĩa là ĐÃ gửi lỗi cho client, caller phải dừng.
 * @param nextScope   phạm vi SAU khi ghi; undefined = không đổi (đọc lại từ DB)
 * @param nextWhIds   danh sách kho SAU khi ghi; undefined = không đổi (đếm lại từ DB)
 */
/**
 * Kho gán phải CÓ THẬT. Không kiểm thì `emptyScopeError` bị vô hiệu hoàn toàn: nó đếm ĐỘ DÀI mảng,
 * nên gửi một id kho không tồn tại là qua cửa — rồi lệnh ghi `UserWarehouseAccess` hỏng vì khoá
 * ngoại và (trước bản vá này) bị NUỐT, để lại đúng tài khoản 0 kho mà chốt chặn sinh ra để ngăn.
 * Đo thật 30/08: gửi id toàn số 0 → HTTP 201, tài khoản có 0 kho.
 * Kiểm TRƯỚC khi ghi để không tạo ra bản ghi dở dang.
 */
async function badWarehouseError(res: Response, ids: string[] | undefined): Promise<boolean> {
  if (!ids?.length) return false
  const uniq = [...new Set(ids)]
  // Chunk 300: một đơn vị có hàng trăm kho NPP, mà `.in()` nằm trên URL của PostgREST (trần ~300 id
  // uuid) và response bị cap 1.000 dòng. Thiếu chunk thì id cuối danh sách bị coi là "không tồn tại"
  // — tức chặn OAN đúng lúc người ta gán nhiều kho nhất.
  const rows = await fetchAllByIdChunks(uniq, chunk =>
    supabase.from('Warehouse').select('id').in('id', chunk).order('id'))
  const found = new Set((rows as { id: string }[]).map(w => w.id))
  const missing = uniq.filter(id => !found.has(id))
  if (missing.length === 0) return false
  fail(res, `Kho không tồn tại: ${missing.join(', ')}`, 400)
  return true
}

async function emptyScopeError(
  res: Response, empId: string, nextScope: string | undefined, nextWhIds: string[] | undefined,
  nextCats?: string[] | undefined,
): Promise<boolean> {
  if (nextScope === undefined && nextWhIds === undefined && nextCats === undefined) return false
  let scope = nextScope
  if (scope === undefined) {
    const { data } = await supabase.from('Employee').select('warehouse_scope').eq('id', empId).maybeSingle()
    scope = (data as { warehouse_scope: string | null } | null)?.warehouse_scope ?? 'ASSIGNED'
  }
  if (scope === 'NATIONAL') return false          // toàn quốc thì không cần gán kho/loại
  // TRỤC LOẠI HÀNG y hệt trục kho: `scopeCategoriesOf` cũng đọc mảng rỗng là "không giới hạn".
  // Lúc TẠO thì BE tự điền CẢ danh mục nên rỗng không xuất hiện, nhưng form Sửa cho phép BỎ TICK
  // HẾT ⇒ lưu `[]` ⇒ nhìn thấy MỌI loại. Đo thật 30/08: tài khoản bỏ tick hết thấy FG01+FG02,
  // người được cấp đúng FG01 chỉ thấy FG01.
  if (nextCats !== undefined && nextCats.length === 0) {
    fail(res, 'Tài khoản theo phạm vi kho được gán thì phải chọn ÍT NHẤT 1 loại hàng — '
      + 'bỏ tick hết là tài khoản đọc được MỌI loại hàng', 422)
    return true
  }
  let count = nextWhIds?.length
  if (count === undefined) {
    const { data } = await supabase.from('UserWarehouseAccess').select('warehouse_id').eq('employee_id', empId)
    count = (data ?? []).length
  }
  if (count > 0) return false
  fail(res, 'Tài khoản theo phạm vi kho được gán thì phải gán ÍT NHẤT 1 kho — '
    + 'để trống là tài khoản vừa không thao tác được, vừa đọc được dữ liệu của mọi kho', 422)
  return true
}

export async function updateEmployee(req: Request, res: Response) {
  try {
    if (!isSuperadmin(req)) return fail(res, 'Chỉ Admin được sửa hồ sơ nhân viên', 403)
    const { id } = req.params
    const {
      name, phone, email, employee_code,
      department_id, job_title_id,
      allowed_categories, warehouse_scope,
      warehouse_ids,
      is_active,
      ncc_id, is_driver, manager_id,
    } = req.body as {
      name?: string; phone?: string; email?: string; employee_code?: string
      department_id?: string | null; job_title_id?: string | null
      allowed_categories?: string[]; warehouse_scope?: string
      warehouse_ids?: string[]
      is_active?: boolean
      ncc_id?: string | null; is_driver?: boolean; manager_id?: string | null
    }

    if (await emptyScopeError(res, id, warehouse_scope, warehouse_ids, allowed_categories)) return
    if (await badWarehouseError(res, warehouse_ids)) return

    // Build update object explicitly — exclude undefined fields so Supabase doesn't overwrite them with null
    // (quyền nằm trên JobTitle, không phải Employee — không đụng module_permissions ở đây)
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: req.user?.name || null }
    if (name              !== undefined) updates.name              = txt(name)
    if (phone             !== undefined) updates.phone             = txt(phone)
    if (email             !== undefined) updates.email             = txt(email)
    if (employee_code     !== undefined) updates.employee_code     = txt(employee_code)
    if ((name !== undefined && !updates.name) || (employee_code !== undefined && !updates.employee_code)) return fail(res, 'Tên và mã nhân viên không được để trống', 400)
    if (is_active === false && id === req.user?.sub) return fail(res, 'Không thể tự tạm dừng tài khoản đang đăng nhập', 400)
    if (department_id     !== undefined) updates.department_id     = department_id
    if (job_title_id      !== undefined) updates.job_title_id      = job_title_id
    if (allowed_categories !== undefined) updates.allowed_categories = allowed_categories
    if (warehouse_scope   !== undefined) updates.warehouse_scope   = warehouse_scope
    if (is_active         !== undefined) updates.is_active         = is_active
    if (ncc_id            !== undefined) updates.ncc_id            = ncc_id
    if (is_driver         !== undefined) updates.is_driver         = is_driver
    if (manager_id        !== undefined) updates.manager_id        = manager_id || null

    // Bản TRƯỚC để ghi sổ quản trị (chỉ các cột có thể đổi ở đây + kho hiện gán)
    const beforeRows = await fetchFull({ ids: [id], include_deleted: true })
    const beforeRow = beforeRows[0] as (typeof beforeRows[number] & { warehouse_access?: { warehouse_id: string }[] }) | undefined
    if (!beforeRow) return fail(res, 'Không tìm thấy nhân viên — có thể đã bị xoá, hãy tải lại trang', 404)
    if (is_active === true && beforeRow.deleted_at) return fail(res, 'Tài khoản đã bị xoá — dùng Khôi phục trước khi bật lại', 409)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await supabase.from('Employee')
      .update(updates)
      .eq('id', id)
    if (error) return fail(res, error)

    if (warehouse_ids !== undefined) {
      const { error: waErr } = await setWarehousesOf(id, warehouse_ids)
      if (waErr) return fail(res, waErr)
    }

    const rows = await fetchFull({ ids: [id] })
    if (beforeRow) {
      const { updated_at: _u, updated_by: _b, ...changed } = updates
      const d = diffFields(
        { ...beforeRow, warehouse_ids: (beforeRow.warehouse_access ?? []).map(w => w.warehouse_id).sort() },
        { ...changed, ...(warehouse_ids !== undefined ? { warehouse_ids: [...warehouse_ids].sort() } : {}) })
      if (Object.keys(d.after).length)
        await logAdmin(req, { action: 'EMPLOYEE_UPDATE', target_type: 'Employee', target_id: id, target_label: `${beforeRow.employee_code} · ${beforeRow.name}`, ...d })
    }
    return ok(res, rows[0])
  } catch (e) { return fail(res, String(e)) }
}

// ─── Set quản lý trực tiếp (kéo-thả sơ đồ tổ chức) ─────────────────────────────

export async function setManager(req: Request, res: Response) {
  try {
    if (await blockIfTargetSuperadmin(req, res)) return
    if (await blockIfOutOfScope(req, res, req.params.id)) return
    const { id } = req.params
    const { manager_id } = req.body as { manager_id?: string | null }
    const mgr = manager_id || null
    if (mgr === id) return fail(res, 'Không thể đặt chính mình làm quản lý', 400)

    // chống vòng lặp: mgr không được là cấp dưới (hậu duệ) của id
    if (mgr) {
      let cur: string | null = mgr
      const seen = new Set<string>()
      while (cur) {
        if (cur === id) return fail(res, 'Không thể tạo vòng lặp quản lý', 400)
        if (seen.has(cur)) break
        seen.add(cur)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const r: { data: { manager_id: string | null } | null } = await supabase.from('Employee').select('manager_id').eq('id', cur).maybeSingle()
        cur = r.data?.manager_id ?? null
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await supabase.from('Employee')
      .update({ manager_id: mgr, updated_at: new Date().toISOString(), updated_by: req.user?.name || null })
      .eq('id', id)
    if (error) return fail(res, error)
    const rows = await fetchFull({ ids: [id] })
    await logAdmin(req, { action: 'MANAGER_SET', target_type: 'Employee', target_id: id, target_label: rows[0] ? `${rows[0].employee_code} · ${rows[0].name}` : id, after: { manager_id: mgr } })
    return ok(res, rows[0])
  } catch (e) { return fail(res, String(e)) }
}

// ─── Set password (admin only) ────────────────────────────────────────────────

export async function setPassword(req: Request, res: Response) {
  try {
    if (await blockIfTargetSuperadmin(req, res)) return
    if (await blockIfOutOfScope(req, res, req.params.id)) return
    const { id } = req.params
    const { password } = req.body as { password?: unknown }
    const { data: target } = await supabase.from('Employee').select('email, employee_code').eq('id', id).maybeSingle()
    if (!target) return fail(res, 'Không tìm thấy nhân viên', 404)
    const t = target as { email: string | null; employee_code: string }
    // Chính sách mật khẩu tập trung (utils/passwordPolicy) — admin đặt cũng phải theo, không có "mật khẩu tạm 123456"
    const policyErr = passwordError(password, { email: t.email, employee_code: t.employee_code })
    if (policyErr) return fail(res, policyErr, 400)

    const hash = await bcrypt.hash(password as string, 10)
    const { error } = await supabase.from('Employee')
      .update({ password: hash, updated_at: new Date().toISOString() })
      .eq('id', id)
    if (error) return fail(res, error)

    // Sổ quản trị: chỉ ghi SỰ KIỆN đặt mật khẩu, không bao giờ ghi giá trị
    await logAdmin(req, { action: 'PASSWORD_SET', target_type: 'Employee', target_id: id, target_label: `${t.employee_code} · ${t.email ?? ''}` })
    return ok(res, { message: 'Đặt mật khẩu thành công' })
  } catch (e) { return fail(res, String(e)) }
}

// ─── Nhật ký quản trị (03/09) — GET /masterdata/admin-audit?page&page_size&action&search&from&to ──
// Đọc bảng admin_audit_events (services/adminAudit). Phân trang SERVER (range + count) — sổ lớn dần vô hạn.
// `search` khớp actor_name / target_label / target_id (ilike, escape). from/to = ngày VN.
export async function listAdminAudit(req: Request, res: Response) {
  try {
    const q = req.query as Record<string, string | undefined>
    const pageNum  = Math.max(1, parseInt(String(q.page ?? '1'), 10) || 1)
    const pageSize = Math.min(200, Math.max(1, parseInt(String(q.page_size ?? '50'), 10) || 50))
    const action = q.action && (ADMIN_AUDIT_ACTIONS as readonly string[]).includes(q.action) ? q.action : null
    if (q.action && !action) return fail(res, `Hành động không hợp lệ (hợp lệ: ${ADMIN_AUDIT_ACTIONS.join(', ')})`, 400)
    const dateRe = /^\d{4}-\d{2}-\d{2}$/
    if ((q.from && !dateRe.test(q.from)) || (q.to && !dateRe.test(q.to))) return fail(res, 'from/to phải là YYYY-MM-DD', 400)

    let sel = supabase.from('admin_audit_events')
      .select('id, actor_id, actor_name, ip, action, target_type, target_id, target_label, before, after, created_at', { count: 'exact' })
    if (action) sel = sel.eq('action', action)
    if (q.from) sel = sel.gte('created_at', new Date(`${q.from}T00:00:00+07:00`).toISOString())
    if (q.to)   sel = sel.lt('created_at', new Date(new Date(`${q.to}T00:00:00+07:00`).getTime() + 86400_000).toISOString())
    if (q.search) { const s = safeSearch(q.search); sel = sel.or(`actor_name.ilike.%${s}%,target_label.ilike.%${s}%,target_id.ilike.%${s}%`) }
    const from = (pageNum - 1) * pageSize
    const { data, error, count } = await sel.order('created_at', { ascending: false }).range(from, from + pageSize - 1)
    if (error) return fail(res, error)
    return ok(res, { rows: data ?? [], total: count ?? 0, page: pageNum, page_size: pageSize, actions: ADMIN_AUDIT_ACTIONS })
  } catch (e) { return fail(res, String(e)) }
}

// ─── Mở khoá đăng nhập (03/09) ────────────────────────────────────────────────
// Khoá 10 lần sai/15' nằm ở bảng auth_attempts (migration 20260903). Trước đây mở khoá = xoá dòng bằng tay
// trong DB — không admin đơn vị nào làm được. Gỡ CẢ khoá `ip:` của những địa chỉ tài khoản này vừa đăng nhập
// sai trong 15' (30 sai/15' theo IP): mở khoá tài khoản mà máy của người đó vẫn bị chặn thì như chưa mở.
const AUTH_KEY_PREFIX = { acct: 'acct:', ip: 'ip:' }

export async function unlockAccount(req: Request, res: Response) {
  try {
    if (await blockIfTargetSuperadmin(req, res)) return
    if (await blockIfOutOfScope(req, res, req.params.id)) return
    const { data: emp } = await supabase.from('Employee').select('id, email').eq('id', req.params.id).maybeSingle()
    if (!emp) return fail(res, 'Không tìm thấy nhân viên', 404)
    const email = String((emp as { email: string | null }).email ?? '').trim().toLowerCase()
    if (!email) return fail(res, 'Nhân viên chưa có tên đăng nhập', 400)

    const since = new Date(Date.now() - 15 * 60_000).toISOString()
    const { data: evs } = await supabase.from('auth_login_events').select('ip')
      .eq('email', email).eq('ok', false).gte('created_at', since).limit(50)
    const ips = [...new Set(((evs ?? []) as { ip: string | null }[]).map(e => e.ip).filter((x): x is string => !!x))]
    const keys = [`${AUTH_KEY_PREFIX.acct}${email}`, ...ips.map(ip => `${AUTH_KEY_PREFIX.ip}${ip}`)]
    // ≤51 khoá (1 acct + ≤50 ip) — xoá theo lô cho khớp luật `.in()` qua chunk (DELETE cũng đi URL)
    for (const chunk of [keys.slice(0, 300)]) {
      const { error } = await supabase.from('auth_attempts').delete().in('key', chunk)
      if (error) return fail(res, error)
    }
    // Vết: ai mở khoá cho ai (nhật ký đăng nhập là nơi kiểm tra chuỗi khoá/mở)
    await supabase.from('auth_login_events').insert({
      email, ip: String(req.ip ?? ''), ok: true, reason: `UNLOCKED_BY:${req.user?.sub ?? ''}`, employee_id: (emp as { id: string }).id,
    })
    await logAdmin(req, { action: 'ACCOUNT_UNLOCK', target_type: 'Employee', target_id: (emp as { id: string }).id, target_label: email, after: { keys_cleared: keys.length } })
    return ok(res, { message: 'Đã mở khoá đăng nhập', keys_cleared: keys.length })
  } catch (e) { return fail(res, String(e)) }
}

// ─── Delete ───────────────────────────────────────────────────────────────────

/** Xoá cứng chỉ dành cho tài khoản vừa tạo nhầm. Bảng công, đơn nghỉ có khoá ngoại ON DELETE CASCADE: xoá cứng người từng đi làm là MẤT LUÔN
 *  bảng công của họ (trước 16/12 chỉ kiểm nhập / tồn / quét xuất ⇒ nhân viên không quét hàng bị xoá sạch công). Đã từng đăng nhập ⇒ có thể để lại
 *  tên ở bất kỳ sổ nào (cột *_by không khoá ngoại) ⇒ chỉ ẩn. Đếm lỗi thì ném — không đếm được không có nghĩa là "chưa có gì". */
const HARD_DELETE_DAYS = 30
async function employeeHasHistory(id: string, createdAt: string | null): Promise<boolean> {
  // sổ đăng nhập có hạn giữ, nên tài khoản cũ luôn coi là có lịch sử
  if (!createdAt || Date.now() - utcMs(createdAt) > HARD_DELETE_DAYS * 86_400_000) return true
  const head = { count: 'exact' as const, head: true }
  const checks = await Promise.all([
    supabase.from('auth_login_events').select('id', head).eq('employee_id', id).eq('ok', true).is('reason', null),
    supabase.from('Attendance').select('id', head).eq('employee_id', id),
    supabase.from('LeaveRequest').select('id', head).eq('employee_id', id),
    supabase.from('WorkAssignment').select('id', head).eq('employee_id', id),
    supabase.from('ProductionImport').select('id', head).or(`imported_by.eq.${id},created_by.eq.${id}`),
    supabase.from('InventoryEntry').select('id', head).eq('created_by', id),
    supabase.from('OutboundScanEntry').select('id', head).eq('scanned_by', id),
  ])
  for (const c of checks) if (c.error) throw c.error
  return checks.some(r => (r.count ?? 0) > 0)
}

export async function deleteEmployee(req: Request, res: Response) {
  try {
    if (await blockIfTargetSuperadmin(req, res)) return
    if (await blockIfOutOfScope(req, res, req.params.id)) return
    const { id } = req.params
    if (id === req.user?.sub) return fail(res, 'Không thể tự xoá tài khoản đang đăng nhập', 400)
    // Nhãn cho sổ quản trị lấy TRƯỚC khi xoá (xoá cứng xong thì không còn tên)
    const { data: tgt } = await supabase.from('Employee').select('employee_code, name, created_at').eq('id', id).maybeSingle()
    // Không có người này thì không có gì để xoá — và tuyệt đối không ghi một dòng "đã xoá nhân sự"
    // vào NHẬT KÝ QUẢN TRỊ cho một id không tồn tại (đo 07/09: sổ ghi 1 dòng cho id ma). Nhật ký là
    // chứng cứ ai làm gì; bơm vào đó việc chưa từng xảy ra là làm hỏng đúng thứ dùng để tra cứu.
    if (!tgt) return fail(res, 'Không tìm thấy nhân viên — có thể đã bị xoá trước đó', 404)
    const label = `${(tgt as { employee_code: string }).employee_code} · ${(tgt as { name: string }).name}`
    const audit = (mode: 'soft' | 'hard') => logAdmin(req, { action: 'EMPLOYEE_DELETE', target_type: 'Employee', target_id: id, target_label: label, after: { deleted: mode } })

    const hasHistory = await employeeHasHistory(id, (tgt as { created_at: string | null }).created_at)
    if (hasHistory) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error: softErr } = await supabase.from('Employee')
        .update({ deleted_at: new Date().toISOString(), is_active: false, updated_at: new Date().toISOString() })
        .eq('id', id)
      if (softErr) return fail(res, softErr)
      await audit('soft')
      return ok(res, { message: 'Nhân viên có lịch sử hoạt động — đã ẩn khỏi danh sách', deleted: 'soft' })
    }

    // Không có lịch sử → hard delete (FK constraint thực như UserWarehouseAccess sẽ cascade)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error: hardErr } = await supabase.from('Employee').delete().eq('id', id)
    if (!hardErr) { await audit('hard'); return ok(res, { message: 'Đã xóa nhân viên', deleted: 'hard' }) }

    // Vẫn còn FK constraint DB-level khác (23503) → soft delete
    if (hardErr.code === '23503') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error: softErr } = await supabase.from('Employee')
        .update({ deleted_at: new Date().toISOString(), is_active: false, updated_at: new Date().toISOString() })
        .eq('id', id)
      if (softErr) return fail(res, softErr)
      await audit('soft')
      return ok(res, { message: 'Nhân viên có lịch sử hoạt động — đã ẩn khỏi danh sách', deleted: 'soft' })
    }

    return fail(res, hardErr)
  } catch (e) { return fail(res, String(e)) }
}

// ─── Restore (undo soft delete) ───────────────────────────────────────────────

export async function restoreEmployee(req: Request, res: Response) {
  try {
    if (await blockIfTargetSuperadmin(req, res)) return
    if (await blockIfOutOfScope(req, res, req.params.id)) return
    const { id } = req.params
    // "Khôi phục" chỉ được HOÀN TÁC MỘT LẦN XOÁ. Bản cũ update vô điều kiện nên nó cũng bật lại
    // `is_active` của tài khoản bị KHOÁ (`is_active=false`, chưa từng xoá — thao tác kỷ luật/nghỉ
    // việc, làm bằng quyền `user_admin.edit`). Người chỉ có quyền XOÁ mở lại được tài khoản mà
    // người khác vừa khoá = leo thang quyền (đo 06/09, gói QA 49 phép [69]).
    const { data: cur } = await supabase.from('Employee')
      .select('id, deleted_at, employee_code, name').eq('id', id).maybeSingle()
    if (!cur) return fail(res, 'Không tìm thấy nhân viên', 404)
    if (!(cur as { deleted_at: string | null }).deleted_at) {
      return fail(res, 'Tài khoản này chưa bị xoá nên không có gì để khôi phục. '
        + 'Nếu tài khoản đang bị KHOÁ, hãy mở lại ở phần Sửa thông tin (cần quyền sửa nhân viên).', 400)
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await supabase.from('Employee')
      .update({ deleted_at: null, is_active: true, updated_at: new Date().toISOString() })
      .eq('id', id)
    if (error) return fail(res, error)
    const rows = await fetchFull({ ids: [id], include_deleted: true })
    await logAdmin(req, { action: 'EMPLOYEE_RESTORE', target_type: 'Employee', target_id: id, target_label: rows[0] ? `${rows[0].employee_code} · ${rows[0].name}` : id })
    return ok(res, rows[0])
  } catch (e) { return fail(res, String(e)) }
}

// ─── Warehouse access ─────────────────────────────────────────────────────────

export async function setWarehouseAccess(req: Request, res: Response) {
  try {
    if (!isSuperadmin(req)) return fail(res, 'Chỉ Admin được sửa phạm vi kho', 403)
    const { id } = req.params
    const { warehouse_ids } = req.body as { warehouse_ids: string[] }
    // Body thiếu/sai kiểu → 400 sạch (bodyfuzz 31/08: {} làm .filter trên undefined nổ 500)
    if (!Array.isArray(warehouse_ids)) return fail(res, 'warehouse_ids phải là MẢNG id kho', 400)
    if (await emptyScopeError(res, id, undefined, warehouse_ids)) return
    if (await badWarehouseError(res, warehouse_ids)) return

    const { data: beforeWa } = await supabase.from('UserWarehouseAccess').select('warehouse_id').eq('employee_id', id).limit(1000)
    const beforeIds = ((beforeWa ?? []) as { warehouse_id: string }[]).map(w => w.warehouse_id).sort()

    const { error: waErr } = await setWarehousesOf(id, warehouse_ids)
    if (waErr) return fail(res, waErr)

    const rows = await fetchFull({ ids: [id] })
    const afterIds = [...warehouse_ids].sort()
    if (JSON.stringify(beforeIds) !== JSON.stringify(afterIds))
      await logAdmin(req, { action: 'WAREHOUSE_ACCESS', target_type: 'Employee', target_id: id, target_label: rows[0] ? `${rows[0].employee_code} · ${rows[0].name}` : id,
        before: { warehouse_ids: beforeIds }, after: { warehouse_ids: afterIds } })
    return ok(res, rows[0])
  } catch (e) { return fail(res, String(e)) }
}
