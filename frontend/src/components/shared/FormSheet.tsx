import { type ComponentProps, type ReactNode } from 'react'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { InfoTip } from '@/components/shared/InfoTip'

/** Diễn giải DÀI của form vào nút ⓘ cạnh tiêu đề (user 1/12: "diễn giải đưa vào tooltip — dài dòng, chiếm không gian"); câu ngắn (tên mã, một ý) vẫn in dưới tiêu đề. */
export const FORM_DESC_TIP_FROM = 60

const SIZE_CLASS = {
  sm: 'sm:max-w-lg',
  md: 'sm:max-w-2xl',
  lg: 'sm:max-w-4xl',
  xl: 'sm:max-w-6xl',
} as const

interface FormSheetProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  /** Nút thao tác dưới đáy (Hủy / Lưu…). Dính đáy, luôn thấy được trên cả PC & mobile. */
  footer?: ReactNode
  /** 4 bậc rộng chuẩn Hiến pháp UI v2: sm (lg) · md (2xl) · lg (4xl) · xl (6xl). Ưu tiên dùng thay widthClass rời rạc. */
  size?: keyof typeof SIZE_CLASS
  /** Bề rộng panel trên desktop (tương thích ngược). Mặc định max-w-lg. */
  widthClass?: string
  /** Chặn đóng khi bấm ra ngoài (vd click vào combobox portal). Truyền thẳng cho SheetContent. */
  onPointerDownOutside?: ComponentProps<typeof SheetContent>['onPointerDownOutside']
  'data-testid'?: string
}

/**
 * CHUẨN form Thêm/Sửa toàn app — panel trượt từ lề PHẢI, cao full màn hình,
 * chia 3 vùng: header cố định · thân cuộn · footer dính đáy (nút luôn thấy).
 * Mobile: full width. Dropdown bên trong phải render qua portal (usePopoverAnchor /
 * Radix Select) để KHÔNG bị `overflow` của thân cuộn cắt mất.
 */
export function FormSheet({
  open, onClose, title, description, children, footer,
  size, widthClass, onPointerDownOutside, 'data-testid': testId,
}: FormSheetProps) {
  const panelWidth = widthClass ?? (size ? SIZE_CLASS[size] : SIZE_CLASS.sm)
  const longDesc = typeof description === 'string' && description.length > FORM_DESC_TIP_FROM
  return (
    <Sheet open={open} onOpenChange={v => { if (!v) onClose() }}>
      <SheetContent side="right" data-testid={testId} className={`w-full ${panelWidth} p-0 gap-0 flex flex-col`} onPointerDownOutside={onPointerDownOutside}>
        <div className="border-b border-slate-200 px-4 py-3 shrink-0 pr-10">
          <SheetTitle className="text-base font-semibold text-slate-800">{title}{longDesc && <span className="ml-1.5 inline-flex align-middle font-normal" data-testid="form-desc-tip"><InfoTip tip={description} noFocus /></span>}</SheetTitle>
          {description && !longDesc && <p className="text-xs text-slate-500 mt-0.5">{description}</p>}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
          {children}
        </div>

        {footer && (
          <div className="border-t border-slate-200 bg-white px-4 py-3 shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            {footer}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
