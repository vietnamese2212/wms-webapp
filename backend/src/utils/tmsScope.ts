import type { NextFunction, Request, Response } from 'express'
import { db } from '../lib/supabase'
import { hasPerm } from '../middlewares/auth'

/**
 * PHẠM VI KHO của người gọi cho các cửa TMS — MỘT luật cho mọi controller (10/12, rà Gemini TMS-04).
 * Trước đây 6 bản `scopeWhIds` chép rải rác, ba luật khác nhau (bản quên superadmin, bản miễn ĐVVT).
 *
 * - `null` = không giới hạn kho: superadmin, hoặc `warehouse_scope = 'NATIONAL'`.
 * - Tài khoản ĐVVT (`ncc_id`) chỉ được miễn khi cửa đó cắt theo CÔNG TY thay cho kho (`carrierAllWarehouses`).
 * - Còn lại: danh sách kho được giao (`warehouse_ids`; rỗng = không kho nào).
 */
export function tmsScopeWhIds(req: Request, opts: { carrierAllWarehouses?: boolean } = {}): string[] | null {
  const u = req.user
  if (u?.is_superadmin === true || u?.warehouse_scope === 'NATIONAL') return null
  if (opts.carrierAllWarehouses && u?.ncc_id) return null
  return u?.warehouse_ids ?? []
}

/** Tài khoản ĐVVT / nhà xe (cắt theo CÔNG TY, không theo kho): id công ty; null = người theo kho / toàn quốc. Lệnh vận chuyển (TMS-07) · lượt cổng (22/12). */
export function carrierNccOf(req: Request): string | null {
  const u = req.user
  return u?.is_superadmin !== true && u?.warehouse_scope !== 'NATIONAL' && u?.ncc_id ? String(u.ncc_id) : null
}

/** TỶ TRỌNG / PHÂN TUYẾN giữa các nhà xe là chuyện nội bộ (user chốt 22/12): tài khoản nhà xe gọi cửa Điều vận / Cước thì các trường này bị gỡ khỏi phản hồi.
 *  Đặt ở một middleware vì số nằm rải trong nhiều cửa (kế hoạch, dải chỉ số, bảng chọn ĐVVT, lý do máy chọn xe) — cửa mới tự được che. */
const SHARE_KEYS = new Set(['shares', 'share_base', 'share_targets', 'share_pct', 'target_pct', 'alloc', 'allocations'])
export function stripShares(v: unknown): unknown {
  if (Array.isArray(v)) return v.filter(x => !(typeof x === 'string' && /tỷ trọng|phân tuyến/i.test(x))).map(stripShares)
  if (!v || typeof v !== 'object' || v instanceof Date) return v
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SHARE_KEYS.has(k) ? (Array.isArray(x) ? [] : null) : stripShares(x)]))
}
export function hideSharesFromCarrier(req: Request, res: Response, next: NextFunction) {
  const send = res.json.bind(res)
  res.json = (body: unknown) => send(carrierNccOf(req) ? stripShares(body) : body)
  next()
}

/** GIÁ CƯỚC của nhà xe khác (user chốt 22/12): tài khoản nhà xe chỉ thấy tiền của chính mình. Chủ của một con số = công ty gần nhất bọc ngoài nó
 *  (`transport_company_id`, dòng của bảng chọn ĐVVT, tên ĐVVT của chuyến xuất). Không rõ chủ (tổng của cả kế hoạch) cũng che, vì trừ đi phần mình là ra phần kia. */
export const RIVAL_FREIGHT_TEXT = 'Cước của nhà xe khác, không hiển thị'
export function stripRivalFreight(v: unknown, own: { id: string; names: string[] }, mine = false): unknown {
  if (Array.isArray(v)) return v.filter(x => !(typeof x === 'string' && x.includes('₫'))).map(x => stripRivalFreight(x, own, mine))
  if (!v || typeof v !== 'object' || v instanceof Date) return v
  const o = v as Record<string, unknown>
  const priceRow = 'transport_company_id' in o
  const pickRow = 'tender_required' in o && 'freight' in o
  const isMine = priceRow ? o.transport_company_id === own.id : pickRow ? o.id === own.id : 'dvvt' in o ? own.names.includes(String(o.dvvt ?? '').trim()) : mine
  return Object.fromEntries(Object.entries(o).map(([k, x]) => {
    if (isMine) return [k, stripRivalFreight(x, own, true)]
    if (k === 'carrier_reasons') return [k, []]
    if (k === 'freight_reason' || (k === 'reason' && pickRow)) return [k, RIVAL_FREIGHT_TEXT]
    if (priceRow && (k === 'price' || k === 'amount')) return [k, null]
    if (!/^freight(_|$)/.test(k)) return [k, stripRivalFreight(x, own, false)]
    if (!x || typeof x !== 'object' || Array.isArray(x)) return [k, null]
    return [k, { ...(stripRivalFreight(x, own, false) as object), total: null, base: null, tariff_id: null, surcharges: [], reason: RIVAL_FREIGHT_TEXT }]
  }))
}
const carrierNames = new Map<string, { at: number; names: string[] }>()
/** Gắn cho CẢ router TMS và WMS: cửa mới trả giá cước tự được che. Người không phải nhà xe đi thẳng, không tốn gì. */
export async function hideRivalFreight(req: Request, res: Response, next: NextFunction) {
  const id = carrierNccOf(req)
  if (!id) return next()
  let hit = carrierNames.get(id)
  if (!hit || Date.now() - hit.at > 300_000) {
    // không đọc được tên ⇒ chỉ nhận ra công ty theo id (che thừa, không lộ), lượt sau đọc lại
    const { data } = await db.from('TransportCompany').select('code, name').eq('id', id).maybeSingle()
    hit = { at: data ? Date.now() : 0, names: data ? [data.code, data.name].filter((x): x is string => !!x).map(x => x.trim()) : [] }
    carrierNames.set(id, hit)
  }
  const own = { id, names: hit.names }, send = res.json.bind(res)
  res.json = (body: unknown) => send(stripRivalFreight(body, own))
  next()
}

/** GIÁ CƯỚC của chuyến ở Xuất kho (user duyệt 22/12): chỉ người có quyền xem Cước hoặc Điều vận thấy; lái xe nâng, thủ kho… không cần tới.
 *  Tài khoản nhà xe đi theo luật riêng ở `hideRivalFreight` (thấy tiền của chính mình). */
const TRIP_FREIGHT_KEYS = new Set(['freight_estimated', 'freight_detail', 'freight_tariff_id'])
export function stripTripFreight(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripTripFreight)
  if (!v || typeof v !== 'object' || v instanceof Date) return v
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, TRIP_FREIGHT_KEYS.has(k) ? null : stripTripFreight(x)]))
}
export function hideTripFreight(req: Request, res: Response, next: NextFunction) {
  if (carrierNccOf(req) || hasPerm(req, 'freight', 'view') || hasPerm(req, 'dispatch', 'view')) return next()
  const send = res.json.bind(res)
  res.json = (body: unknown) => send(stripTripFreight(body))
  next()
}

/** Kho `whId` có nằm trong phạm vi không (null = không giới hạn). */
export function tmsWhAllowed(req: Request, whId: string | null | undefined, opts: { carrierAllWarehouses?: boolean } = {}): boolean {
  const s = tmsScopeWhIds(req, opts)
  return s === null || (!!whId && s.includes(whId))
}
