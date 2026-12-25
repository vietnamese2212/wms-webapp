// TRANG MỞ ĐẦU theo chức danh (JobTitle.landing_page, 12/09/2026).
// Vì sao: lái xe nâng đăng nhập là rơi vào Dashboard KPI toàn công ty rồi phải đi menu → Việc cần làm
// → chọn Kho mới thấy việc của mình (đo: 4 bước cho một màn không liên quan tới họ).
// MỘT nguồn cho cả form Chức danh (ô chọn) lẫn DashboardRoute (chuyển hướng): chỉ chuyển hướng khi
// user có quyền vào module của trang đích — không thì PermissionRoute đá về "/" và thành vòng lặp.
import { canAccess, isAdmin, type ModuleKey, type ModulePermissions } from '@/config/permissions'

export const LANDING_PAGES: { to: string; label: string; module: ModuleKey }[] = [
  { to: '/wms/directed', label: 'Việc cần làm', module: 'directed_work' },
  // 08/10 (đóng vai Nhân viên điều vận: đăng nhập rơi vào Dashboard sức chứa kho — không phải việc của họ)
  { to: '/tms/dispatch', label: 'Điều vận', module: 'dispatch' },
  { to: '/tms/bookings', label: 'Kế hoạch VC', module: 'tms_plan' },
]

/** Trang mở đầu của người này; null = Tổng quan (không đặt, hoặc chức danh không có quyền vào trang đó). */
export function landingOf(user?: { landing_page?: string | null; is_superadmin?: boolean; module_permissions?: unknown } | null): string | null {
  const l = LANDING_PAGES.find(x => x.to === user?.landing_page)
  return l && (isAdmin(user) || canAccess((user?.module_permissions as ModulePermissions | null) ?? null, l.module)) ? l.to : null
}

export const LANDING_DEFAULT_LABEL = 'Tổng quan (mặc định)'
