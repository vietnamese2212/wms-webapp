// AUTOMATION › TAB "XE NÂNG" (31/12) — camera trên giá càng thấy pallet được hạ ở ô nào. Pallet mới thì nhập, đã có tồn mà khác ô thì chuyển, đúng rồi thì thôi.
// "Cần xử lý" là các lượt máy chưa tự ghi được; "Tất cả lượt" là sổ đầy đủ để tra lại.
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlignJustify, Camera, Download, Rows3 } from 'lucide-react'
import { ListFooter, PagerNav } from '@/components/shared/ListPager'
import { ListErrorBanner } from '@/components/shared/ListErrorBanner'
import { SearchInput } from '@/components/shared/SearchInput'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SavedViews } from '@/components/shared/SavedViews'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { ForkTable } from '@/components/wms/ForkTable'
import { toast } from '@/components/ui/use-toast'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useScopedWarehouses } from '@/hooks/useUserScope'
import { exportErrorMessage } from '@/api/fetchAllPages'
import { fetchAllFork, useAutomationFork, type ForkVerdict } from '@/api/automationFork'
import { FORK_TODO, FORK_VERDICT, forkSheet } from '@/utils/automationFork'

const VIEWS = [{ key: 'todo', label: 'Cần xử lý' }, { key: 'all', label: 'Tất cả lượt' }] as const
const nf = (n: number | undefined) => (n ?? 0).toLocaleString('vi-VN')
const todayVN = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

export default function AutomationFork({ tabs }: { tabs: ReactNode }) {
  const f = useWmsFilterStore(s => s.automationFork)
  const setF = useWmsFilterStore(s => s.setAutomationFork)
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const { data: scoped = [] } = useScopedWarehouses(true)
  const warehouses = scoped as { id: string; name: string }[]
  const search = useDebouncedValue(f.search.trim(), 300)
  const [exporting, setExporting] = useState(false), go = useNavigate()

  const pool: ForkVerdict[] = f.view === 'todo' ? FORK_TODO : Object.keys(FORK_VERDICT) as ForkVerdict[], picked = f.verdicts.filter(v => pool.includes(v as ForkVerdict))
  const params = { from: f.dateFrom || undefined, to: f.dateTo || undefined, search: search || undefined, stations: f.stations.join(',') || undefined, warehouse_ids: f.warehouseId || undefined, verdicts: (picked.length ? picked : f.view === 'todo' ? FORK_TODO : []).join(',') || undefined }
  const page = f.page || 1, pageSize = f.pageSize || 100
  const q = useAutomationFork({ ...params, page, limit: pageSize })
  const d = q.data, total = d?.total ?? 0, totalPages = Math.max(1, Math.ceil(total / pageSize)), n = (...v: ForkVerdict[]) => v.reduce((s, k) => s + (d?.counts[k] ?? 0), 0)
  useEffect(() => { if (d && !q.isPlaceholderData && page > totalPages) setF({ page: totalPages }) }, [d, q.isPlaceholderData, page, totalPages, setF])

  const defs: FilterDef[] = [
    { key: 'date', label: 'Ngày', type: 'daterange', from: f.dateFrom, to: f.dateTo, onChange: (a, b) => setF({ dateFrom: a, dateTo: b, page: 1 }), pinned: true },
    { key: 'res', label: 'Kết luận', type: 'multi', searchable: false, options: pool.map(value => ({ value, label: FORK_VERDICT[value].label })), selected: picked, onChange: v => setF({ verdicts: v, page: 1 }), pinned: true },
    { key: 'st', label: 'Camera', type: 'multi', searchable: false, options: [...new Set([...(d?.stations ?? []), ...f.stations])].map(s => ({ value: s, label: s })), selected: f.stations, onChange: v => setF({ stations: v, page: 1 }), pinned: true },
    { key: 'wh', label: 'Kho', type: 'single', options: warehouses.map(w => ({ value: w.id, label: w.name })), value: f.warehouseId, allLabel: 'Tất cả kho', onChange: v => setF({ warehouseId: v, page: 1 }) },
  ]
  const snapshot = { view: f.view, search: f.search, dateFrom: f.dateFrom, dateTo: f.dateTo, verdicts: f.verdicts, stations: f.stations, warehouseId: f.warehouseId }
  const views = useSavedViewsStore(s => s.views['automation_fork'] ?? [])
  const activeView = views.find(v => JSON.stringify(v.filters) === JSON.stringify(snapshot))?.id ?? null
  const [dense, setDense] = useState(() => localStorage.getItem('automation_fork_density') !== 'comfortable')
  const toggleDensity = () => setDense(v => { localStorage.setItem('automation_fork_density', v ? 'comfortable' : 'compact'); return !v })

  async function exportExcel() {
    setExporting(true)
    try {
      const [{ saveWorkbook }, XLSX, { sanitizeRows }] = await Promise.all([import('@/utils/saveExcel'), import('xlsx'), import('@/utils/excelSafe')])
      const wb = XLSX.utils.book_new(), r = await fetchAllFork(params)
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeRows(forkSheet(r.rows, r.materials))), 'Xe nang')
      await saveWorkbook(wb, `camera-xe-nang-${todayVN()}`)
    } catch (e) { toast({ variant: 'destructive', title: 'Không xuất được Excel', description: exportErrorMessage(e) }) } finally { setExporting(false) }
  }
  const actions: ActionItem[] = [...(can(perms, 'automation', 'apply') ? [{ key: 'camera', icon: Camera, label: 'Mở camera', tip: 'Chạy camera xe nâng, dùng trên máy tính có cắm camera', mobileHidden: true, primary: true, variant: 'default' as const, onClick: () => go('/wms/multi-scan?tab=fork') }] : []), ...(can(perms, 'automation', 'export') ? [{ key: 'export', icon: Download, label: 'Xuất Excel', tip: 'Xuất mọi dòng của bộ lọc đang đặt', mobileHidden: true, disabled: exporting || !total, onClick: () => { void exportExcel() } }] : [])]
  const whName = warehouses.length > 1 ? warehouses.find(w => w.id === f.warehouseId)?.name : undefined

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-1.5 space-y-1 sm:py-2 sm:space-y-1.5 shrink-0 sm:rounded-t-xl">
          <div className="flex items-center gap-2 flex-wrap xl:flex-nowrap">
            <span className="hidden sm:inline text-sm font-semibold text-slate-700 shrink-0">Automation</span>
            <div className="flex w-full items-center gap-2 sm:contents">{tabs}
            <div className="flex flex-1 sm:flex-none rounded-lg border overflow-hidden shrink-0" data-testid="fork-views">
              {VIEWS.map(v => (
                <button key={v.key} type="button" onClick={() => { if (f.view !== v.key) setF({ view: v.key, verdicts: [], page: 1 }) }} aria-pressed={f.view === v.key}
                  className={`flex-1 px-2.5 py-1.5 sm:py-1 text-xs whitespace-nowrap transition-colors ${f.view === v.key ? 'bg-primary text-white font-medium' : 'text-slate-600 hover:bg-slate-50'}`}>{v.label}</button>
              ))}
            </div></div>
            <SearchInput value={f.search} onChange={v => setF({ search: v, page: 1 })} placeholder="Tìm mã tem, vị trí, tên hàng…" className="flex-1 min-w-[96px] sm:min-w-[140px]" />
            <FilterSheetButton defs={defs} className="sm:hidden" />
            <div className="flex items-center gap-1.5 min-w-0 sm:contents">
              <SavedViews module="automation_fork" currentFilters={snapshot} activeId={activeView} onApply={v => setF({ ...(v as Partial<typeof f>), page: 1 })} />
              <button type="button" onClick={toggleDensity} title={dense ? 'Đang: dày · bấm để thoáng' : 'Đang: thoáng · bấm để dày'}
                className="hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 transition-colors shrink-0">
                {dense ? <AlignJustify className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
              </button>
              <ActionCluster className="shrink-0" mobileInline items={actions} />
            </div>
          </div>
          <div className="hidden sm:flex"><FilterBar defs={defs} /></div>
        </div>
        <ListErrorBanner error={q.error} />
        <SummaryBand tiles={[
          { label: 'Cần xử lý', value: nf(n(...FORK_TODO)), accent: n(...FORK_TODO) > 0, tip: 'Các lượt máy chưa tự ghi được, chờ người bấm' },
          { label: 'Chưa nhập', value: nf(n('NEW')), tip: FORK_VERDICT.NEW.tip },
          { label: 'Khác vị trí', value: nf(n('MOVE')), tip: FORK_VERDICT.MOVE.tip },
          { label: 'Thiếu thông tin', value: nf(n('NOLOC', 'PICK', 'NOTEM', 'BADLOC', 'BADTEM', 'NOMAT')), tip: 'Camera chưa đọc rõ tem hoặc nhãn vị trí, hoặc mã không có trong danh mục' },
          { label: 'Đã nhập', value: nf(d?.received), tip: 'Pallet đã nhập kho từ camera xe nâng' },
          { label: 'Đã chuyển', value: nf(d?.moved), tip: 'Pallet đã chuyển vị trí từ camera xe nâng' },
          { label: 'Khớp', value: nf(n('SAME')), tip: FORK_VERDICT.SAME.tip },
          ...(totalPages > 1 ? [{ label: 'Trang', value: `${page}/${totalPages}` }] : []),
        ]} />
        <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
          <ForkTable wide rows={d?.rows ?? []} mats={d?.materials ?? {}} dense={dense} canApply={can(perms, 'automation', 'apply')} loading={q.isLoading}
            empty={q.error ? 'Chưa tải được' : `${f.view === 'todo' ? 'Không có lượt nào cần xử lý' : 'Chưa có lượt nào'}${whName ? ` ở ${whName}` : ''} trong bộ lọc.${whName ? ' Đổi ô Kho để xem kho khác.' : ''}`} />
          <PagerNav page={page} totalPages={totalPages} onPage={p => setF({ page: p })} />
        </div>
        <ListFooter page={page} pageSize={pageSize} total={total} unit="lượt" options={[50, 100, 200, 500]} onPageSize={x => setF({ pageSize: x, page: 1 })} />
      </div>
    </div>
  )
}
