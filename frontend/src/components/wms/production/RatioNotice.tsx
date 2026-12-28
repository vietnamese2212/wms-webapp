// CẢNH BÁO KHÁC TỶ LỆ (28/12 — user lập phiếu B12310001B67: "có công thức rồi mà không thấy phần theo tỷ lệ đâu hoặc cảnh báo ở đâu"). Một khối cho ba nơi:
// form lập mẻ, "Sửa số lượng NVL", trang phiếu. Hai loại dòng: mã đang khác số theo tỷ lệ · mã đích của cặp mà phiếu chưa có (app không tự thêm mã).
// Chỉ nhắc, không chặn lưu (user chốt 28/12: "Giữ 880, nhắc số tỷ lệ"). Mã đã có số thì có nút "Số tỷ lệ": bấm là thay số đang ghi
// (user 28/12: "nếu số đã nhập, thì thêm nút Số tỷ lệ, bấm vào có thể thay thế").
import type { ReactNode } from 'react'
import { AlertTriangle, Plus } from 'lucide-react'
import type { RatioRow } from '@/api/productionHooks'
import { unitCode } from '@/utils/unitCode'

export interface RatioNote { material_id: string; code: string; name: string | null; unit: string | null
  /** đang ghi trên phiếu (null = ô trống) */ now: number | null; /** số theo tỷ lệ */ want: number; /** phiếu chưa có mã này */ missing?: boolean }
const nf = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 3 })
const BTN = 'touch-target shrink-0 inline-flex items-center gap-1 whitespace-nowrap rounded border bg-white px-2 py-0.5 text-[11px] font-semibold'

export const diffNotes = (diffs: { line: { material_id: string; material_code: string; material_name: string | null; base_unit?: string | null }; now: number | null; want: number }[]): RatioNote[] =>
  diffs.map(d => ({ material_id: d.line.material_id, code: d.line.material_code, name: d.line.material_name, unit: d.line.base_unit ?? null, now: d.now, want: d.want }))
/** Tên + ĐVT của mã thiếu lấy ngay từ cặp tỷ lệ (mã không nằm trong phiếu nên phiếu không có tên) */
export const missingNotes = (missing: { target_id: string; want: number }[], rules: RatioRow[]): RatioNote[] =>
  missing.map(m => { const t = rules.find(r => r.target_id === m.target_id)?.target; return { material_id: m.target_id, code: t?.material_code ?? m.target_id, name: t?.short_name ?? null, unit: t?.base_unit ?? null, now: null, want: m.want, missing: true } })

export const TAKE_LABEL = 'Số tỷ lệ'
export const TAKE_CLS = 'touch-target shrink-0 inline-flex items-center whitespace-nowrap rounded border border-amber-300 bg-white px-1.5 py-0.5 font-semibold text-amber-900 hover:bg-amber-100'

export function RatioNotice({ notes, onTake, takeClass = '', onTakeAll, onAdd, action, className = 'rounded-lg border' }: {
  notes: RatioNote[]
  /** thay số đang ghi của MỘT mã bằng số theo tỷ lệ */ onTake?: (n: RatioNote) => void
  /** form ở máy tính đã có nút này ngay trên dòng của bảng ⇒ khung chỉ hiện nút ở điện thoại */ takeClass?: string
  /** form: đưa mọi mã đang lệch về số theo tỷ lệ (chỉ hiện khi lệch từ hai mã) */ onTakeAll?: () => void
  /** thêm mã còn thiếu vào phiếu (số tự ra theo tỷ lệ) */ onAdd?: (n: RatioNote) => void
  /** trang phiếu: nút mở form sửa số */ action?: ReactNode
  className?: string
}) {
  if (!notes.length) return null
  const off = notes.filter(n => !n.missing).length, miss = notes.length - off
  return (
    <div className={`${className} px-2.5 py-1.5 text-[11px] leading-snug ${off ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-600'}`} data-testid="ratio-notice" data-off={off} data-missing={miss}>
      <div className="flex items-center gap-1.5">
        {off > 0 && <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
        <b className="min-w-0">{[off ? `${off} mã khác tỷ lệ` : '', miss ? `${miss} mã theo tỷ lệ chưa có trong phiếu` : ''].filter(Boolean).join(' · ')}</b>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {off > 1 && onTakeAll && <button type="button" onClick={onTakeAll} className={`${BTN} border-amber-300 text-amber-900 hover:bg-amber-100`}>Lấy hết số tỷ lệ</button>}
          {action}
        </span>
      </div>
      <ul className="mt-0.5 space-y-0.5 sm:flex sm:flex-wrap sm:gap-x-5 sm:space-y-0">
        {notes.map(n => (
          <li key={n.material_id} className="flex min-w-0 items-center gap-1.5 py-0.5" data-ratio-note={n.code}>
            <span className="min-w-0"><span className="font-mono font-semibold">{n.code}</span> {n.name ?? ''}: {n.missing ? 'chưa có trong phiếu, ' : <>{n.now == null ? 'đang trống' : <>đang <b className="tabular-nums">{nf(n.now)}</b></>}, </>}theo tỷ lệ <b className="whitespace-nowrap tabular-nums">{nf(n.want)} {unitCode(n.unit)}</b></span>
            {!n.missing && onTake && <button type="button" onClick={() => onTake(n)} aria-label={`Lấy số tỷ lệ cho ${n.code}`} className={`${TAKE_CLS} text-[11px] ${takeClass}`}>{TAKE_LABEL}</button>}
            {n.missing && onAdd && <button type="button" onClick={() => onAdd(n)} aria-label={`Thêm ${n.code} vào phiếu`} className={`${BTN} border-slate-300 text-slate-700 hover:bg-slate-100`}><Plus className="h-3 w-3" />Thêm</button>}
          </li>
        ))}
      </ul>
    </div>
  )
}
