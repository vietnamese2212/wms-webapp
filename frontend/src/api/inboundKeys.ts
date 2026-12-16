// Khoá cache của DANH SÁCH Nhập kho — nguồn DUY NHẤT cho mọi mutation ghi phiếu nhập (hooks.ts, hàng đợi quét offline).
// TanStack so khoá theo TỪNG PHẦN TỬ: ['inbound-orders'] KHÔNG khớp ['inbound-orders-paged', …] ⇒ mutation chỉ làm mới
// 'inbound-orders' thì danh sách phân trang + dải tổng + bộ lọc của trang Nhập kho đứng số cũ tới khi realtime kịp về (hoặc mất
// realtime là đứng hẳn). Thêm khoá mới của trang Nhập kho thì thêm VÀO ĐÂY, không rải từng hook.
import type { QueryClient } from '@tanstack/react-query'

export const INBOUND_LIST_KEYS = ['inbound-orders', 'inbound-orders-paged', 'inbound-summary', 'inbound-facets'] as const

export function invalidateInbound(qc: Pick<QueryClient, 'invalidateQueries'>): void {
  for (const k of INBOUND_LIST_KEYS) void qc.invalidateQueries({ queryKey: [k] })
}
