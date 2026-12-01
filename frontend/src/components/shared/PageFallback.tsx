import { Skeleton } from '@/components/ui/skeleton'
import { TableSkeleton } from './TableSkeleton'

// Khung chờ khi route lazy đang tải chunk (code-splitting).
// 1/12 (user: "khi mở các module thấy xuất hiện một vạt trắng ở nửa màn"): bản cũ vẽ tiêu đề + thanh công cụ trên nền xám rồi MỘT thẻ trắng
// lơ lửng giữa màn — khác hẳn khung trang thật (thẻ trắng phủ kín vùng nội dung, thanh công cụ ở đỉnh thẻ, dải số xanh, bảng). Nay khung chờ
// DÙNG ĐÚNG KHUNG của trang danh sách: mở module không còn thấy một mảng trắng nhảy ra rồi biến mất.
export function PageFallback() {
  return (
    <div className="flex flex-col h-full sm:p-3" data-testid="page-fallback" aria-busy="true" aria-label="Đang tải trang">
      <div className="flex flex-col flex-1 min-h-0 overflow-hidden bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        {/* hàng tiêu đề · ô tìm · nút */}
        <div className="flex items-center gap-1.5 border-b px-3 py-1.5 sm:py-2 shrink-0">
          <Skeleton className="hidden sm:block h-5 w-28" />
          <Skeleton className="h-8 flex-1" />
          <Skeleton className="h-8 w-24" />
          <Skeleton className="hidden sm:block h-8 w-8" />
        </div>
        {/* dải số */}
        <div className="h-[50px] shrink-0 bg-sky-800/90" />
        {/* bảng */}
        <div className="flex-1 min-h-0 overflow-hidden">
          <TableSkeleton rows={10} cols={6} />
        </div>
      </div>
    </div>
  )
}
