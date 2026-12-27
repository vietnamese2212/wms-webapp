// NHẬP KHO › TAB "NHẬP UPLOAD" (27/12) — danh sách lô nạp từ Excel. Mỗi dòng một lô = một phiếu xuất của kho gửi; bấm dòng để mở lô (chia pallet, tạo tem, in, nhập kho).
// Tổng và lọc tính ở máy chủ trên toàn bộ bộ lọc (RPC inbound_upload_page).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Upload, AlignJustify, Rows3 } from 'lucide-react'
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
import { UploadExcelDialog } from '@/components/shared/UploadExcelDialog'
import { toast } from '@/components/ui/use-toast'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useScopedWarehouses, useScopedWhTypes } from '@/hooks/useUserScope'
import { useWhTypeMetaMap } from '@/hooks/useWhTypeMeta'
import { useTransportCompanies, useWarehouses } from '@/api/hooks'
import { useInboundUploads, useUploadInboundFile, type UploadBatchRow } from '@/api/inboundUploads'
import { PRINT_STATUS, printBadge, uploadRowKey, UPLOAD_STATUS } from '@/utils/inboundUpload'
import { downloadInboundUploadTemplate } from '@/utils/inboundUploadTemplate'
import { rowText } from '@/lib/rowStatus'
import { formatDate, formatTimestampDate, formatTimestampTime } from '@/utils/formatters'

const TD = 'px-2 py-1 text-[11px] whitespace-nowrap'
const NUM = `${TD} text-right tabular-nums`
// Trạng thái và tiến độ đứng ngay sau Mã lô: điện thoại 390 px thấy được mà không phải kéo ngang
const COLS: RtColDef[] = [
  { id: 'code', label: 'Mã lô', w: 150 }, { id: 'st', label: 'Trạng thái', w: 152 }, { id: 'got', label: 'Đã nhập', w: 72, align: 'right' }, { id: 'pr', label: 'Đã in', w: 64, align: 'right' },
  { id: 'issue', label: 'Phiếu xuất', w: 150 }, { id: 'day', label: 'Ngày nhập', w: 84 }, { id: 'src', label: 'Kho xuất', w: 130 }, { id: 'wh', label: 'Kho nhận', w: 130 },
  { id: 'ncc', label: 'NCC', w: 180 }, { id: 'mat', label: 'Số mã', w: 56, align: 'right' },
  { id: 'rc', label: 'Phiếu nhập', w: 150 }, { id: 'by', label: 'Người nạp', w: 170 }, { id: 'file', label: 'File', w: 170 },
]
type Wh = { id: string; code?: string | null; name: string }
const nf = (n: number | undefined) => (n ?? 0).toLocaleString('vi-VN')
const none = <span className="text-slate-300">—</span>

export default function InboundUploads({ tabs }: { tabs: ReactNode }) {
  const navigate = useNavigate()
  const f = useWmsFilterStore(s => s.inboundUploads)
  const setF = useWmsFilterStore(s => s.setInboundUploads)
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const canUpload = can(perms, 'inbound', 'upload')
  const { data: scoped = [] } = useScopedWarehouses(true)
  const warehouses = scoped as Wh[]
  const { data: allWh = [] } = useWarehouses(true)
  const { data: whTypes = [] } = useScopedWhTypes()
  const { data: nccs = [] } = useTransportCompanies(true, 'NCC')
  const meta = useWhTypeMetaMap()
  const search = useDebouncedValue(f.search.trim(), 300)
  const [upOpen, setUpOpen] = useState(false)
  const upload = useUploadInboundFile()

  const page = f.page || 1, pageSize = f.pageSize || 50
  const q = useInboundUploads({
    search: search || undefined, date_from: f.dateFrom || undefined, date_to: f.dateTo || undefined, statuses: f.statuses.join(',') || undefined, prints: f.prints.join(',') || undefined,
    warehouse_ids: f.warehouseId || undefined, source_ids: f.sourceId || undefined, categories: f.category || undefined, ncc_ids: f.nccIds.join(',') || undefined, page, page_size: pageSize,
  })
  const d = q.data, rows = d?.rows ?? [], total = d?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  useEffect(() => { if (!q.isLoading && total > 0 && page > totalPages) setF({ page: totalPages }) }, [q.isLoading, total, page, totalPages, setF])

  const whOpts = (a: Wh[]) => a.map(w => ({ value: w.id, label: w.name }))
  const defs: FilterDef[] = [
    { key: 'date', label: 'Ngày nhập', type: 'daterange', from: f.dateFrom, to: f.dateTo, onChange: (a, b) => setF({ dateFrom: a, dateTo: b, page: 1 }), pinned: true },
    { key: 'st', label: 'Trạng thái', type: 'multi', searchable: false, options: Object.entries(UPLOAD_STATUS).map(([value, s]) => ({ value, label: s.label })), selected: f.statuses, onChange: v => setF({ statuses: v, page: 1 }), pinned: true },
    { key: 'pr', label: 'In tem', type: 'multi', searchable: false, options: Object.entries(PRINT_STATUS).map(([value, s]) => ({ value, label: s.label })), selected: f.prints, onChange: v => setF({ prints: v, page: 1 }), pinned: true },
    { key: 'wh', label: 'Kho nhận', type: 'single', options: whOpts(warehouses), value: f.warehouseId, allLabel: 'Tất cả kho', onChange: v => setF({ warehouseId: v, page: 1 }) },
    { key: 'src', label: 'Kho xuất', type: 'single', options: whOpts(allWh as Wh[]), value: f.sourceId, allLabel: 'Tất cả kho', onChange: v => setF({ sourceId: v, page: 1 }) },
    { key: 'cat', label: 'Loại kho', type: 'single', options: whTypes.map(t => ({ value: t.value, label: t.value })), value: f.category, allLabel: 'Tất cả loại', onChange: v => setF({ category: v, page: 1 }) },
    { key: 'ncc', label: 'NCC', type: 'multi', searchable: true, options: nccs.map(c => ({ value: c.id, label: c.name })), selected: f.nccIds, onChange: v => setF({ nccIds: v, page: 1 }) },
  ]
  const snapshot = { search: f.search, dateFrom: f.dateFrom, dateTo: f.dateTo, statuses: f.statuses, prints: f.prints, warehouseId: f.warehouseId, sourceId: f.sourceId, category: f.category, nccIds: f.nccIds }
  const views = useSavedViewsStore(s => s.views['inbound_uploads'] ?? [])
  const activeView = views.find(v => JSON.stringify(v.filters) === JSON.stringify(snapshot))?.id ?? null
  const [dense, setDense] = useState(() => localStorage.getItem('inbound_uploads_density') !== 'comfortable')
  const toggleDensity = () => setDense(v => { localStorage.setItem('inbound_uploads_density', v ? 'comfortable' : 'compact'); return !v })

  // Kho cho file mẫu: kho đang lọc, không thì kho duy nhất được giao ⇒ mẫu có sẵn ô chọn Vị trí nhập của đúng kho đó
  const tplWh = warehouses.find(w => w.id === f.warehouseId) ?? (warehouses.length === 1 ? warehouses[0] : undefined)
  const tplCat = useMemo(() => {
    const ncc = whTypes.map(t => t.value).filter(v => meta.get(v)?.is_ncc_goods)
    // ví dụ trong mẫu cần mã có hạn dùng (file ghi NSX + lot) ⇒ ưu tiên loại hàng NCC bắt buộc hạn dùng, tức nguyên liệu
    return f.category && ncc.includes(f.category) ? f.category : ncc.find(v => meta.get(v)?.requires_shelf_life) ?? ncc[0]
  }, [whTypes, meta, f.category])

  async function onUpload(file: File, preflight: boolean) {
    const r = await upload.mutateAsync({ file, preflight })
    const made = r.batches ?? []
    if (!preflight && made.length) {
      setUpOpen(false)
      if (made.length === 1) navigate(`/wms/inbound/upload/${made[0].id}`)
      else toast({ title: `Đã tạo ${made.length} lô nháp`, description: `${made.map(b => b.batch_code).join(', ')} — mở từng lô để xem chia pallet và tạo tem.` })
    }
    return r
  }
  const actions: ActionItem[] = canUpload ? [{ key: 'upload', icon: Upload, label: 'Nhập Excel', tip: 'Nạp file hàng đã nhập thực tế: app chia pallet, tạo tem và nhập kho không cần quét', primary: true, variant: 'default', mobileHidden: true, onClick: () => setUpOpen(true) }] : []

  return (
    <div className="flex flex-col h-full sm:p-3">
      {upOpen && (
        <UploadExcelDialog title="Nhập upload" hint="Một dòng sai là cả file không được ghi. Nạp xong app mở lô nháp: chưa có tem, chưa vào tồn kho."
          onClose={() => setUpOpen(false)} onUpload={onUpload}
          onDownloadTemplate={async () => { await downloadInboundUploadTemplate({ warehouse: tplWh, warehouses, sources: allWh as Wh[], nccs, category: tplCat }) }} />
      )}
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-1.5 space-y-1 sm:py-2 sm:space-y-1.5 shrink-0 sm:rounded-t-xl">
          <div className="flex items-center gap-2 flex-wrap xl:flex-nowrap">
            <span className="hidden sm:inline text-sm font-semibold text-slate-700 shrink-0">Nhập kho</span>
            {tabs}
            <SearchInput value={f.search} onChange={v => setF({ search: v, page: 1 })} placeholder="Tìm mã lô, phiếu xuất, mã hàng, tem…" className="flex-1 min-w-[96px] sm:min-w-[140px]" />
            <FilterSheetButton defs={defs} className="sm:hidden" />
            <div className="flex items-center gap-1.5 min-w-0 sm:contents">
              <SavedViews module="inbound_uploads" currentFilters={snapshot} activeId={activeView} onApply={v => setF({ prints: [], ...(v as Partial<typeof f>), page: 1 })} />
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
          { label: 'Lô', value: nf(total) },
          { label: 'Nháp', value: nf(d?.draft), accent: !!d?.draft, tip: 'Đã nạp file, chưa tạo tem' },
          { label: 'Đã tạo tem', value: nf(d?.labeled), tip: 'Có tem, chưa nhập pallet nào vào kho' },
          { label: 'Nhập một phần', value: nf(d?.partial) },
          { label: 'Đã nhập kho', value: nf(d?.done) },
          { label: 'Chưa in', value: nf(d?.print_none), accent: !!d?.print_none, tip: 'Lô đã tạo tem mà chưa in tem nào' },
          { label: 'In dở', value: nf(d?.print_part), accent: !!d?.print_part, tip: 'Lô mới in một phần tem' },
          { label: 'Pallet', value: nf(d?.pallets), tip: 'Không tính lô đã hủy và pallet Không nhập' },
          { label: 'Chờ nhập', value: nf(d?.waiting), accent: !!d?.waiting, tip: 'Pallet đã có tem nhưng chưa vào tồn kho' },
          ...(totalPages > 1 ? [{ label: 'Trang', value: `${page}/${totalPages}` }] : []),
        ]} />
        <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
          <ResizableTable storageKey="inbound_uploads_cols_v2" cols={COLS}>
            <TableBody>
              {q.isLoading && !rows.length && <TableEmptyRow colSpan={COLS.length}>Đang tải…</TableEmptyRow>}
              {!q.isLoading && !q.error && !rows.length && (
                <TableEmptyRow colSpan={COLS.length}>{canUpload ? 'Chưa có lô nào trong bộ lọc — bấm Nhập Excel để nạp file hàng đã nhập.' : 'Chưa có lô nào trong bộ lọc.'}</TableEmptyRow>
              )}
              {rows.map(r => <BatchRow key={r.id} r={r} dense={dense} onOpen={() => navigate(`/wms/inbound/upload/${r.id}`)} />)}
            </TableBody>
          </ResizableTable>
          <PagerNav page={page} totalPages={totalPages} onPage={p => setF({ page: p })} />
        </div>
        <ListFooter page={page} pageSize={pageSize} total={total} unit="lô" options={[50, 100, 200]} onPageSize={n => setF({ pageSize: n, page: 1 })} />
      </div>
    </div>
  )
}

function BatchRow({ r, dense, onOpen }: { r: UploadBatchRow; dense: boolean; onOpen: () => void }) {
  const st = UPLOAD_STATUS[r.status]
  const pb = printBadge(r.print_status, r.received)
  const live = r.pallets - r.skipped   // pallet phải nhập = trừ pallet đánh dấu Không nhập
  return (
    <TableRow className={`cursor-pointer ${rowText(uploadRowKey(r.status, r.print_status))} ${dense ? '' : '[&_td]:py-2.5 [&_td]:text-xs'}`} onClick={onOpen} data-testid="upload-row">
      <TableCell className={`${TD} sticky left-0 z-10 bg-white font-mono font-semibold`}>{r.batch_code}</TableCell>
      <TableCell className={TD}>
        <span className="inline-flex items-center gap-1">
          <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
          {pb && <StatusBadge tone={pb.tone} title={pb.title}>{pb.label}</StatusBadge>}
        </span>
      </TableCell>
      <TableCell className={NUM}>{r.status === 'DRAFT' ? <span title="Số pallet dự kiến">{r.missing_split ? <span className="text-amber-600">chưa chia</span> : `${r.plan_pallets} pl`}</span> : `${r.received}/${live}`}</TableCell>
      <TableCell className={NUM}>{r.print_status ? `${r.printed}/${live}` : none}</TableCell>
      <TableCell className={`${TD} truncate`} title={r.issue_no}>{r.issue_no}</TableCell>
      <TableCell className={`${TD} tabular-nums`}>{formatDate(r.import_date.slice(0, 10))}</TableCell>
      <TableCell className={`${TD} truncate`} title={r.source_warehouse?.name}>{r.source_warehouse?.name ?? none}</TableCell>
      <TableCell className={`${TD} truncate`} title={r.warehouse?.name}>{r.warehouse?.name ?? none}</TableCell>
      <TableCell className={`${TD} truncate`} title={(r.ncc_names ?? []).join(', ')}>{(r.ncc_names ?? []).join(', ') || none}</TableCell>
      <TableCell className={NUM}>{r.n_materials}</TableCell>
      <TableCell className={`${TD} font-mono`}>{r.receipt_code ?? none}</TableCell>
      <TableCell className={`${TD} truncate`} title={r.created_by_name ?? undefined}>{r.created_by_name ?? '—'} <span className="text-[10px] text-slate-400">{formatTimestampDate(r.created_at, true)} {formatTimestampTime(r.created_at).slice(0, 5)}</span></TableCell>
      <TableCell className={`${TD} truncate`} title={r.file_name ?? undefined}>{r.file_name ?? none}</TableCell>
    </TableRow>
  )
}
