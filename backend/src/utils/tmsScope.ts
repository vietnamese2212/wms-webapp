import type { NextFunction, Request, Response } from 'express'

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

/** Kho `whId` có nằm trong phạm vi không (null = không giới hạn). */
export function tmsWhAllowed(req: Request, whId: string | null | undefined, opts: { carrierAllWarehouses?: boolean } = {}): boolean {
  const s = tmsScopeWhIds(req, opts)
  return s === null || (!!whId && s.includes(whId))
}
