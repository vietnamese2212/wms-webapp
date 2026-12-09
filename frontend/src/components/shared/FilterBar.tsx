import { useEffect, useRef, useState } from 'react'
import { ChevronDown, X, Plus, Check, Minus, Calendar, SlidersHorizontal, ChevronRight } from 'lucide-react'
import { format, parseISO } from 'date-fns'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'

/**
 * FilterBar — thanh filter dạng chip kiểu Manhattan Active WMS.
 * Filter đang áp hiện thành chip có nút ✕; filter trống nằm trong menu "+ Thêm lọc".
 * Khai báo declarative qua `defs`, tái dùng cho mọi list page.
 */

export interface FBOpt { value: string; label: string }

/**
 * Gộp option giữ THỨ TỰ, bỏ trùng theo `value` (bản đầu thắng).
 * Dùng cho ô chọn `serverSearch`: ghép [mã ĐANG CHỌN] + [kết quả tìm theo từ khóa] — mã đã chọn
 * phải luôn có nhãn, kẻo chip lọc in giá trị thô (uuid) khi nó không khớp từ khóa hiện tại.
 */
export function dedupOpts(opts: FBOpt[]): FBOpt[] {
  const seen = new Map<string, FBOpt>()
  for (const o of opts) if (!seen.has(o.value)) seen.set(o.value, o)
  return [...seen.values()]
}

// serverSearch: danh mục LỚN (mã hàng…) — `options` do server trả theo từ khóa, KHÔNG lọc lại
// ở client và KHÔNG có dòng "Tất cả" (chọn tất cả của 50 dòng đang thấy là hiểu nhầm tai hại).
// `selectedOpts` là BẮT BUỘC (lỗi biên dịch nếu thiếu — nghiệm thu 29/07): options chỉ chứa dòng
// khớp TỪ KHÓA HIỆN TẠI, nên giá trị đang chọn không khớp (hoặc mở lại app với filter đã nhớ)
// sẽ mất nhãn → chip in giá trị thô (uuid) + bảng trống, user tưởng mất dữ liệu. Truyền nhãn
// tra theo id (vd `useMaterialsByIds`); value là mã nghiệp vụ thì `v => ({ value: v, label: v })`.
type FBServer = (
  | { serverSearch?: false; onSearchChange?: never; loading?: never; selectedOpts?: never }
  | { serverSearch: true; onSearchChange: (term: string) => void; loading?: boolean; selectedOpts: FBOpt[] }
)
type FBMulti  = { key: string; label: string; type: 'multi';  options: FBOpt[]; selected: string[]; onChange: (v: string[]) => void; searchable?: boolean } & FBServer
// single cũng tìm-trên-server được (01/09 — ô "Giá trị cần tìm" Truy xuất lô): cùng hợp đồng với multi
type FBSingle = { key: string; label: string; type: 'single'; options: FBOpt[]; value: string; onChange: (v: string) => void; allLabel?: string } & FBServer

// pinned: chip LUÔN hiện trên bar kể cả khi trống (không rơi vào menu "+ Thêm lọc" khi xóa giá trị)
export type FilterDef = (
  | FBMulti
  | FBSingle
  | { key: string; label: string; type: 'date';      value: string; onChange: (v: string) => void }
  | { key: string; label: string; type: 'daterange'; from: string; to: string; onChange: (from: string, to: string) => void }
  | { key: string; label: string; type: 'text';      value: string; onChange: (v: string) => void; placeholder?: string }
) & { pinned?: boolean }

// Nguồn option DUY NHẤT cho mọi chỗ đọc def.options của multi/single — serverSearch thì ghim
// [đang chọn] lên đầu rồi mới tới kết quả tìm (dedup theo value, bản ghim thắng).
function optsOf(def: FBMulti | FBSingle): FBOpt[] {
  return def.serverSearch ? dedupOpts([...def.selectedOpts, ...def.options]) : def.options
}

const todayVN = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

function isActive(def: FilterDef): boolean {
  switch (def.type) {
    case 'multi':     return def.selected.length > 0
    case 'single':    return def.value !== ''
    case 'date':      return !!def.value
    case 'daterange': return !!def.from || !!def.to
    case 'text':      return def.value.trim() !== ''
  }
}

function fmtDate(s: string): string {
  try { return format(parseISO(s), 'dd-MM-yyyy') } catch { return s }
}

function chipValue(def: FilterDef): string {
  switch (def.type) {
    case 'multi': {
      if (def.selected.length === 1) {
        const o = optsOf(def).find(o => o.value === def.selected[0])
        return o?.label ?? def.selected[0]
      }
      return `${def.selected.length} mục`
    }
    case 'single': {
      // serverSearch: options chỉ có kết quả theo TỪ KHÓA hiện tại — nhãn giá trị đang chọn
      // phải tra qua optsOf (ghim selectedOpts), không thì chip in giá trị thô
      const o = optsOf(def).find(o => o.value === def.value)
      return o?.label ?? def.value
    }
    case 'date': return fmtDate(def.value)
    case 'daterange': {
      if (def.from && def.to) return def.from === def.to ? fmtDate(def.from) : `${fmtDate(def.from)} – ${fmtDate(def.to)}`
      if (def.from) return `Từ ${fmtDate(def.from)}`
      return `Đến ${fmtDate(def.to)}`
    }
    case 'text': return def.value
  }
}

function clearDef(def: FilterDef) {
  switch (def.type) {
    case 'multi':     def.onChange([]); break
    case 'single':    def.onChange(''); break
    case 'date':      def.onChange(''); break
    case 'daterange': def.onChange('', ''); break
    case 'text':      def.onChange(''); break
  }
}

export function FilterBar({ defs, className }: { defs: FilterDef[]; className?: string }) {
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const barRef = useRef<HTMLDivElement>(null)
  const addRef = useRef<HTMLDivElement>(null)
  const [addAlignRight, setAddAlignRight] = useState(false)
  useEffect(() => {
    if (addOpen && addRef.current) {
      const rect = addRef.current.getBoundingClientRect()
      setAddAlignRight(rect.left + 180 > window.innerWidth)
    }
  }, [addOpen])

  useEffect(() => {
    if (!openKey && !addOpen) return
    const handler = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenKey(null); setAddOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [openKey, addOpen])

  const activeDefs   = defs.filter(isActive)
  const visibleDefs  = defs.filter(d => isActive(d) || d.key === openKey || d.pinned)
  const inactiveDefs = defs.filter(d => !isActive(d) && !d.pinned)

  // Desktop/tablet: chip bar inline. Mobile dùng <FilterSheetButton/> riêng (đặt cùng hàng action).
  // MỘT HÀNG ở mọi màn máy tính ≥ 1280 (14/10, user: "màn 24 inch hiển thị khác — phải đồng bộ với các loại màn hình trên máy tính,
  // đó là yêu cầu của toàn app"; đo Tối ưu vị trí: 6 chip lọc = 2 hàng ở 1280/1536, 1 hàng ở 1920 ⇒ bảng dưới nhảy 32 px theo màn).
  // Chật thì CHIP CO, chỉ phần GIÁ TRỊ bị cắt "…" (rê chuột đọc đủ); nhãn lọc, "+ Thêm lọc", "Xóa tất cả" giữ nguyên. Không cuộn ngang:
  // popover của chip là `absolute`, khung cuộn sẽ cắt mất nó. Dưới 1280 (máy tính bảng) vẫn xuống dòng.
  return (
    <div ref={barRef} className={`hidden sm:flex items-center gap-1.5 flex-wrap xl:flex-nowrap min-w-0 ${className ?? ''}`}>
      {/* "+ Thêm lọc" */}
      <div className="relative shrink-0" ref={addRef}>
        <button
          type="button"
          onClick={() => { setAddOpen(v => !v); setOpenKey(null) }}
          className="h-7 px-2 inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 text-xs font-medium text-slate-500 hover:border-blue-400 hover:text-blue-600 transition-colors"
        >
          <Plus className="h-3.5 w-3.5" /> Thêm lọc
        </button>
        {addOpen && (
          <div className={`absolute z-50 top-full mt-1 bg-white border rounded-md shadow-lg min-w-[160px] py-1 animate-in fade-in zoom-in-95 duration-100 ${addAlignRight ? 'right-0 origin-top-right' : 'left-0 origin-top-left'}`}
            onMouseDown={e => e.stopPropagation()}>
            {inactiveDefs.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-400 text-center">Đã thêm hết</div>
            ) : inactiveDefs.map(d => (
              <button key={d.key} type="button"
                className="w-full text-left px-3 py-1.5 text-xs text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                onClick={() => { setAddOpen(false); setOpenKey(d.key) }}>
                {d.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Chips */}
      {visibleDefs.map(def => (
        <FilterChip
          key={def.key}
          def={def}
          open={openKey === def.key}
          onToggle={() => setOpenKey(k => (k === def.key ? null : def.key))}
          onClose={() => setOpenKey(null)}
        />
      ))}

      {/* Xóa tất cả */}
      {activeDefs.length > 0 && (
        <button
          type="button"
          onClick={() => { activeDefs.forEach(clearDef); setOpenKey(null) }}
          // Là NÚT thì phải trông như nút: chữ nhạt không viền trước đây đọc ra như dòng ghi chú,
          // vùng bấm cũng hẹp hơn các chip đứng cạnh (user 27/08: "xóa lọc hơi khó bấm").
          className="h-7 px-2 shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50/60 text-[11px] font-medium text-red-600 hover:bg-red-100 hover:border-red-300 transition-colors"
        >
          <X className="h-3.5 w-3.5" /> Xóa tất cả
        </button>
      )}
    </div>
  )
}

// ─── Mobile: nút "Lọc (n)" đặt cùng hàng action, mở sheet accordion ───
export function FilterSheetButton({ defs, className }: { defs: FilterDef[]; className?: string }) {
  const activeDefs = defs.filter(isActive)
  return <MobileFilterSheet defs={defs} activeCount={activeDefs.length}
    onClearAll={() => activeDefs.forEach(clearDef)} className={className} />
}

function MobileFilterSheet({ defs, activeCount, onClearAll, className }: {
  defs: FilterDef[]; activeCount: number; onClearAll: () => void; className?: string
}) {
  const [open, setOpen]         = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)

  return (
    <>
      {/* Nút hiện chủ yếu trên mobile (page truyền sm:hidden) — h-9 khớp cỡ control mobile chuẩn */}
      <button type="button" onClick={() => setOpen(true)}
        className={`h-9 sm:h-7 px-2.5 sm:px-2 inline-flex items-center justify-center gap-1 rounded-md border text-xs font-medium transition-colors ${
          activeCount > 0 ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600 bg-white'
        } ${className ?? ''}`}>
        <SlidersHorizontal className="h-3.5 w-3.5" />
        Lọc
        {activeCount > 0 && (
          <span className="bg-blue-600 text-white text-[10px] rounded-full min-w-4 h-4 px-1 inline-flex items-center justify-center leading-none">
            {activeCount}
          </span>
        )}
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[100vw] w-screen h-[100dvh] sm:h-auto sm:max-w-md sm:w-full rounded-none sm:rounded-lg p-0 gap-0 flex flex-col">
          <DialogHeader className="px-4 py-3 border-b shrink-0">
            <div className="flex items-center justify-between pr-7">
              <DialogTitle className="text-base">Bộ lọc</DialogTitle>
              {/* Trên phone đây là chữ 12px sát nút đóng ⇒ hay bấm trượt; cho hẳn viền + h-8 */}
              {activeCount > 0 && (
                <button type="button" onClick={() => { onClearAll(); setExpanded(null) }}
                  className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 text-xs font-medium text-red-600 active:bg-red-100">
                  <X className="h-3.5 w-3.5" /> Xóa tất cả
                </button>
              )}
            </div>
          </DialogHeader>

          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100">
            {defs.map(def => {
              const active = isActive(def)
              const isOpen = expanded === def.key
              return (
                <div key={def.key}>
                  <button type="button" onClick={() => setExpanded(isOpen ? null : def.key)}
                    className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left">
                    <span className="text-sm text-slate-700">{def.label}</span>
                    <span className="flex items-center gap-1 min-w-0">
                      <span className={`text-xs truncate max-w-[160px] ${active ? 'font-medium text-blue-700' : 'text-slate-400'}`}>
                        {active ? chipValue(def) : (def.type === 'single' && def.allLabel) || 'Tất cả'}
                      </span>
                      <ChevronRight className={`h-4 w-4 text-slate-400 shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                    </span>
                  </button>
                  {isOpen && (
                    <div className="px-3 pb-3">
                      <FilterPopover def={def} onClose={() => setExpanded(null)} fullWidth />
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="px-4 py-3 border-t shrink-0">
            <button type="button" onClick={() => setOpen(false)}
              className="w-full h-10 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors">
              Xem kết quả
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function FilterChip({ def, open, onToggle, onClose }: {
  def: FilterDef; open: boolean; onToggle: () => void; onClose: () => void
}) {
  const active = isActive(def)
  const wrapRef = useRef<HTMLDivElement>(null)
  // Lật popover sang phải nếu mở left-0 sẽ tràn mép phải màn hình (vd FilterBar bị đẩy sát phải)
  const [alignRight, setAlignRight] = useState(false)
  useEffect(() => {
    if (open && wrapRef.current) {
      const rect = wrapRef.current.getBoundingClientRect()
      setAlignRight(rect.left + 248 > window.innerWidth)
    }
  }, [open])
  return (
    // min-w-0 + max-w-full: thanh lọc một hàng (≥ 1280) chật thì chip CO, giá trị cắt "…" — `title` mang đủ chữ
    <div className="relative min-w-0" ref={wrapRef}>
      <div className={`h-7 max-w-full inline-flex items-center rounded-full border text-xs transition-colors ${
        active ? 'border-blue-300 bg-blue-50' : 'border-slate-300 bg-white'
      }`}>
        <button type="button" onClick={onToggle} title={active ? `${def.label}: ${chipValue(def)}` : def.label} className="h-full min-w-0 pl-2.5 pr-1.5 inline-flex items-center gap-1">
          <span className="text-slate-500 shrink-0 whitespace-nowrap">{def.label}</span>
          {/* 03/10: lọc đơn có `allLabel` (vd "Chung") in nhãn đó khi trống — chip ghim không đứng trần một chữ nhãn */}
          {active ? <span className="font-medium text-slate-800 max-w-[160px] truncate">{chipValue(def)}</span>
            : def.type === 'single' && def.allLabel ? <span className="font-medium text-slate-800 max-w-[160px] truncate">{def.allLabel}</span> : null}
          <ChevronDown className="h-3 w-3 text-slate-400 shrink-0" />
        </button>
        {active && (
          // Ô BỎ LỌC phải ĐỦ TO và tách hẳn khỏi phần bấm-mở (user 27/08: "xóa lọc hơi khó bấm").
          // Trước: icon 12px trong khe ~22px dính liền mũi chevron ⇒ trượt tay là MỞ popover thay vì
          // xoá. Nay: vạch ngăn + vùng bấm ~30px + nền đỏ nhạt khi rê chuột (thấy được đích bấm).
          <button type="button" onClick={() => { clearDef(def); onClose() }}
            className="h-full px-2 -ml-0.5 rounded-r-full border-l border-slate-300/70 text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors"
            title={`Bỏ lọc ${def.label}`} aria-label={`Bỏ lọc ${def.label}`}>
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {open && (
        <div className={`absolute z-50 top-full mt-1 animate-in fade-in zoom-in-95 duration-100 ${alignRight ? 'right-0 origin-top-right' : 'left-0 origin-top-left'}`} onMouseDown={e => e.stopPropagation()}>
          <FilterPopover def={def} onClose={onClose} />
        </div>
      )}
    </div>
  )
}

function FilterPopover({ def, onClose, fullWidth = false }: { def: FilterDef; onClose: () => void; fullWidth?: boolean }) {
  const shell = fullWidth ? 'w-full' : 'bg-white border rounded-md shadow-lg'
  const inputH = fullWidth ? 'h-10 text-sm' : 'h-8 text-xs'

  if (def.type === 'text') {
    return (
      <div className={`${shell} ${fullWidth ? '' : 'p-2 w-[200px]'}`}>
        <input
          autoFocus
          className={`w-full border border-slate-200 rounded px-2 outline-none focus:border-blue-400 ${inputH}`}
          placeholder={def.placeholder ?? 'Nhập…'}
          value={def.value}
          onChange={e => def.onChange(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') onClose() }}
        />
      </div>
    )
  }

  if (def.type === 'date') {
    return (
      <div className={`${shell} space-y-2 ${fullWidth ? '' : 'p-2.5 w-[200px]'}`}>
        <div className="relative">
          <Calendar className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
          <input type="date" value={def.value}
            onChange={e => def.onChange(e.target.value)}
            className={`w-full pl-7 pr-2 border border-slate-200 rounded outline-none focus:border-blue-400 ${inputH}`} />
        </div>
        <div className="flex items-center justify-between pt-0.5">
          <button type="button" className="text-xs text-blue-600 hover:text-blue-800"
            onClick={() => def.onChange(todayVN())}>Hôm nay</button>
          <button type="button" className="text-xs text-red-400 hover:text-red-600"
            onClick={() => { def.onChange(''); onClose() }}>Xóa</button>
        </div>
      </div>
    )
  }

  if (def.type === 'daterange') {
    return (
      <div className={`${shell} space-y-2 ${fullWidth ? '' : 'p-2.5 w-[220px]'}`}>
        <div className="space-y-1">
          <label className="text-[10px] text-slate-500">Từ ngày</label>
          <div className="relative">
            <Calendar className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
            <input type="date" value={def.from}
              onChange={e => def.onChange(e.target.value, def.to)}
              className={`w-full pl-7 pr-2 border border-slate-200 rounded outline-none focus:border-blue-400 ${inputH}`} />
          </div>
        </div>
        <div className="space-y-1">
          <label className="text-[10px] text-slate-500">Đến ngày</label>
          <div className="relative">
            <Calendar className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
            <input type="date" value={def.to}
              onChange={e => def.onChange(def.from, e.target.value)}
              className={`w-full pl-7 pr-2 border border-slate-200 rounded outline-none focus:border-blue-400 ${inputH}`} />
          </div>
        </div>
        <div className="flex items-center justify-between pt-0.5">
          <button type="button" className="text-xs text-blue-600 hover:text-blue-800"
            onClick={() => def.onChange(todayVN(), todayVN())}>Hôm nay</button>
          <button type="button" className="text-xs text-red-400 hover:text-red-600"
            onClick={() => { def.onChange('', ''); onClose() }}>Xóa</button>
        </div>
      </div>
    )
  }

  // multi | single
  return def.type === 'single'
    ? <SingleList def={def} onClose={onClose} fullWidth={fullWidth} />
    : <MultiList def={def} onClose={onClose} fullWidth={fullWidth} />
}

function SingleList({ def, onClose, fullWidth = false }: { def: Extract<FilterDef, { type: 'single' }>; onClose: () => void; fullWidth?: boolean }) {
  const [search, setSearch] = useState('')
  const server = def.serverSearch ?? false
  // Danh mục lớn: báo từ khóa lên cha sau 250ms để cha gọi API (không bắn mỗi phím 1 request)
  const onSearchChange = def.onSearchChange
  useEffect(() => {
    if (!server || !onSearchChange) return
    const t = setTimeout(() => onSearchChange(search), 250)
    return () => clearTimeout(t)
  }, [search, server, onSearchChange])
  const baseOpts = optsOf(def)
  const visible = search && !server
    ? baseOpts.filter(o => o.label.toLowerCase().includes(search.toLowerCase()))
    : baseOpts
  const shell = fullWidth ? 'w-full max-h-72 border rounded-md' : 'shadow-lg min-w-[190px] max-h-64'
  const row   = fullWidth ? 'py-2.5 text-sm' : 'py-1.5 text-[11px]'
  return (
    <div className={`bg-white border rounded-md flex flex-col ${shell}`}>
      <div className="p-1.5 border-b shrink-0">
        <input autoFocus={!fullWidth && typeof window !== 'undefined' && !window.matchMedia('(pointer: coarse)').matches} className={`w-full border border-slate-200 rounded px-2 outline-none focus:border-blue-400 ${fullWidth ? 'h-10 text-sm' : 'py-1 text-xs'}`}
          placeholder="Tìm…" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      <div className="overflow-y-auto flex-1">
        {/* serverSearch chỉ ẩn dòng "Tất cả" khi đang có giá trị chọn — vẫn cần một đường XÓA giá trị */}
        {(!server || def.value !== '') && (
          <label onClick={() => { def.onChange(''); onClose() }}
            className={`flex items-center gap-2 px-3 hover:bg-slate-50 cursor-pointer border-b border-slate-100 ${row}`}>
            <Cbx checked={def.value === ''} />
            <span className={`text-slate-500 font-medium ${fullWidth ? 'text-sm' : 'text-[11px]'}`}>
              {server ? 'Bỏ chọn' : def.allLabel ?? 'Tất cả'}
            </span>
          </label>
        )}
        {def.loading ? (
          <div className="px-3 py-2 text-xs text-slate-400 text-center">Đang tìm…</div>
        ) : visible.length === 0 ? (
          <div className="px-3 py-2 text-xs text-slate-400 text-center">{server && !search ? 'Gõ để tìm…' : 'Không tìm thấy'}</div>
        ) : visible.map(o => (
          <label key={o.value} onClick={() => { def.onChange(o.value); onClose() }}
            className={`flex items-center gap-2 px-3 hover:bg-slate-50 cursor-pointer ${row}`}>
            <Cbx checked={def.value === o.value} />
            <span className={`text-slate-700 ${fullWidth ? 'text-sm' : 'text-[11px]'}`}>{o.label}</span>
          </label>
        ))}
      </div>
    </div>
  )
}

function MultiList({ def, onClose, fullWidth = false }: { def: Extract<FilterDef, { type: 'multi' }>; onClose: () => void; fullWidth?: boolean }) {
  const [search, setSearch] = useState('')
  const searchable = def.searchable ?? true
  const server = def.serverSearch ?? false
  // Danh mục lớn: báo từ khóa lên cha sau 250ms để cha gọi API (không bắn mỗi phím 1 request)
  const onSearchChange = def.onSearchChange
  useEffect(() => {
    if (!server || !onSearchChange) return
    const t = setTimeout(() => onSearchChange(search), 250)
    return () => clearTimeout(t)
  }, [search, server, onSearchChange])
  const baseOpts = optsOf(def)
  const visible = searchable && search && !server
    ? baseOpts.filter(o => o.label.toLowerCase().includes(search.toLowerCase()))
    : baseOpts
  const allSelected  = visible.length > 0 && visible.every(o => def.selected.includes(o.value))
  const someSelected = !allSelected && visible.some(o => def.selected.includes(o.value))
  const shell = fullWidth ? 'w-full max-h-72 border rounded-md' : 'shadow-lg min-w-[190px] max-h-64'
  const row   = fullWidth ? 'py-2.5 text-sm' : 'py-1.5 text-[11px]'
  function toggleAll() {
    if (allSelected) {
      const vis = new Set(visible.map(o => o.value))
      def.onChange(def.selected.filter(v => !vis.has(v)))
    } else {
      def.onChange([...def.selected, ...visible.map(o => o.value).filter(v => !def.selected.includes(v))])
    }
  }
  function toggle(v: string) {
    def.onChange(def.selected.includes(v) ? def.selected.filter(x => x !== v) : [...def.selected, v])
  }

  return (
    <div className={`bg-white border rounded-md flex flex-col ${shell}`}>
      {searchable && (
        <div className="p-1.5 border-b shrink-0">
          <input autoFocus={!fullWidth && typeof window !== 'undefined' && !window.matchMedia('(pointer: coarse)').matches} className={`w-full border border-slate-200 rounded px-2 outline-none focus:border-blue-400 ${fullWidth ? 'h-10 text-sm' : 'py-1 text-xs'}`}
            placeholder="Tìm…" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
      )}
      <div className="overflow-y-auto flex-1">
        {!server && (
          <label onClick={toggleAll} className={`flex items-center gap-2 px-3 hover:bg-slate-50 cursor-pointer border-b border-slate-100 ${row}`}>
            <Cbx checked={allSelected} indeterminate={someSelected} />
            <span className={`text-slate-500 font-medium ${fullWidth ? 'text-sm' : 'text-[11px]'}`}>Tất cả</span>
          </label>
        )}
        {def.loading ? (
          <div className="px-3 py-2 text-xs text-slate-400 text-center">Đang tìm…</div>
        ) : visible.length === 0 ? (
          <div className="px-3 py-2 text-xs text-slate-400 text-center">{server && !search ? 'Gõ để tìm…' : 'Không tìm thấy'}</div>
        ) : visible.map(o => (
          <label key={o.value} onClick={() => toggle(o.value)} className={`flex items-center gap-2 px-3 hover:bg-slate-50 cursor-pointer ${row}`}>
            <Cbx checked={def.selected.includes(o.value)} />
            <span className={`text-slate-700 ${fullWidth ? 'text-sm' : 'text-[11px]'}`}>{o.label}</span>
          </label>
        ))}
      </div>
      {def.selected.length > 0 && (
        <div className="border-t shrink-0">
          <button type="button" className={`w-full px-3 text-red-500 hover:bg-red-50 text-left ${fullWidth ? 'py-2.5 text-xs font-medium' : 'py-1.5 text-[10px]'}`}
            onClick={() => { def.onChange([]); onClose() }}>Xóa lọc</button>
        </div>
      )}
    </div>
  )
}

// Thuần hiển thị — toggle do hàng (label) xử lý để click cả text lẫn ô vuông đều ăn
function Cbx({ checked, indeterminate }: { checked: boolean; indeterminate?: boolean }) {
  return (
    <div
      className={`w-3.5 h-3.5 border rounded shrink-0 flex items-center justify-center transition-colors
        ${checked || indeterminate ? 'bg-blue-600 border-blue-600' : 'border-slate-300 bg-white'}`}>
      {checked && <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} />}
      {!checked && indeterminate && <Minus className="h-2.5 w-2.5 text-white" strokeWidth={3} />}
    </div>
  )
}
