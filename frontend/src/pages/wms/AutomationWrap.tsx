// AUTOMATION › TAB "MÁY QUẤN" (30/12) — mỗi chu kỳ ra được bao nhiêu pallet, bao nhiêu hàng, khỏi phải đi đếm.
// Hai cách xem cùng một bộ lọc: "Theo chu kỳ" (kho · NSX · mã · chu kỳ, mở ra từng máy) và "Từng pallet" (mỗi lượt quấn, tem đã tách thành từng cột).
// Máy chỉ ghi nhận điều camera thấy: không đụng tồn kho, phiếu nhập, sổ đóng gói.
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { AlignJustify, ChevronDown, ChevronRight, Download, Rows3, X } from 'lucide-react'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { ListFooter, PagerNav } from '@/components/shared/ListPager'
import { ListErrorBanner } from '@/components/shared/ListErrorBanner'
import { SearchInput } from '@/components/shared/SearchInput'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SavedViews } from '@/components/shared/SavedViews'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { toast } from '@/components/ui/use-toast'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useScopedWarehouses } from '@/hooks/useUserScope'
import { exportErrorMessage } from '@/api/fetchAllPages'
import { fetchAllWrap, useAutomationWrap, type WrapCycleRow, type WrapMat, type WrapPassRow } from '@/api/automationWrap'
import { WRAP_ROW_RESULT, wrapCycleSheets, wrapPassSheet, wrapPassTem } from '@/utils/automationWrap'
import { wrapSpan } from '@/utils/wrapCam'
import { rowText } from '@/lib/rowStatus'
import { qtyLabel } from '@/utils/qtyUnits'
import { formatDate, formatTimestampDate, formatTimestampTime, utcMs } from '@/utils/formatters'

const TD = 'px-2 py-1 text-[11px] whitespace-nowrap'
const NUM = `${TD} text-right tabular-nums`
const FIRST = 'sticky left-0 z-10 bg-white'
const CYCLE_COLS: RtColDef[] = [
  { id: 'cyc', label: 'Chu kỳ', w: 78 }, { id: 'mat', label: 'Mã hàng', w: 84 }, { id: 'pl', label: 'Pallet', w: 58, align: 'right' }, { id: 'qty', label: 'Số hàng', w: 112, align: 'right' },
  { id: 'name', label: 'Tên hàng', w: 190 }, { id: 'nsx', label: 'NSX', w: 90 }, { id: 'range', label: 'Số pallet đã thấy', w: 170 }, { id: 'miss', label: 'Nhảy số', w: 74, align: 'right' }, { id: 'uns', label: 'Chưa rõ tem', w: 96, align: 'right' },
  { id: 'a', label: 'Pallet đầu', w: 114 }, { id: 'b', label: 'Pallet cuối', w: 114 }, { id: 'wh', label: 'Kho', w: 140 },
]
const PASS_COLS: RtColDef[] = [
  { id: 'at', label: 'Giờ vào', w: 126 }, { id: 'res', label: 'Kết quả', w: 104 }, { id: 'mat', label: 'Mã hàng', w: 84 }, { id: 'cyc', label: 'Chu kỳ', w: 58 }, { id: 'mc', label: 'Máy', w: 46 }, { id: 'no', label: 'Số pallet', w: 78, align: 'right' },
  { id: 'nsx', label: 'NSX', w: 90 }, { id: 'name', label: 'Tên hàng', w: 190 }, { id: 'exp', label: 'HSD', w: 90 }, { id: 'lot', label: 'Lô', w: 80 }, { id: 'nm', label: 'NMSX', w: 52 },
  { id: 'tem', label: 'Mã tem', w: 220 }, { id: 'more', label: 'Tem khác trên pallet', w: 220 }, { id: 'n', label: 'Lần đọc', w: 72, align: 'right' }, { id: 'prev', label: 'Lần trước qua máy', w: 128 },
  { id: 'dur', label: 'Trên bàn', w: 104 }, { id: 'note', label: 'Ghi chú', w: 170 }, { id: 'wh', label: 'Kho', w: 140 },
]
const VIEWS = [{ key: 'cycles', label: 'Theo chu kỳ' }, { key: 'passes', label: 'Từng pallet' }] as const
const nf = (n: number | undefined) => (n ?? 0).toLocaleString('vi-VN')
const none = <span className="text-slate-300">—</span>
const at = (iso: string) => `${formatTimestampDate(iso, true)} ${formatTimestampTime(iso, false)}`
const todayVN = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

export default function AutomationWrap({ tabs }: { tabs: ReactNode }) {
  const f = useWmsFilterStore(s => s.automationWrap)
  const setF = useWmsFilterStore(s => s.setAutomationWrap)
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const { data: scoped = [] } = useScopedWarehouses(true)
  const warehouses = scoped as { id: string; name: string }[]
  const search = useDebouncedValue(f.search.trim(), 300)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState(false)

  const isPass = f.view === 'passes', drill = isPass ? f.drill : null
  const params = {
    view: f.view, from: f.dateFrom || undefined, to: f.dateTo || undefined, search: search || undefined, machines: f.machines.join(',') || undefined,
    nsx_from: (drill?.nsx ?? f.nsxFrom) || undefined, nsx_to: (drill?.nsx ?? f.nsxTo) || undefined, warehouse_ids: (drill?.warehouse_id ?? f.warehouseId) || undefined,
    materials: (drill ? drill.mat : f.materials.join(',')) || undefined, cycles: (drill ? drill.cyc : f.cycles.join(',')) || undefined, results: (isPass && f.results.join(',')) || undefined,
  }
  const page = f.page || 1, pageSize = f.pageSize || 100
  const q = useAutomationWrap({ ...params, page, limit: pageSize })
  const d = q.data, ready = d?.view === f.view, total = ready ? d.total : 0, mats = d?.materials ?? {}      // đổi cách xem: dữ liệu cũ còn giữ là của cách xem kia
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  useEffect(() => { if (ready && !q.isPlaceholderData && total > 0 && page > totalPages) setF({ page: totalPages }) }, [ready, q.isPlaceholderData, total, page, totalPages, setF])

  // Giá trị đang lọc luôn có trong danh sách chọn, kể cả khi khoảng ngày mới không còn nó
  const opts = (have: { value: string; label: string }[], picked: string[]) => [...have, ...picked.filter(v => !have.some(o => o.value === v)).map(v => ({ value: v, label: v }))]
  const fc = d?.facets
  const defs: FilterDef[] = [
    { key: 'date', label: 'Ngày qua máy', type: 'daterange', from: f.dateFrom, to: f.dateTo, onChange: (a, b) => setF({ dateFrom: a, dateTo: b, page: 1 }), pinned: true },
    { key: 'nsx', label: 'NSX', type: 'daterange', from: f.nsxFrom, to: f.nsxTo, onChange: (a, b) => setF({ nsxFrom: a, nsxTo: b, drill: null, page: 1 }), pinned: true },
    { key: 'mat', label: 'Mã hàng', type: 'multi', searchable: true, options: opts((fc?.materials ?? []).map(m => ({ value: m.code, label: m.name ? `${m.code} · ${m.name}` : m.code })), f.materials), selected: f.materials, onChange: v => setF({ materials: v, drill: null, page: 1 }), pinned: true },
    { key: 'cyc', label: 'Chu kỳ', type: 'multi', searchable: true, options: opts((fc?.cycles ?? []).map(c => ({ value: c, label: c })), f.cycles), selected: f.cycles, onChange: v => setF({ cycles: v, drill: null, page: 1 }), pinned: true },
    { key: 'mc', label: 'Máy', type: 'multi', searchable: false, options: opts((fc?.machines ?? []).map(c => ({ value: c, label: c })), f.machines), selected: f.machines, onChange: v => setF({ machines: v, page: 1 }), pinned: true },
    ...(isPass ? [{ key: 'res', label: 'Kết quả', type: 'multi', searchable: false, options: Object.entries(WRAP_ROW_RESULT).map(([value, r]) => ({ value, label: r.label })), selected: f.results, onChange: (v: string[]) => setF({ results: v, page: 1 }), pinned: true } satisfies FilterDef] : []),
    { key: 'wh', label: 'Kho', type: 'single', options: warehouses.map(w => ({ value: w.id, label: w.name })), value: f.warehouseId, allLabel: 'Tất cả kho', onChange: v => setF({ warehouseId: v, drill: null, page: 1 }) },
  ]
  const snapshot = { view: f.view, search: f.search, dateFrom: f.dateFrom, dateTo: f.dateTo, nsxFrom: f.nsxFrom, nsxTo: f.nsxTo, materials: f.materials, cycles: f.cycles, machines: f.machines, results: f.results, warehouseId: f.warehouseId }
  const views = useSavedViewsStore(s => s.views['automation_wrap'] ?? [])
  const activeView = views.find(v => JSON.stringify(v.filters) === JSON.stringify(snapshot))?.id ?? null
  const [dense, setDense] = useState(() => localStorage.getItem('automation_wrap_density') !== 'comfortable')
  const toggleDensity = () => setDense(v => { localStorage.setItem('automation_wrap_density', v ? 'comfortable' : 'compact'); return !v })

  async function exportExcel() {
    setExporting(true)
    try {
      const [{ saveWorkbook }, XLSX, { sanitizeRows }] = await Promise.all([import('@/utils/saveExcel'), import('xlsx'), import('@/utils/excelSafe')])
      const wb = XLSX.utils.book_new()
      const add = (name: string, rows: Record<string, string | number>[]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeRows(rows)), name)
      if (isPass) { const r = await fetchAllWrap<WrapPassRow>(params); add('Tung pallet', wrapPassSheet(r.rows, r.materials)) }
      else { const r = await fetchAllWrap<WrapCycleRow>(params), s = wrapCycleSheets(r.rows, r.materials); add('Theo chu ky', s.cycles); add('Tung may', s.machines) }
      await saveWorkbook(wb, `may-quan-${isPass ? 'tung-pallet' : 'theo-chu-ky'}-${todayVN()}`)
    } catch (e) {
      toast({ variant: 'destructive', title: 'Không xuất được Excel', description: exportErrorMessage(e) })
    } finally { setExporting(false) }
  }
  const actions: ActionItem[] = can(perms, 'automation', 'export') ? [{ key: 'export', icon: Download, label: 'Xuất Excel', tip: 'Xuất mọi dòng của bộ lọc đang đặt', mobileHidden: true, disabled: exporting || !total, onClick: () => { void exportExcel() } }] : []
  const flip = (k: string) => setOpen(o => { const n = new Set(o); if (!n.delete(k)) n.add(k); return n })
  const whName = warehouses.length > 1 ? warehouses.find(w => w.id === f.warehouseId)?.name : undefined   // bảng trống thường do ô Kho trên cùng đang ở kho không có máy quấn
  const cols = isPass ? PASS_COLS : CYCLE_COLS, rows = ready ? d.rows : []
  const drillText = drill && [drill.cyc && `Chu kỳ ${drill.cyc}`, mats[drill.mat]?.short_name ?? drill.mat, `NSX ${formatDate(drill.nsx)}`].filter(Boolean).join(' · ')

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-1.5 space-y-1 sm:py-2 sm:space-y-1.5 shrink-0 sm:rounded-t-xl">
          <div className="flex items-center gap-2 flex-wrap xl:flex-nowrap">
            <span className="hidden sm:inline text-sm font-semibold text-slate-700 shrink-0">Automation</span>
            <div className="flex w-full items-center gap-2 sm:contents">{tabs}
            <div className="flex flex-1 sm:flex-none rounded-lg border overflow-hidden shrink-0" data-testid="wrap-views">
              {VIEWS.map(v => (
                <button key={v.key} type="button" onClick={() => { if (f.view !== v.key) setF({ view: v.key, drill: null, page: 1 }) }} aria-pressed={f.view === v.key}
                  className={`flex-1 px-2.5 py-1.5 sm:py-1 text-xs whitespace-nowrap transition-colors ${f.view === v.key ? 'bg-primary text-white font-medium' : 'text-slate-600 hover:bg-slate-50'}`}>{v.label}</button>
              ))}
            </div></div>
            <SearchInput value={f.search} onChange={v => setF({ search: v, page: 1 })} placeholder={isPass ? 'Tìm mã hàng, tên hàng, mã tem…' : 'Tìm mã hàng, tên hàng…'} className="flex-1 min-w-[96px] sm:min-w-[140px]" />
            <FilterSheetButton defs={defs} className="sm:hidden" />
            <div className="flex items-center gap-1.5 min-w-0 sm:contents">
              <SavedViews module="automation_wrap" currentFilters={snapshot} activeId={activeView} onApply={v => setF({ ...(v as Partial<typeof f>), drill: null, page: 1 })} />
              <button type="button" onClick={toggleDensity} title={dense ? 'Đang: dày · bấm để thoáng' : 'Đang: thoáng · bấm để dày'}
                className="hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 transition-colors shrink-0">
                {dense ? <AlignJustify className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
              </button>
              <ActionCluster className="shrink-0" mobileInline items={actions} />
            </div>
          </div>
          <div className="hidden sm:flex"><FilterBar defs={defs} /></div>
          {drill && (
            <button type="button" onClick={() => setF({ view: 'cycles', drill: null, page: 1 })} title="Quay lại danh sách chu kỳ" data-testid="wrap-drill"
              className="inline-flex max-w-full items-center gap-1 rounded-full bg-sky-100 px-2.5 py-1 text-xs text-sky-800">
              <span className="truncate">{drillText}</span><X className="h-3.5 w-3.5 shrink-0" />
            </button>
          )}
        </div>
        <ListErrorBanner error={q.error} />
        <SummaryBand tiles={[
          { label: 'Chu kỳ', value: nf(d?.cycles) },
          { label: 'Pallet', value: nf(d?.pallets), tip: 'Số tem pallet khác nhau. Pallet quấn lại chỉ tính một lần; tem khác dính trên pallet không tính' },
          { label: 'Số hàng', value: d?.qty_text || '—', tip: `Số pallet × quy cách khai ở Mã hàng. Pallet lẻ vẫn tính như pallet đủ${d?.no_spec.length ? `. Chưa tính ${d.no_spec.join(', ')} vì chưa khai quy cách` : ''}` },
          { label: 'Nhảy số', value: nf(d?.missing), accent: !!d?.missing, tip: 'Số pallet nằm giữa số nhỏ nhất và lớn nhất đã thấy của từng máy mà camera chưa thấy: có thể chưa quấn, quấn ở máy khác, hoặc camera sót' },
          { label: 'Không có mã', value: nf(d?.none), danger: !!d?.none, tip: 'Lượt quấn mà camera không đọc được tem nào. Chưa tính vào số pallet của chu kỳ nào' },
          { label: 'Chưa rõ tem', value: nf(d?.unsure), accent: !!d?.unsure, tip: 'Pallet có tem nhưng máy chưa biết tem nào là của pallet, hoặc tem sai mẫu. Chưa tính vào số pallet' },
          { label: 'Không theo dõi', value: d?.blind_ms ? wrapSpan(d.blind_ms) : '—', danger: !!d?.blind_ms, tip: 'Tổng thời gian camera tắt hoặc mất hình; pallet quấn lúc đó không có trong bảng' },
          ...(totalPages > 1 ? [{ label: 'Trang', value: `${page}/${totalPages}` }] : []),
        ]} />
        <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
          <ResizableTable key={f.view} storageKey={`automation_wrap_${f.view}_cols`} cols={cols}>
            <TableBody>
              {(q.isLoading || (!!d && !ready)) && !rows.length && <TableEmptyRow colSpan={cols.length}>Đang tải…</TableEmptyRow>}
              {ready && !q.error && !rows.length && <TableEmptyRow colSpan={cols.length}>{`Chưa có ${isPass ? 'pallet' : 'chu kỳ'} nào ${whName ? `ở ${whName} ` : ''}trong bộ lọc.${whName ? ' Đổi ô Kho để xem kho khác.' : ''}`}</TableEmptyRow>}
              {isPass
                ? (rows as WrapPassRow[]).map(r => <PassLine key={r.id} r={r} mats={mats} dense={dense} />)
                : (rows as WrapCycleRow[]).map(r => {
                  const k = [r.warehouse_id, r.nsx, r.mat, r.cyc].join('|')
                  return <CycleLine key={k} r={r} mat={mats[r.mat]} dense={dense} open={open.has(k)} onToggle={() => flip(k)}
                    onPallets={() => setF({ view: 'passes', drill: { warehouse_id: r.warehouse_id, nsx: r.nsx, mat: r.mat, cyc: r.cyc }, results: [], page: 1 })} />
                })}
            </TableBody>
          </ResizableTable>
          <PagerNav page={page} totalPages={totalPages} onPage={p => setF({ page: p })} />
        </div>
        <ListFooter page={page} pageSize={pageSize} total={total} unit={isPass ? 'lượt' : 'chu kỳ'} options={[50, 100, 200, 500]} onPageSize={n => setF({ pageSize: n, page: 1 })} />
      </div>
    </div>
  )
}

const span = (m: { lo: number | null; hi: number | null }) => (m.lo == null ? '' : m.lo === m.hi ? String(m.lo) : `${m.lo}–${m.hi}`)
function CycleLine({ r, mat, dense, open, onToggle, onPallets }: { r: WrapCycleRow; mat?: WrapMat | null; dense: boolean; open: boolean; onToggle: () => void; onPallets: () => void }) {
  const pad = dense ? '' : '[&_td]:py-2.5 [&_td]:text-xs', ranges = r.machines.map(m => `${m.mc} ${span(m)}`.trim()).join(' · ')
  const qty = (pallets: number) => (r.per_pallet === null ? <span className="text-amber-600" title="Mã chưa khai quy cách pallet ở Mã hàng">chưa có quy cách</span> : qtyLabel(pallets * r.per_pallet, mat))
  return (
    <Fragment>
      <TableRow className={`cursor-pointer text-slate-700 hover:bg-slate-50 ${pad}`} onClick={onToggle} data-testid="wrap-cycle-row">
        <TableCell className={`${TD} ${FIRST} font-semibold`}><span className="inline-flex items-center gap-1">{open ? <ChevronDown className="h-3.5 w-3.5 text-slate-400" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-400" />}{r.cyc || '—'}</span></TableCell>
        <TableCell className={`${TD} font-mono`}>{r.mat}</TableCell>
        <TableCell className={NUM}><button type="button" className="font-semibold text-primary underline-offset-2 hover:underline" title="Xem từng pallet của chu kỳ này" onClick={e => { e.stopPropagation(); onPallets() }}>{nf(r.pallets)}</button></TableCell>
        <TableCell className={NUM}>{qty(r.pallets)}</TableCell>
        <TableCell className={`${TD} truncate`} title={mat?.short_name ?? undefined}>{mat?.short_name ?? <span className="text-amber-600">chưa có trong Mã hàng</span>}</TableCell>
        <TableCell className={`${TD} tabular-nums`}>{formatDate(r.nsx)}</TableCell>
        <TableCell className={`${TD} truncate tabular-nums`} title={ranges}>{ranges || none}</TableCell>
        <TableCell className={NUM}>{r.missing ? <span className="font-semibold text-amber-600">{nf(r.missing)}</span> : none}</TableCell>
        <TableCell className={NUM}>{r.unsure ? <span className="font-semibold text-amber-600">{nf(r.unsure)}</span> : none}</TableCell>
        <TableCell className={`${TD} tabular-nums`}>{at(r.first_at)}</TableCell>
        <TableCell className={`${TD} tabular-nums`}>{at(r.last_at)}</TableCell>
        <TableCell className={`${TD} truncate`} title={r.warehouse_name ?? undefined}>{r.warehouse_name ?? none}</TableCell>
      </TableRow>
      {open && r.machines.map(m => {
        const miss = (m.miss ?? []).join(', ') + (m.missing > (m.miss?.length ?? 0) ? '…' : '')
        return (
          <TableRow key={m.mc} className={`bg-slate-50 text-slate-600 hover:bg-slate-50 ${pad}`} data-testid="wrap-machine-row">
            <TableCell className={`${TD} sticky left-0 z-10 bg-slate-50 pl-7`}>{m.mc ? `Máy ${m.mc}` : 'Không ghi máy'}</TableCell>
            <TableCell className={TD} />
            <TableCell className={NUM}>{nf(m.pallets)}</TableCell>
            <TableCell className={NUM}>{qty(m.pallets)}</TableCell>
            <TableCell className={`${TD} truncate`} title={miss || undefined}>{m.missing ? <span className="text-amber-600">Chưa thấy số {miss}</span> : 'Đủ số liền nhau'}</TableCell>
            <TableCell className={TD} />
            <TableCell className={`${TD} tabular-nums`}>{span(m) || none}</TableCell>
            <TableCell className={NUM}>{m.missing ? nf(m.missing) : none}</TableCell>
            <TableCell className={NUM}>{m.unsure ? nf(m.unsure) : none}</TableCell>
            <TableCell className={`${TD} tabular-nums`}>{at(m.first_at)}</TableCell>
            <TableCell className={`${TD} tabular-nums`}>{at(m.last_at)}</TableCell>
            <TableCell className={TD} />
          </TableRow>
        )
      })}
    </Fragment>
  )
}

function PassLine({ r, mats, dense }: { r: WrapPassRow; mats: Record<string, WrapMat | null>; dense: boolean }) {
  const res = WRAP_ROW_RESULT[r.result], { own, shared, rest } = wrapPassTem(r.codes), more = rest.map(c => c.t).join(', ')
  const cell = (v: ReactNode) => v || none
  return (
    <TableRow className={`${rowText(r.result === 'gap' ? 'cancelled' : 'pending').replace('line-through', '')} ${dense ? '' : '[&_td]:py-2.5 [&_td]:text-xs'}`} data-testid="wrap-pass-row">
      <TableCell className={`${TD} ${FIRST} tabular-nums font-semibold`}>{formatTimestampDate(r.start_at, true)} {formatTimestampTime(r.start_at)}</TableCell>
      <TableCell className={TD}><StatusBadge tone={res.tone} title={res.tip}>{res.label}</StatusBadge></TableCell>
      <TableCell className={`${TD} font-mono`}>{cell(shared.mat)}</TableCell>
      <TableCell className={TD}>{cell(shared.cyc)}</TableCell>
      <TableCell className={TD}>{cell(shared.mc)}</TableCell>
      <TableCell className={NUM}>{cell(shared.seq)}</TableCell>
      <TableCell className={`${TD} tabular-nums`}>{cell(shared.nsx && formatDate(shared.nsx))}</TableCell>
      <TableCell className={`${TD} truncate`} title={(shared.mat && mats[shared.mat]?.short_name) || undefined}>{cell(shared.mat && mats[shared.mat]?.short_name)}</TableCell>
      <TableCell className={`${TD} tabular-nums`}>{cell(shared.exp && formatDate(shared.exp))}</TableCell>
      <TableCell className={TD}>{cell(shared.lot)}</TableCell>
      <TableCell className={TD}>{cell(shared.nm)}</TableCell>
      <TableCell className={`${TD} truncate font-mono`} title={own?.t}>{cell(own?.t ?? (rest.length > 1 ? <span className="font-sans text-amber-600">chưa rõ tem nào đúng</span> : null))}</TableCell>
      <TableCell className={`${TD} truncate font-mono`} title={more || undefined}>{cell(more)}</TableCell>
      <TableCell className={NUM}>{cell(own?.n)}</TableCell>
      <TableCell className={`${TD} tabular-nums`}>{cell(own?.prev && at(own.prev))}</TableCell>
      <TableCell className={`${TD} tabular-nums`}>{wrapSpan(utcMs(r.end_at) - utcMs(r.start_at))}</TableCell>
      <TableCell className={`${TD} truncate`} title={r.note ?? undefined}>{cell(r.note)}</TableCell>
      <TableCell className={`${TD} truncate`} title={r.warehouse_name ?? undefined}>{r.warehouse_name ?? none}</TableCell>
    </TableRow>
  )
}
