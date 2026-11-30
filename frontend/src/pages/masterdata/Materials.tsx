import { useEffect, useMemo, useState } from 'react'
import { downloadTemplate } from '@/utils/excelTemplate'
import { Tag, Plus, Upload, Pencil, Trash2, X, Check, PlusCircle, QrCode, Rows3, AlignJustify, Boxes } from 'lucide-react'
import { FloatingActionBar, FLOATING_BTN, FLOATING_BTN_DANGER } from '@/components/shared/FloatingActionBar'
import { RowCheck } from '@/components/shared/RowCheck'
import { toast } from '@/components/ui/use-toast'
import { UploadExcelDialog } from '@/components/shared/UploadExcelDialog'
import { SearchInput } from '@/components/shared/SearchInput'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SavedViews } from '@/components/shared/SavedViews'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { PagerNav, ListFooter } from '@/components/shared/ListPager'
import { useColumnResize } from '@/components/shared/useColumnResize'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { WarehouseSingleSelect } from '@/components/shared/WarehouseSingleSelect'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { FormSheet } from '@/components/shared/FormSheet'
import { TableSkeleton } from '@/components/shared/TableSkeleton'
import { EmptyState } from '@/components/shared/EmptyState'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { formatTimestampDate, formatTimestampTime } from '@/utils/formatters'
import { getDecimalSep, sanitizeDecimalInput, parseDecimalInput, formatDecimalForInput } from '@/utils/decimalSep'
import {
  useMaterialsPaged, useMaterialsSummary, useWarehouses, useTransportCompanies,
  useCreateMaterial, useUpdateMaterial, useDeleteMaterial, useUploadMaterialsExcel,
  useSystemSettings, useUnits,
} from '@/api/hooks'
import { useAuthStore } from '@/stores/authStore'
import { useScopedWhTypes } from '@/hooks/useUserScope'
import { useWhTypeMetaMap } from '@/hooks/useWhTypeMeta'
import { needsShelfLife, needsPalletPerEa, whTypeBadgeCls, type WhTypeMetaMap } from '@/utils/cargoCategory'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { BtpRoutePicker, DichCodesBox, type DichDraft } from '@/components/wms/production/BtpRouteSettings'
import { useCreateDichCode } from '@/api/productionHooks'
import { InfoTip } from '@/components/shared/InfoTip'
import { useBtpRouteList, useTankRoutes, useSaveBtpRoutes } from '@/api/productionHooks'
import type { Material, WarehousePalletOverride, SupplierShelfLifeOverride } from '@/types'
import { unitLabel, measureUnitCodes, qtyPackHint } from '@/utils/qtyUnits'
import { palletQtyOnUnitChange } from '@/utils/palletCalc'

type WhRow = { id: string; code: string; name: string }

function CatBadge({ cat, metaMap }: { cat: string | null; metaMap?: WhTypeMetaMap }) {
  if (!cat) return <span className="text-slate-300">—</span>
  return <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-medium ${whTypeBadgeCls(cat, metaMap)}`}>{cat}</span>
}

// Khối lượng (kg) thường là float dẫn xuất nhiều chữ số thập phân (vd 0.001658333) → tràn cột hẹp.
// Làm tròn 3 số lẻ + cắt số 0 thừa cho gọn; giá trị gốc đầy đủ vẫn xem qua title khi hover.
function fmtWeight(n: number | null | undefined): string | null {
  if (n == null) return null
  return String(Math.round(n * 1000) / 1000)
}

// ── Detail field row ────────────────────────────────────────────────────────
function DRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-xs py-1 border-b border-slate-100 last:border-0">
      <span className="w-28 shrink-0 text-slate-400">{label}</span>
      <span className="font-medium text-slate-700 break-words min-w-0">{value ?? <span className="text-slate-300">—</span>}</span>
    </div>
  )
}

// ── Form state ───────────────────────────────────────────────────────────────
const EMPTY_FORM = {
  material_code: '',
  material_description: '',
  custom_short_name: '',
  category: '',
  product_type: '',
  cartons_per_pallet: '',
  units_per_carton: '',
  pallet_per_ea: '',
  base_unit: '',
  entry_unit: '',
  weight_kg: '',
  shelf_life_days: '',
  carton_length_mm: '',
  carton_width_mm: '',
  carton_height_mm: '',
  max_stack_layers: '',
  loose_stack_layers: '',
  old_code: '',
  batch_prefix: '',
  notes: '',
}

// Luật HSD / Pallet/EA bắt buộc đi theo CỜ per-Loại kho (LookupValue.meta, chỉnh trong tab Loại kho) —
// needsShelfLife / needsPalletPerEa import từ utils/cargoCategory, truyền metaMap của useWhTypeMetaMap().

// Mã hàng THIẾU dữ liệu bắt buộc → trả danh sách field thiếu (để tô đỏ + tooltip trong danh sách). Khớp luật form.
function missingRequiredFields(m: Material, metaMap: WhTypeMetaMap): string[] {
  const miss: string[] = []
  if (!m.category) miss.push('Loại hàng')
  if (!m.base_unit) miss.push('Base Unit')
  if (m.cartons_per_pallet == null || Number(m.cartons_per_pallet) <= 0) miss.push('Thùng/pallet')
  if (needsShelfLife(m.category, metaMap) && m.shelf_life_days == null) miss.push('HSD')
  if (needsPalletPerEa(m.category, metaMap) && m.pallet_per_ea == null) miss.push('Pallet/EA')
  return miss
}

// ── Main component ───────────────────────────────────────────────────────────
export default function Materials() {
  const user  = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const canEdit = can(perms, 'materials', 'edit')
  const canDel  = can(perms, 'materials', 'delete')

  // Cờ định dạng tem của ĐƠN VỊ — ĐV2 (tem `;`) mới cần Mã tắt (mã lô); ĐV1 ẩn ô này cho gọn.
  const { data: sysSettings = [] } = useSystemSettings()
  const isV2Format = (sysSettings.find(s => s.key === 'label_format')?.value as string) === 'semicolon'
  const decSep = getDecimalSep(sysSettings)   // dấu thập phân cho ô số lẻ (cờ hệ thống decimal_separator)
  const decHint = decSep === ',' ? '0,00005' : '0.00005'

  // Filters (persisted via wmsFilterStore)
  const { materials: mf, setMaterials } = useWmsFilterStore()
  const search       = mf.search
  const catFilter    = mf.catFilter
  const statusFilter = mf.statusFilter
  const qrFilter     = mf.qrFilter ?? []
  const dqFilter     = mf.dqFilter ?? []
  const dimsFilter   = mf.dimsFilter ?? []
  const flagsFilter  = mf.flagsFilter ?? []
  // Mọi filter đổi phải kèm page: 1 — đang đứng trang 5 mà lọc là ra trang trống
  const setSearch       = (v: string)   => setMaterials({ search: v, page: 1 })
  const setCatFilter    = (v: string[]) => setMaterials({ catFilter: v, page: 1 })
  const setStatusFilter = (v: string[]) => setMaterials({ statusFilter: v, page: 1 })
  const setQrFilter     = (v: string[]) => setMaterials({ qrFilter: v, page: 1 })
  const setDqFilter     = (v: string[]) => setMaterials({ dqFilter: v, page: 1 })
  const setDimsFilter   = (v: string[]) => setMaterials({ dimsFilter: v, page: 1 })
  const setFlagsFilter  = (v: string[]) => setMaterials({ flagsFilter: v, page: 1 })

  // Density
  const [dense, setDense] = useState(() => localStorage.getItem('materials_density') !== 'comfortable')
  function toggleDensity() {
    setDense(d => { localStorage.setItem('materials_density', d ? 'comfortable' : 'compact'); return !d })
  }

  // Detail sheet
  const [detailMat, setDetailMat] = useState<Material | null>(null)

  // Add/Edit dialog
  const [dialogMode, setDialogMode] = useState<'add' | 'edit' | null>(null)
  const [editing,    setEditing]    = useState<Material | null>(null)
  const [showUpload, setShowUpload] = useState(false)
  const [form,       setForm]       = useState(EMPTY_FORM)
  const [editActive,       setEditActive]       = useState(true)
  const [noQr,             setNoQr]             = useState(false)
  const [nonStock,         setNonStock]         = useState(false)   // mã phi hàng hóa (chiết khấu/dịch vụ) — chỉ cần Mã+Tên, loại khỏi mọi tác vụ kho
  const [palletCarrier,    setPalletCarrier]    = useState(false)
  // 29/11 QUY TRÌNH BỒN của mã bán thành phẩm (user: "khi setup thông tin mã hàng BTP ⇒ sẽ yêu cầu khai quy trình bồn của nó"):
  // mã MỚI bật cờ BTP phải chọn quy trình (một mặc định). 30/11: MÃ DỊCH là mã CON của mã BTP — tạo ngay trong mã BTP (khối "Mã dịch"),
  // mã dịch đi theo nhánh Dịch trong quy trình của mã cha nên không khai quy trình; mỗi mã khai "1 KG = ? L" (bồn tính lít).
  const [litersPerKg, setLitersPerKg] = useState('')
  const [dichRequired, setDichRequired] = useState(false)
  const [dichDrafts, setDichDrafts] = useState<DichDraft[]>([])   // mã dịch khai ngay lúc TẠO mã BTP — tạo sau khi mã cha lưu xong
  const createDich = useCreateDichCode()
  const [btpPicked, setBtpPicked] = useState<string[]>([])
  const [btpDef, setBtpDef] = useState('')
  const [semiFinished,     setSemiFinished]     = useState(false)   // BÁN THÀNH PHẨM — dịch trộn vào bồn; Sản xuất chỉ nhận mã này (C117)
  // Màu vẽ pallet trên sơ đồ xếp xe — mỗi DẠNG pallet 1 màu (user 26/08); rỗng = mặc định xanh Loscam
  const [palletColor,      setPalletColor]      = useState('')   // mã là PALLET mang hàng (Loscam) — loại khỏi đếm Pallet chuyến xuất (tránh double)
  const [stackOnTop,       setStackOnTop]       = useState(false)   // hàng nhẹ — được xếp trên mã hàng khác (xếp xe 3D)
  const [overrides,        setOverrides]        = useState<{ warehouse_id: string; cartons_per_pallet: string }[]>([])
  const [supplierOverrides,setSupplierOverrides] = useState<{ transport_company_id: string; shelf_life_days: string }[]>([])
  const [formError,        setFormError]        = useState('')

  // Delete
  const [deleteTarget, setDeleteTarget] = useState<Material | null>(null)
  const [deleting,     setDeleting]     = useState(false)

  // Multi-select
  const [selected,       setSelected]       = useState<Set<string>>(new Set())
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [bulkDeleting,   setBulkDeleting]   = useState(false)
  const [bulkQrOpen,     setBulkQrOpen]     = useState(false)
  const [bulkQrSaving,   setBulkQrSaving]   = useState(false)
  // Bulk sửa quy cách xếp xe (D×R×C + số lớp tối đa + hàng nhẹ) — ô trống = giữ nguyên
  const [bulkPackOpen,   setBulkPackOpen]   = useState(false)
  const [bulkPackSaving, setBulkPackSaving] = useState(false)
  const [bulkPack, setBulkPack] = useState({ l: '', w: '', h: '', layers: '', onTop: '' })   // onTop: ''=giữ nguyên · '1' · '0'

  // Data
  // PHÂN TRANG SERVER: trước đây kéo TOÀN BỘ danh mục (2.740 mã ≈ 2,5MB) rồi lọc + cắt trang ở máy.
  // Bộ lọc + tổng + 2 luật "Trùng tên"/"Thiếu thông tin" nay tính bằng SQL trên toàn bảng.
  const listParams = useMemo(() => ({
    search, categories: catFilter, status: statusFilter, qr: qrFilter, dq: dqFilter,
    dims: dimsFilter, flags: flagsFilter,
  }), [search, catFilter, statusFilter, qrFilter, dqFilter, dimsFilter, flagsFilter])
  const { data: pageData, isLoading } = useMaterialsPaged({ ...listParams, page: mf.page, page_size: mf.pageSize })
  const { data: matSummary } = useMaterialsSummary(listParams)
  const pageItems = useMemo(() => (pageData?.rows ?? []) as Material[], [pageData])
  const totalRows = pageData?.total ?? 0
  const { data: warehouseTypes = [] }    = useScopedWhTypes()
  const whTypeMeta = useWhTypeMetaMap()   // cờ hành vi per-Loại kho (HSD/Pallet-EA bắt buộc, màu badge)
  const { data: warehousesRaw = [] }     = useWarehouses(true)
  const { data: allCompanies = [] }      = useTransportCompanies(true)
  const warehouses = warehousesRaw as WhRow[]
  const nccList = allCompanies.filter(c => c.type === 'NCC')

  const whMap = useMemo(() =>
    Object.fromEntries(warehouses.map(w => [w.id, w])),
    [warehouses]
  )
  const categories = useMemo(() =>
    warehouseTypes.map(t => t.value).sort(),
    [warehouseTypes]
  )

  // Danh mục Đơn vị tính (Cài đặt WMS → tab Đơn vị tính). Base selector = role base/both; Entry = role entry/both.
  const { data: unitCatalog = [] } = useUnits()
  const unitOpt = (u: { value: string; meta?: { label?: string } | null }) => ({ value: u.value, label: u.meta?.label ? `${u.value} — ${u.meta.label}` : u.value })
  const baseUnitOpts  = useMemo(() => unitCatalog.filter(u => (u.meta?.role ?? 'both') !== 'entry').map(unitOpt), [unitCatalog])
  const entryUnitOpts = useMemo(() => unitCatalog.filter(u => (u.meta?.role ?? 'both') !== 'base').map(unitOpt),  [unitCatalog])
  // Số / pallet tính theo entry unit THẬT nếu có (thùng), không thì theo đơn vị gốc. Sửa mã mà thêm / bỏ thùng ⇒ nhắc trước app sẽ
  // tự đổi số (cùng hàm palletQtyOnUnitChange với server). 27/11: mã có đơn vị gốc là đơn vị đo (KG, L…) thì "Entry Unit" khai ở form
  // là QUY CÁCH GỢI Ý (1 bao = 20 kg) — server lưu vào pack_unit / pack_size, số lượng và số / pallet vẫn theo kg.
  // 28/11: đơn vị nào là đơn vị đo do cờ "Đơn vị đo" ở Cài đặt WMS → Đơn vị tính quyết định (cùng cờ server + DB đọc).
  const measureUnits = useMemo(() => measureUnitCodes(unitCatalog), [unitCatalog])
  const formPackHint = measureUnits.has(form.base_unit.trim().toUpperCase()) && !!form.entry_unit.trim()
  const formHasEntry = !!form.entry_unit.trim() && Number(form.units_per_carton) > 0 && !formPackHint
  const detailPalletUnit = detailMat
    ? unitLabel(detailMat.entry_unit && Number(detailMat.units_per_carton) > 0 ? detailMat.entry_unit : detailMat.base_unit)
    : ''
  const palletUnitCap = (() => {
    const code = formHasEntry ? form.entry_unit : form.base_unit
    const l = code.trim() ? unitLabel(code) : 'thùng'
    return l.charAt(0).toUpperCase() + l.slice(1)
  })()
  const palletUnitHint = useMemo(() => {
    if (!editing || String(form.cartons_per_pallet) !== String(editing.cartons_per_pallet ?? '')) return null   // mã mới / đã gõ số mới
    const c = palletQtyOnUnitChange(editing.cartons_per_pallet, editing, formHasEntry
      ? { entry_unit: form.entry_unit.trim() || null, units_per_carton: Number(form.units_per_carton) || null }
      : { entry_unit: null, units_per_carton: null })
    if (c.kind === 'same') return null
    const from = editing.entry_unit && Number(editing.units_per_carton) > 0 ? unitLabel(editing.entry_unit) : unitLabel(editing.base_unit)
    const to = formHasEntry ? unitLabel(form.entry_unit) : unitLabel(form.base_unit)
    return c.kind === 'converted'
      ? { bad: false, text: `Khi lưu, app tự đổi ${editing.cartons_per_pallet} ${from}/pallet thành ${c.qty} ${to}/pallet (gõ số khác nếu cần)` }
      : { bad: true, text: `${editing.cartons_per_pallet} ${from}/pallet = ${c.exact} ${to} — không tròn, gõ số ${to}/pallet mới` }
  }, [editing, form.cartons_per_pallet, form.entry_unit, form.units_per_carton, form.base_unit, formHasEntry])
  // Giữ giá trị hiện tại của mã nếu mã đơn vị không (còn) trong danh mục — để SingleSelect vẫn hiển thị đúng
  const withCurrent = (opts: { value: string; label: string }[], cur: string) =>
    cur && !opts.some(o => o.value === cur) ? [{ value: cur, label: `${cur} (ngoài danh mục)` }, ...opts] : opts

  // Mutations
  const createMaterial = useCreateMaterial()
  const uploadMaterials = useUploadMaterialsExcel()
  const updateMaterial = useUpdateMaterial()
  // quy trình bồn của mã bán thành phẩm (29/11) — chỉ tải khi người dùng xem được Sản xuất; ghi cần quyền Cài đặt MES
  const canMesView = can(perms, 'production', 'view')
  const canMesConfig = can(perms, 'production', 'configure')
  /** form của mã BÁN THÀNH PHẨM: hàng vào bồn, không lên pallet ⇒ ẩn các ô pallet / thùng / xếp chồng / HSD / quản tồn (30/11) */
  const btpForm = semiFinished && !nonStock && !palletCarrier
  const canDich = can(perms, 'production', 'manage_dich')   // mã dịch · quy đổi lít · mã yêu cầu mẻ dịch (30/11: chỉ admin · Phó phòng QA · Trưởng phòng QA)
  const { data: btpRows = [] } = useBtpRouteList(canMesView)
  const { data: btpRouteList = [] } = useTankRoutes(canMesView)
  const saveBtp = useSaveBtpRoutes()
  /** mã dịch ⇒ "mã — tên" của mã BTP cha (danh sách BTP đã tải sẵn cho khối quy trình) */
  const dichParentOf = (pid: string | null | undefined) => { const p = btpRows.find(r => r.material_id === pid); return p ? `${p.material_code}${p.short_name ? ` ${p.short_name}` : ''}` : null }
  const deleteMaterial = useDeleteMaterial()

  // "Trùng Tên hàng" do SERVER gắn (chỉ đúng khi soi TOÀN bảng — không suy được từ 200 dòng đang xem)
  const isDupName = (m: Material) => (m as Material & { is_dup_name?: boolean }).is_dup_name === true

  const allSelected  = pageItems.length > 0 && pageItems.every(m => selected.has(m.id))
  const someSelected = selected.size > 0 && !allSelected

  const totalPages = Math.max(1, Math.ceil(totalRows / mf.pageSize))
  // Bộ lọc co lại khi đang đứng trang sau → kéo về trang cuối
  useEffect(() => {
    if (!isLoading && mf.page > totalPages) setMaterials({ page: totalPages })
  }, [isLoading, totalPages, mf.page, setMaterials])

  // ── Helpers ───────────────────────────────────────────────────────────────
  function setField(k: keyof typeof EMPTY_FORM, v: string) {
    setForm(f => ({ ...f, [k]: v }))
  }

  function validate(): string | null {
    if (dialogMode === 'add' && !form.material_code.trim()) return 'Mã hàng là bắt buộc'
    if (!form.material_description.trim()) return 'Mô tả là bắt buộc'
    // Mã phi hàng hóa (chiết khấu/dịch vụ): chỉ cần Mã + Tên
    if (nonStock) return null
    // Bán thành phẩm: dịch trong bồn, KHÔNG nằm ở vị trí kho ⇒ chỉ cần Base Unit L / KG (luật BE semiFinishedFlagError);
    // Loại hàng (= Loại kho), thùng/pallet, HSD, pallet/EA không áp — để trống Loại hàng thì mọi phạm vi đều thấy mã
    if (semiFinished) {
      if (!['L', 'KG'].includes(form.base_unit.trim().toUpperCase())) return 'Bán thành phẩm vào bồn nên Base Unit phải là L hoặc KG'
      return null
    }
    if (!form.category) return 'Loại hàng là bắt buộc'
    if (!form.base_unit.trim()) return 'Base Unit là bắt buộc'
    if (!form.cartons_per_pallet) return 'Thùng/pallet là bắt buộc'
    // Mã PALLET MANG HÀNG (Loscam): bản thân là cái pallet — HSD/Pallet-EA vô nghĩa, KHÔNG bắt buộc (user 22/07)
    if (!palletCarrier && needsShelfLife(form.category, whTypeMeta) && !form.shelf_life_days)
      return `HSD (ngày) là bắt buộc cho loại "${form.category}" (chỉnh luật này trong Cài đặt WMS → Loại kho)`
    if (!palletCarrier && needsPalletPerEa(form.category, whTypeMeta) && !form.pallet_per_ea)
      return `Pallet/EA là bắt buộc cho loại "${form.category}" (để quy đổi tồn EA → pallet)`
    if (form.entry_unit.trim() && !(Number(form.units_per_carton) > 0))
      return 'Có Entry Unit thì hệ số EA/thùng (1 Entry = N Base) phải > 0'
    if (form.entry_unit.trim() && form.entry_unit.trim().toUpperCase() === form.base_unit.trim().toUpperCase())
      return 'Entry Unit phải KHÁC Base Unit (vd Base=HOP thì Entry không được HOP) — nếu bằng nhau, nhân EA/thùng sẽ sai'
    for (const ov of overrides) {
      if (!ov.warehouse_id || !ov.cartons_per_pallet) return 'Điền đủ kho và số thùng cho mọi ngoại lệ'
    }
    return null
  }

  // Mẫu Excel Mã hàng — BE map theo TÊN cột (đảo cột vẫn đúng). Dòng 1 nhãn, dòng 2 key (ví dụ ở sheet "Hướng dẫn"). `*` = bắt buộc điền với mã mới.
  // ĐV tem `;` (isV2Format): mẫu tự thêm cột 13 batch_prefix (Mã tắt mã lô); ĐV tem `_` giữ 12 cột như cũ.
  function downloadMaterialTemplate() {
    // Cột 4 ('(bỏ trống)') = filler VỊ TRÍ của ĐVT cũ (đã bỏ) — giữ để file cũ không lệch cột. Đơn vị nay = Base/Entry Unit (2 cột cuối).
    const labels = ['Mã hàng *', 'Tên hàng *', 'Loại hàng *', '(bỏ trống)', 'Thùng/Pallet *', 'Đv/Thùng', 'Pallet/EA', 'KL (kg)', 'HSD (ngày)', 'Loại SP', 'Tên rút gọn', 'Ghi chú']
    const keys = ['material_code', 'material_description', 'category', 'unit', 'cartons_per_pallet', 'units_per_carton', 'pallet_per_ea', 'weight_kg', 'shelf_life_days', 'product_type', 'custom_short_name', 'notes']
    if (isV2Format) { labels.push('Mã tắt (mã lô)'); keys.push('batch_prefix') }
    else { labels.push('(bỏ trống)'); keys.push('batch_prefix') }   // giữ VỊ TRÍ cột khớp M_KEYS BE — dims nằm SAU batch_prefix
    labels.push('Thùng dài (mm)', 'Thùng rộng (mm)', 'Thùng cao (mm)', 'Số lớp tối đa', 'Xếp trên hàng khác (1/0)')
    keys.push('carton_length_mm', 'carton_width_mm', 'carton_height_mm', 'max_stack_layers', 'stack_on_top')
    labels.push('Base Unit *', 'Entry Unit')
    keys.push('base_unit', 'entry_unit')
    // 3 cờ nghiệp vụ (1/0) — ô trống = giữ nguyên với mã đã có, = tắt với mã mới
    labels.push('Không quản QR (1/0)', 'Mã phi hàng hóa (1/0)', 'Pallet mang hàng (1/0)')
    keys.push('no_qr_tracking', 'is_non_stock', 'is_pallet_carrier')
    // Xe xá chồng khác pallet — trống = như "Số lớp tối đa"
    labels.push('Chồng xá (lớp)')
    keys.push('loose_stack_layers')
    // Bán thành phẩm (dịch trộn vào bồn — Sản xuất chỉ nhận mã này) — trống = giữ nguyên / tắt với mã mới
    labels.push('Bán thành phẩm (1/0)')
    keys.push('is_semi_finished')
    // 30/11 — MES: chỉ người có quyền "Khai mã dịch" mới nạp được 4 cột này nên mẫu của người khác không có
    if (canDich) { labels.push('1 KG = ? L', 'Mã dịch của mã BTP', 'Mã dịch mặc định (1/0)', 'Yêu cầu mẻ dịch (1/0)'); keys.push('liters_per_kg', 'dich_parent_code', 'dich_default', 'dich_required') }
    // 19/11 (C125): sheet dữ liệu CHỈ có 2 dòng tên cột — ví dụ cũ nằm ngay dòng 3 (mã thật 210000262, loại "Thành phẩm")
    // nên quên xoá là cả file bị chặn "ngoài phạm vi" hoặc ghi đè mã thật. Ví dụ + giải thích chuyển sang sheet "Hướng dẫn".
    // Loại hàng của ví dụ = loại trong phạm vi người tải (ưu tiên loại bắt Pallet/EA — kiểu nguyên liệu), không viết cứng mã loại
    const exCat = warehouseTypes.find(t => needsPalletPerEa(t.value, whTypeMeta))?.value ?? warehouseTypes[0]?.value ?? ''
    const exNvl = keys.map(k => ({ material_code: '210009999', material_description: 'Bột cacao kiềm hoá 10-12% (ví dụ)', category: exCat,
      cartons_per_pallet: 1000, pallet_per_ea: '0,001', shelf_life_days: 720, base_unit: 'KG', no_qr_tracking: 0, is_non_stock: 0,
      is_pallet_carrier: 0, is_semi_finished: 0 } as Record<string, string | number>)[k] ?? '')
    void downloadTemplate({
      file: 'mau_ma_hang.xlsx', sheet: 'MaHang', header: [labels, keys], title: 'NẠP MÃ HÀNG TỪ EXCEL',
      notes: [
        'Mã CHƯA có ⇒ thêm mới: bắt buộc Mã hàng, Tên hàng, Loại hàng, Base Unit, Thùng/Pallet; thêm HSD (ngày) và Pallet/EA nếu Loại kho bắt (Cài đặt WMS → Loại kho) — như form Thêm mã hàng.',
        'Mã ĐÃ có ⇒ cập nhật ô có giá trị, ô để trống giữ nguyên.',
        'Thùng/Pallet: số đơn vị gốc trên một pallet đầy (mã tính KG thì ghi số kg / pallet). Pallet/EA = 1 ÷ số đó (1.000 kg/pallet ⇒ 0,001).',
        'Có Entry Unit (vd CAR) thì bắt buộc Đv/Thùng = số Base Unit trong 1 Entry; Entry phải khác Base.',
        'Base Unit là đơn vị đo (KG, L… — tích "Đơn vị đo" ở Cài đặt WMS → Đơn vị tính) mà khai Entry Unit (vd BAO, Đv/Thùng 20) ⇒ chỉ là quy cách GỢI Ý "50 bao": số lượng và Thùng/Pallet vẫn ghi theo kg.',
        'Cột (1/0): 1 = bật, 0 = tắt, trống = giữ nguyên (mã mới: tắt).',
        'File còn một dòng lỗi thì KHÔNG ghi gì.',
      ],
      examples: [exNvl],
    })
  }

  function openAdd() {
    setEditing(null)
    setForm(EMPTY_FORM)
    setOverrides([])
    setSupplierOverrides([])
    setEditActive(true)
    setNoQr(false)
    setNonStock(false)
    setPalletCarrier(false)
    setSemiFinished(false)
    setLitersPerKg(''); setDichRequired(false); setBtpPicked([]); setBtpDef(''); setDichDrafts([])
    setPalletColor('')
    setStackOnTop(false)
    setFormError('')
    setDialogMode('add')
  }

  function openEdit(mat: Material) {
    setEditing(mat)
    setForm({
      material_code:        mat.material_code,
      material_description: mat.material_description,
      custom_short_name:    mat.custom_short_name ?? '',
      category:             mat.category ?? '',
      product_type:         mat.product_type ?? '',
      cartons_per_pallet:   mat.cartons_per_pallet != null ? String(mat.cartons_per_pallet) : '',
      // mã cân / đong: quy cách gợi ý (pack_unit / pack_size) hiện ở cùng ô Entry Unit + "1 BAO = ? KG" như lúc khai
      units_per_carton:     (mat.units_per_carton ?? mat.pack_size) != null ? String(mat.units_per_carton ?? mat.pack_size) : '',
      pallet_per_ea:        formatDecimalForInput(mat.pallet_per_ea, decSep),
      base_unit:            mat.base_unit  ?? '',
      entry_unit:           mat.entry_unit ?? mat.pack_unit ?? '',
      weight_kg:            formatDecimalForInput(mat.weight_kg, decSep),
      shelf_life_days:      mat.shelf_life_days     != null ? String(mat.shelf_life_days)     : '',
      carton_length_mm:     formatDecimalForInput(mat.carton_length_mm, decSep),
      carton_width_mm:      formatDecimalForInput(mat.carton_width_mm, decSep),
      carton_height_mm:     formatDecimalForInput(mat.carton_height_mm, decSep),
      max_stack_layers:     mat.max_stack_layers    != null ? String(mat.max_stack_layers)    : '',
      loose_stack_layers:   mat.loose_stack_layers  != null ? String(mat.loose_stack_layers)  : '',
      old_code:             mat.old_code ?? '',
      batch_prefix:         mat.batch_prefix ?? '',
      notes:                mat.notes ?? '',
    })
    setOverrides(
      (mat.warehouse_pallet_overrides ?? []).map(o => ({
        warehouse_id: o.warehouse_id,
        cartons_per_pallet: String(o.cartons_per_pallet),
      }))
    )
    setSupplierOverrides(
      (mat.supplier_shelf_life_overrides ?? []).map(o => ({
        transport_company_id: o.transport_company_id,
        shelf_life_days: String(o.shelf_life_days),
      }))
    )
    setEditActive(mat.is_active)
    setNoQr(mat.no_qr_tracking ?? false)
    setNonStock(mat.is_non_stock ?? false)
    setPalletCarrier(mat.is_pallet_carrier ?? false)
    setSemiFinished(mat.is_semi_finished ?? false)
    {
      const row = btpRows.find(r => r.material_id === mat.id)
      setLitersPerKg(mat.liters_per_kg != null ? String(mat.liters_per_kg).replace('.', ',') : ''); setDichRequired(!!mat.dich_required)
      setBtpPicked(row?.routes.map(r => r.route_id) ?? []); setBtpDef(row?.routes.find(r => r.is_default)?.route_id ?? '')
    }
    setPalletColor(mat.pallet_color ?? '')
    setStackOnTop(mat.stack_on_top ?? false)
    setFormError('')
    setDialogMode('edit')
  }

  async function handleSave() {
    const err = validate()
    if (err) { setFormError(err); return }
    // mã MỚI thành bán thành phẩm ⇒ bắt khai quy trình bồn (mã đã là BTP từ trước sửa việc khác thì không chặn)
    const btpOn = semiFinished && !nonStock && !palletCarrier
    const btpNew = btpOn && !(dialogMode === 'edit' && editing?.is_semi_finished)
    const isDichCode = !!editing?.dich_parent_id
    if (btpNew && canMesConfig && !isDichCode && (!btpPicked.length || !btpDef)) {
      setFormError('Mã bán thành phẩm phải khai quy trình bồn: chọn ít nhất một quy trình và quy trình mặc định'); return
    }
    const lpk = litersPerKg.trim() ? Number(litersPerKg.trim().replace(',', '.')) : null
    const btpKg = btpOn && form.base_unit.trim().toUpperCase() !== 'L'
    if (btpKg && lpk == null && (canDich || btpNew)) {
      setFormError(canDich ? 'Mã bán thành phẩm tính KG phải khai quy đổi "1 KG = ? L"' : 'Mã bán thành phẩm tính KG phải có quy đổi "1 KG = ? L" — việc này cần quyền "Khai mã dịch" của Sản xuất (Phó phòng QA · Trưởng phòng QA)'); return
    }
    if (btpOn && canDich && lpk != null && (!Number.isFinite(lpk) || lpk <= 0 || lpk > 100)) { setFormError('Quy đổi 1 KG ra lít phải là số lớn hơn 0 và không quá 100'); return }
    setFormError('')
    try {
      const palletOverrides: WarehousePalletOverride[] = overrides
        .filter(o => o.warehouse_id && o.cartons_per_pallet)
        .map(o => ({ warehouse_id: o.warehouse_id, cartons_per_pallet: Number(o.cartons_per_pallet) }))

      const supplierHsdOverrides: SupplierShelfLifeOverride[] = supplierOverrides
        .filter(o => o.transport_company_id && o.shelf_life_days)
        .map(o => ({ transport_company_id: o.transport_company_id, shelf_life_days: Number(o.shelf_life_days) }))

      const payload = {
        material_description:          form.material_description.trim(),
        custom_short_name:             form.custom_short_name.trim() || undefined,
        category:                      form.category || undefined,
        product_type:                  form.product_type.trim() || undefined,
        // BTP (dịch trong bồn) được để trống Thùng/pallet ⇒ gửi null, không ghi số 0 vô nghĩa
        cartons_per_pallet:            semiFinished && !form.cartons_per_pallet ? null : Number(form.cartons_per_pallet),
        units_per_carton:              form.units_per_carton ? Number(form.units_per_carton) : undefined,
        pallet_per_ea:                 parseDecimalInput(form.pallet_per_ea, decSep) ?? undefined,
        base_unit:                     form.base_unit.trim().toUpperCase() || null,
        entry_unit:                    form.entry_unit.trim().toUpperCase() || null,
        weight_kg:                     parseDecimalInput(form.weight_kg, decSep) ?? undefined,
        shelf_life_days:               form.shelf_life_days ? Number(form.shelf_life_days) : undefined,
        carton_length_mm:              parseDecimalInput(form.carton_length_mm, decSep),
        carton_width_mm:               parseDecimalInput(form.carton_width_mm, decSep),
        carton_height_mm:              parseDecimalInput(form.carton_height_mm, decSep),
        max_stack_layers:              form.max_stack_layers ? Number(form.max_stack_layers) : null,
        loose_stack_layers:            form.loose_stack_layers ? Number(form.loose_stack_layers) : null,
        stack_on_top:                  stackOnTop,
        old_code:                      form.old_code.trim() || undefined,
        batch_prefix:                  form.batch_prefix.trim().toUpperCase() || undefined,
        notes:                         form.notes.trim() || undefined,
        no_qr_tracking:                noQr,
        is_non_stock:                  nonStock,
        is_pallet_carrier:             palletCarrier,
        is_semi_finished:              semiFinished && !nonStock && !palletCarrier,
        // MES 30/11: quy đổi lít + mã yêu cầu mẻ dịch — chỉ gửi khi mã là bán thành phẩm
        ...(btpOn && canDich ? { liters_per_kg: form.base_unit.trim().toUpperCase() === 'L' ? null : lpk, ...(isDichCode ? {} : { dich_required: dichRequired }) } : {}),
        // Bỏ tick pallet thì màu về null luôn — không để giá trị ma nằm lại trên mã thường
        pallet_color:                  palletCarrier && palletColor ? palletColor : null,
        warehouse_pallet_overrides:    palletOverrides,
        supplier_shelf_life_overrides: supplierHsdOverrides,
      }
      let savedId = editing?.id ?? ''
      if (dialogMode === 'add') {
        const made = await createMaterial.mutateAsync({ material_code: form.material_code.trim().toUpperCase(), ...payload }) as { id?: string } | null
        savedId = made?.id ?? ''
      } else if (editing) {
        await updateMaterial.mutateAsync({ id: editing.id, ...payload, is_active: editActive })
      }
      // quy trình bồn của mã BTP — lưu SAU khi mã đã có (lỗi ở bước này: mã vẫn lưu, báo rõ để gán lại ở Cài đặt MES)
      const cur = btpRows.find(r => r.material_id === savedId)
      const changed = !cur || cur.routes.map(r => `${r.route_id}${r.is_default ? '*' : ''}`).sort().join() !== btpPicked.map(id => `${id}${id === btpDef ? '*' : ''}`).sort().join()
      if (btpOn && canMesConfig && !isDichCode && savedId && btpPicked.length && changed) {
        try { await saveBtp.mutateAsync({ materialId: savedId, routes: btpPicked.map(id => ({ route_id: id, is_default: id === btpDef })) }) }
        catch (e: unknown) {
          const m = (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message
          toast({ title: 'Đã lưu mã hàng nhưng CHƯA gán được quy trình bồn', description: `${m ?? 'Lỗi không xác định'} — gán lại ở Cài đặt MES → Quy trình theo mã.`, variant: 'destructive' })
        }
      }
      // mã dịch khai lúc TẠO mã BTP — tạo sau khi mã cha đã có id. Mã nào hỏng: mã BTP vẫn lưu, form chuyển sang SỬA đúng mã đó để thêm lại.
      if (dialogMode === 'add' && btpOn && canDich && savedId && dichDrafts.length) {
        const failed: string[] = []
        for (const d of dichDrafts) {
          try { await createDich.mutateAsync({ parentId: savedId, name: d.name, liters_per_kg: d.ratio }) }
          catch (e: unknown) { failed.push(`${d.name} (${(e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message ?? 'lỗi không xác định'})`) }
        }
        setDichDrafts([])
        if (failed.length) toast({ title: `Đã lưu mã ${form.material_code.trim()} nhưng ${failed.length} mã dịch CHƯA tạo được`, description: `${failed.join(' · ')} — mở mã này để thêm lại.`, variant: 'destructive' })
      }
      setDialogMode(null)
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message
      setFormError(msg ?? 'Có lỗi xảy ra')
    }
  }

  // Lỗi xoá/sửa hàng loạt PHẢI NÓI RA: bản cũ `try/finally` không `catch` nên xoá hỏng (23503 đang được
  // dùng, 403…) nhìn y hệt xoá xong — dialog đóng, dòng vẫn còn (rà 21/09). Dialog GIỮ MỞ khi lỗi.
  const failToast = (e: unknown, fallback: string) => {
    const msg = (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message
    toast({ title: msg ?? fallback, variant: 'destructive' })
  }

  async function handleDelete() {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await deleteMaterial.mutateAsync(deleteTarget.id)
      setSelected(s => { const n = new Set(s); n.delete(deleteTarget.id); return n })
      if (detailMat?.id === deleteTarget.id) setDetailMat(null)
      setDeleteTarget(null)
    } catch (e) { failToast(e, 'Không xoá được mã hàng') }
    finally { setDeleting(false) }
  }

  async function handleBulkDelete() {
    setBulkDeleting(true)
    try {
      await Promise.all([...selected].map(id => deleteMaterial.mutateAsync(id)))
      setSelected(new Set())
      setBulkDeleteOpen(false)
    } catch (e) { failToast(e, 'Có mã không xoá được — danh sách đã tải lại, kiểm tra mã còn lại') }
    finally { setBulkDeleting(false) }
  }

  async function handleBulkNoQr() {
    setBulkQrSaving(true)
    try {
      await Promise.all([...selected].map(id => updateMaterial.mutateAsync({ id, no_qr_tracking: true })))
      setSelected(new Set())
      setBulkQrOpen(false)
    } catch (e) { failToast(e, 'Có mã không cập nhật được cờ Không QR') }
    finally { setBulkQrSaving(false) }
  }

  const bulkPackHasChange = !!(bulkPack.l || bulkPack.w || bulkPack.h || bulkPack.layers || bulkPack.onTop)

  async function handleBulkPack() {
    // Chỉ đắp field CÓ GIÁ TRỊ — ô trống giữ nguyên giá trị từng mã
    const patch: Record<string, number | boolean> = {}
    if (bulkPack.l)      patch.carton_length_mm = Number(bulkPack.l)
    if (bulkPack.w)      patch.carton_width_mm  = Number(bulkPack.w)
    if (bulkPack.h)      patch.carton_height_mm = Number(bulkPack.h)
    if (bulkPack.layers) patch.max_stack_layers = Number(bulkPack.layers)
    if (bulkPack.onTop)  patch.stack_on_top     = bulkPack.onTop === '1'
    setBulkPackSaving(true)
    try {
      await Promise.all([...selected].map(id => updateMaterial.mutateAsync({ id, ...patch })))
      setSelected(new Set())
      setBulkPackOpen(false)
      setBulkPack({ l: '', w: '', h: '', layers: '', onTop: '' })
    } catch (e) { failToast(e, 'Có mã không cập nhật được quy cách xếp xe') }
    finally { setBulkPackSaving(false) }
  }

  function toggleSelect(id: string) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  }

  function toggleAll() {
    if (allSelected) setSelected(new Set())
    // Chọn hết = TRANG đang xem (danh mục đã phân trang server, không còn mảng "toàn bộ" ở client)
    else setSelected(new Set(pageItems.map(m => m.id)))
  }

  // Override helpers
  function addOverride() {
    setOverrides(v => [...v, { warehouse_id: '', cartons_per_pallet: '' }])
  }
  function removeOverride(i: number) {
    setOverrides(v => v.filter((_, idx) => idx !== i))
  }
  function setOverrideField(i: number, k: 'warehouse_id' | 'cartons_per_pallet', v: string) {
    setOverrides(prev => prev.map((o, idx) => idx === i ? { ...o, [k]: v } : o))
  }

  // Already-selected warehouse_ids to prevent duplicate
  const usedWhIds = new Set(overrides.map(o => o.warehouse_id).filter(Boolean))

  // Supplier HSD override helpers
  function addSupplierOverride() {
    setSupplierOverrides(v => [...v, { transport_company_id: '', shelf_life_days: '' }])
  }
  function removeSupplierOverride(i: number) {
    setSupplierOverrides(v => v.filter((_, idx) => idx !== i))
  }
  function setSupplierOverrideField(i: number, k: 'transport_company_id' | 'shelf_life_days', v: string) {
    setSupplierOverrides(prev => prev.map((o, idx) => idx === i ? { ...o, [k]: v } : o))
  }
  const saving = createMaterial.isPending || updateMaterial.isPending

  const shortNamePreview = (() => {
    const base = form.custom_short_name.trim() || form.material_description.trim() || '(mô tả)'
    const sfx  = form.material_code.trim().slice(-3) || '…'
    return `${base} [${sfx}]`
  })()

  // 10 cột gốc + 7 cột quy cách/chi tiết (dims·lớp·HSD·pallet-EA·cờ·mã cũ·NSX) + 2 cột audit
  const colCount = (canDel ? 1 : 0) + 10 + 7 + 2 + (canEdit || canDel ? 1 : 0)

  // Cột bảng — số phần tử khớp số <TableCell> mỗi dòng (tùy quyền canDel/canEdit)
  const MAT_COLS = useMemo(() => {
    const cols: { id: string; label: string; w: number; align?: 'right' }[] = []
    if (canDel) cols.push({ id: 'check', label: '', w: 32 })
    cols.push(
      { id: 'code',    label: 'Mã hàng',      w: 120 },
      { id: 'short',   label: 'Tên rút gọn',  w: 160 },
      { id: 'desc',    label: 'Mô tả đầy đủ', w: 200 },
      { id: 'cat',     label: 'Loại',         w: 90 },
      { id: 'unit',    label: 'Đơn vị',       w: 74 },
      { id: 'pl',      label: 'PL',           w: 60, align: 'right' },
      { id: 'ea',      label: 'EA/T',         w: 64, align: 'right' },
      { id: 'kg',      label: 'KG',           w: 64, align: 'right' },
      // Quy cách XẾP — sơ đồ xếp xe 3D ăn thẳng mấy cột này; thiếu D×R×C là sơ đồ phải vẽ bằng cỡ
      // giả định (user 26/08: "áp kích thước xong không thấy đâu" vì bảng không có cột)
      { id: 'dims',    label: 'Thùng D×R×C (mm)', w: 140 },
      { id: 'layers',  label: 'Lớp',          w: 54, align: 'right' },
      { id: 'hsd',     label: 'HSD (ngày)',   w: 82, align: 'right' },
      { id: 'ppe',     label: 'Pallet/EA',    w: 78, align: 'right' },
      { id: 'flags',   label: 'Cờ',           w: 110 },
      { id: 'old',     label: 'Mã cũ',        w: 96 },
      { id: 'mfr',     label: 'Nhà SX',       w: 120 },
      { id: 'tt',      label: 'Trạng thái',   w: 96 },
      { id: 'qr',      label: 'QR',           w: 80 },
      { id: 'created', label: 'Tạo',          w: 120 },
      { id: 'updated', label: 'Sửa',          w: 120 },
    )
    if (canEdit || canDel) cols.push({ id: 'actions', label: '', w: 64 })
    return cols
  }, [canDel, canEdit])
  const { widths: colW, startResize, totalWidth } = useColumnResize('materials_col_widths', MAT_COLS.map(c => c.w))

  // ─── Filter chip bar (Manhattan) ───
  const filterDefs: FilterDef[] = [
    { key: 'cat', label: 'Loại hàng', type: 'multi', options: categories.map(c => ({ value: c, label: c })), selected: catFilter, searchable: true,
      onChange: setCatFilter },
    { key: 'status', label: 'Trạng thái', type: 'multi',
      options: [{ value: 'active', label: 'Đang dùng' }, { value: 'inactive', label: 'Đã ẩn' }], selected: statusFilter,
      onChange: setStatusFilter },
    { key: 'qr', label: 'QR', type: 'multi',
      options: [{ value: 'has_qr', label: 'Có QR' }, { value: 'no_qr', label: 'Không QR' }], selected: qrFilter,
      onChange: setQrFilter },
    { key: 'dq', label: 'Dữ liệu', type: 'multi',
      options: [{ value: 'incomplete', label: 'Thiếu thông tin' }, { value: 'dup', label: 'Trùng tên' }], selected: dqFilter,
      onChange: setDqFilter },
    // Lọc SERVER (RPC) — 2.740 mã, lọc ở máy chỉ lọc được trang đang xem
    { key: 'dims', label: 'KT thùng', type: 'multi',
      options: [{ value: 'no_dims', label: 'CHƯA khai D×R×C' }, { value: 'has_dims', label: 'Đã khai D×R×C' }],
      selected: dimsFilter, onChange: setDimsFilter },
    { key: 'flags', label: 'Cờ', type: 'multi',
      options: [
        { value: 'non_stock', label: 'Phi hàng hóa' },
        { value: 'pallet_carrier', label: 'Pallet mang hàng' },
        { value: 'stack_on_top', label: 'Hàng nhẹ (lên nóc)' },
        { value: 'semi_finished', label: 'Bán thành phẩm' },
      ], selected: flagsFilter, onChange: setFlagsFilter },
  ]

  const viewSnapshot = { search, catFilter, statusFilter, qrFilter, dqFilter, dimsFilter, flagsFilter }
  const savedViews = useSavedViewsStore(s => s.views['materials'] ?? [])
  const activeViewId = useMemo(() => {
    const cur = JSON.stringify(viewSnapshot)
    return savedViews.find(v => JSON.stringify(v.filters) === cur)?.id ?? null
  }, [savedViews, viewSnapshot])

  // Tổng tính bằng SQL trên TOÀN BỘ bộ lọc — không đếm trên trang đang xem
  const summary = {
    total:      matSummary?.total ?? 0,
    active:     matSummary?.active ?? 0,
    inactive:   matSummary?.inactive ?? 0,
    noQr:       matSummary?.no_qr ?? 0,
    incomplete: matSummary?.incomplete ?? 0,
    dup:        matSummary?.dup ?? 0,
    noDims:     matSummary?.no_dims ?? 0,
  }

  return (
    <div className="flex flex-col h-full sm:p-3">
     <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
      {/* ── Toolbar ──────────────────────────────────────────── */}
      <div className="border-b bg-white px-3 py-1.5 shrink-0 space-y-1 sm:py-2 sm:space-y-1.5 sm:rounded-t-xl">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-semibold text-slate-700 shrink-0 flex items-center gap-1.5">
            <Tag className="h-4 w-4 text-slate-500" /> Mã hàng
          </span>
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm mã, tên…" className="flex-1 min-w-[140px]" />
          <FilterSheetButton defs={filterDefs} className="sm:hidden" />
          {/* Mobile: SavedViews + action GOM 1 hàng (PDA); desktop sm:contents → như cũ */}
          <div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">
          <SavedViews
            module="materials"
            currentFilters={viewSnapshot}
            activeId={activeViewId}
            onApply={(filters) => setMaterials(filters as Partial<typeof mf>)}
          />
          <button type="button" onClick={toggleDensity}
            className="hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 transition-colors shrink-0"
            title={dense ? 'Đang: dày · bấm để thoáng' : 'Đang: thoáng · bấm để dày'}>
            {dense ? <AlignJustify className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
          </button>
          <ActionCluster className="shrink-0" mobileInline items={[
            ...(can(perms, 'materials', 'import') ? [{
              key: 'upload', icon: Upload, label: 'Upload Excel', tip: 'Upload mã hàng từ file Excel (mã mới thêm, mã đã có cập nhật)',
              mobileHidden: true, // upload Excel không dùng trên điện thoại (giữ hành vi cũ hidden sm:inline-flex)
              onClick: () => setShowUpload(true),
            } satisfies ActionItem] : []),
            ...(can(perms, 'materials', 'create') ? [{
              key: 'add', icon: Plus, label: 'Thêm mã hàng', tip: 'Thêm mã hàng mới',
              primary: true, variant: 'default',
              onClick: openAdd,
            } satisfies ActionItem] : []),
          ]} />
          </div>
        </div>

        {/* Filter chip bar (desktop) */}
        <div className="hidden sm:flex items-center gap-1.5 flex-wrap">
          <FilterBar defs={filterDefs} />
        </div>
      </div>

      {/* Summary band (Manhattan) */}
      <SummaryBand tiles={[
        { label: 'Tổng mã', value: summary.total },
        { label: 'Đang dùng', value: summary.active },
        { label: 'Đã ẩn', value: summary.inactive },
        { label: 'Không QR', value: summary.noQr, accent: summary.noQr > 0 },
        { label: 'Thiếu DL', value: summary.incomplete, danger: summary.incomplete > 0 },
        { label: 'Trùng tên', value: summary.dup, accent: summary.dup > 0 },
        { label: 'Chưa KT thùng', value: summary.noDims, danger: summary.noDims > 0 },
      ]} />

      {/* ── Table ─────────────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
          <Table className="table-fixed [&_td]:overflow-hidden [&_th]:overflow-hidden [&_th]:border-r [&_th]:border-slate-200 [&_td]:border-r [&_td]:border-slate-100" style={{ width: totalWidth, minWidth: '100%' }}>
            <colgroup>{colW.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
            <TableHeader>
              <TableRow>
                {MAT_COLS.map((c, i) => (
                  <TableHead key={c.id}
                    className={`text-[9px] font-medium text-slate-500 px-2 py-1.5 whitespace-nowrap ${c.align === 'right' ? 'text-right' : ''} ${c.id === 'code' ? 'sticky left-0 z-20 bg-slate-50' : ''}`}>
                    {c.id === 'check'
                      ? <RowCheck checked={allSelected} indeterminate={someSelected} onClick={toggleAll} />
                      : c.label}
                    {i > 0 && c.id !== 'actions' && (
                      <span onPointerDown={e => startResize(i, e)} onClick={e => e.stopPropagation()}
                        className="absolute top-0 right-0 z-30 h-full w-1.5 cursor-col-resize touch-none hover:bg-sky-400/70" title="Kéo để chỉnh độ rộng cột" />
                    )}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <tr><td colSpan={colCount} className="p-0"><TableSkeleton cols={colCount} rows={12} /></td></tr>
              ) : pageItems.length === 0 ? (
                <tr><td colSpan={colCount}><EmptyState title="Không có mã hàng" /></td></tr>
              ) : pageItems.map(mat => {
                const hasOverrides = (mat.warehouse_pallet_overrides?.length ?? 0) > 0
                const miss = missingRequiredFields(mat, whTypeMeta)
                const dup  = isDupName(mat)
                const tip = [miss.length ? `Thiếu: ${miss.join(', ')}` : '', dup ? 'Trùng Tên hàng với mã khác' : ''].filter(Boolean).join(' · ')
                return (
                  <TableRow
                    key={mat.id}
                    title={tip || undefined}
                    className={`${!mat.is_active ? 'opacity-50' : ''} hover:bg-slate-50 cursor-pointer ${detailMat?.id === mat.id ? 'bg-blue-50 hover:bg-blue-50' : ''} ${miss.length ? '[&_td]:text-red-600' : dup ? '[&_td]:text-amber-600' : ''} ${dense ? '' : '[&_td]:py-2.5'}`}
                    onClick={() => setDetailMat(detailMat?.id === mat.id ? null : mat)}
                  >
                    {canDel && (
                      <TableCell className="px-2 py-1 whitespace-nowrap">
                        <RowCheck checked={selected.has(mat.id)} onClick={() => toggleSelect(mat.id)} />
                      </TableCell>
                    )}
                    <TableCell className="px-2 py-1 whitespace-nowrap font-mono font-semibold text-[10px] sticky left-0 z-10 bg-inherit">
                      {mat.material_code}
                      {mat.is_non_stock && <span className="ml-1 text-[8px] font-sans font-medium px-1 py-0.5 rounded bg-amber-100 text-amber-700 align-middle">phi hàng hóa</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] max-w-[160px] truncate">
                      {mat.short_name ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] text-slate-500 max-w-[200px] truncate">
                      {mat.material_description}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap"><CatBadge cat={mat.category} metaMap={whTypeMeta} /></TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] font-mono">
                      {mat.base_unit
                        ? <>{mat.base_unit}{(mat.entry_unit || mat.pack_unit) && <span className="text-slate-400" title={mat.pack_unit ? 'Quy cách gợi ý — số lượng vẫn theo đơn vị gốc' : undefined}>/{mat.entry_unit || mat.pack_unit}</span>}</>
                        : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] font-semibold tabular-nums text-right">
                      {mat.cartons_per_pallet ?? <span className="text-slate-300">—</span>}
                      {hasOverrides && <span className="text-[8px] text-blue-500 ml-0.5">*</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] font-semibold tabular-nums text-right">
                      {mat.units_per_carton ?? mat.pack_size ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] font-semibold tabular-nums text-right"
                      title={mat.weight_kg != null ? String(mat.weight_kg) : undefined}>
                      {fmtWeight(mat.weight_kg) ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    {/* Quy cách XẾP (sơ đồ xếp xe 3D dùng) */}
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] tabular-nums">
                      {mat.carton_length_mm && mat.carton_width_mm && mat.carton_height_mm
                        ? `${mat.carton_length_mm}×${mat.carton_width_mm}×${mat.carton_height_mm}`
                        : <span className="text-red-500 font-medium" title="Chưa khai kích thước thùng — sơ đồ xếp xe phải vẽ bằng cỡ giả định">chưa khai</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] tabular-nums text-right">
                      {mat.max_stack_layers ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] tabular-nums text-right">
                      {mat.shelf_life_days ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] tabular-nums text-right">
                      {mat.pallet_per_ea ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[9px]">
                      {mat.is_pallet_carrier && <span className="px-1 py-0.5 rounded bg-sky-100 text-sky-700 mr-0.5">pallet</span>}
                      {mat.stack_on_top && <span className="px-1 py-0.5 rounded bg-emerald-100 text-emerald-700 mr-0.5">nhẹ↑</span>}
                      {mat.is_non_stock && <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-700">phi HH</span>}
                      {mat.is_semi_finished && (mat.dich_parent_id ? <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-800" title="Mã dịch — mã con của một mã bán thành phẩm">Dịch</span> : <span className="px-1 py-0.5 rounded bg-violet-100 text-violet-700">BTP</span>)}
                      {!mat.is_pallet_carrier && !mat.stack_on_top && !mat.is_non_stock && !mat.is_semi_finished && <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] font-mono text-slate-500">
                      {mat.old_code ?? <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap text-[10px] text-slate-500 max-w-[120px] truncate"
                      title={mat.manufacturer ? `${mat.manufacturer.code}${mat.manufacturer.name ? ' – ' + mat.manufacturer.name : ''}` : undefined}>
                      {mat.manufacturer ? (mat.manufacturer.name || mat.manufacturer.code) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap">
                      <span className={`text-[9px] px-1.5 py-0.5 rounded-full whitespace-nowrap ${mat.is_active ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-500'}`}>
                        {mat.is_active ? 'Đang dùng' : 'Ẩn'}
                      </span>
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap">
                      {mat.no_qr_tracking
                        ? <span className="text-[9px] px-1.5 py-0.5 rounded-full whitespace-nowrap bg-amber-100 text-amber-700">Không QR</span>
                        : <span className="text-[9px] px-1.5 py-0.5 rounded-full whitespace-nowrap bg-green-100 text-green-700">QR</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap">
                      {mat.created_at ? (
                        <div className="leading-tight">
                          <div className="text-[10px] text-slate-600">{mat.created_by ?? <span className="text-slate-300">—</span>}</div>
                          <div className="text-[9px] text-slate-400">{formatTimestampDate(mat.created_at, true)}</div>
                        </div>
                      ) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap">
                      {mat.updated_at ? (
                        <div className="leading-tight">
                          <div className="text-[10px] text-slate-600">{mat.updated_by ?? <span className="text-slate-300">—</span>}</div>
                          <div className="text-[9px] text-slate-400">{formatTimestampDate(mat.updated_at, true)}</div>
                        </div>
                      ) : <span className="text-slate-300">—</span>}
                    </TableCell>
                    {(canEdit || canDel) && (
                      <TableCell className="px-2 py-1 whitespace-nowrap" onClick={e => e.stopPropagation()}>
                        <div className="flex gap-0.5">
                          {canEdit && (
                            <button onClick={e => { e.stopPropagation(); openEdit(mat) }} className="p-1 text-slate-400 hover:text-blue-600">
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                          {canDel && (
                            <button onClick={e => { e.stopPropagation(); setDeleteTarget(mat) }} className="p-1 text-slate-400 hover:text-red-600">
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          <PagerNav page={mf.page} totalPages={totalPages} onPage={p => setMaterials({ page: p })} />
      </div>

      {/* Footer đếm bản ghi + chọn dòng/trang (chuẩn chung ListPager) */}
      <ListFooter page={mf.page} pageSize={mf.pageSize} total={totalRows} unit="mã hàng"
        onPageSize={n => setMaterials({ pageSize: n, page: 1 })}>
        {selected.size > 0 && <span className="ml-2 text-green-600 font-medium">· {selected.size} đang chọn</span>}
      </ListFooter>
     </div>

      {/* ── Bulk action bar ────────────────────────────────────────────── */}
      {/* 29/09: dùng đúng pill dùng chung (FloatingActionBar) — bản tự vẽ trước đó lệch vị trí (bottom-20) và kiểu nút so với Tồn kho */}
      <FloatingActionBar count={selected.size} unit="mã đã chọn">
        {canEdit && (
          <Button size="sm" variant="outline" className={FLOATING_BTN} onClick={() => setBulkPackOpen(true)}>
            <Boxes className="h-3.5 w-3.5 mr-1" />Quy cách xếp xe
          </Button>
        )}
        {canEdit && (
          <Button size="sm" variant="outline" className={FLOATING_BTN} onClick={() => setBulkQrOpen(true)}>
            <QrCode className="h-3.5 w-3.5 mr-1" />Không theo dõi QR
          </Button>
        )}
        {canDel && (
          <Button size="sm" variant="outline" className={FLOATING_BTN_DANGER} onClick={() => setBulkDeleteOpen(true)}>
            <Trash2 className="h-3.5 w-3.5 mr-1" />Ẩn tất cả
          </Button>
        )}
        <button type="button" className="text-[11px] text-slate-300 hover:text-white hover:underline ml-1" onClick={() => setSelected(new Set())}>Bỏ chọn</button>
      </FloatingActionBar>

      {/* ── Detail Sheet ───────────────────────────────────────────────── */}
      <Sheet open={!!detailMat} onOpenChange={open => !open && setDetailMat(null)}>
        <SheetContent side="right" className="w-80 sm:w-96 p-0 flex flex-col">
          {detailMat && (
            <>
              <SheetHeader className="px-4 py-3 border-b bg-slate-50 shrink-0">
                <div className="flex items-start justify-between gap-2 pr-6">
                  <div>
                    <SheetTitle className="text-sm font-mono">{detailMat.material_code}</SheetTitle>
                    <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">{detailMat.material_description}</p>
                  </div>
                  <span className={`text-[9px] px-1.5 py-0.5 rounded-full shrink-0 ${detailMat.is_active ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-500'}`}>
                    {detailMat.is_active ? 'Đang dùng' : 'Ẩn'}
                  </span>
                </div>
              </SheetHeader>

              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
                {/* Tên */}
                {detailMat.short_name && (
                  <div>
                    <p className="text-[10px] font-medium text-slate-500 mb-1">Tên rút gọn</p>
                    <p className="text-xs text-slate-700">{detailMat.short_name}</p>
                    {detailMat.custom_short_name && (
                      <p className="text-[10px] text-slate-400 mt-0.5">tùy chỉnh: {detailMat.custom_short_name}</p>
                    )}
                  </div>
                )}

                {/* Phân loại */}
                <div>
                  <p className="text-[10px] font-medium text-slate-500 mb-1.5">Phân loại</p>
                  <div className="space-y-0">
                    {detailMat.is_non_stock && (
                      <DRow label="Loại mã" value={<span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">Phi hàng hóa (chiết khấu/dịch vụ)</span>} />
                    )}
                    {detailMat.is_pallet_carrier && (
                      <DRow label="Loại mã" value={<span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-sky-100 text-sky-700">Pallet mang hàng — không đếm Pallet chuyến</span>} />
                    )}
                    {detailMat.is_semi_finished && (
                      <DRow label="Loại mã" value={detailMat.dich_parent_id ? <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">Mã dịch — mã con của {dichParentOf(detailMat.dich_parent_id) ?? 'một mã bán thành phẩm'}</span> : <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-violet-100 text-violet-700">Bán thành phẩm — dịch trộn, vào bồn</span>} />
                    )}
                    <DRow label="Loại hàng"  value={<CatBadge cat={detailMat.category} metaMap={whTypeMeta} />} />
                    <DRow label="Loại SP"    value={detailMat.product_type} />
                    {!detailMat.is_semi_finished && <DRow label="Quản tồn"   value={detailMat.no_qr_tracking ? 'Không QR (theo số lượng)' : 'Theo QR từng pallet'} />}
                  </div>
                </div>

                {/* Quy cách — hàng lên pallet. Mã BÁN THÀNH PHẨM / mã DỊCH (vào bồn) in khối Sản xuất thay cho khối này (30/11) */}
                {detailMat.is_semi_finished ? (() => {
                  const isDich = !!detailMat.dich_parent_id
                  const owner = btpRows.find(r => r.material_id === (detailMat.dich_parent_id ?? detailMat.id))
                  const routesOf = (owner?.routes ?? []).map(r => ({ ...r, row: btpRouteList.find(x => x.id === r.route_id) })).filter(r => !isDich || r.row?.has_dich)
                  const nfL = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 4 })
                  const kg = (detailMat.base_unit ?? '').toUpperCase() !== 'L'
                  return (
                    <div data-testid="detail-btp">
                      <p className="text-[10px] font-medium text-slate-500 mb-1.5">Sản xuất (MES)</p>
                      <div className="space-y-0">
                        {isDich && <DRow label="Mã BTP cha" value={dichParentOf(detailMat.dich_parent_id!) ?? '—'} />}
                        <DRow label="Base Unit" value={detailMat.base_unit} />
                        <DRow label="Quy đổi vào bồn" value={!kg ? <span className="text-slate-400">tính lít sẵn</span> : detailMat.liters_per_kg != null ? `1 KG = ${nfL(Number(detailMat.liters_per_kg))} L` : <span className="text-red-600">chưa khai 1 KG = ? L</span>} />
                        {detailMat.tank_hold_hours != null && <DRow label="Hạn lưu bồn" value={`${detailMat.tank_hold_hours} giờ`} />}
                        {isDich && <DRow label="Mã dịch mặc định" value={detailMat.dich_default ? 'Có' : 'Không'} />}
                        <DRow label={isDich ? 'Quy trình (nhánh Dịch)' : 'Quy trình bồn'} value={!canMesView ? <span className="text-slate-400">xem ở Sản xuất (MES)</span> : routesOf.length
                          ? <span className="flex flex-col items-start gap-0.5">{routesOf.map(r => <span key={r.route_id}>{r.is_default ? '★ ' : ''}{r.row?.name ?? '(quy trình đã xoá)'}</span>)}</span>
                          : <span className="text-red-600">{isDich ? 'mã cha chưa có quy trình nào vẽ nhánh Dịch' : 'chưa khai'}</span>} />
                        {!isDich && <DRow label="Mã dịch" value={!canMesView ? <span className="text-slate-400">xem ở Sản xuất (MES)</span> : owner?.dich_codes.length
                          ? <span className="flex flex-col items-start gap-0.5" data-testid="detail-dich-codes">{owner.dich_codes.map(d => <span key={d.id}><span className="font-mono font-semibold">{d.is_default && owner.dich_codes.length > 1 ? '★ ' : ''}{d.material_code}</span> {d.short_name ?? ''}{d.liters_per_kg != null ? ` · 1 KG = ${nfL(Number(d.liters_per_kg))} L` : ''}</span>)}</span>
                          : <span className="text-slate-400">không có (mã chạy một mẻ)</span>} />}
                        {!isDich && !!owner?.dich_codes.length && <DRow label="Mở mẻ bắt buộc có mẻ dịch" value={detailMat.dich_required ? 'Có' : 'Không'} />}
                      </div>
                    </div>
                  )
                })() : (
                <div>
                  <p className="text-[10px] font-medium text-slate-500 mb-1.5">Quy cách</p>
                  <div className="space-y-0">
                    {/* 27/11: số / pallet theo entry unit nếu có (thùng), không thì đơn vị gốc (mã kg: số kg / pallet, kèm gợi ý bao) */}
                    <DRow label="Số/pallet (PL)"     value={detailMat.cartons_per_pallet != null
                      ? `${detailMat.cartons_per_pallet} ${detailPalletUnit}${(() => { const h = qtyPackHint(Number(detailMat.cartons_per_pallet), detailMat); return h ? ` (${h})` : '' })()}` : null} />
                    <DRow label="Hệ số quy cách"     value={detailMat.units_per_carton  != null ? `${detailMat.units_per_carton} ${detailMat.base_unit ?? 'EA'}${detailMat.entry_unit ? `/${detailMat.entry_unit}` : ''}`
                      : detailMat.pack_unit ? `${detailMat.pack_size} ${detailMat.base_unit}/${detailMat.pack_unit} (chỉ gợi ý)` : null} />
                    <DRow label="Pallet/EA"          value={detailMat.pallet_per_ea     != null ? `${detailMat.pallet_per_ea}`          : null} />
                    <DRow label="Base Unit"          value={detailMat.base_unit} />
                    <DRow label="Entry Unit"         value={detailMat.entry_unit
                      ? `${detailMat.entry_unit} (1 ${detailMat.entry_unit} = ${detailMat.units_per_carton ?? '?'} ${detailMat.base_unit ?? 'base'})`
                      : detailMat.pack_unit
                        ? `${detailMat.pack_unit} (1 ${detailMat.pack_unit} = ${detailMat.pack_size} ${detailMat.base_unit}) — chỉ gợi ý, số lượng theo ${detailMat.base_unit}`
                        : <span className="text-slate-300">— (không có)</span>} />
                    <DRow label="Khối lượng"         value={detailMat.weight_kg         != null ? `${detailMat.weight_kg} kg`            : null} />
                    <DRow label="HSD"                value={detailMat.shelf_life_days   != null ? `${detailMat.shelf_life_days} ngày`     : null} />
                    <DRow label="Thùng D×R×C"        value={(detailMat.carton_length_mm != null || detailMat.carton_width_mm != null || detailMat.carton_height_mm != null)
                      ? `${detailMat.carton_length_mm ?? '?'} × ${detailMat.carton_width_mm ?? '?'} × ${detailMat.carton_height_mm ?? '?'} mm` : null} />
                    <DRow label="Số lớp xếp tối đa"  value={detailMat.max_stack_layers != null ? `${detailMat.max_stack_layers} lớp` : <span className="text-slate-400">∞ (theo trần xe)</span>} />
                    <DRow label="Chồng khi xếp xá"   value={detailMat.loose_stack_layers != null ? `${detailMat.loose_stack_layers} lớp`
                      : <span className="text-slate-400">Theo số lớp tối đa: {detailMat.max_stack_layers != null ? `${detailMat.max_stack_layers} lớp` : '∞'}</span>} />
                    <DRow label="Xếp trên hàng khác" value={detailMat.stack_on_top ? 'Có (hàng nhẹ được lên nóc)' : 'Không'} />
                    {detailMat.is_semi_finished && (detailMat.base_unit ?? '').toUpperCase() !== 'L' && <DRow label="Quy đổi vào bồn" value={detailMat.liters_per_kg != null ? `1 KG = ${Number(detailMat.liters_per_kg).toLocaleString('vi-VN', { maximumFractionDigits: 4 })} L` : <span className="text-red-600">chưa khai 1 KG = ? L</span>} />}
                    {detailMat.tank_hold_hours != null && <DRow label="Hạn lưu bồn" value={<span title="Sửa ở Sản xuất (MES) → Cài đặt MES">{detailMat.tank_hold_hours} giờ</span>} />}
                  </div>
                </div>
                )}

                {/* Ngoại lệ theo kho */}
                {(detailMat.warehouse_pallet_overrides?.length ?? 0) > 0 && (
                  <div>
                    <p className="text-[10px] font-medium text-slate-500 mb-1.5">Số/pallet theo kho</p>
                    <div className="space-y-1">
                      {(detailMat.warehouse_pallet_overrides ?? []).map((ov, i) => (
                        <div key={i} className="flex justify-between text-xs py-0.5 border-b border-slate-100">
                          <span className="text-slate-500">{whMap[ov.warehouse_id]?.code ?? ov.warehouse_id}</span>
                          <span className="font-semibold tabular-nums">{ov.cartons_per_pallet} {detailPalletUnit}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* HSD ngoại lệ NCC */}
                {(detailMat.supplier_shelf_life_overrides?.length ?? 0) > 0 && (
                  <div>
                    <p className="text-[10px] font-medium text-slate-500 mb-1.5">HSD theo NCC</p>
                    <div className="space-y-1">
                      {(detailMat.supplier_shelf_life_overrides ?? []).map((ov, i) => {
                        const co = allCompanies.find(c => c.id === ov.transport_company_id)
                        return (
                          <div key={i} className="flex justify-between text-xs py-0.5 border-b border-slate-100">
                            <span className="text-slate-500">{co ? `${co.code} – ${co.name}` : ov.transport_company_id}</span>
                            <span className="font-semibold tabular-nums">{ov.shelf_life_days} ngày</span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                {/* Khác */}
                <div>
                  <p className="text-[10px] font-medium text-slate-500 mb-1.5">Thông tin khác</p>
                  <div className="space-y-0">
                    <DRow label="Mã cũ" value={detailMat.old_code} />
                    {detailMat.batch_prefix && <DRow label="Mã tắt (mã lô)" value={detailMat.batch_prefix} />}
                    {detailMat.manufacturer && (
                      <DRow label="Nhà SX" value={`${detailMat.manufacturer.code}${detailMat.manufacturer.name ? ` – ${detailMat.manufacturer.name}` : ''}`} />
                    )}
                    <DRow label="Ghi chú" value={detailMat.notes} />
                  </div>
                </div>

                {/* Audit */}
                <div>
                  <p className="text-[10px] font-medium text-slate-500 mb-1.5">Lịch sử</p>
                  <div className="space-y-0">
                    <DRow label="Người tạo"  value={detailMat.created_by} />
                    <DRow label="Giờ tạo"
                      value={detailMat.created_at
                        ? `${formatTimestampDate(detailMat.created_at)} ${formatTimestampTime(detailMat.created_at)}`
                        : null}
                    />
                    <DRow label="Người sửa"  value={detailMat.updated_by} />
                    <DRow label="Giờ sửa"
                      value={detailMat.updated_at
                        ? `${formatTimestampDate(detailMat.updated_at)} ${formatTimestampTime(detailMat.updated_at)}`
                        : null}
                    />
                  </div>
                </div>
              </div>

              {/* Action buttons — cụm action chuẩn ActionCluster */}
              {(canEdit || canDel) && (
                <div className="shrink-0 border-t px-4 py-3">
                  <ActionCluster items={[
                    ...(canEdit ? [{
                      key: 'edit', icon: Pencil, label: 'Sửa', tip: 'Sửa thông tin mã hàng',
                      primary: true,
                      onClick: () => { openEdit(detailMat); setDetailMat(null) },
                    } satisfies ActionItem] : []),
                    ...(canDel ? [{
                      key: 'delete', icon: Trash2, label: detailMat.is_active ? 'Ẩn' : 'Xóa',
                      tip: detailMat.is_active
                        ? 'Ẩn mã hàng (đánh dấu ẩn, không xóa khỏi hệ thống)'
                        : 'Xóa mã hàng đã ẩn',
                      danger: true, className: 'border-red-200 text-red-600 hover:bg-red-50',
                      onClick: () => { setDeleteTarget(detailMat); setDetailMat(null) },
                    } satisfies ActionItem] : []),
                  ]} />
                </div>
              )}
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* ── Add / Edit Dialog ──────────────────────────────────────────── */}
      <FormSheet
        open={dialogMode !== null}
        onClose={() => setDialogMode(null)}
        title={dialogMode === 'add' ? 'Thêm mã hàng' : `Sửa: ${editing?.material_code}`}
        widthClass="sm:max-w-lg"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setDialogMode(null)} className="text-xs h-7">Hủy</Button>
            <Button size="sm" onClick={handleSave} disabled={saving} className="text-xs h-7">
              {saving ? 'Đang lưu…' : 'Lưu'}
            </Button>
          </>
        }
      >
          <div className="grid gap-3">
            {/* 30/11: Mã + Mô tả + Tên rút gọn đứng ĐẦU form (trước đây nằm dưới các khối cờ — người mới phải cuộn qua khối bán thành phẩm mới thấy ô Mã hàng) */}
            {/* Mã hàng */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Mã hàng *</Label>
              <Input
                className="col-span-2 h-7 text-xs font-mono"
                value={form.material_code}
                onChange={e => setField('material_code', e.target.value)}
                disabled={dialogMode === 'edit'}
                placeholder="Vd: 220000270"
              />
            </div>

            {/* Mô tả */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Mô tả *</Label>
              <Input
                className="col-span-2 h-7 text-xs"
                value={form.material_description}
                onChange={e => setField('material_description', e.target.value)}
                placeholder="Tên đầy đủ của hàng hóa"
              />
            </div>

            {/* Tên rút gọn */}
            <div className="grid grid-cols-3 items-start gap-2">
              <Label className="text-xs pt-1.5">Tên rút gọn</Label>
              <div className="col-span-2">
                <Input
                  className="h-7 text-xs"
                  value={form.custom_short_name}
                  onChange={e => setField('custom_short_name', e.target.value)}
                  placeholder="Để trống = tự tạo từ mô tả"
                />
                <p className="text-[10px] text-slate-400 mt-0.5 truncate">→ {shortNamePreview}</p>
              </div>
            </div>

            {/* Cờ MÃ PHI HÀNG HÓA — ngay dưới Mã + Tên: tích thì chỉ cần Mã + Tên, loại khỏi mọi tác vụ kho */}
            <label className="flex items-start gap-2 cursor-pointer rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2">
              <input type="checkbox" checked={nonStock} onChange={e => setNonStock(e.target.checked)} className="h-4 w-4 mt-0.5 rounded accent-amber-600 shrink-0" />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-amber-800">Mã phi hàng hóa (chiết khấu / dịch vụ)</span>
                <span className="block text-[11px] text-amber-700 leading-snug">Chỉ cần khai Mã + Tên. Mã này bị LOẠI khỏi Xuất / Nhập / Tồn và mọi thao tác kho (vd 910000060 chiết khấu).</span>
              </span>
            </label>

            {/* Cờ PALLET MANG HÀNG (Loscam…) — user 22/07: dòng pallet trong đơn CHÍNH LÀ pallet chứa hàng
                bên trên → không cộng vào đếm Pallet của chuyến (tránh double); vẫn tính ở Tổng (k QR). */}
            {!nonStock && !semiFinished && (
            <label className="flex items-start gap-2 cursor-pointer rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2">
              <input type="checkbox" checked={palletCarrier} onChange={e => setPalletCarrier(e.target.checked)} className="h-4 w-4 mt-0.5 rounded accent-sky-600 shrink-0" />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-slate-700">Mã là PALLET mang hàng (Loscam…)</span>
                <span className="block text-[11px] text-slate-500 leading-snug">Chính là pallet chứa hàng bên trên — KHÔNG cộng vào đếm Pallet của chuyến xuất (tránh double); vẫn tính ở Tổng (k QR).</span>
              </span>
            </label>
            )}
            {/* Màu vẽ pallet trên sơ đồ xếp xe — mỗi DẠNG pallet 1 màu (user 26/08). Chỉ hiện khi
                đã tick "là PALLET": mã thường không có màu để khỏi ai thắc mắc ô này làm gì. */}
            {!nonStock && palletCarrier && (
              <div className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 -mt-1">
                <Label className="text-xs text-slate-700 shrink-0">Màu pallet trên sơ đồ xếp xe</Label>
                <input type="color" value={palletColor || '#1d4ed8'}
                  onChange={e => setPalletColor(e.target.value)}
                  className="h-7 w-10 rounded border border-slate-300 cursor-pointer bg-white p-0.5" />
                {palletColor ? (
                  <button type="button" className="text-[10px] text-slate-400 hover:text-slate-600 underline"
                    onClick={() => setPalletColor('')}>Dùng màu mặc định</button>
                ) : (
                  <span className="text-[10px] text-slate-400">mặc định — xanh Loscam</span>
                )}
              </div>
            )}

            {/* Cờ BÁN THÀNH PHẨM (C117, user chốt 16/11) — dịch trộn từ nhiều NVL theo định mức, vào bồn chờ chiết rót.
                Ô "Mã bán thành phẩm" của Sản xuất (Mở mẻ · Định mức · Hạn lưu bồn) CHỈ liệt kê mã đã tích ô này. */}
            {!nonStock && !palletCarrier && (
            <label className="flex items-start gap-2 cursor-pointer rounded-md border border-violet-200 bg-violet-50 px-2.5 py-2">
              <input type="checkbox" checked={semiFinished} onChange={e => { setSemiFinished(e.target.checked); if (e.target.checked && !['KG', 'L'].includes(form.base_unit.trim().toUpperCase())) setField('base_unit', 'KG') }} className="h-4 w-4 mt-0.5 rounded accent-violet-600 shrink-0" />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-violet-800">Mã là BÁN THÀNH PHẨM (dịch trộn, vào bồn)</span>
                <span className="block text-[11px] text-violet-700 leading-snug">Chỉ mã này mới mở mẻ và khai định mức được. Base Unit phải là KG hoặc L.</span>
              </span>
            </label>
            )}
            {/* 29/11 QUY TRÌNH BỒN của mã bán thành phẩm — bật cờ là khai luôn (người không có quyền Cài đặt MES: xem, không sửa) */}
            {semiFinished && !nonStock && !palletCarrier && (
              <div className="rounded-md border border-violet-200 px-2.5 py-2 grid gap-2.5" data-testid="material-btp-routes">
                {editing?.dich_parent_id && <p className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900" data-testid="material-dich-of">Đây là <b>mã dịch</b> — mã con của <b className="font-mono">{dichParentOf(editing.dich_parent_id) ?? 'một mã bán thành phẩm'}</b>. Mẻ dịch đi theo nhánh Dịch trong quy trình bồn của mã đó.</p>}
                {form.base_unit.trim().toUpperCase() !== 'L' && (
                  <div className="grid grid-cols-3 items-start gap-2">
                    <Label className="text-xs pt-1.5">1 KG = ? L *</Label>
                    <div className="col-span-2">
                      <Input className="h-7 text-xs w-28" inputMode="decimal" value={litersPerKg} disabled={!canDich} onChange={e => setLitersPerKg(e.target.value)} placeholder="vd 0,97" aria-label="Quy đổi 1 KG ra lít" data-testid="material-liters-per-kg" />
                      <p className="text-[10px] text-slate-500 mt-0.5">Bồn tính lít — mở mẻ quy đổi theo số này, sửa được trên từng mẻ. Base Unit là L thì không cần khai.</p>
                    </div>
                  </div>
                )}
                {!editing?.dich_parent_id && <>
                  <div className="grid grid-cols-3 items-start gap-2">
                    <Label className="text-xs pt-1.5">Quy trình bồn *</Label>
                    <div className="col-span-2">
                      <BtpRoutePicker routes={btpRouteList} disabled={!canMesConfig} picked={btpPicked} onPicked={setBtpPicked} def={btpDef} onDef={setBtpDef} />
                      {!canMesConfig && <p className="text-[10px] text-amber-700 mt-0.5">Cần quyền Cài đặt MES để gán — nhờ người có quyền (Cài đặt MES → Quy trình theo mã).</p>}
                    </div>
                  </div>
                  {(dialogMode === 'edit' && editing) || canDich
                    ? <>
                        {dialogMode === 'edit' && editing
                          ? <DichCodesBox parent={editing} canEdit={canDich} />
                          : <DichCodesBox parent={null} canEdit={canDich} drafts={dichDrafts} onDrafts={setDichDrafts} baseUnit={form.base_unit} parentCode={form.material_code} />}
                        {(dialogMode === 'edit' && editing ? (btpRows.find(r => r.material_id === editing.id)?.dich_codes.length ?? 0) > 0 || dichRequired : dichDrafts.length > 0) && <label className={`flex items-center gap-2 ${canDich ? 'cursor-pointer' : 'opacity-70'}`} data-testid="material-dich-required">
                          <input type="checkbox" checked={dichRequired} disabled={!canDich} onChange={e => setDichRequired(e.target.checked)} className="h-4 w-4 rounded accent-amber-600 shrink-0" />
                          <span className="text-xs font-medium text-slate-800">Mở mẻ mã này bắt buộc có mẻ dịch</span>
                          <InfoTip tip={"Dùng cho mã luôn sản xuất CÙNG dịch (vd SP thạch = mẻ base + mẻ dịch thạch). Bật ô này thì: form Mở mẻ tự bật sẵn phần \"Mở kèm mẻ dịch\", và mẻ BTP chưa có mẻ dịch thì chưa nạp bồn được. Mẻ nào thật sự không cần dịch, QA tắt trên mẻ đó. Đây KHÔNG phải phiếu theo dõi \"Dịch thạch\" — phiếu theo dõi chọn ở form Mở mẻ, mẫu phiếu khai ở Cài đặt MES."} />
                        </label>}
                      </>
                    : <p className="text-[11px] text-slate-500" data-testid="material-dich-later">Mã dịch (nếu có) do người có quyền "Khai mã dịch" thêm sau.</p>}
                </>}
                {!canDich && <p className="text-[11px] text-amber-700" data-testid="material-dich-noperm">Quy đổi lít và mã dịch cần quyền "Khai mã dịch" của Sản xuất (Phó phòng QA · Trưởng phòng QA) — bạn chỉ xem.</p>}
              </div>
            )}

            {/* Các field vận hành kho — ẨN khi mã phi hàng hóa (chỉ cần Mã + Tên) */}
            {!nonStock && (<>
            {/* Loại hàng — từ WMS Settings (SingleSelect chuẩn: có ô tìm) */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Loại hàng{semiFinished ? '' : ' *'}</Label>
              <div className="col-span-2">
                <SingleSelect
                  options={categories.map(c => ({ value: c, label: c }))}
                  value={form.category}
                  onChange={v => setField('category', v)}
                  placeholder="Chọn loại hàng"
                  searchPlaceholder="Tìm loại hàng…"
                  triggerClassName="h-7 w-full text-xs"
                />
              </div>
            </div>

            {/* Loại SP (product_type) */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Loại SP</Label>
              <Input className="col-span-2 h-7 text-xs" value={form.product_type} onChange={e => setField('product_type', e.target.value)} placeholder="Vd: UHT, SCA, POSM (tùy chọn)" />
            </div>

            {!btpForm && (<>
            {/* Số / pallet mặc định — tính theo đơn vị quy cách nếu có (thùng / bao), không thì theo đơn vị gốc (27/11) */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">{palletUnitCap}/pallet{semiFinished ? '' : ' *'}</Label>
              <Input type="number" min={1} className="col-span-2 h-7 text-xs" value={form.cartons_per_pallet} onChange={e => setField('cartons_per_pallet', e.target.value)} placeholder="Mặc định cho mọi kho" />
            </div>
            {palletUnitHint && (
              <div className="grid grid-cols-3 items-center gap-2">
                <div />
                <p className={`col-span-2 text-[11px] ${palletUnitHint.bad ? 'text-red-600' : 'text-amber-700'}`} data-testid="pallet-unit-hint">{palletUnitHint.text}</p>
              </div>
            )}

            {/* Ngoại lệ theo kho */}
            <div className="grid grid-cols-3 items-start gap-2">
              <Label className="text-xs pt-1.5">Ngoại lệ kho</Label>
              <div className="col-span-2 space-y-1.5">
                {overrides.map((ov, i) => (
                  <div key={i} className="flex gap-1.5 items-center">
                    <WarehouseSingleSelect
                      warehouses={warehouses
                        .filter(w => !usedWhIds.has(w.id) || w.id === ov.warehouse_id)
                        .map(w => ({ id: w.id, name: w.code ?? w.name }))}
                      value={ov.warehouse_id}
                      onChange={v => setOverrideField(i, 'warehouse_id', v)}
                      placeholder="Kho"
                      triggerClassName="flex-1 min-w-0"
                    />
                    <Input type="number" min={1} className="w-16 h-7 text-xs" value={ov.cartons_per_pallet} onChange={e => setOverrideField(i, 'cartons_per_pallet', e.target.value)} placeholder="Số T" />
                    <button onClick={() => removeOverride(i)} className="text-slate-400 hover:text-red-500 shrink-0">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {overrides.length < warehouses.length && (
                  <button onClick={addOverride} className="flex items-center gap-1 text-[10px] text-blue-500 hover:text-blue-700">
                    <PlusCircle className="h-3 w-3" />Thêm ngoại lệ kho
                  </button>
                )}
                {overrides.length === 0 && (
                  <p className="text-[10px] text-slate-400">Áp dụng số mặc định cho mọi kho</p>
                )}
              </div>
            </div>

            </>)}
            {/* Base Unit — đơn vị GỐC lưu trữ/tính toán (bắt buộc). Danh mục: Cài đặt WMS → Đơn vị tính. */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Base Unit *</Label>
              <div className="col-span-2">
                <SingleSelect
                  options={withCurrent(btpForm ? baseUnitOpts.filter(o => ['KG', 'L'].includes(String(o.value).toUpperCase())) : baseUnitOpts, form.base_unit)}
                  value={form.base_unit}
                  onChange={v => setField('base_unit', v)}
                  placeholder={btpForm ? 'KG hoặc L' : 'Chọn Base Unit (HOP/BT/KG/EA…)'}
                  searchPlaceholder="Tìm đơn vị…"
                  triggerClassName="h-7 w-full text-xs"
                />
              </div>
            </div>

            {!btpForm && (<>
            {/* Entry Unit — đơn vị nhập/thùng (tùy chọn). Phải KHÁC Base Unit. */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Entry Unit</Label>
              <div className="col-span-2">
                <SingleSelect
                  options={[{ value: '', label: '— Không có (mã lẻ theo Base) —' }, ...withCurrent(entryUnitOpts, form.entry_unit)]}
                  value={form.entry_unit}
                  onChange={v => setField('entry_unit', v)}
                  placeholder="— Không có —"
                  searchPlaceholder="Tìm đơn vị…"
                  triggerClassName="h-7 w-full text-xs"
                />
              </div>
            </div>

            {/* EA/thùng — hệ số 1 Entry = N Base (chỉ cần khi có Entry Unit) */}
            {form.entry_unit.trim() && (
              <div className="grid grid-cols-3 items-center gap-2">
                <Label className="text-xs">1 {form.entry_unit.trim()} = ? {form.base_unit.trim() || 'Base'} *</Label>
                <Input type="number" min={1} className="col-span-2 h-7 text-xs" value={form.units_per_carton} onChange={e => setField('units_per_carton', e.target.value)} placeholder="Số Base trong 1 Entry" />
              </div>
            )}

            {/* Dòng quy đổi — 1 Entry Unit = EA/thùng × Base Unit */}
            {form.entry_unit.trim() && Number(form.units_per_carton) > 0 && form.base_unit.trim() && (
              <div className="grid grid-cols-3 items-center gap-2">
                <div />
                <p className="col-span-2 text-[11px] text-slate-500" data-testid="entry-unit-note">
                  1 <b className="font-mono">{form.entry_unit.trim()}</b> = <b className="tabular-nums">{form.units_per_carton}</b> <b className="font-mono">{form.base_unit.trim()}</b>
                  {/* 27/11: đơn vị gốc là đơn vị đo ⇒ chỉ là gợi ý (user: "key 1000 kg giữ 1000 kg, chỉ gợi ý 50 bao") */}
                  {formPackHint && <> — chỉ gợi ý; số lượng, số / pallet vẫn theo <b className="font-mono">{form.base_unit.trim()}</b></>}
                </p>
              </div>
            )}

            {/* Pallet/EA — quy đổi tồn EA → pallet (bắt buộc theo cờ Loại kho) */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Pallet/EA{needsPalletPerEa(form.category, whTypeMeta) && ' *'}</Label>
              <Input inputMode="decimal" className="col-span-2 h-7 text-xs" value={form.pallet_per_ea} onChange={e => setField('pallet_per_ea', sanitizeDecimalInput(e.target.value, decSep))} placeholder={`1 EA = ? pallet (vd ${decHint})`} />
            </div>

            {/* KG */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">KG</Label>
              <Input inputMode="decimal" className="col-span-2 h-7 text-xs" value={form.weight_kg} onChange={e => setField('weight_kg', sanitizeDecimalInput(e.target.value, decSep))} placeholder="Khối lượng (kg/thùng)" />
            </div>

            {/* Kích thước thùng carton (mm) — phục vụ sơ đồ xếp xe 3D */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Thùng D×R×C (mm)</Label>
              <div className="col-span-2 flex items-center gap-1.5">
                <Input inputMode="decimal" className="h-7 text-xs" value={form.carton_length_mm} onChange={e => setField('carton_length_mm', sanitizeDecimalInput(e.target.value, decSep))} placeholder="Dài" />
                <span className="text-slate-400 text-xs">×</span>
                <Input inputMode="decimal" className="h-7 text-xs" value={form.carton_width_mm} onChange={e => setField('carton_width_mm', sanitizeDecimalInput(e.target.value, decSep))} placeholder="Rộng" />
                <span className="text-slate-400 text-xs">×</span>
                <Input inputMode="decimal" className="h-7 text-xs" value={form.carton_height_mm} onChange={e => setField('carton_height_mm', sanitizeDecimalInput(e.target.value, decSep))} placeholder="Cao" />
              </div>
            </div>

            {/* Luật xếp chồng (xếp xe 3D): số lớp tối đa + hàng nhẹ được lên nóc hàng khác */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Số lớp xếp tối đa</Label>
              <div className="col-span-2 flex items-center gap-3">
                <Input type="number" min={1} className="h-7 text-xs w-24" value={form.max_stack_layers} onChange={e => setField('max_stack_layers', e.target.value)} placeholder="∞" />
                <label className="flex items-center gap-1.5 text-xs cursor-pointer select-none">
                  <input type="checkbox" checked={stackOnTop} onChange={e => setStackOnTop(e.target.checked)} className="h-3.5 w-3.5 rounded accent-blue-600" />
                  Xếp trên hàng khác (hàng nhẹ)
                </label>
              </div>
            </div>
            {/* Xe XÁ chồng được cao hơn trên pallet (sữa 110ml: pallet 14 lớp, xá 28) — trống = như số lớp tối đa */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Chồng khi xếp xá</Label>
              <Input type="number" min={1} className="col-span-2 h-7 text-xs w-24" value={form.loose_stack_layers}
                onChange={e => setField('loose_stack_layers', e.target.value)}
                placeholder={`Theo số lớp tối đa: ${form.max_stack_layers || '∞'}`} />
            </div>

            {/* HSD */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">
                HSD (ngày){needsShelfLife(form.category, whTypeMeta) && ' *'}
              </Label>
              <Input type="number" min={0} className="col-span-2 h-7 text-xs" value={form.shelf_life_days} onChange={e => setField('shelf_life_days', e.target.value)} placeholder="Số ngày hạn sử dụng" />
            </div>

            {/* Mã tắt (mã lô) — chỉ ĐV2 tem `;`: 2 ký tự đầu mã lô để sinh tem (vd TA → TA260705A018) */}
            {isV2Format && (
              <div className="grid grid-cols-3 items-center gap-2">
                <Label className="text-xs">Mã tắt (mã lô)</Label>
                <div className="col-span-2">
                  <Input maxLength={2} className="h-7 text-xs uppercase w-24" value={form.batch_prefix}
                    onChange={e => setField('batch_prefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                    placeholder="TA" />
                  <p className="text-[10px] text-slate-400 mt-0.5">2 ký tự đầu mã lô khi sinh tem (;) — khớp mã lô kế toán, vd <b>TA</b> → TA260705A018.</p>
                </div>
              </div>
            )}

            {/* HSD ngoại lệ theo NCC */}
            <div className="grid grid-cols-3 items-start gap-2">
              <Label className="text-xs pt-1.5">HSD theo NCC</Label>
              <div className="col-span-2 space-y-1.5">
                {supplierOverrides.map((ov, i) => (
                  <div key={i} className="flex gap-1.5 items-center">
                    <Select value={ov.transport_company_id || '__none__'} onValueChange={v => setSupplierOverrideField(i, 'transport_company_id', v === '__none__' ? '' : v)}>
                      <SelectTrigger className="h-7 text-xs flex-1 min-w-0">
                        <SelectValue placeholder="NCC" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__" className="text-xs text-slate-400">— Chọn NCC —</SelectItem>
                        {/* Cho phép TRÙNG NCC: 1 NCC khai nhiều shelflife (vd 100 & 200 ngày) */}
                        {nccList.map(c => (
                          <SelectItem key={c.id} value={c.id} className="text-xs">{c.code} – {c.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input type="number" min={1} className="w-20 h-7 text-xs" value={ov.shelf_life_days} onChange={e => setSupplierOverrideField(i, 'shelf_life_days', e.target.value)} placeholder="Ngày" />
                    <button onClick={() => removeSupplierOverride(i)} className="text-slate-400 hover:text-red-500 shrink-0">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {nccList.length > 0 && (
                  <button onClick={addSupplierOverride} className="flex items-center gap-1 text-[10px] text-blue-500 hover:text-blue-700">
                    <PlusCircle className="h-3 w-3" />Thêm Ngoại lệ NCC
                  </button>
                )}
                {nccList.length === 0 && (
                  <p className="text-[10px] text-slate-400">Chưa có NCC nào trong TMS Settings</p>
                )}
                {supplierOverrides.length === 0 && nccList.length > 0 && (
                  <p className="text-[10px] text-slate-400">Áp dụng HSD mặc định cho mọi NCC</p>
                )}
              </div>
            </div>
            </>)}
            </>)}

            {/* Mã cũ */}
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Mã cũ</Label>
              <Input className="col-span-2 h-7 text-xs font-mono" value={form.old_code} onChange={e => setField('old_code', e.target.value)} placeholder="Mã trước đây (nếu có)" />
            </div>

            {/* Ghi chú */}
            <div className="grid grid-cols-3 items-start gap-2">
              <Label className="text-xs pt-1.5">Ghi chú</Label>
              <Input className="col-span-2 h-7 text-xs" value={form.notes} onChange={e => setField('notes', e.target.value)} placeholder="Ghi chú thêm (tùy chọn)" />
            </div>

            {/* Quản tồn — chọn cách theo dõi tồn (SingleSelect cho rõ); ẩn với mã phi hàng hóa */}
            {!nonStock && !btpForm && (
            <div className="grid grid-cols-3 items-center gap-2">
              <Label className="text-xs">Quản tồn</Label>
              <div className="col-span-2">
                <SingleSelect
                  options={[
                    { value: 'qr',  label: 'Quản theo QR từng pallet' },
                    { value: 'qty', label: 'Không quản QR (theo số lượng)' },
                  ]}
                  value={noQr ? 'qty' : 'qr'}
                  onChange={v => setNoQr(v === 'qty')}
                  searchable={false}
                  triggerClassName="h-7 w-full text-xs"
                />
              </div>
            </div>
            )}

            {/* Trạng thái (edit only) */}
            {dialogMode === 'edit' && (
              <div className="grid grid-cols-3 items-center gap-2">
                <Label className="text-xs">Trạng thái</Label>
                <label className="col-span-2 flex items-center gap-2 text-xs cursor-pointer">
                  <div
                    onClick={() => setEditActive(v => !v)}
                    className={`w-3.5 h-3.5 border rounded flex items-center justify-center cursor-pointer transition-colors
                      ${editActive ? 'bg-blue-600 border-blue-600' : 'border-slate-300 bg-white hover:border-blue-400'}`}
                  >
                    {editActive && <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} />}
                  </div>
                  <span>{editActive ? 'Đang dùng' : 'Ẩn'}</span>
                </label>
              </div>
            )}

            {formError && (
              <p className="text-xs text-red-500 text-center bg-red-50 rounded p-2">{formError}</p>
            )}
          </div>
      </FormSheet>

      {/* ── Single delete confirm ──────────────────────────────────────── */}
      <Dialog open={!!deleteTarget} onOpenChange={open => !open && setDeleteTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base">Xác nhận ẩn mã hàng</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-600 py-1">
            Ẩn mã hàng <span className="font-mono font-semibold">{deleteTarget?.material_code}</span>?<br />
            <span className="text-xs text-slate-400">Hàng hóa sẽ bị đánh dấu ẩn, không xóa khỏi hệ thống.</span>
          </p>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)} className="text-xs h-7">Hủy</Button>
            <Button variant="destructive" size="sm" onClick={handleDelete} disabled={deleting} className="text-xs h-7">
              {deleting ? 'Đang ẩn…' : 'Ẩn'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Bulk delete confirm ────────────────────────────────────────── */}
      <Dialog open={bulkDeleteOpen} onOpenChange={open => !open && setBulkDeleteOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base">Ẩn {selected.size} mã hàng</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-600 py-1">{selected.size} mã hàng đã chọn sẽ bị ẩn. Tiếp tục?</p>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setBulkDeleteOpen(false)} className="text-xs h-7">Hủy</Button>
            <Button variant="destructive" size="sm" onClick={handleBulkDelete} disabled={bulkDeleting} className="text-xs h-7">
              {bulkDeleting ? 'Đang ẩn…' : `Ẩn ${selected.size} mã`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Bulk no-QR confirm ────────────────────────────────────────── */}
      <Dialog open={bulkQrOpen} onOpenChange={open => !open && setBulkQrOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base">Không theo dõi QR — {selected.size} mã hàng</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-600 py-1">{selected.size} mã hàng sẽ được đánh dấu "Không theo dõi QR code". Tiếp tục?</p>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setBulkQrOpen(false)} className="text-xs h-7">Hủy</Button>
            <Button size="sm" onClick={handleBulkNoQr} disabled={bulkQrSaving} className="text-xs h-7 bg-amber-500 hover:bg-amber-600 text-white">
              {bulkQrSaving ? 'Đang lưu…' : `Xác nhận ${selected.size} mã`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Bulk sửa quy cách xếp xe (D×R×C + số lớp + hàng nhẹ) ─────────── */}
      <Dialog open={bulkPackOpen} onOpenChange={open => !open && !bulkPackSaving && setBulkPackOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base">Quy cách xếp xe — {selected.size} mã hàng</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <p className="text-xs text-slate-500">Chỉ ô CÓ GIÁ TRỊ được áp cho {selected.size} mã đã chọn — ô bỏ trống giữ nguyên từng mã.</p>
            <div className="space-y-1">
              <Label className="text-xs">Thùng D×R×C (mm)</Label>
              <div className="flex items-center gap-1.5">
                <Input type="number" min={0} step="0.1" className="h-8 text-xs" value={bulkPack.l} onChange={e => setBulkPack(p => ({ ...p, l: e.target.value }))} placeholder="Dài" />
                <span className="text-slate-400 text-xs">×</span>
                <Input type="number" min={0} step="0.1" className="h-8 text-xs" value={bulkPack.w} onChange={e => setBulkPack(p => ({ ...p, w: e.target.value }))} placeholder="Rộng" />
                <span className="text-slate-400 text-xs">×</span>
                <Input type="number" min={0} step="0.1" className="h-8 text-xs" value={bulkPack.h} onChange={e => setBulkPack(p => ({ ...p, h: e.target.value }))} placeholder="Cao" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Số lớp xếp tối đa</Label>
                <Input type="number" min={1} className="h-8 text-xs" value={bulkPack.layers} onChange={e => setBulkPack(p => ({ ...p, layers: e.target.value }))} placeholder="Giữ nguyên" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Hàng nhẹ (xếp trên hàng khác)</Label>
                <select value={bulkPack.onTop} onChange={e => setBulkPack(p => ({ ...p, onTop: e.target.value }))}
                  className="w-full h-8 text-xs border border-input rounded-md px-2 bg-white">
                  <option value="">Giữ nguyên</option>
                  <option value="1">Bật — được xếp lên nóc</option>
                  <option value="0">Tắt</option>
                </select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setBulkPackOpen(false)} disabled={bulkPackSaving} className="text-xs h-7">Hủy</Button>
            <Button size="sm" onClick={handleBulkPack} disabled={bulkPackSaving || !bulkPackHasChange} className="text-xs h-7">
              {bulkPackSaving ? 'Đang lưu…' : `Áp cho ${selected.size} mã`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {showUpload && (
        <UploadExcelDialog
          title="Upload Mã hàng từ Excel"
          hint={'Còn 1 dòng lỗi là KHÔNG ghi gì — sửa file rồi upload lại (không sợ nhập dở dang). '
              + 'Mã mới → thêm (đủ ô bắt buộc như form: Tên hàng, Loại hàng, Base Unit, Thùng/Pallet, HSD / Pallet-EA nếu Loại kho bắt). Mã đã có → cập nhật ô có giá trị, ô trống giữ nguyên. '
              + 'Mã có Entry Unit thì bắt buộc điền "Đv/Thùng"; Loại hàng phải có sẵn trong danh mục Loại kho.'}
          onClose={() => setShowUpload(false)}
          onDownloadTemplate={downloadMaterialTemplate}
          onUpload={(file, preflight) => uploadMaterials.mutateAsync({ file, preflight })}
        />
      )}
    </div>
  )
}
