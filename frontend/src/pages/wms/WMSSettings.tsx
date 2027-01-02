import { useState, useEffect, useMemo, useRef } from 'react'
import type { AxiosError } from 'axios'
import { Plus, Pencil, Trash2, Warehouse, Tag, Settings2, MapPin, X, Clock, ShieldCheck, GripVertical, SlidersHorizontal, Ruler, Cog, ChevronUp, ChevronDown, Thermometer, Undo2 } from 'lucide-react'
import { useConfirmDialog, confirmDialog } from '@/components/shared/ConfirmDialog'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { ResizableTable } from '@/components/shared/ResizableTable'
import { formatDateTime } from '@/utils/formatters'
import { v2MachineChar } from '@/utils/palletLabelCode'
import { Button }   from '@/components/ui/button'
import { Input }    from '@/components/ui/input'
import { Label }    from '@/components/ui/label'
import { Badge }    from '@/components/ui/badge'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SettingsGroup, SettingRow } from '@/components/shared/SettingRow'
import { MobileSurfaceSettings, msfDraftOf, msfDirty as isMsfDirty, msfValueOf, type MobileSurfaceDraft } from '@/components/wms/MobileSurfaceSettings'
import { parseMobileSurface } from '@/config/mobileSurface'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { OwnChip, PickWarehouse, ScopeBadge, ScopeLead } from '@/components/shared/ScopeBadge'
import type { ScopeKey } from '@/config/settingScopes'
import { settingsWarehouse } from '@/utils/settingsWarehouse'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { toast } from '@/components/ui/use-toast'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { FormSheet } from '@/components/shared/FormSheet'
import { GeoPicker } from '@/components/shared/GeoPicker'
import { SETTINGS_GRID, SettingGroup, SettingLabel, SettingField, SettingNum, SettingSaveBar } from '@/components/shared/SettingsForm'
import type { ScanCodeTypes } from '@/utils/scanEngine'
import { InfoTip } from '@/components/shared/InfoTip'
import { LINKED_CAMS, LINKED_CAM_KEYS } from '@/utils/cognexCam'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SearchInput } from '@/components/shared/SearchInput'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { OutboundStrategyFields, InboundStrategyFields, STRATEGY_EMPTY, type StrategyValue } from '@/components/wms/StrategyFields'
import { MultiSelectFilter } from '@/components/shared/MultiSelectFilter'
import { WarehouseMultiSelect } from '@/components/shared/WarehouseMultiSelect'
import {
  useWarehouses, useCreateWarehouse, useUpdateWarehouse, useDeleteWarehouse, useSetWarehouseLocation, useGeocodeWarehouse,
  useWarehouseTypes, useAddWarehouseType, useUpdateWarehouseType, useDeleteWarehouseType,
  useWarehouseZones, useCreateWarehouseZone, useUpdateWarehouseZone, useDeleteWarehouseZone,
  useImportShifts, useCreateImportShift, useUpdateImportShift,
  useQAStatuses, useCreateQAStatus, useUpdateQAStatus,
  useSystemSettings, useUpdateSystemSetting, useDataArchives,
  useMachines, useCreateMachine, useUpdateMachine, useDeleteMachine, type WarehouseMachine,
  useUnits, useAddUnit, useUpdateUnit, useDeleteUnit, useUnitMeasureImpact,
  useStorageConditions, useAddStorageCondition, useUpdateStorageCondition, useDeleteStorageCondition, conditionLabel,
  useVehicleModels, useCustomers,
  useWhTypeConfigs, useSaveWhTypeConfigs, type WhTypeConfig,
  type WarehouseZone, type UnitRow, type UnitRole, type StorageConditionRow,
  useReturnReasons, useSaveReturnReason, useDeleteReturnReason, type ReturnReasonRow,
} from '@/api/hooks'
import { can, isAdmin, type ModulePermissions } from '@/config/permissions'
import { useAuthStore } from '@/stores/authStore'
import { useSharedEdit } from '@/hooks/useSharedEdit'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { useScopedWhTypes } from '@/hooks/useUserScope'
import { WH_BADGE_COLORS, whTypeBadgeCls, type WhTypeMeta } from '@/utils/cargoCategory'
import { computedHolidaysOf } from '@/utils/vnHolidays'

function apiMsg(err: unknown) {
  return (err as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? String(err)
}

// ─── Tab Hệ thống (SystemSetting — cờ hành vi per-DB, multi-tenant silo) ─────
// Cờ theo KHÁC BIỆT giữa các đơn vị, không theo tên đơn vị. Sổ cờ: backend systemSettingController.

// `sub` để NGẮN — trong lưới 3 cột menu chỉ rộng ~450px, chuỗi dài sẽ nuốt chỗ của nhãn chính.
// Ví dụ đầy đủ nằm ở tooltip ⓘ của nhãn (chuẩn form cấu hình: diễn giải vào tooltip).
// Nguồn nạp dòng DO SAP (22/09) — mirror SAP_DO_SOURCES của BE (utils/settings.ts)
const SAP_SRC_OPTS = [
  { value: 'BOTH',  label: 'VL06O + ZSD02 (đối chiếu)', sub: 'nhận cả hai — giai đoạn chuyển' },
  { value: 'ZSD02', label: 'Chỉ ZSD02',                 sub: 'cửa VL06O đóng (409)' },
  { value: 'VL06O', label: 'Chỉ VL06O (đường lui)',     sub: 'cửa ZSD02 đóng' },
]
// 03/10 tối: file ZSD02 phải phủ NGÀY TẠO của đơn chưa đi (user: "có 1 switch Bắt buộc / Nhắc nhở")
const LABEL_FORMAT_OPTS = [
  { value: 'underscore', label: 'Tem gạch dưới ( _ )', sub: 'ddmmyy_Mã_ChuKỳ_…' },
  { value: 'semicolon',  label: 'Tem chấm phẩy ( ; )', sub: 'Mã;QA;Lô;NSX;HSD…' },
]

const DEC_SEP_OPTS = [
  { value: 'dot',   label: 'Dấu chấm ( . )',  sub: '1.5 kg' },
  { value: 'comma', label: 'Dấu phẩy ( , )',  sub: '1,5 kg' },
]

// Cờ xác nhận giao hàng — quyết định xuất kho có tạo booking TMS (Chuyển kho) không + theo hình thức kho nhận nào.
const DC_ENABLED_OPTS = [
  { value: 'on',  label: 'Có xác nhận giao hàng',    sub: 'tạo booking Chuyển kho' },
  { value: 'off', label: 'Không xác nhận giao hàng', sub: 'không tạo booking' },
]
const DC_MODE_OPTS = [
  { value: 'QR',    label: 'Kho QR (tồn kho QR)' },
  { value: 'QTY',   label: 'Kho QTY / QTY theo date (tồn số lượng)' },
  { value: 'NONE',  label: 'Kho NONE (tài xế tự hoàn thành)' },
  // "Khách ngoài" (OTHER) gỡ 20/10 (user: "không phù hợp thì bỏ đi"): giao cho khách = tài xế bấm "Đã giao" trên lệnh VC
]
type DeliveryConf = { enabled: boolean; modes: string[] }
function parseDc(v: unknown): DeliveryConf {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as { enabled?: unknown; modes?: unknown }
    return {
      enabled: o.enabled === true,
      modes: Array.isArray(o.modes) ? o.modes.filter((m): m is string => typeof m === 'string' && DC_MODE_OPTS.some(x => x.value === m)) : [],
    }
  }
  return { enabled: true, modes: ['QR', 'QTY'] }   // mặc định = hành vi đơn vị 1
}

// ── Tham số vận hành (đợt 2 chống hardcode 13/08) — MIRROR mặc định BE utils/settings.ts ──
// ledger / logs / sap_lines / sap_raw (20/10): 0 = giữ mãi; bật thì trong khoảng RET_ARCHIVE_RANGE (MIRROR RETENTION_ARCHIVE_RANGE của BE)
const RET_DEFAULT = { photos: 60, feed: 3, error_logs: 30, ledger: 0, logs: 0, sap_lines: 0, sap_raw: 0 }
const RET_ARCHIVE_RANGE = { ledger: [180, 3650], logs: [180, 3650], sap_lines: [365, 3650], sap_raw: [7, 365] } as const
const CYC_DEFAULT = { A: 7, B: 30, C: 90, window_days: 30 }
const INB_WINDOW_DEFAULT = 2
const PACK_MAX_DEFAULT = 10
// mirror DASHBOARD_CACHE_SECONDS_DEFAULT của BE (utils/settings.ts)
const DASH_CACHE_DEFAULT = 300
const MON_CACHE_DEFAULT = 30    // mirror MONITOR_CACHE_SECONDS_DEFAULT của BE
function numRec<T extends Record<string, number>>(v: unknown, def: T): T {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...def }
  const o = v as Record<string, unknown>
  const out = { ...def }
  for (const k of Object.keys(def) as (keyof T)[]) {
    const n = Number(o[k as string])
    if (Number.isFinite(n) && n > 0) out[k] = n as T[keyof T]
  }
  return out
}
const recToStr = (o: Record<string, number>): Record<string, string> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))
// Ô nhập phải ra SỐ NGUYÊN trong khoảng — trả null để chặn trước khi gửi (BE vẫn là chốt cuối)
const intIn = (s: string, min: number, max: number): number | null => {
  const n = Number(s)
  return Number.isInteger(n) && n >= min && n <= max ? n : null
}

// ── org_profile (đợt 3 chống hardcode 14/08) — nhận diện & tham số RIÊNG của đơn vị.
// MIRROR mặc định BE ORG_PROFILE_DEFAULT: chưa cấu hình = đúng giá trị đang chạy của đơn vị 1.
interface OrgProfileDraft { contact_email: string; nmsx_alias: string; l: string; w: string; h: string }
interface OrgProfileValue {
  contact_email: string
  nmsx_alias: Record<string, string>
  assumed_carton_mm: { l: number; w: number; h: number }
}
const ORG_DEFAULT: OrgProfileValue = { contact_email: 'wms@lof.vn', nmsx_alias: { A: 'O' }, assumed_carton_mm: { l: 422, w: 233, h: 100 } }
// alias hiện dạng "CŨ=MỚI, CŨ=MỚI" cho dễ gõ (ánh xạ vài mã, không đáng dựng bảng riêng)
const aliasToStr = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(', ')
function aliasFromStr(s: string): Record<string, string> | null {
  const out: Record<string, string> = {}
  for (const part of s.split(',').map(x => x.trim()).filter(Boolean)) {
    const [k, v] = part.split('=').map(x => (x ?? '').trim())
    if (!k || !v || k.length > 10 || v.length > 10) return null
    out[k] = v
  }
  return out
}
// ── vn_holidays — lịch nghỉ lễ KHAI theo năm. KHÔNG gõ văn bản tự do (bản đầu 14/08 dùng textarea
// "YYYY-MM-DD Tên": gõ sai một ký tự là hỏng cả cụm, user bắt ngay) — mỗi ngày là MỘT DÒNG có ô
// chọn ngày + ô tên, nạp sẵn được lịch app tự tính rồi sửa theo công bố của Chính phủ.
type HolidayItem = { date: string; name: string }
type HolidayMap = Record<string, HolidayItem[]>
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const isRealDate = (ds: string) => {
  if (!DATE_RE.test(ds)) return false
  const [y, mo, d] = ds.split('-').map(Number)
  const chk = new Date(Date.UTC(y, mo - 1, d))
  return chk.getUTCFullYear() === y && chk.getUTCMonth() === mo - 1 && chk.getUTCDate() === d
}
/** Lỗi đầu tiên tìm thấy (câu tiếng Việt để hiện thẳng), hoặc null nếu khai hợp lệ. */
function holidayError(h: HolidayMap): string | null {
  for (const year of Object.keys(h).sort()) {
    const list = h[year]
    if (list.length > 60) return `Lịch nghỉ lễ ${year}: khai quá 60 ngày.`
    const seen = new Set<string>()
    for (const it of list) {
      if (!it.date) return `Lịch nghỉ lễ ${year}: có dòng chưa chọn ngày.`
      if (!isRealDate(it.date)) return `Lịch nghỉ lễ ${year}: ngày "${it.date}" không có thật.`
      if (it.date.slice(0, 4) !== year) return `Lịch nghỉ lễ ${year}: ngày ${it.date} không thuộc năm ${year}.`
      if (seen.has(it.date)) return `Lịch nghỉ lễ ${year}: ngày ${it.date} bị khai 2 lần.`
      seen.add(it.date)
      if (!it.name.trim()) return `Lịch nghỉ lễ ${year}: ngày ${it.date} chưa có tên.`
    }
  }
  return null
}
/** Chuẩn hóa trước khi gửi: bỏ khoảng trắng thừa, cắt 80 ký tự, sắp theo ngày. */
const holidaysNormalize = (h: HolidayMap): HolidayMap => Object.fromEntries(
  Object.keys(h).sort().map(y => [y, [...h[y]]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map(i => ({ date: i.date, name: i.name.trim().slice(0, 80) }))]))

function parseHolidays(v: unknown): HolidayMap {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: HolidayMap = {}
  for (const [year, list] of Object.entries(v as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue
    out[year] = list
      .filter((it): it is { date: string; name: string } =>
        !!it && typeof (it as { date?: unknown }).date === 'string' && typeof (it as { name?: unknown }).name === 'string')
      .map(it => ({ date: it.date, name: it.name }))
  }
  return out
}

function parseOrg(v: unknown): OrgProfileValue {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return ORG_DEFAULT
  const o = v as Record<string, unknown>
  const c = (o.assumed_carton_mm ?? {}) as Record<string, unknown>
  const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : d)
  const alias = (o.nmsx_alias && typeof o.nmsx_alias === 'object' && !Array.isArray(o.nmsx_alias))
    ? Object.fromEntries(Object.entries(o.nmsx_alias as Record<string, unknown>)
        .filter(([, val]) => typeof val === 'string').map(([k, val]) => [k, String(val)]))
    : ORG_DEFAULT.nmsx_alias
  return {
    contact_email: typeof o.contact_email === 'string' && o.contact_email.trim() ? o.contact_email.trim() : ORG_DEFAULT.contact_email,
    nmsx_alias: alias,
    assumed_carton_mm: { l: num(c.l, 422), w: num(c.w, 233), h: num(c.h, 100) },
  }
}

/**
 * Soạn lịch nghỉ lễ theo NĂM. Mỗi ngày một dòng (ô chọn ngày + tên) — không gõ văn bản tự do.
 * "Nạp lịch tự tính" đổ ra danh sách app đang tự suy (Tết âm lịch + 4 lễ dương) để sửa cho khớp
 * công bố hằng năm; "Bỏ khai" xóa hẳn năm đó → app quay lại tự tính.
 * ⚠️ Phải nằm ở CẤP MODULE (khai trong component khác = ô nhập mất focus sau 1 ký tự).
 */
function HolidayEditor({ value, onChange, readOnly }: {
  value: HolidayMap
  onChange: (v: HolidayMap) => void
  readOnly?: boolean
}) {
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState(String(thisYear))
  const yearOpts = [...new Set([...[-1, 0, 1, 2].map(d => String(thisYear + d)), ...Object.keys(value)])]
    .sort().map(y => ({ value: y, label: `Năm ${y}` }))

  const rows = value[year]                       // undefined = CHƯA khai năm này (app tự tính)
  const computed = computedHolidaysOf(Number(year))
  const dupes = new Set((rows ?? []).filter((r, i) => r.date && (rows ?? []).findIndex(x => x.date === r.date) !== i).map(r => r.date))
  const setRows = (next: HolidayItem[]) => onChange({ ...value, [year]: next })
  const dropYear = () => { const next = { ...value }; delete next[year]; onChange(next) }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <div className="w-28"><SingleSelect options={yearOpts} value={year} onChange={setYear} searchable={false} triggerClassName="w-full" /></div>
        <span className={`text-[10px] ${rows ? 'text-sky-700' : 'text-slate-400'}`}>
          {rows ? `đã khai ${rows.length} ngày` : `đang tự tính (${computed.length} ngày)`}
        </span>
      </div>

      {rows && (
        <div className="space-y-1 max-h-52 overflow-auto pr-0.5">
          {rows.length === 0 && (
            <p className="text-[10px] text-amber-600">Khai 0 ngày = năm {year} KHÔNG có ngày nghỉ lễ nào. Muốn quay lại lịch tự tính thì bấm "Bỏ khai".</p>
          )}
          {rows.map((r, i) => (
            <div key={i} className="flex items-center gap-1">
              <input type="date" value={r.date} disabled={readOnly}
                min={`${year}-01-01`} max={`${year}-12-31`}
                onChange={e => setRows(rows.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))}
                className={`h-7 w-[118px] shrink-0 rounded-md border px-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-sky-400
                  ${dupes.has(r.date) || (r.date && r.date.slice(0, 4) !== year) ? 'border-red-400 bg-red-50' : 'border-slate-200'}`} />
              <Input value={r.name} disabled={readOnly} placeholder="Tên ngày nghỉ"
                onChange={e => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                className={`h-7 flex-1 min-w-0 text-[11px] px-1.5 ${r.name.trim() ? '' : 'border-red-400 bg-red-50'}`} />
              {!readOnly && (
                <button type="button" title="Bỏ ngày này" onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  className="h-7 w-6 shrink-0 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-1">
          <Button type="button" variant="outline" className="h-7 px-2 text-[10px]"
            onClick={() => setRows([...(rows ?? []), { date: '', name: '' }])}>
            <Plus className="h-3 w-3 mr-1" /> Thêm ngày
          </Button>
          <Button type="button" variant="outline" className="h-7 px-2 text-[10px]"
            onClick={() => setRows(computed.map(c => ({ ...c })))}>
            {rows?.length ? 'Nạp lại lịch tự tính' : `Nạp lịch tự tính (${computed.length} ngày)`}
          </Button>
          {rows && (
            <Button type="button" variant="outline" className="h-7 px-2 text-[10px] text-red-600 border-red-200" onClick={dropYear}>
              Bỏ khai năm {year}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/** Tệp đã lưu trữ theo từng sổ (20/10) — vé tải 1 giờ; lượt bảo trì nền chạy tự động (DataArchiveTick), ở đây chỉ xem + tải. */
function ArchivedFiles() {
  const q = useDataArchives()
  const tables = (q.data?.tables ?? []).filter(t => t.files.length)
  return (
    <div className="space-y-1 text-[10px] text-slate-600" data-archived-files>
      <SettingLabel text="Đã lưu trữ ra tệp" tip="Tệp CSV nén gzip theo tháng (tháng lớn chia phần #2, #3…). Bấm để tải — liên kết sống 1 giờ. Lượt lưu trữ chạy nền khi người quản trị / điều vận mở app, tối đa 2 lượt mỗi giờ." />
      {q.isError ? <p className="text-red-600">Không tải được danh sách tệp.</p>
        : !tables.length ? <p className="text-slate-400">{q.isLoading ? 'Đang tải…' : 'Chưa có tệp nào.'}</p>
        : tables.map(t => (
          <div key={t.table} className="flex flex-wrap items-center gap-1">
            <span className="mr-1 font-medium text-slate-700">{t.label}:</span>
            {t.files.map(f => {
              const label = f.part > 1 ? `${f.month} #${f.part}` : f.month
              return f.url
                ? <a key={f.name} href={f.url} download className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-sky-700 hover:underline" title={`Tải ${f.name}`}>{label}</a>
                : <span key={f.name} className="font-mono">{label}</span>
            })}
          </div>
        ))}
      {q.data?.last_run_at && <p className="text-slate-400">Lượt bảo trì gần nhất: {formatDateTime(q.data.last_run_at)}</p>}
    </div>
  )
}

function SystemTab({ canManage, superadmin }: { canManage: boolean; superadmin: boolean }) {
  const { data: settings = [], isLoading } = useSystemSettings()
  const { mutateAsync: save, isPending } = useUpdateSystemSetting()
  const [err, setErr] = useState('')

  const labelRow = settings.find(s => s.key === 'label_format')
  const dcRow    = settings.find(s => s.key === 'delivery_confirmation')
  const decRow   = settings.find(s => s.key === 'decimal_separator')
  const retRow   = settings.find(s => s.key === 'retention_days')
  const cycRow   = settings.find(s => s.key === 'cycle_count')
  const inbRow   = settings.find(s => s.key === 'inbound_edit_window_days')
  const packRow  = settings.find(s => s.key === 'packing_max_materials_per_run')
  const dashRow  = settings.find(s => s.key === 'dashboard_cache_seconds')
  const monRow   = settings.find(s => s.key === 'monitor_cache_seconds')
  const orgRow   = settings.find(s => s.key === 'org_profile')
  const holRow   = settings.find(s => s.key === 'vn_holidays')
  const stdRow   = settings.find(s => s.key === 'standard_work_hours')
  const rateRow  = settings.find(s => s.key === 'receipt_rating')
  const msfRow   = settings.find(s => s.key === 'mobile_surface')
  const sapSrcRow = settings.find(s => s.key === 'sap_do_source')
  const srvMsf   = parseMobileSurface(msfRow?.value)
  const srvSapSrc = sapSrcRow?.value === 'ZSD02' || sapSrcRow?.value === 'VL06O' ? sapSrcRow.value : 'BOTH'
  const srvLabel = typeof labelRow?.value === 'string' ? labelRow.value : 'underscore'
  const srvDc    = parseDc(dcRow?.value)
  const srvDec   = decRow?.value === 'comma' ? 'comma' : 'dot'
  const srvRet   = numRec(retRow?.value, RET_DEFAULT)
  const srvCyc   = numRec(cycRow?.value, CYC_DEFAULT)
  const srvInb   = Number(inbRow?.value) > 0 ? Number(inbRow?.value) : INB_WINDOW_DEFAULT
  const srvPack  = Number(packRow?.value) > 0 ? Number(packRow?.value) : PACK_MAX_DEFAULT
  // 0 là giá trị HỢP LỆ (tắt cache) nên phải kiểm kiểu, không dùng `> 0` như các cờ khác
  const srvDash  = typeof dashRow?.value === 'number' && dashRow.value >= 0 && dashRow.value <= 3600
    ? dashRow.value : DASH_CACHE_DEFAULT
  const srvMon   = typeof monRow?.value === 'number' && monRow.value >= 0 && monRow.value <= 3600
    ? monRow.value : MON_CACHE_DEFAULT
  const srvOrg   = parseOrg(orgRow?.value)
  const srvHol   = parseHolidays(holRow?.value)
  // giờ công chuẩn: mặc định 8 = mirror STANDARD_WORK_HOURS_DEFAULT của BE
  const srvStd   = typeof stdRow?.value === 'number' && stdRow.value >= 1 && stdRow.value <= 24 ? stdRow.value : 8
  // Chấm sao chuyến giao: mặc định 'optional' = mirror RECEIPT_RATING_DEFAULT của BE
  const srvRate  = (() => {
    const m = (rateRow?.value as { mode?: unknown } | null | undefined)?.mode
    return m === 'off' || m === 'required' ? m : 'optional'
  })()

  // Draft (nháp) — thay đổi được STAGE tại chỗ, chỉ bấm "Lưu thay đổi" mới áp dụng.
  const [draftLabel, setDraftLabel] = useState(srvLabel)
  const [draftDc,    setDraftDc]    = useState<DeliveryConf>(srvDc)
  const [draftDec,   setDraftDec]   = useState(srvDec)
  const [draftRet,   setDraftRet]   = useState<Record<string, string>>(recToStr(srvRet))
  const [draftCyc,   setDraftCyc]   = useState<Record<string, string>>(recToStr(srvCyc))
  const [draftInb,   setDraftInb]   = useState(String(srvInb))
  const [draftPack,  setDraftPack]  = useState(String(srvPack))
  const [draftDash,  setDraftDash]  = useState(String(srvDash))
  const [draftMon,   setDraftMon]   = useState(String(srvMon))
  const orgToDraft = (o: OrgProfileValue): OrgProfileDraft => ({
    contact_email: o.contact_email, nmsx_alias: aliasToStr(o.nmsx_alias),
    l: String(o.assumed_carton_mm.l), w: String(o.assumed_carton_mm.w), h: String(o.assumed_carton_mm.h),
  })
  const [draftOrg, setDraftOrg] = useState<OrgProfileDraft>(orgToDraft(srvOrg))
  const [draftHol, setDraftHol] = useState<HolidayMap>(srvHol)
  const [draftStd, setDraftStd] = useState(String(srvStd))
  const [draftRate, setDraftRate] = useState<string>(srvRate)
  const [draftMsf, setDraftMsf] = useState<MobileSurfaceDraft>(msfDraftOf(srvMsf))
  const [draftSapSrc, setDraftSapSrc] = useState<string>(srvSapSrc)
  const srvKey = JSON.stringify([srvLabel, srvDc, srvDec, srvRet, srvCyc, srvInb, srvPack, srvOrg, srvHol, srvStd, srvDash, srvMon, srvRate, srvMsf, srvSapSrc])
  const [baseKey, setBaseKey] = useState(srvKey)
  const syncDrafts = () => {
    setDraftLabel(srvLabel); setDraftDc(srvDc); setDraftDec(srvDec)
    setDraftRet(recToStr(srvRet)); setDraftCyc(recToStr(srvCyc))
    setDraftInb(String(srvInb)); setDraftPack(String(srvPack)); setDraftOrg(orgToDraft(srvOrg)); setDraftHol(srvHol)
    setDraftStd(String(srvStd)); setDraftDash(String(srvDash)); setDraftMon(String(srvMon)); setDraftRate(srvRate)
    setDraftMsf(msfDraftOf(srvMsf)); setDraftSapSrc(srvSapSrc)
  }
  useEffect(() => {
    if (srvKey !== baseKey) { syncDrafts(); setBaseKey(srvKey) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srvKey])

  const labelDirty = draftLabel !== srvLabel
  const dcDirty    = JSON.stringify(draftDc) !== JSON.stringify(srvDc)
  const decDirty   = draftDec !== srvDec
  const retDirty   = JSON.stringify(draftRet) !== JSON.stringify(recToStr(srvRet))
  const cycDirty   = JSON.stringify(draftCyc) !== JSON.stringify(recToStr(srvCyc))
  const inbDirty   = draftInb !== String(srvInb)
  const packDirty  = draftPack !== String(srvPack)
  const dashDirty  = draftDash !== String(srvDash)
  const monDirty   = draftMon !== String(srvMon)
  const orgDirty   = JSON.stringify(draftOrg) !== JSON.stringify(orgToDraft(srvOrg))
  const holDirty   = JSON.stringify(holidaysNormalize(draftHol)) !== JSON.stringify(holidaysNormalize(srvHol))
  const stdDirty   = draftStd !== String(srvStd)
  const rateDirty  = draftRate !== srvRate
  // Bố cục điện thoại chỉ superadmin ghi (BE 403 SUPERADMIN_ONLY) — khối đó chỉ cho sửa khi superadmin nên dirty
  // chỉ có thể true với superadmin; vẫn đi chung một nút Lưu (user 21/09: hai nút Lưu trên một tab gây hiểu nhầm "đã lưu").
  const msfDirty   = isMsfDirty(draftMsf, srvMsf)
  const sapSrcDirty = draftSapSrc !== srvSapSrc
  // Cờ nào có ô nhập thì PHẢI có mặt ở đây — thiếu là đổi riêng cờ đó nút Lưu vẫn mờ, người dùng
  // tưởng "không lưu được" (bug thật 02/09: cờ Chấm sao chuyến giao bị bỏ quên).
  const dirty      = labelDirty || dcDirty || decDirty || retDirty || cycDirty || inbDirty || packDirty || dashDirty || monDirty || orgDirty || holDirty || stdDirty || rateDirty || msfDirty || sapSrcDirty

  async function applyChanges() {
    setErr('')
    // Kiểm nhanh phía FE (khoảng hợp lệ MIRROR validator BE) — chặn sớm cho thông báo rõ; BE vẫn là chốt cuối
    let ret: typeof RET_DEFAULT | null = null
    let cyc: { A: number; B: number; C: number; window_days: number } | null = null
    let inb: number | null = null, pack: number | null = null
    if (retDirty) {
      const photos = intIn(draftRet.photos, 7, 730), feed = intIn(draftRet.feed, 1, 90), error_logs = intIn(draftRet.error_logs, 7, 365)
      // 0 hợp lệ = giữ mãi; bật thì trong khoảng
      const arch = (k: keyof typeof RET_ARCHIVE_RANGE) => { const v = intIn(draftRet[k], 0, RET_ARCHIVE_RANGE[k][1]); return v === null || (v > 0 && v < RET_ARCHIVE_RANGE[k][0]) ? null : v }
      const ledger = arch('ledger'), logs = arch('logs'), sap_lines = arch('sap_lines'), sap_raw = arch('sap_raw')
      if (!photos || !feed || !error_logs || ledger === null || logs === null || sap_lines === null || sap_raw === null)
        return setErr('Thời gian lưu: Ảnh 7–730 · Thông báo 1–90 · Log lỗi 7–365 · Sổ vết / Nhật ký 0 hoặc 180–3650 · Dòng đơn SAP 0 hoặc 365–3650 · Bản chép SAP 0 hoặc 7–365 (ngày, số nguyên; 0 = giữ mãi).')
      ret = { photos, feed, error_logs, ledger, logs, sap_lines, sap_raw }
    }
    if (cycDirty) {
      const A = intIn(draftCyc.A, 1, 365), B = intIn(draftCyc.B, 1, 365), C = intIn(draftCyc.C, 1, 365), window_days = intIn(draftCyc.window_days, 7, 365)
      if (!A || !B || !C || !window_days) return setErr('Kiểm kê luân phiên: chu kỳ 1–365 ngày, cửa sổ phân hạng 7–365 ngày (số nguyên).')
      if (!(A <= B && B <= C)) return setErr('Kiểm kê luân phiên: hạng A phải kiểm DÀY nhất — cần A ≤ B ≤ C.')
      cyc = { A, B, C, window_days }
    }
    if (inbDirty) {
      inb = intIn(draftInb, 1, 90)
      if (!inb) return setErr('Cửa sổ sửa/xóa phiếu nhập: 1–90 ngày (số nguyên).')
    }
    if (packDirty) {
      pack = intIn(draftPack, 1, 50)
      if (!pack) return setErr('Sổ đóng gói: tối đa mã / trang sổ trong khoảng 1–50 (số nguyên).')
    }
    let dash: number | null = null
    if (dashDirty) {
      // intIn không nhận 0; 0 = TẮT cache là lựa chọn hợp lệ nên kiểm tay
      const n = Number(draftDash)
      if (!Number.isInteger(n) || n < 0 || n > 3600) return setErr('Dashboard: tuổi số liệu 0–3600 giây (0 = tắt cache).')
      dash = n
    }
    let mon: number | null = null
    if (monDirty) {
      const n = Number(draftMon)
      if (!Number.isInteger(n) || n < 0 || n > 3600) return setErr('Giám sát: tuổi số liệu 0–3600 giây (0 = tắt cache).')
      mon = n
    }
    let org: OrgProfileValue | null = null
    if (orgDirty) {
      const email = draftOrg.contact_email.trim()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setErr('Đơn vị: email kỹ thuật không hợp lệ (dùng cho thông báo đẩy).')
      const alias = aliasFromStr(draftOrg.nmsx_alias)
      if (!alias) return setErr('Đơn vị: mã nhà máy cũ→mới phải viết dạng "A=O", nhiều cặp ngăn bằng dấu phẩy.')
      const l = intIn(draftOrg.l, 1, 5000), w = intIn(draftOrg.w, 1, 5000), h = intIn(draftOrg.h, 1, 5000)
      if (!l || !w || !h) return setErr('Đơn vị: cỡ thùng giả định phải là số nguyên 1–5000 mm cho cả D, R, C.')
      org = { contact_email: email, nmsx_alias: alias, assumed_carton_mm: { l, w, h } }
    }
    let std: number | null = null
    if (stdDirty) {
      const n = Number(draftStd)
      // bước 0,5 giờ — 7,5h là ca thật, nhưng 7,37h thì là gõ nhầm
      if (!Number.isFinite(n) || n < 1 || n > 24 || !Number.isInteger(n * 2))
        return setErr('Chấm công: giờ công chuẩn phải trong khoảng 1–24 giờ và là bội của 0,5 (vd 8 hoặc 7.5).')
      std = n
    }
    let hol: HolidayMap | null = null
    if (holDirty) {
      const e = holidayError(draftHol)
      if (e) return setErr(e)
      hol = holidaysNormalize(draftHol)
    }
    try {
      if (labelDirty) await save({ key: 'label_format', value: draftLabel })
      if (dcDirty)    await save({ key: 'delivery_confirmation', value: draftDc })
      if (decDirty)   await save({ key: 'decimal_separator', value: draftDec })
      if (ret)        await save({ key: 'retention_days', value: ret })
      if (cyc)        await save({ key: 'cycle_count', value: cyc })
      if (inb)        await save({ key: 'inbound_edit_window_days', value: inb })
      if (pack)       await save({ key: 'packing_max_materials_per_run', value: pack })
      if (dash !== null) await save({ key: 'dashboard_cache_seconds', value: dash })
      if (mon !== null)  await save({ key: 'monitor_cache_seconds', value: mon })
      if (std)        await save({ key: 'standard_work_hours', value: std })
      if (org)        await save({ key: 'org_profile', value: org })
      if (hol)        await save({ key: 'vn_holidays', value: hol })
      if (rateDirty)  await save({ key: 'receipt_rating', value: { mode: draftRate } })
      if (msfDirty)   await save({ key: 'mobile_surface', value: msfValueOf(draftMsf) })
      if (sapSrcDirty) await save({ key: 'sap_do_source', value: draftSapSrc })
      toast({ description: APPLY_NOTE, title: msfDirty ? 'Đã lưu cấu hình hệ thống — bố cục điện thoại áp cho mọi người khi tải lại app' : 'Đã lưu cấu hình hệ thống' })
    } catch (e) { setErr(apiMsg(e)) }
  }
  const resetDraft = () => { syncDrafts(); setErr('') }

  if (isLoading) return <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div>

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="border-b px-3 py-1.5 shrink-0 flex items-center"><ScopeLead of="wms.system" /></div>
      <div className="flex-1 min-h-0 overflow-auto p-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-3">{err}</p>}

        <div className={SETTINGS_GRID}>
          <SettingGroup readOnly={!canManage} title="Định dạng & nhập liệu" meta={labelRow}>
            <SettingField label="Định dạng tem pallet"
              tip={<>Chỉ áp cho chiều IN tem từ app. Chiều quét nhận vẫn theo định dạng của đơn vị.<br />
                <b>Gạch dưới:</b> ddmmyy_Mã_ChuKỳ_Máy_STT_NMSX — vd 070526_510000127_C05_M1_001_B<br />
                <b>Chấm phẩy:</b> Mã hàng;QA;Mã lô;NSX;HSD;Mẻ;Giờ:Phút — vd 50033;1;TA260705A045;05/07/2026;05/03/2027;1;05:26</>}>
              <SingleSelect options={LABEL_FORMAT_OPTS} value={draftLabel}
                onChange={setDraftLabel} searchable={false} triggerClassName="w-full" />
            </SettingField>
            <SettingField label="Dấu thập phân"
              tip={<>Dùng cho ô nhập số lẻ (KG, Pallet/EA, kích thước…) ở form Mã hàng. Chọn dấu nào thì app CHẶN dấu còn lại khi nhập.<br />
                Dấu phẩy là chuẩn VN, khớp file Excel (vd 1,5 kg · 0,00005).</>}>
              <SingleSelect options={DEC_SEP_OPTS} value={draftDec}
                onChange={setDraftDec} searchable={false} triggerClassName="w-full" />
            </SettingField>
            <SettingField label="Nguồn DO SAP"
              tip={<>Báo cáo SAP nào nuôi sổ DO (Dữ liệu bên ngoài → DO SAP). <b>ZSD02</b> mang đủ tuyến, phường, ĐVVT, biển số, khối lượng, pallet và cả dòng SO chưa có OD (tab "Chưa có OD"); <b>VL06O</b> chỉ có dòng OD.<br />
                Hai nguồn ghi CÙNG sổ theo khóa (DO, Item). Giai đoạn chuyển: để <b>VL06O + ZSD02</b>, nạp cả hai cùng ngày để đối chiếu; đủ 5 ngày không lệch thì chuyển <b>Chỉ ZSD02</b> — cửa VL06O trả 409 để không ai nạp nhầm.</>}>
              <SingleSelect options={SAP_SRC_OPTS} value={draftSapSrc}
                onChange={setDraftSapSrc} searchable={false} triggerClassName="w-full" />
            </SettingField>
          </SettingGroup>

          <SettingGroup readOnly={!canManage} title="Xác nhận giao hàng" meta={dcRow}>
            <SettingField label="Tạo booking Chuyển kho khi xuất" tip={'"Không" → xuất kho KHÔNG tạo booking Chuyển kho. "Có" → tạo booking theo hình thức kho nhận chọn bên dưới.'}>
              <SingleSelect options={DC_ENABLED_OPTS} value={draftDc.enabled ? 'on' : 'off'}
                onChange={v => setDraftDc(d => ({ ...d, enabled: v === 'on' }))} searchable={false} triggerClassName="w-full" />
            </SettingField>
            {draftDc.enabled && (
              <SettingField label="Hình thức kho nhận"
                tip={draftDc.modes.length
                  ? `Đang tạo booking cho kho nhận dạng: ${draftDc.modes.join(', ')}`
                  : 'Chưa chọn hình thức nào → sẽ KHÔNG tạo booking cho chuyến nào cả.'}>
                <MultiSelectFilter label="Hình thức kho nhận" options={DC_MODE_OPTS}
                  selected={draftDc.modes} onChange={m => setDraftDc(() => ({ enabled: true, modes: m }))}
                  searchable={false} width="w-full" />
                {!draftDc.modes.length && <span className="text-[10px] text-amber-600">Chưa chọn → không tạo booking</span>}
              </SettingField>
            )}
          </SettingGroup>

          <SettingGroup readOnly={!canManage} title="Kiểm kê luân phiên ABC" meta={cycRow}>
            <div>
              <SettingLabel text="Chu kỳ kiểm theo hạng" tip="Hạng A nhặt nhiều nhất nên kiểm dày nhất. Bắt buộc A ≤ B ≤ C. Áp cho tab Luân phiên ABC của Kiểm kho." />
              <div className="grid grid-cols-3 gap-1.5">
                <SettingNum label="Hạng A" unit="ngày" value={draftCyc.A} onChange={v => setDraftCyc(d => ({ ...d, A: v }))} />
                <SettingNum label="Hạng B" unit="ngày" value={draftCyc.B} onChange={v => setDraftCyc(d => ({ ...d, B: v }))} />
                <SettingNum label="Hạng C" unit="ngày" value={draftCyc.C} onChange={v => setDraftCyc(d => ({ ...d, C: v }))} />
              </div>
            </div>
            <SettingField label="Cửa sổ lượt nhặt để phân hạng" tip="Số ngày lấy lượt nhặt gần đây làm căn cứ xếp hạng ABC.">
              <div className="w-20"><SettingNum unit="ngày" value={draftCyc.window_days} onChange={v => setDraftCyc(d => ({ ...d, window_days: v }))} /></div>
            </SettingField>
          </SettingGroup>

          <SettingGroup readOnly={!canManage} title="Thời gian lưu dữ liệu" meta={retRow}>
            <div>
              <SettingLabel text="Xóa hẳn sau" tip="Ảnh = ảnh check xe nâng + ảnh chữ in phun Sổ đóng gói (số liệu và người check GIỮ NGUYÊN, chỉ gỡ ảnh) · Thông báo = feed Cá nhân ở nút chuông · Log lỗi = bảng error_logs phục vụ digest hằng ngày." />
              <div className="grid grid-cols-3 gap-1.5">
                <SettingNum label="Ảnh" unit="ngày" value={draftRet.photos} onChange={v => setDraftRet(d => ({ ...d, photos: v }))} />
                <SettingNum label="Thông báo" unit="ngày" value={draftRet.feed} onChange={v => setDraftRet(d => ({ ...d, feed: v }))} />
                <SettingNum label="Log lỗi" unit="ngày" value={draftRet.error_logs} onChange={v => setDraftRet(d => ({ ...d, error_logs: v }))} />
              </div>
            </div>
            <div>
              <SettingLabel text="Lưu trữ ra tệp sau (0 = giữ mãi)" tip="Quá hạn thì tháng cũ được ghi thành tệp CSV nén trong Storage (nhỏ hơn ~10 lần, tải lại được ở danh sách bên dưới) rồi xóa khỏi DB. Sổ vết = lịch sử điều vận (180–3650) · Nhật ký = nhật ký quản trị + cảnh báo đã đóng (180–3650) · Dòng đơn SAP = dòng ZSD02 / VL06O (365–3650) · Bản chép SAP = bản chép nguyên dòng SAP (76 % dung lượng của dòng; 7–365): quá hạn chỉ giữ các cột đã tách, panel chi tiết dòng không còn ~26 cột phụ (doanh số, hóa đơn, còn lại…). Pallet · nhập · quét · đơn xuất KHÔNG lưu trữ: Truy xuất lô cần tra trong suốt hạn dùng của hàng." />
              {/* 2 cột: ô nhận tới 4 chữ số (3650) — 4 cột trong thẻ 1/3 màn 1280 cắt "365" còn "36" */}
              <div className="grid grid-cols-2 gap-1.5">
                <SettingNum label="Sổ vết" unit="ngày" value={draftRet.ledger} onChange={v => setDraftRet(d => ({ ...d, ledger: v }))} />
                <SettingNum label="Nhật ký" unit="ngày" value={draftRet.logs} onChange={v => setDraftRet(d => ({ ...d, logs: v }))} />
                <SettingNum label="Dòng đơn SAP" unit="ngày" value={draftRet.sap_lines} onChange={v => setDraftRet(d => ({ ...d, sap_lines: v }))} />
                <SettingNum label="Bản chép SAP" unit="ngày" value={draftRet.sap_raw} onChange={v => setDraftRet(d => ({ ...d, sap_raw: v }))} />
              </div>
            </div>
            {canManage && <ArchivedFiles />}
          </SettingGroup>

          <SettingGroup readOnly={!canManage} title="Nhập kho" meta={inbRow}>
            <SettingField label="Cửa sổ tự sửa/xóa pallet" tip="Người NHẬP tự sửa/xóa pallet của mình trong bấy nhiêu ngày kể từ ngày nhập. Quá hạn phải nhờ người có quyền force (chứng từ đã chốt).">
              <div className="w-20"><SettingNum unit="ngày" value={draftInb} onChange={setDraftInb} /></div>
            </SettingField>
          </SettingGroup>

          <SettingGroup readOnly={!canManage} title="Chấm công" meta={stdRow}>
            <SettingField label="Giờ công chuẩn / ngày"
              tip="Bảng công quy ngày công ra giờ: tổng giờ = số ngày công × giờ chuẩn + tăng ca − về sớm. Nhận số lẻ 0,5 (vd 7.5). Đổi ở đây là đổi CẢ số trên màn lẫn số trong báo cáo (backend đọc cùng cờ).">
              <div className="w-20"><SettingNum unit="giờ" value={draftStd} onChange={setDraftStd} step={0.5} /></div>
            </SettingField>
          </SettingGroup>

          {/* Dashboard là trang AI CŨNG mở đầu tiên và số liệu của nó là tổng hợp TOÀN CÔNG TY —
              đo 21/08 dưới tải ghi đồng thời: p50 28,3s, có lượt 500. Dùng lại kết quả trong n giây. */}
          <SettingGroup readOnly={!canManage} title="Dashboard" meta={dashRow}>
            <SettingField label="Tuổi số liệu tối đa"
              tip="Số liệu trang chủ là tổng hợp toàn công ty (quét cả tồn kho + chuyến xuất) nên rất nặng khi nhiều người cùng mở. App dùng lại kết quả trong khoảng thời gian này thay vì tính lại mỗi lần. Đặt 0 = luôn tính sống (chậm khi đông người dùng).">
              <div className="w-24"><SettingNum unit="giây" value={draftDash} onChange={setDraftDash} /></div>
            </SettingField>
          </SettingGroup>

          {/* Giám sát vận hành + Slotting: 2 màn DUY NHẤT còn gãy dưới tải (đo 29/08, diễn tập 100
              người ở Ba Vì + Bàu Bàng — 500 vì quá hạn tính, trong khi mọi màn khác chịu được 28
              người). Giám sát vận hành lại mở thường trực trên TV nên vừa là nạn nhân vừa là NGUỒN tải. */}
          <SettingGroup readOnly={!canManage} title="Màn giám sát" meta={monRow}>
            <SettingField label="Tuổi số liệu tối đa"
              tip="Áp cho Giám sát vận hành và Tối ưu vị trí (Slotting) — hai màn tổng hợp nặng nhất. App dùng lại kết quả trong khoảng thời gian này thay vì tính lại mỗi lần mở, nên nhiều người xem cùng lúc cũng chỉ tính một lần. Đặt 0 = luôn tính sống (hai màn này sẽ báo lỗi khi đông người).">
              <div className="w-24"><SettingNum unit="giây" value={draftMon} onChange={setDraftMon} /></div>
            </SettingField>
          </SettingGroup>

          {/* Kho NHẬN chấm sao chuyến giao lúc xác nhận đơn — thước đo chất lượng phục vụ mà
              fill rate không nói được (hàng móp, chứng từ thiếu, xe trễ). */}
          <SettingGroup readOnly={!canManage} title="Đánh giá chuyến giao" meta={rateRow}>
            <SettingField label="Kho nhận chấm sao"
              tip="Hiện ô chấm sao (1–5) trên panel nhận hàng chuyển kho. 'Bắt buộc' = chưa chấm thì chưa hoàn thành được phiếu nhận. Chấm từ 3 sao trở xuống phải chọn lý do (thiếu hàng / sai hàng / hư hỏng / trễ giờ / chứng từ / khác).">
              <div className="w-48">
                <SingleSelect searchable={false} disabled={!canManage} triggerClassName="w-full"
                  options={[
                    { value: 'off', label: 'Tắt' },
                    { value: 'optional', label: 'Có, không bắt buộc' },
                    { value: 'required', label: 'Bắt buộc trước khi hoàn thành' },
                  ]}
                  value={draftRate} onChange={setDraftRate} />
              </div>
            </SettingField>
          </SettingGroup>

          <SettingGroup readOnly={!canManage} title="Sổ đóng gói" meta={packRow}>
            <SettingField label="Số mã tối đa / trang sổ" tip="Một trang sổ ghi được nhiều mã SX chung chu kỳ + máy; trần này chặn chọn quá tay khi mở trang.">
              <div className="w-20"><SettingNum unit="mã" value={draftPack} onChange={setDraftPack} /></div>
            </SettingField>
          </SettingGroup>

          {/* Lịch nghỉ lễ — công bố đổi hàng năm, trước 14/08 phải sửa code mới đúng */}
          <SettingGroup readOnly={!canManage} title="Lịch nghỉ lễ" meta={holRow}>
            <SettingField label="Ngày nghỉ theo năm"
              tip='NĂM NÀO CÓ KHAI thì bảng công dùng ĐÚNG danh sách khai (kể cả nghỉ bù, Tết dài ngắn theo công bố của Chính phủ); năm không khai vẫn tự tính bằng lịch âm + 4 lễ dương như trước. Bấm "Nạp lịch tự tính" để lấy bản nháp rồi sửa. Ngày lễ = không tính là ngày cần chấm công.'>
              <HolidayEditor value={draftHol} onChange={setDraftHol} readOnly={!canManage} />
            </SettingField>
          </SettingGroup>

          {/* Nhận diện & tham số riêng của ĐƠN VỊ — trước 14/08 là hằng số của LOF nằm rải trong code */}
          <SettingGroup readOnly={!canManage} title="Đơn vị" meta={orgRow}>
            <SettingField label="Email kỹ thuật (thông báo đẩy)"
              tip="Chuẩn Web Push bắt buộc khai MỘT địa chỉ liên hệ kỹ thuật để dịch vụ push của trình duyệt (Google/Apple) báo về khi máy chủ gửi thông báo có vấn đề. KHÔNG gửi/nhận thư ở đây, người dùng không nhìn thấy — nên điền hòm thư quản trị CÓ THẬT của đơn vị. Lưu là áp ngay cho khóa push đang dùng.">
              <Input value={draftOrg.contact_email} onChange={e => setDraftOrg(d => ({ ...d, contact_email: e.target.value }))}
                className="h-7 w-full text-[11px] px-1.5" placeholder="quantri@congty.vn" />
            </SettingField>
            <SettingField label="Mã nhà máy cũ → mới" tip='Khi đọc đoạn NMSX trên tem pallet, mã cũ được quy về mã mới. Viết dạng "A=O", nhiều cặp ngăn bằng dấu phẩy. Để trống nếu đơn vị không có mã cũ.'>
              <Input value={draftOrg.nmsx_alias} onChange={e => setDraftOrg(d => ({ ...d, nmsx_alias: e.target.value.toUpperCase() }))}
                className="h-7 w-full text-[11px] px-1.5 font-mono" placeholder="A=O" />
            </SettingField>
            <div>
              <SettingLabel text="Cỡ thùng giả định" tip="Dùng cho sơ đồ xếp xe 3D khi mã hàng CHƯA khai kích thước thùng. Khai kích thước thật ở Mã hàng thì sơ đồ dùng số thật, ô này không ảnh hưởng." />
              <div className="grid grid-cols-3 gap-1.5">
                <SettingNum label="Dài" unit="mm" value={draftOrg.l} onChange={v => setDraftOrg(d => ({ ...d, l: v }))} />
                <SettingNum label="Rộng" unit="mm" value={draftOrg.w} onChange={v => setDraftOrg(d => ({ ...d, w: v }))} />
                <SettingNum label="Cao" unit="mm" value={draftOrg.h} onChange={v => setDraftOrg(d => ({ ...d, h: v }))} />
              </div>
            </div>
          </SettingGroup>

          {/* Bố cục điện thoại (21/09) — cờ riêng, chỉ superadmin ghi; nháp đi CHUNG thanh Lưu bên dưới */}
          <MobileSurfaceSettings canEdit={superadmin} value={draftMsf} onChange={setDraftMsf} />
        </div>
      </div>

      {/* Thanh Lưu dính đáy — stage rồi mới áp dụng */}
      {canManage && <SettingSaveBar dirty={dirty} saving={isPending} onReset={resetDraft} onSave={applyChanges} />}
    </div>
  )
}

// ─── Warehouse Dialog ─────────────────────────────────────────────────────────

interface WhTypeOpt { value: string; label?: string | null }

const STRAT_FIELDS = [
  'rotation_principle', 'rotation_required', 'putaway_priority', 'putaway_date_mix',
  'putaway_block_pick_face', 'putaway_block_qa_hold', 'putaway_block_full',
  'putaway_single_ncc', 'putaway_enforced', 'putaway_same_mat_date_pref', 'putaway_fallback',
  'loose_mode', 'loose_max_cartons',
  'auto_fill',   // tự ra lệnh fill hàng nhặt lẻ (15/09) — 2 tầng Kho + Loại kho
  // Chỉ dẫn công việc (Directed Work 1c, 10/09) — 2 tầng như mọi cờ trên. Thiếu ở đây thì cả tính
  // năng "Việc cần làm" không có đường nào bật từ trong app.
  'work_mode', 'lower_from_level',
  'noqr_date_tracking',   // hàng không tem theo NSX ở kho QR (26/11) — 2 tầng Kho + Loại kho
  'inbound_over_plan',    // nhập vượt kế hoạch (26/11) — 2 tầng Kho + Loại kho; null = như cũ
] as const

const stratOf = (r: Partial<Record<typeof STRAT_FIELDS[number], unknown>>): StrategyValue =>
  Object.fromEntries(STRAT_FIELDS.map(k => [k, r[k] ?? null])) as unknown as StrategyValue

const nOwnStrat = (v: StrategyValue) => STRAT_FIELDS.filter(k => v[k] !== null && v[k] !== undefined).length
// Số mục kho khai RIÊNG cho một loại = chiến thuật + 3 cờ vận hành
const nOwnCfg = (r: WhTypeConfig | undefined | null) =>
  r ? nOwnStrat(stratOf(r)) + [r.is_ncc_goods, r.requires_ncc, r.batch_char || null]
    .filter(v => v !== null && v !== undefined).length : 0

// Kho MỚI chưa có id nên chưa gọi được API gán loại ⇒ chỉ chọn kho NGUỒN để copy nguyên tập loại
// + chiến thuật riêng ("Copy format loại kho"). Không copy = backend gán đủ mọi loại (kho 0 loại
// sẽ chặn oan mọi form). Sửa từng loại làm ở TAB LOẠI KHO, không nhét vào form Kho.
function CopyTypesField({ copyFrom, setCopyFrom, whList, selfId }: {
  copyFrom: string; setCopyFrom: (v: string) => void; whList: WhRow[]; selfId?: string
}) {
  return (
    <div className="space-y-1">
      <span className="flex items-center gap-1">
        <Label className="text-xs">Loại kho kho này vận hành</Label>
        <InfoTip tip={<>Kho mới mặc định nhận <b>tất cả</b> Loại kho đang có, chiến thuật theo mặc định toàn kho ở trên. Chọn một kho để <b>copy nguyên</b> tập loại + chiến thuật riêng của kho đó. Tạo xong vào tab <b>Loại kho</b> để chỉnh từng loại.</>} />
      </span>
      <SingleSelect
        value={copyFrom} onChange={setCopyFrom} triggerClassName="h-8"
        options={[
          { value: '', label: '— Tất cả Loại kho (mặc định) —' },
          ...whList.filter(w => w.id !== selfId).map(w => ({ value: w.id, label: w.name, sub: w.code })),
        ]}
      />
    </div>
  )
}


interface WhRow { id: string; code: string; name: string; address: string | null; is_active: boolean; warehouse_type: string; inventory_mode: string; shipto_codes?: string[] | null; shiptos?: string[]; unlinked_shipto_policy?: string | null; nmsx_code?: string | null; parent_warehouse_id?: string | null; carton_scan_override?: boolean | null; carton_scan_categories?: string[] | null; carton_scan_require_full?: boolean | null; sap_plant?: string | null; sap_storage_locations?: string[] | null; require_weigh_on_start?: boolean | null; require_gate_on_start?: boolean | null; scan_code_types?: string | null; camera_model?: string | null; rotation_principle?: string | null; rotation_required?: boolean | null; putaway_priority?: string | null; putaway_date_mix?: string | null; putaway_block_pick_face?: boolean | null; putaway_block_qa_hold?: boolean | null; putaway_block_full?: boolean | null; putaway_single_ncc?: boolean | null; putaway_enforced?: string[] | null; putaway_same_mat_date_pref?: string | null; putaway_fallback?: string | null; loose_mode?: string | null; loose_max_cartons?: number | null; auto_fill?: boolean | null; noqr_date_tracking?: boolean | null; inbound_over_plan?: string | null; production_qa_gate?: string | null; work_mode?: string | null; lower_from_level?: number | null; separate_lowering_forklift?: boolean | null; cross_trip_pick_radius?: number | null; date_rule_policy?: string | null; dispatch_allow_mix_channels?: boolean | null; dispatch_allow_mix_categories?: boolean | null; dispatch_underload_pct?: number | string | null; dispatch_max_vehicles_per_trip?: number; geo_lat?: number | null; geo_lng?: number | null; geo_source?: 'MANUAL' | 'GPS' | 'GOONG' | 'OSM' | null; geo_accuracy_m?: number | null; geo_at?: string | null; geo_by?: string | null; created_at?: string; updated_at?: string; created_by?: string | null; updated_by?: string | null }

// Bắt buộc quét đủ tem thùng — chỉ có nghĩa khi bật "Quét tới THÙNG khi xuất" (user chốt 15/07)
const CARTON_REQUIRE_OPTS = [
  { value: 'optional', label: 'Không bắt buộc quét đủ', sub: 'quét được bao nhiêu lưu bấy nhiêu — truy vết mềm' },
  { value: 'required', label: 'Bắt buộc quét đủ thùng',  sub: 'pallet thiếu tem thùng → CHẶN Hoàn thành chuyến' },
]

// Chế độ quản tồn — độc lập với warehouse_type (CENTRAL/NPP). Xem migration 20260626_warehouse_inventory_mode.sql
type InvMode = 'QR' | 'QTY' | 'QTY_DATE' | 'NONE'
const INV_MODE_META: Record<InvMode, { label: string; desc: string; badge: string }> = {
  QR:       { label: 'Tồn kho QR',     desc: 'Theo dõi tồn đầy đủ qua QR (pallet/vị trí/quét)', badge: 'border-green-400 text-green-700 bg-green-50' },
  QTY:      { label: 'Tồn kho số lượng', desc: 'Theo dõi tồn dạng số lượng, không pallet/QR',     badge: 'border-sky-400 text-sky-700 bg-sky-50' },
  QTY_DATE: { label: 'Tồn số lượng theo date', desc: 'Tồn số lượng tách theo NSX — nhập tay phải có NSX, xuất trừ FEFO (date cũ trước, chọn được khi cần)', badge: 'border-indigo-400 text-indigo-700 bg-indigo-50' },
  NONE:     { label: 'Không quản tồn',  desc: 'Không theo dõi tồn (điểm trung chuyển/giao nhận)', badge: 'border-slate-300 text-slate-500 bg-slate-50' },
}
const invModeMeta = (m: string) => INV_MODE_META[(m as InvMode)] ?? INV_MODE_META.QR

// Loại mã camera giải, theo TỪNG KHO (Warehouse.scan_code_types — migration 20260821e; user chốt
// 21/08: "kho nào chỉ bắt QR, kho nào chỉ bắt barcode, kho nào bắt cả 2"). Tập format thật nằm ở
// utils/scanEngine (một nguồn) — đây chỉ là nhãn hiển thị.
const SCAN_CODE_OPTS = [{ value: 'QR', label: 'Tem QR' }, { value: 'BARCODE', label: 'Mã vạch (1D)' }]
// Tick độc lập 2 loại ↔ giá trị lưu DB: cả 2 = BOTH, một cái = chính nó. Suy MỘT CHIỀU từ list nên
// không bao giờ có 2 state lệch nhau.
const scanListOf = (v: string | null | undefined): string[] => {
  const s = String(v ?? 'BOTH').toUpperCase()
  return s === 'QR' ? ['QR'] : s === 'BARCODE' ? ['BARCODE'] : ['QR', 'BARCODE']
}
const scanValueOf = (list: string[]): ScanCodeTypes =>
  list.length >= 2 ? 'BOTH' : list[0] === 'BARCODE' ? 'BARCODE' : 'QR'
const SCAN_CODE_META: Record<ScanCodeTypes, { label: string; desc: string; badge: string }> = {
  QR:      { label: "Chỉ tem QR",    desc: "Camera bỏ qua mã vạch — không giải thì không thể đọc sai (kho chỉ dùng tem pallet)", badge: "border-green-400 text-green-700 bg-green-50" },
  BARCODE: { label: "Chỉ mã vạch",   desc: "Chỉ giải mã vạch 1D — KHÔNG quét được tem pallet QR nữa", badge: "border-amber-400 text-amber-700 bg-amber-50" },
  BOTH:    { label: "Cả hai",        desc: "Giải cả tem QR và mã vạch 1D (mặc định)", badge: "border-sky-400 text-sky-700 bg-sky-50" },
}

function WarehouseDialog({ wh, open, onClose, onGotoTypes }: {
  wh: WhRow | null; open: boolean; onClose: () => void
  /** Mở tab Loại kho, lọc sẵn kho này (chiến thuật riêng theo loại khai ở đó) */
  onGotoTypes?: (whId: string) => void
}) {
  const isEdit = !!wh
  const [code,          setCode]          = useState(wh?.code ?? '')
  const [name,          setName]          = useState(wh?.name ?? '')
  const [address,       setAddress]       = useState(wh?.address ?? '')
  const [warehouseType, setWarehouseType] = useState<'CENTRAL' | 'NPP'>((wh?.warehouse_type as 'CENTRAL' | 'NPP') ?? 'CENTRAL')
  const [invMode,       setInvMode]       = useState<InvMode>((wh?.inventory_mode as InvMode) ?? 'QR')
  const [cameraModel,   setCameraModel]   = useState(wh?.camera_model ?? '')      // camera công nghiệp của kho (31/12) — '' = chưa dùng
  const [scanCodeList,  setScanCodeList]  = useState<string[]>(() => scanListOf(wh?.scan_code_types))
  // SHIP-TO NHẬN VÀO KHO (28/09) = khách trỏ kho (`Customer.warehouse_id`) — chọn nhiều từ danh mục Khách, tìm trên server;
  // nhãn của mã đã chọn ghim vào options (luật danh mục lớn). Lưu = gửi danh sách mã, BE đồng bộ vào Customer.
  const [shiptoSel,     setShiptoSel]     = useState<string[]>(wh?.shiptos ?? [])
  const [shiptoSearch,  setShiptoSearch]  = useState('')
  const { data: shiptoFound } = useCustomers({ search: shiptoSearch, page: 1, pageSize: 50 })
  const { data: shiptoLinked } = useCustomers({ warehouseId: wh?.id ?? 'NONE0', page: 1, pageSize: 500 })
  const shiptoLabels = useRef(new Map<string, string>())
  for (const r of [...(shiptoLinked?.rows ?? []), ...(shiptoFound?.rows ?? [])]) shiptoLabels.current.set(r.ship_to_code, `${r.ship_to_code} — ${r.name}`)
  const shiptoOptions = useMemo(() => {
    const seen = new Set<string>(); const out: { value: string; label: string }[] = []
    for (const v of [...shiptoSel, ...(shiptoFound?.rows ?? []).map(r => r.ship_to_code)]) {
      if (seen.has(v)) continue; seen.add(v); out.push({ value: v, label: shiptoLabels.current.get(v) ?? v })
    }
    return out
  }, [shiptoSel, shiptoFound])
  const [unlinkedPolicy, setUnlinkedPolicy] = useState<'NONE' | 'WARN' | 'BLOCK'>((wh?.unlinked_shipto_policy as 'NONE' | 'WARN' | 'BLOCK') ?? 'NONE')
  const [nmsxCode,      setNmsxCode]      = useState(wh?.nmsx_code ?? '')
  const [sapPlant,      setSapPlant]      = useState(wh?.sap_plant ?? '')
  const [sapSlocs,      setSapSlocs]      = useState((wh?.sap_storage_locations ?? []).join(', '))
  // 2 RULE khi Bắt đầu chuyến xuất (user chốt 01/08): rule 1 đăng ký cổng · rule 2 cân — độc lập,
  // bật rule nào chấp hành rule đó, bật cả 2 phải đủ cả 2. Miễn trừ = quyền outbound.weigh_waive.
  const [requireGate,   setRequireGate]   = useState(wh?.require_gate_on_start === true)
  // Kho có xe nâng HẠ riêng? (12/09) — mặc định CÓ = hành vi cũ; kho một xe vừa hạ vừa chuyển tắt đi
  const [sepLower,      setSepLower]      = useState(wh?.separate_lowering_forklift !== false)
  // NHẶT DỌC ĐƯỜNG (13/09) — bán kính theo Ô LƯỚI, 0 = tắt. Giữ dạng CHUỖI để xóa trắng ô được.
  const [pickRadius,    setPickRadius]    = useState(String(wh?.cross_trip_pick_radius ?? 0))
  // ĐIỀU VẬN (24/09) — tham số CẤP KHO cho engine ghép chuyến (chỉ theo kho: một chuyến chở lẫn loại, không có bản theo Loại kho).
  // Ô số giữ dạng CHUỖI để xóa trắng được; ngưỡng Non tải rỗng = theo dòng xe.
  const [dispMix,       setDispMix]       = useState(wh?.dispatch_allow_mix_channels === true)
  const [dispMixCat,    setDispMixCat]    = useState(wh?.dispatch_allow_mix_categories === true)   // 26/09: ghép nhiều Loại kho trên một chuyến
  const [dispUnderload, setDispUnderload] = useState(wh?.dispatch_underload_pct == null ? '' : String(wh.dispatch_underload_pct))
  const [dispMaxVeh, setDispMaxVeh] = useState(String(wh?.dispatch_max_vehicles_per_trip ?? 3))
  // 02/10 (điều vận trên bản đồ): ngưỡng đường vòng cho gộp xe Non tải KHÁC TỈNH — trống = tắt (chỉ gộp cùng tỉnh như trước)
  const [requireWeigh,  setRequireWeigh]  = useState(wh?.require_weigh_on_start === true)
  // %DATE THEO KHÁCH HÀNG / KÊNH (11/09) — chỉ tầng KHO (luật theo KHÁCH, không theo loại hàng).
  // Mặc định OFF cho mọi kho đang chạy: áp tự động là đổi hành vi, không tự bật hộ ai.
  const [dateRulePolicy, setDateRulePolicy] = useState(wh?.date_rule_policy ?? 'OFF')
  // CHIẾN THUẬT MẶC ĐỊNH TOÀN KHO — xuất (14/08) + nhập (15/08) + thang 3 bước (21/08).
  // Gom vào MỘT object vì đúng bộ field này còn được khai lại ở tầng LOẠI KHO (StrategyFields
  // dùng chung 2 tầng); tách 12 useState rồi chép sang tầng kia là đẻ bản thứ hai.
  const [strat, setStrat] = useState<StrategyValue>({
    rotation_principle:         wh?.rotation_principle ?? 'FEFO',
    rotation_required:          wh?.rotation_required === true,
    putaway_priority:           wh?.putaway_priority ?? 'CONSOLIDATE',
    putaway_date_mix:           wh?.putaway_date_mix ?? 'ANY',
    putaway_block_pick_face:    wh?.putaway_block_pick_face === true,
    putaway_block_qa_hold:      wh?.putaway_block_qa_hold === true,
    putaway_block_full:         wh?.putaway_block_full === true,
    putaway_single_ncc:         wh?.putaway_single_ncc === true,
    putaway_enforced:           Array.isArray(wh?.putaway_enforced) ? wh!.putaway_enforced! : [],
    putaway_enforced_off:       null,   // chỉ tầng LOẠI mới có (ép 1 luật của kho về chỉ-cảnh-báo)
    putaway_same_mat_date_pref: wh?.putaway_same_mat_date_pref ?? 'NONE',
    putaway_fallback:           wh?.putaway_fallback ?? 'BY_CODE',
    loose_mode:                 wh?.loose_mode ?? 'REMAINDER',
    loose_max_cartons:          wh?.loose_max_cartons ?? null,
    auto_fill:                  wh?.auto_fill === true,
    noqr_date_tracking:         wh?.noqr_date_tracking === true,
    inbound_over_plan:          wh?.inbound_over_plan ?? null,
    work_mode:                  wh?.work_mode ?? 'MANUAL',
    lower_from_level:           wh?.lower_from_level ?? 2,
  })
  const scanCodes = scanValueOf(scanCodeList)
  const patchStrat = (p: Partial<StrategyValue>) => setStrat(s => ({ ...s, ...p }))
  // Kho mới: copy nguyên tập loại + chiến thuật riêng từ kho khác (sửa từng loại ở TAB LOẠI KHO)
  const [copyFrom, setCopyFrom] = useState('')
  const [parentId,      setParentId]      = useState(wh?.parent_warehouse_id ?? '__none__')
  const [isActive,      setIsActive]      = useState(wh?.is_active ?? true)
  // Quét tới thùng khi xuất — setup TẠI KHO: công tắc (mặc định TẮT) + CHỌN các Loại kho phải quét ở kho này
  const [cartonScan,    setCartonScan]    = useState(wh?.carton_scan_override === true)
  const [cartonCats,    setCartonCats]    = useState<string[]>(wh?.carton_scan_categories ?? [])
  const [cartonRequire, setCartonRequire] = useState(wh?.carton_scan_require_full === true ? 'required' : 'optional')
  const { data: whTypesForCarton = [] } = useWarehouseTypes()   // taxonomy đầy đủ (trang quản trị)
  const [err, setErr] = useState('')

  // Danh sách kho làm parent: kho thường (không phải kho phụ), trừ chính mình
  const { data: allWhForParent = [] } = useWarehouses(false)
  // Ghim kho (02/10, điều vận trên bản đồ): cửa ghi RIÊNG, dòng SỐNG từ danh sách để lưu xong ghim trong form đổi theo
  const setLoc = useSetWarehouseLocation()
  const geocodeWh = useGeocodeWarehouse()
  const liveWh = (allWhForParent as WhRow[]).find(w => w.id === wh?.id) ?? wh
  const parentOpts = [
    { value: '__none__', label: '— Kho thường (không trực thuộc) —' },
    ...(allWhForParent as WhRow[])
      .filter(w => !w.parent_warehouse_id && w.id !== wh?.id)
      .map(w => ({ value: w.id, label: w.name, sub: w.code })),
  ]

  const { mutate: create, isPending: creating } = useCreateWarehouse()
  const { mutate: update, isPending: updating } = useUpdateWarehouse()
  const isPending = creating || updating

  function handleSubmit() {
    setErr('')
    if (!code.trim() || !name.trim()) { setErr('Mã và tên kho là bắt buộc'); return }
    const parent_warehouse_id = parentId === '__none__' ? null : parentId
    if (cartonScan && cartonCats.length === 0) { setErr('Bật quét tới thùng thì chọn ít nhất 1 Loại kho phải quét'); return }
    if (scanCodeList.length === 0) { setErr('Camera quét loại mã: phải chọn ít nhất 1 loại (bỏ hết thì camera không đọc được gì)'); return }
    const carton_scan_override = cartonScan
    const carton_scan_categories = cartonScan ? cartonCats : null
    const carton_scan_require_full = cartonScan && cartonRequire === 'required'
    const putaway = {
      putaway_priority: strat.putaway_priority ?? 'CONSOLIDATE',
      putaway_date_mix: strat.putaway_date_mix ?? 'ANY',
      putaway_block_pick_face: strat.putaway_block_pick_face === true,
      putaway_block_qa_hold: strat.putaway_block_qa_hold === true,
      putaway_block_full: strat.putaway_block_full === true,
      putaway_single_ncc: strat.putaway_single_ncc === true,
      putaway_enforced: strat.putaway_enforced ?? [],
      putaway_same_mat_date_pref: strat.putaway_same_mat_date_pref ?? 'NONE',
      putaway_fallback: strat.putaway_fallback ?? 'BY_CODE',
    }
    const looseMax = strat.loose_max_cartons
    if (looseMax !== null && (!Number.isFinite(looseMax) || looseMax < 1 || looseMax > 100000))
      { setErr('Trần nhặt lẻ (thùng) phải là số 1–100.000 (để trống = không chặn)'); return }
    const lowerLvl = strat.lower_from_level
    if (lowerLvl !== null && (!Number.isFinite(lowerLvl) || lowerLvl < 1 || lowerLvl > 50))
      { setErr('Tầng bắt đầu cần xe hạ phải là số 1–50'); return }
    const rot = {
      rotation_principle: strat.rotation_principle ?? 'FEFO', rotation_required: strat.rotation_required === true,
      loose_mode: strat.loose_mode ?? 'REMAINDER', loose_max_cartons: looseMax,
      auto_fill: strat.auto_fill === true,   // tự ra lệnh fill hàng nhặt lẻ (15/09)
      noqr_date_tracking: strat.noqr_date_tracking === true,   // hàng không tem theo NSX ở kho QR (26/11)
      inbound_over_plan: strat.inbound_over_plan || null,      // nhập vượt kế hoạch (26/11) — '' / null = như cũ
      // Chỉ dẫn công việc (Directed Work 1c) — BE gác điều kiện bật Hướng dẫn (kho QR + đã vẽ Sơ đồ kho)
      work_mode: strat.work_mode ?? 'MANUAL', lower_from_level: lowerLvl ?? 2,
    }
    if (isEdit) {
      update(
        { id: wh.id, name: name.trim(), address: address.trim() || undefined, is_active: isActive, warehouse_type: warehouseType, inventory_mode: invMode, shipto_codes: shiptoSel.length ? shiptoSel.join(',') : '', unlinked_shipto_policy: unlinkedPolicy, nmsx_code: nmsxCode, parent_warehouse_id, carton_scan_override, carton_scan_categories, carton_scan_require_full, sap_plant: sapPlant, sap_storage_locations: sapSlocs, require_weigh_on_start: requireWeigh, require_gate_on_start: requireGate, scan_code_types: scanCodes, camera_model: cameraModel || null, date_rule_policy: dateRulePolicy, separate_lowering_forklift: sepLower, cross_trip_pick_radius: Number(pickRadius) || 0, dispatch_allow_mix_channels: dispMix, dispatch_allow_mix_categories: dispMixCat, dispatch_underload_pct: dispUnderload.trim() === '' ? null : Number(dispUnderload), dispatch_max_vehicles_per_trip: Math.min(5, Math.max(1, Math.trunc(Number(dispMaxVeh)) || 1)), ...rot, ...putaway },
        {
          // Bật/tắt "Áp %Date tự động" đã ghi thẳng vào đơn đang mở — phải NÓI RA số dòng vừa đổi,
          // không thì lại đúng cảnh "bấm Lưu xong không thấy gì xảy ra" (user 12/09).
          onSuccess: (saved) => {
            const a = saved?.date_rule_applied
            toast({ title: `Đã lưu kho ${name.trim()}`, description: APPLY_NOTE })
            if (a && (a.updated > 0 || a.note)) toast({
              title: a.updated > 0
                ? `Đã áp %Date cho ${a.updated.toLocaleString('vi-VN')} dòng hàng đang mở`
                : 'Chưa áp được cho đơn đang mở',
              description: a.note ?? [
                a.applied ? `${a.applied} dòng nhận mức theo khách / kênh` : '',
                a.cleared ? `${a.cleared} dòng gỡ mức máy đã áp` : '',
                a.kept_manual ? `${a.kept_manual} dòng giữ nguyên vì đã chốt tay` : '',
                a.trips_replanned ? `${a.trips_replanned} chuyến đang xuất đã sắp lại việc` : '',
              ].filter(Boolean).join(' · '),
            })
            onClose()
          },
          onError: e => setErr(apiMsg(e)),
        }
      )
    } else {
      create(
        { code: code.trim(), name: name.trim(), address: address.trim() || undefined, warehouse_type: warehouseType, inventory_mode: invMode, shipto_codes: shiptoSel.length ? shiptoSel.join(',') : '', unlinked_shipto_policy: unlinkedPolicy, nmsx_code: nmsxCode, parent_warehouse_id, carton_scan_override, carton_scan_categories, carton_scan_require_full, sap_plant: sapPlant, sap_storage_locations: sapSlocs, require_weigh_on_start: requireWeigh, require_gate_on_start: requireGate, scan_code_types: scanCodes, camera_model: cameraModel || null, date_rule_policy: dateRulePolicy, separate_lowering_forklift: sepLower, cross_trip_pick_radius: Number(pickRadius) || 0, dispatch_allow_mix_channels: dispMix, dispatch_allow_mix_categories: dispMixCat, dispatch_underload_pct: dispUnderload.trim() === '' ? null : Number(dispUnderload), dispatch_max_vehicles_per_trip: Math.min(5, Math.max(1, Math.trunc(Number(dispMaxVeh)) || 1)), ...rot, ...putaway, copy_from_warehouse_id: copyFrom || null },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) }
      )
    }
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? `Sửa kho: ${wh?.name ?? ''}` : 'Thêm kho'}
      // Form kho có nhiều nhóm cấu hình → panel 80% màn hình + dàn cột, đỡ cuộn dài (user chốt 21/08)
      size="xl" footer={<>
          <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
          <Button size="sm" className="h-11 sm:h-9" onClick={handleSubmit} disabled={isPending || !code.trim() || !name.trim()}>
            {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
          </Button>
        </>}>
        <div className="space-y-3">
          {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
          {/* Panel rộng 80% ⇒ dàn LƯỚI thay vì một cột dài: cùng số field mà nhìn hết trong 1 màn.
              Khung nhóm = SettingsGroup (khuôn AppSheet 24/08 — band tiêu đề đậm màu thống nhất). */}
          <SettingsGroup title="Thông tin kho">
            <div className="py-2 grid gap-x-3 gap-y-2 sm:grid-cols-2 xl:grid-cols-3 items-start">
          <div className="space-y-1">
            <Label className="text-xs">Mã kho <span className="text-red-500">*</span></Label>
            <Input value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="BV, BB, HN…" disabled={isEdit} className="text-xs" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Tên kho <span className="text-red-500">*</span></Label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="Kho Ba Vì, Kho Bàu Bàng…" className="text-xs" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Địa chỉ</Label>
            <Input value={address} onChange={e => setAddress(e.target.value)} className="text-xs" />
          </div>
          {/* GHIM KHO trên bản đồ (02/10, điều vận trên bản đồ): điểm xuất phát mọi phép đo km — lưu bằng nút riêng trong ô
              (cửa PATCH /warehouses/:id/location), không đi chung nút Lưu. Kho mới: tạo xong mở lại để chấm. */}
          {isEdit && liveWh && (
            <div className="space-y-1 sm:col-span-2 xl:col-span-3">
              <Label className="text-xs">Vị trí kho trên bản đồ</Label>
              <GeoPicker
                value={liveWh.geo_lat != null && liveWh.geo_lng != null ? { lat: Number(liveWh.geo_lat), lng: Number(liveWh.geo_lng) } : null}
                meta={{ source: liveWh.geo_source ?? null, accuracy_m: liveWh.geo_accuracy_m == null ? null : Number(liveWh.geo_accuracy_m), at: liveWh.geo_at ?? null, by: liveWh.geo_by ?? null }}
                address={liveWh.address}
                canEdit
                saving={setLoc.isPending}
                onSave={p => setLoc.mutateAsync(p ? { id: liveWh.id, ...p } : { id: liveWh.id, lat: null, lng: null }).catch(e => { setErr(apiMsg(e)); throw e })} />
              <div className="flex flex-wrap items-center gap-2">
                {/* máy định vị theo địa chỉ kho (02/10) — không đè ghim do người; muốn máy làm lại thì Xóa ghim trước */}
                {(liveWh.geo_lat == null || liveWh.geo_source === 'GOONG' || liveWh.geo_source === 'OSM') && (
                  <Button type="button" size="sm" variant="outline" className="h-8 text-xs" disabled={geocodeWh.isPending || !liveWh.address}
                    title={!liveWh.address ? 'Kho chưa có địa chỉ' : 'Máy định vị theo địa chỉ kho (Goong tới số nhà; không khóa thì OpenStreetMap tới phường/xã)'}
                    onClick={() => { setErr(''); geocodeWh.mutate(liveWh.id, { onError: e => setErr(apiMsg(e)) }) }}>
                    <MapPin className="h-3.5 w-3.5 mr-1" />{geocodeWh.isPending ? 'Đang định vị…' : 'Định vị theo địa chỉ'}
                  </Button>
                )}
                <p className="text-[11px] text-slate-400">Điều vận đo km từ ghim này tới từng khách — kho chưa có ghim thì tab Bản đồ không đo được.</p>
              </div>
            </div>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Chức năng kho <span className="text-red-500">*</span></Label>
            <SingleSelect
              value={warehouseType}
              onChange={v => setWarehouseType(v as 'CENTRAL' | 'NPP')}
              searchable={false}
              options={[
                { value: 'CENTRAL', label: 'Kho tổng' },
                { value: 'NPP', label: 'Kho NPP' },
              ]}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Chế độ quản tồn <span className="text-red-500">*</span></Label>
            <SingleSelect
              value={invMode}
              onChange={v => setInvMode(v as InvMode)}
              searchable={false}
              options={(Object.keys(INV_MODE_META) as InvMode[]).map(m => ({ value: m, label: INV_MODE_META[m].label }))}
            />
            <p className="text-[10px] text-slate-400">{INV_MODE_META[invMode].desc}</p>
          </div>
          <div className="space-y-1">
            <span className="flex items-center gap-1">
              <Label className="text-xs">Camera quét loại mã <span className="text-red-500">*</span></Label>
              <InfoTip tip={<>Tick những loại mã camera ở kho này được phép đọc. Mã vạch 1D (EAN/Code128…) <b>không có mã sửa lỗi</b> như QR nên vạch mờ có thể đọc ra số không có thật — kho chỉ dùng tem QR thì bỏ tick <b>Mã vạch</b>, không giải thì không thể đọc sai, lại đỡ pin. Kho có hàng NCC dán mã vạch trên thùng thì tick cả hai. Bỏ tick hết = camera không đọc được gì nên không lưu được.</>} />
            </span>
            {/* Checkbox dropdown: 2 loại mã tick ĐỘC LẬP (đúng bản chất "camera đọc những gì"),
                searchable=false vì chỉ 2 dòng + ô search autoFocus bị focus-trap của Dialog giật. */}
            <MultiSelectFilter label="Loại mã" searchable={false} options={SCAN_CODE_OPTS}
              selected={scanCodeList} onChange={setScanCodeList} width="w-full" />
            <p className="text-[10px] text-slate-400">{SCAN_CODE_META[scanCodes].desc}</p>
          </div>
          <div className="space-y-1">
            <span className="flex items-center gap-1">
              <Label className="text-xs">Camera công nghiệp</Label>
              <InfoTip tip="Model camera gắn ở kho này. Có khai thì kho mới hiện trong ô Ghi vào kho của trạm camera xe nâng, và chỉ người được giao kho này mới chọn được." />
            </span>
            <SingleSelect value={cameraModel} onChange={setCameraModel} searchable={false}
              options={[{ value: '', label: 'Chưa dùng camera' }, ...LINKED_CAM_KEYS.map(k => ({ value: k, label: LINKED_CAMS[k].model }))]} />
          </div>
          <div className="space-y-1">
            <span className="flex items-center gap-1">
              <Label className="text-xs">Trực thuộc kho (kho phụ nội bộ)</Label>
              <InfoTip tip={<>Kho phụ (tổ sản xuất tại site): nhận hàng qua chuyển kho từ parent hoặc tự tạo phiếu nhập như kho thường; xuất chỉ được xuất trả parent hoặc xuất tiêu hao. Chuyển nội bộ không cần biển số/booking ĐVVT.</>} />
            </span>
            <SingleSelect options={parentOpts} value={parentId} onChange={setParentId}
              placeholder="— Kho thường (không trực thuộc) —" searchPlaceholder="Tìm kho…" triggerClassName="w-full" />
          </div>
          <div className="space-y-1">
            <span className="flex items-center gap-1">
              <Label className="text-xs">Ship-to nhận vào kho này</Label>
              <InfoTip tip={<>Chuyến xuất tới các ship-to này là <b>chuyển kho về đây</b>: kho nhận có kế hoạch nhập và xác nhận theo chế độ quản tồn của kho (QR / QTY / NONE). Ship-to trùng <b>mã kho</b> tự có sẵn. Một ship-to chỉ trỏ được một kho; đây chính là ô "Kho nhận" trên trang Khách hàng.</>} />
            </span>
            <MultiSelectFilter label="Ship-to" options={shiptoOptions} selected={shiptoSel} onChange={setShiptoSel}
              serverSearch onSearchChange={setShiptoSearch} selectedFirst width="w-full" />
            {shiptoSel.length > 0 && <p className="text-[10px] font-mono text-slate-500 break-all">{shiptoSel.join(', ')}</p>}
          </div>
          <div className="space-y-1">
            <span className="flex items-center gap-1">
              <Label className="text-xs">Mã NMSX (kho tổng)</Label>
              <InfoTip tip={<>Đoạn thứ 6 của QR pallet + tiền tố mã vị trí. Để trống nếu kho không có NMSX (vị trí sẽ dùng mã kho). Không trùng giữa các kho.</>} />
            </span>
            <Input value={nmsxCode} onChange={e => setNmsxCode(e.target.value.toUpperCase())} placeholder="vd: B, D…" maxLength={8} className="text-xs" />
          </div>
          {/* Map SAP → kho: để CHẶN upload VL06O của kho khác (user chốt 26/07). File VL06O mang mã SAP
              Plant/Storage Location, không phải mã kho app → phải khai ở đây mới siết được theo kho. */}
          <div className="space-y-1 sm:col-span-2 xl:col-span-1">
            <span className="flex items-center gap-1">
              <Label className="text-xs">Mã SAP của kho</Label>
              <InfoTip tip={<>Lấy đúng giá trị 2 cột <b>Plant</b> + <b>Storage Location</b> trong file VL06O. Nhiều Storage Location cách nhau dấu phẩy; để trống = mọi Storage Location của Plant đó thuộc kho này. Chưa khai → dòng SAP đó KHÔNG bị chặn (app chỉ cảnh báo sau khi upload).</>} />
            </span>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-[10px] text-slate-500">Plant SAP</Label>
                <Input value={sapPlant} onChange={e => setSapPlant(e.target.value.toUpperCase())} placeholder="vd: 1102" maxLength={12} className="text-xs" />
              </div>
              <div className="space-y-1">
                <Label className="text-[10px] text-slate-500">Storage Location</Label>
                <Input value={sapSlocs} onChange={e => setSapSlocs(e.target.value.toUpperCase())} placeholder="vd: FG01, FG02" className="h-8 text-sm" />
              </div>
            </div>
          </div>
            </div>
          </SettingsGroup>
          {/* KHU VỰC XUẤT — MỌI nhóm XUẤT đứng liền nhau, rồi mới tới khu NHẬP (user chốt 16/09: "đưa các hạng
              mục setting giống nhau về 1 khu vực — rule theo khu vực kể cả khi xóa, thêm mới"; cổng tĩnh
              `settings_area_interleaved` gác). Nhóm DÙNG CHUNG hai tầng lấy từ StrategyFields (khu XUẤT), nhóm
              riêng tầng kho khai ngay đây. Thêm nhóm XUẤT mới → đặt TRONG lưới này, đừng nối vào cuối form. */}
          <div className="grid gap-3 xl:grid-cols-2 items-start [&>*]:min-w-0">
          {/* 2 RULE khi Bắt đầu chuyến xuất (user chốt 01/08) — độc lập, bật rule nào chấp hành
              rule đó, bật cả 2 phải đủ cả 2. Miễn trừ duy nhất = duyệt trên chuyến (outbound.weigh_waive). */}
          <SettingsGroup area="XUẤT" title="Rule khi Bắt đầu chuyến">
            <SettingRow label="Rule 1 — Xe phải có ĐĂNG KÝ CỔNG"
              desc="Bắt đầu phải chọn xe từ Đăng ký cổng (đúng kho, chiều xuất, đã vào cổng, biển khớp) — khóa đường nhập biển tay."
              tip={<>Xe không đăng ký (giao lẻ, xe máy, nhân viên nhận…) → người có quyền <b>Bỏ qua cổng/cân</b> duyệt trên chuyến.</>}
              htmlFor="wh-requiregate"
              control={<Switch id="wh-requiregate" checked={requireGate} onCheckedChange={setRequireGate} />} />
            <SettingRow label="Rule 2 — Xe phải CÂN BÌ (kho có trạm cân)"
              desc="Biển xe phải khớp 1 phiếu cân chưa hoàn thành của hôm nay — phiếu tự gắn chuyến để đối chiếu KL."
              tip={<>Xe không cân được (hỏng cân…) → duyệt <b>Bỏ qua cân</b> trên chuyến như rule 1.</>}
              htmlFor="wh-requireweigh"
              control={<Switch id="wh-requireweigh" checked={requireWeigh} onCheckedChange={setRequireWeigh} />} />
          </SettingsGroup>
          {/* KHO NHẬN (28/09): ship-to trông như kho WMS mà chưa trỏ — nhắc / chặn là CẤU HÌNH của kho xuất, mặc định im (hành vi cũ) */}
          <SettingsGroup area="XUẤT" title="Kho nhận (chuyển kho)">
            <SettingRow label="Ship-to có vẻ là kho WMS mà chưa trỏ kho"
              desc="Tên khách trùng tên một kho đang hoạt động nhưng chưa được trỏ kho nhận. Khách ngoài không bao giờ bị nhắc."
              tip={<>Không: im lặng, chuyến hoàn thành như bán ra ngoài (tài xế tự xác nhận). <b>Nhắc</b>: chip vàng trên chuyến + danh sách, không chặn. <b>Chặn</b>: không cho Hoàn thành tới khi trỏ kho (khai ở ô "Ship-to nhận" phía trên hoặc Khách hàng → Kho nhận). Chuyến đã hoàn thành trước khi trỏ kho thì dùng nút "Đẩy lại cho kho nhận" trên chuyến.</>}
              control={<SingleSelect
                value={unlinkedPolicy}
                onChange={v => setUnlinkedPolicy(v as 'NONE' | 'WARN' | 'BLOCK')}
                searchable={false}
                triggerClassName="w-40"
                options={[
                  { value: 'NONE', label: 'Không' },
                  { value: 'WARN', label: 'Nhắc' },
                  { value: 'BLOCK', label: 'Chặn hoàn thành' },
                ]}
              />} />
          </SettingsGroup>
          <SettingsGroup area="XUẤT" title="Quét tem thùng">
            <SettingRow label="Quét tới THÙNG khi xuất"
              desc="Mặc định tắt. Bật thì chọn các Loại kho phải quét tem thùng tại kho này (đính kèm truy vết, không tính tồn theo thùng)."
              htmlFor="wh-cartonscan"
              control={<Switch id="wh-cartonscan" checked={cartonScan} onCheckedChange={setCartonScan} />}>
              {cartonScan && (
                <div className="space-y-1">
                  <Label className="text-xs">Loại kho phải quét thùng ở kho này *</Label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {whTypesForCarton.map(t => (
                      <label key={t.id} className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-[12px] cursor-pointer ${cartonCats.includes(t.value) ? 'border-blue-400 bg-blue-50' : 'border-slate-200'}`}>
                        <input type="checkbox" className="h-3.5 w-3.5 accent-blue-600" checked={cartonCats.includes(t.value)}
                          onChange={() => setCartonCats(p => p.includes(t.value) ? p.filter(x => x !== t.value) : [...p, t.value])} />
                        {t.value}
                      </label>
                    ))}
                  </div>
                  <Label className="text-xs pt-1 block">Quét đủ thùng</Label>
                  <SingleSelect options={CARTON_REQUIRE_OPTS} value={cartonRequire} onChange={setCartonRequire}
                    triggerClassName="h-8 w-full text-sm" />
                  <p className="text-[10px] text-slate-400">Bắt buộc: khi Hoàn thành chuyến, mỗi pallet đã quét phải đính đủ tem thùng khớp mã (bằng số thùng của pallet) — thiếu sẽ bị chặn kèm danh sách pallet.</p>
                </div>
              )}
            </SettingRow>
          </SettingsGroup>
          {/* CHIẾN THUẬT XUẤT MẶC ĐỊNH TOÀN KHO (14–15/08 + thang 3 bước 21/08) — phần DÙNG CHUNG cho cả kho;
              khai riêng cho từng Loại kho làm ở TAB LOẠI KHO (user chốt 21/08), cùng bộ control
              `components/wms/StrategyFields.tsx`. Hai ô chỉ có ở tầng KHO (xe nâng là nguồn lực của kho, không
              của loại hàng) truyền qua `guidedExtra` để nằm TRONG nhóm Chỉ dẫn công việc, không thành hộp rời. */}
          <OutboundStrategyFields mode="warehouse" idPrefix="wh" value={strat} inherited={strat} onPatch={patchStrat}
            guidedExtra={<>
              {/* XE HẠ RIÊNG — kho một xe vừa hạ vừa chuyển mà để mặc định thì người đó phải đổi tab hai lần +
                  bấm hai lần cho MỘT pallet, và dòng bị khóa "chờ xe hạ" bởi chính mình (rà theo vai 12/09). */}
              <SettingRow label={<>Kho có xe nâng <b>hạ</b> riêng</>}
                desc={<>Bật (mặc định): xe chuyển chờ xe hạ, hai bảng riêng. Tắt: một xe vừa hạ vừa chuyển — bảng
                  “Cần đưa ra” gộp hai chặng thành một nút <b>Hạ &amp; đưa ra</b>, tab “Cần hạ” ẩn.</>}
                htmlFor="wh-sep-lower"
                control={<Switch id="wh-sep-lower" checked={sepLower} onCheckedChange={setSepLower} />} />
              {/* NHẶT DỌC ĐƯỜNG (13/09) — chỉ có nghĩa khi kho có XE HẠ RIÊNG, vì chỉ bảng "Cần hạ" mới chuyển
                  pallet từ ô ra ĐIỂM ĐẶT DÃY rồi đi tiếp; bảng "Cần đưa ra" việc nào cũng kết thúc tại cửa. */}
              {sepLower && (
                <SettingRow label="Nhặt dọc đường — bán kính (số ô)"
                  desc={<>Xe nâng đứng ở một điểm đặt dãy mà có việc của <b>chuyến khác</b> trong bán kính này thì bảng
                    “Cần hạ” đưa việc đó lên làm luôn. Thứ tự vẫn bám theo chuyến. <b>0 = tắt</b> (mặc định).</>}
                  tip={<>Đo trên bản vẽ Kho Ba Vì (1 ô ≈ 1,2 m, 8 chuyến × 10 việc): <b>12–24 ô</b> (≈ 14–29 m) tiết
                    kiệm <b>14 % quãng đường</b> mà xe vẫn rời cửa sớm hơn; khai lớn hơn không lợi thêm, khai nhỏ hơn
                    (4 ô) vẫn được ~10 %. Kho có hàng dồn trong vài dãy thì gần như không lợi gì — cứ để 0.</>}
                  control={<Input id="wh-pick-radius" type="number" min={0} max={200} className="h-7 w-24 text-xs text-right"
                    value={pickRadius} onChange={e => setPickRadius(e.target.value)} placeholder="0" />} />
              )}
            </>} />
          {/* ĐIỀU VẬN (24/09) — tham số cho máy ghép chuyến (trang Điều vận). CHỈ tầng kho: ghép chuyến là việc của cả kho,
              một chuyến chở lẫn loại hàng nên không có bản khai theo Loại kho. Mặc định = 3 điểm · không trộn kênh · Non tải theo dòng xe. */}
          <SettingsGroup area="XUẤT" title="Điều vận — ghép chuyến">
            {/* 02/10: BỎ "Điểm giao tối đa một chuyến" của kho (user: "khách và dòng xe muốn được ghép phải khai, không khai thì cảnh báo") —
                số điểm giao khai ở Cài đặt TMS → Mã dòng xe và Khách hàng / Kênh; chip "Khai thiếu" trên bàn điều vận nêu chỗ chưa khai */}
            <SettingRow label="Số xe tối đa trên một thẻ (một Số xe)"
              desc="Máy so thêm tổ hợp nhiều xe (vd xe 8 tấn + xe 2 tấn thay cho xe 15 tấn) và chọn khi rẻ hơn; OD lớn hơn mọi xe khách được vào thì đi nguyên trên một thẻ nhiều xe thay vì bị tách. 1 = một xe / thẻ (1–5)."
              tip={<>Mặc định 3. Tổ hợp xe chỉ dùng để TÍNH CƯỚC: cước dự tính của chuyến = tổng cước các xe, Kế hoạch xuất ghi "+N xe" để ĐVVT biết. Booking, đăng ký cổng, phiếu cân vẫn đi theo xe thật ĐVVT điều tới.</>}
              control={<Input id="wh-disp-max-veh" type="number" min={1} max={5} className="h-7 w-24 text-xs text-right"
                value={dispMaxVeh} onChange={e => setDispMaxVeh(e.target.value)} placeholder="3" />} />
            {/* 08/10 (user: "config TMS ở kho là không phù hợp, bởi nó là của TMS"): ô "Xe tuyến liên tỉnh — đường vòng tối đa (%)" CHUYỂN sang
                Cài đặt TMS → Loại xe (cha) → Mã dòng xe (con, Chung / theo kho) — cùng thang với "Ghép nhiều xe trên một thẻ" */}
            <SettingRow label="Cho trộn kênh khách trên một xe"
              desc="Tắt (mặc định) = NPP, BHX, KA… đi xe riêng dù cùng phường. Bật = máy được ghép khách khác kênh vào cùng chuyến."
              htmlFor="wh-disp-mix"
              control={<Switch id="wh-disp-mix" checked={dispMix} onCheckedChange={setDispMix} />} />
            <SettingRow label="Cho ghép nhiều Loại kho trên một chuyến"
              desc="Tắt (mặc định) = FG01 đi xe FG01, FG02 đi xe FG02 dù cùng phường. Bật = máy được ghép chung khi dòng xe chở được mọi điều kiện bảo quản của hàng (xe kết hợp)."
              tip={<>Loại kho khai <b>"Đi kèm đơn khi điều vận"</b> (POSM) luôn đi cùng xe với hàng chính và không tính là ghép lẫn. Một OD tự chứa hai Loại kho thì không tách được — máy xếp nó một chuyến và ghi cảnh báo. Trên bàn ghép xe, người vẫn kéo được OD khác loại vào cùng xe; máy chỉ cảnh báo.</>}
              htmlFor="wh-disp-mix-cat"
              control={<Switch id="wh-disp-mix-cat" checked={dispMixCat} onCheckedChange={setDispMixCat} />} />
            <SettingRow label="Ngưỡng Non tải của kho (%)"
              desc="Chuyến dưới ngưỡng này bị gắn Non tải và máy cố gộp. Để trống = dùng ngưỡng khai trên từng dòng xe con."
              control={<Input id="wh-disp-underload" type="number" min={1} max={100} className="h-7 w-24 text-xs text-right"
                value={dispUnderload} onChange={e => setDispUnderload(e.target.value)} placeholder="theo dòng xe" />} />
          </SettingsGroup>
          {/* %DATE THEO KHÁCH HÀNG / KÊNH (user chốt 11/09) — CHỈ tầng kho: luật đi theo KHÁCH NHẬN,
              không theo loại hàng, nên không có bản khai riêng ở tab Loại kho. */}
          <SettingsGroup area="XUẤT" title="Quy định date theo khách hàng"
            tip={<>
              Thay vì chốt tay từng dòng (production ~1.000 dòng/ngày), hệ thống lấy %Date mặc định từ
              danh mục <b>Khách hàng</b> (menu Cấu hình) theo mã ship-to của chuyến: %Date riêng của
              khách trước, không có thì lấy mức của <b>Kênh</b> (Kho tổng / NPP / BHX / KA / MT…).
              <br /><br />
              Dòng đã <b>chốt tay</b> và dòng có <b>%Date của VL06O</b> không bao giờ bị đè. Khách chưa
              có trong danh mục hoặc <b>chưa phân kênh</b> thì KHÔNG được cấp %Date tự động — máy không đoán.
              <br /><br />
              Bật (hoặc tắt) ở đây <b>áp ngay</b> cho cả đơn đang mở của kho này, rồi báo lại số dòng vừa đổi.
              Bật cũng có nghĩa kho này <b>đi theo quy định date</b>: dòng chưa khai thì không quét / không nhặt lẻ được.
            </>}>
            <SettingRow label="Áp %Date tự động"
              desc={<>Ghi chú của CS là chỗ <b>người</b> phải đọc — chọn "chỉ dòng không có ghi chú" để máy tránh đúng những dòng đó.</>}>
              <SingleSelect value={dateRulePolicy} onChange={setDateRulePolicy} triggerClassName="h-8"
                options={[
                  { value: 'OFF',     label: 'Tắt',                       sub: 'mặc định — thủ kho chốt tay như hiện nay' },
                  { value: 'NO_NOTE', label: 'Chỉ dòng KHÔNG có ghi chú CS', sub: 'khuyên dùng — dòng có ghi chú để người đọc rồi chốt' },
                  { value: 'ALL',     label: 'Áp toàn bộ',                sub: 'mọi dòng chưa chốt tay, kể cả dòng có ghi chú CS' },
                ]} />
            </SettingRow>
          </SettingsGroup>
          </div>
          {/* KHU VỰC NHẬP — sau khi hết mọi nhóm XUẤT */}
          <div className="grid gap-3 xl:grid-cols-2 items-start [&>*]:min-w-0">
            <InboundStrategyFields mode="warehouse" idPrefix="wh" value={strat} inherited={strat} onPatch={patchStrat} invMode={invMode} />
          </div>
          {isEdit ? (
            <button type="button" onClick={() => onGotoTypes?.(wh.id)}
              className="w-full rounded-md border border-sky-200 bg-sky-50 px-2.5 py-2 text-left text-xs text-sky-800 hover:bg-sky-100">
              <span className="font-medium">Loại kho &amp; chiến thuật riêng của kho này →</span>
              <span className="block text-[10px] text-sky-700/80 mt-0.5">
                Mở tab <b>Loại kho</b> đã lọc sẵn kho này: chọn loại kho này vận hành, khai chiến thuật
                khác mặc định cho từng loại (vd thành phẩm FEFO, nguyên liệu FIFO).
              </span>
            </button>
          ) : (
            <CopyTypesField copyFrom={copyFrom} setCopyFrom={setCopyFrom}
              whList={allWhForParent as WhRow[]} />
          )}
          {isEdit && (
            <div className="flex items-center gap-2">
              <Switch id="wh-active" checked={isActive} onCheckedChange={setIsActive} />
              <Label htmlFor="wh-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
            </div>
          )}
        </div>
    </FormSheet>
  )
}

// ─── Zone Dialog ──────────────────────────────────────────────────────────────

function ZoneDialog({ zone, warehouseId, warehouses, warehouseTypes, open, onClose }: {
  zone: WarehouseZone | null; warehouseId: string; warehouses: WhRow[]
  warehouseTypes: { id: string; value: string }[]; open: boolean; onClose: () => void
}) {
  const isEdit = !!zone
  const [selectedWhId, setSelectedWhId] = useState(zone?.warehouse_id ?? warehouseId)
  const [code,     setCode]     = useState(zone?.code ?? '')
  const [name,     setName]     = useState(zone?.name ?? '')
  // Multi loại kho (27/07): khu chứa được NHIỀU loại, BẮT BUỘC chọn ≥1
  const [categories, setCategories] = useState<string[]>(zone?.categories ?? [])
  const [maxPallets, setMaxPallets] = useState(zone?.max_pallets != null ? String(zone.max_pallets) : '')
  const [isActive, setIsActive] = useState(zone?.is_active ?? true)
  const [err, setErr] = useState('')

  const { mutate: create, isPending: creating } = useCreateWarehouseZone()
  const { mutate: update, isPending: updating } = useUpdateWarehouseZone()
  const isPending = creating || updating

  function handleSubmit() {
    setErr('')
    if (!isEdit && !selectedWhId) { setErr('Chọn kho là bắt buộc'); return }
    if (!name.trim()) { setErr('Tên khu vực là bắt buộc'); return }
    if (categories.length === 0) { setErr('Chọn ít nhất 1 Loại kho cho khu vực'); return }
    const mpRaw = maxPallets.trim()
    if (mpRaw && (!Number.isFinite(Number(mpRaw)) || Number(mpRaw) < 0)) { setErr('Pallet tối đa phải là số ≥ 0'); return }
    const mp = mpRaw ? Math.round(Number(mpRaw)) : null
    if (isEdit) {
      update(
        { id: zone.id, name: name.trim(), categories, is_active: isActive, max_pallets: mp },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) }
      )
    } else {
      create(
        { warehouse_id: selectedWhId, name: name.trim(), categories, code: code.trim() || undefined, max_pallets: mp },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) }
      )
    }
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? 'Sửa khu vực' : 'Thêm khu vực kho'} size="sm" footer={<>
          <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
          <Button size="sm" onClick={handleSubmit} disabled={isPending || !name.trim() || (!isEdit && !selectedWhId)}>
            {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
          </Button>
        </>}>
        <div className="space-y-3">
          {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}

          {/* Kho */}
          {isEdit ? (
            <div className="space-y-1">
              <Label className="text-xs">Kho</Label>
              <p className="text-sm font-medium text-slate-700">
                {warehouses.find(w => w.id === zone.warehouse_id)?.name ?? '—'}
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              <Label className="text-xs">Kho *</Label>
              <Select value={selectedWhId || '__none__'} onValueChange={v => setSelectedWhId(v === '__none__' ? '' : v)}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue placeholder="Chọn kho" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— Chọn kho</SelectItem>
                  {warehouses.map(w => (
                    <SelectItem key={w.id} value={w.id}>{w.name} ({w.code})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Loại kho — chọn NHIỀU, bắt buộc ≥1 (khu chứa cả RM01 + PK01…) — dropdown chuẩn form */}
          <div className="space-y-1">
            <Label className="text-xs">Loại kho <span className="text-red-500">*</span> <span className="text-slate-400 font-normal">(chọn được nhiều)</span></Label>
            <WarehouseMultiSelect
              warehouses={warehouseTypes.map(t => ({ id: t.value, name: t.value }))}
              selected={categories}
              onChange={setCategories}
              placeholder="Chọn loại kho…"
              unitLabel="loại kho"
              searchPlaceholder="Tìm loại kho…"
            />
            <p className="text-[10px] text-slate-400">Khu chỉ nhận hàng đúng các loại đã chọn; vị trí trong khu tự kế thừa</p>
          </div>

          {/* Mã khu vực */}
          <div className="space-y-1">
            <Label className="text-xs">Mã khu vực{!isEdit && <span className="text-slate-400"> (tùy chọn)</span>}</Label>
            {isEdit ? (
              <p className="text-sm font-mono font-semibold text-slate-700">{zone.code}</p>
            ) : (
              <>
                <Input value={code} onChange={e => setCode(e.target.value.toUpperCase().replace(/\s+/g, ''))} placeholder="vd: TP1, K4RAW…" />
                <p className="text-[10px] text-slate-400">Là phần giữa mã vị trí (B_<b>TP1</b>_1_T1). Để trống = tự tạo Z01, Z02… Không trùng trong cùng kho (khác kho trùng nhau OK).</p>
              </>
            )}
          </div>

          {/* Tên */}
          <div className="space-y-1">
            <Label className="text-xs">Tên khu vực *</Label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="Khu Thành phẩm, Khu NVL…" />
          </div>

          {/* Pallet tối đa (sức chứa khai tay — Dashboard so tồn vs tối đa) */}
          <div className="space-y-1">
            <Label className="text-xs">Pallet tối đa <span className="text-slate-400">(tùy chọn)</span></Label>
            <Input type="number" min={0} value={maxPallets} onChange={e => setMaxPallets(e.target.value)} placeholder="vd: 5000" />
            <p className="text-[10px] text-slate-400">Sức chứa pallet của khu — Dashboard so sánh pallet tồn với số này. Để trống = chưa khai.</p>
          </div>

          {isEdit && (
            <div className="flex items-center gap-2">
              <Switch id="zone-active" checked={isActive} onCheckedChange={setIsActive} />
              <Label htmlFor="zone-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
            </div>
          )}
          {/* Hạng nhặt / Luồng cửa (slotting) chỉnh ở trang Tối ưu vị trí → tab Cài đặt (user chốt) */}
        </div>
    </FormSheet>
  )
}

// ─── Type Dialog ─────────────────────────────────────────────────────────────

// Máy chủ giữ cấu hình kho trong bộ nhớ đệm 30 giây (utils/settings, putawayContext…) nên người lưu thử ngay có thể còn gặp luật cũ
const APPLY_NOTE = 'Áp dụng cho mọi máy trong vòng 30 giây.'
// Nhãn bảng đổi tên cascade → tiếng Việt (hiện trong toast kết quả)
const RENAMED_LABELS: Record<string, string> = {
  Material: 'Mã hàng', Location: 'Vị trí', WarehouseZone: 'Khu vực', Employee: 'Nhân viên',
  SlotTemplate: 'Khung giờ mẫu', DeliverySlot: 'Khung giờ', TmsOrder: 'Đơn TMS',
  GroupDeliveryOrder: 'Chuyến xuất', gate_registrations: 'Đăng ký cổng',
  inbound_plan_lines: 'KH nhập', ProductionImport: 'Phiếu nhập',
}

// LOẠI KHO = DANH MỤC CHUNG + SETTING RIÊNG TỪNG KHO (user chốt 21/08 vòng cuối).
// Tạo loại kho xong thì MỌI kho đều có nó; mở từ tab Loại kho khi đang đứng trong một kho.
//   • Cột TRÁI  — dùng chung mọi kho: tên · màu · bắt buộc HSD · bắt buộc Pallet/EA
//     (2 cờ sau ràng buộc HỒ SƠ MÃ HÀNG, mà mã hàng dùng chung toàn hệ thống nên không tách được)
//   • Cột PHẢI  — riêng kho đang chọn: 3 cờ vận hành + chiến thuật xuất/nhập, để trống = kế thừa
function TypeDialog({ type, open, onClose, whName, whInvMode, whStrat, cfgRow, canManageWh, canManageShared, savingCfg, onSaveCfg }: {
  type: { id: string; value: string; meta?: WhTypeMeta | null } | null; open: boolean; onClose: () => void
  whName: string
  whInvMode: string | null                  // chế độ quản tồn của kho — ô "Hàng không tem theo NSX" chỉ hiện ở kho QR
  whStrat: StrategyValue                    // mặc định của kho — in "— Theo kho (FEFO) —"
  cfgRow: WhTypeConfig | null               // cấu hình riêng của (kho, loại) đang có
  canManageWh: boolean
  canManageShared: boolean                  // tên + luật chung: chỉ phạm vi Toàn quốc (28/12); không có thì nửa trái chỉ xem
  savingCfg: boolean
  onSaveCfg: (code: string, next: WhTypeConfig, renamedFrom: string | null, onDone: () => void) => void
}) {
  const isEdit = !!type
  const m = type?.meta ?? {}
  // ── Phần DÙNG CHUNG MỌI KHO (LookupValue) ──
  const [value, setValue] = useState(type?.value ?? '')
  const [reqShelf,   setReqShelf]   = useState(m.requires_shelf_life ?? true)          // default = hành vi Thành phẩm
  const [reqPalletEa,setReqPalletEa]= useState(m.requires_pallet_per_ea ?? false)
  const [badge,      setBadge]      = useState(m.badge_color ?? '')
  const [storageCond, setStorageCond] = useState(m.storage_condition ?? '')   // điều kiện bảo quản của hàng loại này (24/09)
  const [dispFollow, setDispFollow] = useState(m.dispatch_follow === true)    // điều vận: hàng đi kèm đơn (POSM, 26/09)
  const { data: conditions = [] } = useStorageConditions()
  const [err, setErr] = useState('')

  // ── Phần RIÊNG KHO ĐANG CHỌN (warehouse_type_configs) ──
  const [strat, setStrat] = useState<StrategyValue>(cfgRow ? stratOf(cfgRow) : STRATEGY_EMPTY)
  const [isNccOv,  setIsNccOv]  = useState<boolean | null>(cfgRow?.is_ncc_goods ?? null)
  const [reqNccOv, setReqNccOv] = useState<boolean | null>(cfgRow?.requires_ncc ?? null)
  const [batchOv,  setBatchOv]  = useState<string>(cfgRow?.batch_char ?? '')
  // Dep = NỘI DUNG: `cfgRow` dựng mới mỗi lần cha render nên dep theo ref sẽ reset ô đang sửa
  const cfgKey = cfgRow ? JSON.stringify(cfgRow) : ''
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setStrat(cfgRow ? stratOf(cfgRow) : STRATEGY_EMPTY)
    setIsNccOv(cfgRow?.is_ncc_goods ?? null); setReqNccOv(cfgRow?.requires_ncc ?? null)
    setBatchOv(cfgRow?.batch_char ?? '')
  }, [cfgKey, open])
  const nOwn = nOwnStrat(strat) + [isNccOv, reqNccOv, batchOv || null].filter(v => v !== null && v !== undefined).length

  const { mutate: add,    isPending: adding    } = useAddWarehouseType()
  const { mutate: update, isPending: updating  } = useUpdateWarehouseType()
  const isPending = adding || updating || savingCfg

  async function handleSubmit() {
    setErr('')
    const name = value.trim()
    if (!name) { setErr('Tên loại kho là bắt buộc'); return }
    if (batchOv && !/^[A-Z]$/.test(batchOv)) { setErr('Ký tự mã lô phải là 1 chữ cái A–Z'); return }
    // Giữ nguyên các cờ CHUNG khác (is_ncc_goods / requires_ncc / batch_char ở danh mục) — chúng là
    // mặc định cho mọi kho, form này chỉ sửa 2 cờ hồ sơ mã hàng + màu.
    const meta: WhTypeMeta = {
      ...m,
      requires_shelf_life: reqShelf, requires_pallet_per_ea: reqPalletEa, badge_color: badge,
      storage_condition: storageCond || null,
      dispatch_follow: dispFollow,
    }
    const cfgNext: WhTypeConfig = {
      type_code: name, ...strat,
      is_ncc_goods: isNccOv, requires_ncc: reqNccOv, batch_char: batchOv || null,
    }
    // nửa chung chỉ xem ⇒ chỉ lưu phần riêng của kho, không gọi cửa sửa danh mục (máy chủ trả 403)
    if (isEdit && !canManageShared) { onSaveCfg(type.value, { ...cfgNext, type_code: type.value }, null, onClose); return }
    if (isEdit) {
      // Đổi TÊN = cascade toàn DB (Material/Vị trí/Khu vực/quyền NV/khung giờ/đơn hàng…) — xác nhận trước
      if (name !== type.value && await confirmDialog({
        title: `Đổi tên loại kho "${type.value}" → "${name}"?`,
        body: 'Mọi dữ liệu đang dùng tên cũ (mã hàng, vị trí, khu vực, quyền nhân viên, khung giờ TMS, đơn hàng, phiếu nhập…) sẽ được cập nhật đồng bộ theo tên mới, ở TẤT CẢ các kho.',
        danger: true,
      }) === null) return
      update({ id: type.id, value: name, meta }, {
        onSuccess: data => {
          if (data?.renamed) {
            const parts = Object.entries(data.renamed).filter(([, n]) => n > 0)
              .map(([t, n]) => `${RENAMED_LABELS[t] ?? t}: ${n}`)
            toast({ title: `Đã đổi tên "${type.value}" → "${name}"`,
              description: parts.length ? `Cập nhật đồng bộ — ${parts.join(' · ')}` : 'Chưa có dữ liệu nào dùng tên cũ' })
          }
          onSaveCfg(name, cfgNext, name !== type.value ? type.value : null, onClose)
        },
        onError: e => setErr(apiMsg(e)),
      })
    } else {
      add({ value: name, meta }, {
        onSuccess: () => {
          toast({ title: `Đã tạo loại kho "${name}"`, description: 'Mọi kho đều nhận loại này — setting riêng khai theo từng kho' })
          onSaveCfg(name, cfgNext, null, onClose)
        },
        onError: e => setErr(apiMsg(e)),
      })
    }
  }

  // Diễn giải trong ⓘ (17/08) — ⓘ đứng NGOÀI <label> để bấm nó không lật switch.
  // Khuôn AppSheet 24/08: tên đậm trái · Switch phải cùng hàng.
  const flagRow = (id: string, checked: boolean, onChange: (v: boolean) => void, label: string, hint: React.ReactNode) => (
    <div className="flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-2">
      <label htmlFor={id} className="flex-1 min-w-0 cursor-pointer">
        <span className="text-xs font-semibold text-slate-800">{label}</span>
      </label>
      <InfoTip tip={hint} />
      <Switch id={id} checked={checked} disabled={!canManageShared} onCheckedChange={onChange} />
    </div>
  )
  // Cờ RIÊNG kho: 3 trạng thái — "Theo mặc định chung" / Có / Không
  const triRow = (id: string, val: boolean | null, onChange: (v: boolean | null) => void, label: string, base: boolean, hint: React.ReactNode) => (
    <div className="py-1">
      <span className="flex items-center gap-1">
        <span className="text-[11px] font-semibold text-slate-800">{label}{val !== null && <OwnChip />}</span>
        <InfoTip tip={hint} />
      </span>
      <SingleSelect value={val === null ? '__inherit__' : val ? '1' : '0'}
        onChange={v => onChange(v === '__inherit__' ? null : v === '1')}
        triggerClassName="h-7 text-[11px]"
        options={[
          { value: '__inherit__', label: `— Mặc định chung (${base ? 'Có' : 'Không'}) —` },
          { value: '1', label: 'Có' }, { value: '0', label: 'Không' },
        ]} />
    </div>
  )

  return (
    <FormSheet open={open} onClose={onClose}
      title={isEdit ? <>Loại kho <span className="font-mono">{type.value}</span> tại {whName}</> : <>Thêm loại kho</>}
      description={isEdit
        ? <>Bên trái áp cho <b>mọi kho</b> · bên phải chỉ áp cho <b>{whName}</b></>
        : <>Tạo xong <b>mọi kho đều có</b> loại này — setting bên phải khai riêng cho {whName}</>}
      size="xl" footer={<>
          <Button variant="outline" size="sm" onClick={onClose}>{canManageShared || canManageWh ? 'Hủy' : 'Đóng'}</Button>
          {(canManageShared || canManageWh) && <Button size="sm" onClick={handleSubmit} disabled={isPending || !value.trim()}>
            {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
          </Button>}
        </>}>
      <div className="grid gap-4 lg:grid-cols-[minmax(280px,0.8fr)_2fr]">
        <div className="space-y-3 min-w-0">
          {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
          <div className="flex items-center gap-1.5 border-b pb-1">
            <ScopeBadge of="wms.types" />
            {/* chỉ xem: nhãn đã có ⓘ nói vì sao, không thêm ⓘ thứ hai */}
            {canManageShared && <InfoTip tip={<>Loại kho là danh mục chung: tạo một lần thì <b>mọi kho đều có</b>. Tên và 2 luật dưới đây ràng buộc <b>hồ sơ mã hàng</b> — mà mã hàng dùng chung toàn hệ thống nên không tách theo kho được.</>} />}
          </div>
          <div className="min-w-0 space-y-3" data-testid="type-shared">
          <div className="space-y-1">
            <Label className="text-xs">Tên loại kho *</Label>
            <Input value={value} disabled={!canManageShared} onChange={e => setValue(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleSubmit() }}
              placeholder="Thành phẩm, Nguyên liệu, Vật tư…" />
            {isEdit && value.trim() !== type.value && (
              <p className="text-[11px] text-amber-600">Đổi tên sẽ cập nhật đồng bộ TOÀN BỘ dữ liệu đang dùng tên cũ, ở mọi kho.</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Ràng buộc hồ sơ mã hàng</Label>
            {flagRow('wt-shelf', reqShelf, setReqShelf, 'Bắt buộc HSD',
              <>Mã hàng thuộc loại này phải khai HSD (số ngày) — dùng tính %Date. Kiểm ngay ở form <b>Mã hàng</b> nên áp chung mọi kho.</>)}
            {flagRow('wt-palletea', reqPalletEa, setReqPalletEa, 'Bắt buộc Pallet/EA',
              <>Mã hàng thuộc loại này phải khai Pallet/EA để quy đổi tồn EA → pallet. Kiểm ở form <b>Mã hàng</b> nên áp chung mọi kho.</>)}
          </div>

          {/* Điều kiện bảo quản của HÀNG thuộc loại này (24/09) — dùng chung mọi kho: hàng lạnh thì kho nào cũng lạnh.
              Để trống = chưa khai = điều vận không ràng buộc dòng xe nào (mặc định, hành vi trước khi có tính năng). */}
          <div className="space-y-1">
            <span className="flex items-center gap-1">
              <Label className="text-xs">Điều kiện bảo quản</Label>
              <InfoTip tip={<>Hàng thuộc loại kho này cần bảo quản ở mức nào. Điều vận chỉ ghép lên <b>dòng xe phục vụ được mức đó</b> (khai ở Cài đặt TMS → Mã dòng xe). Để trống = không ràng buộc. Danh mục các mức: tab <b>ĐK bảo quản</b>.</>} />
            </span>
            <SingleSelect searchable={false} value={storageCond} disabled={!canManageShared} onChange={setStorageCond}
              options={[{ value: '', label: '— Chưa khai (không ràng buộc) —' }, ...conditions.map(c => ({ value: c.value, label: conditionLabel(c), sub: c.value }))]} />
          </div>
          {flagRow('wt-disp-follow', dispFollow, setDispFollow, 'Đi kèm đơn khi điều vận',
            <>Bật cho hàng <b>đi theo đơn</b> như POSM: khi ghép chuyến, loại này <b>không bị tách</b> thành chuyến riêng mà đi cùng xe với hàng chính của khách, và <b>không áp điều kiện bảo quản của nó lên xe</b> (POSM kèm đơn FG02 lên được xe lạnh). Tắt (mặc định) = loại này chỉ đi chung chuyến với chính nó, trừ khi kho bật "Cho ghép nhiều Loại kho trên một chuyến".</>)}

          <div className="space-y-1">
            <Label className="text-xs">Màu hiển thị</Label>
            <div className="flex items-center gap-1.5 flex-wrap">
              {Object.keys(WH_BADGE_COLORS).map(c => (
                <button key={c} type="button" disabled={!canManageShared} onClick={() => setBadge(badge === c ? '' : c)}
                  title={c}
                  className={`disabled:opacity-50 h-6 px-2 rounded-full text-[10px] font-medium border transition-all ${WH_BADGE_COLORS[c]} ${badge === c ? 'ring-2 ring-offset-1 ring-blue-500 border-transparent' : 'border-transparent opacity-70 hover:opacity-100'}`}>
                  {value.trim() || 'Aa'}
                </button>
              ))}
            </div>
          </div>
          </div>
        </div>

        {/* Setting RIÊNG của kho đang chọn */}
        <div className="space-y-3 min-w-0 lg:border-l lg:pl-4">
          <div className="flex items-center gap-1.5 border-b pb-1">
            <ScopeBadge of="wms.typeConfig" name={whName} />
            {nOwn > 0 && <span className="text-[10px] text-slate-500">{nOwn} mục khai riêng</span>}
            <InfoTip tip={<>Chỉ áp cho <b>{whName}</b>. Ô để “Theo kho / Mặc định chung” = chạy theo mặc định, kho khác không đổi theo.</>} />
          </div>
          {!canManageWh ? (
            <p className="text-[11px] text-amber-600">Cần quyền <b>Quản lý Kho</b> mới sửa được phần riêng của kho.</p>
          ) : (
            <>
              {/* Khu XUẤT trước, khu NHẬP sau — cùng luật khu vực với form Kho (16/09). Nhóm "Nhận diện & tem"
                  là NHẬP nên đứng cùng khu với Cất hàng / Ràng buộc, không chen lên trước các nhóm XUẤT. */}
              <div className="grid gap-3 xl:grid-cols-2 items-start [&>*]:min-w-0">
                <OutboundStrategyFields mode="type" idPrefix="wt-strat" value={strat} inherited={whStrat}
                  onPatch={v => setStrat(s => ({ ...s, ...v }))} />
              </div>
              <div className="grid gap-3 xl:grid-cols-2 items-start [&>*]:min-w-0">
              <SettingsGroup area="NHẬP" title="Nhận diện &amp; tem"
                tip="Ba luật này app đọc khi đang làm việc TẠI KHO (quét tem nhập, sinh tem) nên khai riêng theo kho được.">
                {triRow('wt-ncc', isNccOv, setIsNccOv, 'Hàng NCC (QR đoạn 4 = mã NCC)', m.is_ncc_goods === true,
                  <>Quét nhập tem gạch dưới ( _ ): đoạn 4 của QR là <b>MÃ NCC</b> (tự nhận NCC) thay vì Máy sản xuất.</>)}
                {triRow('wt-reqncc', reqNccOv, setReqNccOv, 'Bắt buộc có NCC khi nhập kho', m.requires_ncc === true,
                  <>Chặn lưu pallet thiếu NCC ở quét nhập, nhập tay và upload tồn kho. Chuyển kho kế thừa NCC từ pallet gốc, không chặn.</>)}
                <div className="rounded-md px-1 py-1">
                  <span className="flex items-center gap-1">
                    <span className="text-[11px] text-slate-500">Ký tự mã lô (tem chấm phẩy ; ){batchOv && <OwnChip />}</span>
                    <InfoTip tip={<>Sinh tem V2: 1 chữ cái cố định thế chỗ Máy trong mã lô — vd điền K thì mã lô ra SI260311K021. Để trống = theo mặc định chung ({m.batch_char || 'chọn Máy tay'}).</>} />
                  </span>
                  <Input value={batchOv} maxLength={1} className="h-7 w-20 uppercase text-center text-[11px]"
                    placeholder={m.batch_char || '—'}
                    onChange={e => setBatchOv(v2MachineChar(e.target.value))} />
                </div>
              </SettingsGroup>
                <InboundStrategyFields mode="type" idPrefix="wt-strat" value={strat} inherited={whStrat} invMode={whInvMode}
                  onPatch={v => setStrat(s => ({ ...s, ...v }))} />
              </div>
            </>
          )}
        </div>
      </div>
    </FormSheet>
  )
}

// ─── Ca nhập / Tình trạng QA (cùng shape: code/name/display_order/is_active) ────

interface MetaRow { id: string; code: string; name: string; display_order: number; is_active: boolean; start_time?: string | null }

function MetaDialog({ kind, row, open, onClose }: {
  kind: 'shift' | 'qa'; row: MetaRow | null; open: boolean; onClose: () => void
}) {
  const isEdit = !!row
  const [code,     setCode]     = useState(row?.code ?? '')
  const [name,     setName]     = useState(row?.name ?? '')
  const [order,    setOrder]    = useState(String(row?.display_order ?? 0))
  const [isActive, setIsActive] = useState(row?.is_active ?? true)
  const [startTime, setStartTime] = useState(row?.start_time ?? '')   // chỉ ca nhập
  const [err, setErr] = useState('')

  const createShift = useCreateImportShift()
  const updateShift = useUpdateImportShift()
  const createQA    = useCreateQAStatus()
  const updateQA    = useUpdateQAStatus()
  const noun = kind === 'shift' ? 'ca nhập' : 'trạng thái QA'
  const isPending = kind === 'shift'
    ? createShift.isPending || updateShift.isPending
    : createQA.isPending || updateQA.isPending

  function handleSubmit() {
    setErr('')
    if (!code.trim() || !name.trim()) { setErr('Mã và tên là bắt buộc'); return }
    const display_order = Number(order) || 0
    const opts = { onSuccess: onClose, onError: (e: unknown) => setErr(apiMsg(e)) }
    if (isEdit) {
      const body = { id: row.id, code: code.trim(), name: name.trim(), display_order, is_active: isActive }
      if (kind === 'shift') updateShift.mutate({ ...body, start_time: startTime || null }, opts); else updateQA.mutate(body, opts)
    } else {
      const body = { code: code.trim(), name: name.trim(), display_order }
      if (kind === 'shift') createShift.mutate({ ...body, start_time: startTime || null }, opts); else createQA.mutate(body, opts)
    }
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? `Sửa ${noun}` : `Thêm ${noun}`} size="sm" footer={<>
          <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
          <Button size="sm" onClick={handleSubmit} disabled={isPending || !code.trim() || !name.trim()}>
            {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
          </Button>
        </>}>
        <div className="space-y-3">
          {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Mã *</Label>
              <Input value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder={kind === 'shift' ? 'C1' : 'OK'} />
            </div>
            <div className="space-y-1 col-span-2">
              <Label className="text-xs">Tên *</Label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder={kind === 'shift' ? 'Ca 1, Ca hành chính…' : 'Đạt, Chờ kiểm…'} />
            </div>
          </div>
          <div className="flex gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Thứ tự hiển thị</Label>
              <Input type="number" value={order} onChange={e => setOrder(e.target.value)} className="w-24" />
            </div>
            {kind === 'shift' && (
              <div className="space-y-1">
                <Label htmlFor="shift-start" className="text-xs inline-flex items-center gap-1">Giờ bắt đầu<InfoTip tip="App điền sẵn ca theo giờ hiện tại khi mở báo cáo ca, lập mẻ và nhập hàng. Cần khai cho ít nhất hai ca; để trống thì người dùng tự chọn ca." /></Label>
                <Input id="shift-start" type="time" value={startTime} onChange={e => setStartTime(e.target.value)} className="w-32" />
              </div>
            )}
          </div>
          {isEdit && (
            <div className="flex items-center gap-2">
              <Switch id="meta-active" checked={isActive} onCheckedChange={setIsActive} />
              <Label htmlFor="meta-active" className="text-sm cursor-pointer">Đang sử dụng</Label>
            </div>
          )}
        </div>
    </FormSheet>
  )
}

function MetaTab({ scope, noun, rows, loading, canManage, onAdd, onEdit }: {
  scope: ScopeKey; noun: string; rows: MetaRow[]; loading: boolean; canManage: boolean
  onAdd: () => void; onEdit: (r: MetaRow) => void
}) {
  return (
    <>
      <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
        <ScopeLead of={scope} />
        <p className="text-xs text-slate-500 flex-1">{rows.length} {noun}</p>
        {canManage && (
          <ActionCluster mobileInline className="shrink-0 grow-0 basis-auto" items={[{
            key: 'add', icon: Plus, label: `Thêm ${noun}`, tip: `Thêm ${noun} mới`,
            primary: true, variant: 'default',
            onClick: onAdd,
          } satisfies ActionItem]} />
        )}
      </div>
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {loading ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> :
          rows.length === 0 ? (
            <div className="p-12 text-center text-slate-400 text-sm">Chưa có {noun} nào</div>
          ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Mã</TableHead>
                    <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Tên</TableHead>
                    {scope === 'wms.shifts' && <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Giờ bắt đầu</TableHead>}
                    <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Thứ tự</TableHead>
                    <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Trạng thái</TableHead>
                    {canManage && <TableHead className="px-2 py-1.5 w-12" />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(r => (
                    <TableRow key={r.id} className={`${!r.is_active ? 'opacity-50' : ''}`}>
                      <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-600 whitespace-nowrap">{r.code}</TableCell>
                      <TableCell className="px-2 py-1 text-[10px] font-medium text-slate-800 whitespace-nowrap">{r.name}</TableCell>
                      {scope === 'wms.shifts' && <TableCell className="px-2 py-1 text-[10px] tabular-nums whitespace-nowrap">{r.start_time ?? <span className="text-slate-400">Chưa khai</span>}</TableCell>}
                      <TableCell className="px-2 py-1 text-[10px] text-slate-500 tabular-nums whitespace-nowrap">{r.display_order}</TableCell>
                      <TableCell className="px-2 py-1 whitespace-nowrap">
                        <StatusBadge tone={r.is_active ? 'green' : 'slate'}>
                          {r.is_active ? 'Hoạt động' : 'Tạm dừng'}
                        </StatusBadge>
                      </TableCell>
                      {canManage && (
                        <TableCell className="px-2 py-1 whitespace-nowrap">
                          <button className="text-slate-400 hover:text-blue-500 p-1 transition-colors" onClick={() => onEdit(r)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
          )
        }
      </div>
    </>
  )
}

// ─── Đơn vị tính (unit_of_measure) ─────────────────────────────────────────────
// Danh mục Base/Entry Unit — thay trường ĐVT cũ. role quyết định ĐVT hiện ở selector nào của Mã hàng.
const UNIT_ROLE_OPTS = [
  { value: 'base',  label: 'Base (đơn vị gốc)',        sub: 'Đơn vị nhỏ nhất để tính toán — hộp/chai/kg/cái' },
  { value: 'entry', label: 'Entry (đơn vị nhập/thùng)', sub: 'Đơn vị đóng gói lớn — 1 Entry = N Base' },
  { value: 'both',  label: 'Cả 2 (base hoặc entry)',    sub: 'Dùng được cho cả hai vai' },
]
const UNIT_ROLE_LABEL: Record<UnitRole, string> = { base: 'Base', entry: 'Entry', both: 'Cả 2' }
const UNIT_ROLE_BADGE: Record<UnitRole, string> = {
  base:  'border-emerald-400 text-emerald-700 bg-emerald-50',
  entry: 'border-sky-400 text-sky-700 bg-sky-50',
  both:  'border-violet-400 text-violet-700 bg-violet-50',
}
const unitRoleOf = (u: UnitRow): UnitRole => (u.meta?.role ?? 'both')
// ĐƠN VỊ ĐO (28/11 — user: "Cho tự cấu hình đơn vị đo đi. Bởi ko thể phụ thuộc vào hard code đc nhé"): cờ meta.measure là nguồn duy
// nhất cho server, DB và form Mã hàng. Đo (kg, lít…) ⇒ số được lẻ, bao / thùng chỉ là quy cách gợi ý; Đếm (hộp, chai…) ⇒ thùng thật.
const unitIsMeasure = (u: UnitRow) => unitRoleOf(u) !== 'entry' && u.meta?.measure === true
const UNIT_KIND_BADGE = { measure: 'border-amber-400 text-amber-800 bg-amber-50', count: 'border-slate-300 text-slate-600 bg-slate-50' }

/** Hướng dẫn cờ Đơn vị đo kèm ví dụ (user 28/11: "có tool tip hướng dẫn nó cho tôi nhé, lấy ví dụ") — một nguồn cho ⓘ ở thanh
 *  trên tab Đơn vị tính và ⓘ cạnh công tắc trong form. Danh sách mã Đo / Đếm đọc từ danh mục, không ghi cứng. */
function UnitMeasureGuide() {
  const { data: units = [] } = useUnits()
  const listOf = (rows: UnitRow[]) => rows.length === 0 ? '—'
    : rows.slice(0, 6).map(u => u.value).join(', ') + (rows.length > 6 ? '…' : '')
  const usable = units.filter(u => unitRoleOf(u) !== 'entry')
  return (
    <div className="space-y-1.5" data-testid="unit-measure-guide">
      <p><b>Đơn vị đo</b> = đơn vị cân / đong / đo. Cờ này quyết định bao / thùng khai ở mã hàng là <b>thật</b> hay chỉ <b>gợi ý</b>.</p>
      <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-amber-900">
        <p><b>Bật = Đo</b> · đang bật: {listOf(usable.filter(unitIsMeasure))}</p>
        <p className="mt-0.5">Vd Đường trắng: gốc KG, khai BAO = 20 KG</p>
        <ul className="list-disc pl-4">
          <li>Nhập 1.000 KG → giữ 1.000 KG, hiện thêm "50 BAO" để gợi ý</li>
          <li>Được nhập số lẻ: 10,5 KG</li>
          <li>Tồn, phiếu, số / pallet đều tính bằng KG</li>
        </ul>
      </div>
      <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-slate-700">
        <p><b>Tắt = Đếm</b> · đang tắt: {listOf(usable.filter(u => !unitIsMeasure(u)))}</p>
        <p className="mt-0.5">Vd Sữa KUN 100ml: gốc HOP, CAR = 48 HOP</p>
        <ul className="list-disc pl-4">
          <li>Nhập 60 HOP → 1 CAR + 12 HOP</li>
          <li>Nhập 1 CAR + 12 HOP → giữ nguyên 1 CAR + 12 HOP</li>
          <li>Số phải nguyên: 10,5 HOP bị chặn</li>
        </ul>
      </div>
      <p><b>Đổi cờ của đơn vị đang dùng:</b> mã hàng lấy nó làm gốc tự chuyển khi lưu, form báo trước mã nào đổi.
        Vd tắt Đo của KG ⇒ BAO 20 thành thùng thật, số / pallet 1.000 KG ⇒ 50 BAO. Không chia hết thì app chặn và chỉ ra mã.</p>
    </div>
  )
}

/** Khung báo trước khi đổi cờ Đơn vị đo của đơn vị ĐÃ CÓ: mã nào sẽ chuyển, mã nào chặn (chạy thử ở server, cùng hàm với lúc lưu). */
function UnitMeasureImpactNote({ code, measure, q }: { code: string; measure: boolean; q: ReturnType<typeof useUnitMeasureImpact> }) {
  if (q.isLoading) return <p className="text-[11px] text-slate-500">Đang kiểm các mã hàng dùng {code} làm đơn vị gốc…</p>
  if (q.isError) return <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{apiMsg(q.error)}</p>
  const d = q.data
  if (!d) return null
  if (d.blocked > 0) return (
    <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1.5 space-y-1" data-testid="unit-measure-blocked">
      <p><b>Chưa đổi được:</b> {d.blocked} mã dùng {code} làm đơn vị gốc không chuyển trọn sang đơn vị đếm. Sửa các mã này ở <b>Mã hàng</b> trước:</p>
      <ul className="list-disc pl-4 space-y-0.5">
        {d.blockers.slice(0, 8).map(b => <li key={b.code}><span className="font-mono">{b.code}</span> — {b.reason}</li>)}
        {d.blockers.length > 8 && <li>… và {d.blockers.length - 8} mã khác</li>}
      </ul>
    </div>
  )
  if (d.total === 0) return <p className="text-[11px] text-slate-500" data-testid="unit-measure-impact">Không mã hàng nào cần chuyển.</p>
  return (
    <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1.5 space-y-1" data-testid="unit-measure-impact">
      <p>Khi lưu, <b>{d.total} mã hàng</b> dùng {code} làm đơn vị gốc đổi theo: {measure
        ? <>thùng thật ⇒ <b>quy cách gợi ý</b>; số lượng và số / pallet tính theo {code}.</>
        : <>quy cách gợi ý ⇒ <b>thùng thật</b>; số / pallet tính theo thùng, số theo {code} phải nguyên.</>}</p>
      <ul className="list-disc pl-4 space-y-0.5">
        {d.sample.slice(0, 5).map(s => <li key={s.code}><span className="font-mono">{s.code}</span> {s.name ? `${s.name} ` : ''}({s.from})</li>)}
        {d.total > 5 && <li>… và {d.total - 5} mã khác</li>}
      </ul>
    </div>
  )
}

function UnitDialog({ unit, open, onClose }: { unit: UnitRow | null; open: boolean; onClose: () => void }) {
  const isEdit = !!unit
  const [value, setValue] = useState(unit?.value ?? '')
  const [label, setLabel] = useState(unit?.meta?.label ?? '')
  const [role,  setRole]  = useState<UnitRole>(unit?.meta?.role ?? 'both')
  const [measure, setMeasure] = useState(unit ? unitIsMeasure(unit) : false)
  const [err, setErr] = useState('')

  const { mutate: add,    isPending: adding   } = useAddUnit()
  const { mutate: update, isPending: updating } = useUpdateUnit()
  const isPending = adding || updating
  // Đơn vị chỉ làm Entry thì cờ vô nghĩa (server cũng tắt). Đổi cờ của đơn vị ĐÃ CÓ ⇒ chạy thử trước để người dùng thấy mã nào đổi.
  const effMeasure = role !== 'entry' && measure
  const measureChanged = isEdit && effMeasure !== unitIsMeasure(unit)
  const impact = useUnitMeasureImpact(unit?.id, effMeasure, measureChanged)
  const blocked = measureChanged && (impact.isLoading || impact.isError || (impact.data?.blocked ?? 0) > 0)
  const moving = measureChanged ? impact.data?.total ?? 0 : 0

  function handleSubmit() {
    setErr('')
    const code = value.trim().toUpperCase()
    if (!code) { setErr('Mã ĐVT là bắt buộc (vd HOP, CAR, KG)'); return }
    const meta = { role, label: label.trim() || undefined, measure: effMeasure }
    const opts = { onSuccess: onClose, onError: (e: unknown) => setErr(apiMsg(e)) }
    if (isEdit) update({ id: unit.id, value: code, meta }, opts)
    else        add({ value: code, meta }, opts)
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? 'Sửa đơn vị tính' : 'Thêm đơn vị tính'} size="sm" footer={<>
          <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
          <Button size="sm" onClick={handleSubmit} disabled={isPending || !value.trim() || blocked} data-testid="unit-save">
            {isPending ? 'Đang lưu…' : moving > 0 ? `Lưu và chuyển ${moving} mã` : isEdit ? 'Lưu' : 'Tạo'}
          </Button>
        </>}>
        <div className="space-y-3">
          {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
          <div className="space-y-1">
            <Label className="text-xs">Mã ĐVT *</Label>
            <Input value={value} onChange={e => setValue(e.target.value.toUpperCase())} placeholder="HOP, CAR, KG, BT, BAG, EA…" disabled={isEdit}
              onKeyDown={e => { if (e.key === 'Enter') handleSubmit() }} />
            <p className="text-[10px] text-slate-400">Mã dùng trong tính toán (Base/Entry Unit của mã hàng). {isEdit && 'Không đổi mã sau khi tạo (đang được mã hàng dùng).'}</p>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Tên đầy đủ</Label>
            <Input value={label} onChange={e => setLabel(e.target.value)} placeholder="Hộp, Thùng, Kilogram… (tùy chọn)" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Loại ĐVT *</Label>
            <SingleSelect options={UNIT_ROLE_OPTS} value={role} onChange={v => setRole(v as UnitRole)}
              searchable={false} triggerClassName="w-full h-8 text-sm" />
            <p className="text-[10px] text-slate-400">Base = hiện ở ô Base Unit; Entry = hiện ở ô Entry Unit; Cả 2 = cả hai. Một mã hàng KHÔNG được đặt Base trùng Entry.</p>
          </div>
          <div className="space-y-1.5 rounded border border-slate-200 px-2.5 py-2">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <Label htmlFor="unit-measure" className="text-xs">Đơn vị đo (cân / đong / đo)</Label>
                <InfoTip tip={<UnitMeasureGuide />} />
              </div>
              <Switch id="unit-measure" data-testid="unit-measure" checked={effMeasure} disabled={role === 'entry'} onCheckedChange={setMeasure} />
            </div>
            <p className="text-[10px] text-slate-500">
              {role === 'entry'
                ? 'Đơn vị chỉ làm Entry (thùng, bao) — không áp dụng.'
                : effMeasure
                  ? <>Bật: số được lẻ (10,5 kg). Bao / thùng khai ở mã hàng dùng đơn vị này làm gốc chỉ là <b>gợi ý</b>: nhập 1.000 kg vẫn là 1.000 kg, hiện thêm "50 bao".</>
                  : <>Tắt = đơn vị đếm (hộp, chai, cái…): thùng là đơn vị thật — 60 hộp = 1 thùng + 12 hộp, mã có thùng thì số phải nguyên.</>}
            </p>
            {measureChanged && <UnitMeasureImpactNote code={unit!.value} measure={effMeasure} q={impact} />}
          </div>
        </div>
    </FormSheet>
  )
}

function UnitTab({ canManage }: { canManage: boolean }) {
  const { data: units = [], isLoading } = useUnits()
  const { mutate: del, isPending: deleting } = useDeleteUnit()
  const [editing, setEditing] = useState<UnitRow | null>(null)
  const [showDlg, setShowDlg] = useState(false)

  async function handleDelete(u: UnitRow) {
    if (await confirmDialog({ title: `Xóa đơn vị tính "${u.value}"?`, danger: true }) === null) return
    del(u.id, { onError: e => toast({ variant: 'destructive', title: 'Không xóa được ĐVT', description: apiMsg(e) }) })
  }

  return (
    <>
      <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
        <ScopeLead of="wms.units" />
        <p className="text-xs text-slate-500 flex-1 min-w-[160px] truncate">{units.length} đơn vị tính · Base/Entry Unit của mã hàng</p>
        <InfoTip tip={<div className="space-y-1.5">
          <UnitMeasureGuide />
          <p className="text-slate-500">Đổi: bút chì ở dòng đơn vị → công tắc "Đơn vị đo".</p>
        </div>} />
        {canManage && (
          <ActionCluster mobileInline className="shrink-0 grow-0 basis-auto" items={[{
            key: 'add', icon: Plus, label: 'Thêm ĐVT', tip: 'Thêm đơn vị tính mới',
            primary: true, variant: 'default', onClick: () => { setEditing(null); setShowDlg(true) },
          } satisfies ActionItem]} />
        )}
      </div>
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {isLoading ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> :
          units.length === 0 ? (
            <div className="p-12 text-center text-slate-400 space-y-2">
              <Ruler className="h-10 w-10 mx-auto opacity-30" />
              <p className="text-sm">Chưa có đơn vị tính nào</p>
              {canManage && <p className="text-xs">Nhấn "Thêm ĐVT" để tạo (vd HOP=Base, CAR=Entry)</p>}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Mã</TableHead>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Tên</TableHead>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Loại</TableHead>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Cách tính</TableHead>
                  {canManage && <TableHead className="px-2 py-1.5 w-16" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {units.map(u => (
                  <TableRow key={u.id} data-unit-row={u.value}>
                    <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-700 whitespace-nowrap">{u.value}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] text-slate-600 whitespace-nowrap">{u.meta?.label || <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap">
                      <Badge variant="outline" className={`text-[10px] ${UNIT_ROLE_BADGE[unitRoleOf(u)]}`}>{UNIT_ROLE_LABEL[unitRoleOf(u)]}</Badge>
                    </TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap" data-unit-kind>
                      {unitRoleOf(u) === 'entry' ? <span className="text-slate-300 text-[10px]">—</span>
                        : <Badge variant="outline" className={`text-[10px] ${UNIT_KIND_BADGE[unitIsMeasure(u) ? 'measure' : 'count']}`}>{unitIsMeasure(u) ? 'Đo' : 'Đếm'}</Badge>}
                    </TableCell>
                    {canManage && (
                      <TableCell className="px-2 py-1 whitespace-nowrap">
                        <div className="flex items-center gap-0.5">
                          <button className="text-slate-400 hover:text-blue-500 p-1 transition-colors" onClick={() => { setEditing(u); setShowDlg(true) }}>
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button className="text-slate-400 hover:text-red-500 p-1 transition-colors" disabled={deleting} onClick={() => handleDelete(u)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        }
      </div>
      {showDlg && <UnitDialog unit={editing} open={showDlg} onClose={() => setShowDlg(false)} />}
    </>
  )
}

// ─── ĐIỀU KIỆN BẢO QUẢN (storage_condition) — user chốt 24/09: "lạnh âm, 2-8 độ, 15-25 độ và thường" ──
// Danh mục DÙNG CHUNG: Loại kho khai hàng thuộc mức nào (form Loại kho), dòng xe khai chở được mức nào
// (Cài đặt TMS → Mã dòng xe) → engine điều vận khớp hai bên. Sửa ở ĐÂY là sửa cho cả hai.
function StorageConditionDialog({ row, open, onClose }: { row: StorageConditionRow | null; open: boolean; onClose: () => void }) {
  const isEdit = !!row
  const [value, setValue] = useState(row?.value ?? '')
  const [label, setLabel] = useState(row?.meta?.label ?? '')
  const [tmin, setTmin] = useState(row?.meta?.temp_min == null ? '' : String(row.meta.temp_min))
  const [tmax, setTmax] = useState(row?.meta?.temp_max == null ? '' : String(row.meta.temp_max))
  const [err, setErr] = useState('')
  const { mutate: add, isPending: adding } = useAddStorageCondition()
  const { mutate: update, isPending: updating } = useUpdateStorageCondition()
  const isPending = adding || updating

  function handleSubmit() {
    setErr('')
    const code = value.trim().toUpperCase()
    if (!code) { setErr('Mã điều kiện là bắt buộc (vd FROZEN, CHILL)'); return }
    const num = (s: string) => (s.trim() === '' ? null : Number(s))
    if ([tmin, tmax].some(s => s.trim() !== '' && !Number.isFinite(Number(s)))) { setErr('Nhiệt độ phải là số'); return }
    const meta = { label: label.trim() || undefined, temp_min: num(tmin), temp_max: num(tmax) }
    const opts = { onSuccess: onClose, onError: (e: unknown) => setErr(apiMsg(e)) }
    if (isEdit) update({ id: row.id, value: code, meta }, opts)
    else add({ value: code, meta }, opts)
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? 'Sửa điều kiện bảo quản' : 'Thêm điều kiện bảo quản'} size="sm" footer={<>
      <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
      <Button size="sm" onClick={handleSubmit} disabled={isPending || !value.trim()}>{isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}</Button>
    </>}>
      <div className="space-y-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
        <div className="space-y-1">
          <Label className="text-xs">Mã điều kiện *</Label>
          <Input value={value} onChange={e => setValue(e.target.value.toUpperCase())} placeholder="FROZEN, CHILL, COOL, AMBIENT" disabled={isEdit}
            onKeyDown={e => { if (e.key === 'Enter') handleSubmit() }} />
          <p className="text-[10px] text-slate-400">Mã kỹ thuật, dùng để khớp hàng với xe. {isEdit && 'Không đổi mã sau khi tạo (Loại kho và dòng xe đang khai theo mã này).'}</p>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Tên hiển thị</Label>
          <Input value={label} onChange={e => setLabel(e.target.value)} placeholder="Lạnh âm · 2 – 8 °C · Thường" />
          <p className="text-[10px] text-slate-400">Tên người dùng đọc trên màn hình; để trống thì hiện chính mã.</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1"><Label className="text-xs">Từ (°C)</Label>
            <Input type="number" value={tmin} onChange={e => setTmin(e.target.value)} placeholder="-18" className="tabular-nums" /></div>
          <div className="space-y-1"><Label className="text-xs">Đến (°C)</Label>
            <Input type="number" value={tmax} onChange={e => setTmax(e.target.value)} placeholder="-25" className="tabular-nums" /></div>
        </div>
        <p className="text-[10px] text-slate-400">Dải nhiệt chỉ để người đọc hiểu, máy không tính theo số này — khớp hàng với xe làm theo MÃ.</p>
      </div>
    </FormSheet>
  )
}

function StorageConditionTab({ canManage }: { canManage: boolean }) {
  const { data: rows = [], isLoading } = useStorageConditions()
  const { data: types = [] } = useWarehouseTypes()
  const { mutate: del, isPending: deleting } = useDeleteStorageCondition()
  const { data: vmRes } = useVehicleModels()
  const [editing, setEditing] = useState<StorageConditionRow | null>(null)
  const [showDlg, setShowDlg] = useState(false)

  const usage = (code: string) => ({
    cats: types.filter(t => t.meta?.storage_condition === code).map(t => t.value),
    vehicles: (vmRes?.items ?? []).filter(m => (m.storage_conditions ?? []).includes(code)).length,
  })
  const rangeText = (r: StorageConditionRow) => {
    const { temp_min: lo, temp_max: hi } = r.meta ?? {}
    if (lo == null && hi == null) return null
    if (lo != null && hi != null) return `${lo} … ${hi} °C`
    return `${lo ?? hi} °C`
  }
  async function handleDelete(r: StorageConditionRow) {
    if (await confirmDialog({ title: `Xóa điều kiện bảo quản "${conditionLabel(r)}"?`, danger: true }) === null) return
    del(r.id, { onError: e => toast({ variant: 'destructive', title: 'Không xóa được', description: apiMsg(e) }) })
  }

  return (
    <>
      <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
        <ScopeLead of="wms.storage" />
        <p className="text-xs text-slate-500 flex-1 min-w-[160px] truncate">{rows.length} điều kiện · khai cho Loại kho (hàng) và Mã dòng xe (xe)</p>
        <InfoTip tip={<div className="space-y-1">
          <p><b>Hàng</b> lấy điều kiện theo <b>Loại kho</b> — khai ở tab Loại kho, nút bút chì.</p>
          <p><b>Xe</b> khai chở được những mức nào — Cài đặt TMS → Mã dòng xe.</p>
          <p>Điều vận chỉ ghép hàng lên xe phục vụ đủ mức của hàng. Chưa khai ở bên nào thì bên đó không bị ràng buộc.</p>
        </div>} />
        {canManage && (
          <ActionCluster mobileInline className="shrink-0 grow-0 basis-auto" items={[{
            key: 'add', icon: Plus, label: 'Thêm điều kiện', tip: 'Thêm một mức bảo quản mới',
            primary: true, variant: 'default', onClick: () => { setEditing(null); setShowDlg(true) },
          } satisfies ActionItem]} />
        )}
      </div>
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {isLoading ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> :
          rows.length === 0 ? (
            <div className="p-12 text-center text-slate-400 space-y-2">
              <Thermometer className="h-10 w-10 mx-auto opacity-30" />
              <p className="text-sm">Chưa có điều kiện bảo quản nào</p>
              {canManage && <p className="text-xs">Nhấn "Thêm điều kiện" để tạo (vd Lạnh âm, 2 – 8 °C, Thường)</p>}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Mã</TableHead>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Tên hiển thị</TableHead>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Dải nhiệt</TableHead>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Loại kho dùng</TableHead>
                  <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Dòng xe chở được</TableHead>
                  {canManage && <TableHead className="px-2 py-1.5 w-16" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(r => {
                  const u = usage(r.value)
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-700 whitespace-nowrap">{r.value}</TableCell>
                      <TableCell className="px-2 py-1 text-[10px] text-slate-600 whitespace-nowrap">{r.meta?.label || <span className="text-slate-300">—</span>}</TableCell>
                      <TableCell className="px-2 py-1 text-[10px] text-slate-600 whitespace-nowrap tabular-nums">{rangeText(r) ?? <span className="text-slate-300">—</span>}</TableCell>
                      <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{u.cats.length ? u.cats.join(', ') : <span className="text-amber-600">chưa Loại kho nào</span>}</TableCell>
                      <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap tabular-nums">{u.vehicles ? `${u.vehicles} dòng xe` : <span className="text-amber-600">chưa dòng xe nào</span>}</TableCell>
                      {canManage && (
                        <TableCell className="px-2 py-1 whitespace-nowrap">
                          <div className="flex items-center gap-0.5">
                            <button className="text-slate-400 hover:text-blue-500 p-1 transition-colors" onClick={() => { setEditing(r); setShowDlg(true) }}><Pencil className="h-3.5 w-3.5" /></button>
                            <button className="text-slate-400 hover:text-red-500 p-1 transition-colors" disabled={deleting} onClick={() => handleDelete(r)}><Trash2 className="h-3.5 w-3.5" /></button>
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )
        }
      </div>
      {showDlg && <StorageConditionDialog row={editing} open={showDlg} onClose={() => setShowDlg(false)} />}
    </>
  )
}

// ─── LÝ DO TRẢ HÀNG (return_reason) — user chốt 26/10: danh sách chọn + ghi chú, để thống kê theo lý do ──
// Mã = khóa lưu trên phiếu (không đổi sau khi tạo); Tên = chữ người dùng đọc; "Bắt chọn đợt thu hồi" = phiếu trả lý do này phải
// chọn MÃ ĐỢT (đợt duyệt ngoài app, người có quyền tạo mã ở trang Hàng trả về).
function ReturnReasonDialog({ row, open, onClose }: { row: ReturnReasonRow | null; open: boolean; onClose: () => void }) {
  const isEdit = !!row
  const [value, setValue] = useState(row?.value ?? '')
  const [label, setLabel] = useState(row?.meta?.label ?? '')
  const [needRecall, setNeedRecall] = useState(row?.meta?.requires_recall === true)
  const [err, setErr] = useState('')
  const save = useSaveReturnReason()
  function handleSubmit() {
    setErr('')
    const code = value.trim().toUpperCase().replace(/\s+/g, '_')
    if (!code) { setErr('Mã lý do là bắt buộc (vd HU_HONG)'); return }
    if (!label.trim()) { setErr('Tên lý do là bắt buộc'); return }
    save.mutate({ id: row?.id, value: code, meta: { label: label.trim(), requires_recall: needRecall } },
      { onSuccess: onClose, onError: (e: unknown) => setErr(apiMsg(e)) })
  }
  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? 'Sửa lý do trả hàng' : 'Thêm lý do trả hàng'} size="sm" footer={<>
      <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
      <Button size="sm" onClick={handleSubmit} disabled={save.isPending || !value.trim() || !label.trim()}>{save.isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}</Button>
    </>}>
      <div className="space-y-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
        <div className="space-y-1">
          <Label className="text-xs">Mã lý do *</Label>
          <Input value={value} onChange={e => setValue(e.target.value.toUpperCase())} placeholder="HU_HONG" disabled={isEdit} />
          <p className="text-[10px] text-slate-400">Mã lưu trên phiếu trả. {isEdit && 'Không đổi mã sau khi tạo (phiếu cũ đang mang mã này).'}</p>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Tên hiển thị *</Label>
          <Input value={label} onChange={e => setLabel(e.target.value)} placeholder="Hàng hư hỏng" maxLength={60} />
        </div>
        <label className="flex items-start gap-2 cursor-pointer">
          <Switch checked={needRecall} onCheckedChange={setNeedRecall} className="mt-0.5" />
          <span className="text-xs text-slate-700">Bắt chọn mã đợt thu hồi
            <span className="block text-[10px] text-slate-500">Bật: phiếu trả (và hàng NPP chuyển về) chọn lý do này phải chọn một mã đợt đang mở — dùng cho lý do "Thu hồi".</span></span>
        </label>
      </div>
    </FormSheet>
  )
}

function ReturnReasonTab({ canManage }: { canManage: boolean }) {
  const { data: rows = [], isLoading } = useReturnReasons()
  const del = useDeleteReturnReason()
  const [ask, confirmNode] = useConfirmDialog()
  const [editing, setEditing] = useState<ReturnReasonRow | null>(null)
  const [showDlg, setShowDlg] = useState(false)
  async function handleDelete(r: ReturnReasonRow) {
    if (await ask({ title: `Xóa lý do "${r.meta?.label ?? r.value}"? Phiếu cũ vẫn giữ mã ${r.value}.`, danger: true, confirmLabel: 'Xóa' }) === null) return
    del.mutate(r.id, { onError: e => toast({ variant: 'destructive', title: 'Không xóa được', description: apiMsg(e) }) })
  }
  return (
    <>
      <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
        <ScopeLead of="wms.return_reasons" />
        <p className="text-xs text-slate-500 flex-1 min-w-[160px] truncate">{rows.length} lý do · dùng cho phiếu Nhập hàng trả về và hàng NPP chuyển về</p>
        {canManage && (
          <ActionCluster mobileInline className="shrink-0 grow-0 basis-auto" items={[{
            key: 'add', icon: Plus, label: 'Thêm lý do', tip: 'Thêm một lý do trả hàng',
            primary: true, variant: 'default', onClick: () => { setEditing(null); setShowDlg(true) },
          } satisfies ActionItem]} />
        )}
      </div>
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {isLoading ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> : (
          <ResizableTable storageKey="return_reasons_cols_v1" cols={[
            { id: 'code', label: 'Mã', w: 120 }, { id: 'label', label: 'Tên hiển thị', w: 220 }, { id: 'recall', label: 'Bắt chọn đợt thu hồi', w: 150 },
            ...(canManage ? [{ id: 'act', label: '', w: 70 }] : []),
          ]}>
            <TableBody>
              {!rows.length && <TableEmptyRow colSpan={canManage ? 4 : 3}>Chưa có lý do nào</TableEmptyRow>}
              {rows.map(r => (
                <TableRow key={r.id}>
                  <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-700 whitespace-nowrap">{r.value}</TableCell>
                  <TableCell className="px-2 py-1 text-[10px] text-slate-600 whitespace-nowrap">{r.meta?.label || <span className="text-slate-300">—</span>}</TableCell>
                  <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap">{r.meta?.requires_recall ? <span className="text-rose-700 font-medium">Bắt buộc</span> : <span className="text-slate-300">—</span>}</TableCell>
                  {canManage && (
                    <TableCell className="px-2 py-1 whitespace-nowrap">
                      <div className="flex items-center justify-end gap-0.5">
                        <button className="text-slate-400 hover:text-blue-500 p-1 transition-colors" title="Sửa" onClick={() => { setEditing(r); setShowDlg(true) }}><Pencil className="h-3.5 w-3.5" /></button>
                        <button className="text-slate-400 hover:text-red-500 p-1 transition-colors" title="Xóa" disabled={del.isPending} onClick={() => void handleDelete(r)}><Trash2 className="h-3.5 w-3.5" /></button>
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </ResizableTable>
        )}
      </div>
      {showDlg && <ReturnReasonDialog row={editing} open={showDlg} onClose={() => setShowDlg(false)} />}
      {confirmNode}
    </>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function WMSSettings() {
  const user = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const admin = isAdmin(user)
  // Mỗi tab = 1 quyền riêng (ẩn tab nếu không có quyền). Admin thấy hết.
  const canManageWarehouse = admin || can(perms, 'wms_settings', 'manage_warehouse')
  const canManageType      = admin || can(perms, 'wms_settings', 'manage_type')
  const canManageUnit      = admin || can(perms, 'wms_settings', 'manage_unit')
  const canManageZone      = admin || can(perms, 'wms_settings', 'manage_zone')
  const canManageShift     = admin || can(perms, 'wms_settings', 'manage_shift')
  const canManageQA        = admin || can(perms, 'wms_settings', 'manage_qa')
  const canManageMachine   = admin || can(perms, 'wms_settings', 'manage_machine')
  const canManageSystem    = admin || can(perms, 'wms_settings', 'manage_system')
  // tab dùng chung mọi kho: có quyền thì vẫn mở xem, SỬA còn đòi phạm vi Toàn quốc (28/12)
  const sharedOk = useSharedEdit()
  const canEditType = canManageType && sharedOk('wms.types')
  // key = khóa cấu hình điện thoại ('/wms/settings#<key>' — config/mobileSurface.ts)
  const permTabs = useMemo(() => ([
    canManageWarehouse && { key: 'warehouses', label: 'Kho',          icon: Warehouse },
    canManageType      && { key: 'types',      label: 'Loại kho',     icon: Tag },
    canManageType      && { key: 'storage',    label: 'ĐK bảo quản',  icon: Thermometer },
    canManageType      && { key: 'return_reasons', label: 'Lý do trả hàng', icon: Undo2 },
    canManageUnit      && { key: 'units',      label: 'Đơn vị tính',  icon: Ruler },
    canManageZone      && { key: 'zones',      label: 'Khu vực',      icon: MapPin },
    canManageShift     && { key: 'shifts',     label: 'Ca nhập',      icon: Clock },
    canManageQA        && { key: 'qa',         label: 'QA',           icon: ShieldCheck },
    canManageMachine   && { key: 'machines',   label: 'Máy',          icon: Cog },
    canManageSystem    && { key: 'system',     label: 'Hệ thống',     icon: SlidersHorizontal },
  ] as const).filter((t): t is Exclude<typeof t, false> => !!t), [canManageWarehouse, canManageType, canManageUnit, canManageZone, canManageShift, canManageQA, canManageMachine, canManageSystem])
  const defaultTab = permTabs[0]?.key

  // Kho
  const { data: allWh = [], isLoading: loadingWh } = useWarehouses(false)
  const { mutate: deleteWh, isPending: deletingWh } = useDeleteWarehouse()
  const [editingWh, setEditingWh] = useState<WhRow | null>(null)
  const [showWhDlg, setShowWhDlg] = useState(false)

  // Loại kho
  const { data: warehouseTypes = [], isLoading: loadingTypes } = useWarehouseTypes()
  const { mutate: deleteType, isPending: deletingType } = useDeleteWarehouseType()
  const [editingType, setEditingType] = useState<{ id: string; value: string; meta?: WhTypeMeta | null } | null>(null)
  const [showTypeDlg, setShowTypeDlg] = useState(false)

  // Tab Loại kho ĐỨNG TRONG MỘT KHO (21/08): Ba Vì có FG01/FG02/RM01…, An Sơn chỉ có Kho thành
  // phẩm / Kho quà tặng — không có màn "danh mục dùng chung" để quản lẻ.
  const [typeWhFilter, setTypeWhFilter] = useState(() => useGlobalScopeStore.getState().warehouseId || '')
  const { data: whTypeCfgs = [] } = useWhTypeConfigs(typeWhFilter || null)
  const { mutate: saveWhTypeCfgs, isPending: savingWhTypeCfgs } = useSaveWhTypeConfigs()
  const cfgRowMap = new Map((whTypeCfgs as WhTypeConfig[]).map(r => [r.type_code, r]))
  const whTypeCfgMap: Record<string, StrategyValue | undefined> = Object.fromEntries(
    (whTypeCfgs as WhTypeConfig[]).map(r => [r.type_code, stratOf(r)]))

  // Kéo-thả sắp thứ tự loại kho (kiểu AppSheet: grip + chỉ báo trên/dưới theo nửa dòng)
  type TypeRow = { id: string; value: string; meta?: WhTypeMeta | null; created_at?: string; updated_at?: string; created_by?: string | null; updated_by?: string | null }
  const [orderedTypes, setOrderedTypes] = useState<TypeRow[]>([])
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [overType, setOverType] = useState<{ idx: number; below: boolean } | null>(null)
  // Bảng chỉ liệt kê loại kho ĐANG CHỌN KHO ĐÓ VẬN HÀNH, xếp theo thứ tự riêng của kho.
  const sortForWh = (list: TypeRow[]) => {
    if (!typeWhFilter) return []
    return list.filter(t => cfgRowMap.has(t.value))
      .map((t, i) => ({ t, i })).sort((a, b) => {
        const sa = cfgRowMap.get(a.t.value)?.sort_order ?? null, sb = cfgRowMap.get(b.t.value)?.sort_order ?? null
        if (sa !== sb) return sa === null ? 1 : sb === null ? -1 : sa - sb
        return a.i - b.i
      }).map(x => x.t)
  }
  // Đồng bộ từ server khi KHÔNG đang kéo (sau reorder, refetch sẽ cập nhật đúng thứ tự).
  // Dep = chuỗi NỘI DUNG ổn định (KHÔNG dùng ref mảng — fallback [] đổi ref mỗi render → loop vô hạn).
  // Phải gồm cả value + meta: đổi tên/cờ giữ nguyên id — chỉ key theo id thì bảng kẹt bản cũ tới khi F5.
  const typesKey = (warehouseTypes as TypeRow[]).map(t => `${t.id}|${t.value}|${JSON.stringify(t.meta ?? {})}`).join(',')
  const cfgOrderKey = `${typeWhFilter}|${(whTypeCfgs as WhTypeConfig[]).map(r => `${r.type_code}:${r.sort_order ?? ''}`).join(',')}`
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (dragIdx !== null) return
    setOrderedTypes(sortForWh(warehouseTypes as TypeRow[]))
    // Pane detail đang mở cũng nhận bản mới (giữ theo id)
    setDetailType(prev => prev ? ((warehouseTypes as TypeRow[]).find(t => t.id === prev.id) ?? null) : null)
  }, [typesKey, dragIdx, cfgOrderKey])
  // Kéo = đổi thứ tự loại kho RIÊNG của kho đang chọn
  const canDragType = () => !!typeWhFilter && (canManageWarehouse || canManageType)
  function dropType() {
    const from = dragIdx, ov = overType
    setDragIdx(null); setOverType(null)
    if (from === null || !ov) return
    let toIdx = ov.below ? ov.idx + 1 : ov.idx
    if (from < toIdx) toIdx--               // bù lại do đã splice phần tử kéo
    moveTypeTo(from, toIdx)
  }
  // Touch (điện thoại/tablet) KHÔNG kéo-thả HTML5 được → nút ▲▼ là đường đổi thứ tự tương đương
  function moveTypeTo(from: number, to: number) {
    if (to === from || to < 0 || to >= orderedTypes.length) return
    const next = [...orderedTypes]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setOrderedTypes(next)
    saveWhTypeCfgs({ id: typeWhFilter, items: buildWhTypeItems(next) }, {
      onError: e => {
        toast({ variant: 'destructive', title: 'Không lưu được thứ tự', description: apiMsg(e) })
        setOrderedTypes(sortForWh(warehouseTypes as TypeRow[]))
      },
    })
  }

  // Xóa loại kho = xóa khỏi DANH MỤC ⇒ mọi kho mất loại này (BE chặn 409 nếu còn dữ liệu dùng,
  // và tự dọn setting riêng của mọi kho).
  async function removeType(t: { id: string; value: string }) {
    if (await confirmDialog({
      title: `Xóa loại kho "${t.value}"?`,
      body: 'Loại kho là danh mục dùng chung — xóa là MỌI KHO đều mất loại này, kèm setting riêng từng kho. Còn mã hàng / vị trí / chuyến nào đang dùng thì app sẽ chặn.',
      danger: true,
    }) === null) return
    deleteType(t.id, {
      onSuccess: () => setDetailType(prev => prev?.id === t.id ? null : prev),
      onError: e => toast({ variant: 'destructive', title: 'Không xóa được loại kho', description: apiMsg(e) }),
    })
  }

  // API type-configs THAY NGUYÊN TẬP loại của kho ⇒ mọi lần lưu đều phải dựng lại CẢ BỘ từ bản đang
  // có; thứ tự đánh lại 1..n theo đúng danh sách đang hiện. `patch` = thay đổi của một loại (chiến
  // thuật mới / bỏ khỏi kho / vừa đổi tên).
  function buildWhTypeItems(order: TypeRow[], patch?: { code: string; next: StrategyValue | null }): WhTypeConfig[] {
    const by = new Map(cfgRowMap)
    if (patch) {
      if (patch.next) by.set(patch.code, { ...(by.get(patch.code) ?? {}), type_code: patch.code, ...patch.next })
      else by.delete(patch.code)
    }
    const items: WhTypeConfig[] = []
    let k = 0
    for (const t of order) {
      const r = by.get(t.value)
      if (r) { items.push({ ...r, sort_order: ++k }); by.delete(t.value) }
    }
    for (const r of by.values()) items.push(r)     // loại không nằm trong danh sách hiện — giữ nguyên
    return items
  }

  // Detail panel state
  const [detailWh,   setDetailWh]   = useState<WhRow | null>(null)
  const [detailType, setDetailType] = useState<{ id: string; value: string; meta?: WhTypeMeta | null; created_at?: string; updated_at?: string; created_by?: string | null; updated_by?: string | null } | null>(null)
  const { data: storageConds = [] } = useStorageConditions()   // nhãn điều kiện bảo quản cho pane chi tiết Loại kho
  const [detailZone, setDetailZone] = useState<WarehouseZone | null>(null)

  // Khu vực kho — lọc theo warehouse_scope của user
  // Loại kho trong form/filter Khu vực cắt theo allowed_categories (tab Loại kho vẫn full — quản trị taxonomy)
  const { data: scopedWhTypes = [] } = useScopedWhTypes()
  const activeWh = (allWh as WhRow[]).filter(w => w.is_active)
  // Scope kho cho tab Khu vực: ASSIGNED → chỉ kho được gán (khớp gác BE zoneController); còn lại → tất cả.
  const zoneAccessWh = (admin || user?.warehouse_scope !== 'ASSIGNED')
    ? activeWh
    : activeWh.filter(w => (user?.warehouse_ids ?? []).includes(w.id))
  const [selectedWhId, setSelectedWhId] = useState(() => useGlobalScopeStore.getState().warehouseId)
  const effectiveWhId = settingsWarehouse(zoneAccessWh, selectedWhId)   // chưa chọn kho ⇒ bắt chọn, không lấy kho đầu danh sách (28/12)
  const { data: zones = [], isLoading: loadingZones } = useWarehouseZones(effectiveWhId || undefined, { enabled: !!effectiveWhId })
  const { mutate: deleteZone, isPending: deletingZone } = useDeleteWarehouseZone()
  const [editingZone, setEditingZone] = useState<WarehouseZone | null>(null)
  const [showZoneDlg, setShowZoneDlg] = useState(false)

  // Ca nhập
  const { data: shifts = [], isLoading: loadingShifts } = useImportShifts()
  const [editShift, setEditShift] = useState<MetaRow | null>(null)
  const [showShiftDlg, setShowShiftDlg] = useState(false)

  // Tình trạng QA
  const { data: qaStatuses = [], isLoading: loadingQA } = useQAStatuses()
  const [editQA, setEditQA] = useState<MetaRow | null>(null)
  const [showQADlg, setShowQADlg] = useState(false)

  // ── Filter: Kho ──
  const [whSearch, setWhSearch] = useState('')
  const [whFunc,   setWhFunc]   = useState('')   // '' | CENTRAL | NPP
  const [whInv,    setWhInv]    = useState('')   // '' | QR | QTY | NONE
  const [whStatus, setWhStatus] = useState('')   // '' | active | inactive
  const whRank = (t: string) => (t === 'CENTRAL' ? 0 : t === 'NPP' ? 1 : 2)
  const filteredWh = (allWh as WhRow[]).filter(w => {
    if (whFunc && w.warehouse_type !== whFunc) return false
    if (whInv && w.inventory_mode !== whInv) return false
    if (whStatus && (whStatus === 'active') !== w.is_active) return false
    const q = whSearch.trim().toLowerCase()
    if (q && !`${w.code} ${w.name} ${w.address ?? ''}`.toLowerCase().includes(q)) return false
    return true
  }).sort((a, b) => {
    // Kho tổng (CENTRAL) trước, rồi NPP; trong cùng nhóm sắp theo địa chỉ
    if (whRank(a.warehouse_type) !== whRank(b.warehouse_type)) return whRank(a.warehouse_type) - whRank(b.warehouse_type)
    return (a.address ?? '').localeCompare(b.address ?? '', 'vi')
  })
  const whFilterDefs: FilterDef[] = [
    { key: 'func', label: 'Chức năng', type: 'single', value: whFunc, onChange: setWhFunc, allLabel: 'Tất cả',
      options: [{ value: 'CENTRAL', label: 'Kho tổng' }, { value: 'NPP', label: 'Kho NPP' }] },
    { key: 'inv', label: 'Quản tồn', type: 'single', value: whInv, onChange: setWhInv, allLabel: 'Tất cả',
      options: (Object.keys(INV_MODE_META) as InvMode[]).map(m => ({ value: m, label: INV_MODE_META[m].label })) },
    { key: 'wst', label: 'Trạng thái', type: 'single', value: whStatus, onChange: setWhStatus, allLabel: 'Tất cả',
      options: [{ value: 'active', label: 'Hoạt động' }, { value: 'inactive', label: 'Tạm dừng' }] },
  ]

  // ── Filter: Khu vực kho ──
  const [zoneSearch, setZoneSearch] = useState('')
  const [zoneCat,    setZoneCat]    = useState('')
  const [zoneStatus, setZoneStatus] = useState('')
  const filteredZones = (zones as WarehouseZone[]).filter(z => {
    if (zoneCat && !(z.categories ?? []).includes(zoneCat)) return false
    if (zoneStatus && (zoneStatus === 'active') !== z.is_active) return false
    const q = zoneSearch.trim().toLowerCase()
    if (q && !`${z.code} ${z.name}`.toLowerCase().includes(q)) return false
    return true
  })
  const zoneFilterDefs: FilterDef[] = [
    { key: 'zcat', label: 'Loại kho', type: 'single', value: zoneCat, onChange: setZoneCat, allLabel: 'Tất cả',
      options: (scopedWhTypes as { id: string; value: string }[]).map(t => ({ value: t.value, label: t.value })) },
    { key: 'zst', label: 'Trạng thái', type: 'single', value: zoneStatus, onChange: setZoneStatus, allLabel: 'Tất cả',
      options: [{ value: 'active', label: 'Hoạt động' }, { value: 'inactive', label: 'Tạm dừng' }] },
  ]

  // Tab điều khiển được: link trong form Kho nhảy thẳng sang tab Loại kho đã lọc sẵn kho đó
  const [tab, setTab] = useState(defaultTab ?? 'warehouses')
  // Lớp thứ hai sau quyền: superadmin ẩn tab khỏi điện thoại (cờ mobile_surface, 21/09)
  const tabs = useMobileTabs('/wms/settings', permTabs, tab, setTab)
  const stratWh =(allWh as WhRow[]).find(w => w.id === typeWhFilter) ?? null
  // Mặc định TOÀN KHO để panel in được "— Theo kho (FEFO) —" đúng giá trị đang chạy
  const stratWhValue: StrategyValue = {
    ...stratOf(stratWh ?? {}),
    rotation_principle:         stratWh?.rotation_principle ?? 'FEFO',
    rotation_required:          stratWh?.rotation_required === true,
    putaway_priority:           stratWh?.putaway_priority ?? 'CONSOLIDATE',
    putaway_date_mix:           stratWh?.putaway_date_mix ?? 'ANY',
    putaway_enforced:           stratWh?.putaway_enforced ?? [],
    putaway_same_mat_date_pref: stratWh?.putaway_same_mat_date_pref ?? 'NONE',
    putaway_fallback:           stratWh?.putaway_fallback ?? 'BY_CODE',
    putaway_block_pick_face:    stratWh?.putaway_block_pick_face === true,
    putaway_block_qa_hold:      stratWh?.putaway_block_qa_hold === true,
    putaway_block_full:         stratWh?.putaway_block_full === true,
    putaway_single_ncc:         stratWh?.putaway_single_ncc === true,
    loose_mode:                 stratWh?.loose_mode ?? 'REMAINDER',
    loose_max_cartons:          stratWh?.loose_max_cartons ?? null,
    auto_fill:                  stratWh?.auto_fill === true,
    noqr_date_tracking:         stratWh?.noqr_date_tracking === true,
    inbound_over_plan:          stratWh?.inbound_over_plan ?? null,
  }
  // Lưu setting RIÊNG của (kho, loại) — gọi từ dialog sau khi phần danh mục chung đã lưu.
  // renamedFrom: vừa đổi tên loại ⇒ cascade đã đổi type_code, phải dựng payload theo tên MỚI.
  function saveTypeStrategy(code: string, next: WhTypeConfig, renamedFrom: string | null, onDone: () => void) {
    if (!typeWhFilter) { onDone(); return }
    const order = renamedFrom
      ? orderedTypes.map(t => (t.value === renamedFrom ? { ...t, value: code } : t))
      : orderedTypes
    const by = new Map(cfgRowMap)
    if (renamedFrom && renamedFrom !== code) {
      const old = by.get(renamedFrom)
      by.delete(renamedFrom)
      if (old) by.set(code, { ...old, type_code: code })
    }
    const items: WhTypeConfig[] = []
    let k = 0
    for (const t of [...order, ...(by.has(code) || order.some(t => t.value === code) ? [] : [{ value: code } as TypeRow])]) {
      const cur = t.value === code ? { ...(by.get(code) ?? {}), ...next, type_code: code } : by.get(t.value)
      if (cur) { items.push({ ...cur, sort_order: ++k }); by.delete(t.value) }
    }
    for (const r of by.values()) items.push(r)
    saveWhTypeCfgs({ id: typeWhFilter, items }, {
      onSuccess: () => { toast({ title: `Đã lưu loại kho ${code}`, description: APPLY_NOTE }); onDone() },
      onError: e => toast({ variant: 'destructive', title: 'Không lưu được vào kho', description: apiMsg(e) }),
    })
  }

  async function handleDeleteWh(wh: WhRow) {
    if (await confirmDialog({ title: `Xóa kho "${wh.name}"?`, body: 'Chỉ xóa được kho chưa có vị trí nào.', danger: true }) === null) return
    deleteWh(wh.id, { onError: e => toast({ variant: 'destructive', title: 'Không xóa được kho', description: apiMsg(e) }) })
  }

  async function handleDeleteZone(z: WarehouseZone) {
    if (await confirmDialog({ title: `Xóa khu vực "${z.code} – ${z.name}"?`, danger: true }) === null) return
    deleteZone(z.id, { onError: e => toast({ variant: 'destructive', title: 'Không xóa được khu vực', description: apiMsg(e) }) })
  }

  return (
    <div className="flex flex-col h-full sm:p-3">
     <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
      {!defaultTab ? (
        <div className="p-12 text-center text-slate-400 text-sm">
          Bạn chưa được cấp quyền quản lý mục nào trong Cài đặt WMS.
        </div>
      ) : (
      <Tabs value={tab} onValueChange={setTab} className="flex flex-col flex-1 min-h-0">
        {/* Phần trên gọn 1 hàng (tiêu đề + tab) — bảng chiếm toàn bộ phần còn lại */}
        <div className="border-b bg-white px-3 py-1.5 sm:py-2 shrink-0 flex items-center gap-2 flex-wrap sm:rounded-t-xl">
          <span className="hidden sm:flex text-sm font-semibold text-slate-700 shrink-0 items-center gap-1.5">
            <Settings2 className="h-4 w-4 text-slate-500" /> Cài đặt WMS
          </span>
          <TabsList className="sm:h-8 max-w-full overflow-x-auto">
            {tabs.map(t => (
              <TabsTrigger key={t.key} value={t.key} className="gap-1.5 text-xs"><t.icon className="h-3.5 w-3.5" /> {t.label}</TabsTrigger>
            ))}
          </TabsList>
        </div>

        {/* ── Tab: Kho ── */}
        <TabsContent value="warehouses" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
            <ScopeLead of="wms.warehouses" />
            <SearchInput noScan value={whSearch} onChange={setWhSearch} placeholder="Tìm mã, tên, địa chỉ kho…" className="flex-1 min-w-[140px]" />
            <FilterBar defs={whFilterDefs} />
            <FilterSheetButton defs={whFilterDefs} className="sm:hidden" />
            {canManageWarehouse && (
              <ActionCluster mobileInline className="shrink-0" items={[{
                key: 'add', icon: Plus, label: 'Thêm kho', tip: 'Thêm kho mới',
                primary: true, variant: 'default',
                onClick: () => { setEditingWh(null); setShowWhDlg(true) },
              } satisfies ActionItem]} />
            )}
          </div>
          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 overflow-auto pb-20 lg:pb-4">
              {loadingWh ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> :
                filteredWh.length === 0 ? (
                  <div className="p-12 text-center text-slate-400 text-sm">Không có kho khớp bộ lọc</div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {/* Cột NGHIỆP VỤ đứng trước, cột thường-rỗng (NMSX/Ship-to phụ) ra sau —
                            phone 390px thấy ngay Tên/Chức năng/Quản tồn không phải kéo ngang (đợt UI 24/08) */}
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Mã</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Tên kho</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Chức năng</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Quản tồn</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Trạng thái</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">NMSX</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Ship-to nhận</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Địa chỉ</TableHead>
                        {canManageWarehouse && <TableHead className="px-2 py-1.5 w-16" />}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredWh.map(wh => (
                        <TableRow key={wh.id}
                          className={`cursor-pointer ${!wh.is_active ? 'opacity-50' : ''} ${detailWh?.id === wh.id ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                          onClick={() => setDetailWh(prev => prev?.id === wh.id ? null : wh)}>
                          <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-600 whitespace-nowrap">{wh.code}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] font-medium text-slate-800 whitespace-nowrap">
                            {wh.name}
                            {wh.parent_warehouse_id && (
                              <StatusBadge tone="purple" className="ml-1.5">
                                Nội bộ · {(allWh as WhRow[]).find(p => p.id === wh.parent_warehouse_id)?.code ?? '?'}
                              </StatusBadge>
                            )}
                          </TableCell>
                          <TableCell className="px-2 py-1 whitespace-nowrap">
                            <StatusBadge tone={wh.warehouse_type === 'NPP' ? 'amber' : 'blue'}>
                              {wh.warehouse_type === 'NPP' ? 'Kho NPP' : 'Kho tổng'}
                            </StatusBadge>
                          </TableCell>
                          <TableCell className="px-2 py-1 whitespace-nowrap">
                            <Badge variant="outline" className={`text-[10px] ${invModeMeta(wh.inventory_mode).badge}`}>
                              {invModeMeta(wh.inventory_mode).label}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-2 py-1 whitespace-nowrap">
                            {/* Hết badge nền đặc kiểu button — trạng thái = StatusBadge soft chuẩn toàn app */}
                            <StatusBadge tone={wh.is_active ? 'green' : 'slate'}>
                              {wh.is_active ? 'Hoạt động' : 'Tạm dừng'}
                            </StatusBadge>
                          </TableCell>
                          <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-600 whitespace-nowrap">{wh.nmsx_code || <span className="text-slate-300 font-sans font-normal">—</span>}</TableCell>
                          <TableCell className="px-2 py-1 font-mono text-[10px] text-slate-500 whitespace-nowrap" title={(wh.shiptos ?? []).join(', ')}>{wh.shiptos?.length ? (wh.shiptos.length <= 3 ? wh.shiptos.join(', ') : `${wh.shiptos.slice(0, 3).join(', ')} +${wh.shiptos.length - 3}`) : <span className="text-slate-300">—</span>}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] text-slate-500 whitespace-nowrap">{wh.address ?? '—'}</TableCell>
                          {canManageWarehouse && (
                            <TableCell className="px-2 py-1 whitespace-nowrap">
                              <div className="flex items-center gap-0.5">
                                <button className="text-slate-400 hover:text-blue-500 p-1 transition-colors"
                                  onClick={e => { e.stopPropagation(); setEditingWh(wh); setShowWhDlg(true) }}>
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button className="text-slate-400 hover:text-red-500 p-1 transition-colors"
                                  disabled={deletingWh}
                                  onClick={e => { e.stopPropagation(); handleDeleteWh(wh) }}>
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
              )}
            </div>
            {detailWh && (
              <aside className="hidden lg:block w-60 shrink-0 border-l p-3 space-y-2 text-xs overflow-y-auto">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">{detailWh.code} — {detailWh.name}</span>
                  <button onClick={() => setDetailWh(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                <div><span className="text-slate-400">Chức năng:</span> <span className="font-medium">{detailWh.warehouse_type === 'NPP' ? 'Kho NPP' : 'Kho tổng'}</span></div>
                <div><span className="text-slate-400">Quản tồn:</span> <span className="font-medium">{invModeMeta(detailWh.inventory_mode).label}</span></div>
                <div><span className="text-slate-400">Trực thuộc:</span> <span className="font-medium">{detailWh.parent_warehouse_id ? ((allWh as WhRow[]).find(p => p.id === detailWh.parent_warehouse_id)?.name ?? '?') : '— (kho thường)'}</span></div>
                <div><span className="text-slate-400">NMSX:</span> <span className="font-mono font-medium">{detailWh.nmsx_code || '—'}</span></div>
                <div><span className="text-slate-400">Ship-to nhận:</span> <span className="font-mono font-medium break-all">{detailWh.shiptos?.length ? detailWh.shiptos.join(', ') : '—'}</span></div>
                <div><span className="text-slate-400">Địa chỉ:</span> <span className="font-medium">{detailWh.address ?? '—'}</span></div>
                <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{detailWh.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{detailWh.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{detailWh.created_at ? formatDateTime(detailWh.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{detailWh.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{detailWh.updated_at ? formatDateTime(detailWh.updated_at) : '—'}</span></div>
                </div>
              </aside>
            )}
          </div>
          <div className="border-t px-3 py-1 text-[10px] text-slate-500 shrink-0">1–{filteredWh.length} / {(allWh as WhRow[]).length} kho</div>
        </TabsContent>

        {/* ── Tab: Loại kho ── */}
        <TabsContent value="types" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          {/* Loại kho LÀ CỦA TỪNG KHO (21/08): chọn kho rồi mới thấy danh sách loại của kho đó */}
          <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
            <ScopeLead of="wms.typeConfig" />
            <div className="w-64 max-w-full">
              <SingleSelect value={typeWhFilter} onChange={setTypeWhFilter} triggerClassName="h-8"
                options={[{ value: '', label: '— Chọn kho —' },
                  ...(allWh as WhRow[]).map(w => ({ value: w.id, label: w.name, sub: w.code }))]} />
            </div>
            <InfoTip tip={<><b>Tên loại kho là danh mục dùng chung</b> — tạo một lần thì mọi kho đều có. Chọn kho ở đây để khai <b>setting riêng của kho đó</b> cho từng loại: thứ tự, chiến thuật xuất / nhập, luật nhận diện NCC &amp; tem. Ô nào để trống là chạy theo mặc định của chính kho đó.</>} />
          </div>
          {!!typeWhFilter && <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
            <p className="text-xs text-slate-500 flex-1 min-w-[160px] truncate">
              Setting loại kho của <b>{stratWh?.name ?? 'kho này'}</b> — kéo <GripVertical className="inline h-3 w-3 -mt-0.5" /> đổi thứ tự (chỉ kho này), bút chì mở cấu hình
            </p>
            {canEditType && (
              <ActionCluster mobileInline className="shrink-0 grow-0 basis-auto" items={[{
                key: 'add', icon: Plus, label: 'Thêm loại kho', tip: 'Tạo loại kho mới — mọi kho đều nhận',
                primary: true, variant: 'default',
                onClick: () => { setEditingType(null); setShowTypeDlg(true) },
              } satisfies ActionItem]} />
            )}
          </div>}

          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 overflow-auto pb-20 lg:pb-4">
              {loadingTypes ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> :
                !typeWhFilter ? (
                  <PickWarehouse>Tên loại kho dùng chung mọi kho; thứ tự và chiến thuật của từng loại thì mỗi kho khai một bản.</PickWarehouse>
                ) : orderedTypes.length === 0 ? (
                  <div className="p-12 text-center text-slate-400 space-y-2">
                    <Tag className="h-10 w-10 mx-auto opacity-30" />
                    <p className="text-sm">Chưa có loại kho nào</p>
                    {canEditType && <p className="text-xs">Nhấn "Thêm loại kho" để tạo loại đầu tiên (mọi kho đều nhận)</p>}
                  </div>
                ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {canManageType && <TableHead className="px-2 py-1.5 w-14" />}
                          <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Tên loại kho</TableHead>
                          <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap w-40">Chiến thuật xuất / nhập</TableHead>
                          {canManageType && <TableHead className="px-2 py-1.5 w-16" />}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {orderedTypes.map((t, idx) => {
                          const isOver = overType?.idx === idx && dragIdx !== null && dragIdx !== idx
                          return (
                          <TableRow key={t.id}
                            draggable={canDragType()}
                            onDragStart={() => setDragIdx(idx)}
                            onDragOver={canDragType() ? (e => {
                              e.preventDefault()
                              const r = e.currentTarget.getBoundingClientRect()
                              const below = (e.clientY - r.top) > r.height / 2
                              if (overType?.idx !== idx || overType?.below !== below) setOverType({ idx, below })
                            }) : undefined}
                            onDrop={canDragType() ? (e => { e.preventDefault(); dropType() }) : undefined}
                            onDragEnd={() => { setDragIdx(null); setOverType(null) }}
                            className={`cursor-pointer ${detailType?.id === t.id ? 'bg-slate-100' : 'hover:bg-slate-50'} ${dragIdx === idx ? 'opacity-40' : ''} ${isOver && !overType?.below ? '[&>td]:border-t-2 [&>td]:border-t-sky-500' : ''} ${isOver && overType?.below ? '[&>td]:border-b-2 [&>td]:border-b-sky-500' : ''}`}
                            onClick={() => setDetailType(prev => prev?.id === t.id ? null : t)}>
                            {canManageType && (
                              <TableCell className="px-1 py-1 w-14" onClick={e => e.stopPropagation()}>
                                {/* Kéo-thả (chuột) + nút ▲▼ (touch không drag HTML5 được — cùng một đường lưu) */}
                                <div className="flex items-center gap-0.5">
                                  <span className="text-slate-300 cursor-grab active:cursor-grabbing" title="Kéo để đổi thứ tự loại kho của kho này">
                                    <GripVertical className="h-4 w-4" />
                                  </span>
                                  <span className="flex flex-col">
                                    <button type="button" disabled={idx === 0} onClick={() => moveTypeTo(idx, idx - 1)}
                                      className="p-0.5 text-slate-400 hover:text-sky-600 disabled:opacity-25" title="Chuyển lên">
                                      <ChevronUp className="h-3 w-3" />
                                    </button>
                                    <button type="button" disabled={idx === orderedTypes.length - 1} onClick={() => moveTypeTo(idx, idx + 1)}
                                      className="p-0.5 text-slate-400 hover:text-sky-600 disabled:opacity-25" title="Chuyển xuống">
                                      <ChevronDown className="h-3 w-3" />
                                    </button>
                                  </span>
                                </div>
                              </TableCell>
                            )}
                            <TableCell className="px-2 py-1 whitespace-nowrap">
                              <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${whTypeBadgeCls(t.value, new Map([[t.value, t.meta ?? {}]]))}`}>{t.value}</span>
                              {/* Cờ HIỆU LỰC tại kho đang chọn = danh mục chung + phần kho khai riêng */}
                              <span className="ml-1.5 text-[10px] text-slate-400">
                                {(() => {
                                  const c = cfgRowMap.get(t.value)
                                  const eff = {
                                    ncc:   c?.is_ncc_goods ?? t.meta?.is_ncc_goods,
                                    rncc:  c?.requires_ncc ?? t.meta?.requires_ncc,
                                    batch: c?.batch_char || t.meta?.batch_char,
                                  }
                                  return [eff.ncc && 'NCC', t.meta?.requires_shelf_life && 'HSD',
                                    t.meta?.requires_pallet_per_ea && 'Pallet/EA', eff.rncc && 'NCC bắt buộc',
                                    eff.batch && `Mã lô: ${eff.batch}`].filter(Boolean).join(' · ')
                                })()}
                              </span>
                            </TableCell>
                            {/* CHỈ HIỂN THỊ trạng thái (user chốt 21/08) — sửa ở dialog bút chì */}
                            <TableCell className="px-2 py-1 whitespace-nowrap text-[10px]">
                              {nOwnCfg(cfgRowMap.get(t.value)) > 0
                                ? <span className="font-medium text-sky-700">Riêng · {nOwnCfg(cfgRowMap.get(t.value))} mục</span>
                                : <span className="text-slate-400">Không khai riêng</span>}
                            </TableCell>
                            {canManageType && (
                              <TableCell className="px-2 py-1 whitespace-nowrap">
                                <div className="flex items-center gap-0.5">
                                  <button className="text-slate-400 hover:text-blue-500 p-1 transition-colors"
                                    title={`Cấu hình loại ${t.value} tại ${stratWh?.name ?? 'kho này'}`}
                                    onClick={e => { e.stopPropagation(); setEditingType({ id: t.id, value: t.value, meta: t.meta }); setShowTypeDlg(true) }}>
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                  {/* xóa khỏi danh mục chung ⇒ mọi kho mất loại này */}
                                  {canEditType && <button className="text-slate-400 hover:text-red-500 p-1 transition-colors"
                                    disabled={deletingType}
                                    title={`Xóa loại kho ${t.value} (áp cho mọi kho)`}
                                    onClick={e => { e.stopPropagation(); removeType(t) }}>
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>}
                                </div>
                              </TableCell>
                            )}
                          </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                )
              }
            </div>
            {detailType && (
              <aside className="hidden lg:block w-60 shrink-0 border-l p-3 space-y-2 text-xs overflow-y-auto">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">{detailType.value}</span>
                  <button onClick={() => setDetailType(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Hành vi (danh mục — mọi kho)</p>
                  <div><span className="text-slate-400">Hàng NCC:</span> <span className="font-medium">{detailType.meta?.is_ncc_goods ? 'Có (QR đoạn 4 = mã NCC)' : 'Không (đoạn 4 = Máy)'}</span></div>
                  <div><span className="text-slate-400">Bắt buộc HSD:</span> <span className="font-medium">{detailType.meta?.requires_shelf_life ? 'Có' : 'Không'}</span></div>
                  <div><span className="text-slate-400">Bắt buộc Pallet/EA:</span> <span className="font-medium">{detailType.meta?.requires_pallet_per_ea ? 'Có' : 'Không'}</span></div>
                  <div><span className="text-slate-400">Bắt buộc NCC khi nhập:</span> <span className="font-medium">{detailType.meta?.requires_ncc ? 'Có (chặn lưu thiếu NCC)' : 'Không'}</span></div>
                  <div><span className="text-slate-400">Ký tự mã lô:</span> <span className="font-medium">{detailType.meta?.batch_char || '— (chọn Máy tay)'}</span></div>
                  <div><span className="text-slate-400">Điều kiện bảo quản:</span>{' '}
                    <span className="font-medium">{detailType.meta?.storage_condition
                      ? conditionLabel(storageConds.find(c => c.value === detailType.meta?.storage_condition), detailType.meta.storage_condition)
                      : <span className="text-amber-600">chưa khai (không ràng buộc dòng xe)</span>}</span></div>
                  <div><span className="text-slate-400">Điều vận:</span> <span className="font-medium">{detailType.meta?.dispatch_follow ? 'Đi kèm đơn (không tách chuyến riêng)' : 'Đi chuyến theo loại'}</span></div>
                </div>
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{detailType.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{detailType.created_at ? formatDateTime(detailType.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{detailType.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{detailType.updated_at ? formatDateTime(detailType.updated_at) : '—'}</span></div>
                </div>
              </aside>
            )}
          </div>
          {!!typeWhFilter && <div className="border-t px-3 py-1 text-[10px] text-slate-500 shrink-0">1–{orderedTypes.length} / {orderedTypes.length} loại kho</div>}
        </TabsContent>

        {/* ── Tab: Điều kiện bảo quản (danh mục dùng chung cho Loại kho và Mã dòng xe) ── */}
        <TabsContent value="storage" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <StorageConditionTab canManage={canManageType && sharedOk('wms.storage')} />
        </TabsContent>

        {/* ── Tab: Lý do trả hàng (danh mục cho phiếu Nhập hàng trả về + hàng NPP chuyển về, 26/10) ── */}
        <TabsContent value="return_reasons" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <ReturnReasonTab canManage={canManageType && sharedOk('wms.return_reasons')} />
        </TabsContent>

        {/* ── Tab: Đơn vị tính ── */}
        <TabsContent value="units" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <UnitTab canManage={canManageUnit && sharedOk('wms.units')} />
        </TabsContent>

        {/* ── Tab: Khu vực kho ── */}
        <TabsContent value="zones" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
            <ScopeLead of="wms.zones" />
            <SingleSelect
              options={zoneAccessWh.map(w => ({ value: w.id, label: w.name, sub: w.code }))}
              value={effectiveWhId}
              onChange={setSelectedWhId}
              placeholder="Chọn kho"
              searchPlaceholder="Tìm kho…"
              triggerClassName="h-8 w-44 text-xs shrink-0"
            />
            {effectiveWhId && (
              <>
                <SearchInput value={zoneSearch} onChange={setZoneSearch} placeholder="Tìm mã, tên khu vực…" className="flex-1 min-w-[140px]" />
                <FilterBar defs={zoneFilterDefs} />
                <FilterSheetButton defs={zoneFilterDefs} className="sm:hidden" />
              </>
            )}
            {canManageZone && !!effectiveWhId && (
              <ActionCluster className="ml-auto shrink-0" items={[{
                key: 'add', icon: Plus, label: 'Thêm khu vực', tip: 'Thêm khu vực kho mới',
                primary: true, variant: 'default',
                onClick: () => { setEditingZone(null); setShowZoneDlg(true) },
              } satisfies ActionItem]} />
            )}
          </div>

          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 overflow-auto pb-20 lg:pb-4">
              {!effectiveWhId ? (
                <PickWarehouse />
              ) : loadingZones ? (
                <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div>
              ) : zones.length === 0 ? (
                <div className="p-12 text-center text-slate-400 space-y-2">
                  <MapPin className="h-10 w-10 mx-auto opacity-30" />
                  <p className="text-sm">Kho này chưa có khu vực nào</p>
                  {canManageZone && <p className="text-xs">Nhấn "Thêm khu vực" để tạo khu vực đầu tiên</p>}
                </div>
              ) : filteredZones.length === 0 ? (
                <div className="p-12 text-center text-slate-400 text-sm">Không có khu vực khớp bộ lọc</div>
              ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Mã khu vực</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Tên khu vực</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Loại kho</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap text-right">Pallet tối đa</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Trạng thái</TableHead>
                        {canManageZone && <TableHead className="px-2 py-1.5 w-16" />}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredZones.map(z => (
                        <TableRow key={z.id}
                          className={`cursor-pointer ${!z.is_active ? 'opacity-50' : ''} ${detailZone?.id === z.id ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                          onClick={() => setDetailZone(prev => prev?.id === z.id ? null : z)}>
                          <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-600 whitespace-nowrap">{z.code}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] font-medium text-slate-800 whitespace-nowrap">{z.name}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] text-slate-500 whitespace-nowrap">{z.categories?.length ? z.categories.join(', ') : <span className="text-slate-300">—</span>}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] text-right font-semibold tabular-nums whitespace-nowrap">{z.max_pallets != null ? z.max_pallets.toLocaleString('vi-VN') : <span className="text-slate-300 font-normal">—</span>}</TableCell>
                          <TableCell className="px-2 py-1 whitespace-nowrap">
                            <StatusBadge tone={z.is_active ? 'green' : 'slate'}>
                              {z.is_active ? 'Hoạt động' : 'Tạm dừng'}
                            </StatusBadge>
                          </TableCell>
                          {canManageZone && (
                            <TableCell className="px-2 py-1 whitespace-nowrap">
                              <div className="flex items-center gap-0.5">
                                <button className="text-slate-400 hover:text-blue-500 p-1 transition-colors"
                                  onClick={e => { e.stopPropagation(); setEditingZone(z); setShowZoneDlg(true) }}>
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button className="text-slate-400 hover:text-red-500 p-1 transition-colors"
                                  disabled={deletingZone}
                                  onClick={e => { e.stopPropagation(); handleDeleteZone(z) }}>
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
              )}
            </div>
            {detailZone && (
              <aside className="hidden lg:block w-60 shrink-0 border-l p-3 space-y-2 text-xs overflow-y-auto">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">{detailZone.code} — {detailZone.name}</span>
                  <button onClick={() => setDetailZone(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                <div><span className="text-slate-400">Loại kho:</span> <span className="font-medium">{detailZone.categories?.length ? detailZone.categories.join(', ') : '—'}</span></div>
                <div><span className="text-slate-400">Pallet tối đa:</span> <span className="font-medium tabular-nums">{detailZone.max_pallets != null ? detailZone.max_pallets.toLocaleString('vi-VN') : 'Chưa khai'}</span></div>
                <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{detailZone.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{detailZone.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{detailZone.created_at ? formatDateTime(detailZone.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{detailZone.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{detailZone.updated_at ? formatDateTime(detailZone.updated_at) : '—'}</span></div>
                </div>
              </aside>
            )}
          </div>
          {!!effectiveWhId && <div className="border-t px-3 py-1 text-[10px] text-slate-500 shrink-0">1–{filteredZones.length} / {(zones as WarehouseZone[]).length} khu vực</div>}
        </TabsContent>

        {/* ── Tab: Ca nhập ── */}
        <TabsContent value="shifts" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <MetaTab scope="wms.shifts" noun="ca nhập" rows={shifts} loading={loadingShifts} canManage={canManageShift && sharedOk('wms.shifts')}
            onAdd={() => { setEditShift(null); setShowShiftDlg(true) }}
            onEdit={r => { setEditShift(r); setShowShiftDlg(true) }} />
        </TabsContent>

        {/* ── Tab: Tình trạng QA ── */}
        <TabsContent value="qa" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <MetaTab scope="wms.qa" noun="trạng thái QA" rows={qaStatuses} loading={loadingQA} canManage={canManageQA && sharedOk('wms.qa')}
            onAdd={() => { setEditQA(null); setShowQADlg(true) }}
            onEdit={r => { setEditQA(r); setShowQADlg(true) }} />
        </TabsContent>

        {/* ── Tab: Máy theo Kho (user 13/08 — Sổ đóng gói + Sinh tem validate máy ở đây) ── */}
        <TabsContent value="machines" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <MachineTab canManage={canManageMachine} warehouses={allWh as { id: string; name: string }[]} />
        </TabsContent>

        {/* ── Tab: Hệ thống (cờ SystemSetting) ── */}
        <TabsContent value="system" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <SystemTab canManage={canManageSystem && sharedOk('wms.system')} superadmin={admin} />
        </TabsContent>
      </Tabs>
      )}

      {showWhDlg && (
        <WarehouseDialog wh={editingWh} open={showWhDlg} onClose={() => setShowWhDlg(false)}
          onGotoTypes={id => { setShowWhDlg(false); setTypeWhFilter(id); setTab('types') }} />
      )}
      {showTypeDlg && stratWh && (
        <TypeDialog type={editingType} open={showTypeDlg} onClose={() => setShowTypeDlg(false)}
          whName={stratWh.name} whInvMode={stratWh.inventory_mode ?? null} whStrat={stratWhValue}
          cfgRow={editingType ? (cfgRowMap.get(editingType.value) ?? null) : null}
          canManageWh={canManageWarehouse} canManageShared={canEditType} savingCfg={savingWhTypeCfgs}
          onSaveCfg={saveTypeStrategy} />
      )}
      {showZoneDlg && (
        <ZoneDialog zone={editingZone} warehouseId={effectiveWhId} warehouses={zoneAccessWh} warehouseTypes={scopedWhTypes} open={showZoneDlg} onClose={() => setShowZoneDlg(false)} />
      )}
      {showShiftDlg && (
        <MetaDialog kind="shift" row={editShift} open={showShiftDlg} onClose={() => setShowShiftDlg(false)} />
      )}
      {showQADlg && (
        <MetaDialog kind="qa" row={editQA} open={showQADlg} onClose={() => setShowQADlg(false)} />
      )}
     </div>
    </div>
  )
}

// ─── Tab Máy theo Kho (user 13/08; đồng bộ khuôn tab KHU VỰC theo yêu cầu cùng ngày) ──
// Máy THUỘC Kho — mỗi kho danh mục riêng. Kho có máy → Sổ đóng gói (mở/sửa trang) + Sinh tem
// (theo NMSX) PHẢI chọn trong danh mục (BE 422 MACHINE_INVALID); kho chưa khai → điền tự do.
function MachineTab({ canManage, warehouses }: { canManage: boolean; warehouses: { id: string; name: string; code?: string }[] }) {
  const [whId, setWhId] = useState(() => useGlobalScopeStore.getState().warehouseId)
  const [search, setSearch] = useState('')
  const { data: machines = [], isLoading } = useMachines(whId || undefined)
  const { mutate: deleteM, isPending: deleting } = useDeleteMachine()
  const [showDlg, setShowDlg] = useState(false)
  const [editing, setEditing] = useState<WarehouseMachine | null>(null)
  const whName = new Map(warehouses.map(w => [w.id, w.name]))
  const term = search.trim().toLowerCase()
  const filtered = term
    ? machines.filter(m => m.code.toLowerCase().includes(term) || (m.note ?? '').toLowerCase().includes(term))
    : machines

  async function handleDelete(m: WarehouseMachine) {
    if (await confirmDialog({ title: `Xóa máy "${m.code}" (${whName.get(m.warehouse_id) ?? ''})?`, danger: true }) === null) return
    deleteM(m.id, { onError: e => toast({ variant: 'destructive', title: 'Không xóa được máy', description: apiMsg(e) }) })
  }

  return (
    <>
      <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
        <ScopeLead of="wms.machines" />
        <SingleSelect
          options={warehouses.map(w => ({ value: w.id, label: w.name, sub: w.code }))}
          value={whId} onChange={setWhId}
          placeholder="Tất cả kho" searchPlaceholder="Tìm kho…"
          triggerClassName="h-8 w-44 text-xs shrink-0"
        />
        <SearchInput value={search} onChange={setSearch} placeholder="Tìm tên máy, ghi chú…" className="flex-1 min-w-[140px]" />
        {canManage && (
          <ActionCluster className="ml-auto shrink-0" items={[{
            key: 'add', icon: Plus, label: 'Thêm máy', tip: 'Thêm máy vào danh mục của 1 kho',
            primary: true, variant: 'default',
            onClick: () => { setEditing(null); setShowDlg(true) },
          } satisfies ActionItem]} />
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {isLoading ? (
          <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div>
        ) : machines.length === 0 ? (
          <div className="p-12 text-center text-slate-400 space-y-2">
            <Cog className="h-10 w-10 mx-auto opacity-30" />
            <p className="text-sm">{whId ? 'Kho này chưa khai máy — Sổ đóng gói / Sinh tem đang cho điền máy tự do' : 'Chưa có máy nào'}</p>
            {canManage && <p className="text-xs">Nhấn "Thêm máy" để khai máy đầu tiên — kho có danh mục máy thì các form PHẢI chọn trong danh mục</p>}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-slate-400 text-sm">Không có máy khớp tìm kiếm</div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Kho</TableHead>
                <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Tên máy</TableHead>
                <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Ghi chú</TableHead>
                <TableHead className="px-2 py-1.5 text-[10px] whitespace-nowrap">Trạng thái</TableHead>
                {canManage && <TableHead className="px-2 py-1.5 w-16" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(m => (
                <TableRow key={m.id} className={!m.is_active ? 'opacity-50' : 'hover:bg-slate-50'}>
                  <TableCell className="px-2 py-1 text-[10px] text-slate-600 whitespace-nowrap">{whName.get(m.warehouse_id) ?? m.warehouse_id}</TableCell>
                  <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-800 whitespace-nowrap">{m.code}</TableCell>
                  <TableCell className="px-2 py-1 text-[10px] text-slate-500 whitespace-nowrap">{m.note || <span className="text-slate-300">—</span>}</TableCell>
                  <TableCell className="px-2 py-1 whitespace-nowrap">
                    <StatusBadge tone={m.is_active ? 'green' : 'slate'}>
                      {m.is_active ? 'Hoạt động' : 'Tạm dừng'}
                    </StatusBadge>
                  </TableCell>
                  {canManage && (
                    <TableCell className="px-2 py-1 whitespace-nowrap">
                      <div className="flex justify-end gap-0.5">
                        <button className="text-slate-400 hover:text-blue-500 p-1 transition-colors" title="Sửa"
                          onClick={e => { e.stopPropagation(); setEditing(m); setShowDlg(true) }}>
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button className="text-slate-400 hover:text-red-500 p-1 transition-colors" title="Xóa" disabled={deleting}
                          onClick={e => { e.stopPropagation(); handleDelete(m) }}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <div className="border-t px-3 py-1 text-[10px] text-slate-500 shrink-0">
        1–{filtered.length} / {machines.length} máy{whId ? ` · ${whName.get(whId) ?? ''}` : ''} — kho có danh mục máy thì Sổ đóng gói + Sinh tem phải chọn trong danh mục; kho chưa khai thì điền tự do
      </div>
      {showDlg && (
        <MachineDialog machine={editing} warehouseId={whId} warehouses={warehouses} open={showDlg} onClose={() => setShowDlg(false)} />
      )}
    </>
  )
}

// Form Thêm/Sửa máy — FormSheet như ZoneDialog (user 13/08 "Thêm máy mở ra form, đồng bộ như Khu vực")
function MachineDialog({ machine, warehouseId, warehouses, open, onClose }: {
  machine: WarehouseMachine | null; warehouseId: string
  warehouses: { id: string; name: string; code?: string }[]; open: boolean; onClose: () => void
}) {
  const isEdit = !!machine
  const [selectedWhId, setSelectedWhId] = useState(machine?.warehouse_id ?? warehouseId)
  const [code, setCode] = useState(machine?.code ?? '')
  const [note, setNote] = useState(machine?.note ?? '')
  const [isActive, setIsActive] = useState(machine?.is_active ?? true)
  const [err, setErr] = useState('')
  const { mutate: create, isPending: creating } = useCreateMachine()
  const { mutate: update, isPending: updating } = useUpdateMachine()
  const isPending = creating || updating

  function handleSubmit() {
    setErr('')
    if (!isEdit && !selectedWhId) { setErr('Chọn kho là bắt buộc'); return }
    if (!code.trim()) { setErr('Tên máy là bắt buộc'); return }
    if (isEdit) {
      update({ id: machine.id, code: code.trim(), note: note.trim(), is_active: isActive },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
    } else {
      create({ warehouse_id: selectedWhId, code: code.trim(), note: note.trim() || undefined },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
    }
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? 'Sửa máy' : 'Thêm máy'} size="sm" footer={<>
        <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
        <Button size="sm" onClick={handleSubmit} disabled={isPending || !code.trim() || (!isEdit && !selectedWhId)}>
          {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
        </Button>
      </>}>
      <div className="space-y-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}

        {/* Kho — khóa khi sửa (máy thuộc kho, đổi kho = xóa rồi thêm ở kho kia) */}
        {isEdit ? (
          <div className="space-y-1">
            <Label className="text-xs">Kho</Label>
            <p className="text-sm font-medium text-slate-700">{warehouses.find(w => w.id === machine.warehouse_id)?.name ?? '—'}</p>
          </div>
        ) : (
          <div className="space-y-1">
            <Label className="text-xs">Kho <span className="text-red-500">*</span></Label>
            <Select value={selectedWhId || '__none__'} onValueChange={v => setSelectedWhId(v === '__none__' ? '' : v)}>
              <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Chọn kho" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">— Chọn kho</SelectItem>
                {warehouses.map(w => (
                  <SelectItem key={w.id} value={w.id}>{w.name}{w.code ? ` (${w.code})` : ''}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="space-y-1">
          <Label className="text-xs">Tên máy <span className="text-red-500">*</span></Label>
          <Input value={code} onChange={e => setCode(e.target.value.toUpperCase().replace(/\s+/g, ''))} placeholder="VD: A, M1" maxLength={10} />
          <p className="text-[10px] text-slate-400">In trên tem pallet (đoạn Máy) — tự viết HOA, tối đa 10 ký tự, không trùng trong cùng kho</p>
        </div>

        <div className="space-y-1">
          <Label className="text-xs">Ghi chú</Label>
          <Input value={note} onChange={e => setNote(e.target.value)} placeholder="VD: dây chuyền 180ml…" />
        </div>

        {isEdit && (
          <div className="space-y-1">
            <Label className="text-xs">Trạng thái</Label>
            <Select value={isActive ? '1' : '0'} onValueChange={v => setIsActive(v === '1')}>
              <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="1">Hoạt động</SelectItem>
                <SelectItem value="0">Tạm dừng (khỏi hiện trong danh sách chọn — trang sổ cũ giữ nguyên)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
    </FormSheet>
  )
}
