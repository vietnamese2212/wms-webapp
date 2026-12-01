// DIỄN GIẢI = nhãn ngắn + nút ⓘ (user 1/12: "các diễn giải đưa vào tooltip — dài dòng, chiếm không gian").
// Thay cho đoạn chữ xám 1–3 dòng dưới ô nhập / đầu bảng: màn chỉ còn vài chữ, ai cần đọc thì bấm ⓘ (điện thoại mở tấm trượt).
import type { ReactNode } from 'react'
import { InfoTip } from '@/components/shared/InfoTip'

export function TipNote({ label, tip, className, testid }: { label?: ReactNode; tip: ReactNode; className?: string; testid?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] text-slate-500 ${className ?? ''}`} data-testid={testid}>
      <InfoTip tip={tip} />{label}
    </span>
  )
}
