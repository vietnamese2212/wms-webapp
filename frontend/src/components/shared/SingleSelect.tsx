import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { usePopoverAnchor } from './usePopoverAnchor'

export interface SingleSelectOption {
  value: string
  label: string            // hiển thị ở trigger khi được chọn + để search
  sub?: string             // mã phụ (hiện bên phải, mờ)
  node?: ReactNode         // render tùy biến cho dòng option (vd ★ + màu); fallback = label + sub
  disabled?: boolean
}

type SingleSelectProps = {
  options: SingleSelectOption[]
  value: string
  onChange: (value: string) => void
  placeholder?: string
  searchPlaceholder?: string
  searchable?: boolean      // default true; tắt cho danh sách ngắn nếu muốn
  disabled?: boolean
  dropUp?: boolean          // giữ prop cho tương thích — vị trí thực do usePopoverAnchor tự tính
  triggerClassName?: string
} & (
  | { serverSearch?: false; onSearchChange?: never; loading?: never; selectedLabel?: never }
  /**
   * Danh mục LỚN (mã hàng, vị trí, biển số): `options` do SERVER trả theo từ khóa.
   * Bật cờ này thì KHÔNG lọc lại ở client (server đã lọc + cắt) và mỗi lần gõ sẽ gọi
   * `onSearchChange` sau 250ms. Cha tự quản query (`useMaterials({ search, limit: 50 })`).
   * `selectedLabel` là BẮT BUỘC KHAI (nghiệm thu 29/07): giá trị đang chọn không khớp từ khóa
   * hiện tại thì không còn trong `options` → trigger sẽ hiện GIÁ TRỊ THÔ (uuid). Truyền nhãn
   * của giá trị đang chọn (được phép `undefined` khi chưa chọn gì).
   */
  | { serverSearch: true; onSearchChange: (term: string) => void; loading?: boolean; selectedLabel: string | undefined }
)

/**
 * Dropdown chọn-1 dùng chung — ĐỒNG NHẤT look/behavior với WarehouseSingleSelect ("Kho").
 * Menu render qua PORTAL (position:fixed neo theo nút) nên KHÔNG bị `overflow` của
 * Dialog/Sheet cắt mất. Hỗ trợ `node` cho option render giàu (★/màu).
 */
export function SingleSelect({
  options, value, onChange,
  placeholder = 'Chọn…', searchPlaceholder = 'Tìm…',
  searchable = true, disabled, triggerClassName = '',
  serverSearch = false, onSearchChange, loading = false, selectedLabel,
}: SingleSelectProps) {
  const [open, setOpen]     = useState(false)
  const [search, setSearch] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const anchor = usePopoverAnchor(triggerRef, open)

  // Server-search: báo từ khóa lên cha sau 250ms (gõ nhanh không bắn mỗi phím 1 request)
  useEffect(() => {
    if (!serverSearch || !onSearchChange) return
    const t = setTimeout(() => onSearchChange(search), 250)
    return () => clearTimeout(t)
  }, [search, serverSearch, onSearchChange])

  const filtered = search && !serverSearch
    ? options.filter(o => o.label.toLowerCase().includes(search.toLowerCase()) || (o.sub ?? '').toLowerCase().includes(search.toLowerCase()))
    : options

  const selected     = options.find(o => o.value === value)
  const displayLabel = selected?.label ?? (value ? selectedLabel ?? value : placeholder)

  function close() { setOpen(false); setSearch(''); onSearchChange?.('') }
  const hasExplicitH = /\b(?:sm:)?h-\d/.test(triggerClassName)

  return (
    // max-sm:!h-auto: nơi gọi hay đặt h-7/h-8/h-9 cố định cho khung, mà nút trên điện thoại cao 44 px ⇒ nút thò ra ngoài khung,
    // đè lên ô bên dưới trong form (rà 29/10). Điện thoại để khung cao theo nút; máy tính giữ chiều cao nơi gọi đặt.
    <div className={`${triggerClassName} max-sm:!h-auto`}>
      <div className="relative h-full">
        <button
          ref={triggerRef}
          type="button"
          data-form-value
          disabled={disabled}
          onClick={() => setOpen(o => !o)}
          // Hiến pháp UI v2: điện thoại 44 px (min-h-11), desktop 36 px (sm:min-h-9) khớp đồng đều với Input trong form;
          // nơi gọi trên toolbar đặt h-7/h-8 tường minh thì tôn trọng chiều cao đó trên desktop.
          className={`flex items-center justify-between gap-1.5 overflow-hidden border border-slate-200 rounded-md px-2.5 text-xs w-full h-full min-h-11 ${hasExplicitH ? 'sm:min-h-0' : 'sm:min-h-9'}
            bg-white hover:border-slate-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed
            ${!value ? 'text-slate-400' : 'text-slate-700'}`}
        >
          <span className="min-w-0 text-left whitespace-normal break-words leading-[1.15]" title={selected?.label ?? undefined}>{displayLabel}</span>
          <ChevronDown className={`h-3.5 w-3.5 text-slate-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>

        {open && anchor && createPortal(
          <>
            <div className="fixed inset-0 z-[190] pointer-events-auto" onClick={close} />
            <div
              // flex-col + list min-h-0: anchor.style có maxHeight (kẹp theo hộp dialog) —
              // danh sách phải CO THEO chứ không giữ max-h cứng rồi bị cắt phần đuôi
              className="z-[200] pointer-events-auto min-w-[180px] bg-white border border-slate-200 rounded-lg shadow-lg overflow-hidden flex flex-col"
              style={anchor.style}
            >
              {searchable && (
                <div className="p-2 border-b border-slate-100 shrink-0">
                  <input
                    type="text"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder={searchPlaceholder}
                    className="w-full text-sm sm:text-xs border border-slate-200 rounded px-2 py-1.5 sm:py-1 outline-none focus:border-primary"
                    autoFocus={typeof window !== 'undefined' && !window.matchMedia('(pointer: coarse)').matches}
                  />
                </div>
              )}
              <div className="max-h-48 min-h-0 overflow-y-auto">
                {loading ? (
                  <p className="text-[11px] text-slate-400 text-center py-3">Đang tìm…</p>
                ) : filtered.length === 0 ? (
                  <p className="text-[11px] text-slate-400 text-center py-3">
                    {serverSearch && !search ? 'Gõ để tìm…' : 'Không tìm thấy'}
                  </p>
                ) : filtered.map(o => (
                  <label key={o.value}
                    className={`flex items-start gap-2 px-3 py-2.5 sm:py-1.5 min-h-10 sm:min-h-0 ${o.disabled ? 'opacity-40 cursor-not-allowed' : 'hover:bg-slate-50 cursor-pointer'}`}>
                    {/* RADIO, không checkbox (08/10): ô vuông đọc thành "chọn nhiều" (Chuyển tới xe… của bàn ghép xe). Bấm lại đúng
                        lựa chọn đang chọn thì radio KHÔNG phát onChange ⇒ đóng menu ở onClick để hành vi như cũ. */}
                    <input
                      type="radio"
                      checked={o.value === value}
                      disabled={o.disabled}
                      onChange={() => { if (!o.disabled) { onChange(o.value); close() } }}
                      onClick={() => { if (!o.disabled && o.value === value) close() }}
                      className="mt-px h-3.5 w-3.5 accent-blue-600 shrink-0"
                    />
                    {o.node ?? (
                      // nhãn + dòng phụ: vừa một hàng thì nằm một hàng; không vừa thì dòng phụ XUỐNG DƯỚI nhãn (không bẻ đôi mã, không cắt "…" — 1/12)
                      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                        <span className="text-[11px] text-slate-700 min-w-0 whitespace-normal break-words">{o.label}</span>
                        {o.sub && <span className="ml-auto text-[10px] text-slate-400 font-mono min-w-0 whitespace-normal break-words text-right">{o.sub}</span>}
                      </span>
                    )}
                  </label>
                ))}
              </div>
            </div>
          </>,
          anchor.target,
        )}
      </div>
    </div>
  )
}
