// TRANG MỞ ĐẦU theo chức danh (JobTitle.landing_page, 12/09/2026).
// Vì sao: lái xe nâng đăng nhập là rơi vào Dashboard KPI toàn công ty rồi phải đi menu → Việc cần làm
// → chọn Kho mới thấy việc của mình (đo: 4 bước cho một màn không liên quan tới họ).
// MỘT nguồn cho cả form Chức danh (ô chọn) lẫn DashboardRoute (chuyển hướng): chỉ chuyển hướng khi
// user có quyền vào module của trang đích — không thì PermissionRoute đá về "/" và thành vòng lặp.
import { can, canAccess, isAdmin, type ModuleKey, type ModulePermissions } from '@/config/permissions'

export const LANDING_PAGES: { to: string; label: string; module: ModuleKey }[] = [
  { to: '/wms/directed', label: 'Việc cần làm', module: 'directed_work' },
  // 08/10 (đóng vai Nhân viên điều vận: đăng nhập rơi vào Dashboard sức chứa kho — không phải việc của họ)
  { to: '/tms/dispatch', label: 'Điều vận', module: 'dispatch' },
  { to: '/tms/bookings', label: 'Kế hoạch VC', module: 'tms_plan' },
  { to: '/wms/production', label: 'Mẻ chế biến', module: 'production' },
]

/** Trang mở đầu của người này; null = Tổng quan (không đặt, hoặc chức danh không có quyền vào trang đó). */
export function landingOf(user?: { landing_page?: string | null; is_superadmin?: boolean; module_permissions?: unknown } | null): string | null {
  const l = LANDING_PAGES.find(x => x.to === user?.landing_page)
  return l && (isAdmin(user) || canAccess((user?.module_permissions as ModulePermissions | null) ?? null, l.module)) ? l.to : null
}

/** Người xưởng chế biến (có quyền LÀM trong Sản xuất, không chỉ xem) mà không có Dashboard và chức danh chưa khai trang mở đầu ⇒ vào thẳng
 *  Mẻ chế biến, thay vì trang Thông báo trống (01/01/2027, đi thử theo vai). Khai trang mở đầu ở Chức danh thì theo khai đó. */
const MES_WORK = ['open_batch', 'consume', 'process_log', 'approve_lead', 'approve_qa', 'print_label', 'pour', 'tank_ops', 'qa_release']
export const noDashboardLanding = (perms: ModulePermissions | null): string =>
  canAccess(perms, 'production') && MES_WORK.some(a => can(perms, 'production', a)) ? '/wms/production' : '/wms/alerts'

export const LANDING_DEFAULT_LABEL = 'Tổng quan (mặc định)'
