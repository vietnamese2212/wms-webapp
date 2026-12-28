// MỤC CÀI ĐẶT DÙNG CHUNG MỌI KHO chỉ người phụ trách toàn công ty sửa được (28/12, user duyệt: "1. ok"). Trước đó người chỉ được giao một kho
// có quyền cài đặt là đổi luôn cho mọi kho khác. Gắn NGAY SAU requirePerm ở route ghi:
//   sharedCompany  = phạm vi Toàn quốc hoặc superadmin.
//   sharedKitchens = như trên, HOẶC được giao đủ mọi kho chế biến đang hoạt động (mục dùng chung của Sản xuất: công thức, quy trình bồn, mẫu phiếu,
//                    hạn lưu bồn, mã dịch) — để QA của đơn vị chỉ có một kho chế biến vẫn làm việc bình thường.
// Mục nào thuộc nhóm nào khai ở frontend/src/config/settingScopes.ts (`edit`); backend/tests/unit/sharedSetting.test.ts so hai bên, thiếu là đỏ.
import type { Request, Response, NextFunction } from 'express'
import { db } from '../lib/supabase'
import { fail, failAny } from '../utils/response'
import { scopeWarehouseIdsOf } from '../utils/categoryScope'
import { coversAllKitchens } from '../utils/kitchenScope'

export const SHARED_COMPANY_MSG = 'Mục này dùng chung mọi kho, chỉ tài khoản có phạm vi Toàn quốc sửa được'
export const SHARED_KITCHENS_MSG = 'Mục này dùng chung mọi kho chế biến, chỉ tài khoản Toàn quốc hoặc được giao đủ các kho chế biến sửa được'

export function sharedCompany(req: Request, res: Response, next: NextFunction) {
  if (scopeWarehouseIdsOf(req) !== null) return fail(res, 403, 'SCOPE_LIMITED', SHARED_COMPANY_MSG)
  return next()
}

/** Dùng trong controller khi chỉ MỘT phần của yêu cầu là mục dùng chung (hạn lưu bồn trong Cài đặt MES, cột MES của Mã hàng) */
export async function canEditKitchenShared(req: Request): Promise<boolean> {
  const scope = scopeWarehouseIdsOf(req)
  if (scope === null) return true
  const { data, error } = await db.from('Warehouse').select('id, parent_warehouse_id, is_active').not('parent_warehouse_id', 'is', null).limit(500)   // kho phụ chế biến của cả công ty: vài kho
  if (error) throw error   // lỗi đọc (quá tải) ⇒ 503, không thành 403 oan
  return coversAllKitchens(data ?? [], scope)
}

export async function sharedKitchens(req: Request, res: Response, next: NextFunction) {
  try {
    if (!(await canEditKitchenShared(req))) return fail(res, 403, 'SCOPE_LIMITED', SHARED_KITCHENS_MSG)
  } catch (e) { return failAny(res, e) }
  return next()
}
