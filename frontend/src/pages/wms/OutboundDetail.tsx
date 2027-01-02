import { fmtPct } from '@/utils/productivity'
import { useState, useEffect, useMemo, useRef, Fragment } from 'react'
import { createPortal } from 'react-dom'
import { useParams, useNavigate, Link } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { format, parseISO } from 'date-fns'
import { vi } from 'date-fns/locale'
import { formatDate, formatDateTime, formatSince, formatTimestampTime, normalizeLicensePlate } from '@/utils/formatters'
import { isQaHeld } from '@/utils/qaHold'
import { backTarget } from '@/lib/returnTo'
import { isQtyLike } from '@/utils/inventoryMode'
import { isInSiteTrip, type InSiteWh } from '@/utils/inSiteTrip'
import { qtyLabel, qtyEntryText, qtyUnitLabel, qtySplit, hasEntry, qtyMainUnits, qtyTotalsByUnit, qtyTotalsText, qtyTotalsPairText, qtyTotalsProgress, type MatUnits } from '@/utils/qtyUnits'
import { QtyPackHintLine } from '@/components/shared/QtyText'
import { QtyInput } from '@/components/shared/QtyInput'
import { ArrowLeft, CheckCircle2, AlertTriangle, Truck, Package, ClipboardList, Play, Pause, ChevronRight, ChevronDown, Bookmark, X, RotateCcw, Pencil, Search, PenSquare, Trash2, Printer, Boxes, Info, Scale, DoorOpen, ListChecks, CalendarClock } from 'lucide-react'
import { ScanIcon } from '@/components/shared/ScanIcon'
import { Button }  from '@/components/ui/button'
import { Input }   from '@/components/ui/input'
import { Label }   from '@/components/ui/label'
import { Card }    from '@/components/ui/card'
import { toast }   from '@/components/ui/use-toast'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { tripInert } from '@/utils/outboundInert'
import { TripHistoryDialog } from '@/components/shared/TripHistoryDialog'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { PinnedTabsBar, PinnedTab } from '@/components/shared/PinnedTabs'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { usePopoverAnchor } from '@/components/shared/usePopoverAnchor'
import { SetDateRuleSheet, dateRuleLabel, dateRuleCols, type DateRuleTarget } from '@/components/wms/SetDateRuleSheet'
import type { DateRule } from '@/types'
import {
  useGDO, useAssignGDO, useStartGDO, useWarehouseEmployees, usePatchGDO, useWarehouses,
  useUnassignGDO, useUnstartGDO, useUncompleteGDO, usePushTransfer, useUpdateTransport, useWarehouseDocks, useDirectedBoard, useReplanGdo,
  useWaiveWeighGDO, useUnwaiveWeighGDO, useWaiveGateGDO, useUnwaiveGateGDO,
  useItemInventory, useManualItemStock, useDeleteGDO, useManualCompleteItem, type ItemInventoryEntry,
  useActiveGateRegistrations, useGDOs, useOutboundShortages, useQuickExportExistingGDO,
  useGdoPickSuggestions, usePctBands, useWeighWarnPct,
} from '@/api/hooks'
import { pctDateCls } from '@/utils/pctDateBands'
import { scanRotationOf } from '@/utils/rotation'
import { ShortageBadge } from '@/components/shared/ShortageBadge'
import { GdoScanSheet } from '@/components/wms/GdoScanSheet'
import { useWedgeScanner } from '@/hooks/useWedgeScanner'
import { unlockAudio } from '@/utils/audio'
import { EditGDOModal, gdoKey } from './Outbound'
import { printDeliveryNote } from './printDeliveryNote'
import { statusText } from '@/lib/rowStatus'
import { OutboundStatusBadge } from '@/lib/statusMaps'
import { PalletDetailDialog } from '@/components/shared/PalletDetailDialog'
import { LoadPlan3DDialog } from '@/components/wms/LoadPlan3DDialog'
import { useAuthStore } from '@/stores/authStore'
import { useActiveVehiclesStore } from '@/stores/activeVehiclesStore'
import { can, type ModulePermissions } from '@/config/permissions'
import type { OutboundItem, OutboundDelivery, GDO, DockStatus } from '@/types'
import { TripFlow } from '@/components/tms/TripFlow'

// ─── Cửa xuất có sức chứa xe (09/09) ───────────────────────────
// Dòng phụ của một cửa trong ô chọn: "1/1 xe · ĐẦY (29S03092B)" — người bấm biết cửa nào còn trống mà không
// phải mở Sơ đồ kho. Cùng biển số đang ở cửa thì KHÔNG tính đầy (một xe bốc nhiều đơn).
function dockOptionOf(d: DockStatus, myPlate: string) {
  const plates = d.vehicles.map(v => v.license_plate).filter((p): p is string => !!p)
  const samePlate = !!myPlate && plates.includes(normalizeLicensePlate(myPlate) ?? '')
  const full = d.capacity != null && d.occupied >= d.capacity && !samePlate
  const who = plates.length ? ` (${d.vehicles.filter(v => v.license_plate).map(v => v.license_plate + (v.dock_assigned_at ? ` từ ${formatSince(v.dock_assigned_at)}` : '')).join(', ')})` : ''
  return { value: d.id, label: d.name, sub: `${d.occupied}/${d.capacity ?? '∞'} xe${full ? ' · ĐẦY' : ''}${who}`, disabled: full }
}

// ─── Progress bar ──────────────────────────────────────────────

// pct (0..1) + label: tiến độ cả chuyến tính theo từng đơn vị (qtyTotalsProgress — 27/11), không cộng thùng với kg
function ProgressBar({ scanned, ordered, compact = false, looseUnconfirmed = 0, pct, label }: { scanned: number; ordered: number; compact?: boolean; looseUnconfirmed?: number; pct?: number; label?: string }) {
  const confirmed    = scanned - looseUnconfirmed
  const confirmedPct = pct != null ? Math.min(100, Math.max(0, pct * 100)) : ordered > 0 ? Math.min(100, (confirmed / ordered) * 100) : 0
  const loosePct     = ordered > 0 ? Math.min(100 - confirmedPct, (looseUnconfirmed / ordered) * 100) : 0
  const totalPct     = confirmedPct + loosePct
  const confirmedCls = totalPct >= 100 && looseUnconfirmed === 0 ? 'bg-green-500'
    : confirmedPct > 0 ? 'bg-amber-500' : ''
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden flex">
        {confirmedPct > 0 && (
          <div className={`h-full transition-all ${confirmedCls}`} style={{ width: `${confirmedPct}%` }} />
        )}
        {loosePct > 0 && (
          <div className="h-full bg-purple-500 transition-all" style={{ width: `${loosePct}%` }} />
        )}
      </div>
      <span className={`${compact ? 'text-xs' : 'text-lg'} tabular-nums font-medium ${totalPct >= 100 && looseUnconfirmed === 0 ? 'text-green-700 font-semibold' : 'text-slate-600'}`}>
        {label ?? `${scanned.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}/${ordered.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}`}
      </span>
    </div>
  )
}

// ─── Bắt đầu dialog ───────────────────────────────────────────

// ─── Tag multi-picker (employee dropdown + removable tags) ───

type EmpOption = {
  id: string; name: string; employee_code?: string; job_title?: string | null
  is_forklift_driver?: boolean
}

// Lái xe nâng = CỜ `JobTitle.is_forklift_driver` do BE trả (18/09) — trước đó so tên chức danh chứa
// "lái xe nâng", vừa là luật chép ở FE vừa hỏng âm thầm khi danh mục đổi tên. Cùng một cờ gác ở
// `validForkliftIds` phía máy chủ, nên ô chọn và cửa ghi không bao giờ nói hai chuyện.
const isForkliftDriver = (e: EmpOption) => e.is_forklift_driver === true

// Dropdown tìm kiếm chung (portal VÀO node Dialog qua usePopoverAnchor) — có ô tìm theo tên / mã NV
function PersonSearchMenu({ options, onPick, placeholder }: {
  options: EmpOption[]
  onPick: (e: EmpOption) => void
  placeholder: string
}) {
  const [open, setOpen]     = useState(false)
  const [search, setSearch] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const anchor = usePopoverAnchor(triggerRef, open)
  const q = search.trim().toLowerCase()
  const filtered = options.filter(e =>
    e.name.toLowerCase().includes(q) || (e.employee_code ?? '').toLowerCase().includes(q))
  const close = () => { setOpen(false); setSearch('') }
  return (
    <div className="relative">
      <button ref={triggerRef} type="button" onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between h-7 text-xs border border-dashed border-input rounded px-2 text-slate-500 hover:bg-slate-50">
        <span>{placeholder}</span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
      </button>
      {open && anchor && createPortal(
        <>
          <div className="fixed inset-0 z-[190] pointer-events-auto" onClick={close} />
          <div className="z-[200] pointer-events-auto min-w-[220px] bg-white border border-slate-200 rounded-lg shadow-lg overflow-hidden" style={anchor.style}>
            <div className="p-2 border-b border-slate-100">
              <input type="text" value={search} onChange={e => setSearch(e.target.value)} autoFocus
                placeholder="Tìm tên / mã NV…"
                className="w-full text-xs border border-slate-200 rounded px-2 py-1 outline-none focus:border-blue-400" />
            </div>
            <div className="max-h-48 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="text-[11px] text-slate-400 text-center py-3">Không tìm thấy</p>
              ) : filtered.map(e => (
                <button key={e.id} type="button" onClick={() => { onPick(e); close() }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-slate-50 text-left">
                  <span className="text-[11px] text-slate-700 flex-1 truncate">{e.name}</span>
                  {e.employee_code && <span className="text-[10px] text-slate-400 font-mono shrink-0">{e.employee_code}</span>}
                </button>
              ))}
            </div>
          </div>
        </>,
        anchor.target,
      )}
    </div>
  )
}

// Picker theo ID (Lái xe nâng — cần forklift_driver_id) — có ô tìm
function TagPicker({
  fixedName, employees, selectedIds, onChange, placeholder = 'Thêm người…', nameOf,
}: {
  fixedName?: string
  employees: EmpOption[]
  selectedIds: string[]
  onChange: (ids: string[]) => void
  placeholder?: string
  // Tra tên cho người ĐANG ĐƯỢC CHỌN mà không còn trong danh sách chọn được — vd người đã đổi chức
  // danh nên không còn là "Lái xe nâng". Thiếu đường tra này thì chip in MÃ THÔ và người sửa không
  // biết mình đang gỡ ai (đúng lớp lỗi "giá trị đã chọn phải LUÔN CÓ NHÃN" trong CLAUDE.md).
  nameOf?: (id: string) => string | undefined
}) {
  const unselected = employees.filter(e => !selectedIds.includes(e.id))
  return (
    <div className="rounded-md border border-input bg-background px-2 py-2 space-y-2">
      <div className="flex flex-wrap gap-1.5 min-h-[22px]">
        {fixedName && (
          <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-medium">{fixedName}</span>
        )}
        {selectedIds.map(id => {
          const emp = employees.find(e => e.id === id)
          const label = emp?.name ?? nameOf?.(id)
          return (
            <span key={id} className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-700"
              title={label ? undefined : 'Người này không còn trong danh sách lái xe nâng của kho'}>
              {label ?? 'Không rõ (ngoài danh sách)'}
              <button type="button" onClick={() => onChange(selectedIds.filter(s => s !== id))}>
                <X className="h-3 w-3 text-slate-400 hover:text-red-500" />
              </button>
            </span>
          )
        })}
      </div>
      {unselected.length > 0 && (
        <PersonSearchMenu options={unselected} placeholder={placeholder} onPick={e => onChange([...selectedIds, e.id])} />
      )}
    </div>
  )
}

// Picker theo TÊN (Người xuất — backend lưu exporter_name dạng chuỗi tên) — có ô tìm, KHÔNG gõ tự do
function NamePicker({
  fixedName, employees, value, onChange, placeholder = 'Thêm người…',
}: {
  fixedName?: string
  employees: EmpOption[]
  value: string[]                       // danh sách TÊN đã chọn (ngoài fixedName)
  onChange: (names: string[]) => void
  placeholder?: string
}) {
  const chosen = new Set([...(fixedName ? [fixedName] : []), ...value])
  const options = employees.filter(e => !chosen.has(e.name))
  return (
    <div className="rounded-md border border-input bg-background px-2 py-2 space-y-2">
      <div className="flex flex-wrap gap-1.5 min-h-[22px]">
        {fixedName && (
          <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-medium">{fixedName}</span>
        )}
        {value.map(nm => (
          <span key={nm} className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
            {nm}
            <button type="button" onClick={() => onChange(value.filter(x => x !== nm))}>
              <X className="h-3 w-3 text-slate-400 hover:text-red-500" />
            </button>
          </span>
        ))}
      </div>
      <PersonSearchMenu options={options} placeholder={placeholder} onPick={e => onChange([...value, e.name])} />
    </div>
  )
}

// ─── Picker chọn CHUYẾN (nút mở dialog thẻ, giống bên Nhập) — dùng chung Start + Sửa thông tin xe ───
type GateRegOpt = { id: string; registration_number: number; license_plate: string | null; company_name_raw?: string | null; warehouse_id?: string | null; vehicle_type?: string | null; status: string; entry_at: string | null; exit_at: string | null; date: string }

function ChuyenPicker({ gates, value, onPick, freePlate, onFreeText, special, onSpecialChange, takenGateIds, outDate, allowFreePlate = true }: {
  gates: GateRegOpt[]                          // chỉ chuyến đã vào cổng (entry_at) — CHƯA lọc theo special
  value: string; onPick: (id: string) => void
  freePlate: string; onFreeText: (plate: string) => void
  special: boolean; onSpecialChange: (v: boolean) => void
  takenGateIds: Set<string>
  outDate: string                             // ngày xuất của đơn — highlight đỏ nếu ngày xe khác ngày này
  // Kho bật rule ĐĂNG KÝ CỔNG (user chốt 01/08): KHÔNG nhập biển tay — "xe vãng lai" chính là "không có
  // đăng ký" (vi phạm rule 1), muốn đi phải được DUYỆT trên chuyến. Tick đặc biệt khi đó chỉ còn 2 nghĩa:
  // chọn lại XE ĐÃ RA + chọn xe BỐC NHIỀU ĐƠN (gate đã gắn chuyến khác).
  allowFreePlate?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [walk, setWalk] = useState('')
  const fmtT = (ts: string | null) => ts ? formatTimestampTime(ts).slice(0, 5) : '—'
  const fmtD = (d: string) => { try { return format(parseISO(d), 'dd/MM/yyyy') } catch { return d } }
  const selected = gates.find(g => g.id === value)
  // Rule (không đổi): mặc định CHỈ xe đang trong cổng (IN) + chưa bị phiếu khác gắn; đặc biệt → cả xe đã ra / đã gắn.
  const base = gates.filter(g => special ? true : (g.status === 'IN' && !takenGateIds.has(g.id)))
  // Giữ chuyến đang gắn trong danh sách dù bị lọc (để không mất link khi sửa)
  const list = selected && !base.some(g => g.id === selected.id) ? [selected, ...base] : base
  const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date) || (b.entry_at ?? '').localeCompare(a.entry_at ?? ''))
  // Lần = lượt thứ mấy của CÙNG (kho · loại xe · ngày · biển số) — cùng một xe vào nhiều lượt thì Lần 1,2,3…
  // Tính trên TẤT CẢ chuyến đã vào (không đổi khi bật/tắt đặc biệt).
  const gateLane = (() => {
    const cnt = new Map<string, number>()
    const m = new Map<string, number>()
    const keyOf = (g: GateRegOpt) => `${g.date}|${g.warehouse_id ?? ''}|${g.vehicle_type ?? ''}|${g.license_plate ?? ''}`
    for (const g of [...gates].sort((a, b) => a.date.localeCompare(b.date) || a.registration_number - b.registration_number)) {
      const c = (cnt.get(keyOf(g)) ?? 0) + 1
      cnt.set(keyOf(g), c)
      m.set(g.id, c)
    }
    return m
  })()
  const freeVal = normalizeLicensePlate(walk)
  const commitFree = () => { if (!freeVal) return; onFreeText(freeVal); setWalk(''); setOpen(false) }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="w-full h-10 flex items-center justify-between px-2 rounded-md border border-input bg-white text-sm hover:bg-slate-50">
        {selected ? (
          <span className="truncate">
            <span className="font-mono font-semibold">{selected.license_plate ?? '—'}</span>
            {selected.company_name_raw && <span className="ml-1.5 text-slate-500 text-xs">{selected.company_name_raw}</span>}
            {gateLane.get(selected.id) && <span className="ml-1.5 text-slate-400 text-xs">· Lần {gateLane.get(selected.id)}</span>}
            {selected.date !== outDate && <span className="ml-1.5 text-red-600 font-semibold text-xs">· {fmtD(selected.date)}</span>}
          </span>
        ) : freePlate ? (
          <span className="truncate"><span className="font-mono font-semibold">{freePlate}</span><span className="ml-1.5 text-amber-600 text-xs">vãng lai</span></span>
        ) : (
          <span className="text-slate-400">Chọn chuyến xe…</span>
        )}
        <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0 ml-1" />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader className="pb-1">
            <div className="flex items-center justify-between gap-2">
              <DialogTitle className="text-sm">Chọn chuyến xe</DialogTitle>
              <div className="flex items-center gap-3">
                <span className="text-[10px] text-slate-400">{sorted.length} xe</span>
                <label className="flex items-center gap-1 text-[10px] text-slate-500 cursor-pointer select-none">
                  <input type="checkbox" checked={special}
                    onChange={e => onSpecialChange(e.target.checked)}
                    className="h-3 w-3 rounded accent-amber-600" />
                  <span>{allowFreePlate ? 'Trường hợp đặc biệt (xe đã ra / bốc nhiều đơn / vãng lai)' : 'Trường hợp đặc biệt (xe đã ra / bốc nhiều đơn)'}</span>
                </label>
              </div>
            </div>
          </DialogHeader>

          {/* Nhập biển số xe vãng lai — chỉ khi đặc biệt VÀ kho không bật rule đăng ký cổng
              (kho bật rule: xe không đăng ký phải được DUYỆT trên chuyến, không có đường nhập tay) */}
          {special && allowFreePlate && (
            <div className="space-y-1">
              <div className="flex gap-1">
                <Input className="h-8 text-xs" placeholder="Nhập biển số xe vãng lai…"
                  value={walk} onChange={e => setWalk(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commitFree() } }} />
                <Button type="button" size="sm" variant="outline" className="h-8 shrink-0" disabled={!freeVal} onClick={commitFree}>Dùng</Button>
              </div>
              {freeVal && <p className="text-[10px] text-amber-600">✎ Dùng biển số vãng lai: «{freeVal}»</p>}
            </div>
          )}
          {special && !allowFreePlate && (
            <p className="text-[10px] text-slate-400">Kho này yêu cầu Đăng ký cổng — xe chưa đăng ký: báo bảo vệ tạo Đăng ký cổng; giao lẻ/xe máy/nhân viên nhận: người có quyền bấm "Bỏ qua cổng/cân" trên chuyến.</p>
          )}

          <div className="space-y-1 max-h-[60vh] overflow-y-auto pr-0.5">
            {(value || freePlate) && (
              <button type="button" className="w-full text-left rounded px-2 py-1 text-[11px] text-red-500 hover:bg-slate-50"
                onClick={() => { onPick(''); onFreeText(''); setOpen(false) }}>✕ Xóa chọn</button>
            )}
            {sorted.length === 0 ? (
              <div className="text-center text-xs text-slate-400 py-4">
                {special ? 'Không có chuyến trong 3 ngày' : 'Không có xe đang trong cổng — tích "Trường hợp đặc biệt" để xem xe đã ra / nhập vãng lai'}
              </div>
            ) : sorted.map(g => {
              const isTaken = takenGateIds.has(g.id) && g.id !== value
              return (
                <button key={g.id} type="button"
                  onClick={() => { onPick(g.id); setOpen(false) }}
                  className={`w-full text-left rounded border px-2 py-1 transition-colors ${
                    g.id === value ? 'border-amber-400 bg-amber-50'
                      : g.status !== 'IN' ? 'border-slate-200 bg-slate-50 hover:border-amber-200'
                        : 'border-slate-200 bg-white hover:border-amber-200 hover:bg-amber-50/40'}`}>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono font-semibold text-[11px] text-slate-800">{g.license_plate ?? '—'}</span>
                    {g.company_name_raw && <span className="text-[10px] text-slate-500 truncate">{g.company_name_raw}</span>}
                    {g.status !== 'IN' && <span className="text-[8px] px-1 py-0.5 rounded bg-slate-200 text-slate-500 shrink-0">đã ra</span>}
                    <span className="ml-auto text-[10px] text-slate-400 shrink-0">Lần {gateLane.get(g.id)} · <span className={g.date !== outDate ? 'text-red-600 font-semibold' : ''}>{fmtD(g.date)}</span> vào {fmtT(g.entry_at)}{g.exit_at ? ` · ra ${fmtT(g.exit_at)}` : ''}</span>
                  </div>
                  {isTaken && <div className="text-[10px] text-amber-600 mt-0.5">⚠ Đã gắn phiếu khác — chỉ dùng nếu bốc thêm đơn cùng chuyến</div>}
                </button>
              )
            })}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ─── Start dialog ─────────────────────────────────────────────

function StartDialog({ open, gdo, onClose, onWaiveGate, onWaiveWeigh }: {
  open: boolean; gdo: GDO; onClose: () => void
  onWaiveGate?: () => void               // có quyền duyệt bỏ qua cổng → mở thẳng hộp xác nhận
  onWaiveWeigh?: () => void
}) {
  const user = useAuthStore(s => s.user)
  const { data: employees = [] } = useWarehouseEmployees(gdo.warehouse_id)
  const { mutate: startGDO, isPending } = useStartGDO()
  const [err, setErr] = useState<string | null>(null)
  // Gate cổng/cân: BE trả 422 GATE_REQUIRED (chưa đăng ký cổng — vãng lai bị khóa ở kho chặt)
  // hoặc WEIGH_REQUIRED (chưa cân bì hôm nay). Miễn trừ DUY NHẤT = nút "Bỏ qua cổng"/"Bỏ qua cân"
  // trên trang chuyến (2 quyền riêng) — KHÔNG còn cờ bypass nào gửi từ dialog này.
  const [errCode, setErrCode] = useState<string | null>(null)
  const gateBlocked = errCode === 'WEIGH_REQUIRED' || errCode === 'GATE_REQUIRED'
  // 2 RULE per kho + 2 VẾT DUYỆT RIÊNG (user chốt 01/08): rule 1 đăng ký cổng (miễn = gate_waived) ·
  // rule 2 cân (miễn = weigh_waived) — duyệt rule nào thóat rule đó, duyệt TRƯỚC trên chuyến,
  // KHÔNG có lựa chọn nào ở dialog này ("bắt đầu và chọn là rủi ro").
  const guidedWh    = gdo.warehouse?.work_mode === 'GUIDED'   // kho Hướng dẫn: lái xe nâng là BẮT BUỘC
  const ruleGate    = gdo.warehouse?.require_gate_on_start === true
  const ruleWeigh   = gdo.warehouse?.require_weigh_on_start === true
  const gateWaived  = !!gdo.gate_waived_at
  const weighWaived = !!gdo.weigh_waived_at
  // Kho bật rule cổng: KHÔNG cho nhập biển tay (xe không đăng ký = vi phạm rule 1, phải được duyệt);
  // chuyến đã duyệt CỔNG → nhập tay lại được (giao lẻ xe máy/NV nhận, biển tùy chọn).
  const allowFreePlate = !ruleGate || gateWaived

  const allItems    = (gdo.delivery_orders ?? []).flatMap(d => d.items)
  const isContainer = allItems.some(i => i.export_type?.toLowerCase().includes('cont'))

  const [licPlate,         setLicPlate]         = useState('')
  const [containerNum,     setContainerNum]     = useState('')
  const [loaderName,       setLoaderName]       = useState('')
  const [exporterNames,    setExporterNames]    = useState<string[]>([])   // người xuất phụ (ngoài user hiện tại), lưu theo TÊN
  const [forklifterIds,    setForklifterIds]    = useState<string[]>([])
  const [gateRegId,        setGateRegId]        = useState('')
  const [special,          setSpecial]          = useState(false)   // mở khóa: xe đã ra / bốc thêm đơn / vãng lai

  // Chuyến trong khuôn viên (cặp kho cha↔kho phụ · kho phụ xuất tiêu hao — 26/11): biển số tùy chọn, miễn cổng / cân / cửa —
  // xe nâng/đẩy tay, BE startGDO cũng nới tương ứng. Kho đích do BE trả (`dest_warehouse` = khách trỏ kho, 28/09).
  const { data: whsForInternal = [], isFetched: whsFetched } = useWarehouses(true)
  const internalPair = isInSiteTrip(whsForInternal as InSiteWh[], gdo.warehouse_id, gdo.dest_warehouse?.id, gdo.shipto_party)

  // ── Chuyến xe ở Đăng ký cổng (OUTBOUND, đã vào) — gắn biển số theo đúng CHUYẾN để báo cáo per-chuyến.
  // Chuyến trong khuôn viên không qua cổng ⇒ không tải (vai kho chế biến thường không có quyền xem Đăng ký cổng — 403 thừa, 26/11).
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const threeDaysAgo = (() => { const d = new Date(today); d.setDate(d.getDate() - 3); return d.toISOString().slice(0, 10) })()
  const { data: gateRegs = [] } = useActiveGateRegistrations(
    gdo.warehouse_id && whsFetched && !internalPair ? { date_from: threeDaysAgo, date_to: today, warehouse_id: gdo.warehouse_id, direction: 'OUTBOUND' } : undefined
  )
  const { data: recentGdos = [] } = useGDOs(
    gdo.warehouse_id ? { warehouse_id: gdo.warehouse_id, date_from: threeDaysAgo, date_to: today } : undefined
  )
  const takenGateIds = new Set<string>()
  for (const g of recentGdos as GDO[]) if (g.gate_registration_id && g.id !== gdo.id) takenGateIds.add(g.gate_registration_id)

  type GateReg = { id: string; registration_number: number; license_plate: string | null; company_name_raw?: string | null; warehouse_id?: string | null; vehicle_type?: string | null; status: string; entry_at: string | null; exit_at: string | null; date: string }
  // Picker tự lọc theo "đặc biệt" — ở đây chỉ truyền các chuyến ĐÃ VÀO cổng (entry_at).
  const gatesWithEntry = (gateRegs as GateReg[]).filter(g => g.entry_at)
  const selectedGate = (gateRegs as GateReg[]).find(g => g.id === gateRegId)
  const effectivePlate = selectedGate?.license_plate ?? licPlate

  // RULE 3 — CỬA XUẤT (09/09): kho có cửa xuất trên Sơ đồ kho ⇒ phải chọn cửa xe đang đậu (BE 422 DOCK_REQUIRED /
  // DOCK_FULL). Cặp nội bộ miễn (hàng đi xe nâng trong khuôn viên). Kho chưa vẽ cửa → ô này không hiện.
  const { data: docks = [] } = useWarehouseDocks(gdo.warehouse_id, open)
  const outDocks = (docks as DockStatus[]).filter(d => d.kind === 'DOCK_OUT')
  const needDock = outDocks.length > 0 && !internalPair
  const [dockId, setDockId] = useState('')

  // Resolved names for submission
  const empMap = new Map((employees as EmpOption[]).map(e => [e.id, e.name]))
  const exporterName = [user?.name, ...exporterNames]
    .filter(Boolean).join(', ')
  const forklifterNames = forklifterIds.map(id => empMap.get(id) ?? id).filter(Boolean).join(', ')

  // NÓI TRƯỚC, đừng để bấm rồi mới biết (user 10/09): bị 422 xong phải ĐÓNG dialog → tìm nút
  // "Bỏ qua cổng"/"Bỏ qua cân" trên trang → MỞ LẠI dialog → điền lại = sáu bước cho một chuyến.
  // Dialog đã biết sẵn kho bật rule nào và chuyến đã duyệt gì, nên nêu ngay lúc mở; người có
  // quyền duyệt thì bấm luôn tại đây. Vẫn KHÔNG có cờ bypass nào gửi kèm lệnh Bắt đầu.
  const preGate  = ruleGate  && !gateWaived  && !gateRegId && !internalPair
  const preWeigh = ruleWeigh && !weighWaived && !internalPair
  const preRules = [preGate ? 'ĐĂNG KÝ CỔNG' : null, preWeigh ? 'CÂN XE' : null].filter(Boolean).join(' + ')

  function handleSubmit() {
    // Chuyến đã được DUYỆT bỏ qua CỔNG: biển số tùy chọn (giao lẻ NV nhận không có xe)
    if (!effectivePlate.trim() && !internalPair && !gateWaived) {
      setErr(allowFreePlate
        ? 'Vui lòng chọn chuyến xe đã vào cổng (hoặc nhập biển số ở Trường hợp đặc biệt)'
        : 'Vui lòng chọn chuyến xe đã vào cổng — kho này yêu cầu xe phải có Đăng ký cổng')
      return
    }
    if (needDock && !dockId) { setErr('Chọn cửa xuất xe đang đậu — kho này có cửa trên Sơ đồ kho'); setErrCode('DOCK_REQUIRED'); return }
    setErr(null); setErrCode(null)
    startGDO(
      {
        id:                   gdo.id,
        license_plate:        effectivePlate.trim() || undefined,
        container_number:     containerNum || undefined,
        exporter_name:        exporterName || undefined,
        loader_name:          loaderName   || undefined,
        // Gửi CẢ DANH SÁCH. Trước 12/09 chỗ này chỉ gửi NGƯỜI ĐẦU TIÊN vào trường số ít, nên ô
        // chọn cho tick nhiều người, tên vẫn hiện đủ trên chuyến (chuỗi `..._names` riêng), mà
        // việc thì chỉ MỘT người nhận — những người kia mở "Việc cần làm" thấy bảng trống và
        // chuông "được giao xe" cũng không tới. Không lỗi nào nổ, chỉ lệch âm thầm.
        forklift_driver_ids:  forklifterIds,
        forklift_driver_names: forklifterNames || undefined,
        gate_registration_id: gateRegId || undefined,
        allow_shared_gate:    special || undefined,
        dock_location_id:     needDock ? dockId : undefined,
      },
      {
        onSuccess: onClose,
        onError: (e) => {
          const errBody = (e as AxiosError<{ error: { message: string; code?: string } }>)?.response?.data?.error
          setErr(errBody?.message ?? 'Lỗi không xác định')
          setErrCode(errBody?.code ?? null)
        },
      }
    )
  }

  return (
    <FormSheet
      open={open}
      onClose={() => onClose()}
      title="Bắt đầu xuất kho"
      size="sm"
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose} disabled={isPending}>Hủy</Button>
        <Button size="sm" onClick={() => handleSubmit()} disabled={isPending}>
          {isPending ? 'Đang lưu…' : 'Bắt đầu'}
        </Button>
      </>}
    >
        <div className="space-y-3">
          {/* Chuyến đã được duyệt bỏ qua rule nào thì báo rule đó (2 vết riêng) */}
          {(gateWaived || weighWaived) && (
            <div className="rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800 space-y-0.5">
              {gateWaived && (
                <p className="flex items-start gap-1.5"><Scale className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>Đã duyệt <b>bỏ qua ĐĂNG KÝ CỔNG</b> bởi {gdo.gate_waived_by ?? '?'}{gdo.gate_waive_reason ? ` (${gdo.gate_waive_reason})` : ''} — biển số tùy chọn (giao lẻ/nhân viên nhận thì để trống).</span></p>
              )}
              {weighWaived && (
                <p className="flex items-start gap-1.5"><Scale className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>Đã duyệt <b>bỏ qua CÂN</b> bởi {gdo.weigh_waived_by ?? '?'}{gdo.weigh_waive_reason ? ` (${gdo.weigh_waive_reason})` : ''}.</span></p>
              )}
            </div>
          )}

          {!gdo.started_at && preRules && (
            <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 space-y-1.5">
              <p className="flex items-start gap-1.5"><AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>Kho yêu cầu <b>{preRules}</b> trước khi Bắt đầu.
                  {preGate  && ' Chọn chuyến xe đã vào cổng ở ô ngay dưới.'}
                  {preWeigh && ' Phiếu cân được tự tìm theo biển số lúc bấm Bắt đầu — xe chưa cân thì bấm sẽ bị chặn.'}
                </span></p>
              {(onWaiveGate && preGate) || (onWaiveWeigh && preWeigh) ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px]">Xe không đáp ứng được (giao lẻ, xe máy, cân hỏng)?</span>
                  {onWaiveGate && preGate && (
                    <Button size="sm" variant="outline" className="h-6 px-2 text-[11px] border-amber-300 text-amber-700"
                      onClick={onWaiveGate}>Duyệt bỏ qua cổng</Button>
                  )}
                  {onWaiveWeigh && preWeigh && (
                    <Button size="sm" variant="outline" className="h-6 px-2 text-[11px] border-amber-300 text-amber-700"
                      onClick={onWaiveWeigh}>Duyệt bỏ qua cân</Button>
                  )}
                </div>
              ) : (
                <p className="text-[11px]">Xe không đáp ứng được thì nhờ người có quyền bấm <b>“Bỏ qua cổng”</b> / <b>“Bỏ qua cân”</b> trên trang chuyến rồi Bắt đầu lại.</p>
              )}
            </div>
          )}

          <div className="space-y-1">
            <Label className="text-xs">Chuyến xe / Biển số {gateWaived || internalPair ? '' : '*'}</Label>
            {internalPair && (
              <p className="text-[11px] text-violet-700" data-testid="insite-plate-note">
                {gdo.shipto_party ? 'Chuyển nội bộ kho cha ↔ kho phụ' : 'Xuất tiêu hao tại kho phụ'} — không cần biển số, không qua cổng / cân / cửa xuất.
              </p>
            )}
            <ChuyenPicker gates={gatesWithEntry} value={gateRegId}
              onPick={id => { setGateRegId(id); if (id) setLicPlate('') }}
              freePlate={licPlate} onFreeText={p => { setLicPlate(p); setGateRegId('') }}
              special={special} onSpecialChange={v => { setSpecial(v); if (!v) setLicPlate('') }}
              takenGateIds={takenGateIds} outDate={gdo.delivery_date}
              allowFreePlate={allowFreePlate} />
          </div>

          {special && !gateRegId && licPlate.trim() && allowFreePlate && !gateWaived && (
            <p className="text-[11px] text-amber-600">⚠ Biển số chưa gắn đăng ký cổng (xe vãng lai / giao đêm).</p>
          )}

          {needDock && (
            <div className="space-y-1">
              <Label className="text-xs">Cửa xuất xe đang đậu <span className="text-red-500">*</span></Label>
              <SingleSelect searchable={outDocks.length > 6} value={dockId} onChange={setDockId} placeholder="Chọn cửa…"
                options={outDocks.map(d => dockOptionOf(d, effectivePlate))} />
              <p className="text-[11px] text-slate-500">Cửa đang đủ xe thì chờ xe đó Hoàn thành chuyến (cùng biển số bốc thêm đơn không tính thêm xe).</p>
            </div>
          )}

          {isContainer && (
            <div className="space-y-1">
              <Label className="text-xs">Số container</Label>
              <Input className="text-lg h-10" placeholder="VD: ABCD1234567"
                value={containerNum} onChange={e => setContainerNum(e.target.value.toUpperCase())} />
            </div>
          )}

          <div className="space-y-1">
            <Label className="text-xs">Người xuất</Label>
            <NamePicker
              fixedName={user?.name}
              employees={employees as EmpOption[]}
              value={exporterNames}
              onChange={setExporterNames}
              placeholder="Thêm người xuất…"
            />
          </div>

          <div className="space-y-1">
            {/* Kho Hướng dẫn thì BE bắt buộc ≥ 1 người (422 FORKLIFT_REQUIRED) — nhãn phải nói TRƯỚC,
                đừng để người ta điền xong, bấm Bắt đầu rồi mới biết còn thiếu (tự vấp 10/09). */}
            <Label className="text-xs">
              Lái xe nâng{guidedWh && <span className="text-red-500"> *</span>}
            </Label>
            <TagPicker
              employees={(employees as EmpOption[]).filter(isForkliftDriver)}
              selectedIds={forklifterIds}
              onChange={setForklifterIds}
              placeholder="Chọn lái xe nâng…"
            />
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Bốc xếp</Label>
            <Input className="text-sm h-9" placeholder="Tên bốc xếp"
              value={loaderName} onChange={e => setLoaderName(e.target.value)} />
          </div>

          {err && (
            <div className="rounded bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">{err}</div>
          )}
          {/* Bị chặn bởi rule cổng/cân: KHÔNG có đường tắt ở đây (chọn-lúc-bắt-đầu là rủi ro) —
              miễn trừ = nút duyệt TỪNG RULE trên chuyến của người có quyền tương ứng */}
          {errCode === 'GATE_REQUIRED' && (
            <p className="text-[11px] text-amber-700">Xe không đăng ký được (giao lẻ/xe máy/nhân viên nhận…): người có quyền bấm <b>"Bỏ qua cổng"</b> trên trang chuyến để duyệt, sau đó bấm Bắt đầu lại.</p>
          )}
          {errCode === 'WEIGH_REQUIRED' && (
            <p className="text-[11px] text-amber-700">Xe không cân được (hỏng cân, không có xe…): người có quyền bấm <b>"Bỏ qua cân"</b> trên trang chuyến để duyệt, sau đó bấm Bắt đầu lại.</p>
          )}
          {errCode === 'DOCK_FULL' && (
            <p className="text-[11px] text-amber-700">Cửa vừa chọn đã đủ xe: chọn cửa khác còn trống, hoặc chờ xe đang bốc ở cửa đó Hoàn thành chuyến.</p>
          )}
        </div>
    </FormSheet>
  )
}

// ─── Edit transport dialog ────────────────────────────────────

function EditTransportDialog({ open, gdo, onClose }: { open: boolean; gdo: GDO; onClose: () => void }) {
  const { data: employees = [] } = useWarehouseEmployees(gdo.warehouse_id)
  const { mutate: updateTransport, isPending } = useUpdateTransport()
  const [err, setErr] = useState<string | null>(null)

  const allItems    = (gdo.delivery_orders ?? []).flatMap(d => d.items)
  const isContainer = allItems.some(i => i.export_type?.toLowerCase().includes('cont'))

  const [licPlate,        setLicPlate]        = useState(gdo.license_plate ?? '')
  const [containerNum,    setContainerNum]    = useState(gdo.container_number ?? '')
  const [exporterNames,   setExporterNames]   = useState<string[]>(
    (gdo.exporter_name ?? '').split(',').map(s => s.trim()).filter(Boolean)
  )
  const [loaderName,      setLoaderName]      = useState(gdo.loader_name ?? '')
  // Mở form phải lấy ĐỦ danh sách đang giao. Bản cũ đọc cột số ít `forklift_driver_id` nên chuyến
  // giao 3 người mở ra chỉ thấy 1 người được tick — người sửa không biết mình đang gỡ ai, và chỉ
  // cần bấm Lưu (dù chỉ sửa biển số) là hai người kia rơi khỏi chuyến.
  const [forklifterIds,   setForklifterIds]   = useState<string[]>(
    gdo.forklift_driver_ids?.length ? gdo.forklift_driver_ids
      : gdo.forklift_driver_id ? [gdo.forklift_driver_id] : []
  )
  const [gateRegId,       setGateRegId]       = useState(gdo.gate_registration_id ?? '')
  const [special,         setSpecial]         = useState(false)   // mặc định CHỈ xe đang trong cổng; muốn xe đã ra/vãng lai phải tự tích
  // Sửa xe cũng CHẤP HÀNH 2 rule như Bắt đầu (BE re-check — không thì start hợp lệ rồi sửa
  // sang biển bất kỳ là lách rule): kho rule cổng → không nhập biển tay; duyệt cổng → biển tùy chọn
  const etRuleGate   = gdo.warehouse?.require_gate_on_start === true
  const etGateWaived = !!gdo.gate_waived_at
  const etAllowFreePlate = !etRuleGate || etGateWaived
  // Chuyến trong khuôn viên: biển số tuỳ chọn, không qua cổng — như lúc Bắt đầu (thiếu thì mở form sửa người bốc xếp cũng bị đòi biển số)
  const { data: etWhs = [], isFetched: etWhsFetched } = useWarehouses(true)
  const etInSite = isInSiteTrip(etWhs as InSiteWh[], gdo.warehouse_id, gdo.dest_warehouse?.id, gdo.shipto_party)

  // ── Chuyến xe ở Đăng ký cổng (giống StartDialog) — đổi link gate theo đúng chuyến
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const threeDaysAgo = (() => { const d = new Date(today); d.setDate(d.getDate() - 3); return d.toISOString().slice(0, 10) })()
  const { data: gateRegs = [] } = useActiveGateRegistrations(
    gdo.warehouse_id && etWhsFetched && !etInSite ? { date_from: threeDaysAgo, date_to: today, warehouse_id: gdo.warehouse_id, direction: 'OUTBOUND' } : undefined
  )
  const { data: recentGdos = [] } = useGDOs(
    gdo.warehouse_id ? { warehouse_id: gdo.warehouse_id, date_from: threeDaysAgo, date_to: today } : undefined
  )
  const takenGateIds = new Set<string>()
  for (const g of recentGdos as GDO[]) if (g.gate_registration_id && g.id !== gdo.id) takenGateIds.add(g.gate_registration_id)

  type GateReg = { id: string; registration_number: number; license_plate: string | null; company_name_raw?: string | null; warehouse_id?: string | null; vehicle_type?: string | null; status: string; entry_at: string | null; exit_at: string | null; date: string }
  // Picker tự lọc theo "đặc biệt" + tự giữ chuyến đang gắn — ở đây chỉ truyền chuyến ĐÃ VÀO cổng.
  const gatesWithEntry = (gateRegs as GateReg[]).filter(g => g.entry_at)
  const selectedGate = (gateRegs as GateReg[]).find(g => g.id === gateRegId)
  const effectivePlate = selectedGate?.license_plate ?? licPlate

  const empMap = new Map((employees as EmpOption[]).map(e => [e.id, e.name]))
  // Tên đã lưu trên chuyến là lưới đỡ cuối: BE ghi `..._names` theo ĐÚNG THỨ TỰ của `..._ids`, nên
  // người đã đổi chức danh (không còn trong danh sách lái xe nâng của kho) vẫn hiện ra tên thật
  // thay vì một chuỗi uuid.
  const storedNames = (() => {
    const ids = gdo.forklift_driver_ids ?? (gdo.forklift_driver_id ? [gdo.forklift_driver_id] : [])
    const names = (gdo.forklift_driver_names ?? '').split(',').map(s => s.trim()).filter(Boolean)
    const m = new Map<string, string>()
    if (ids.length === names.length) ids.forEach((id, i) => m.set(id, names[i]))
    return m
  })()
  const nameOfDriver = (id: string) => empMap.get(id) ?? storedNames.get(id)
  const forklifterNames = forklifterIds.map(id => nameOfDriver(id) ?? id).filter(Boolean).join(', ')

  // Đổi CỬA giữa chuyến (09/09): cùng luật đếm xe như lúc Bắt đầu. 15/12: đi CÙNG lượt lưu thông tin xe — bản cũ đổi cửa trước bằng
  // lời gọi riêng, thông tin xe bị từ chối sau đó thì cửa đã đổi rồi.
  const { data: etDocks = [] } = useWarehouseDocks(gdo.warehouse_id, open)
  const etOutDocks = (etDocks as DockStatus[]).filter(d => d.kind === 'DOCK_OUT')
  const [etDockId, setEtDockId] = useState(gdo.dock_location_id ?? '')

  function handleSubmit() {
    // Chuyến đã duyệt bỏ qua cổng (giao lẻ/xe máy/NV nhận) hoặc trong khuôn viên → biển số TÙY CHỌN như lúc Bắt đầu
    if (!effectivePlate.trim() && !etGateWaived && !etInSite) { setErr('Vui lòng chọn chuyến xe đã vào cổng (hoặc nhập biển số ở Trường hợp đặc biệt)'); return }
    setErr(null)
    updateTransport(
      {
        id:                    gdo.id,
        license_plate:         effectivePlate.trim() || undefined,
        container_number:      containerNum  || undefined,
        exporter_name:         exporterNames.join(', ') || undefined,
        loader_name:           loaderName    || undefined,
        // Gửi mảng KỂ CẢ KHI RỖNG: đó là cách duy nhất nói "tôi gỡ hết người" — BE phân biệt
        // rỗng với không-gửi, và tự chặn 422 nếu kho Hướng dẫn còn việc treo.
        forklift_driver_ids:   forklifterIds,
        forklift_driver_names: forklifterNames  || undefined,
        gate_registration_id:  gateRegId || null,
        allow_shared_gate:     special || undefined,
        dock_location_id:      etDockId && etDockId !== (gdo.dock_location_id ?? '') ? etDockId : undefined,
      },
      {
        onSuccess: onClose,
        onError: (e) => {
          const msg = (e as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
          setErr(msg)
        },
      }
    )
  }

  return (
    <FormSheet
      open={open}
      onClose={() => onClose()}
      title="Sửa thông tin xe"
      size="sm"
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose} disabled={isPending}>Hủy</Button>
        <Button size="sm" onClick={handleSubmit} disabled={isPending}>
          {isPending ? 'Đang lưu…' : 'Lưu'}
        </Button>
      </>}
    >
        <div className="space-y-3">
          <div className="space-y-1">
            <Label className="text-xs">Chuyến xe / Biển số {etInSite ? <span className="text-slate-400">(tùy chọn — chuyến trong khuôn viên)</span>
              : etGateWaived ? <span className="text-slate-400">(tùy chọn — đã duyệt bỏ qua cổng)</span> : '*'}</Label>
            <ChuyenPicker gates={gatesWithEntry} value={gateRegId}
              onPick={id => { setGateRegId(id); if (id) setLicPlate('') }}
              freePlate={licPlate} onFreeText={p => { setLicPlate(p); setGateRegId('') }}
              special={special} onSpecialChange={v => { setSpecial(v); if (!v) setLicPlate('') }}
              takenGateIds={takenGateIds} outDate={gdo.delivery_date}
              allowFreePlate={etAllowFreePlate || etInSite} />
          </div>

          {special && !gateRegId && licPlate.trim() && (
            <p className="text-[11px] text-amber-600">⚠ Biển số chưa gắn đăng ký cổng (xe vãng lai / giao đêm).</p>
          )}

          {(etOutDocks.length > 0 || gdo.dock) && (
            <div className="space-y-1">
              <Label className="text-xs">Cửa xuất xe đang đậu</Label>
              <SingleSelect searchable={etOutDocks.length > 6} value={etDockId} onChange={setEtDockId} placeholder="Chọn cửa…"
                options={etOutDocks.map(d => d.id === (gdo.dock_location_id ?? '') ? { ...dockOptionOf(d, effectivePlate), disabled: false } : dockOptionOf(d, effectivePlate))} />
            </div>
          )}

          {(isContainer || containerNum) && (
            <div className="space-y-1">
              <Label className="text-xs">Số container</Label>
              <Input className="text-lg h-10" placeholder="VD: ABCD1234567"
                value={containerNum} onChange={e => setContainerNum(e.target.value.toUpperCase())} />
            </div>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Người xuất</Label>
            <NamePicker
              employees={employees as EmpOption[]}
              value={exporterNames}
              onChange={setExporterNames}
              placeholder="Chọn người xuất…"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Lái xe nâng</Label>
            <TagPicker
              employees={(employees as EmpOption[]).filter(isForkliftDriver)}
              selectedIds={forklifterIds}
              onChange={setForklifterIds}
              nameOf={nameOfDriver}
              placeholder="Chọn lái xe nâng…"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Bốc xếp</Label>
            <Input className="text-sm h-9" placeholder="Tên bốc xếp"
              value={loaderName} onChange={e => setLoaderName(e.target.value)} />
          </div>
          {err && (
            <div className="rounded bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">{err}</div>
          )}
        </div>
    </FormSheet>
  )
}

// ─── Row color by item status ──────────────────────────────────

function itemTextCls(item: OutboundItem): string {
  if (item.cartons_ordered === 0) return ''
  if (item.cartons_scanned >= item.cartons_ordered) return 'text-blue-700'
  if (item.cartons_scanned > 0) return 'text-amber-700'
  return 'text-slate-700'
}

function itemRowBg(item: OutboundItem): string {
  if (item.status === 'COMPLETED')   return 'bg-blue-50 hover:bg-blue-100'
  if (item.status === 'IN_PROGRESS') return 'bg-amber-50 hover:bg-amber-100'
  return 'hover:bg-slate-50'
}

// ─── Inventory modal per item ──────────────────────────────────

function InventoryModal({ gdoId, itemId, matCode, matName, mat, onClose }: {
  gdoId: string; itemId: string; matCode: string; matName: string; mat?: MatUnits | null; onClose: () => void
}) {
  const { data: inventoryData = [], isLoading } = useItemInventory(gdoId, itemId)
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set())
  const [detailId, setDetailId] = useState<string | null>(null)
  const pctBands = usePctBands()

  const sorted = [...inventoryData].sort((a: ItemInventoryEntry, b: ItemInventoryEntry) => {
    if (a.pct_date === null && b.pct_date === null) return 0
    if (a.pct_date === null) return 1
    if (b.pct_date === null) return -1
    return a.pct_date - b.pct_date
  })

  type AggRow = { key: string; pct_date: number | null; location_code: string | null; is_qa: boolean; cartons: number; entries: ItemInventoryEntry[] }
  const aggRows: AggRow[] = (() => {
    const map = new Map<string, AggRow>()
    for (const e of sorted) {
      const q = isQaHeld(e.qa_status)
      const k = `${e.pct_date ?? 'n'}|${e.location_code ?? ''}|${q}`
      const r = map.get(k)
      if (r) { r.cartons += e.available; r.entries.push(e) }
      else map.set(k, { key: k, pct_date: e.pct_date, location_code: e.location_code, is_qa: q, cartons: e.available, entries: [e] })
    }
    // Hòa %Date → hàng thường trước QA giữ → vị trí ÍT hàng nhất trước (dọn hàng lẻ) → tên vị trí
    return [...map.values()].sort((a, b) => {
      const pa = a.pct_date ?? Infinity, pb = b.pct_date ?? Infinity
      if (pa !== pb) return pa - pb
      if (a.is_qa !== b.is_qa) return a.is_qa ? 1 : -1
      if (a.cartons !== b.cartons) return a.cartons - b.cartons
      return (a.location_code ?? '').localeCompare(b.location_code ?? '')
    })
  })()

  function toggle(key: string) {
    setExpandedKeys(prev => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n })
  }

  return (
    <>
      {detailId && <PalletDetailDialog entryId={detailId} onClose={() => setDetailId(null)} />}
      <Dialog open onOpenChange={v => { if (!v) onClose() }}>
        <DialogContent className="max-w-sm sm:max-w-md p-0">
          <DialogHeader className="px-4 pt-4 pb-2 border-b">
            <DialogTitle className="text-sm font-semibold">
              <span className="font-mono">{matCode}</span> · {matName}
            </DialogTitle>
            <p className="text-xs text-slate-500 mt-0.5">
              Tồn kho theo %Date · lấy thấp trước · {sorted.length} pallet
            </p>
          </DialogHeader>
          <div className="overflow-auto" style={{ maxHeight: '60vh' }}>
            {isLoading ? (
              <div className="p-4 space-y-2">
                {[1,2,3].map(i => <div key={i} className="h-8 bg-slate-100 rounded animate-pulse" />)}
              </div>
            ) : sorted.length === 0 ? (
              <div className="py-10 text-center text-slate-400 text-sm">Không còn tồn kho trong kho này</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-slate-50">
                    <TableHead className="text-[10px] font-medium text-slate-500 px-3 py-1.5">%Date</TableHead>
                    <TableHead className="text-[10px] font-medium text-slate-500 px-3 py-1.5">Vị trí</TableHead>
                    <TableHead className="text-[10px] font-medium text-blue-500 px-3 py-1.5 text-right">Khả dụng</TableHead>
                    <TableHead className="w-6 px-2 py-1.5" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {aggRows.map(row => {
                    const expanded = expandedKeys.has(row.key)
                    return (
                      <Fragment key={row.key}>
                        <TableRow
                          className={`cursor-pointer ${row.is_qa ? 'bg-purple-50 hover:bg-purple-100' : 'hover:bg-slate-50'}`}
                          onClick={() => toggle(row.key)}
                        >
                          <TableCell className="px-3 py-1.5">
                            <div className="flex items-center gap-1.5">
                              {row.pct_date !== null ? (
                                <span className={`text-xs font-bold tabular-nums ${pctDateCls(row.pct_date, pctBands)}`}>{row.pct_date}%</span>
                              ) : <span className="text-[10px] text-slate-400">Chưa có</span>}
                              {row.is_qa && (
                                <span className="text-[10px] font-medium text-purple-700 bg-purple-100 rounded px-1.5 py-0.5">QA giữ</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="px-3 py-1.5">
                            <span className="text-[10px] font-mono text-slate-600">{row.location_code ?? '—'}</span>
                          </TableCell>
                          <TableCell className="px-3 py-1.5 text-right whitespace-nowrap">
                            <span className={`text-[10px] font-semibold tabular-nums ${row.is_qa ? 'text-purple-700' : ''}`}>{qtyEntryText(row.cartons, mat)}</span>
                            <span className="text-[10px] text-slate-400 ml-0.5">{qtyUnitLabel(mat)}</span>
                            <div className="text-[10px] text-slate-400">{row.entries.length} pl</div>
                          </TableCell>
                          <TableCell className="px-2 py-1.5 text-slate-400">
                            {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                          </TableCell>
                        </TableRow>
                        {expanded && row.entries.map(e => (
                          <TableRow key={e.id} className={row.is_qa ? 'bg-purple-50/60' : 'bg-slate-50'}>
                            <TableCell className="px-3 py-1 pl-7" colSpan={2}>
                              <button
                                className="font-mono text-[10px] font-semibold text-blue-600 hover:underline text-left"
                                onClick={ev => { ev.stopPropagation(); setDetailId(e.id) }}
                              >
                                {e.pallet_code}
                              </button>
                            </TableCell>
                            <TableCell className="px-3 py-1 text-right whitespace-nowrap">
                              <span className="text-[10px] font-semibold tabular-nums text-blue-700">{qtyEntryText(e.available, mat)}</span>
                              <span className="text-[10px] text-slate-400 ml-0.5">{qtyUnitLabel(mat)}</span>
                            </TableCell>
                            <TableCell className="px-2 py-1" />
                          </TableRow>
                        ))}
                      </Fragment>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ─── Manual complete dialog ────────────────────────────────────

function ManualCompleteDialog({ gdoId, itemId, matName, mat, initialCartons, onClose }: {
  gdoId: string; itemId: string; matName: string; mat?: MatUnits | null; initialCartons: number; onClose: () => void
}) {
  const [cartons, setCartons] = useState(initialCartons)
  const [prodDate, setProdDate] = useState('')   // kho QTY_DATE: '' = FEFO tự động, khác = chọn đúng NSX
  const [err, setErr] = useState<string | null>(null)
  const { data: stock, isLoading: loadingStock } = useManualItemStock(gdoId, itemId)
  const { mutate: manualComplete, isPending: saving } = useManualCompleteItem()

  const ordered    = stock?.cartons_ordered ?? 0
  // Khả dụng CO GIÃN theo chính đơn này = tồn pool + số item này đã lấy (giảm/gỡ luôn được, kể cả pool đang 0).
  // Kho NONE (và mã không theo dõi pool) không có trần tồn → chỉ chặn theo kế hoạch.
  const scanned    = stock?.cartons_scanned ?? 0
  // Tồn gộp theo NSX (kho QTY_DATE · kho QR bật "Hàng không tem theo NSX" — 26/11): BE trả kết luận `pool_by_date`
  const isQtyDate  = stock?.pool_by_date ?? stock?.inventory_mode === 'QTY_DATE'
  const hasCeiling = stock != null && (stock.has_pool || isQtyLike(stock.inventory_mode) || isQtyDate)
  const datePools  = stock?.date_pools ?? []
  // Chọn NSX cụ thể → trần khả dụng theo pool NSX đó; FEFO → tổng mọi NSX
  const poolRemaining = prodDate
    ? (datePools.find(p => (p.production_date ?? '') === prodDate)?.cartons_remaining ?? 0)
    : (stock?.cartons_remaining ?? 0)
  const elastic    = poolRemaining + scanned
  const overStock  = hasCeiling && cartons > elastic
  const overPlan   = stock != null && cartons > ordered
  const fmtD = (d: string) => d.split('-').reverse().join('/')

  return (
    <Dialog open onOpenChange={v => { if (!v && !saving) onClose() }}>
      <DialogContent className="max-w-xs">
        <DialogHeader><DialogTitle className="text-base">Lưu số lượng</DialogTitle></DialogHeader>
        <div className="space-y-3 py-1">
          <p className="text-sm text-slate-600 font-medium">{matName}</p>

          {/* Stock info */}
          {loadingStock ? (
            <p className="text-xs text-slate-400">Đang tải tồn kho…</p>
          ) : (
            <div className="flex gap-3 bg-slate-50 rounded-lg px-3 py-2">
              <div className="flex-1 text-center">
                <div className="text-[10px] text-slate-500 mb-0.5">Kế hoạch</div>
                <div className="text-base font-bold tabular-nums text-slate-700">{qtyEntryText(ordered, mat)}</div>
                <div className="text-[10px] text-slate-400">{qtyUnitLabel(mat)}</div>
              </div>
              <div className="w-px bg-slate-200" />
              <div className="flex-1 text-center">
                <div className="text-[10px] text-slate-500 mb-0.5">Tồn khả dụng</div>
                <div className={`text-base font-bold tabular-nums ${hasCeiling && elastic === 0 ? 'text-red-600' : 'text-green-600'}`}>{hasCeiling ? qtyEntryText(elastic, mat) : '—'}</div>
                <div className="text-[10px] text-slate-400">{qtyUnitLabel(mat)}</div>
              </div>
            </div>
          )}

          {isQtyDate && (
            <div className="space-y-1">
              <Label className="text-xs">NSX xuất</Label>
              <SingleSelect
                value={prodDate}
                searchable={datePools.length > 6}
                onChange={v => { setProdDate(v); setErr(null) }}
                options={[
                  { value: '', label: 'Tự động FEFO — NSX cũ nhất trước' },
                  ...datePools.map(p => ({
                    value: p.production_date ?? '',
                    label: `${p.production_date ? `NSX ${fmtD(p.production_date)}` : 'Không NSX'} — còn ${qtyLabel(p.cartons_remaining, mat)}`,
                  })),
                ]}
              />
            </div>
          )}

          <div className="space-y-1">
            <Label className="text-xs">Số lượng xuất</Label>
            <QtyInput
              className={`${overPlan ? '[&_input]:border-red-400' : overStock ? '[&_input]:border-amber-400' : ''}`}
              value={cartons}
              mat={mat}
              onChange={b => { setCartons(b); setErr(null) }}
            />
            {overPlan && (
              <p className="text-xs text-red-600">Vượt kế hoạch ({qtyLabel(ordered, mat)})</p>
            )}
            {!overPlan && overStock && (
              <p className="text-xs text-amber-600">Vượt tồn khả dụng ({qtyLabel(elastic, mat)})</p>
            )}
          </div>

          {err && <p className="text-xs text-red-600 bg-red-50 rounded px-2 py-1">{err}</p>}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>Hủy</Button>
          <Button size="sm" disabled={saving || overStock || overPlan}
            onClick={() => manualComplete(
              { gdoId, itemId, cartons, production_date: prodDate || undefined },
              {
                onSuccess: onClose,
                onError: (e) => setErr((e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi khi lưu'),
              }
            )}>
            {saving ? 'Đang lưu…' : 'Lưu'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Items table ───────────────────────────────────────────────

function ItemsTable({ doRecords, gdoId, canScan, hasScanPerm, expandedItemIds, toggleExpand, warehouseId, deliveryDate }: {
  doRecords: OutboundDelivery[]
  gdoId: string
  canScan: boolean
  hasScanPerm: boolean
  expandedItemIds: Set<string>
  toggleExpand: (id: string) => void
  warehouseId?: string | null
  deliveryDate?: string | null
}) {
  const navigate = useNavigate()
  const pctBands = usePctBands()
  // Cảnh báo thiếu tồn theo (kho, ngày giao) — badge cuối cột Mã hàng
  const { data: shortages = [] } = useOutboundShortages(warehouseId, deliveryDate)
  const shortageByMat = new Map(shortages.map(s => [s.material_id, s]))
  // Cột "Vị trí lấy" — top 2 vị trí FEFO trên màn (thủ kho khỏi in giấy; chi tiết vẫn ở kính lúp)
  const { data: pickSug } = useGdoPickSuggestions(gdoId)
  const [inventoryItemId, setInventoryItemId] = useState<string | null>(null)
  const [manualDlg, setManualDlg] = useState<{ itemId: string; matName: string; cartons: number } | null>(null)
  const allItems = doRecords.flatMap(d =>
    d.items.map(i => ({ ...i, delivery_code: d.delivery_code, distributor_name: d.distributor_name }))
  )

  // Group-by NPP: 1 chuyến nhiều NPP → tách khối theo NPP (in đậm + fill màu). 1 NPP → không cần header.
  // 08/10 — chuyến có THỨ TỰ GIAO (điều vận ghi lúc Xác nhận): khối NPP xếp theo điểm giao, đầu khối in "Điểm n" — kho xếp hàng
  // ngược (điểm cuối lên xe trước). Không có thứ tự thì giữ thứ tự cũ.
  const nppGroups = doRecords.map(d => ({
    npp: (d.distributor_name ?? '').trim(),
    delivery_code: d.delivery_code,
    stop_seq: d.stop_seq ?? null,
    items: d.items.map(i => ({ ...i, delivery_code: d.delivery_code, distributor_name: d.distributor_name })),
  })).filter(g => g.items.length > 0)
    .sort((a, b) => (a.stop_seq ?? Infinity) - (b.stop_seq ?? Infinity))
  const showGroups = new Set(nppGroups.map(g => g.npp)).size > 1

  // Determine which optional columns have data
  const hasBoxes         = allItems.some(i => i.boxes_display > 0)
  const hasLoosePicking  = allItems.some(i => i.loose_picking > 0)
  const hasCsResp        = allItems.some(i => i.cs_responsible)
  // 3 cột CUỐI riêng biệt (user 19/07): Batch yêu cầu · %Date yêu cầu · Header text — style đỏ như trang detail mã
  const hasBatchRequired = allItems.some(i => i.batch_required)
  const hasDateRequired  = allItems.some(i => i.date_required != null && i.date_required > 0)
  const hasHeaderText    = allItems.some(i => i.header_text)
  const hasPickSug       = !!pickSug && Object.values(pickSug).some(v => v.length > 0)

  // Cột text dài NỚI RỘNG vừa đủ để chuỗi dài nhất gói trong ≤3 dòng — KHÔNG cắt dữ liệu
  // (user 19/07: tối đa 3 dòng nhưng phải show hết; bảng cuộn ngang nên cột rộng thêm là ổn)
  const maxNameLen   = Math.max(0, ...allItems.map(i => (i.material?.short_name ?? i.material_code_raw ?? '').length))
  const nameMinW     = Math.min(400, Math.max(150, Math.ceil((maxNameLen / 3) * 5.4)))   // ~5.4px/ký tự @10px
  const maxHeaderLen = Math.max(0, ...allItems.map(i => (i.header_text ?? '').length))
  const headerMinW   = Math.min(420, Math.max(180, Math.ceil((maxHeaderLen / 3) * 5)))   // ~5px/ký tự @9px
  // Cột Số DO ra CUỐI + hiện ĐỦ mọi DO trên 1 DÒNG (user 21/07) — rộng theo chuỗi DO dài nhất (mono @10px ~6.4px/ký tự), kéo giãn thêm được; nowrap giữ nguyên chiều cao dòng
  const maxDoLen     = Math.max(0, ...allItems.map(i => (i.delivery_code ?? '').split(',').map(s => s.trim()).filter(Boolean).join(', ').length))
  const doMinW       = Math.min(640, Math.max(110, Math.ceil(maxDoLen * 6.6) + 16))   // +16 padding cell; cap 640 (~9-10 DO), dài hơn thì kéo giãn/hover

  // Bộ cột ĐỘNG theo dữ liệu — chuẩn table-format: table-fixed + kéo giãn + sticky (ResizableTable)
  const cols: RtColDef[] = [
    { id: 'mat',  label: 'Mã hàng', w: 92 },
    { id: 'name', label: 'Tên hàng', w: nameMinW },
    { id: 'qty_c', label: 'Tổng thùng', w: 78, align: 'right' },
    { id: 'qty_b', label: 'Tổng hộp', w: 62, align: 'right' },
    { id: 'kho',  label: 'Kho', w: 46, align: 'center' },
    ...(hasPickSug ? [{ id: 'pick', label: 'Vị trí lấy', w: 175 }] : []),
    ...(hasBoxes ? [{ id: 'boxes', label: 'Hộp (KH)', w: 60, align: 'right' as const }] : []),
    ...(hasLoosePicking ? [{ id: 'loose_c', label: 'Lẻ thùng', w: 60, align: 'right' as const }, { id: 'loose_b', label: 'Lẻ hộp', w: 54, align: 'right' as const }] : []),
    ...(hasCsResp ? [{ id: 'cs', label: 'CS', w: 90 }] : []),
    // HAI CỘT RIÊNG (user chốt 11/09): đã đòi % thì thôi đòi ngày — mỗi dòng điền đúng một cột.
    { id: 'datepct',  label: '% date yêu cầu', w: 110 },
    { id: 'datedays', label: 'Ngày date còn yêu cầu', w: 130 },
    ...(hasBatchRequired ? [{ id: 'batch', label: 'Batch yêu cầu', w: 100 }] : []),
    ...(hasDateRequired ? [{ id: 'datereq', label: '%Date yêu cầu', w: 100 }] : []),
    ...(hasHeaderText ? [{ id: 'header', label: 'Header text', w: headerMinW }] : []),
    { id: 'do',   label: 'Số DO', w: doMinW },
    { id: 'exp',  label: '', w: 30 },
  ]
  const colSig = cols.map(c => c.id).join('.')
  const totalCols = cols.length

  const inventoryItem = inventoryItemId ? allItems.find(i => i.id === inventoryItemId) : null

  return (
    <>
    {inventoryItem && (
      <InventoryModal
        gdoId={gdoId}
        itemId={inventoryItem.id}
        matCode={inventoryItem.material?.material_code ?? inventoryItem.material_code_raw ?? '—'}
        matName={inventoryItem.material?.short_name ?? inventoryItem.material_code_raw ?? '—'}
        mat={inventoryItem.material}
        onClose={() => setInventoryItemId(null)}
      />
    )}
    {manualDlg && (
      <ManualCompleteDialog
        gdoId={gdoId}
        itemId={manualDlg.itemId}
        matName={manualDlg.matName}
        mat={allItems.find(i => i.id === manualDlg.itemId)?.material}
        initialCartons={manualDlg.cartons}
        onClose={() => setManualDlg(null)}
      />
    )}
    <ResizableTable key={colSig} storageKey={`outbound_items_w:${colSig}`} cols={cols}>
        <TableBody>
          {nppGroups.flatMap(g => [
            ...(showGroups ? [(
              <TableRow key={`npp-${g.npp}`} className="bg-sky-100 hover:bg-sky-100 border-t-2 border-sky-300">
                <TableCell colSpan={totalCols} className="px-2 py-1.5">
                  {g.stop_seq != null && <span className="mr-2 rounded bg-sky-700 px-1.5 py-0.5 text-[10px] font-bold text-white">Điểm {g.stop_seq}</span>}
                  <span className="text-[11px] font-bold text-sky-900 uppercase tracking-wide">NPP: {g.npp || '—'}</span>
                  <span className="text-[10px] font-medium text-sky-700 ml-2">
                    {g.items.length} mã hàng · {qtyTotalsText(qtyTotalsByUnit(g.items.map(i => ({ qty: i.cartons_ordered, mat: i.material }))))}
                  </span>
                </TableCell>
              </TableRow>
            )] : []),
            ...g.items.map(item => {
            const textCls = itemTextCls(item)
            const rowBg   = itemRowBg(item)
            const matCode = item.material?.material_code ?? item.material_code_raw ?? '—'
            const matName = item.material?.short_name ?? item.material_code_raw ?? '—'
            const expanded = expandedItemIds.has(item.id)
            const scans = item.scan_entries ?? []
            const looseUnconfirmed = scans
              .filter(s => s.is_loose_picking && !s.loose_confirmed)
              .reduce((sum, s) => sum + s.cartons_scanned, 0)

            // BASE UNIT (4 số): tách Tổng + Nhặt lẻ thành Thùng/Hộp per-mã (mã KG không entry → dồn vào cột thùng)
            // 27/11: mã cân / đong có quy cách (đường 1 bao = 20 kg) ⇒ số chính theo kg như trước, bao là dòng gợi ý (qtyMainUnits)
            const mainMat      = qtyMainUnits(item.material)
            const hasEnt       = hasEntry(mainMat)
            const ordSplit     = qtySplit(item.cartons_ordered, mainMat)
            const scnSplit     = qtySplit(item.cartons_scanned, mainMat)
            const looseDoneSum = scans.filter(s => s.is_loose_picking).reduce((a, s) => a + Number(s.cartons_scanned), 0)
            const looseSplit   = qtySplit(item.loose_picking, mainMat)
            const looseDnSplit  = qtySplit(looseDoneSum, mainMat)
            // Cell "đã/kế hoạch" cho 1 đơn vị (thùng hoặc hộp)
            const dkThung = `${scnSplit.entry}/${ordSplit.entry}`
            const dkHop   = ordSplit.base > 0 || scnSplit.base > 0 ? `${scnSplit.base}/${ordSplit.base}` : null
            const leThung = looseSplit.entry > 0 || looseDnSplit.entry > 0 ? `${looseDnSplit.entry}/${looseSplit.entry}` : null
            const leHop   = looseSplit.base > 0 || looseDnSplit.base > 0 ? `${looseDnSplit.base}/${looseSplit.base}` : null

            // Cột đầu sticky-left cần NỀN ĐẶC theo trạng thái (không dùng hover class)
            const stickyBg = item.status === 'COMPLETED' ? 'bg-blue-50' : item.status === 'IN_PROGRESS' ? 'bg-amber-50' : 'bg-white'
            return (
              <Fragment key={item.id}>
              <TableRow
                className={`cursor-pointer transition-colors ${rowBg}`}
                onClick={() => navigate(`/wms/outbound/${gdoId}/items/${item.id}`)}
              >
                <TableCell className={`px-2 py-1 align-top whitespace-nowrap sticky left-0 z-10 ${stickyBg}`}>
                  <div className={`text-[10px] font-mono font-semibold ${textCls}`}>
                    {matCode}
                    <ShortageBadge s={item.material_id ? shortageByMat.get(item.material_id) : undefined} mat={item.material} />
                  </div>
                </TableCell>
                <TableCell className={`px-2 py-1 align-top`}>
                  {/* Mobile: tên 1 DÒNG (cắt …) để list nhiều dòng như AppSheet — bấm dòng để mở chi tiết đầy đủ. Desktop: xuống dòng bình thường. */}
                  <div className={`text-[10px] font-medium leading-tight truncate sm:whitespace-normal ${textCls}`}>{matName}</div>
                  {(item.scan_entries?.length ?? 0) > 0 && (
                    <div className="hidden sm:block text-[10px] text-slate-400 mt-0.5">{item.scan_entries.length} pallet{looseUnconfirmed > 0 ? ` · ${looseUnconfirmed} lẻ chưa check` : ''}</div>
                  )}
                </TableCell>
                <TableCell className={`px-2 py-1 align-top text-right whitespace-nowrap`}>
                  <div className="flex flex-col items-end gap-0.5">
                    {/* BASE UNIT: Tổng THÙNG (đã/KH) — mã KG không entry giữ số base thập phân */}
                    <span className={`text-[10px] font-semibold tabular-nums ${textCls}`}>{hasEnt ? dkThung : `${qtyEntryText(item.cartons_scanned, mainMat)}/${qtyEntryText(item.cartons_ordered, mainMat)}`}</span>
                    <QtyPackHintLine qty={item.cartons_ordered} mat={item.material} />
                    {(() => {
                      const isManual = item.material?.no_qr_tracking === true
                      // Cả 2 nút đều là "ghi nhận xuất" → cần trạng thái cho phép (canScan) + quyền outbound.scan
                      if (!canScan) return null
                      if (!hasScanPerm) return null
                      if (isManual) {
                        // "Lưu thủ công/Sửa SL": ghi nhận xuất cho hàng không QR (= quét thủ công)
                        return (
                          <button
                            onClick={e => { e.stopPropagation(); setManualDlg({ itemId: item.id, matName: matName, cartons: item.status === 'COMPLETED' ? item.cartons_scanned : item.cartons_ordered }) }}
                            className="flex items-center gap-0.5 text-[10px] font-medium text-green-600 hover:text-green-700 bg-green-50 hover:bg-green-100 rounded px-1.5 py-0.5 transition-colors"
                            title={item.status === 'COMPLETED' ? 'Sửa số lượng' : 'Lưu thủ công'}
                          >
                            <PenSquare className="h-2.5 w-2.5" /> {item.status === 'COMPLETED' ? 'Sửa SL' : 'Lưu thủ công'}
                          </button>
                        )
                      }
                      if (item.status === 'COMPLETED') return null
                      return (
                        <button
                          onClick={e => { e.stopPropagation(); navigate(`/wms/outbound/${gdoId}/items/${item.id}?scan=1`) }}
                          className="flex items-center gap-0.5 text-[10px] font-medium text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 rounded px-1.5 py-0.5 transition-colors"
                          title="Quét pallet"
                        >
                          <ScanIcon className="h-2.5 w-2.5" /> Quét
                        </button>
                      )
                    })()}
                  </div>
                </TableCell>
                <TableCell className={`px-2 py-1 align-top text-right whitespace-nowrap`}>
                  {/* BASE UNIT: Tổng HỘP lẻ (đã/KH) — 0 hoặc mã KG → "—" */}
                  {hasEnt && dkHop
                    ? <span className={`text-[10px] font-semibold tabular-nums ${textCls}`}>{dkHop}</span>
                    : <span className="text-[10px] text-slate-300">—</span>}
                </TableCell>
                <TableCell className="px-1 py-1 align-middle text-center">
                  <button
                    onClick={e => { e.stopPropagation(); setInventoryItemId(item.id) }}
                    className="flex items-center justify-center h-7 w-7 mx-auto rounded text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                    title="Xem tồn kho"
                  >
                    <Search className="h-5 w-5" />
                  </button>
                </TableCell>
                {hasPickSug && (
                  <TableCell
                    className="px-2 py-1 align-top whitespace-nowrap cursor-pointer"
                    title="Vị trí nên lấy (FEFO — %Date thấp trước) · bấm xem đầy đủ tồn kho"
                    onClick={e => { e.stopPropagation(); setInventoryItemId(item.id) }}
                  >
                    {(() => {
                      if (item.status === 'COMPLETED') return <span className="text-[10px] text-slate-300">—</span>
                      // Dòng đã chốt mức %Date có khóa riêng theo ID DÒNG (đã lọc đúng mức);
                      // chưa chốt thì rơi về khóa theo MÃ. Mức thuộc về dòng, không thuộc về mã.
                      const sugs = pickSug?.[item.id] ?? (item.material_id ? pickSug?.[item.material_id] ?? [] : [])
                      if (sugs.length === 0) return <span className="text-[10px] text-slate-300">—</span>
                      return (
                        <div className="leading-tight">
                          {sugs.map((s, si) => (
                            <div key={si} className="text-[10px]">
                              <span className={`font-mono font-semibold ${si === 0 ? 'text-sky-700' : 'text-slate-500'}`}>{s.location_code ?? '—'}</span>
                              {s.pct_date != null && (
                                <span className={`ml-1 font-bold tabular-nums ${pctDateCls(s.pct_date, pctBands)}`}>{s.pct_date}%</span>
                              )}
                              {/* qtyLabel, không "76,438th": bảng Tối ưu tuyến in "76 thùng + 21 hộp" cho cùng pallet — hai màn phải nói một số (C2, 19/09) */}
                              <span className="ml-1 text-slate-400 tabular-nums">{qtyLabel(s.available, qtyMainUnits(item.material))}</span>
                            </div>
                          ))}
                          {/* 08/10 (đóng vai thủ kho): 2 vị trí đầu 220 thùng đứng cạnh nhu cầu 461 thùng bị đọc thành "thiếu hàng" —
                              nói rõ phần còn lại nằm ở vị trí khác (kính lúp cột Kho liệt kê đủ) */}
                          {(() => {
                            const rest = Math.max(0, Number(item.cartons_ordered) - Number(item.cartons_scanned ?? 0)) - sugs.reduce((t, s) => t + Number(s.available ?? 0), 0)
                            return rest > 0 ? <div className="text-[10px] text-slate-500">+ vị trí khác cho {qtyLabel(rest, qtyMainUnits(item.material))} — xem kính lúp cột Kho</div> : null
                          })()}
                        </div>
                      )
                    })()}
                  </TableCell>
                )}
                {hasBoxes && (
                  <TableCell className="px-2 py-1 align-top text-right">
                    {item.boxes_display > 0
                      ? <span className={`text-[10px] tabular-nums ${textCls}`}>{item.boxes_display}</span>
                      : <span className="text-[10px] text-slate-300">—</span>}
                  </TableCell>
                )}
                {hasLoosePicking && (
                  <>
                    {/* BASE UNIT: Nhặt lẻ THÙNG (đã/KH) — mã KG giữ số base */}
                    <TableCell className="px-2 py-1 align-top text-right">
                      {leThung
                        ? <span className={`text-[10px] tabular-nums ${textCls}`}>{leThung}</span>
                        : (item.loose_picking > 0 && !hasEnt
                            ? <span className={`text-[10px] tabular-nums ${textCls}`}>{qtyEntryText(item.loose_picking, mainMat)}</span>
                            : <span className="text-[10px] text-slate-300">—</span>)}
                    </TableCell>
                    {/* BASE UNIT: Nhặt lẻ HỘP lẻ (đã/KH) — 0 → "—" */}
                    <TableCell className="px-2 py-1 align-top text-right">
                      {leHop
                        ? <span className={`text-[10px] tabular-nums ${textCls}`}>{leHop}</span>
                        : <span className="text-[10px] text-slate-300">—</span>}
                    </TableCell>
                  </>
                )}
                {hasCsResp && (
                  <TableCell className="px-2 py-1 align-top">
                    {item.cs_responsible
                      ? <span className="text-[10px] text-slate-600">{item.cs_responsible}</span>
                      : <span className="text-[10px] text-slate-300">—</span>}
                  </TableCell>
                )}
                {/* Quy định date ĐÃ KHAI — cột LUÔN CÓ. Khai xong mà bảng dòng hàng không hiện gì
                    thì người khai không có cách nào biết mình đã làm chưa (user bắt 10/09).
                    Kiểu KHÔNG phải con số (không đòi mốc / chỉ định / chia phần / chưa khai) hiện
                    badge ở cột %; cột ngày để trống. */}
                {(() => {
                  const c = dateRuleCols(item.date_rule, item.date_required)
                  const b = dateRuleLabel(item.date_rule, item.material, item.date_required)
                  const numeric = c.pct != null || c.days != null
                  return <>
                    <TableCell className="px-2 py-1 align-top whitespace-nowrap text-right">
                      {c.pct
                        ? <span className="text-[10px] font-semibold tabular-nums text-sky-700">{c.pct}</span>
                        : c.days ? <span className="text-[10px] text-slate-300">—</span>
                        : <span className={`text-[10px] font-semibold rounded px-1 py-0.5 ${b.cls}`}>{b.text}</span>}
                    </TableCell>
                    <TableCell className="px-2 py-1 align-top whitespace-nowrap text-right">
                      {c.days
                        ? <span className="text-[10px] font-semibold tabular-nums text-teal-700">{c.days}</span>
                        : <span className="text-[10px] text-slate-300">{numeric ? '—' : ''}</span>}
                    </TableCell>
                  </>
                })()}
                {hasBatchRequired && (
                  <TableCell className="px-2 py-1 align-top whitespace-nowrap">
                    {item.batch_required
                      ? <span className="text-[10px] font-semibold text-red-600 bg-red-50 border border-red-200 rounded px-1 py-0.5">{item.batch_required}</span>
                      : <span className="text-[10px] text-slate-300">—</span>}
                  </TableCell>
                )}
                {hasDateRequired && (
                  <TableCell className="px-2 py-1 align-top whitespace-nowrap">
                    {item.date_required != null && item.date_required > 0
                      ? <span className="text-[10px] font-semibold text-red-600 bg-red-50 border border-red-200 rounded px-1 py-0.5">≥ {item.date_required}%</span>
                      : <span className="text-[10px] text-slate-300">—</span>}
                  </TableCell>
                )}
                {hasHeaderText && (
                  <TableCell className="px-2 py-1 align-top whitespace-normal">
                    {item.header_text
                      ? <p className="text-[10px] font-medium text-red-600 leading-snug break-words">{item.header_text}</p>
                      : <span className="text-[10px] text-slate-300">—</span>}
                  </TableCell>
                )}
                <TableCell className="px-2 py-1 align-top whitespace-nowrap">
                  {/* Số DO — cột CUỐI, hiện ĐẦY ĐỦ mọi DO trên 1 dòng (nowrap giữ chiều cao dòng; kéo giãn được) */}
                  {(() => {
                    const codes = (item.delivery_code ?? '').split(',').map(s => s.trim()).filter(Boolean)
                    if (codes.length === 0) return <span className="text-[10px] text-slate-300">—</span>
                    return <span className="text-[10px] text-slate-500 font-mono whitespace-nowrap" title={codes.join(', ')}>{codes.join(', ')}</span>
                  })()}
                </TableCell>
                <TableCell className="px-1 py-1 align-top">
                  {scans.length > 0 && (
                    <button
                      onClick={e => { e.stopPropagation(); toggleExpand(item.id) }}
                      className="p-0.5 rounded text-slate-300 hover:text-slate-600 transition-colors"
                      title={expanded ? 'Thu gọn' : 'Xem pallet đã quét'}
                    >
                      {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    </button>
                  )}
                </TableCell>
              </TableRow>
              {expanded && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={totalCols} className="px-0 py-0 border-b border-slate-100">
                    <div className="ml-3 pl-3 pr-3 py-1.5 border-l-2 border-slate-200">
                      {scans.length === 0 ? (
                        <p className="text-[10px] italic text-slate-400">Chưa có pallet nào được quét</p>
                      ) : (
                        <table className="w-full border-collapse">
                          <thead>
                            <tr>
                              <th className="text-left text-[10px] text-slate-400 font-medium pb-0.5 pr-3">Mã pallet</th>
                              <th className="text-right text-[10px] text-slate-400 font-medium pb-0.5 pr-3">Thùng</th>
                              <th className="text-left text-[10px] text-slate-400 font-medium pb-0.5 pr-3">%Date</th>
                              <th className="text-left text-[10px] text-slate-400 font-medium pb-0.5 pr-3">Date</th>
                              <th className="text-left text-[10px] text-slate-400 font-medium pb-0.5">Date cũ nhất</th>
                            </tr>
                          </thead>
                          <tbody>
                            {scans.map(se => {
                              const { bad: isSubOptimal, bestDate: rotBest } = scanRotationOf(se)
                              const fmtDate = (d: string) => { try { return format(parseISO(d), 'dd-MM-yyyy') } catch { return d } }
                              return (
                                <tr key={se.id}>
                                  <td className="pr-3 py-0.5">
                                    <span className={`font-mono text-[10px] font-semibold ${isSubOptimal ? 'text-red-600' : 'text-slate-400'}`}>
                                      {se.pallet_code}
                                    </span>
                                  </td>
                                  <td className="pr-3 py-0.5 text-right">
                                    <span className="text-[10px] tabular-nums text-slate-400">{qtyLabel(se.cartons_scanned, item.material)}</span>
                                  </td>
                                  <td className="pr-3 py-0.5">
                                    {se.pct_date !== null ? (
                                      <span className={`text-[10px] font-bold tabular-nums ${pctDateCls(se.pct_date, pctBands)}`}>{se.pct_date}%</span>
                                    ) : <span className="text-[10px] text-slate-300">—</span>}
                                  </td>
                                  <td className="pr-3 py-0.5">
                                    <span className="text-[10px] font-mono text-slate-400">{se.production_date ? fmtDate(se.production_date) : '—'}</span>
                                  </td>
                                  <td className="py-0.5">
                                    {rotBest ? (
                                      <span className={`text-[10px] font-mono ${isSubOptimal ? 'text-orange-600 font-semibold' : 'text-slate-300'}`}>
                                        {isSubOptimal ? '⚠ ' : ''}{fmtDate(rotBest)}
                                      </span>
                                    ) : <span className="text-[10px] text-slate-300">—</span>}
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              )}
              </Fragment>
            )
          }),
          ])}
        </TableBody>
    </ResizableTable>
    </>
  )
}

// ─── Pinned vehicle btn — tự validate GDO tồn tại, ẩn và unpin nếu đã bị xóa ──

function PinnedVehicleBtn({ v, isCurrent, onUnpin, onNavigate }: {
  v: { id: string; group_code: string; status: string }
  isCurrent: boolean
  onUnpin: (id: string) => void
  onNavigate: (id: string) => void
}) {
  const { isError, isLoading } = useGDO(isCurrent ? undefined : v.id)
  const isGone = !isCurrent && !isLoading && isError

  useEffect(() => {
    if (isGone) onUnpin(v.id)
  }, [isGone, v.id, onUnpin])

  if (isGone) return null

  // khuôn tab dùng chung với "mẻ đang làm" của Sản xuất (components/shared/PinnedTabs, 18/11)
  return (
    <PinnedTab label={v.group_code} current={isCurrent} onClick={() => onNavigate(v.id)} onClose={() => onUnpin(v.id)}
      dot={v.status === 'IN_PROGRESS' ? 'bg-amber-500'
        : v.status === 'COMPLETED'  ? 'bg-blue-500'
        : v.status === 'PAUSED'     ? 'bg-red-500'
        : 'bg-slate-300'} />
  )
}

// ─── Main page ─────────────────────────────────────────────────

export default function OutboundDetail() {
  const { id }   = useParams<{ id: string }>()
  const navigate = useNavigate()
  const user     = useAuthStore(s => s.user)
  const weighWarnPct = useWeighWarnPct()   // ngưỡng lệch cân đỏ — cùng nguồn tab Cài đặt ngưỡng

  const { data: gdo, isLoading, isError } = useGDO(id)
  // Chuyến xe ở cổng — cho dialog "Xuất luôn" khi kho bật rule cổng (chỉ nạp khi thực sự cần)
  const needGateData = gdo?.warehouse?.require_gate_on_start === true && !gdo?.gate_waived_at && !gdo?.started_at
  const gateWindow = (() => {
    const t = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    const d = new Date(t); d.setDate(d.getDate() - 3)
    return { from: d.toISOString().slice(0, 10), to: t }
  })()
  const { data: gateRegsForQuick = [] } = useActiveGateRegistrations(
    needGateData && gdo?.warehouse_id
      ? { date_from: gateWindow.from, date_to: gateWindow.to, warehouse_id: gdo.warehouse_id, direction: 'OUTBOUND' }
      : undefined
  )
  const { data: recentGdosForQuick = [] } = useGDOs(
    needGateData && gdo?.warehouse_id
      ? { warehouse_id: gdo.warehouse_id, date_from: gateWindow.from, date_to: gateWindow.to }
      : undefined
  )
  const { mutate: assignGDO,    isPending: assigning   } = useAssignGDO()
  const { mutate: patchGDO,     isPending: patching    } = usePatchGDO()
  const { mutate: deleteGDO } = useDeleteGDO()
  const { mutate: unassignGDO,  isPending: unassigning } = useUnassignGDO()
  const { mutate: unstartGDO,   isPending: unstarting  } = useUnstartGDO()
  const { mutate: uncompleteGDO, isPending: uncompleting } = useUncompleteGDO()
  const pushTransfer = usePushTransfer()
  const manualCompleteMulti = useManualCompleteItem()   // "Lưu tất cả theo KH" — bulk hàng không tem
  const { mutate: quickExportExisting, isPending: quickExporting } = useQuickExportExistingGDO()
  const { mutate: waiveWeigh,   isPending: waiving }     = useWaiveWeighGDO()   // duyệt bỏ qua RULE 2 (cân)
  const { mutate: unwaiveWeigh, isPending: unwaiving }   = useUnwaiveWeighGDO()
  const { mutate: waiveGate,    isPending: gWaiving }    = useWaiveGateGDO()    // duyệt bỏ qua RULE 1 (đăng ký cổng)
  const { mutate: unwaiveGate,  isPending: gUnwaiving }  = useUnwaiveGateGDO()
  const [bulkErr, setBulkErr] = useState<string | null>(null)
  const [bulkSaving, setBulkSaving] = useState(false)
  const [showQuickExport, setShowQuickExport] = useState(false)   // dialog "Xuất luôn" (nhập biển số) — kho QTY/NONE
  const [showHistory, setShowHistory] = useState(false)           // hộp thoại "Thông tin" — lịch sử thay đổi chuyến
  const [quickPlate, setQuickPlate] = useState('')
  const [quickErr, setQuickErr] = useState<string | null>(null)
  const [quickErrCode, setQuickErrCode] = useState<string | null>(null)   // WEIGH_REQUIRED / GATE_REQUIRED → hiện hướng dẫn nhờ duyệt trên chuyến
  const [quickGateId, setQuickGateId] = useState('')       // kho bật rule cổng: chọn chuyến xe ngay trong dialog Xuất luôn
  const [quickSpecial, setQuickSpecial] = useState(false)
  const { vehicles, pin, unpin, isPinned, update } = useActiveVehiclesStore()
  const pinned = isPinned(id ?? '')

  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const canManagePause = can(perms, 'outbound', 'edit')  // Tạm dừng/Tiếp tục = patchGDO → route đòi outbound.edit

  const [showStart,         setShowStart]         = useState(false)
  const [showOrderScan,     setShowOrderScan]     = useState(false)   // quét QR cấp ĐƠN — tự nhận mã hàng từ tem
  const [pdaScan,           setPdaScan]           = useState<string | null>(null)   // tem bắn bằng cò súng NGAY TẠI TRANG → mở màn quét chế độ súng (không camera)
  const [showLoadPlan,      setShowLoadPlan]      = useState(false)   // sơ đồ xếp xe 3D
  const [showEditTransport, setShowEditTransport] = useState(false)
  const [showDateRule, setShowDateRule] = useState(false)
  // Mobile: thu gọn phần header chi tiết (info/audit/tổng) để list nhiều dòng như AppSheet; chevron bung ra. Desktop luôn hiện.
  const [showEditGDO,       setShowEditGDO]       = useState(false)
  const [undoErr,           setUndoErr]           = useState<string | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string; message: string; onConfirm: () => void
  } | null>(null)
  const [expandedItemIds, setExpandedItemIds] = useState<Set<string>>(new Set())

  function toggleExpandItem(itemId: string) {
    setExpandedItemIds(prev => { const n = new Set(prev); n.has(itemId) ? n.delete(itemId) : n.add(itemId); return n })
  }

  // PDA (user 19/07): bóp cò NGAY TẠI TRANG (chưa mở màn quét) → tự mở màn quét chế độ SÚNG
  // (không bật camera) và xử lý luôn tem vừa bắn. Điều kiện = đúng điều kiện nút Quét QR.
  // ⚠️ Form đang mở phải TẮT HẲN máy đọc (enabled=false), KHÔNG chỉ bỏ qua mã trong callback:
  // máy đọc bắt chuỗi ký tự nhanh/IME ở MỌI ô nhập rồi TRẢ LẠI giá trị cũ — bàn phím điện thoại
  // chèn cả cụm ký tự nên gõ biển số vãng lai trong form Bắt đầu bị xóa trắng (user báo 25/08).
  const wedgeFormOpen = showStart || showEditGDO || showEditTransport || showQuickExport || showLoadPlan || !!pendingConfirm
  useWedgeScanner(code => {
    if (!gdo || showOrderScan) return
    if (!gdo.started_at || gdo.status === 'PAUSED' || gdo.status === 'COMPLETED') return
    if (!can(user?.module_permissions as ModulePermissions | null ?? null, 'outbound', 'scan')) return
    const anyScannable = (gdo.delivery_orders ?? []).some(d => d.items.some(i =>
      i.material?.no_qr_tracking !== true && i.status !== 'COMPLETED' && i.cartons_scanned < i.cartons_ordered))
    if (!anyScannable) return
    unlockAudio()
    setPdaScan(code)
    setShowOrderScan(true)
  }, !wedgeFormOpen)

  function doUndo(mutateFn: (id: string, opts: { onError: (e: unknown) => void }) => void) {
    setUndoErr(null)
    mutateFn(id!, {
      onError: (e) => {
        const msg = (e as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
        setUndoErr(msg)
      },
    })
  }

  function handleDelete() {
    if (!gdo) return
    setPendingConfirm({
      title: 'Xóa đơn',
      message: `Xóa đơn "${gdo.group_code}"? Hành động này không thể hoàn tác.`,
      onConfirm: () => deleteGDO(gdo.id, {
        onSuccess: () => navigate('/wms/outbound'),
        onError: (err) => {
          const msg = (err as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? 'Lỗi xóa đơn'
          toast({ variant: 'destructive', title: 'Không xóa được đơn', description: msg })
        },
      }),
    })
  }

  useEffect(() => {
    if (gdo) update(gdo.id, gdo.status)
  }, [gdo?.status, gdo?.id])

  // Auto-redirect khi đơn không còn tồn tại (bị xóa, API trả 404)
  useEffect(() => {
    if (!isLoading && (isError || !gdo)) {
      if (id) unpin(id)
      navigate('/wms/outbound', { replace: true })
    }
  }, [isLoading, isError, gdo, navigate, id, unpin])

  // ⚠ MỌI HOOK PHẢI NẰM TRÊN LỆNH RETURN SỚM NÀY. Hai hook dưới đây từng đứng dưới (đợt 1c) —
  // lần render đầu chuyến chưa về nên hàm thóat ở đây, lần sau chạy tiếp và gọi THÊM hook ⇒ React
  // "Rendered more hooks than during the previous render" ⇒ TOÀN BỘ trang chuyến trắng, tsc không
  // bắt được vì đây là luật lúc chạy, không phải luật kiểu.
  //
  // Dòng việc KẾ TIẾP của chuyến (kho Hướng dẫn) — chỉ gọi khi chuyến thật sự có việc
  const { data: scanBoard } = useDirectedBoard(gdo?.warehouse_id, 'SCAN', {
    gdoId: gdo?.id ?? null, enabled: !!gdo?.started_at && (gdo?.tasks_summary?.total ?? 0) > 0,
  })
  // Sắp lại kế hoạch lấy hàng — CỬA PHỤC HỒI duy nhất khi chuyến đang xuất mà không có việc nào
  const replan = useReplanGdo()
  // Dòng hàng của chuyến để CHỐT %DATE — mở thẳng từ đây vì đó là chỗ thủ kho đang đứng
  const dateTargets: DateRuleTarget[] = useMemo(() => (gdo?.delivery_orders ?? []).flatMap(d =>
    (d.items ?? [])
      .filter(i => Number(i.cartons_ordered ?? 0) > Number(i.cartons_scanned ?? 0))
      .map(i => ({
        item_id: i.id,
        material_id: i.material_id ?? null,
        material_code: i.material_code_raw ?? null,
        material_name: i.material?.short_name ?? null,
        trip_label: d.delivery_code ?? null,
        remaining: Number(i.cartons_ordered ?? 0) - Number(i.cartons_scanned ?? 0),
        units: i.material ?? null,     // để màn chốt hiện Thùng + lẻ, không đổ số base thô
        note: i.header_text ?? null,
        // Mức kế thừa từ VL06O đã được bộ sinh việc dùng ⇒ dialog phải mở ra với đúng mức đó
        current: (i.date_rule as DateRule | null)
          ?? (Number(i.date_required) > 0 ? ({ kind: 'MIN_PCT', value: Number(i.date_required) } as DateRule) : null),
      }))), [gdo])

  if (isLoading || !gdo) {
    return (
      <div className="p-4 space-y-3">
        {[1, 2, 3].map(i => <div key={i} className="h-16 rounded-xl bg-slate-100 animate-pulse" />)}
      </div>
    )
  }

  const allDOs    = gdo.delivery_orders ?? []
  const allItems  = allDOs.flatMap(d => d.items)
  // HEADER TEXT: gom ghi chú riêng biệt của mọi dòng hàng → hiện nổi bật (đỏ) ở header chuyến.
  const headerTexts = [...new Set(allItems.map(i => i.header_text?.trim()).filter(Boolean))] as string[]
  const countable = allItems.filter(i => !i.material?.no_qr_tracking)
  const totalOrdered = countable.reduce((s, i) => s + i.cartons_ordered, 0)
  const totalScanned = countable.reduce((s, i) => s + i.cartons_scanned, 0)
  // Hiển thị Kế hoạch/Đã xuất tính CẢ hàng no_qr (khớp Tổng thùng ở list); countable chỉ dùng cho canComplete.
  // BASE UNIT: quy đổi THÙNG per-mã trước khi cộng cross-mã (tổng hiển thị = thùng quy đổi).
  // 27/11 (user chốt): ô tổng cộng theo TỪNG đơn vị chính — "4/10 thùng · 400/1.000 kg", không cộng thùng với kg; tiến độ = trung
  // bình % của từng đơn vị (chuyến chỉ có thùng thì như cũ)
  const orderedByUnit = qtyTotalsByUnit(allItems.map(i => ({ qty: i.cartons_ordered, mat: i.material })))
  const scannedByUnit = qtyTotalsByUnit(allItems.map(i => ({ qty: i.cartons_scanned, mat: i.material })))
  const scannedOnPlan = orderedByUnit.map(x => ({ unit: x.unit, qty: scannedByUnit.find(y => y.unit === x.unit)?.qty ?? 0 }))
  const tripProgress  = qtyTotalsProgress(scannedByUnit, orderedByUnit)
  const tripPairText  = qtyTotalsPairText(scannedByUnit, orderedByUnit)
  // thanh tiến độ: một đơn vị ⇒ "đã/kế hoạch" như cũ; nhiều đơn vị ⇒ %
  const tripBarText   = orderedByUnit.length > 1
    ? `${Math.round(tripProgress * 100)}%`
    : `${(scannedOnPlan[0]?.qty ?? 0).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}/${(orderedByUnit[0]?.qty ?? 0).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}`
  const manualItems  = allItems.filter(i => i.material?.no_qr_tracking === true)
  const allManualDone = manualItems.every(i => i.status === 'COMPLETED')
  const scanComplete  = countable.length === 0 || (totalOrdered > 0 && totalScanned >= totalOrdered)
  const canComplete   = allItems.length > 0 && scanComplete && allManualDone

  const npp = [...new Set(allDOs.map(d => d.distributor_name).filter(Boolean))].join(', ')

  // Workflow state
  // Kho QTY/NONE: không bắt buộc Phân công trước — BE tự gán người bấm Bắt đầu (kho QR giữ nghi thức)
  const whInvMode = gdo.warehouse?.inventory_mode ?? null
  const canStart       = (!!gdo.assigned_at || (whInvMode !== null && whInvMode !== 'QR')) && !gdo.started_at && can(perms, 'outbound', 'start')
  // Chặn xuất sớm (user chốt 02/08): đơn Ngày xuất TƯƠNG LAI → hôm nay chưa Bắt đầu/Xuất luôn được
  // (BE cũng chặn 422 FUTURE_DATE — đây chỉ là lớp UX cho biết sớm lý do)
  const isFutureTrip = !!gdo.delivery_date &&
    String(gdo.delivery_date).slice(0, 10) > new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const futureTip = `Đơn Ngày xuất ${formatDate(gdo.delivery_date)} (tương lai) — hôm nay chưa được xuất. Cần đi sớm: đổi Ngày xuất về hôm nay ở nguồn.`
  // Chuyến bất động (chờ dữ liệu SAP / kế hoạch đã bỏ): BE chặn 422 TRIP_INERT — đây là lớp UX
  // (mờ + khóa nút + nói rõ lý do) để không ai bấm rồi mới biết.
  const inertReason = tripInert(gdo)
  const blockAct = isFutureTrip || !!inertReason
  const actTip = (normal: string) => inertReason ?? (isFutureTrip ? futureTip : normal)
  // "Xuất luôn" (1 bước) cho kho QTY/NONE: bỏ nghi thức Giao/Bắt đầu — nhập biển số là post + trừ tồn luôn.
  // PAUSED vẫn cho (= ngầm Tiếp tục + chốt) — khớp form Sửa "Lưu & Xuất luôn" trên đơn tạm dừng.
  const isQtyOrNone = isQtyLike(whInvMode) || whInvMode === 'NONE'
  const canQuickExportHere = isQtyOrNone && gdo.status !== 'COMPLETED' && gdo.status !== 'CANCELLED' && can(perms, 'outbound', 'quick_export')
  // Kho bật RULE CỔNG + chuyến chưa duyệt bỏ qua cổng + chưa Bắt đầu → dialog "Xuất luôn" phải cho
  // CHỌN chuyến xe (không thì chuyến PENDING không có đường nào gắn Đăng ký cổng ⇒ kẹt vĩnh viễn).
  const quickNeedGate = gdo.warehouse?.require_gate_on_start === true && !gdo.gate_waived_at && !gdo.started_at
  const quickGatesWithEntry = (gateRegsForQuick as GateRegOpt[]).filter(g => g.entry_at)
  const quickTakenGateIds = new Set<string>()
  for (const g of recentGdosForQuick as GDO[]) if (g.gate_registration_id && g.id !== gdo.id) quickTakenGateIds.add(g.gate_registration_id)
  function doQuickExport() {
    setQuickErr(null); setQuickErrCode(null)
    quickExportExisting({
      gdoId: id!, license_plate: quickPlate.trim(),
      ...(quickNeedGate ? { gate_registration_id: quickGateId || null } : {}),
    }, {
      onSuccess: () => setShowQuickExport(false),
      onError: (e) => {
        const errBody = (e as AxiosError<{ error?: { message?: string; code?: string } }>)?.response?.data?.error
        setQuickErr(errBody?.message ?? 'Lỗi khi xuất luôn')
        setQuickErrCode(errBody?.code ?? null)
      },
    })
  }

  // "Lưu tất cả theo kế hoạch" — ghi nhận song song mọi mã không tem chưa xong (= bấm Lưu thủ công từng mã)
  const manualPendingItems = manualItems.filter(i => i.status !== 'COMPLETED')
  async function bulkManualSave() {
    const targets = manualPendingItems
    setBulkErr(null); setBulkSaving(true)
    // 4 mã một lượt: mỗi lượt ghi khoá cùng chuyến + cùng sổ tồn, bắn 60 mã cùng lúc là tự chen chỗ của chính mình rồi báo lỗi quá giờ
    const results: PromiseSettledResult<unknown>[] = []
    for (let k = 0; k < targets.length; k += 4) {
      results.push(...await Promise.allSettled(targets.slice(k, k + 4).map(i =>
        manualCompleteMulti.mutateAsync({ gdoId: id!, itemId: i.id, cartons: i.cartons_ordered }))))
    }
    setBulkSaving(false)
    const fails: string[] = []
    results.forEach((r, idx) => {
      if (r.status === 'rejected') {
        const msg = (r.reason as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? 'lỗi'
        fails.push(`${targets[idx].material?.material_code ?? targets[idx].material_code_raw ?? '?'}: ${msg}`)
      }
    })
    if (fails.length) setBulkErr(`Không ghi nhận được ${fails.length}/${targets.length} mã — ${fails.join(' · ')}`)
  }
  const hasScanEntries = allItems.some(i => i.cartons_scanned > 0)
  // Nhặt lẻ chưa confirm không tính là scan cản trở gỡ bắt đầu
  const hasBlockingScans = allItems.some(i =>
    (i.scan_entries ?? []).some(s => !s.is_loose_picking || s.loose_confirmed)
  )

  const hasAnyExpanded = expandedItemIds.size > 0
  function toggleExpandAll() {
    if (hasAnyExpanded) {
      setExpandedItemIds(new Set())
    } else {
      setExpandedItemIds(new Set(allItems.filter(i => (i.scan_entries?.length ?? 0) > 0).map(i => i.id)))
    }
  }

  // ── Cụm action header (ActionCluster) — desktop inline, mobile nút chính + menu ⋮ ──
  // Nút Thông tin KHÔNG nằm ở đây nữa (user chốt 03/08 "gom về làm 1"): nút ⓘ cạnh mã chuyến
  // mở dialog gộp thông tin đơn + lịch sử, hiện cả desktop lẫn mobile — kể cả chuyến bất động.
  const nextTask = (scanBoard?.rows ?? []).find(r => !r.stage_done) ?? null
  const nUnsetDate = dateTargets.filter(t => !t.current).length
  // Kho chạy Hướng dẫn (cờ ở KHO; loại hàng có thể ghi đè nhưng đủ để biết chuyến này CÓ nên có việc)
  const guidedTrip = gdo.warehouse?.work_mode === 'GUIDED'
  const noPlanYet  = guidedTrip && (gdo.tasks_summary?.total ?? 0) === 0
  const canReplan  = guidedTrip && can(perms, 'directed_work', 'replan')
    && (gdo.status === 'IN_PROGRESS' || gdo.status === 'PAUSED')

  const actionItems: ActionItem[] = []
  // CHỐT %DATE — cửa DUY NHẤT tạo quy tắc lấy hàng. Đặt ở chuyến vì thủ kho chốt ngay trước khi xuất.
  if (dateTargets.length > 0 && can(perms, 'outbound', 'set_date'))
    actionItems.push({
      key: 'date-rule', icon: CalendarClock, label: 'Quy định date',
      tip: nUnsetDate > 0
        ? `${nUnsetDate} dòng chưa chốt — chưa chốt thì hệ thống KHÔNG chia hàng cho dòng đó`
        : 'Sửa quy tắc lấy hàng theo date của từng dòng',
      primary: nUnsetDate > 0,
      onClick: () => setShowDateRule(true),
    })
  // Chuyến bất động: ẩn Sửa đơn/Giao đơn (BE cũng chặn 422) — chỉ còn xem + lịch sử + xóa để dọn
  if ((gdo.status === 'PENDING' || gdo.status === 'PAUSED') && !inertReason && can(perms, 'outbound', 'edit'))
    actionItems.push({
      key: 'edit', icon: PenSquare, label: 'Sửa đơn', admin: true, tip: 'Sửa đơn (ngày, khách, mã hàng, số lượng)',
      onClick: () => setShowEditGDO(true),
    })
  if (gdo.status === 'PENDING' && can(perms, 'outbound', 'cancel'))
    actionItems.push({
      key: 'delete', icon: Trash2, label: 'Xóa đơn', tip: 'Xóa đơn (chỉ khi Chờ xuất — không hoàn tác được)',
      danger: true, className: 'border-red-200 text-red-600 hover:bg-red-50',
      onClick: handleDelete,
    })
  // Kho QTY/NONE: "Xuất luôn" 1 bước (nhập biển số → post + trừ tồn) — bỏ Giao đơn/Bắt đầu
  if (canQuickExportHere)
    actionItems.push({
      key: 'quick-export', icon: Play, label: 'Xuất luôn',
      tip: actTip('Nhập biển số → ghi nhận đủ kế hoạch, trừ tồn và hoàn thành chuyến ngay'),
      primary: true, variant: 'success', busy: quickExporting, disabled: blockAct,
      onClick: () => { setQuickPlate(gdo.license_plate ?? ''); setQuickErr(null); setQuickErrCode(null); setShowQuickExport(true) },
    })
  if (!gdo.assigned_at && !inertReason && can(perms, 'outbound', 'assign'))
    actionItems.push({
      key: 'assign', icon: ClipboardList, label: 'Giao đơn', tip: 'Giao đơn cho người phụ trách soạn hàng',
      primary: true, busy: assigning,
      onClick: () => setPendingConfirm({
        title: 'Giao đơn',
        message: `Xác nhận giao đơn ${gdo.group_code}?`,
        onConfirm: () => assignGDO({ id: gdo.id, assigned_by: user?.name ?? undefined }),
      }),
    })
  if (canStart)
    actionItems.push({
      key: 'start', icon: Play, label: 'Bắt đầu',
      tip: actTip('Bắt đầu xuất hàng (nhập biển số, người xuất)'),
      primary: true, variant: 'default', disabled: blockAct,
      onClick: () => setShowStart(true),
    })
  // Quét QR cấp ĐƠN (user 19/07): quét tem pallet bất kỳ, tự nhận mã hàng — khỏi vào từng mã.
  // Cùng điều kiện với nút Quét từng mã (đơn đã Bắt đầu, không tạm dừng/hoàn thành, quyền outbound.scan).
  const hasScannableRemaining = allItems.some(i =>
    i.material?.no_qr_tracking !== true && i.status !== 'COMPLETED' && i.cartons_scanned < i.cartons_ordered)
  if (!!gdo.started_at && gdo.status !== 'PAUSED' && gdo.status !== 'COMPLETED' && hasScannableRemaining && can(perms, 'outbound', 'scan'))
    actionItems.push({
      key: 'scan-order', icon: ScanIcon, label: 'Quét QR',
      tip: 'Quét tem pallet bất kỳ của đơn — tự nhận mã hàng, hiện ghi chú/điều kiện xuất của mã đó',
      primary: true, variant: 'default',
      onClick: () => { unlockAudio(); setShowOrderScan(true) },
    })
  // "Xác nhận nhanh" — CHỈ kho QR (chuyến lẫn hàng không tem): ghi nhận mọi mã không tem = đúng KH.
  // Kho QTY/NONE ẩn (đã có "Xuất luôn" bao trọn Bắt đầu + ghi nhận + Hoàn thành).
  if (!isQtyOrNone && gdo.status === 'IN_PROGRESS' && !!gdo.started_at && manualPendingItems.length > 0 && can(perms, 'outbound', 'scan'))
    actionItems.push({
      key: 'bulk-manual', icon: PenSquare, label: 'Xác nhận nhanh', ops: true,
      tip: `Ghi nhận ${manualPendingItems.length} mã hàng không tem = đúng số kế hoạch (thực tế khác thì sửa kế hoạch)`,
      className: 'border-green-300 text-green-700 hover:bg-green-50', busy: bulkSaving,
      onClick: () => setPendingConfirm({
        title: 'Xác nhận nhanh',
        message: `Ghi nhận ${manualPendingItems.length} mã hàng không tem = đúng số kế hoạch?`,
        onConfirm: () => { void bulkManualSave() },
      }),
    })
  // Kho QTY/NONE ẩn "Hoàn thành" — "Xuất luôn" đã gộp bước chốt chuyến (kể cả sau Bỏ HT)
  if (!isQtyOrNone && gdo.status === 'IN_PROGRESS' && canComplete && can(perms, 'outbound', 'complete'))
    actionItems.push({
      key: 'complete', icon: CheckCircle2, label: 'Hoàn thành', tip: 'Hoàn thành chuyến (thực xuất phải khớp kế hoạch)',
      primary: true, variant: 'success', busy: patching,
      onClick: () => setPendingConfirm({
        title: 'Hoàn thành',
        message: `Xác nhận hoàn thành chuyến ${gdo.group_code}?`,
        onConfirm: () => patchGDO({ id: gdo.id, status: 'COMPLETED' }),
      }),
    })
  if (canManagePause && gdo.status === 'IN_PROGRESS')
    actionItems.push({
      key: 'pause', icon: Pause, label: 'Tạm dừng', admin: true, tip: 'Tạm dừng chuyến — khóa quét/ghi nhận cho tới khi Tiếp tục',
      danger: true, className: 'border-red-200 text-red-600 hover:bg-red-50', busy: patching,
      onClick: () => patchGDO({ id: gdo.id, status: 'PAUSED' }),
    })
  if (canManagePause && gdo.status === 'PAUSED')
    actionItems.push({
      key: 'resume', icon: Play, label: 'Tiếp tục', tip: 'Tiếp tục chuyến đang tạm dừng',
      primary: true, variant: 'success', busy: patching,
      onClick: () => patchGDO({ id: gdo.id, status: 'IN_PROGRESS' }),
    })
  if (hasScanEntries)
    actionItems.push({
      key: 'expand', icon: ChevronDown, label: hasAnyExpanded ? 'Thu gọn' : 'Xem pallet', ops: true,
      tip: hasAnyExpanded ? 'Thu gọn danh sách pallet đã quét' : 'Mở danh sách pallet đã quét của mọi mã hàng',
      className: `text-slate-500 ${hasAnyExpanded ? '[&_svg]:rotate-180' : ''}`,
      onClick: toggleExpandAll,
    })
  // 2 rule cổng/cân = 2 ACTION DUYỆT RIÊNG (user chốt 01/08: "có khi đăng ký cổng nhưng không cân
  // hoặc ngược lại") — kho bật rule nào hiện nút rule đó, mỗi nút 1 quyền, duyệt TRƯỚC trên chuyến.
  if (gdo.warehouse?.require_gate_on_start && !gdo.started_at && gdo.status !== 'CANCELLED' && can(perms, 'outbound', 'gate_waive')) {
    if (!gdo.gate_waived_at)
      actionItems.push({
        key: 'gate-waive', icon: DoorOpen, label: 'Bỏ qua cổng', admin: true,
        tip: 'Duyệt bỏ qua RULE 1 (đăng ký cổng) — xe không đăng ký được: giao lẻ, xe máy, nhân viên nhận… Duyệt xong biển số thành tùy chọn; rule CÂN (nếu kho bật) vẫn phải chấp hành',
        className: 'border-amber-300 text-amber-700 hover:bg-amber-50', busy: gWaiving,
        onClick: () => setPendingConfirm({
          title: 'Duyệt bỏ qua ĐĂNG KÝ CỔNG',
          message: `Chuyến ${gdo.group_code} sẽ được Bắt đầu mà KHÔNG cần Đăng ký cổng (ghi vết người duyệt). Rule cân — nếu kho bật — vẫn phải chấp hành. Xác nhận?`,
          onConfirm: () => waiveGate({ id: gdo.id }),
        }),
      })
    else
      actionItems.push({
        key: 'gate-unwaive', icon: RotateCcw, label: 'Hủy bỏ qua cổng', admin: true,
        tip: `Đã duyệt bỏ qua đăng ký cổng bởi ${gdo.gate_waived_by ?? '?'} — hủy duyệt để yêu cầu lại`,
        className: 'border-slate-300 text-slate-500', busy: gUnwaiving,
        onClick: () => unwaiveGate(gdo.id),
      })
  }
  if (gdo.warehouse?.require_weigh_on_start && !gdo.started_at && gdo.status !== 'CANCELLED' && can(perms, 'outbound', 'weigh_waive')) {
    if (!gdo.weigh_waived_at)
      actionItems.push({
        key: 'weigh-waive', icon: Scale, label: 'Bỏ qua cân', admin: true,
        tip: 'Duyệt bỏ qua RULE 2 (cân) — xe không cân được: hỏng cân, giao lẻ không có xe… Rule ĐĂNG KÝ CỔNG (nếu kho bật) vẫn phải chấp hành',
        className: 'border-amber-300 text-amber-700 hover:bg-amber-50', busy: waiving,
        onClick: () => setPendingConfirm({
          title: 'Duyệt bỏ qua CÂN',
          message: `Chuyến ${gdo.group_code} sẽ được Bắt đầu mà KHÔNG cần phiếu cân (ghi vết người duyệt). Rule đăng ký cổng — nếu kho bật — vẫn phải chấp hành. Xác nhận?`,
          onConfirm: () => waiveWeigh({ id: gdo.id }),
        }),
      })
    else
      actionItems.push({
        key: 'weigh-unwaive', icon: RotateCcw, label: 'Hủy bỏ qua cân', admin: true,
        tip: `Đã duyệt bỏ qua cân bởi ${gdo.weigh_waived_by ?? '?'} — hủy duyệt để yêu cầu cân lại`,
        className: 'border-slate-300 text-slate-500', busy: unwaiving,
        onClick: () => unwaiveWeigh(gdo.id),
      })
  }
  // Sơ đồ xếp xe 3D — chỉ đọc, hướng dẫn thứ tự xếp thùng lên xe theo số lượng đơn
  actionItems.push({
    key: 'load-plan', icon: Boxes, label: 'Xếp xe 3D', tip: 'Sơ đồ 3D xếp thùng lên xe theo số lượng đơn (hướng dẫn thứ tự xếp)',
    className: 'text-slate-600',
    onClick: () => setShowLoadPlan(true),
  })
  // In Phiếu xuất kho — chỉ đọc, in được ở mọi trạng thái (phiếu ghi rõ trạng thái)
  actionItems.push({
    key: 'print', icon: Printer, label: 'In phiếu', tip: 'In Phiếu xuất kho (A4)',
    mobileHidden: true, // user chốt 10/07: in A4 không dùng trên điện thoại
    className: 'text-slate-600',
    onClick: () => {
      if (!printDeliveryNote(gdo, user?.name))
        setBulkErr('Trình duyệt chặn cửa sổ in — cho phép popup cho trang này rồi bấm lại')
    },
  })
  // ── Undo actions ──
  if (can(perms, 'outbound', 'uncomplete') && gdo.status === 'COMPLETED') {
    const ts = gdo.transfer_status as string | null
    const tsLabel: Record<string, string> = { IN_TRANSIT: 'Đang vận chuyển', RECEIVING: 'Đang nhận', DELIVERED: 'Đã giao' }
    const blockedByTransfer = ts === 'RECEIVING' || ts === 'DELIVERED'
    actionItems.push({
      key: 'uncomplete', icon: RotateCcw, label: 'Bỏ hoàn thành', admin: true,
      tip: blockedByTransfer
        ? `Tình trạng bên Booking chuyển kho là "${tsLabel[ts!]}" — hủy phiếu nhập ở kho NPP để có thể bỏ HT`
        : ts === 'IN_TRANSIT' ? 'Bỏ hoàn thành để sửa — lệnh TMS + booking GIỮ NGUYÊN (hiện "Kho đang sửa"), hoàn thành lại sẽ đồng bộ vào chính lệnh đó'
        : 'Bỏ hoàn thành chuyến để sửa lại',
      className: 'border-slate-300 text-slate-500 disabled:opacity-40',
      disabled: blockedByTransfer, busy: uncompleting,
      onClick: () => doUndo((id, opts) => uncompleteGDO(id, opts)),
    })
  }
  // ĐẨY LẠI CHO KHO NHẬN (28/09, user: "gắn kho sau thì kho xuất vào đẩy lại một lượt là chủ động nhất; cái nào đã có thì không
  // đẩy được"): chuyến đã hoàn thành trước khi ship-to được trỏ kho. BE 409 khi lệnh đã có kho nhận / đã nhận; 422 khi chưa trỏ.
  if (can(perms, 'outbound', 'push_transfer') && gdo.status === 'COMPLETED') {
    const dest = gdo.dest_warehouse
    const alreadyPushed = !!gdo.transfer_status && gdo.transfer_status !== 'IN_TRANSIT'
    actionItems.push({
      key: 'push-transfer', icon: Truck, label: 'Đẩy lại cho kho nhận', admin: true,
      tip: !dest ? `Ship-to ${gdo.shipto_party ?? '?'} chưa trỏ kho nhận — khai ở Cài đặt WMS → Kho → Ship-to nhận (hoặc Khách hàng → Kho nhận) rồi bấm lại`
        : alreadyPushed ? 'Kho nhận đã bắt đầu nhận / nhận xong — không đẩy lại'
        : `Sinh (hoặc cập nhật) lệnh chuyển kho + kế hoạch nhập cho ${dest.name} — dùng khi chuyến hoàn thành TRƯỚC khi ship-to được trỏ kho. Lệnh đã có kho nhận thì BE từ chối.`,
      className: 'border-slate-300 text-slate-600 disabled:opacity-40',
      disabled: !dest || alreadyPushed, busy: pushTransfer.isPending,
      onClick: () => pushTransfer.mutate(gdo.id, {
        onSuccess: r => toast({ title: `Đã đẩy ${r.order_code} cho ${r.dest?.name ?? 'kho nhận'}`, description: `${r.lines} dòng hàng · ${r.delivery_mode === 'SCAN' ? 'kho nhận xác nhận trong app' : 'tài xế tự xác nhận'}` }),
        onError: e => setBulkErr((e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không đẩy được'),
      }),
    })
  }
  if (can(perms, 'outbound', 'unstart') && !!gdo.started_at && gdo.status !== 'COMPLETED' && gdo.status !== 'PAUSED')
    actionItems.push({
      key: 'unstart', icon: RotateCcw, label: 'Gỡ bắt đầu', admin: true,
      tip: hasBlockingScans ? 'Xóa hết QR đã quét trước rồi mới gỡ bắt đầu được' : 'Gỡ bắt đầu — đơn quay về Chờ xuất',
      className: 'border-slate-300 text-slate-500 disabled:opacity-40',
      disabled: hasBlockingScans, busy: unstarting,
      onClick: () => doUndo((id, opts) => unstartGDO(id, opts)),
    })
  if (can(perms, 'outbound', 'unassign') && !!gdo.assigned_at && !gdo.started_at)
    actionItems.push({
      key: 'unassign', icon: RotateCcw, label: 'Gỡ giao đơn', admin: true, tip: 'Gỡ giao đơn — bỏ người phụ trách đã gán',
      className: 'border-slate-300 text-slate-500', busy: unassigning,
      onClick: () => doUndo((id, opts) => unassignGDO(id, opts)),
    })

  // ── Cân xe (gate cân 01/08): phiếu cân gắn chuyến + KL hàng ước tính để đối chiếu ──
  const weighTickets = gdo.weigh_tickets ?? []
  const fmtKg = (v: number | null | undefined) => v == null ? '—' : Number(v).toLocaleString('vi-VN', { maximumFractionDigits: 1 })
  // KL hàng ước tính: ưu tiên THỰC XUẤT (đã quét/ghi nhận); chưa xuất gì → theo kế hoạch
  const weighEst: number | null = (gdo.weight_estimate?.kg_actual ?? 0) > 0
    ? gdo.weight_estimate!.kg_actual
    : (gdo.weight_estimate?.kg_planned ?? null)
  const weighEstSrc = (gdo.weight_estimate?.kg_actual ?? 0) > 0 ? 'thực xuất' : 'theo KH'
  const weighEstIncomplete = (gdo.weight_estimate?.items_missing ?? 0) > 0
  // Rule còn PHẢI chấp hành (chưa duyệt) — dùng cho dòng cảnh báo luôn-hiện trên mobile
  const gateRuleLabel = [
    gdo.warehouse?.require_gate_on_start && !gdo.gate_waived_at ? 'ĐĂNG KÝ CỔNG' : null,
    gdo.warehouse?.require_weigh_on_start && !gdo.weigh_waived_at ? 'CÂN XE' : null,
  ].filter(Boolean).join(' + ')
  const weighNet = weighTickets.find(t => t.is_complete && t.net_kg != null)?.net_kg ?? null

  // Khối thông tin đơn — dùng CHUNG: desktop hiện inline; mobile mở trong POPUP (nút info trên thanh mảnh).
  const bandTiles = [
    { label: 'DO',       value: allDOs.length },
    { label: 'Mã hàng',  value: allItems.length },
    { label: 'Đã xuất',  value: qtyTotalsText(scannedOnPlan), accent: scannedOnPlan.some(x => x.qty > 0) },
    { label: 'Kế hoạch', value: qtyTotalsText(orderedByUnit) },
  ]
  // Chuyến bất động: nói NGAY lý do + cách gỡ, đừng để user bấm nút rồi mới biết.
  // ĐỂ NGOÀI orderInfoJSX vì khối đó chỉ hiện từ sm trở lên — công nhân dùng ĐIỆN THOẠI/PDA là
  // chính, giấu lý do trên mobile = họ thấy nút mờ mà không biết vì sao (đúng lỗi đã sửa 02/08
  // cho rule cổng/cân, đợt kiểm vòng 2 bắt lại ở đây).
  // BƯỚC KẾ TIẾP DO AI (08/10, đóng vai thủ kho: chuyến "Chờ xuất" không có nút nào cho mình mà màn không nói đang chờ ai). Chỉ
  // nói khi người xem KHÔNG tự làm được bước đó; hiện cả điện thoại (cùng chỗ băng bất động, không trong khối chỉ-desktop).
  const needAssign = !gdo.assigned_at && !(whInvMode !== null && whInvMode !== 'QR')
  const nextStepHint = gdo.status !== 'PENDING' || inertReason || canQuickExportHere ? null
    : needAssign && !can(perms, 'outbound', 'assign') ? 'Bước kế tiếp: Giao đơn — người có quyền "Giao đơn" (Xuất kho) bấm trước, rồi mới Bắt đầu được. Bạn chưa có quyền này.'
      : !needAssign && !gdo.started_at && !can(perms, 'outbound', 'start') ? 'Bước kế tiếp: Bắt đầu — người có quyền "Bắt đầu" (Xuất kho) làm. Bạn chưa có quyền này.'
        : null
  const inertBannerJSX = inertReason ? (
    <div className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${gdo.plan_dropped ? 'border-slate-300 bg-slate-50 text-slate-600' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
      <div>
        <div className="font-semibold">{gdo.plan_dropped ? 'Chuyến đã ngừng hoạt động' : 'Chuyến đang chờ dữ liệu SAP'}</div>
        <div className="mt-0.5">{inertReason}</div>
      </div>
    </div>
  ) : gdo.sap_issue ? (
    // 24/10 (rà chuỗi điều vận): cổng SAP trước chỉ lộ ra khi BẤM Bắt đầu / quét / Hoàn thành và bị chặn — nay hiện sẵn khi mở chuyến
    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 flex items-start gap-2">
      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
      <div>
        <div className="font-semibold">Đơn của chuyến bị SAP đổi — chưa làm tiếp được</div>
        <div className="mt-0.5">{gdo.sap_issue}</div>
      </div>
    </div>
  ) : null
  const orderInfoJSX = (
    <div className="space-y-1">
      {/* Row 2: GDO info compact — kế thừa màu trạng thái như dòng ở list */}
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs ${statusText(gdoKey(gdo))}`}>
        <span className="flex items-center gap-1">
          <Truck className="h-3 w-3 text-slate-400 shrink-0" />
          <span className="font-medium">{format(parseISO(gdo.delivery_date), 'dd-MM-yy', { locale: vi })}</span>
          {gdo.delivery_date !== gdo.planned_date && (
            <span className="text-amber-600 ml-0.5">(KH {format(parseISO(gdo.planned_date), 'dd-MM')})</span>
          )}
        </span>
        {gdo.dvvt && <span>{gdo.dvvt}</span>}
        {npp && <span className="break-words">{npp}</span>}
        {(gdo.delivery_codes?.length ?? 0) > 0 && (
          <span className="flex items-center gap-1 min-w-0 max-w-full">
            <span className="text-slate-400 shrink-0">DO</span>
            <span className="font-mono font-semibold break-all" title={gdo.delivery_codes!.join(' · ')}>{gdo.delivery_codes!.join(' · ')}</span>
          </span>
        )}
        {/* Dòng xe CON · tải · cước dự tính (đợt 1 TMS điều vận 23/09) — đọc từ enrich của list/detail, không tính lại ở FE */}
        {gdo.vehicle_model && (
          <span className="flex items-center gap-1" title={`Dòng xe con ${gdo.vehicle_model.sap_code}`}>
            <span className="text-slate-400 shrink-0">Xe</span>
            <span>{gdo.vehicle_model.name}</span>
          </span>
        )}
        {gdo.load?.pct != null && (
          <span className="flex items-center gap-1" title={`Tải ${Number(gdo.load.used).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} / ${Number(gdo.load.cap).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} ${gdo.load.basis === 'TON' ? 'tấn' : 'pallet'}${gdo.load.underload ? ` — NON TẢI (dưới ${gdo.load.underload_pct} %)` : ''}`}>
            <span className="text-slate-400 shrink-0">Tải</span>
            <span className={`font-semibold tabular-nums ${gdo.load.underload ? 'text-red-600' : 'text-green-700'}`}>{gdo.load.pct.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} %</span>
          </span>
        )}
        {gdo.freight_estimated != null && (
          <span className="flex items-center gap-1" title={[gdo.freight_detail?.basis === 'ACTUAL' ? 'Theo thực xuất' : 'Theo kế hoạch', gdo.freight_detail?.ward ? `phường ${gdo.freight_detail.ward}` : null, gdo.freight_detail ? `${gdo.freight_detail.stops} điểm giao` : null, ...(gdo.freight_detail?.surcharges ?? []).map(s => `${s.kind === 'DROP_POINT' ? 'rớt điểm' : s.kind} ${s.qty}× = ${s.total.toLocaleString('vi-VN')}`)].filter(Boolean).join(' · ')}>
            <span className="text-slate-400 shrink-0">Cước</span>
            <span className="font-semibold tabular-nums">{Number(gdo.freight_estimated).toLocaleString('vi-VN')} ₫</span>
          </span>
        )}
        <span className="flex items-center gap-1">
          <Package className="h-3 w-3 text-slate-400 shrink-0" />
          <span className="font-medium" data-testid="trip-qty-by-unit">{tripPairText}</span>
        </span>
      </div>

      {/* KẾ HOẠCH LẤY HÀNG (Directed Work 1c). Thủ kho cần đúng một câu: pallet nào tiếp theo, đang
          nằm đâu, đã được hạ chưa.
          ⚠ Khối này TRƯỚC 10/09 chỉ hiện khi `tasks_summary.total > 0` — nên chuyến ĐANG XUẤT ở kho
          Hướng dẫn mà 0 việc thì trang chuyến KHÔNG NÓI GÌ, còn bảng Việc cần làm thì đổ lỗi sai
          ("kho chạy Thủ công…"). Ca thật đo được 10/09: bật cờ Hướng dẫn SAU khi chuyến đã Bắt đầu ⇒
          không đường nào gọi sắp lại ⇒ chuyến chạy cả buổi với 0 việc. Nay kho Hướng dẫn thì khối
          LUÔN hiện, 0 việc = nói rõ + có nút Sắp lại. */}
      {gdo.started_at && (guidedTrip || (gdo.tasks_summary?.total ?? 0) > 0) && (
        <Card className={`px-2 py-1 ${noPlanYet ? 'bg-amber-50 border-amber-200' : 'bg-sky-50 border-sky-200'}`}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
            <span className={`font-semibold flex items-center gap-1 ${noPlanYet ? 'text-amber-800' : 'text-sky-800'}`}>
              <ListChecks className="h-3.5 w-3.5" />Kế hoạch lấy hàng
            </span>
            {noPlanYet ? (
              <span className="text-amber-800">
                Chưa có việc nào cho chuyến này
                {nUnsetDate > 0
                  ? <> — còn <b>{nUnsetDate}</b> dòng chưa chốt %Date</>
                  : <> — bấm <b>Sắp lại kế hoạch</b> để hệ thống chia hàng</>}
              </span>
            ) : (
              <>
                <span className="text-slate-600">
                  <strong>{gdo.tasks_summary?.done ?? 0}/{gdo.tasks_summary?.total ?? 0}</strong> việc xong
                </span>
                {(gdo.tasks_summary?.to_lower ?? 0) > 0 && <span className="text-amber-700">chờ hạ {gdo.tasks_summary?.to_lower}</span>}
                {(gdo.tasks_summary?.to_move ?? 0) > 0 && <span className="text-slate-600">chờ đưa ra {gdo.tasks_summary?.to_move}</span>}
                {nextTask && (
                  <span className="text-slate-700">
                    · tiếp theo <b className="font-mono">{nextTask.pallet_codes?.[0] ?? ''}</b>
                    {nextTask.current_code && <> tại <b className="font-mono">{nextTask.current_code}</b></>}
                    {nextTask.waiting_lower ? <span className="text-amber-700"> (chờ xe hạ)</span> : <span className="text-green-700"> (lấy được)</span>}
                  </span>
                )}
              </>
            )}
            <div className="ml-auto flex items-center gap-2">
              {canReplan && (
                <button className="text-sky-700 hover:underline disabled:opacity-50"
                  title="Bỏ các việc CHƯA AI ĐỤNG rồi chia lại hàng theo %Date và tồn hiện tại (việc đã hạ / đã đưa ra giữ nguyên)"
                  disabled={replan.isPending} onClick={() => replan.mutate(gdo.id)}>
                  {replan.isPending ? 'Đang sắp…' : '↻ Sắp lại kế hoạch'}
                </button>
              )}
              <Link to="/wms/directed" className="text-sky-700 hover:underline">Mở Việc cần làm →</Link>
            </div>
          </div>
          {replan.isSuccess && !replan.isPending && (
            <div className="text-[11px] text-slate-600">
              Đã sắp lại: {replan.data?.created ?? 0} việc mới
              {(replan.data?.cancelled ?? 0) > 0 && ` · bỏ ${replan.data?.cancelled} việc cũ`}
              {(replan.data?.unset_items ?? 0) > 0 && ` · ${replan.data?.unset_items} dòng chưa chốt %Date`}
              {replan.data?.warning && <span className="text-amber-700"> · {replan.data.warning}</span>}
            </div>
          )}
          {replan.isError && (
            <div className="text-[11px] text-red-600">
              Sắp lại không được: {(replan.error as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'}
            </div>
          )}
        </Card>
      )}

      {gdo.started_at && (
        <Card className="px-2 py-1 bg-blue-50 border-blue-200">
          <div className="flex items-start justify-between gap-1">
            <div className="flex flex-wrap gap-x-3 gap-y-0 text-xs text-slate-700">
              <span><strong>Biển số:</strong> {gdo.license_plate ?? '—'}</span>
              {gdo.dock && <span className="flex items-center gap-1"><DoorOpen className="h-3 w-3 text-slate-400" /><strong>Cửa:</strong> {gdo.dock.row ?? gdo.dock.location_code}</span>}
              {gdo.container_number && <span><strong>Cont:</strong> {gdo.container_number}</span>}
              {gdo.exporter_name    && <span><strong>Xuất:</strong> {gdo.exporter_name}</span>}
              {gdo.loader_name      && <span><strong>Bốc:</strong> {gdo.loader_name}</span>}
              <span className="text-slate-400">{formatDateTime(gdo.started_at)}</span>
            </div>
            {can(perms, 'outbound', 'edit') && gdo.status !== 'COMPLETED' && (
              <button
                onClick={() => setShowEditTransport(true)}
                className="shrink-0 p-1 rounded hover:bg-blue-200 text-blue-600 transition-colors"
                title="Sửa thông tin xe"
              >
                <Pencil className="h-3 w-3" />
              </button>
            )}
          </div>
        </Card>
      )}

      {/* KHO NHẬN (28/09): kho đích theo mối nối khách trỏ kho; ship-to trông như kho WMS mà chưa trỏ ⇒ chip theo cấu hình Nhắc/Chặn của kho xuất */}
      {(gdo.dest_warehouse || gdo.unlinked_hint) && (
        <Card className="px-2 py-1 bg-slate-50 border-slate-200">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-700">
            <span className="flex items-center gap-1 font-medium text-slate-500"><Truck className="h-3 w-3" />Kho nhận</span>
            {gdo.dest_warehouse && (
              <span>{gdo.dest_warehouse.name} <span className="text-slate-400">· {gdo.dest_warehouse.inventory_mode === 'NONE' ? 'tài xế tự xác nhận' : 'kho nhận xác nhận trong app'}</span></span>
            )}
            {gdo.unlinked_hint && (
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${gdo.unlinked_hint.policy === 'BLOCK' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>
                Ship-to {gdo.shipto_party} chưa trỏ kho — trùng tên kho "{gdo.unlinked_hint.warehouse_name}"{gdo.unlinked_hint.policy === 'BLOCK' ? ' · kho CHẶN hoàn thành tới khi khai' : ''}
              </span>
            )}
            {gdo.unlinked_hint && can(perms, 'customers', 'edit') && (
              <Link to={`/masterdata/customers?search=${encodeURIComponent(gdo.shipto_party ?? '')}`} className="text-[10px] text-sky-700 underline">Trỏ kho ›</Link>
            )}
          </div>
        </Card>
      )}

      {/* CÂN XE (2 rule cổng/cân 01/08): phiếu cân gắn chuyến + đối chiếu KL hàng (tính từ KL/thùng) với KL cân thực */}
      {(weighTickets.length > 0 || gdo.weigh_waived_at || gdo.gate_waived_at || ((gdo.warehouse?.require_weigh_on_start || gdo.warehouse?.require_gate_on_start) && !gdo.started_at)) && (
        <Card className="px-2 py-1 bg-slate-50 border-slate-200 space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-700">
            <span className="flex items-center gap-1 font-medium text-slate-500"><Scale className="h-3 w-3" />Cổng / Cân</span>
            {gdo.gate_waived_at && (
              <span className="text-amber-700 font-medium" title={gdo.gate_waive_reason ?? undefined}>
                Đã duyệt BỎ QUA CỔNG — {gdo.gate_waived_by ?? '?'} · {formatDateTime(gdo.gate_waived_at)}{gdo.gate_waive_reason ? ` (${gdo.gate_waive_reason})` : ''}
              </span>
            )}
            {gdo.weigh_waived_at && (
              <span className="text-amber-700 font-medium" title={gdo.weigh_waive_reason ?? undefined}>
                Đã duyệt BỎ QUA CÂN — {gdo.weigh_waived_by ?? '?'} · {formatDateTime(gdo.weigh_waived_at)}{gdo.weigh_waive_reason ? ` (${gdo.weigh_waive_reason})` : ''}
              </span>
            )}
            {weighTickets.length === 0 && !gdo.started_at && (gdo.warehouse?.require_gate_on_start && !gdo.gate_waived_at || gdo.warehouse?.require_weigh_on_start && !gdo.weigh_waived_at) && (
              <span className="text-amber-600">
                Kho yêu cầu {[gdo.warehouse?.require_gate_on_start && !gdo.gate_waived_at ? 'ĐĂNG KÝ CỔNG' : null, gdo.warehouse?.require_weigh_on_start && !gdo.weigh_waived_at ? 'CÂN XE' : null].filter(Boolean).join(' + ')} trước khi Bắt đầu{gdo.warehouse?.require_weigh_on_start && !gdo.weigh_waived_at ? ' — chưa có phiếu cân gắn chuyến' : ''}
              </span>
            )}
          </div>
          {weighTickets.map(t => (
            <div key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-0 text-xs text-slate-700">
              <span className="font-mono">Phiếu {t.ticket_no ?? '—'}</span>
              <span>Bì: <b className="tabular-nums">{fmtKg(t.tare_kg)}</b> kg</span>
              <span>Tổng: <b className="tabular-nums">{fmtKg(t.gross_kg)}</b> kg</span>
              <span>Hàng (cân): <b className="tabular-nums">{fmtKg(t.net_kg)}</b> kg</span>
              {!t.is_complete
                ? <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">Chưa cân ra</span>
                : <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-green-100 text-green-700">Cân xong</span>}
            </div>
          ))}
          {weighEst != null && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0 text-xs text-slate-700">
              <span>KL hàng (tính): <b className="tabular-nums">{fmtKg(weighEst)}</b> kg <span className="text-slate-400">({weighEstSrc})</span></span>
              {(gdo.weight_estimate?.items_missing ?? 0) > 0 && (
                <span className="text-amber-600">thiếu KL {gdo.weight_estimate!.items_missing}/{gdo.weight_estimate!.items_total} mã</span>
              )}
              {weighNet != null && (
                // Còn mã chưa khai KL → "KL tính" thiếu hụt, lệch chắc chắn dương lớn ⇒ KHÔNG tô đỏ oan
                <span>Lệch cân−tính: <b className={`tabular-nums ${weighEstIncomplete ? 'text-slate-400' : Math.abs(weighNet - weighEst) / Math.max(weighEst, 1) > weighWarnPct / 100 ? 'text-red-600' : 'text-green-700'}`}
                  title={weighEstIncomplete ? 'Chưa đối chiếu được — còn mã chưa khai KL (kg/thùng), số tính thiếu hụt' : undefined}>
                  {(weighNet - weighEst) >= 0 ? '+' : ''}{fmtKg(weighNet - weighEst)} kg ({weighEst > 0 ? fmtPct((weighNet - weighEst) / weighEst) : '—'}){weighEstIncomplete ? '*' : ''}
                </b></span>
              )}
            </div>
          )}
        </Card>
      )}

      {/* Mốc thời gian + audit */}
      <div className="flex flex-wrap gap-x-4 gap-y-0 text-[10px]">
        {gdo.assigned_at && (
          <span className="text-green-600 font-medium">
            Giao đơn:{gdo.assigned_by ? <span className="font-normal"> {gdo.assigned_by} · </span> : ' '}
            {formatDateTime(gdo.assigned_at)}
          </span>
        )}
        {gdo.scan_completed_at && (
          <span className="text-pink-600 font-medium">Quét xong: {formatDateTime(gdo.scan_completed_at)}</span>
        )}
        {gdo.completed_at && (
          <span className="text-blue-600 font-medium">Kết thúc: {formatDateTime(gdo.completed_at)}</span>
        )}
        {gdo.created_by && (
          <span className={statusText(gdoKey(gdo))}>Tạo bởi: <span className="font-medium">{gdo.created_by}</span>{gdo.created_at ? <span className="ml-1">{formatDateTime(gdo.created_at)}</span> : null}</span>
        )}
        {!gdo.created_by && gdo.created_at && (
          <span className={statusText(gdoKey(gdo))}>Ngày tạo: {formatDateTime(gdo.created_at)}</span>
        )}
        {gdo.updated_by && (
          <span className={statusText(gdoKey(gdo))}>Sửa bởi: <span className="font-medium">{gdo.updated_by}</span>{gdo.updated_at ? <span className="ml-1">{formatDateTime(gdo.updated_at)}</span> : null}</span>
        )}
      </div>

      {headerTexts.length === 1 && (
        <div className="rounded bg-red-50 border border-red-300 px-2 py-1">
          <p className="text-[11px] font-semibold text-red-600 leading-snug">{headerTexts[0]}</p>
        </div>
      )}
      <ProgressBar scanned={0} ordered={0} pct={tripProgress} label={tripBarText} />
    </div>
  )

  return (
    <>
      {/* MỘT nút Thông tin duy nhất (user chốt 03/08 "gom về làm 1"): thông tin đơn + lịch sử thay đổi
          trong cùng dialog, hiện cả browser lẫn mobile */}
      {showHistory && <TripHistoryDialog gdoId={gdo.id} groupCode={gdo.group_code} infoContent={orderInfoJSX}
        onClose={() => setShowHistory(false)} />}
      {showStart && (
        <StartDialog open={showStart} gdo={gdo} onClose={() => setShowStart(false)}
          // Đường tắt tới ĐÚNG hộp xác nhận đang dùng cho 2 nút duyệt trên header — cùng một
          // hành động, cùng một vết, chỉ bớt cho người dùng vòng đóng-mở dialog.
          onWaiveGate={gdo.warehouse?.require_gate_on_start && !gdo.gate_waived_at && can(perms, 'outbound', 'gate_waive')
            ? () => { setShowStart(false); setPendingConfirm({
                title: 'Duyệt bỏ qua ĐĂNG KÝ CỔNG',
                message: `Chuyến ${gdo.group_code} sẽ được Bắt đầu mà KHÔNG cần Đăng ký cổng (ghi vết người duyệt). Rule cân — nếu kho bật — vẫn phải chấp hành. Xác nhận?`,
                onConfirm: () => waiveGate({ id: gdo.id }),
              }) }
            : undefined}
          onWaiveWeigh={gdo.warehouse?.require_weigh_on_start && !gdo.weigh_waived_at && can(perms, 'outbound', 'weigh_waive')
            ? () => { setShowStart(false); setPendingConfirm({
                title: 'Duyệt bỏ qua CÂN',
                message: `Chuyến ${gdo.group_code} sẽ được Bắt đầu mà KHÔNG cần phiếu cân (ghi vết người duyệt). Rule đăng ký cổng — nếu kho bật — vẫn phải chấp hành. Xác nhận?`,
                onConfirm: () => waiveWeigh({ id: gdo.id }),
              }) }
            : undefined} />
      )}
      {showOrderScan && (
        <GdoScanSheet gdo={gdo} mode="outbound" pdaMode={!!pdaScan} initialScan={pdaScan ?? undefined}
          onClose={() => { setShowOrderScan(false); setPdaScan(null) }} />
      )}
      {showLoadPlan && (
        <LoadPlan3DDialog open={showLoadPlan} onClose={() => setShowLoadPlan(false)} gdo={gdo} />
      )}
      {/* "Xuất luôn" (kho QTY/NONE): nhập biển số → tự Bắt đầu + ghi nhận mọi mã + Hoàn thành + trừ tồn */}
      <Dialog open={showQuickExport} onOpenChange={v => { if (!v && !quickExporting) { setShowQuickExport(false); setQuickErr(null) } }}>
        <DialogContent className="sm:max-w-xs">
          <DialogHeader><DialogTitle className="text-base">Xuất luôn</DialogTitle></DialogHeader>
          <div className="space-y-3 py-1">
            <p className="text-xs text-slate-600">Ghi nhận xuất toàn bộ mã theo kế hoạch, trừ tồn ngay và hoàn thành chuyến {gdo.group_code}.
              {quickNeedGate ? ' Chọn chuyến xe đã vào cổng:' : ' Nhập biển số xe:'}</p>
            {/* Kho bật rule CỔNG mà chuyến chưa duyệt/chưa bắt đầu → phải chọn ĐĂNG KÝ CỔNG ngay tại đây:
                chuyến PENDING không có đường nào khác để gắn cổng (Sửa thông tin xe đòi đã Bắt đầu). */}
            {quickNeedGate ? (
              <div className="space-y-1">
                <Label className="text-xs">Chuyến xe / Biển số <span className="text-red-500">*</span></Label>
                <ChuyenPicker gates={quickGatesWithEntry} value={quickGateId}
                  onPick={id => {
                    setQuickGateId(id); setQuickErr(null); setQuickErrCode(null)
                    setQuickPlate((quickGatesWithEntry.find(g => g.id === id)?.license_plate) ?? '')
                  }}
                  freePlate="" onFreeText={() => {}}
                  special={quickSpecial} onSpecialChange={setQuickSpecial}
                  takenGateIds={quickTakenGateIds} outDate={gdo.delivery_date}
                  allowFreePlate={false} />
              </div>
            ) : (
              <div className="space-y-1">
                <Label className="text-xs">Biển số xe {gdo.gate_waived_at ? <span className="text-slate-400">(tùy chọn — đã duyệt bỏ qua cổng)</span> : <span className="text-red-500">*</span>}</Label>
                <Input value={quickPlate} onChange={e => { setQuickPlate(e.target.value); setQuickErr(null) }}
                  placeholder="VD: 50H-123.45" className="h-10 text-sm font-mono uppercase" autoFocus />
              </div>
            )}
            {quickErr && <p className="text-xs text-red-600 bg-red-50 rounded px-2 py-1">{quickErr}</p>}
            {/* Bị chặn rule cân: miễn trừ DUY NHẤT = người có quyền bấm "Bỏ qua cổng/cân" trên chuyến */}
            {quickErrCode === 'WEIGH_REQUIRED' && (
              <p className="text-[11px] text-amber-700">Xe không cân được (hỏng cân, giao lẻ…)? Người có quyền bấm <b>"Bỏ qua cân"</b> trên trang chuyến để duyệt, rồi bấm Xuất luôn lại.</p>
            )}
            {quickErrCode === 'GATE_REQUIRED' && (
              <p className="text-[11px] text-amber-700">Xe không có Đăng ký cổng (giao lẻ, xe máy, nhân viên nhận…)? Người có quyền bấm <b>"Bỏ qua cổng"</b> trên trang chuyến để duyệt, rồi bấm Xuất luôn lại.</p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" size="sm" onClick={() => { setShowQuickExport(false); setQuickErr(null); setQuickErrCode(null) }} disabled={quickExporting}>Hủy</Button>
            <Button size="sm" className="bg-green-600 hover:bg-green-700" disabled={quickExporting || (quickNeedGate ? !quickGateId : (!quickPlate.trim() && !gdo.gate_waived_at))} onClick={() => doQuickExport()}>
              {quickExporting ? 'Đang xuất…' : 'Xuất luôn'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {showEditTransport && (
        <EditTransportDialog open={showEditTransport} gdo={gdo} onClose={() => setShowEditTransport(false)} />
      )}
      <SetDateRuleSheet open={showDateRule} onClose={() => setShowDateRule(false)}
        targets={dateTargets} warehouseId={gdo.warehouse_id ?? null} />
      {showEditGDO && (
        <EditGDOModal
          gdoId={gdo.id}
          defaultWarehouseId={gdo.warehouse_id ?? ''}
          onClose={() => setShowEditGDO(false)}
        />
      )}
      {pendingConfirm && (
        <Dialog open onOpenChange={v => { if (!v) setPendingConfirm(null) }}>
          <DialogContent className="sm:max-w-xs">
            <DialogHeader><DialogTitle className="text-base">{pendingConfirm.title}</DialogTitle></DialogHeader>
            <p className="text-sm text-slate-600 py-1">{pendingConfirm.message}</p>
            <DialogFooter className="gap-2">
              <Button variant="outline" size="sm" onClick={() => setPendingConfirm(null)}>Không</Button>
              <Button size="sm" onClick={() => { pendingConfirm.onConfirm(); setPendingConfirm(null) }}>Xác nhận</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <div className="flex flex-col h-full sm:p-3">
       <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">

        {/* ── Header: KHÔNG scroll nội bộ (user 19/07) — nội dung nén gọn, cao theo thực tế ── */}
        <div className="border-b bg-white px-3 py-2 shrink-0 space-y-1">

          {/* Row 1: back + code + status + buttons — flex-wrap để cụm action xuống dòng thay vì bị cắt trên màn hẹp */}
          {/* Mobile: mã chuyến chiếm NGUYÊN hàng, cụm nút xuống hàng riêng — flex-1 (basis 0) không bao giờ
              tự wrap nên mã từng bị ép còn vài px, bẻ dọc từng ký tự (user bắt 02/09) */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <div className="flex items-center gap-1.5 min-w-0 flex-1 max-sm:w-full max-sm:flex-none">
              <button onClick={() => navigate(backTarget('/wms/outbound'))}
                className="p-1 rounded hover:bg-slate-100 text-slate-500 shrink-0">
                <ArrowLeft className="h-4 w-4" />
              </button>
              {/* Mã đơn = ĐỊNH DANH — mobile XUỐNG DÒNG hiện đủ, không che "…" (user bắt 24/08) */}
              <span className={`font-mono font-semibold text-xs sm:text-sm leading-tight break-all whitespace-normal sm:truncate min-w-0 ${statusText(gdoKey(gdo))}`}>{gdo.group_code}</span>
              <OutboundStatusBadge status={gdo.status} />
              {/* 18/10: chuỗi tình trạng xe (kế hoạch → giao hàng) — thủ kho thấy xe đã đặt khung / vào cổng / ra cổng / đã giao chưa, mở sổ đó từ đây */}
              <TripFlow code={gdo.group_code} className="shrink-0" />
              <button
                onClick={() => pinned
                  ? unpin(gdo.id)
                  : pin({ id: gdo.id, group_code: gdo.group_code, status: gdo.status })
                }
                className={`p-1 rounded transition-colors shrink-0 ${pinned ? 'text-amber-500' : 'text-slate-300 hover:text-slate-500'}`}
                title={pinned ? 'Bỏ đánh dấu đang làm' : 'Đánh dấu đang làm xe này'}
              >
                <Bookmark className="h-3.5 w-3.5" fill={pinned ? 'currentColor' : 'none'} />
              </button>
              {/* Nút Thông tin GỘP (đơn + lịch sử) — hiện cả desktop lẫn mobile, đặt cạnh mã để xem nhanh */}
              <button
                onClick={() => setShowHistory(true)}
                className="p-1 rounded hover:bg-slate-100 text-slate-400 shrink-0"
                title="Thông tin đơn + lịch sử thay đổi (ai sửa, lúc nào, nguồn nào)"
              >
                <Info className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center gap-1.5 shrink-0 max-sm:w-full">
              <ActionCluster items={actionItems} />
            </div>
          </div>

          {/* Mobile: 1 dòng meta chủ chốt (ĐVVT · NPP) — phần còn lại xem qua popup ⓘ. Desktop: khối info đầy đủ inline. */}
          {(gdo.dvvt || npp) && (
            <div className={`sm:hidden flex items-center gap-x-1.5 text-[11px] min-w-0 ${statusText(gdoKey(gdo))}`}>
              {gdo.dvvt && <span className="truncate">{gdo.dvvt}</span>}
              {gdo.dvvt && npp && <span className="text-slate-400 shrink-0">·</span>}
              {npp && <span className="truncate">{npp}</span>}
            </div>
          )}
          {inertBannerJSX}
          {nextStepHint && <div className="rounded border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] text-sky-800">{nextStepHint}</div>}
          <div className="hidden sm:block">{orderInfoJSX}</div>

          {/* MOBILE: rule cổng/cân + vết duyệt LUÔN hiện (user chốt 02/08) — trước đây nằm trong
              popup ⓘ nên công nhân (dùng điện thoại là chính) bấm Bắt đầu rồi mới biết bị chặn. */}
          {!gdo.started_at && (gateRuleLabel || gdo.gate_waived_at || gdo.weigh_waived_at) && (
            <div className="sm:hidden flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded bg-amber-50 border border-amber-200 px-2 py-1 text-[11px]">
              <span className="flex items-center gap-1 font-medium text-slate-500"><Scale className="h-3 w-3" />Cổng / Cân</span>
              {gateRuleLabel && <span className="text-amber-700 font-medium">Cần {gateRuleLabel} trước khi Bắt đầu</span>}
              {gdo.gate_waived_at && <span className="text-green-700">✓ đã duyệt bỏ qua cổng</span>}
              {gdo.weigh_waived_at && <span className="text-green-700">✓ đã duyệt bỏ qua cân</span>}
            </div>
          )}

          {/* Banner lỗi LUÔN hiện (cả mobile) — không nằm trong popup info */}
          {undoErr && (
            <div className="rounded bg-red-50 border border-red-200 px-2 py-1 text-xs text-red-700 flex items-center gap-1">
              <span>{undoErr}</span>
              <button className="ml-auto" onClick={() => setUndoErr(null)}><X className="h-3 w-3" /></button>
            </div>
          )}
          {bulkErr && (
            <div className="rounded bg-red-50 border border-red-200 px-2 py-1 text-xs text-red-700 flex items-center gap-1">
              <span>{bulkErr}</span>
              <button className="ml-auto" onClick={() => setBulkErr(null)}><X className="h-3 w-3" /></button>
            </div>
          )}
        </div>

        {/* Quick-switch bar — nằm ngoài header để không gây scroll */}
        {vehicles.length > 0 && (
          <PinnedTabsBar>
            {vehicles.map(v => (
              <PinnedVehicleBtn
                key={v.id}
                v={v}
                isCurrent={v.id === id}
                onUnpin={unpin}
                onNavigate={id => navigate(`/wms/outbound/${id}`)}
              />
            ))}
          </PinnedTabsBar>
        )}

        {/* Dải tile tổng hợp — LUÔN hiện (cả mobile) ngay trên bảng; tự compact trên màn nhỏ */}
        <div className="shrink-0"><SummaryBand mobilePairs tiles={bandTiles} /></div>

        {/* ── Items table: ~80% ── */}
        <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
          {allDOs.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-slate-400">
              <Package className="h-10 w-10 opacity-30" />
              <p className="text-sm">Chưa có DO nào</p>
            </div>
          ) : (
            <>
            {/* Băng "Hàng hóa · N mã · N DO" BỎ — thông tin đã ở SummaryBand (tile DO + Mã hàng) phía trên, khỏi tốn 1 hàng */}
            <ItemsTable
              doRecords={allDOs}
              gdoId={id!}
              canScan={!!gdo.started_at && gdo.status !== 'PAUSED' && gdo.status !== 'COMPLETED'}
              hasScanPerm={can(perms, 'outbound', 'scan')}
              warehouseId={gdo.warehouse_id}
              deliveryDate={gdo.delivery_date}
              expandedItemIds={expandedItemIds}
              toggleExpand={toggleExpandItem}
            />
            </>
          )}
        </div>
       </div>
      </div>
    </>
  )
}
