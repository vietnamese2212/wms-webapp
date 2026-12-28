// NHẮC KHÁC TỶ LỆ NẰM NGAY TRÊN DÒNG CỦA MÃ, không dựng khung riêng (user 28/12 nhìn trang phiếu: "để dòng nhắc như vậy không hợp lý, trên điện thoại
// nó sẽ chiếm chỗ"). Dùng chung cho form lập mẻ, "Sửa số lượng NVL" và trang phiếu:
//   • ô còn trống hoặc khác số theo tỷ lệ ⇒ TakeBtn "Số tỷ lệ" trên chính dòng đó, bấm là dùng số đó (app không tự điền);
//     Ở trang phiếu: bấm ⇒ hỏi xác nhận (RatioChanges) ⇒ ghi luôn, không mở form; số cần đang lệch có dấu ≠ nền vàng (OffQty);
//   • mã đích của cặp mà phiếu chưa có (app không tự thêm mã) ⇒ một dòng mờ ở cuối bảng, AddBtn "Thêm".
// Chỉ nhắc, không chặn lưu (user chốt 28/12: "Giữ 880, nhắc số tỷ lệ").
import type { ReactNode } from 'react'
import { EqualNot, Plus } from 'lucide-react'
import type { RatioRow } from '@/api/productionHooks'
import { unitCode } from '@/utils/unitCode'

/** Một mã + số theo tỷ lệ của nó */
export interface RatioNote { material_id: string; code: string; name: string | null; unit: string | null; want: number }
export const ratioQty = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 3 })
export const MISSING_TEXT = 'chưa có trong phiếu'
/** lý do sửa ghi vào phiếu khi chỉ lấy số theo tỷ lệ */
export const BY_RATIO = 'Lấy số theo tỷ lệ'

/** Tên + ĐVT của mã thiếu lấy ngay từ cặp tỷ lệ (mã không nằm trong phiếu nên phiếu không có tên) */
export const missingNotes = (missing: { target_id: string; want: number }[], rules: RatioRow[]): RatioNote[] =>
  missing.map(m => { const t = rules.find(r => r.target_id === m.target_id)?.target; return { material_id: m.target_id, code: t?.material_code ?? m.target_id, name: t?.short_name ?? null, unit: t?.base_unit ?? null, want: m.want } })

const BTN = 'shrink-0 inline-flex items-center gap-1 whitespace-nowrap rounded border bg-white text-[10px] font-semibold disabled:opacity-50'
// điện thoại: nút thấp để không làm dòng cao thêm, vùng chạm nới bằng ::after (nới xuống dưới, không trùm lên ô nhập phía trên)
const TAP = "relative max-sm:after:absolute max-sm:after:-inset-x-2 max-sm:after:-bottom-2.5 max-sm:after:-top-0.5 max-sm:after:content-['']"

export function TakeBtn({ code, want, onClick, withNumber, strong, disabled, className = '' }: { code: string; want: number; onClick: () => void; disabled?: boolean
  /** ô còn trống: nút tô nền cho dễ thấy */ strong?: boolean
  /** điện thoại không có cột "Theo tỷ lệ" ⇒ số nằm ngay trong nút */ withNumber?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={`Lấy số tỷ lệ ${ratioQty(want)} cho ${code}`} title={`Dùng số theo tỷ lệ: ${ratioQty(want)}`}
      className={`${BTN} ${TAP} px-1.5 py-0.5 text-amber-900 ${strong ? '!bg-amber-200 border-amber-400 hover:!bg-amber-300' : 'border-amber-300 hover:bg-amber-100'} ${className}`}>Số tỷ lệ{withNumber && <b className="tabular-nums">{ratioQty(want)}</b>}</button>
  )
}

export function AddBtn({ code, want, onClick, withNumber, disabled, className = '' }: { code: string; want: number; onClick: () => void; disabled?: boolean; withNumber?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={`Thêm ${code} vào phiếu`} title={`Thêm vào phiếu, số theo tỷ lệ ${ratioQty(want)}`}
      className={`touch-target ${BTN} justify-center border-slate-300 px-1.5 py-0.5 text-slate-700 hover:bg-slate-100 ${className}`}><Plus className="h-3 w-3" />Thêm{withNumber && <b className="tabular-nums">{ratioQty(want)}</b>}</button>
  )
}

/** Số CẦN đang khác số theo tỷ lệ: dấu ≠ trên nền vàng. Cột "Thiếu" cũng chữ cam nên đổi màu chữ thôi thì không nhận ra. */
export function OffQty({ want, children }: { want: number; children: ReactNode }) {
  return <span className="inline-flex items-center gap-0.5 rounded bg-amber-200 px-1 text-amber-950 ring-1 ring-inset ring-amber-400" title={`Khác số theo tỷ lệ: ${ratioQty(want)}`} data-off-qty><EqualNot className="h-3 w-3 shrink-0" aria-label="khác tỷ lệ" />{children}</span>
}

export interface RatioChange { code: string; name: string | null; unit: string | null; from: number | null; to: number }
/** Thân hộp xác nhận: mã nào từ bao nhiêu thành bao nhiêu, và mã nào phải giữ vì đã cấp nhiều hơn */
export function RatioChanges({ changes, kept }: { changes: RatioChange[]; kept: { code: string; unit: string | null; issued: number; want: number }[] }) {
  return (
    <div className="space-y-2">
      {changes.length > 0 && <ul className="max-h-[50vh] divide-y divide-slate-100 overflow-y-auto rounded border border-slate-200">
        {changes.map(c => (
          <li key={c.code} className="flex items-center gap-2 px-2 py-1.5" data-ratio-change={c.code}>
            <span className="min-w-0 flex-1 leading-tight"><span className="font-mono font-semibold text-slate-800">{c.code}</span> {c.name ?? ''}</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">{c.from != null && <>{ratioQty(c.from)} → </>}<b className="text-slate-900">{ratioQty(c.to)}</b> <span className="font-mono text-[10px] text-slate-500">{unitCode(c.unit)}</span></span>
          </li>
        ))}
      </ul>}
      {kept.map(k => <p key={k.code} className="text-amber-800" data-ratio-kept={k.code}>Giữ nguyên <span className="font-mono font-semibold">{k.code}</span>: đã cấp {ratioQty(k.issued)}, nhiều hơn số tỷ lệ {ratioQty(k.want)} {unitCode(k.unit)}. Muốn đổi thì hủy bớt dòng cấp trước.</p>)}
    </div>
  )
}
