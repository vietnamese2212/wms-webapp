// TRUNG TÂM CẢNH BÁO — API list + ack (Đợt 2 roadmap 06/08). Quét nằm ở services/alertScanner.
import { Request, Response } from 'express'
import { supabase } from '../../lib/supabase'
import { fail, pgUserError } from '../../utils/response'
import { categoryAllowed, scopeCategoriesOf, categoryTextOrScopeFilter, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { parseListParam } from '../../utils/httpQuery'
import { safeFilterValue } from '../../utils/search'
import { runAlertScan, ALERT_RULES, SECURITY_RULES } from '../../services/alertScanner'
import { hasPerm } from '../../middlewares/auth'

function ok(res: Response, data: unknown) {
  return res.status(200).json({ success: true, data })
}
const now = () => new Date().toISOString()

const RULES: readonly string[] = ALERT_RULES
/** Cảnh báo bảo mật nêu tên đăng nhập, địa chỉ IP của quản trị ⇒ chỉ người quản lý tài khoản thấy (16/12: trước đó mọi người xem cảnh báo kho đều thấy). */
const canSeeSecurity = (req: Request) => hasPerm(req, 'user_admin', 'view')

// GET /wms/alerts?status=open|acked|resolved|all&rule=&severity=&warehouse_id=&fresh=1
export async function listAlerts(req: Request, res: Response) {
  try {
    // KHÔNG quét ở đây nữa (21/08). Trước đây `await runAlertScan()` nằm ngay đầu hàm ⇒ người mở
    // trang phải CHỜ hết lượt quét 6 rule: đo thật 309ms (bị throttle) → **1.940ms** (lượt quét
    // thật), và `alerts_expiry_candidates` là câu tốn TỔNG thời gian DB lớn nhất app (1.182 lượt ×
    // 798ms = 944s), đã từng chạm statement_timeout rồi ghi ALERT_RULE_FAILED.
    // Nay quét đi ĐƯỜNG RIÊNG: `POST /wms/alerts/scan` (FE gọi sau khi trang đã hiện + định kỳ).
    // Cố ý KHÔNG dùng `void runAlertScan()` fire-and-forget: trên serverless, sau khi response đã
    // trả thì lambda có thể bị đóng băng giữa lượt quét ⇒ đồng bộ vòng đời cảnh báo dở dang.
    const status = String(req.query.status || 'open')
    const rules = (parseListParam(req.query.rule) ?? []).filter(r => RULES.includes(r))
    const sevs = (parseListParam(req.query.severity) ?? []).filter(s => ['CRITICAL', 'WARNING'].includes(s))
    const whFilter = safeFilterValue(typeof req.query.warehouse_id === 'string' ? req.query.warehouse_id : '') || null

    let q = supabase.from('alert_events')
      .select('id, rule, severity, warehouse_id, warehouse_name, category, title, detail, object_url, first_seen, last_seen, ack_by, ack_at, resolved_at', { count: 'exact' })
    if (status === 'open') q = q.is('resolved_at', null).is('ack_at', null)
    else if (status === 'acked') q = q.is('resolved_at', null).not('ack_at', 'is', null)
    else if (status === 'resolved') q = q.not('resolved_at', 'is', null)
    // 'all' — không lọc
    if (rules.length) q = q.in('rule', rules.slice(0, 10))
    if (!canSeeSecurity(req)) q = q.not('rule', 'in', `(${SECURITY_RULES.join(',')})`)
    if (sevs.length) q = q.in('severity', sevs.slice(0, 2))
    if (whFilter) q = q.eq('warehouse_id', whFilter)
    // G8-01 (14/12, rà Gemini nhóm 8): cắt phạm vi TRONG câu hỏi — bản cũ lọc ở JS sau limit nên `total` đếm cả kho / loại ngoài phạm vi
    // (lộ số cảnh báo kho khác). Cảnh báo toàn hệ thống (warehouse_id null) / không loại vẫn hiện như cũ.
    const whScopeQ = req.user?.warehouse_scope === 'ASSIGNED' ? (req.user?.warehouse_ids ?? []) : null
    if (whScopeQ && whFilter && !whScopeQ.includes(whFilter)) return fail(res, 403, 'FORBIDDEN', 'Kho ngoài phạm vi được giao')
    const catScopeQ = scopeCategoriesOf(req)
    const whCond = whScopeQ ? `or(warehouse_id.is.null${whScopeQ.length ? `,warehouse_id.in.(${whScopeQ.map(w => JSON.stringify(w)).join(',')})` : ''})` : null
    const catCond = catScopeQ ? `or(${categoryTextOrScopeFilter('category', catScopeQ)})` : null
    if (whCond && catCond) q = q.or(`and(${whCond},${catCond})`)
    else if (whCond) q = q.or(whCond.slice(3, -1))
    else if (catCond) q = q.or(catCond.slice(3, -1))
    // resolved cũ chỉ giữ để tra 7 ngày gần (list, không phải kho lưu trữ)
    if (status === 'resolved' || status === 'all') {
      q = q.gte('last_seen', new Date(Date.now() - 7 * 86400_000).toISOString())
    }
    // Trần cứng có chủ đích: cảnh báo đang mở là danh sách VIỆC, quá 1000 dòng nghĩa là hệ thống
    // đang cháy — hiển thị 1000 nặng nhất kèm total để user biết còn nữa.
    const { data, error, count } = await q.order('severity').order('last_seen', { ascending: false }).limit(1000)
    if (error) return fail(res, error)

    // Cắt scope: kho được gán (null-inclusive — cảnh báo toàn hệ thống ai cũng thấy)
    // + Loại hàng (null-inclusive theo chuẩn categoryScope)
    const whScope = req.user?.warehouse_scope === 'ASSIGNED' ? new Set(req.user?.warehouse_ids ?? []) : null
    const rows = (data ?? []).filter(r => {
      if (whScope && r.warehouse_id && !whScope.has(r.warehouse_id as string)) return false
      if (!categoryAllowed(req, (r.category as string | null) ?? null)) return false
      return true
    })
    // severity order: CRITICAL trước WARNING (alphabet may vô tình đúng: C < W)
    return ok(res, { rows, total: count ?? rows.length })
  } catch (e) { console.error(e); return fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// POST /wms/alerts/:id/ack — "tôi biết rồi" (ẩn khỏi list mặc định; điều kiện hết sẽ tự đóng)
// POST /wms/alerts/scan?fresh=1 — CHẠY lượt quét (tách khỏi GET để không ai phải chờ).
// FE gọi sau khi trang đã hiện, và định kỳ; nút "Quét lại" gọi kèm fresh=1.
// Throttle vẫn nằm trong scanner (10' thường / 20s cho fresh) nên gọi nhiều lần là vô hại.
export async function scanAlerts(req: Request, res: Response) {
  try {
    await runAlertScan(req.query.fresh === '1')
    return ok(res, { scanned: true })
  } catch (e) {
    return fail(res, 500, 'SCAN_FAILED', e instanceof Error ? e.message : String(e))
  }
}

/** G8-01: ack / bỏ ack đổi cảnh báo cho CẢ KHO ⇒ cảnh báo phải thuộc kho + loại kho của người bấm (cùng luật danh sách). Trả false + đã gửi lỗi. */
async function guardAlertScope(req: Request, res: Response, id: string): Promise<boolean> {
  const { data, error } = await supabase.from('alert_events').select('rule, warehouse_id, category').eq('id', id).maybeSingle()
  if (error) { const m = pgUserError(error); fail(res, m?.status ?? 500, error.code ?? 'DB_ERROR', m?.message ?? error.message); return false }
  if (!data) { fail(res, 404, 'NOT_FOUND', 'Không tìm thấy cảnh báo — có thể đã tự đóng'); return false }
  const a = data as { rule: string; warehouse_id: string | null; category: string | null }
  if ((SECURITY_RULES as readonly string[]).includes(a.rule) && !canSeeSecurity(req)) { fail(res, 403, 'FORBIDDEN', 'Cảnh báo bảo mật chỉ người quản lý tài khoản xử lý'); return false }
  const whs = req.user?.warehouse_scope === 'ASSIGNED' ? (req.user?.warehouse_ids ?? []) : null
  if (whs && a.warehouse_id && !whs.includes(a.warehouse_id)) { fail(res, 403, 'FORBIDDEN', 'Cảnh báo của kho ngoài phạm vi được giao'); return false }
  if (!categoryAllowed(req, a.category)) { fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG); return false }
  return true
}

export async function ackAlert(req: Request, res: Response) {
  try {
    if (!(await guardAlertScope(req, res, req.params.id))) return
    const { data, error } = await supabase.from('alert_events')
      .update({ ack_by: req.user?.name ?? null, ack_at: now(), updated_at: now() })
      .eq('id', req.params.id).is('resolved_at', null).select('id').maybeSingle()
    // id sai dạng = 22P02 → 400 kèm câu người dùng đọc được, không phải "Lỗi hệ thống"
    if (error) { const m = pgUserError(error); return fail(res, m?.status ?? 500, error.code ?? 'DB_ERROR', m?.message ?? error.message) }
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Cảnh báo không còn mở (đã tự đóng hoặc không tồn tại)')
    return ok(res, { acked: true })
  } catch (e) { return fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// DELETE /wms/alerts/:id/ack — bỏ đánh dấu (đưa lại vào list mặc định)
export async function unackAlert(req: Request, res: Response) {
  try {
    if (!(await guardAlertScope(req, res, req.params.id))) return
    const { data, error } = await supabase.from('alert_events')
      .update({ ack_by: null, ack_at: null, updated_at: now() })
      .eq('id', req.params.id).select('id')
    // Cùng luật với ackAlert ngay trên: id sai dạng là lỗi ĐẦU VÀO (400), không phải lỗi hệ thống;
    // và bỏ đánh dấu một cảnh báo không tồn tại thì phải nói không tìm thấy, đừng báo đã làm xong.
    if (error) { const m = pgUserError(error); return fail(res, m?.status ?? 500, error.code ?? 'DB_ERROR', m?.message ?? error.message) }
    if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy cảnh báo — có thể đã tự đóng')
    return ok(res, { acked: false })
  } catch (e) { return fail(res, 500, 'SERVER_ERROR', String(e)) }
}
