import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Check, Minus } from 'lucide-react'

export interface MSOpt { value: string; label: string }

export function MultiSelectFilter({
  label,
  options,
  selected,
  onChange,
  searchable = true,
  width,
  selectedFirst = false,
  serverSearch = false,
  onSearchChange,
}: {
  label: string
  options: MSOpt[]
  selected: string[]
  onChange: (v: string[]) => void
  searchable?: boolean
  width?: string
  /** true: mục ĐANG chọn nổi lên đầu danh sách — thứ tự chốt lúc MỞ panel (tick/bỏ tick không nhảy hàng) */
  selectedFirst?: boolean
  /**
   * Danh mục LỚN (vị trí kho…): `options` do SERVER trả theo từ khóa — không lọc lại ở client,
   * mỗi lần gõ báo lên cha sau 250ms. Cha PHẢI ghim sẵn các dòng ĐANG CHỌN vào `options`
   * (tra theo id), không thì tick rồi gõ từ khóa khác là mất dấu lựa chọn.
   */
  serverSearch?: boolean
  onSearchChange?: (term: string) => void
}) {
  const [open,   setOpen]   = useState(false)
  const [search, setSearch] = useState('')
  // serverSearch: báo từ khóa lên cha sau 250ms (gõ nhanh không bắn mỗi phím 1 request)
  useEffect(() => {
    if (!serverSearch || !onSearchChange) return
    const t = setTimeout(() => onSearchChange(search), 250)
    return () => clearTimeout(t)
  }, [search, serverSearch, onSearchChange])
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef   = useRef<HTMLDivElement>(null)
  // Snapshot selected tại thời điểm mở — sort selected-first ổn định trong suốt phiên mở panel
  const openSelectedRef = useRef<Set<string>>(new Set())
  // Panel render qua portal (document.body) + position:fixed theo trigger → THOÁT mọi overflow/transform
  // (vd DialogContent có overflow-y-auto + translate → dropdown absolute/fixed bên trong bị CHE).
  const [pos, setPos] = useState<{ left: number; top: number; openUp: boolean } | null>(null)

  useLayoutEffect(() => {
    if (!open) return
    const compute = () => {
      const t = triggerRef.current?.getBoundingClientRect()
      if (!t) return
      const PANEL_MAX = 288
      const spaceBelow = window.innerHeight - t.bottom
      const openUp = spaceBelow < PANEL_MAX && t.top > spaceBelow
      setPos({
        left: Math.max(8, Math.min(t.left, window.innerWidth - 220)),
        top: openUp ? Math.max(8, t.top - 4) : t.bottom + 4,
        openUp,
      })
    }
    compute()
    window.addEventListener('scroll', compute, true)  // capture: bắt cả cuộn trong container
    window.addEventListener('resize', compute)
    return () => { window.removeEventListener('scroll', compute, true); window.removeEventListener('resize', compute) }
  }, [open])

  useEffect(() => {
    if (!open) { setSearch(''); return }
    const handler = (e: MouseEvent) => {
      const tgt = e.target as Node
      if (triggerRef.current?.contains(tgt)) return
      if (panelRef.current?.contains(tgt)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  const active  = selected.length > 0
  const ordered = selectedFirst
    ? [...options].sort((a, b) => Number(openSelectedRef.current.has(b.value)) - Number(openSelectedRef.current.has(a.value)))
    : options
  // serverSearch: server đã lọc + cắt rồi → KHÔNG lọc lại ở client (lọc lại sẽ giấu mất
  // dòng ĐANG CHỌN mà cha ghim vào `options`, và chặn kết quả server trả về theo từ khóa).
  const visible = searchable && search && !serverSearch
    ? ordered.filter(o => o.label.toLowerCase().includes(search.toLowerCase()))
    : ordered
  const allSelected  = visible.length > 0 && visible.every(o => selected.includes(o.value))
  const someSelected = !allSelected && visible.some(o => selected.includes(o.value))

  function toggleAll() {
    if (allSelected) {
      const visibleVals = new Set(visible.map(o => o.value))
      onChange(selected.filter(v => !visibleVals.has(v)))
    } else {
      const toAdd = visible.map(o => o.value).filter(v => !selected.includes(v))
      onChange([...selected, ...toAdd])
    }
  }

  function toggle(value: string) {
    if (selected.includes(value)) onChange(selected.filter(v => v !== value))
    else onChange([...selected, value])
  }

  const triggerLabel = active ? `${label} (${selected.length})` : label
  const isFormFull = width?.includes('w-full')
  const isCoarse = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-form-value
        onClick={() => { if (!open && selectedFirst) openSelectedRef.current = new Set(selected); setOpen(v => !v) }}
        className={`${isFormFull ? 'min-h-11 sm:min-h-9 px-2.5 rounded-md justify-between' : 'h-7 px-2 rounded'} text-xs border flex items-center gap-1 whitespace-nowrap transition-colors ${width ?? ''}
          ${active
            ? (isFormFull ? 'border-slate-200 bg-white text-slate-700 hover:border-slate-300' : 'border-blue-400 bg-blue-50 text-blue-700 font-medium')
            : 'border-slate-200 text-slate-400 bg-white hover:border-slate-300'
          }`}
      >
        <span className="truncate">{triggerLabel}</span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400 ml-0.5 shrink-0" />
      </button>

      {open && pos && createPortal(
        <div
          ref={panelRef}
          style={{
            position: 'fixed', left: pos.left,
            ...(pos.openUp ? { bottom: window.innerHeight - pos.top } : { top: pos.top }),
          }}
          className="z-[60] pointer-events-auto bg-white border rounded-md shadow-lg min-w-[200px] max-h-72 flex flex-col"
          // chặn Radix DismissableLayer (modal Dialog) đóng dialog khi bấm vào panel portal
          onPointerDown={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
        >
          {searchable && (
            <div className="p-1.5 border-b shrink-0">
              <input
                autoFocus={!isCoarse}
                className="w-full text-sm sm:text-xs border border-slate-200 rounded px-2 py-1.5 sm:py-1 outline-none focus:border-primary"
                placeholder="Tìm…"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
          )}

          <div className="overflow-y-auto flex-1">
            {/* Tất cả row — click cả hàng (text + ô) đều toggle */}
            <div onClick={toggleAll} className="flex items-center gap-2 px-3 py-1.5 hover:bg-slate-50 cursor-pointer border-b border-slate-100">
              <MSCheckbox checked={allSelected} indeterminate={someSelected} />
              <span className="text-[11px] text-slate-500 font-medium">Tất cả</span>
            </div>

            {visible.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-400 text-center">Không tìm thấy</div>
            ) : (
              visible.map(opt => (
                <div key={opt.value} onClick={() => toggle(opt.value)} className="flex items-center gap-2 px-3 py-1.5 hover:bg-slate-50 cursor-pointer">
                  <MSCheckbox checked={selected.includes(opt.value)} />
                  <span className="text-[11px] text-slate-700">{opt.label}</span>
                </div>
              ))
            )}
          </div>

          {active && (
            <div className="border-t shrink-0">
              <button
                type="button"
                className="w-full px-3 py-1.5 text-[10px] text-red-500 hover:bg-red-50 text-left"
                onClick={() => { onChange([]); setOpen(false) }}
              >
                Xóa lọc
              </button>
            </div>
          )}
        </div>,
        document.body
      )}
    </>
  )
}

function MSCheckbox({ checked, indeterminate }: {
  checked: boolean; indeterminate?: boolean
}) {
  return (
    <div
      className={`w-3.5 h-3.5 border rounded shrink-0 flex items-center justify-center transition-colors
        ${checked || indeterminate ? 'bg-blue-600 border-blue-600' : 'border-slate-300 bg-white'}`}
    >
      {checked     && <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} />}
      {!checked && indeterminate && <Minus className="h-2.5 w-2.5 text-white" strokeWidth={3} />}
    </div>
  )
}
