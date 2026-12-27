// NHẬT KÝ QUẢN TRỊ (03/09) — ai đổi quyền / phạm vi kho / mật khẩu / API key / cờ hệ thống, lúc nào, từ gì sang gì.
// Gọi logAdmin() tại CHÍNH chỗ biết được thay đổi (như outboundEvents). Ghi sổ là AUGMENT: bọc try/catch,
// hỏng sổ KHÔNG làm hỏng nghiệp vụ. KHÔNG bao giờ đưa mật khẩu / API key thô vào before/after.
import type { Request } from 'express'
import { supabase } from '../lib/supabase'

export const ADMIN_AUDIT_ACTIONS = [
  'EMPLOYEE_CREATE', 'EMPLOYEE_UPDATE', 'PASSWORD_SET', 'ACCOUNT_UNLOCK', 'EMPLOYEE_DELETE', 'EMPLOYEE_RESTORE',
  'WAREHOUSE_ACCESS', 'MANAGER_SET', 'JOBTITLE_CREATE', 'JOBTITLE_UPDATE', 'JOBTITLE_PARENT',
  'DEPARTMENT_CREATE', 'DEPARTMENT_UPDATE', 'SETTING_UPDATE', 'VISION_CONFIG', 'APIKEY_CREATE', 'APIKEY_REVOKE', 'APIKEY_DELETE',
  // Danh mục Khách hàng / Kênh (11/09) — %Date tự động chạy theo 2 thứ này nên đổi chúng là đổi
  // cách lấy hàng của cả kho: phải biết ai đổi, lúc nào, từ gì sang gì.
  'CUSTOMER_CREATE', 'CUSTOMER_UPDATE', 'CUSTOMER_BULK', 'CUSTOMER_SEED', 'CHANNEL_UPDATE', 'CHANNEL_CREATE',
  // Mức Quy định date theo (khách|kênh) × loại hàng (11/09 đợt 2) — đổi một ô ở đây là đổi mức
  // lấy hàng của mọi đơn sinh sau, nên phải có vết riêng chứ không gộp vào CUSTOMER_UPDATE.
  'DATE_RULE_MASTER',
  // Toạ độ điểm giao (01/10) — chấm tay / GPS / máy định vị đổi chỗ xe đến giao: phải biết ai dời ghim, từ đâu sang đâu
  'CUSTOMER_GEO',
  // Khoá Goong của máy định vị / đo km (02/10) — dán / gỡ trong app: ghi CÓ đổi khoá, KHÔNG ghi khoá
  'GEO_CONFIG',
  // Bảo mật công thức MES (27/11 — user chốt "ghi nhật ký ai mở / xuất công thức"): mở một công thức CÓ số lượng · xuất file có số định mức
  'RECIPE_VIEW', 'RECIPE_EXPORT',
  // 27/12: người có quyền mở lại phiếu mẻ đã đóng (thấy mã + số lượng nguyên liệu)
  'BATCH_CLOSED_VIEW',
  // Giả lập vai trò (25/12): dữ liệu ghi trong khoảng này đứng tên superadmin nhưng làm bằng quyền của vai
  'ROLE_SIM_START', 'ROLE_SIM_STOP',
] as const
export type AdminAuditAction = typeof ADMIN_AUDIT_ACTIONS[number]
export type AdminAuditTarget = 'Employee' | 'JobTitle' | 'Department' | 'SystemSetting' | 'ApiKey' | 'Customer' | 'CustomerChannel' | 'DateRuleMaster' | 'Recipe' | 'ProductionReport' | 'ProductionBatch'

type Json = Record<string, unknown>

/** Chỉ giữ các khoá mà giá trị ĐỔI (so JSON) — sổ đọc được "đổi gì", không phải chụp cả bản ghi. */
export function diffFields(before: Json | null | undefined, after: Json | null | undefined, keys?: string[]): { before: Json; after: Json } {
  const b = before ?? {}, a = after ?? {}
  const ks = keys ?? [...new Set([...Object.keys(b), ...Object.keys(a)])]
  const ob: Json = {}, oa: Json = {}
  for (const k of ks) {
    if (a[k] === undefined) continue                       // field không gửi lên = không đổi
    if (JSON.stringify(b[k] ?? null) === JSON.stringify(a[k] ?? null)) continue
    ob[k] = b[k] ?? null; oa[k] = a[k] ?? null
  }
  return { before: ob, after: oa }
}

export async function logAdmin(req: Request, e: {
  action: AdminAuditAction
  target_type: AdminAuditTarget
  target_id?: string | null
  target_label?: string | null
  before?: Json | null
  after?: Json | null
}): Promise<void> {
  try {
    const { error } = await supabase.from('admin_audit_events').insert({
      actor_id: req.user?.sub ?? null,
      actor_name: req.user?.name ?? null,
      ip: String(req.ip ?? ''),
      action: e.action, target_type: e.target_type,
      target_id: e.target_id ?? null, target_label: e.target_label ?? null,
      before: e.before ?? null, after: e.after ?? null,
    })
    if (error) console.error('[admin_audit]', error.message)
  } catch (err) { console.error('[admin_audit]', err) }
}

/** Ghi MỘT lần trong cửa sổ `windowMin` phút cho cùng người · việc · đối tượng (27/11 — mở công thức: màn tải lại khi đổi tab / realtime
 *  ⇒ không ghi chục dòng cho một lần xem). Hỏi sổ lỗi ⇒ vẫn ghi (thà trùng còn hơn mất vết). */
export async function logAdminOnce(req: Request, e: Parameters<typeof logAdmin>[1], windowMin = 10): Promise<void> {
  try {
    const since = new Date(Date.now() - windowMin * 60_000).toISOString()
    let q = supabase.from('admin_audit_events').select('id').eq('action', e.action).gte('created_at', since).limit(1)
    q = req.user?.sub ? q.eq('actor_id', req.user.sub) : q.is('actor_id', null)
    q = e.target_id ? q.eq('target_id', e.target_id) : q.is('target_id', null)
    const { data, error } = await q
    if (!error && data?.length) return
  } catch { /* ghi luôn */ }
  await logAdmin(req, e)
}
