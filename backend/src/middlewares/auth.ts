import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import type { RoleSim } from '../services/roleSim'

export interface JwtPayload {
  sub:                string
  name:               string
  email:              string | null
  warehouse_scope:    string
  warehouse_id:       string | null
  allowed_categories: string[]
  warehouse_ids:      string[]
  module_permissions: Record<string, string[]>
  ncc_id:             string | null
  is_superadmin?:     boolean   // NGUỒN = cột Employee.is_superadmin (migration 20260813f), authController nhét lúc phát token
  sim?:               RoleSim   // superadmin đang GIẢ LẬP vai trò (services/roleSim.ts) — các trường trên là của vai đó, `sub` vẫn là superadmin
  iat?:               number    // giây — thư viện jwt tự gắn lúc ký; /auth/me so với Employee.password_changed_at (19/11)
}

// Bypass phân quyền đọc cờ is_superadmin trong token — KHÔNG so tên (audit hardcode 13/08:
// so tên 'Admin' nghĩa là đổi tên hiển thị tài khoản = mất quyền âm thầm). Token 24h nên mọi
// token đang sống đều đã mang is_superadmin từ đợt vá 26/07.
const isSuperadminReq = (req: Request) => req.user?.is_superadmin === true

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: JwtPayload
    }
  }
}

// Bắt buộc có JWT_SECRET — không fallback ra chuỗi công khai (tránh giả mạo token).
// Thiếu env → throw, server từ chối phục vụ thay vì ký bằng secret ai cũng biết.
export const JWT_SECRET = () => {
  const s = process.env.JWT_SECRET
  if (!s) throw new Error('JWT_SECRET chưa được cấu hình — từ chối khởi động vì lý do bảo mật')
  return s
}

/** Kiểm MỘT quyền bên trong controller — cho cửa ghi chạm nhiều quyền (vd nạp tồn đổi cột QA cần thêm inventory.qa_update).
 *  Cùng luật với requirePerm (superadmin qua hết). */
export function hasPerm(req: Request, module: string, action: string): boolean {
  if (isSuperadminReq(req)) return true
  return !!req.user?.module_permissions?.[module]?.includes(action)
}

export function requirePerm(module: string, action: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!hasPerm(req, module, action)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Bạn không có quyền thực hiện thao tác này' },
      })
    }
    next()
  }
}

export function requireAnyPerm(...checks: [string, string][]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (isSuperadminReq(req)) return next()
    const perms = req.user?.module_permissions ?? {}
    const allowed = checks.some(([module, action]) => perms[module]?.includes(action))
    if (!allowed) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Bạn không có quyền thực hiện thao tác này' },
      })
    }
    next()
  }
}

/**
 * Kho "không thuộc ai" — tài khoản theo kho được giao mà danh sách kho TRỐNG nhận đúng một id này (10/12, rà Gemini ST-04 / IN-03).
 * Lý do: hàng trăm cửa đọc viết `scope.length > 0 ? lọc : không lọc` ⇒ danh sách trống bị hiểu là TOÀN QUỐC (gỡ hết kho của một
 * người là người đó thấy cả nước). Vá ở MỘT chỗ, tầng xác thực: danh sách trống ⇒ một id không khớp kho nào ⇒ mọi cửa lọc ra rỗng
 * và mọi cửa ghi `includes(wh)` trả 403. Superadmin / NATIONAL không đổi.
 * Tài khoản ĐVVT (`ncc_id`) cũng không đổi: dữ liệu của họ cắt theo CÔNG TY, phần lớn không được giao kho nào.
 */
export const NO_WAREHOUSE_ID = '00000000-0000-0000-0000-000000000000'
export function failClosedScope(u: JwtPayload): JwtPayload {
  if (u.is_superadmin === true || u.warehouse_scope === 'NATIONAL' || u.ncc_id) return u
  if (Array.isArray(u.warehouse_ids) && u.warehouse_ids.length > 0) return u
  return { ...u, warehouse_ids: [NO_WAREHOUSE_ID] }
}

/** Tài khoản nhà xe (`ncc_id`) chưa được giao kho nào: ở TMS cắt theo CÔNG TY nên `failClosedScope` để yên, nhưng ở module Kho / Nhân sự không có
 *  phép cắt theo công ty ⇒ danh sách kho trống bị hiểu là toàn quốc (tồn kho, Tổng quan, KPI của cả công ty). Gắn ở cửa /api/wms, /api/hr (16/12). */
export function carrierNoWarehouse(req: Request, _res: Response, next: NextFunction) {
  const u = req.user
  if (u?.ncc_id && u.is_superadmin !== true && u.warehouse_scope !== 'NATIONAL' && !(u.warehouse_ids?.length > 0)) req.user = { ...u, warehouse_ids: [NO_WAREHOUSE_ID] }
  next()
}

export function verifyToken(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Token không hợp lệ' },
    })
  }
  try {
    req.user = failClosedScope(jwt.verify(header.slice(7), JWT_SECRET()) as JwtPayload)
    next()
  } catch {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Token hết hạn hoặc không hợp lệ' },
    })
  }
}
