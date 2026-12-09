import { type ReactNode } from 'react'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'

const DETAIL_SIZE_CLASS = {
  sm: 'sm:max-w-lg',
  md: 'sm:max-w-2xl',
  lg: 'sm:max-w-4xl',
} as const

export interface DetailSheetProps {
  open: boolean
  onClose: () => void
  /** Tiêu đề cố định đầu panel (bỏ qua nếu dùng rawLayout — component con tự vẽ header + scroll). */
  title?: ReactNode
  /** Dòng mô tả phụ ngắn ngay dưới tiêu đề. */
  description?: ReactNode
  /** Badge / cụm nút hành động đặt cạnh tiêu đề (tự chừa lề phải cho nút ✕). */
  headerRight?: ReactNode
  /** Bậc rộng chuẩn đồng bộ với FormSheet: sm (512px) · md (672px) · lg (896px). Mặc định sm. */
  size?: keyof typeof DETAIL_SIZE_CLASS
  /** Nội dung chính (tự cuộn dọc). */
  children: ReactNode
  /** Thanh chân cố định (tuỳ chọn). */
  footer?: ReactNode
  /** Class tuỳ biến cho vùng thân cuộn (mặc định px-4 py-3). */
  bodyClassName?: string
  /** Khi component con tự quản header + vùng cuộn riêng (vd TripPane). */
  rawLayout?: boolean
  'data-testid'?: string
}

/**
 * CHUẨN panel xem chi tiết trượt phải toàn app — đồng bộ hoàn toàn kích thước, header,
 * nút ✕ (40×40 mobile / 32×32 PC) và nhịp trượt (200ms mở / 150ms đóng) với FormSheet.
 */
export function DetailSheet({
  open, onClose, title, description, headerRight,
  size = 'sm', children, footer, bodyClassName, rawLayout,
  'data-testid': testId,
}: DetailSheetProps) {
  return (
    <Sheet open={open} onOpenChange={v => { if (!v) onClose() }}>
      <SheetContent
        side="right"
        data-testid={testId}
        className={`w-full ${DETAIL_SIZE_CLASS[size]} p-0 gap-0 flex flex-col`}
      >
        {rawLayout ? (
          children
        ) : (
          <>
            <div className="border-b border-slate-200 bg-slate-50/80 px-4 py-3 shrink-0 pr-12">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <SheetTitle className="text-sm font-semibold text-slate-800 leading-snug">
                    {title}
                  </SheetTitle>
                  {description && (
                    <div className="text-xs text-slate-500 mt-0.5">{description}</div>
                  )}
                </div>
                {headerRight && <div className="shrink-0 flex items-center gap-1.5">{headerRight}</div>}
              </div>
            </div>

            <div className={`flex-1 min-h-0 overflow-y-auto ${bodyClassName ?? 'px-4 py-3'}`}>
              {children}
            </div>

            {footer && (
              <div className="border-t border-slate-200 bg-white px-4 py-3 shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                {footer}
              </div>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
