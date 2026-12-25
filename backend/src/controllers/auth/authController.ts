import { Request, Response } from 'express'
import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import { supabase, db } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { JWT_SECRET, type JwtPayload } from '../../middlewares/auth'
import { ALL_PERMISSIONS } from '../../config/permissions'
import { passwordError } from '../../utils/passwordPolicy'
import { tokenBeforePasswordChange, PASSWORD_CHANGED_MSG } from '../../utils/sessionAge'
import { applyRoleSim, type RoleSim, type zRoleSim } from '../../services/roleSim'
import { logAdmin } from '../../services/adminAudit'
import { fetchAllRowsParallel } from '../../utils/pagination'
import { normalizePlate } from '../../utils/plate'
import type { z } from 'zod'

// 24h thay vì 7d: giảm cửa sổ token-bị-trộm-của-tài-khoản-đã-vô-hiệu-hóa gọi API trực tiếp
// (từ ≤7 ngày xuống ≤1 ngày). FE refreshUser (5' + on-load) tái cấp token mới → phiên đang
// dùng KHÔNG hết hạn; chỉ phải đăng nhập lại nếu đóng app >24h. Áp cho cả token app + vé realtime.
const JWT_EXPIRY = '1d'

// Hash giả (cố định lúc load) để bcrypt.compare LUÔN chạy kể cả khi không tìm thấy
// tài khoản → cân bằng thời gian phản hồi, chống timing-attack enumerate email.
const DUMMY_HASH = bcrypt.hashSync('timing-attack-dummy-password', 10)

// Chuẩn hóa email nhập vào để so khớp AN TOÀN: escape ký tự đại diện LIKE (% _ \)
// → dùng với .ilike() giữ so-khớp-không-phân-biệt-hoa-thường nhưng KHÔNG cho input
// chứa `%`/`_` biến thành wildcard (chống LIKE-injection khớp tài khoản bất kỳ).
function escapeLikeEmail(raw: string): string {
  return raw.trim().replace(/[\\%_]/g, m => '\\' + m)
}

/** DB không đọc được lúc phát phiên. Phân biệt với "tài khoản bị khoá": trả 503 để máy khách giữ nguyên phiên đang dùng.
 *  Trước 16/12 lỗi đọc bị bỏ qua ⇒ /me trả 401 (đăng xuất CẢ KHO và xoá luôn lượt quét đang chờ gửi trên máy), hoặc phát phiên mới với
 *  danh sách kho rỗng / quyền rỗng ⇒ mọi màn hình trống tới lượt làm mới kế tiếp. */
class SessionUnavailable extends Error {}
const SESSION_BUSY_MSG = 'Máy chủ đang bận — chưa làm mới được phiên đăng nhập, thử lại sau ít phút'
const sessionFail = (res: Response, e: unknown) =>
  e instanceof SessionUnavailable ? fail(res, 503, 'SESSION_UNAVAILABLE', SESSION_BUSY_MSG) : fail(res, String(e))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getWarehouseIds(employeeId: string): Promise<string[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await supabase.from('UserWarehouseAccess')
    .select('warehouse_id')
    .eq('employee_id', employeeId)
  if (error) throw new SessionUnavailable(error.message)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((data ?? []) as any[]).map((r: { warehouse_id: string }) => r.warehouse_id)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildToken(emp: any, warehouseIds: string[], modulePerms: Record<string, string[]>, sim?: RoleSim): string {
  const payload: JwtPayload = {
    sub:                emp.id,
    name:               emp.name,
    email:              emp.email ?? null,
    warehouse_scope:    emp.warehouse_scope ?? 'ASSIGNED',
    warehouse_id:       emp.warehouse_id ?? null,
    allowed_categories: emp.allowed_categories ?? [],
    warehouse_ids:      warehouseIds,
    module_permissions: modulePerms,
    ncc_id:             emp.ncc_id ?? null,
    is_superadmin:      emp.is_superadmin === true,   // NGUỒN = cột Employee.is_superadmin (migration 20260813f) — hết so tên 'Admin'
    ...(sim ? { sim } : {}),
  }
  return jwt.sign(payload, JWT_SECRET(), { expiresIn: JWT_EXPIRY })
}

// Vé Realtime: JWT ký bằng SUPABASE JWT SECRET, role 'authenticated' → client ĐÃ ĐĂNG
// NHẬP kết nối Supabase Realtime dưới RLS (chỉ authenticated đọc được, anon bị chặn).
// CHƯA cấu hình SUPABASE_JWT_SECRET → trả null → FE giữ hành vi cũ (anon), KHÔNG vỡ gì.
// Chỉ khi (a) set secret + (b) apply migration RLS đóng-hẳn thì cơ chế này mới siết.
const SUPABASE_JWT_SECRET = process.env.SUPABASE_JWT_SECRET
function buildRealtimeToken(empId: string): string | null {
  if (!SUPABASE_JWT_SECRET) return null
  return jwt.sign({ role: 'authenticated', aud: 'authenticated', sub: empId }, SUPABASE_JWT_SECRET, { expiresIn: JWT_EXPIRY })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
// jt = dòng JobTitle (kèm cờ is_driver + phòng ban). Cờ VAI TRÒ đi theo user để FE khỏi so TÊN
// chức danh/phòng ban (audit 14/08 — đổi tên danh mục là luồng tài xế hỏng âm thầm).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildUserObj(emp: any, warehouseIds: string[], modulePerms: Record<string, string[]>, warehouseName?: string, jt?: any) {
  const dept = jt?.Department ?? null
  return {
    id:                 emp.id,
    name:               emp.name,
    email:              emp.email ?? null,
    employee_code:      emp.employee_code ?? null,
    warehouse_scope:    emp.warehouse_scope ?? 'ASSIGNED',
    warehouse_id:       emp.warehouse_id ?? null,
    warehouse_name:     warehouseName ?? null,
    job_title_id:       emp.job_title_id ?? null,
    job_title_name:     jt?.name ?? null,
    is_driver:          jt?.is_driver === true,                 // chức danh TÀI XẾ (cờ, không so tên)
    // Trang mở đầu theo CHỨC DANH (12/09): lái xe nâng mở app là rơi vào Việc cần làm thay vì
    // Dashboard KPI toàn công ty. FE chỉ chuyển hướng khi user có quyền vào trang đó (chống vòng lặp).
    landing_page:       (jt?.landing_page as string | null | undefined) ?? null,
    department:         dept?.name ?? null,
    is_carrier_dept:    dept?.is_carrier === true,              // phòng ban là ĐƠN VỊ VẬN TẢI
    allowed_categories: emp.allowed_categories ?? [],
    warehouse_ids:      warehouseIds,
    module_permissions: modulePerms,
    ncc_id:             emp.ncc_id ?? null,
    is_superadmin:      emp.is_superadmin === true,   // FE isAdmin đọc cờ này (không so tên)
  }
}

// ─── POST /api/auth/login ──────────────────────────────────────────────────

export async function login(req: Request, res: Response) {
  try {
    const { email, password } = req.body as { email?: unknown; password?: unknown }
    // Kiểm KIỂU chứ không chỉ truthy: email dạng object/mảng (payload dị dạng) từng lọt xuống
    // .ilike → 500 (digest bắt 29/07). Rác đầu vào = 400, không phải lỗi hệ thống.
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password)
      return fail(res, 'Email và mật khẩu là bắt buộc', 400)

    // Chống dò mật khẩu XUYÊN instance + khoá theo TÀI KHOẢN + nhật ký (migration 20260903): bộ đếm ở DB, 2 khoá
    // song song acct (10 sai/15') và ip (30 sai/15'), khoá 15'. RPC lỗi (chưa apply) → KHÔNG chặn đăng nhập
    // (lớp MemoryStore của express-rate-limit vẫn còn), chỉ log — an toàn vận hành đặt trước.
    const ipAddr = String(req.ip ?? '')
    const emailKey = `acct:${email.trim().toLowerCase()}`
    const throttle = async (event: 'check' | 'fail' | 'ok' | 'log', reason: string | null = null, employeeId: string | null = null) => {
      const keys = event === 'ok' ? [emailKey] : [emailKey, `ip:${ipAddr}`]
      const { data, error } = await supabase.rpc('auth_throttle', {
        p_keys: keys, p_limits: [10, 30], p_event: event, p_window_seconds: 900, p_lock_seconds: 900,
        p_email: email.trim().toLowerCase(), p_ip: ipAddr, p_reason: reason, p_employee_id: employeeId,
      })
      if (error) { console.error('[auth_throttle]', error.message); return { blocked: false, retry_after: 0 } }
      return (data ?? { blocked: false, retry_after: 0 }) as { blocked: boolean; retry_after: number }
    }
    const pre = await throttle('check')
    if (pre.blocked) {
      await throttle('log', 'LOCKED')
      return fail(res, 429, 'ACCOUNT_LOCKED', `Quá nhiều lần đăng nhập sai — tài khoản/địa chỉ đang tạm khoá, thử lại sau ${Math.max(1, Math.ceil(pre.retry_after / 60))} phút.`)
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: emps, error: lookupErr } = await supabase.from('Employee')
      .select('id, name, employee_code, email, warehouse_scope, warehouse_id, allowed_categories, password, is_active, deleted_at, module_permissions, job_title_id, ncc_id, is_superadmin')
      .ilike('email', escapeLikeEmail(email))
      .limit(1)

    // DB KHÔNG TRUY CẬP ĐƯỢC ≠ SAI MẬT KHẨU (phát hiện 28/07: staging trả 522 giữa lúc test tải).
    // Trước đây `error` bị BỎ QUA ⇒ data null ⇒ rơi vào nhánh 401 "Tên đăng nhập hoặc mật khẩu không
    // đúng": trong một sự cố DB thì TOÀN BỘ nhân sự tưởng mật khẩu mình hỏng và đi đổi mật khẩu, còn
    // người trực thì mất thời gian tìm sai chỗ. Nay trả 503 (client thấy message 5xx chung — đủ để
    // hiểu là lỗi hệ thống chứ không phải sai mật khẩu; chi tiết log server-side).
    // KHÔNG làm yếu chống-liệt-kê-tài-khoản: nhánh này không phụ thuộc tài khoản có tồn tại hay không.
    if (lookupErr) return fail(res, `login: Employee lookup failed — ${lookupErr.message}`, 503)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const emp = (emps as any[])?.[0]

    // LUÔN chạy bcrypt.compare (dùng hash giả nếu không có tài khoản) → chống timing;
    // KHÔNG tiết lộ tài khoản tồn tại/bị khóa/chưa có mật khẩu TRƯỚC khi xác thực đúng
    // mật khẩu → chống enumeration. Mọi thất bại pre-auth trả cùng 1 message + 401.
    const valid = await bcrypt.compare(password, emp?.password || DUMMY_HASH)
    if (!emp || !emp.password || !valid) {
      await throttle('fail', !emp ? 'NO_ACCOUNT' : !emp.password ? 'NO_PASSWORD' : 'BAD_PASSWORD')
      return fail(res, 'Tên đăng nhập hoặc mật khẩu không đúng', 401)   // message y như cũ — không tiết lộ tài khoản có tồn tại
    }
    // Đã chứng minh biết đúng mật khẩu → giờ mới báo trạng thái tài khoản (an toàn tiết lộ)
    if (!emp.is_active || emp.deleted_at) { await throttle('log', 'INACTIVE', emp.id); return fail(res, 'Tài khoản đã bị vô hiệu hóa. Liên hệ quản trị viên.', 403) }
    await throttle('ok', null, emp.id)
    return ok(res, await issueSession(emp))
  } catch (e) { return sessionFail(res, e) }
}

// Cột Employee mà một phiên cần (login · me · tự đổi mật khẩu dùng chung)
const SESSION_EMP_COLS = 'id, name, employee_code, email, warehouse_scope, warehouse_id, allowed_categories, is_active, deleted_at, module_permissions, job_title_id, ncc_id, is_superadmin'

/** Phát phiên: kho được giao + chức danh + kho chính chạy song song ⇒ quyền (superadmin = mọi quyền, còn lại theo chức danh)
 *  ⇒ { token, realtime_token, user }. MỘT chỗ cho đăng nhập, làm mới (/me) và tự đổi mật khẩu — trước 19/11 chép hai bản. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function issueSession(emp: any, sim?: RoleSim) {
  // Vai giả lập chỉ sống khi tài khoản CÒN là superadmin; mất cờ ⇒ phiên trở về quyền thật của người đó
  const real = emp
  const simulating = !!sim && emp.is_superadmin === true
  if (simulating) emp = applyRoleSim(emp, sim)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [warehouseIds, jtData, whData] = await Promise.all([
    simulating ? Promise.resolve(sim.warehouse_ids) : getWarehouseIds(emp.id),
    emp.job_title_id
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ? supabase.from('JobTitle').select('module_permissions, name, is_driver, landing_page, department_id, Department:department_id(name, is_carrier)').eq('id', emp.job_title_id).maybeSingle().then((r: any) => { if (r.error) throw new SessionUnavailable(r.error.message); return r.data })
      : Promise.resolve(null),
    // "kho chính" là cột cũ, form không còn cập nhật: người đã chuyển kho mà cột còn trỏ kho cũ thì không dùng làm kho mặc định
    emp.warehouse_id
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ? supabase.from('Warehouse').select('name').eq('id', emp.warehouse_id).single().then((r: any) => r.data)
      : Promise.resolve(null),
  ])
  if (simulating && !jtData) return issueSession(real)   // chức danh đang giả lập vừa bị xoá
  let modulePerms: Record<string, string[]> = {}
  if (emp.is_superadmin === true) modulePerms = ALL_PERMISSIONS as Record<string, string[]>
  else if (jtData?.module_permissions && Object.keys(jtData.module_permissions).length > 0) modulePerms = jtData.module_permissions
  if (emp.warehouse_id && emp.is_superadmin !== true && emp.warehouse_scope !== 'NATIONAL' && warehouseIds.length && !warehouseIds.includes(emp.warehouse_id))
    emp = { ...emp, warehouse_id: null }
  return {
    token: buildToken(emp, warehouseIds, modulePerms, simulating ? sim : undefined),
    realtime_token: buildRealtimeToken(emp.id),
    user: { ...buildUserObj(emp, warehouseIds, modulePerms, emp.warehouse_id ? whData?.name : undefined, jtData), role_sim: simulating ? sim : null },
  }
}

// ─── GET /api/auth/me ──────────────────────────────────────────────────────

export async function me(req: Request, res: Response) {
  try {
    const userId = req.user?.sub
    if (!userId) return fail(res, 'Unauthorized', 401)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: emps, error: empErr } = await supabase.from('Employee')
      .select(`${SESSION_EMP_COLS}, password_changed_at`)
      .eq('id', userId).limit(1)
    if (empErr) return sessionFail(res, new SessionUnavailable(empErr.message))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const emp = (emps as any[])?.[0]
    if (!emp || !emp.is_active || emp.deleted_at) return fail(res, 'Tài khoản không tồn tại hoặc đã bị vô hiệu hóa', 401)
    // (19/11) mật khẩu đổi SAU lúc phát token này ⇒ phiên cũ hết hiệu lực (máy khác đang mở bị đăng xuất ở lần làm mới kế tiếp).
    // Trước đây /me cấp token MỚI cho mọi token còn hạn ⇒ đổi mật khẩu không đá được phiên nào.
    if (tokenBeforePasswordChange(req.user?.iat, emp.password_changed_at)) return fail(res, 401, 'PASSWORD_CHANGED', PASSWORD_CHANGED_MSG)

    // Re-resolve permissions fresh from DB (same as login) so permission changes take effect on next refresh
    return ok(res, await issueSession(emp, req.user?.sim))
  } catch (e) { return sessionFail(res, e) }
}

// ─── POST /api/auth/change-password ─────────────────────────────────────────

export async function changePassword(req: Request, res: Response) {
  try {
    const userId = req.user?.sub
    if (!userId) return fail(res, 'Unauthorized', 401)

    const { old_password, new_password } = req.body as { old_password?: string; new_password?: string }
    if (typeof old_password !== 'string' || typeof new_password !== 'string' || !old_password || !new_password) return fail(res, 'Thiếu thông tin', 400)

    const { data: emps, error: empErr } = await supabase.from('Employee')
      .select('id, password, email, employee_code').eq('id', userId).limit(1)
    if (empErr) return sessionFail(res, new SessionUnavailable(empErr.message))

    const emp = (emps as { id: string; password: string | null; email: string | null; employee_code: string }[] | null)?.[0]
    if (!emp)          return fail(res, 'Không tìm thấy tài khoản', 404)
    if (!emp.password) return fail(res, 'Tài khoản chưa có mật khẩu. Liên hệ quản trị viên.', 400)
    // Chính sách mật khẩu tập trung (utils/passwordPolicy) — cần email/mã để chặn "mật khẩu chứa tên đăng nhập"
    const policyErr = passwordError(new_password, { email: emp.email, employee_code: emp.employee_code })
    if (policyErr) return fail(res, policyErr, 400)

    const valid = await bcrypt.compare(old_password, emp.password)
    // 400 chứ không 401: FE coi MỌI 401 có token là "phiên hết hạn" và đăng xuất — gõ sai mật khẩu hiện tại từng văng ra trang đăng nhập
    if (!valid) return fail(res, 400, 'WRONG_PASSWORD', 'Mật khẩu hiện tại không đúng')

    const hash = await bcrypt.hash(new_password, 10)
    // trigger DB đặt password_changed_at ⇒ mọi phiên KHÁC của tài khoản hết hiệu lực ở lần làm mới kế tiếp (19/11)
    const { data: upd, error: updErr } = await supabase.from('Employee')
      .update({ password: hash, updated_at: new Date().toISOString() })
      .eq('id', userId).select(SESSION_EMP_COLS)
    if (updErr) return fail(res, updErr)   // trước 19/11 lỗi ghi bị bỏ qua ⇒ báo "thành công" mà mật khẩu không đổi
    if (!upd?.length) return fail(res, 'Không tìm thấy tài khoản', 404)
    // phiên ĐANG dùng nhận token mới (phát sau lần đổi) ⇒ người vừa đổi không bị đăng xuất
    return ok(res, { message: 'Đổi mật khẩu thành công', ...(await issueSession(upd[0], req.user?.sim)) })
  } catch (e) { return sessionFail(res, e) }
}

// ─── GIẢ LẬP VAI TRÒ (25/12) — luật ở services/roleSim.ts ───────────────────

/** Hồ sơ của người gọi NẾU đang là superadmin trong DB (token giả lập mang is_superadmin = false nên không đọc cờ trong token). null = đã trả lỗi. */
async function realSuperadmin(req: Request, res: Response) {
  const { data: emp, error } = await db.from('Employee').select(`${SESSION_EMP_COLS}, password_changed_at` as typeof SESSION_EMP_COLS).eq('id', req.user?.sub ?? '').maybeSingle()
  if (error) throw new SessionUnavailable(error.message)
  if (!emp || !emp.is_active || emp.deleted_at) { fail(res, 'Tài khoản không tồn tại hoặc đã bị vô hiệu hóa', 401); return null }
  if (tokenBeforePasswordChange(req.user?.iat, (emp as { password_changed_at?: string | null }).password_changed_at)) { fail(res, 401, 'PASSWORD_CHANGED', PASSWORD_CHANGED_MSG); return null }
  if (emp.is_superadmin !== true) { fail(res, 403, 'FORBIDDEN', 'Chỉ Admin được giả lập vai trò'); return null }
  return emp
}

// GET /api/auth/role-sim/options — danh mục cho form (đang giả lập vẫn mở được để đổi sang vai khác, nên không đi qua các cửa danh mục có quyền riêng)
type JtRow = { id: string; name: string; is_driver: boolean; Department: { name: string; is_carrier: boolean } | null }
export async function roleSimOptions(req: Request, res: Response) {
  try {
    if (!await realSuperadmin(req, res)) return
    const [jts, whs, cats, nccs] = await Promise.all([
      fetchAllRowsParallel(() => db.from('JobTitle').select('id, name, is_driver, Department:department_id(name, is_carrier)').eq('is_active', true).order('name').order('id')) as Promise<JtRow[]>,
      fetchAllRowsParallel(() => db.from('Warehouse').select('id, code, name').eq('is_active', true).order('name').order('id')),
      db.from('LookupValue').select('value, meta').eq('type', 'warehouse_type').order('sort_order').limit(200),
      fetchAllRowsParallel(() => db.from('TransportCompany').select('id, name').eq('is_active', true).order('name').order('id')),
    ])
    if (cats.error) return fail(res, cats.error)
    return ok(res, {
      job_titles: jts.map(j => ({ id: j.id, name: j.name, is_driver: j.is_driver, department: j.Department?.name ?? null, is_carrier: j.Department?.is_carrier === true })),
      warehouses: whs,
      categories: (cats.data ?? []).map(c => ({ value: c.value, label: (c.meta as { label?: string } | null)?.label ?? c.value })),
      carriers: nccs,
    })
  } catch (e) { return sessionFail(res, e) }
}

// POST /api/auth/role-sim — bắt đầu, hoặc đổi sang vai khác khi đang giả lập
export async function startRoleSim(req: Request, res: Response) {
  try {
    const emp = await realSuperadmin(req, res)
    if (!emp) return
    const b = req.body as z.infer<typeof zRoleSim>
    const { data: jt, error } = await db.from('JobTitle').select('id, name, is_driver, Department:department_id(is_carrier)').eq('id', b.job_title_id).maybeSingle()
    if (error) return fail(res, error)
    if (!jt) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy chức danh')
    const carrier = (jt.Department as unknown as { is_carrier: boolean } | null)?.is_carrier === true
    // Nhà xe cắt dữ liệu theo CÔNG TY: không có công ty, hoặc để toàn quốc, thì vai thử thấy nhiều hơn nhà xe thật
    if (carrier && !b.ncc_id) return fail(res, 422, 'CARRIER_REQUIRED', 'Chọn công ty vận tải cho chức danh nhà xe')
    const national = !carrier && b.warehouse_scope === 'NATIONAL'
    const ids = national ? [] : [...new Set(b.warehouse_ids)]
    if (!national && !carrier && !ids.length) return fail(res, 422, 'WAREHOUSE_REQUIRED', 'Chọn ít nhất 1 kho')
    const [wh, ncc] = await Promise.all([
      ids.length ? db.from('Warehouse').select('id, name').in('id', ids).limit(200) : null,
      carrier ? db.from('TransportCompany').select('name').eq('id', String(b.ncc_id)).maybeSingle() : null,
    ])
    if (wh?.error) return fail(res, wh.error)
    if (ncc?.error) return fail(res, ncc.error)
    if (ids.length && wh?.data?.length !== ids.length) return fail(res, 400, 'BAD_ID', 'Có kho không tồn tại')
    if (carrier && !ncc?.data) return fail(res, 400, 'BAD_ID', 'Công ty vận tải không tồn tại')
    const cats = national ? [] : [...new Set(b.categories)]
    const names = (wh?.data ?? []).map(w => w.name)
    const sim: RoleSim = {
      job_title_id: jt.id, warehouse_scope: national ? 'NATIONAL' : 'ASSIGNED', warehouse_ids: ids, categories: cats,
      ncc_id: carrier ? String(b.ncc_id) : null,
      plate: jt.is_driver && b.plate ? normalizePlate(b.plate) || null : null,
      scope_label: [ncc?.data?.name, national ? 'Toàn quốc' : names.length > 2 ? `${names.length} kho` : names.join(', '), cats.length > 3 ? `${cats.length} loại kho` : cats.join(', ')].filter(Boolean).join(' · '),
    }
    await logAdmin(req, { action: 'ROLE_SIM_START', target_type: 'JobTitle', target_id: jt.id, target_label: `${jt.name} · ${sim.scope_label}` })
    return ok(res, await issueSession(emp, sim))
  } catch (e) { return sessionFail(res, e) }
}

// POST /api/auth/role-sim/stop — trở về quyền superadmin
export async function stopRoleSim(req: Request, res: Response) {
  try {
    const emp = await realSuperadmin(req, res)
    if (!emp) return
    if (req.user?.sim) await logAdmin(req, { action: 'ROLE_SIM_STOP', target_type: 'JobTitle', target_id: req.user.sim.job_title_id, target_label: req.user.sim.scope_label })
    return ok(res, await issueSession(emp))
  } catch (e) { return sessionFail(res, e) }
}
