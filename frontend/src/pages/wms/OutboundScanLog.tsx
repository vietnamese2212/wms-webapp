import { useState, useMemo, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { saveWorkbook } from '@/utils/saveExcel'
import { exportErrorMessage } from '@/api/fetchAllPages'
import { sanitizeRows } from '@/utils/excelSafe'
import {
  ClipboardList, ChevronLeft, ChevronRight, AlertTriangle, Download,
} from 'lucide-react'
import { SearchInput } from '@/components/shared/SearchInput'
import { PagerNav, ListFooter } from '@/components/shared/ListPager'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { TableSkeleton } from '@/components/shared/TableSkeleton'
import { EmptyState } from '@/components/shared/EmptyState'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SavedViews } from '@/components/shared/SavedViews'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { useColumnResize } from '@/components/shared/useColumnResize'
import {
  useOutboundScanLog, useOutboundScanLogFacets, useWarehouses, useMaterials, useMaterialsByIds,
  fetchScanLogExport, useScanLogSearch, usePctBands,
} from '@/api/hooks'
import { computePctDate, resolveShelfLife } from '@/utils/shelfLife'
import { scanRotationOf, rotationReasonLabel } from '@/utils/rotation'
import { pctDateCls } from '@/utils/pctDateBands'
import type { ScanLogParams } from '@/api/hooks'
import { qtyLabel, qtyEntryDecimal, qtyUnitLabel } from '@/utils/qtyUnits'
import { useScopedWhTypes } from '@/hooks/useUserScope'
import { useIsNccAt } from '@/hooks/useWhTypeMeta'
import { temSegLabels } from '@/utils/cargoCategory'
import { parseCodeFields } from '@/components/shared/palletLabel'
import { formatDate, formatTimestampDate, formatTimestampTime, utcMs } from '@/utils/formatters'
import { useWmsFilterStore, type ScanLogFilters } from '@/stores/wmsFilterStore'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'

const TODAY = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

const EXPORT_MAX = 50_000  // chặn export nếu vượt — yêu cầu lọc hẹp lại (tránh treo trình duyệt)

// Cột bảng — thứ tự PHẢI khớp các <TableCell> mỗi dòng (33 cột). Cột 0 (Ngày xuất) sticky-left.
const SCANLOG_COLS: { id: string; label: string; align?: 'right' }[] = [
  { id: 'delivery_date', label: 'Ngày xuất' },
  { id: 'warehouse',     label: 'Kho' },
  { id: 'category',      label: 'Loại hàng' },
  { id: 'group_code',    label: 'Số xe' },
  { id: 'distributor',   label: 'NPP' },
  { id: 'delivery_code', label: 'Số DO' },
  { id: 'pallet_code',   label: 'Mã pallet' },
  { id: 'material_code', label: 'Mã hàng' },
  { id: 'material_name', label: 'Tên hàng' },
  { id: 'cartons',       label: 'Thùng', align: 'right' },
  { id: 'nsx',           label: 'NSX' },
  { id: 'hsd',           label: 'HSD' },
  { id: 'best_date',     label: 'Date nên lấy' },
  { id: 'rotation',      label: 'Thứ tự lấy' },
  { id: 'pct',           label: '% Date', align: 'right' },
  { id: 'location',      label: 'Vị trí' },
  { id: 'machine',       label: 'Máy' },
  { id: 'cycle',         label: 'Chu kỳ' },
  { id: 'nmsx',          label: 'NMSX' },
  { id: 'import_date',   label: 'Ngày nhập' },
  { id: 'header_text',   label: 'Ghi chú' },
  { id: 'scanner',       label: 'Người quét' },
  { id: 'scanned_at',    label: 'TG quét' },
  { id: 'loose_at',      label: 'TG check NL' },
  { id: 'loose_by',      label: 'Người check NL' },
  { id: 'license_plate', label: 'Biển số' },
  { id: 'container',     label: 'Số cont' },
  { id: 'forklift',      label: 'Lái xe nâng' },
  { id: 'loader',        label: 'Bốc xếp' },
  { id: 'assigned_at',   label: 'TG giao đơn' },
  { id: 'started_at',    label: 'TG bắt đầu' },
  { id: 'last_scan',     label: 'TG quét xong' },
  { id: 'completed_at',  label: 'TG hoàn thành' },
]
const SCANLOG_COL_DEFAULTS = [
  72, 72, 70, 90, 110, 80, 100, 70, 130, 50, 58, 58, 58, 96, 52, 70, 50, 52, 48, 58, 110, 80,
  120, 120, 90, 80, 90, 90, 80, 120, 120, 120, 120,
]

// ─── Helpers ──────────────────────────────────────────────────

// %Date TẠI THỜI ĐIỂM QUÉT — dùng computePctDate CHUNG (utils/shelfLife) với nowMs = lúc quét.
// Trước 13/08 trang này tự tính bằng m.shelf_life_days nên bỏ qua HSD tường minh tem V2 +
// shelf-life theo LÔ/NCC → ra số KHÁC trang Tồn kho (audit hardcode 13/08). RPC 20260813g trả
// đủ nguyên liệu thô (entry_shelf_life_days / expiry_date / ncc_id / overrides).
type PctRow = {
  production_date: string | null; scanned_at: string; shelf_life_days: number | null
  entry_shelf_life_days?: number | null; expiry_date?: string | null; ncc_id?: string | null
  supplier_shelf_life_overrides?: { transport_company_id: string; shelf_life_days: number }[] | null
}
function rowPctAtScan(row: PctRow): number | null {
  const scanMs = utcMs(row.scanned_at)   // scanned_at / production_date: timestamp không offset ⇒ đọc như UTC (C45)
  if (isNaN(scanMs)) return null
  return computePctDate(
    { production_date: row.production_date, expiry_date: row.expiry_date, shelf_life_days: row.entry_shelf_life_days, ncc_id: row.ncc_id },
    { shelf_life_days: row.shelf_life_days, supplier_shelf_life_overrides: row.supplier_shelf_life_overrides },
    scanMs,
  )
}
// HSD hiển thị: tem V2 mang HSD tường minh; tem V1 suy NSX + shelf-life hiệu lực (lô → NCC → mặc định)
function rowExpiry(row: PctRow): string | null {
  if (row.expiry_date) return row.expiry_date
  if (!row.production_date) return null
  const prodMs = utcMs(row.production_date)
  const shelf = resolveShelfLife(row.entry_shelf_life_days,
    { shelf_life_days: row.shelf_life_days, supplier_shelf_life_overrides: row.supplier_shelf_life_overrides }, row.ncc_id)
  if (isNaN(prodMs) || shelf <= 0) return null
  return new Date(prodMs + shelf * 86_400_000)
    .toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
}

function FmtTs({ ts }: { ts: string | null }) {
  if (!ts) return <span className="text-slate-300">—</span>
  return (
    <span className="tabular-nums whitespace-nowrap">
      {formatTimestampDate(ts, true)} {formatTimestampTime(ts)}
    </span>
  )
}

// Build query params (comma-join arrays) từ state filter
function buildParams(f: ScanLogFilters): ScanLogParams {
  return {
    from_date:         f.from_date || undefined,
    to_date:           f.to_date   || undefined,
    warehouse_ids:     f.warehouses.length > 0 ? f.warehouses.join(',') : undefined,
    material_category: f.material_category || undefined,
    group_code:        f.group_code    || undefined,
    distributor:       f.distributor   || undefined,
    delivery_code:     f.delivery_code || undefined,
    pallet_code:       f.pallet_code   || undefined,
    material:          f.materials.length > 0 ? f.materials.join(',') : undefined,
    machine_codes:     f.machines.length > 0  ? f.machines.join(',')  : undefined,
    cycles:            f.cycles.length > 0    ? f.cycles.join(',')    : undefined,
    scanner_name:      f.scanner_name  || undefined,
    nmsx:              f.nmsx.length > 0      ? f.nmsx.join(',')      : undefined,
    rotation:          f.rotation      || undefined,
  }
}

// ─── Page ──────────────────────────────────────────────────────

export default function OutboundScanLog() {
  const navigate = useNavigate()
  const pctBands = usePctBands()
  const [page, setPage]                 = useState(1)
  const [pageSize, setPageSize]         = useState(500)
  const [exporting, setExporting]       = useState(false)
  const [exportError, setExportError]   = useState('')
  const { widths: colW, startResize, totalWidth } = useColumnResize('scanlog_col_widths', SCANLOG_COL_DEFAULTS)

  const user = useAuthStore(s => s.user)
  const perms = (user?.module_permissions as ModulePermissions | null) ?? null
  const filters    = useWmsFilterStore(s => s.scanLog)
  const setScanLog = useWmsFilterStore(s => s.setScanLog)

  const { data: warehousesData } = useWarehouses()
  const { data: whTypesData    } = useScopedWhTypes()
  const warehouses  = (warehousesData as { id: string; name: string; nmsx_code?: string | null }[] | undefined) ?? []
  const categories  = (whTypesData ?? []).map(t => t.value)

  const { data: facets } = useOutboundScanLogFacets(filters.material_category || undefined, filters.from_date || undefined, filters.to_date || undefined)
  // Loại hàng đang lọc là hàng NCC (RM01…) ⇒ cột Chu kỳ = Lot, cột Máy = mã NCC trên tem (17/11 — temSegLabels)
  const isNccAtLog = useIsNccAt()
  const logNcc = !!filters.material_category && isNccAtLog(filters.warehouses.length === 1 ? filters.warehouses[0] : null, filters.material_category)
  const logSeg = temSegLabels(logNcc)
  const seg4Of = (r: { machine_code?: string | null; pallet_code?: string | null }) =>
    r.machine_code ?? (logNcc ? (parseCodeFields(r.pallet_code ?? '').machine || null) : null)
  // Filter Mã hàng: TÌM TRÊN SERVER (50 dòng) — trước đây chọn Loại kho là kéo về toàn bộ
  // mã hàng của loại đó chỉ để dựng options.
  const [matTerm, setMatTerm] = useState('')
  const { data: materialsData, isFetching: matFetching } = useMaterials(
    { category: filters.material_category, search: matTerm || undefined, limit: 50 },
    !!filters.material_category,
  )
  const materials = materialsData ?? []
  // Nhãn cho mã ĐANG CHỌN — options tìm-trên-server không chứa nó khi từ khóa đổi / mở lại app.
  const { data: pickedMats = [] } = useMaterialsByIds(filters.materials)

  // Kho mặc định cho user theo phạm vi (non-NATIONAL) — chỉ set 1 lần khi trống
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (filters.warehouses.length === 0 && user?.warehouse_scope !== 'NATIONAL' && user?.warehouse_ids?.length) {
      setScanLog({ warehouses: user.warehouse_ids })
    }
  }, [user?.warehouse_id]) // eslint-disable-line

  const warehouseOpts = useMemo(() => {
    const allowed = user?.warehouse_scope !== 'NATIONAL' && user?.warehouse_ids?.length
      ? new Set(user.warehouse_ids)
      : null
    return warehouses
      .filter(w => !allowed || allowed.has(w.id))
      .map(w => ({ value: w.id, label: w.name }))
  }, [warehouses, user?.warehouse_ids, user?.warehouse_scope]) // eslint-disable-line

  const categoryOpts = useMemo(() =>
    (categories as string[]).map(c => ({ value: c, label: c }))
  , [categories])
  const matLabel = (m: { id: string; material_code: string; short_name?: string | null }) =>
    ({ value: m.id, label: `${m.material_code}${m.short_name ? ' – ' + m.short_name : ''}` })
  const materialOpts   = useMemo(() => materials.map(matLabel), [materials])
  const pickedMatOpts  = useMemo(() => pickedMats.map(matLabel), [pickedMats])
  // Danh sách cắt theo khoảng ngày đang xem ⇒ ghim cả giá trị ĐANG CHỌN, đổi ngày không làm mất ô đã tick
  const machineOpts   = useMemo(() => [...new Set([...(facets?.machines ?? []), ...filters.machines])].map(m => ({ value: m, label: m })), [facets, filters.machines])
  const cycleOpts     = useMemo(() => [...new Set([...(facets?.cycles ?? []), ...filters.cycles])].map(c => ({ value: c, label: c })), [facets, filters.cycles])
  // NMSX = nmsx_code các kho tổng (B/D…) + O (gia công ngoài). Dedup theo value.
  const nmsxOpts      = useMemo(() => {
    const out: { value: string; label: string }[] = []
    const seen = new Set<string>()
    for (const w of warehouses) {
      const code = (w.nmsx_code ?? '').trim()
      if (code && !seen.has(code)) { seen.add(code); out.push({ value: code, label: `${code} — ${w.name}` }) }
    }
    if (!seen.has('O')) out.push({ value: 'O', label: 'O — Gia công ngoài' })
    return out
  }, [warehouses])

  // ─── Filter chip bar (đồng nhất Manhattan FilterBar) ───
  const filterDefs: FilterDef[] = [
    { key: 'date',         label: 'Ngày',        type: 'daterange', from: filters.from_date, to: filters.to_date,
      onChange: (from, to) => setScanLog({ from_date: from, to_date: to }) },
    { key: 'warehouse',    label: 'Kho',         type: 'multi', options: warehouseOpts, selected: filters.warehouses, searchable: true,
      onChange: v => setScanLog({ warehouses: v }) },
    { key: 'category',     label: 'Loại hàng',   type: 'single', options: categoryOpts, value: filters.material_category, allLabel: 'Tất cả loại',
      onChange: v => setScanLog({ material_category: v, materials: [], machines: [], cycles: [] }) },
    { key: 'material',     label: 'Mã / Tên hàng', type: 'multi', options: materialOpts, selected: filters.materials, searchable: true,
      serverSearch: true, onSearchChange: setMatTerm, loading: matFetching, selectedOpts: pickedMatOpts,
      onChange: v => setScanLog({ materials: v }) },
    { key: 'machine',      label: 'Máy',         type: 'multi', options: machineOpts, selected: filters.machines, searchable: machineOpts.length > 6,
      onChange: v => setScanLog({ machines: v }) },
    { key: 'cycle',        label: 'Chu kỳ',      type: 'multi', options: cycleOpts, selected: filters.cycles, searchable: false,
      onChange: v => setScanLog({ cycles: v }) },
    { key: 'nmsx',         label: 'NMSX',        type: 'multi', options: nmsxOpts, selected: filters.nmsx, searchable: false,
      onChange: v => setScanLog({ nmsx: v }) },
    { key: 'group_code',   label: 'Số xe',       type: 'text', value: filters.group_code, placeholder: 'Số xe…',
      onChange: v => setScanLog({ group_code: v }) },
    { key: 'distributor',  label: 'NPP',         type: 'text', value: filters.distributor, placeholder: 'NPP…',
      onChange: v => setScanLog({ distributor: v }) },
    { key: 'delivery_code', label: 'Số DO',      type: 'text', value: filters.delivery_code, placeholder: 'Số DO…',
      onChange: v => setScanLog({ delivery_code: v }) },
    { key: 'pallet_code',  label: 'Mã pallet',   type: 'text', value: filters.pallet_code, placeholder: 'Mã pallet…',
      onChange: v => setScanLog({ pallet_code: v }) },
    { key: 'scanner_name', label: 'Người quét',  type: 'text', value: filters.scanner_name, placeholder: 'Người quét…',
      onChange: v => setScanLog({ scanner_name: v }) },
    { key: 'rotation',     label: 'Thứ tự lấy',  type: 'single', value: filters.rotation, allLabel: 'Tất cả',
      options: [{ value: 'BAD', label: 'Lấy SAI thứ tự' }, { value: 'OK', label: 'Lấy đúng thứ tự' }],
      onChange: v => setScanLog({ rotation: v }) },
  ]

  // SavedViews — snapshot literal (assignable Record) để lưu/khớp
  const viewSnapshot = {
    from_date: filters.from_date, to_date: filters.to_date, warehouses: filters.warehouses,
    material_category: filters.material_category, group_code: filters.group_code,
    distributor: filters.distributor, delivery_code: filters.delivery_code, pallet_code: filters.pallet_code,
    materials: filters.materials, machines: filters.machines, cycles: filters.cycles, scanner_name: filters.scanner_name,
    nmsx: filters.nmsx, rotation: filters.rotation,
  }
  const savedViews = useSavedViewsStore(s => s.views['scanlog'] ?? [])
  const activeViewId = useMemo(() =>
    savedViews.find(v => JSON.stringify({ ...v.filters, rotation: v.filters.rotation ?? '' }) === JSON.stringify(viewSnapshot))?.id ?? null
  , [savedViews, viewSnapshot])

  const canFetch = filters.warehouses.length > 0 && !!filters.material_category

  // SEARCH TỔNG (bypass Kho/Loại kho — BE cắt scope user): debounce 500ms rồi mới gọi server
  const [debouncedQ, setDebouncedQ] = useState(filters.search)
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(filters.search), 500)
    return () => clearTimeout(t)
  }, [filters.search])
  const searchMode = debouncedQ.trim().length >= 2

  const params: ScanLogParams = useMemo(() => ({ ...buildParams(filters), page, limit: pageSize }), [filters, page, pageSize])
  const { data: listData, isLoading: listLoading, isError: listError } = useOutboundScanLog(params, canFetch && !searchMode)
  const { data: searchData, isLoading: searchLoading, isError: searchError } = useScanLogSearch(debouncedQ, page, pageSize, searchMode)
  const data      = searchMode ? searchData : listData
  const isLoading = searchMode ? searchLoading : listLoading
  const isError   = searchMode ? searchError : listError
  const rows       = data?.rows  ?? []
  const total      = data?.total ?? 0
  // Chỉ luồng lọc mới có số tuân thủ (search tổng dùng RPC khác) — thiếu thì ô band hiện '—'
  const rotViol     = (searchMode ? 0 : listData?.rotation_violations) ?? 0
  const rotMeasured = (searchMode ? 0 : listData?.rotation_measured)   ?? 0
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const isBlocked = !searchMode && canFetch && !isLoading && total > 200_000

  // Đổi filter / từ khóa search → về trang 1
  const paramsKey = JSON.stringify(buildParams(filters)) + '|' + debouncedQ
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setPage(1) }, [paramsKey])

  function applyView(f: Record<string, unknown>) {
    setScanLog({ rotation: '', ...(f as Partial<ScanLogFilters>) })   // bộ lọc lưu trước 15/12 không có "Thứ tự lấy"
  }

  async function handleExport() {
    setExportError('')
    // Đang TÌM (≥ 2 ký tự) ⇒ file = đúng kết quả tìm trên màn (trước 20/11 xuất cả bộ lọc, còn trần lại đọc số dòng của kết quả tìm)
    if (!searchMode && !canFetch) { setExportError('Chọn Kho và Loại hàng trước khi xuất'); return }
    if (total === 0) { setExportError('Không có dữ liệu để xuất'); return }
    if (total > EXPORT_MAX) { setExportError(`Quá nhiều dòng (${total.toLocaleString('vi-VN')}). Hãy lọc hẹp lại rồi xuất.`); return }
    setExporting(true)
    try {
      const all = await fetchScanLogExport(buildParams(filters), searchMode ? debouncedQ : undefined, EXPORT_MAX)
      const fmtTs = (ts: string | null) => ts ? `${formatTimestampDate(ts, true)} ${formatTimestampTime(ts)}` : ''
      const sheet = all.map(row => {
        const expiry = rowExpiry(row)
        const pct    = rowPctAtScan(row)
        const rowRot = scanRotationOf(row)
        return {
          'Ngày xuất': row.delivery_date ? formatDate(row.delivery_date) : '',
          'Kho': row.warehouse_name ?? '', 'Loại hàng': row.material_category ?? '',
          'Số xe': row.group_code ?? '', 'NPP': row.distributor_name ?? '', 'Số DO': row.delivery_code ?? '',
          'Mã pallet': row.pallet_code ?? '', 'Mã hàng': row.material_code ?? row.material_code_raw ?? '',
          'Tên hàng': row.material_name ?? '', 'ĐVT': qtyUnitLabel(row), 'Thùng': qtyEntryDecimal(row.cartons_scanned, row),
          'NSX': row.production_date ? formatDate(row.production_date) : '',
          'HSD': expiry ? formatDate(expiry) : '',
          'Date nên lấy': rowRot.bestDate ? formatDate(rowRot.bestDate) : '',
          'Thứ tự lấy': row.rotation_violation == null ? '' : (rowRot.bad ? 'SAI' : 'Đúng'),
          'Lý do lấy khác thứ tự': row.rotation_override_reason ? rotationReasonLabel(row.rotation_override_reason) : '',
          '% Date': pct ?? '', 'Vị trí': row.location_code ?? '', [logSeg.machine]: seg4Of(row) ?? '',
          [logSeg.cycle]: row.cycle ?? '', 'NMSX': row.nmsx ?? '',
          'Ngày nhập': row.import_date ? formatTimestampDate(row.import_date, true) : '',
          'Ghi chú': row.header_text ?? '', 'Người quét': row.scanner_name ?? '',
          'TG quét': fmtTs(row.scanned_at),
          'TG check NL': row.is_loose_picking ? fmtTs(row.loose_confirmed_at) : '',
          'Người check NL': row.is_loose_picking ? (row.loose_confirmed_by_name ?? '') : '',
          'Biển số': row.license_plate ?? '', 'Số cont': row.container_number ?? '',
          'Lái xe nâng': row.forklift_driver_names ?? '', 'Bốc xếp': row.loader_name ?? '',
          'TG giao đơn': fmtTs(row.assigned_at), 'TG bắt đầu': fmtTs(row.started_at),
          'TG quét xong': fmtTs(row.last_scanned_at), 'TG hoàn thành': fmtTs(row.completed_at),
        }
      })
      const ws = XLSX.utils.json_to_sheet(sanitizeRows(sheet))
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, 'Lịch sử quét')
      saveWorkbook(wb, `lich_su_quet_${searchMode ? 'tra_cuu' : filters.material_category}_${TODAY()}.xlsx`)
    } catch (e) {
      setExportError(exportErrorMessage(e))
    } finally {
      setExporting(false)
    }
  }

  const activeCount = filterDefs.filter(d =>
    d.type === 'multi' ? d.selected.length > 0
    : d.type === 'single' ? d.value !== ''
    : d.type === 'daterange' ? (!!d.from || !!d.to)
    : d.type === 'text' ? d.value.trim() !== ''
    : false
  ).length

  return (
    <div className="flex flex-col h-full sm:p-3">
     <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
      {/* Header */}
      <div className="border-b bg-white px-3 py-1.5 shrink-0 space-y-1 sm:py-2 sm:space-y-2 sm:rounded-t-xl">
        {/* Row 1: Title + actions */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-semibold text-slate-700 flex items-center gap-1.5 shrink-0">
            <ClipboardList className="h-4 w-4 text-slate-500" />
            Lịch sử quét xuất kho
          </span>
          {/* SEARCH TỔNG (đồng bộ Xuất/Nhập): tra QR pallet/thùng, NPP, tên/mã hàng… — bỏ qua bắt buộc chọn Kho/Loại kho */}
          <SearchInput value={filters.search} onChange={v => setScanLog({ search: v })}
            placeholder="Truy cứu QR pallet / tem thùng, NPP, tên hàng, mã hàng, DO, số xe…" className="flex-1 min-w-[140px]" />
          <FilterSheetButton defs={filterDefs} className="sm:hidden" />
          {/* Mobile: SavedViews + action GOM 1 hàng (PDA); desktop sm:contents → như cũ */}
          <div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">
          <SavedViews
            module="scanlog"
            currentFilters={viewSnapshot}
            onApply={applyView}
            activeId={activeViewId}
          />
          {/* Cụm action toolbar (chuẩn ActionCluster) — quét QR truy cứu dùng nút QR CÓ SẴN trong ô search (SearchInput) */}
          <ActionCluster className="shrink-0" mobileInline items={[
            // Xuất file = mang dữ liệu ra ngoài → cần quyền RIÊNG scanlog.export (không đi ké 'view')
            ...(can(perms, 'scanlog', 'export') ? [{
              key: 'export', icon: Download, label: 'Xuất Excel', tip: 'Xuất Excel kết quả đang lọc',
              mobileHidden: true, disabled: !canFetch && !searchMode, busy: exporting,
              onClick: () => { void handleExport() },
            } satisfies ActionItem] : []),
          ]} />
          </div>
        </div>

        {/* Row 2: FilterBar (chip) */}
        <FilterBar defs={filterDefs} />

        {exportError && <p className="text-[11px] text-red-500 font-medium">{exportError}</p>}
      </div>

      {/* Summary band (Manhattan) */}
      <SummaryBand tiles={[
        { label: searchMode ? 'Kết quả tìm' : 'Bản ghi', value: (canFetch || searchMode) && !isLoading ? total.toLocaleString('vi-VN') : '—', accent: searchMode },
        { label: 'Loại hàng', value: searchMode ? 'Tất cả (truy cứu)' : (filters.material_category || '—') },
        { label: 'Bộ lọc', value: searchMode ? '—' : activeCount, accent: !searchMode && activeCount > 0 },
        // Tuân thủ luân chuyển — mẫu số là số lượt ĐO ĐƯỢC (dòng cũ / thiếu NSX-HSD không tính),
        // nên tỷ lệ không bị thổi lên bởi dữ liệu chưa từng được đo.
        { label: 'Đúng thứ tự', value: rotMeasured > 0 ? `${Math.round((1 - rotViol / rotMeasured) * 100)}% (${(rotMeasured - rotViol).toLocaleString('vi-VN')}/${rotMeasured.toLocaleString('vi-VN')})` : '—',
          accent: rotMeasured > 0 && rotViol > 0 },
        { label: 'Trang', value: `${page}/${totalPages}` },
      ]} />

      {/* Table area — single overflow-auto container for sticky header + horizontal scroll */}
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {!canFetch && !searchMode ? (
          <div className="p-8 text-center text-sm text-slate-400">
            Vui lòng chọn <span className="font-semibold text-slate-600">Kho</span> và{' '}
            <span className="font-semibold text-slate-600">Loại hàng</span> ở thanh lọc — hoặc gõ/quét vào ô{' '}
            <span className="font-semibold text-slate-600">truy cứu</span> để tìm ngay không cần chọn
          </div>
        ) : isLoading ? (
          <TableSkeleton cols={12} rows={12} />
        ) : isError ? (
          <div className="p-6 text-center text-sm text-red-500">Lỗi tải dữ liệu. Vui lòng thử lại.</div>
        ) : isBlocked ? (
          <div className="p-8 flex flex-col items-center gap-3 text-center">
            <AlertTriangle className="h-10 w-10 text-red-400" />
            <p className="text-sm font-semibold text-red-600">
              Kết quả quá lớn: {total.toLocaleString()} bản ghi
            </p>
            <p className="text-xs text-slate-500 max-w-sm">
              Vượt ngưỡng cho phép 200,000 bản ghi. Vui lòng thu hẹp khoảng thời gian hoặc thêm bộ lọc (Kho, Mã hàng, Máy, Chu kỳ…).
            </p>
          </div>
        ) : rows.length === 0 ? (
          <EmptyState title={searchMode ? `Không tìm thấy "${debouncedQ}" trong lịch sử quét` : 'Không có dữ liệu scan trong khoảng thời gian này'} />
        ) : (
          <Table className="table-fixed [&_td]:overflow-hidden [&_th]:overflow-hidden [&_th]:border-r [&_th]:border-slate-200 [&_td]:border-r [&_td]:border-slate-100" style={{ width: totalWidth, minWidth: '100%' }}>
            <colgroup>
              {colW.map((w, i) => <col key={i} style={{ width: w }} />)}
            </colgroup>
            <TableHeader>
              <TableRow>
                {SCANLOG_COLS.map((c, i) => (
                  <TableHead key={c.id}
                    className={`text-[10px] font-medium text-slate-500 py-1.5 px-2 whitespace-nowrap ${c.align === 'right' ? 'text-right' : ''} ${i === 0 ? 'sticky left-0 z-20 bg-slate-50' : ''}`}>
                    {c.id === 'cycle' ? logSeg.cycle : c.id === 'machine' ? logSeg.machine : c.label}
                    {i > 0 && (
                      <span
                        onPointerDown={e => startResize(i, e)}
                        onClick={e => e.stopPropagation()}
                        className="absolute top-0 right-0 z-30 h-full w-1.5 cursor-col-resize touch-none hover:bg-sky-400/70"
                        title="Kéo để chỉnh độ rộng cột"
                      />
                    )}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(row => {
                const expiryDate = rowExpiry(row)
                const pct        = rowPctAtScan(row)
                const rotOf      = scanRotationOf(row)   // dòng mới đọc cột rotation_*, dòng cũ suy theo luật cũ
                // Kết quả SEARCH TỔNG: click dòng → mở thẳng đơn xuất (RPC search trả gdo_id/item_id)
                const openable = searchMode && !!row.gdo_id
                return (
                  <TableRow key={row.id}
                    className={openable ? 'cursor-pointer hover:bg-sky-50' : ''}
                    title={openable ? 'Bấm để mở đơn xuất' : undefined}
                    onClick={() => { if (openable) navigate(row.item_id ? `/wms/outbound/${row.gdo_id}/items/${row.item_id}` : `/wms/outbound/${row.gdo_id}`) }}>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap sticky left-0 z-10 bg-white">
                      {row.delivery_date ? formatDate(row.delivery_date) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.warehouse_name}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.material_category ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] font-mono font-semibold whitespace-nowrap">{row.group_code}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.distributor_name ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] font-mono whitespace-nowrap">{row.delivery_code ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] font-mono font-semibold whitespace-nowrap">{row.pallet_code}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] font-mono whitespace-nowrap">
                      {row.material_code ?? row.material_code_raw ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.material_name ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] font-semibold tabular-nums text-right whitespace-nowrap">
                      {qtyLabel(row.cartons_scanned, row)}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">
                      {row.production_date ? formatDate(row.production_date) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">
                      {expiryDate ? formatDate(expiryDate) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">
                      {rotOf.bestDate ? formatDate(rotOf.bestDate) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">
                      {row.rotation_violation == null ? <span className="text-slate-300">—</span>
                        : rotOf.bad
                          ? <span className="text-red-600 font-semibold" title={row.rotation_override_reason ? `Đã duyệt: ${rotationReasonLabel(row.rotation_override_reason)}` : undefined}>
                              ⚠ Sai{row.rotation_override_reason ? ` · ${rotationReasonLabel(row.rotation_override_reason)}` : ''}
                            </span>
                          : <span className="text-green-600">Đúng</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] text-right whitespace-nowrap">
                      {pct !== null
                        ? <span className={`${pctDateCls(pct, pctBands)} font-semibold`}>{pct}%</span>
                        : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] font-mono whitespace-nowrap">{row.location_code ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{seg4Of(row) ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.cycle ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] font-mono font-semibold whitespace-nowrap">{row.nmsx ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">
                      {row.import_date ? formatTimestampDate(row.import_date, true) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">
                      {row.header_text ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.scanner_name ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap"><FmtTs ts={row.scanned_at} /></TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">
                      {row.is_loose_picking ? <FmtTs ts={row.loose_confirmed_at} /> : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">
                      {row.is_loose_picking ? (row.loose_confirmed_by_name ?? <span className="text-slate-300">—</span>) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.license_plate ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] font-mono whitespace-nowrap">{row.container_number ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.forklift_driver_names ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{row.loader_name ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap"><FmtTs ts={row.assigned_at} /></TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap"><FmtTs ts={row.started_at} /></TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap"><FmtTs ts={row.last_scanned_at} /></TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap"><FmtTs ts={row.completed_at} /></TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
        {!isBlocked && <PagerNav page={page} totalPages={totalPages} onPage={setPage} />}
      </div>

      {/* Phân trang — chuẩn dùng chung mọi list page (PagerNav trong vùng cuộn, ListFooter dính đáy) */}
      {(canFetch || searchMode) && !isLoading && !isBlocked ? (
        <ListFooter page={page} pageSize={pageSize} total={total} unit="bản ghi"
          onPageSize={n => { setPageSize(n); setPage(1) }} />
      ) : (
        <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-3 py-1 text-[11px] text-slate-500 sm:rounded-b-xl">
          Chọn Kho và Loại hàng để xem dữ liệu
        </div>
      )}
     </div>
    </div>
  )
}
