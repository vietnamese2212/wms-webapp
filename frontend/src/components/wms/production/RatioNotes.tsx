// NHẮC KHÁC TỶ LỆ NẰM NGAY TRÊN DÒNG CỦA MÃ, không dựng khung riêng (user 28/12 nhìn trang phiếu: "để dòng nhắc như vậy không hợp lý, trên điện thoại
// nó sẽ chiếm chỗ"). Dùng chung cho form lập mẻ, "Sửa số lượng NVL" và trang phiếu:
//   • ô còn trống hoặc khác số theo tỷ lệ ⇒ TakeBtn "Số tỷ lệ" trên chính dòng đó, bấm là dùng số đó (app không tự điền);
//   • mã đích của cặp mà phiếu chưa có (app không tự thêm mã) ⇒ một dòng mờ ở cuối bảng, AddBtn "Thêm".
// Chỉ nhắc, không chặn lưu (user chốt 28/12: "Giữ 880, nhắc số tỷ lệ").
import { Plus } from 'lucide-react'
import type { RatioRow } from '@/api/productionHooks'

/** Một mã + số theo tỷ lệ của nó */
export interface RatioNote { material_id: string; code: string; name: string | null; unit: string | null; want: number }
export const ratioQty = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 3 })
export const MISSING_TEXT = 'chưa có trong phiếu'

/** Tên + ĐVT của mã thiếu lấy ngay từ cặp tỷ lệ (mã không nằm trong phiếu nên phiếu không có tên) */
export const missingNotes = (missing: { target_id: string; want: number }[], rules: RatioRow[]): RatioNote[] =>
  missing.map(m => { const t = rules.find(r => r.target_id === m.target_id)?.target; return { material_id: m.target_id, code: t?.material_code ?? m.target_id, name: t?.short_name ?? null, unit: t?.base_unit ?? null, want: m.want } })

const BTN = 'shrink-0 inline-flex items-center gap-1 whitespace-nowrap rounded border bg-white text-[10px] font-semibold'
// điện thoại: nút thấp để không làm dòng cao thêm, vùng chạm nới bằng ::after (nới xuống dưới, không trùm lên ô nhập phía trên)
const TAP = "relative max-sm:after:absolute max-sm:after:-inset-x-2 max-sm:after:-bottom-2.5 max-sm:after:-top-0.5 max-sm:after:content-['']"

export function TakeBtn({ code, want, onClick, withNumber, strong, className = '' }: { code: string; want: number; onClick: () => void
  /** ô còn trống: nút tô nền cho dễ thấy */ strong?: boolean
  /** điện thoại không có cột "Theo tỷ lệ" ⇒ số nằm ngay trong nút */ withNumber?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={`Lấy số tỷ lệ ${ratioQty(want)} cho ${code}`} title={`Dùng số theo tỷ lệ: ${ratioQty(want)}`}
      className={`${BTN} ${TAP} px-1.5 py-0.5 text-amber-900 ${strong ? '!bg-amber-200 border-amber-400 hover:!bg-amber-300' : 'border-amber-300 hover:bg-amber-100'} ${className}`}>Số tỷ lệ{withNumber && <b className="tabular-nums">{ratioQty(want)}</b>}</button>
  )
}

export function AddBtn({ code, want, onClick, withNumber, className = '' }: { code: string; want: number; onClick: () => void; withNumber?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={`Thêm ${code} vào phiếu`} title={`Thêm vào phiếu, số theo tỷ lệ ${ratioQty(want)}`}
      className={`touch-target ${BTN} justify-center border-slate-300 px-1.5 py-0.5 text-slate-700 hover:bg-slate-100 ${className}`}><Plus className="h-3 w-3" />Thêm{withNumber && <b className="tabular-nums">{ratioQty(want)}</b>}</button>
  )
}
