import { shiftNow } from '@/utils/shiftNow'
import type { ImportShift } from '@/types'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, PackagePlus, X, ChevronDown, ChevronRight, User, MapPin, Pencil, Bookmark, Rows3, AlignJustify, ArrowRight, AlertTriangle, Undo2, Upload, Layers } from 'lucide-react'
import { UploadExcelDialog } from '@/components/shared/UploadExcelDialog'
import { downloadTemplate } from '@/utils/excelTemplate'
import { useInboundReturnForm, type ReturnCreatedResult } from '@/components/wms/InboundReturnSheet'
import { toast } from '@/components/ui/use-toast'
import { ScanIcon } from '@/components/shared/ScanIcon'
import type { AxiosError } from 'axios'
import { format, parseISO } from 'date-fns'
import { vi } from 'date-fns/locale'
import { useAuthStore }        from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { useWmsFilterStore }  from '@/stores/wmsFilterStore'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { TableSkeleton }       from '@/components/shared/TableSkeleton'
import { EmptyState }          from '@/components/shared/EmptyState'
import { Button }              from '@/components/ui/button'
import { Input }               from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { FormSheet } from '@/components/shared/FormSheet'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { Label }               from '@/components/ui/label'
import {
  useInboundOrders, useCreateInboundOrder, useCreateInboundGroup, useUploadInboundGroup, useInboundGroupActs,
  useInboundOrdersPaged, useInboundSummary, useInboundFacets, inboundListParamsOf,
  useWarehouses, useMaterials, useMaterialsByCodes, fetchMaterialsByCodes, type MaterialLite, useLocationsReal, useLocationsByIds, useImportShifts,
  useWarehouseZones,
  useActiveGateRegistrations, useInboundPlanLines,
  useUpdateInboundOrder, useCancelInboundOrder, useTransportCompanies,
} from '@/api/hooks'
import { apiClient } from '@/api/client'
import { usePrefetchInboundOrders } from '@/offline/prefetchScanTargets'
import { useScopedWhTypes } from '@/hooks/useUserScope'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { SearchInput } from '@/components/shared/SearchInput'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SavedViews } from '@/components/shared/SavedViews'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { ListErrorBanner } from '@/components/shared/ListErrorBanner'
import { PagerNav, ListFooter } from '@/components/shared/ListPager'
import { useColumnResize } from '@/components/shared/useColumnResize'
import { Badge } from '@/components/ui/badge'
import { rowText, statusText, type RowStatusKey } from '@/lib/rowStatus'
import { WarehouseSingleSelect } from '@/components/shared/WarehouseSingleSelect'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { LocationScanButton } from '@/components/wms/LocationScanButton'
import { PutawayOption } from '@/components/wms/PutawayOption'
import { LocationContents } from '@/components/wms/LocationContents'
import { putawayViolationOf, type PutawayHint } from '@/utils/putaway'
import { PutawayViolationBox } from '@/components/wms/PutawayGate'
import { sameLegacyNccGroup } from '@/utils/inboundGroup'
import { InboundScanSheetById } from '@/components/wms/InboundScanSheet'
import { useInboundTabs } from '@/components/wms/InboundTabs'
import InboundUploads from '@/pages/wms/InboundUploads'
import type { InboundOrder } from '@/types'
import { unlockAudio } from '@/utils/audio'
import { qtyEntryText, qtyUnitLabel, qtyEntryDecimal, unitCodeOf, qtyFromEntryBase, qtySplit, hasEntry, qtyMainUnits, matUnitsOf, QTY_CONVERTED_LABEL, QTY_CONVERTED_TIP, type MatUnits } from '@/utils/qtyUnits'
import { QtyPackHintLine } from '@/components/shared/QtyText'
import { pasteGrid, pasteNum, pasteProblems } from '@/utils/excelPaste'
import { inboundProgressOf, receiptProgressOf, type InboundProgressInfo } from '@/utils/inboundProgress'
import { QtyInput } from '@/components/shared/QtyInput'
import { isQtyLike } from '@/utils/inventoryMode'
import { useActiveInboundStore } from '@/stores/activeInboundStore'
import { temCycleHeader } from '@/utils/cargoCategory'
import { useIsNccAt } from '@/hooks/useWhTypeMeta'

const TODAY = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })   // 00:00–07:00 sáng VN: UTC vẫn là hôm qua → filter/min lệch ngày

interface LocationWithCapacity {
  id: string
  location_code: string
  sub_code: string
  sub_type: string | null
  categories: string[] | null
  max_pallets: number
  used_slots: number
  has_same_material?: boolean
  putaway?: PutawayHint | null
}

const normCatFe = (c: string) => c === 'TP' ? 'Thành phẩm' : c === 'BAO_BI' ? 'Bao bì' : c


// ─── Edit row type (used by CreateOrderDialog in edit mode) ──────────────

type EditRow = {
  id: string; material_id: string; materialCode: string; matName: string
  locationCode: string; palletCount: number
  planned_cartons: number | null; notes: string; toCancel: boolean
  mat_units: MatUnits | null   // BASE UNIT: ô SL dự kiến 2 khung Thùng + Hộp
}

// ─── Create order dialog ─────────────────────────────────────

type MatItem = { id: string; material_code: string; short_name: string | null; material_description: string; supplier_shelf_life_overrides?: { transport_company_id: string; shelf_life_days: number }[] | null }

type NccMatRow = {
  material_code: string; material_id: string
  mat_name: string; mat_unit: string
  unit_input: string; planned_qty: string
  // BASE UNIT: units của mã để ô SL dự kiến hiện 2 khung Thùng + Hộp (null → 1 ô như cũ)
  mat_units: MatUnits | null
}
const emptyNccRow = (): NccMatRow => ({
  material_code: '', material_id: '', mat_name: '', mat_unit: '', unit_input: '', planned_qty: '', mat_units: null,
})
// matUnitsOf (utils/qtyUnits): giữ cả id / mã / quy cách gợi ý — ô SL của mã đường / bột hiện "50 bao"

// Dòng danh sách hàng NCC — memo hóa để gõ ô nào chỉ render lại dòng đó
// (trước đây mỗi phím gõ re-render toàn bộ N dòng → form chậm khi paste nhiều dòng)
const NccRowItem = React.memo(function NccRowItem({
  row, idx, isDup, noType, dropdownOpen, planMatIds,
  onCodeChange, onCodePaste, onQtyPaste, onField, onRemove,
  onDropdownFocus, onDropdownBlur, onSelectMat, getMatches,
}: {
  row: NccMatRow; idx: number; isDup: boolean; noType: boolean; dropdownOpen: boolean
  planMatIds: Set<string>
  onCodeChange: (idx: number, code: string) => void
  onCodePaste: (idx: number, e: React.ClipboardEvent) => void
  onQtyPaste: (idx: number, e: React.ClipboardEvent, part: 'entry' | 'base') => void
  onField: (idx: number, field: 'unit_input' | 'planned_qty', val: string) => void
  onRemove: (idx: number) => void
  onDropdownFocus: (idx: number) => void
  onDropdownBlur: (idx: number) => void
  onSelectMat: (idx: number, m: MatItem) => void
  getMatches: (code: string) => MatItem[]
}) {
  const invalid      = row.material_code !== '' && !row.material_id
  const unitMismatch = row.unit_input && row.mat_unit && row.unit_input !== row.mat_unit
  return (
    <tr className={invalid ? 'bg-red-50' : isDup ? 'bg-amber-50' : ''}>
      <td className="px-1.5 py-1">
        <div className="relative">
          <input type="text" value={row.material_code}
            onChange={e => onCodeChange(idx, e.target.value)}
            onPaste={e => onCodePaste(idx, e)}
            onFocus={() => { if (!noType) onDropdownFocus(idx) }}
            onBlur={() => onDropdownBlur(idx)}
            disabled={noType}
            placeholder={noType ? 'Chọn loại kho trước' : 'Paste hoặc tìm mã'}
            className={`w-full h-7 px-1.5 text-[10px] font-mono border rounded focus:outline-none focus:ring-1 ${
              noType ? 'opacity-50 cursor-not-allowed bg-slate-50 border-slate-200' :
              invalid ? 'border-red-300 bg-red-50 focus:ring-red-400' : 'border-slate-200 bg-white focus:ring-blue-400'
            }`}
          />
          {dropdownOpen && !row.material_id && (() => {
            const matches = getMatches(row.material_code ?? '')
            return (
              <div className="absolute bottom-full left-0 z-[100] w-72 border rounded-md bg-white shadow-lg max-h-44 overflow-y-auto mb-1">
                {matches.length === 0
                  ? <p className="text-[10px] text-slate-400 px-2 py-2 text-center">Không tìm thấy</p>
                  : matches.map(m => (
                    <button key={m.id} type="button"
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => onSelectMat(idx, m)}
                      className="w-full text-left px-2 py-1.5 hover:bg-blue-50 flex items-center gap-2 border-b border-slate-50 last:border-0"
                    >
                      {planMatIds.has(m.id)
                        ? <span className="text-[8px] bg-green-100 text-green-700 px-1 py-0.5 rounded shrink-0">KH</span>
                        : planMatIds.size > 0
                          ? <span className="text-[8px] text-slate-300 w-5 shrink-0" />
                          : null
                      }
                      <span className="text-[10px] font-mono text-slate-700 shrink-0">{m.material_code}</span>
                      <span className="text-[10px] text-slate-500 truncate">{m.short_name}</span>
                    </button>
                  ))
                }
              </div>
            )
          })()}
        </div>
      </td>
      <td className="px-2 py-1">
        {row.mat_name
          ? <span className="text-[10px] text-slate-700">{row.mat_name}</span>
          : invalid ? <span className="text-[10px] text-red-400">Không tìm thấy</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </td>
      <td className="px-1.5 py-1">
        <div className="relative">
          <input type="text" value={row.unit_input}
            onChange={e => onField(idx, 'unit_input', e.target.value)}
            placeholder={row.mat_unit || '—'}
            className={`w-full h-7 px-1.5 text-[10px] border rounded text-center focus:outline-none focus:ring-1 ${
              unitMismatch ? 'border-amber-300 bg-amber-50 focus:ring-amber-400' : 'border-slate-200 bg-white focus:ring-blue-400'
            }`}
          />
          {unitMismatch && <span className="absolute -top-4 left-0 text-[8px] text-amber-500 whitespace-nowrap">KH: {row.mat_unit}</span>}
        </div>
      </td>
      {/* BASE UNIT tách 2 cột Thùng | Hộp (mã có entry); mã không entry → cột Hộp là ô base thập phân. value/onChange = BASE */}
      <td className="px-1.5 py-1 align-top" onPaste={e => onQtyPaste(idx, e, 'entry')}>
        <QtyInput compact part="entry" value={Math.max(0, Number(row.planned_qty) || 0)} mat={row.mat_units}
          onChange={b => onField(idx, 'planned_qty', String(b))} />
      </td>
      <td className="px-1.5 py-1 align-top" onPaste={e => onQtyPaste(idx, e, 'base')}>
        <QtyInput compact part="base" value={Math.max(0, Number(row.planned_qty) || 0)} mat={row.mat_units}
          onChange={b => onField(idx, 'planned_qty', String(b))} />
      </td>
      <td className="px-1 py-1 text-center">
        <button type="button" onClick={() => onRemove(idx)}
          className="text-slate-300 hover:text-red-500 transition-colors">
          <X className="h-3.5 w-3.5" />
        </button>
      </td>
    </tr>
  )
})

export function CreateOrderDialog({ open, onClose, editGroup, initialMode = 'FACTORY', onReturnCreated }: {
  open: boolean
  onClose: () => void
  editGroup?: InboundOrder[] | null
  initialMode?: 'FACTORY' | 'NCC' | 'MULTI' | 'RETURN'
  onReturnCreated?: (r: ReturnCreatedResult) => void
}) {
  const navigate  = useNavigate()
  const user      = useAuthStore((s) => s.user)
  const canPickWarehouse = user?.warehouse_scope === 'NATIONAL' || !user?.warehouse_id
  const dialogAllowedWhIds = user?.warehouse_scope !== 'NATIONAL' && user?.warehouse_ids?.length
    ? new Set(user.warehouse_ids) : null
  // Bối cảnh toàn cục ở Header → mặc định Kho/Loại kho khi tạo phiếu mới
  const gWh = useGlobalScopeStore(s => s.warehouseId)
  const gWt = useGlobalScopeStore(s => s.whType)
  const gWhOk = gWh && (!dialogAllowedWhIds || dialogAllowedWhIds.has(gWh)) ? gWh : ''

  // MULTI = "Nhập nhiều mã" (26/11); RETURN = "Hàng trả về" (gộp chung 1 FormSheet, không đóng/mở sheet kép khi đổi tab).
  const [sourceType,   setSourceType]   = useState<'FACTORY' | 'NCC' | 'MULTI' | 'RETURN'>('FACTORY')
  // Sửa nhóm "Nhập nhiều mã": NCC / vị trí lúc mở — đổi thì áp cho MỌI phiếu chưa quét của nhóm (user chốt 26/11)
  const origGroupLoc = useRef('')
  const origGroupNcc = useRef('')
  // Số chứng từ của phiếu chung (26/11, tùy chọn — số trên giấy / phiếu nội bộ); Sửa phiếu đổi được
  const [docNo, setDocNo] = useState('')
  const origDocNo = useRef('')
  const isTableMode = sourceType === 'NCC' || sourceType === 'MULTI'
  const [nccId,        setNccId]        = useState('')       // NCC chọn (bắt buộc khi Nhập NCC)
  const [showFactoryNcc, setShowFactoryNcc] = useState(false) // Nhập SX: bật chọn NCC (tùy chọn)
  const [warehouseId,  setWarehouseId]  = useState('')
  const [subType,      setSubType]      = useState('')
  const [materialId,   setMaterialId]   = useState('')
  const [locationId,   setLocationId]   = useState('')
  const [shiftId,      setShiftId]      = useState('')
  const [importDate,   setImportDate]   = useState(format(new Date(), 'yyyy-MM-dd'))
  const [notes,        setNotes]        = useState('')
  const [gateRegId,    setGateRegId]    = useState('')
  // NCC table
  const [nccRows,        setNccRows]        = useState<NccMatRow[]>([emptyNccRow()])
  const [nccSaving,      setNccSaving]      = useState(false)
  const [nccErr,         setNccErr]         = useState('')
  const [nccDropdownIdx, setNccDropdownIdx] = useState<number | null>(null)
  const [gateSpecial,      setGateSpecial]      = useState(false)   // mặc định CHỈ xe đang trong cổng; tích để xem cả xe đã ra (3 ngày)
  const [showGateDialog,   setShowGateDialog]   = useState(false)
  const [gateSearch,       setGateSearch]       = useState('')      // tìm xe trong dialog chọn xe cổng

  useEffect(() => {
    if (open) {
      if (editGroup?.length) {
        const first = editGroup[0]
        // nhóm NCC nay cũng là phiếu chung (26/11) ⇒ phân tab theo NGUỒN, không theo việc có receipt_group
        setSourceType(first.receipt_group && first.source_type !== 'NCC' ? 'MULTI' : 'NCC')
        setDocNo(first.receipt?.doc_no ?? ''); origDocNo.current = first.receipt?.doc_no ?? ''
        setWarehouseId((first as any).warehouse_id ?? user?.warehouse_id ?? user?.warehouse_ids?.[0] ?? '')
        setSubType(first.warehouse_type ?? '')
        setGateRegId((first as any).gate_registration_id ?? '')
        setImportDate(((first as any).import_date ?? '').slice(0, 10) || format(new Date(), 'yyyy-MM-dd'))
        setShiftId((first as any).shift_id ?? '')
        const grpLoc = first.receipt_group ? (editGroup.find(o => o.location_id)?.location_id ?? '') : ''
        setMaterialId(''); setLocationId(grpLoc)
        origGroupLoc.current = grpLoc; origGroupNcc.current = (first as { ncc_id?: string | null }).ncc_id ?? ''
        setNotes('')
        setNccId((first as any).ncc_id ?? ''); setShowFactoryNcc(false)
        setNccRows([emptyNccRow()]); setNccSaving(false); setNccErr(''); setNccDropdownIdx(null)
        setGateSpecial(false)
        setEditRows(editGroup.map(o => ({
          id:              o.id,
          material_id:     o.material_id ?? '',
          materialCode:    o.material?.material_code ?? '',
          matName:         o.material?.short_name ?? '',
          locationCode:    (o as any).location?.location_code ?? '',
          palletCount:     o._count.inventory_entries,
          planned_cartons: (o as any).planned_cartons != null ? Number((o as any).planned_cartons) : null,
          notes:           (o as any).notes ?? '',
          toCancel:        false,
          mat_units:       matUnitsOf(o.material),
        })))
      } else {
        setSourceType(initialMode)
        setWarehouseId(gWhOk || (user?.warehouse_id ?? user?.warehouse_ids?.[0] ?? ''))
        setSubType(gWt); setMaterialId('')
        setLocationId(''); setShiftId(shiftNow(shifts as ImportShift[])?.shift.id ?? '')   // ca theo giờ hiện tại; chưa khai giờ ca thì tự chọn
        setImportDate(format(new Date(), 'yyyy-MM-dd'))
        setNotes(''); setGateRegId('')
        setNccId(''); setShowFactoryNcc(false)
        setNccRows([emptyNccRow()]); setNccSaving(false); setNccErr(''); setNccDropdownIdx(null)
        setGateSpecial(false)
        setEditRows([])
        setDocNo(''); origDocNo.current = ''
      }
    }
    // CHỈ chạy khi mở form (C139): bản cũ phụ thuộc cả user.warehouse_ids — /me làm mới 5' một lần + mỗi lần quay lại cửa sổ
    // ⇒ form đang khai tự xóa về tab đầu, mất hết dòng. Kho mặc định khi user nạp muộn đã có effect riêng bên dưới.
  }, [open]) // eslint-disable-line

  const { data: warehouses = [] } = useWarehouses(true)
  const { data: shifts     = [] } = useImportShifts()
  const { data: allCompanies = [] } = useTransportCompanies(true)
  const nccList = (allCompanies as { id: string; name: string; type?: string }[]).filter(c => c.type === 'NCC')

  // Theo rule giống Xuất: luôn lấy gate INBOUND trong 3 ngày (không lọc status ở server),
  // lọc client: mặc định CHỈ xe đang trong cổng (status='IN', chưa ra); tích "Trường hợp đặc biệt" → hiện cả xe đã ra.
  const gateFrom3 = importDate
    ? (() => { const d = new Date(importDate); d.setDate(d.getDate() - 3); return d.toISOString().slice(0, 10) })()
    : undefined
  const { data: activeGates = [] } = useActiveGateRegistrations(
    sourceType === 'NCC' && warehouseId && importDate
      ? { date_from: gateFrom3, date_to: importDate, warehouse_id: warehouseId, warehouse_type: subType || undefined, direction: 'INBOUND' }
      : undefined
  )
  const selectedGate    = (activeGates as any[]).find(g => g.id === gateRegId)
  const editModeGateInfo = editGroup?.length && gateRegId
    ? (editGroup[0] as any).gate_registration
    : null
  const displayGate = selectedGate ?? (editModeGateInfo?.id === gateRegId ? editModeGateInfo : null)
  const gateQ = gateSearch.trim().toLowerCase()
  const sortedGates = [...(activeGates as any[])]
    .filter(g => g.entry_at)                                              // chỉ xe đã vào cổng
    .filter(g => gateSpecial ? true : g.status === 'IN')                  // mặc định: chưa ra
    .filter(g => !gateQ || [g.license_plate, g.company_name_raw, g.driver_name, g.content]
      .some(v => (v ?? '').toLowerCase().includes(gateQ)))                // tìm biển số / ĐVVT / tài xế / nội dung
    .sort((a, b) => b.date.localeCompare(a.date) || a.registration_number - b.registration_number)
  // Lần = lượt thứ mấy của CÙNG (kho · loại xe · ngày · biển số) — cùng một xe vào nhiều lượt thì Lần 1,2,3…
  // Tính trên TẤT CẢ chuyến đã vào cổng (không lọc theo "đặc biệt") để Lần ổn định, không nhảy số.
  const gateLane: Map<string, number> = (() => {
    const cnt = new Map<string, number>()
    const m = new Map<string, number>()
    const keyOf = (g: any) => `${g.date}|${g.warehouse_id ?? ''}|${g.vehicle_type ?? ''}|${g.license_plate ?? ''}`
    const all = (activeGates as any[]).filter(g => g.entry_at)
      .sort((a, b) => a.date.localeCompare(b.date) || a.registration_number - b.registration_number)
    for (const g of all) {
      const c = (cnt.get(keyOf(g)) ?? 0) + 1
      cnt.set(keyOf(g), c)
      m.set(g.id, c)
    }
    return m
  })()
  // Phát hiện gate đã bị chiếm bởi phiếu nhập khác
  const sevenDaysAgo = importDate
    ? (() => { const d = new Date(importDate); d.setDate(d.getDate() - 7); return d.toISOString().slice(0, 10) })()
    : undefined
  const { data: recentOrders = [] } = useInboundOrders(
    sourceType === 'NCC' && warehouseId && importDate
      ? { warehouse_id: warehouseId, date_from: sevenDaysAgo, date_to: importDate }
      : undefined
  )
  // gate → các phiếu ĐÃ chiếm (kèm NCC): 1 lượt vào cho phép NHIỀU nhóm phiếu miễn KHÁC NCC
  // (xe ghép hàng nhiều NCC) — chỉ chặn tạo thêm nhóm CÙNG NCC (phải dùng "Sửa nhóm")
  const takenGateMap = new Map<string, { code: string; ncc_id: string | null }[]>()
  for (const o of recentOrders as any[]) {
    if (o.gate_registration_id) {
      const arr = takenGateMap.get(o.gate_registration_id) ?? []
      arr.push({ code: o.import_code ?? '?', ncc_id: o.ncc_id ?? null })
      takenGateMap.set(o.gate_registration_id, arr)
    }
  }

  const gateTmsOrderId: string | undefined = displayGate?.tms_order_id ?? undefined
  // Đơn KH gate link chỉ dùng được khi NCC đang chọn khớp NCC của gate (xe ghép nhiều NCC:
  // phiếu cho NCC thứ 2 phải tra KH theo (ngày, kho, NCC) thay vì đơn của NCC thứ nhất)
  const gateOrderUsable = !!gateTmsOrderId && (!nccId || displayGate?.company_id === nccId)
  const { data: planMaterials = [] } = useInboundPlanLines(
    sourceType === 'NCC'
      ? gateOrderUsable
        ? { tms_order_id: gateTmsOrderId }
        : warehouseId && importDate
          ? { date: importDate, warehouse_id: warehouseId }
          : undefined
      : undefined
  )
  const activePlanLines = useMemo(() =>
    (planMaterials as any[]).filter((m: any) =>
      m.status !== 'CANCELLED' && (!subType || !m.warehouse_type || m.warehouse_type === subType)
      // Luôn lọc theo NCC đã chọn — fallback theo (ngày, kho) không thì trộn KH của mọi NCC trong ngày
      && (!nccId || m.ncc_id === nccId)
    ), [planMaterials, subType, nccId])
  const planMatIds = useMemo(() =>
    new Set(activePlanLines.map((m: any) => m.material_id).filter(Boolean) as string[]),
    [activePlanLines]
  )

  // TÌM TRÊN SERVER (luật danh mục lớn): trước nạp TOÀN BỘ vị trí của kho — Bàu Bàng 1.517 vị trí
  // = 616KB + hàng chục round-trip. BE ưu tiên nhóm ★ "đang để dở cùng mã" vào các dòng trả về.
  // `category` phải đi TRÊN SERVER (user báo 17/08 "chỉ hiện vài vị trí, gõ tay mới ra ô khác"):
  // lọc Loại kho ở client trên 50 dòng đã cắt = mất gần hết danh sách — đúng lớp lỗi "lọc trên
  // list cắt cụt". Limit 300: kho cỡ thường thấy TRỌN danh sách (Ba Vì 236 ô), ★ trên đầu, ô bị
  // chặn xuống cuối (BE sort theo điểm) — kho nghìn ô vẫn cắt + tìm server.
  const [locTerm, setLocTerm] = useState('')
  const locTermDeb = useDebouncedValue(locTerm, 250)
  // ncc_id đi kèm để BE chấm được luật "không trộn NCC" (kho nào bật) — không có thì luật im lặng.
  const { data: locations = [] } = useLocationsReal(warehouseId
    ? { warehouse_id: warehouseId, category: subType || undefined,
        material_id: materialId || undefined, ncc_id: nccId || undefined,
        search: locTermDeb || undefined, limit: 300 }
    : undefined)
  const { data: locPicked = [] } = useLocationsByIds([locationId])
  const { data: zones     = [] } = useWarehouseZones(warehouseId || undefined)
  const allLocs = locations as LocationWithCapacity[]

  const { data: allWhTypes = [] } = useScopedWhTypes()
  const loaiKhoOpts = allWhTypes.map(t => t.value)
  const selectedZone = zones.find(z => z.name === subType)
  // ★ và thứ tự do BACKEND chấm theo quy tắc cất hàng của kho (utils/putaway.ts) — FE KHÔNG tự
  // tính lại. Trước 15/08 chỗ này tự đánh ★ + tự sort, lệch với bản của InboundDetail và với BE.
  // Loại kho đã lọc TRÊN SERVER (17/08) — filter dưới chỉ là lưới an toàn, thêm nhánh null
  // (vị trí chưa gán loại = dùng chung, khớp ngữ nghĩa server) để không cắt lại dòng server đã cho.
  const filteredLocs = useMemo(() => subType
    ? allLocs.filter(l => !l.categories?.length || l.categories.includes(subType) || (selectedZone && l.sub_code === selectedZone.code))
    : allLocs,
    [allLocs, subType, selectedZone])

  // Loại mã PHI HÀNG HÓA (chiết khấu/dịch vụ) khỏi picker chọn hàng nhập.
  // Tìm TRÊN SERVER + 50 dòng: loại kho nhiều nghìn mã thì không dội hết về trình duyệt.
  // `pickedMat` giữ mã đã chọn để nó không "biến mất" khi từ khóa đổi (server trả danh sách khác).
  const [matTerm, setMatTerm] = useState('')
  const [pickedMat, setPickedMat] = useState<MatItem | null>(null)
  const { data: materialsRaw    = [] } = useMaterials({ category: subType || undefined, search: matTerm || undefined, limit: 50 }, !!subType)
  const materials    = useMemo(() => materialsRaw.filter(m => !m.is_non_stock), [materialsRaw])

  // Người nhập mặc định = CHÍNH người đang đăng nhập. `user.id` ĐÃ LÀ id bảng Employee (authController
  // phát token từ Employee) — bản cũ đi vòng gọi /masterdata/employees?search=<tên> để tìm lại chính
  // mình, mà cửa đó đòi employees.view nên lái xe nâng/thủ kho nhận 403 và phiếu nhập ghi imported_by
  // RỖNG không ai thấy (đo 21/09 bằng vai thật). Không tra gì nữa: 0 request, không dính quyền.
  const importedByEmpId = user?.id ?? ''

  useEffect(() => {
    if (!open || warehouseId || !user?.warehouse_name || !warehouses.length) return
    const match = (warehouses as { id: string; name: string }[]).find(w => w.name === user.warehouse_name)
    if (match) setWarehouseId(match.id)
  }, [open, warehouses, user?.warehouse_name, warehouseId])

  const { mutate: createOrder, mutateAsync: createOrderAsync, isPending, error, reset: resetCreateOrder } = useCreateInboundOrder()
  const { mutateAsync: updateOrderAsync } = useUpdateInboundOrder()
  const { mutateAsync: cancelOrderAsync }  = useCancelInboundOrder()
  const { mutateAsync: createGroupAsync }  = useCreateInboundGroup()
  const { mutateAsync: uploadGroupAsync }  = useUploadInboundGroup()
  const { patch: patchGroup }              = useInboundGroupActs()
  const [showGroupUpload, setShowGroupUpload] = useState(false)
  // Kho theo dõi tồn bằng số lượng (QTY / QTY_DATE): mọi mã nhập tay, không cần vị trí — còn lại phải có vị trí mặc định
  const multiNeedsLoc = !isQtyLike((warehouses as { id: string; inventory_mode?: string | null }[]).find(w => w.id === warehouseId)?.inventory_mode)

  const [editRows, setEditRows] = useState<EditRow[]>([])

  // NCC helpers — KHÔNG nạp cả danh mục mã hàng nữa (2.740 mã ≈ 2,5MB, chục nghìn mã về sau):
  //  (a) dropdown chọn mã của DÒNG đang mở = tìm trên server, tối đa 50 dòng;
  //  (b) map code→mã hàng chỉ tra ĐÚNG những mã đang có trên form (dán Excel / gõ tay / nạp từ KH).
  const nccCodesOnForm = useMemo(() => [
    ...nccRows.map(r => r.material_code),
    ...editRows.map(r => r.materialCode),
  ].map(c => (c ?? '').trim().toUpperCase()).filter(Boolean), [nccRows, editRows])
  const { data: nccCodeMats = [] } = useMaterialsByCodes(nccCodesOnForm, isTableMode)

  const nccDropTerm = useDebouncedValue(
    nccDropdownIdx !== null ? (nccRows[nccDropdownIdx]?.material_code ?? '') : '', 250)
  const { data: nccDropMats = [] } = useMaterials(
    { category: subType || undefined, search: nccDropTerm || undefined, limit: 50 },
    isTableMode && nccDropdownIdx !== null,
  )

  const nccMatByCode = useMemo(() =>
    new Map([...nccCodeMats, ...nccDropMats].filter(m => !m.is_non_stock)
      .map(m => [String(m.material_code).trim().toUpperCase(), m] as const)),
    [nccCodeMats, nccDropMats]
  )

  // Server đã lọc theo từ khóa + loại kho; chỉ còn bỏ mã phi hàng hóa
  const filteredNccMats = useMemo(() =>
    nccDropMats.filter(m => !m.is_non_stock && (!subType || m.category === subType)),
    [nccDropMats, subType]
  )

  const nccDuplicateCodes = useMemo(() => {
    const seen = new Map<string, number>()
    // Sửa nhóm: tính cả mã đang có trong nhóm (editRows chưa hủy) → thêm dòng mới trùng mã cũ cũng bị bắt
    for (const er of editRows) {
      if (!er.toCancel && er.materialCode) seen.set(er.materialCode, (seen.get(er.materialCode) ?? 0) + 1)
    }
    for (const r of nccRows) {
      if (r.material_code) seen.set(r.material_code, (seen.get(r.material_code) ?? 0) + 1)
    }
    return new Set([...seen.entries()].filter(([, n]) => n > 1).map(([c]) => c))
  }, [nccRows, editRows])

  // Mã (đã tra) → dòng bảng; mã phi hàng hóa / khác loại kho đang chọn = không nhận (dòng đỏ "Không tìm thấy")
  const nccRowOf = useCallback((code: string, found: MaterialLite | null | undefined): NccMatRow => {
    const valid = found && !found.is_non_stock && (!subType || found.category === subType) ? found : null
    return { material_code: code, material_id: valid?.id ?? '', mat_name: valid?.short_name ?? '', mat_unit: unitCodeOf(valid), unit_input: unitCodeOf(valid), planned_qty: '', mat_units: matUnitsOf(valid) }
  }, [subType])
  const nccRowsRef = useRef(nccRows)
  nccRowsRef.current = nccRows
  const qc = useQueryClient()

  const handleNccMatCodeChange = useCallback((idx: number, code: string) => {
    const found = nccMatByCode.get(code.trim().toUpperCase())
    const valid = found && (!subType || found.category === subType) ? found : null
    setNccRows(prev => prev.map((r, i) => i !== idx ? r : {
      ...r, material_code: code,
      material_id: valid?.id ?? '', mat_name: valid?.short_name ?? '',
      mat_unit: unitCodeOf(valid), unit_input: valid ? unitCodeOf(valid) : r.unit_input,
      mat_units: matUnitsOf(valid),
    }))
  }, [nccMatByCode, subType])

  // DÁN TỪ EXCEL vào ô Mã hàng (user 26/11 "paste ko paste đc số lượng, mới chỉ paste đc mã"): khối
  // Mã hàng | Số thùng | Số lẻ — cùng thứ tự cột file mẫu "Nạp Excel" và form Xuất kho; dán 2 cột Mã | SL cũng được
  // (mã tính KG / L / cái: số đó là đơn vị gốc). Số lượng quy đổi theo hệ số của mã ⇒ TRA MÃ TRÊN SERVER rồi mới điền
  // (điền trước rồi vá sau là ra số sai). preventDefault TRƯỚC await — sau await trình duyệt đã dán xong.
  const handleNccMatCodePaste = useCallback(async (idx: number, e: React.ClipboardEvent) => {
    const grid = pasteGrid(e.clipboardData.getData('text'))?.filter(c => c[0])
    if (!grid?.length) return                    // một ô đơn: trình duyệt tự dán, ô mã tự tra như gõ tay
    e.preventDefault()
    setNccDropdownIdx(null)
    const matMap = await fetchMaterialsByCodes(qc, grid.map(c => c[0]))
    const matRows = grid.map(cols => nccRowOf(cols[0], matMap.get(cols[0].toUpperCase())))
    const newRows = grid.map((cols, i) => {
      const row = matRows[i], kind = { whole: hasEntry(row.mat_units) }
      const qty = qtyFromEntryBase(pasteNum(cols[1], kind), pasteNum(cols[2], kind), row.mat_units)
      return qty > 0 ? { ...row, planned_qty: String(qty) } : row
    })
    setNccErr(pasteProblems(grid, i => { const kind = { whole: hasEntry(matRows[i].mat_units) }; return [[1, 'Thùng', kind], [2, 'Số lẻ', kind]] }))
    setNccRows(prev => {
      const before = prev.slice(0, idx)
      const after  = prev.slice(idx + 1).filter(r => r.material_code !== '')
      return [...before, ...newRows, ...after]
    })
  }, [qc, nccRowOf])

  const selectNccMatFromDropdown = useCallback((idx: number, m: any) => {
    setNccRows(prev => prev.map((r, i) => i !== idx ? r : {
      ...r, material_code: m.material_code, material_id: m.id,
      mat_name: m.short_name ?? '', mat_unit: unitCodeOf(m), unit_input: unitCodeOf(m),
      mat_units: matUnitsOf(m),
    }))
    setNccDropdownIdx(null)
  }, [])

  // Danh sách gợi ý đã do SERVER lọc theo từ khóa của dòng đang mở → không lọc lại ở client
  const getNccDropdownMatches = useCallback((code: string) => {
    const filtered = filteredNccMats.slice(0, code ? 10 : 12)
    if (planMatIds.size === 0) return filtered
    return [...filtered].sort((a, b) => (planMatIds.has(b.id) ? 1 : 0) - (planMatIds.has(a.id) ? 1 : 0))
  }, [filteredNccMats, planMatIds])

  // Mã vừa dán/gõ được tra BẤT ĐỒNG BỘ → có kết quả thì điền tên + ĐVT + hệ số vào dòng.
  // (Trước đây map có sẵn vì cả danh mục nằm trong trình duyệt.)
  useEffect(() => {
    if (!isTableMode || nccMatByCode.size === 0) return
    setNccRows(prev => {
      let changed = false
      const next = prev.map(r => {
        if (!r.material_code || (r.material_id && r.mat_units)) return r
        const found = nccMatByCode.get(r.material_code.trim().toUpperCase())
        const valid = found && (!subType || found.category === subType) ? found : null
        if (!valid) return r
        changed = true
        return {
          ...r, material_id: valid.id, mat_name: valid.short_name ?? '',
          mat_unit: unitCodeOf(valid), unit_input: r.unit_input || unitCodeOf(valid),
          mat_units: matUnitsOf(valid),
        }
      })
      return changed ? next : prev
    })
  }, [nccMatByCode, subType, sourceType])

  // Dán CỘT số lượng từ Excel vào ô Thùng hoặc ô Lẻ: điền xuống từ dòng đang dán, chỉ thay phần của cột đó
  // (dán 2 cột Thùng | Lẻ vào ô Thùng thì nhận cả hai). Thùng → đơn vị gốc qua hệ số của mã — bản cũ ghi thẳng
  // số dán làm đơn vị gốc (dán 10 thùng thành 10 hộp) và ô Lẻ không nhận dán nhiều dòng.
  const handleNccQtyPaste = useCallback(async (idx: number, e: React.ClipboardEvent, part: 'entry' | 'base') => {
    const grid = pasteGrid(e.clipboardData.getData('text'))
    if (!grid?.length) return
    e.preventDefault()
    // dòng có mã mà chưa có hệ số (mã vừa gõ, đang tra) → tra trước, không thì số quy đổi sai
    const need = nccRowsRef.current.slice(idx, idx + grid.length).filter(r => r.material_code && !r.mat_units).map(r => r.material_code)
    const matMap = need.length ? await fetchMaterialsByCodes(qc, need) : new Map<string, MaterialLite>()
    const kindOf = (r?: { material_code: string; mat_units: MatUnits | null }) => ({ whole: hasEntry(r?.mat_units ?? matMap.get(r?.material_code.trim().toUpperCase() ?? '')) })
    setNccErr(pasteProblems(grid, i => {
      const kind = kindOf(nccRowsRef.current[idx + i])
      return part === 'entry' ? [[0, 'Thùng', kind], [1, 'Số lẻ', kind]] : [[0, 'Số lẻ', kind]]
    }))
    setNccRows(prev => prev.map((r, i) => {
      const cols = grid[i - idx]
      if (i < idx || !cols) return r
      const fill = r.mat_units ? null : nccRowOf(r.material_code, matMap.get(r.material_code.trim().toUpperCase()))
      const u = r.mat_units ?? fill?.mat_units ?? null
      const cur = qtySplit(Math.max(0, Number(r.planned_qty) || 0), u), kind = kindOf(r)
      const qty = part === 'entry'
        ? qtyFromEntryBase(pasteNum(cols[0], kind), cols.length > 1 ? pasteNum(cols[1], kind) : hasEntry(u) ? cur.base : 0, u)
        : qtyFromEntryBase(cur.entry, pasteNum(cols[0], kind), u)
      const base = fill?.material_id ? { ...r, ...fill, material_code: r.material_code, unit_input: r.unit_input || fill.unit_input } : r
      return { ...base, planned_qty: qty > 0 ? String(qty) : '' }
    }))
  }, [qc, nccRowOf])

  const handleNccDropdownFocus = useCallback((idx: number) => setNccDropdownIdx(idx), [])
  const handleNccDropdownBlur  = useCallback((idx: number) => {
    setTimeout(() => setNccDropdownIdx(prev => prev === idx ? null : prev), 150)
  }, [])

  const setNccRowField = useCallback((idx: number, field: 'unit_input' | 'planned_qty', val: string) => {
    setNccRows(prev => prev.map((r, i) => i !== idx ? r : { ...r, [field]: val }))
  }, [])

  function addNccRow()    { setNccRows(prev => [...prev, emptyNccRow()]) }
  const removeNccRow = useCallback((idx: number) => {
    setNccRows(prev => prev.length === 1 ? [emptyNccRow()] : prev.filter((_, i) => i !== idx))
  }, [])
  function loadFromPlan() {
    const existingIds = editGroup?.length
      ? new Set(editRows.map(r => r.material_id).filter(Boolean))
      : new Set<string>()
    // KH có thể nhiều dòng cùng mã (PO bổ sung / PO line) — phiếu nhập chỉ 1 dòng/mã nên GỘP SL.
    // KH gốc vẫn giữ nguyên từng PO; báo cáo KH vs thực tế cộng theo mã nên vẫn khớp.
    const merged = new Map<string, { line: any; qty: number }>()
    for (const m of activePlanLines as any[]) {
      if (!m.material_id || (editGroup?.length && existingIds.has(m.material_id))) continue
      const qty = Number(m.planned_boxes) || 0
      const prev = merged.get(m.material_id)
      if (prev) prev.qty += qty
      else merged.set(m.material_id, { line: m, qty })
    }
    setNccRows([...merged.values()].map(({ line: m, qty }) => {
      const fullMat = nccMatByCode.get((m.material?.material_code ?? '').trim().toUpperCase()) ?? m.material
      const unit = unitCodeOf(fullMat) || unitCodeOf(m.material)
      return {
        material_code: m.material?.material_code ?? '',
        material_id:   m.material_id ?? '',
        mat_name:      m.material?.short_name ?? '',
        mat_unit:      unit,
        unit_input:    unit,
        planned_qty:   qty > 0 ? String(qty) : '',
        mat_units:     matUnitsOf(fullMat),
      }
    }))
  }

  // Kho BẮT BUỘC cất đúng quy tắc mà vị trí mặc định vi phạm (422 PUTAWAY_VIOLATION ở cửa tạo / sửa nhóm) ⇒ hộp hai lối thoát:
  // chọn vị trí khác, hoặc người có quyền chọn lý do rồi lưu lại kèm putaway_override_reason (bản cũ không gửi ⇒ người có quyền cũng kẹt)
  const [multiPutBlock, setMultiPutBlock] = useState<string | null>(null)
  const canPutawayOverride = can(user?.module_permissions as ModulePermissions | null ?? null, 'inbound', 'putaway_override')
  useEffect(() => { setMultiPutBlock(null) }, [open, locationId, nccId])   // đổi vị trí / NCC = kết luận chặn cũ hết hiệu lực

  // ── NHẬP NHIỀU MÃ (26/11): MỘT request tạo cả nhóm (kiểm hết rồi ghi một lô — một dòng lỗi là không tạo gì);
  // Sửa nhóm = cập nhật / hủy dòng sẵn có như nhóm NCC + thêm mã mới vào CÙNG nhóm qua cửa nhóm.
  // overrideReason: lý do duyệt cất khác quy tắc — truyền THẲNG từ nút lý do (không đọc state trong cùng lượt render).
  // Lưu lại sau khi một bước giữa chừng bị từ chối KHÔNG làm lại bước đã xong (đổi vị trí nhóm, huỷ dòng — dòng đã huỷ là đã xoá).
  async function handleMultiSubmit(overrideReason?: string) {
    const editing = !!editGroup?.length
    const group = editing ? (editGroup![0].receipt_group ?? null) : null
    if (!warehouseId) { setNccErr('Vui lòng chọn Kho'); return }
    if (!subType)     { setNccErr('Vui lòng chọn Loại kho'); return }
    if (!shiftId)     { setNccErr('Vui lòng chọn Ca nhập'); return }
    if (!importDate)  { setNccErr('Vui lòng chọn Ngày nhập'); return }
    if (nccDuplicateCodes.size > 0) { setNccErr(`Mã hàng bị trùng: ${[...nccDuplicateCodes].join(', ')}`); return }
    const invalidRows = nccRows.filter(r => r.material_code.trim() && !r.material_id)
    if (invalidRows.length) { setNccErr(`Mã hàng không hợp lệ (chưa khớp danh mục): ${invalidRows.map(r => r.material_code).join(', ')}`); return }
    const validRows = nccRows.filter(r => r.material_id)
    if (!editing && !validRows.length) { setNccErr('Vui lòng nhập ít nhất 1 mã hàng hợp lệ'); return }
    const noQtyRows = validRows.filter(r => !r.planned_qty || Number(r.planned_qty) <= 0)
    if (noQtyRows.length) { setNccErr(`Thiếu số lượng ở mã: ${noQtyRows.map(r => r.material_code).join(', ')}`); return }
    if (validRows.length && multiNeedsLoc && !locationId) { setNccErr('Vui lòng chọn Vị trí mặc định cho phiếu'); return }
    setNccSaving(true); setNccErr('')
    try {
      if (editing && group) {
        const locChanged = !!locationId && locationId !== origGroupLoc.current
        const nccChanged = (nccId || '') !== origGroupNcc.current
        const docChanged = docNo.trim() !== origDocNo.current
        if (locChanged || nccChanged || docChanged) {
          await patchGroup.mutateAsync({ group, ...(locChanged ? { location_id: locationId } : {}), ...(nccChanged ? { ncc_id: nccId || null } : {}),
            ...(docChanged ? { doc_no: docNo.trim() || null } : {}),
            ...(locChanged && overrideReason ? { putaway_override_reason: overrideReason } : {}) })
          // đã ghi ⇒ mốc so sánh mới, lưu lại lần sau không đổi lại lần nữa
          if (locChanged) origGroupLoc.current = locationId
          if (nccChanged) origGroupNcc.current = nccId || ''
          if (docChanged) origDocNo.current = docNo.trim()
        }
      }
      if (editing) {
        await Promise.all(editRows.filter(r => !r.toCancel).map(r =>
          updateOrderAsync({ id: r.id, import_date: importDate, shift_id: shiftId, notes: r.notes, planned_cartons: r.planned_cartons ?? undefined })))
        const cancelIds = new Set(editRows.filter(r => r.toCancel && r.palletCount === 0).map(r => r.id))
        await Promise.all([...cancelIds].map(id => cancelOrderAsync(id)))
        if (cancelIds.size) setEditRows(prev => prev.filter(r => !cancelIds.has(r.id)))   // phiếu huỷ là đã xoá — lưu lại không huỷ lần hai (404)
      }
      let newGroup: string | null = null
      if (validRows.length) {
        const res = await createGroupAsync({
          warehouse_id: warehouseId, warehouse_type: subType, import_date: importDate, shift_id: shiftId,
          location_id: locationId || null, notes: notes || null, ncc_id: nccId || null, receipt_group: group,
          doc_no: group ? undefined : (docNo.trim() || null),
          ...(overrideReason ? { putaway_override_reason: overrideReason } : {}),
          lines: validRows.map(r => ({ material_id: r.material_id, planned_cartons: Number(r.planned_qty) })),
        })
        newGroup = res.receipt_group ?? null
      }
      onClose()
      if (!editing && newGroup) navigate(`/wms/inbound/phieu/${newGroup}`)   // mở phiếu chung — một nút Quét cho mọi mã
    } catch (e) {
      const violation = putawayViolationOf(e)
      if (violation) { setMultiPutBlock(violation); setNccErr('') }
      else {
        setMultiPutBlock(null)
        const msg = (e as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message
        setNccErr(msg ?? 'Lỗi tạo nhóm phiếu')
      }
    } finally {
      setNccSaving(false)
    }
  }

  async function handleNccSubmit() {
    if (sourceType === 'MULTI') return handleMultiSubmit()
    if (editGroup?.length) {
      if (!warehouseId) { setNccErr('Vui lòng chọn Kho'); return }
      if (!shiftId)     { setNccErr('Vui lòng chọn Ca nhập'); return }
      if (!importDate)  { setNccErr('Vui lòng chọn Ngày nhập'); return }
      if (nccDuplicateCodes.size > 0) { setNccErr(`Mã hàng bị trùng (đã có trong nhóm): ${[...nccDuplicateCodes].join(', ')}`); return }
      // Dòng THÊM MỚI: gõ mã không khớp danh mục / có mã nhưng thiếu số lượng → chặn TRƯỚC khi lưu
      {
        const invalidNew = nccRows.filter(r => r.material_code.trim() && !r.material_id)
        if (invalidNew.length) { setNccErr(`Mã hàng không hợp lệ (chưa khớp danh mục): ${invalidNew.map(r => r.material_code).join(', ')}`); return }
        const noQtyNew = nccRows.filter(r => r.material_id && (!r.planned_qty || Number(r.planned_qty) <= 0))
        if (noQtyNew.length) { setNccErr(`Thiếu số lượng ở mã: ${noQtyNew.map(r => r.material_code).join(', ')}`); return }
      }
      setNccSaving(true); setNccErr('')
      try {
        await Promise.all(
          editRows.filter(r => !r.toCancel).map(r =>
            updateOrderAsync({ id: r.id, import_date: importDate, shift_id: shiftId,
              notes: r.notes, planned_cartons: r.planned_cartons ?? undefined })
          )
        )
        await Promise.all(
          editRows.filter(r => r.toCancel && r.palletCount === 0).map(r => cancelOrderAsync(r.id))
        )
        const validNew = nccRows.filter(r => r.material_id)
        const rg = editGroup[0].receipt_group ?? null
        if (rg && docNo.trim() !== origDocNo.current) await patchGroup.mutateAsync({ group: rg, doc_no: docNo.trim() || null })
        if (rg && validNew.length) {
          await createGroupAsync({
            warehouse_id: warehouseId, warehouse_type: subType || editGroup[0].warehouse_type || '', import_date: importDate, shift_id: shiftId,
            notes: notes || null, ncc_id: nccId || null, receipt_group: rg, source_type: 'NCC', gate_registration_id: gateRegId || null,
            lines: validNew.map(r => ({ material_id: r.material_id, planned_cartons: Number(r.planned_qty) })),
          })
        } else if (validNew.length) {
          await Promise.all(validNew.map(r => createOrderAsync({
            warehouse_id: warehouseId, material_id: r.material_id,
            shift_id: shiftId || undefined, import_date: importDate,
            notes: notes || undefined, imported_by: importedByEmpId || undefined,
            source_type: 'NCC', warehouse_type: subType || undefined,
            gate_registration_id: gateRegId || undefined,
            planned_cartons: r.planned_qty ? Number(r.planned_qty) : undefined,
            ncc_id: nccId || undefined,
          })))
        }
        onClose()
      } catch (e) {
        const msg = (e as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message
        setNccErr(msg ?? 'Lỗi lưu nhóm phiếu')
      } finally {
        setNccSaving(false)
      }
      return
    }
    if (!warehouseId) { setNccErr('Vui lòng chọn Kho'); return }
    if (!subType)     { setNccErr('Vui lòng chọn Loại kho'); return }
    if (!gateRegId)   { setNccErr('Vui lòng chọn Xe đang vào cổng'); return }
    if (!shiftId)     { setNccErr('Vui lòng chọn Ca nhập'); return }
    if (!importDate)  { setNccErr('Vui lòng chọn Ngày nhập'); return }
    if (!nccId)       { setNccErr('Vui lòng chọn Nhà cung cấp (NCC)'); return }
    // 1 lượt vào cổng = 1 nhóm phiếu / MỖI NCC — cùng NCC đã có nhóm thì phải "Sửa nhóm" (khác NCC = xe ghép, cho tạo)
    const takenSameNcc = (takenGateMap.get(gateRegId) ?? []).filter(t => t.ncc_id && t.ncc_id === nccId)
    if (takenSameNcc.length) {
      setNccErr(`NCC này đã có phiếu ${[...new Set(takenSameNcc.map(t => t.code))].join(', ')} trên lượt xe này — mở phiếu đó và dùng "Sửa nhóm" để thêm hàng`)
      return
    }
    // Gõ mã không khớp danh mục → chặn (không bỏ qua im lặng)
    const invalidRows = nccRows.filter(r => r.material_code.trim() && !r.material_id)
    if (invalidRows.length) { setNccErr(`Mã hàng không hợp lệ (chưa khớp danh mục): ${invalidRows.map(r => r.material_code).join(', ')}`); return }
    const validRows = nccRows.filter(r => r.material_id)
    if (!validRows.length) { setNccErr('Vui lòng nhập ít nhất 1 mã hàng hợp lệ'); return }
    // Mỗi mã phải có số lượng > 0
    const noQtyRows = validRows.filter(r => !r.planned_qty || Number(r.planned_qty) <= 0)
    if (noQtyRows.length) { setNccErr(`Thiếu số lượng ở mã: ${noQtyRows.map(r => r.material_code).join(', ')}`); return }
    const dupCodes = new Set<string>()
    const seenCodes = new Set<string>()
    for (const r of validRows) {
      if (seenCodes.has(r.material_code)) dupCodes.add(r.material_code)
      seenCodes.add(r.material_code)
    }
    if (dupCodes.size > 0) { setNccErr(`Mã hàng bị trùng: ${[...dupCodes].join(', ')}`); return }
    setNccSaving(true); setNccErr('')
    try {
      // PHIẾU CHUNG (26/11 — user chốt: nhóm NCC cũng là một phiếu nhiều mã): một request, kiểm hết rồi ghi một lô
      const res = await createGroupAsync({
        warehouse_id: warehouseId, warehouse_type: subType, import_date: importDate, shift_id: shiftId,
        notes: notes || null, ncc_id: nccId, source_type: 'NCC', gate_registration_id: gateRegId, doc_no: docNo.trim() || null,
        lines: validRows.map(r => ({ material_id: r.material_id, planned_cartons: Number(r.planned_qty) })),
      })
      onClose()
      if (res.receipt_group) navigate(`/wms/inbound/phieu/${res.receipt_group}`)
    } catch (e) {
      const msg = (e as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message
      setNccErr(msg ?? 'Lỗi tạo phiếu')
    } finally {
      setNccSaving(false)
    }
  }

  const selectedMat   = (materials as MatItem[]).find(m => m.id === materialId)
    ?? (pickedMat?.id === materialId ? pickedMat : undefined)
  // Nhập SX cho phép cả mã no-QR (POSM/Loscam, nhập tồn đầu). No-QR hiệu lực = mã no_qr_tracking HOẶC kho QTY
  // → backend tự bỏ vị trí + nhập số lượng thủ công ở trang chi tiết, nên form không bắt buộc chọn Vị trí.
  const factoryNoQr   = (([...materials, ...(pickedMat ? [pickedMat] : [])] as any[]).find(m => m.id === materialId)?.no_qr_tracking === true)
    || isQtyLike((warehouses as any[]).find(w => w.id === warehouseId)?.inventory_mode)

  // Bấm đúp "Tạo phiếu" (22/12): isPending chỉ khoá nút ở lượt vẽ sau, hai cú bấm sát nhau vẫn lọt ⇒ hai phiếu. Khoá bằng ref, tức thì.
  const creatingRef = useRef(false)
  // overrideReason: lý do duyệt cất khác quy tắc khi vị trí của phiếu bị kho chặn (cùng hộp với Nhập nhiều mã) — truyền THẲNG từ nút lý do
  function handleFactorySubmit(overrideReason?: string) {
    if (!warehouseId || !subType || !materialId || (!factoryNoQr && !locationId) || !shiftId || !importDate) return
    if (creatingRef.current) return
    creatingRef.current = true
    createOrder(
      { warehouse_id: warehouseId, material_id: materialId, location_id: factoryNoQr ? undefined : (locationId || undefined),
        shift_id: shiftId || undefined, import_date: importDate, notes: notes || undefined,
        imported_by: importedByEmpId || undefined, source_type: 'FACTORY', warehouse_type: subType || undefined,
        ncc_id: (showFactoryNcc && nccId) ? nccId : undefined,
        ...(overrideReason ? { putaway_override_reason: overrideReason } : {}) },
      { onSuccess: (data) => { onClose(); navigate(`/wms/inbound/${data.order.id}`) },
        onSettled: () => { creatingRef.current = false } }
    )
  }

  const factoryPutBlock = putawayViolationOf(error)
  const apiError      = (error as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message
  const returnForm = useInboundReturnForm({
    active: open && !editGroup?.length && sourceType === 'RETURN',
    onCreated: r => { onReturnCreated?.(r) },
  })

  const nccValidCount = nccRows.filter(r => r.material_id).length

  return (
    <FormSheet
      open={open} onClose={onClose}
      title={editGroup?.length ? (sourceType === 'MULTI' ? 'Sửa nhóm phiếu' : 'Sửa nhóm phiếu NCC') : 'Tạo phiếu nhập kho'}
      size={sourceType === 'FACTORY' ? 'md' : 'lg'}
      footer={<>
        <Button variant="outline" size="sm" className="h-11 sm:h-9 px-4 text-xs" onClick={onClose} disabled={returnForm.isPending}>Hủy</Button>
        {sourceType === 'RETURN' ? (
          <Button size="sm" className="h-11 sm:h-9 px-4 text-xs" onClick={() => void returnForm.save()} disabled={!returnForm.canSave || returnForm.isPending}>
            {returnForm.isPending ? 'Đang lập…' : `Lập phiếu nhập trả${returnForm.totalRows ? ` (${returnForm.totalRows} dòng)` : ''}`}
          </Button>
        ) : sourceType === 'FACTORY' ? (
          <Button size="sm" className="h-11 sm:h-9 px-4 text-xs" onClick={() => handleFactorySubmit()}
            disabled={!warehouseId || !subType || !materialId || (!factoryNoQr && !locationId) || isPending}>
            {isPending ? 'Đang tạo...' : 'Tạo phiếu'}
          </Button>
        ) : editGroup?.length ? (
          <Button size="sm" className="h-11 sm:h-9 px-4 text-xs" onClick={handleNccSubmit} disabled={nccSaving || nccDuplicateCodes.size > 0}>
            {nccSaving ? 'Đang lưu…' : 'Lưu nhóm'}
          </Button>
        ) : (
          <Button size="sm" className="h-11 sm:h-9 px-4 text-xs" onClick={handleNccSubmit} disabled={nccSaving || nccValidCount === 0 || nccDuplicateCodes.size > 0}>
            {nccSaving ? 'Đang tạo...' : nccValidCount > 0 ? `Tạo ${nccValidCount} phiếu nhập` : 'Tạo phiếu'}
          </Button>
        )}
      </>}
    >

        <div className="space-y-3">
          {/* Tab toggle — cả 4 loại phiếu trong CÙNG 1 FormSheet, không đóng/mở sheet kép */}
          {!editGroup?.length && (
            <div className="flex rounded-lg border overflow-hidden">
              {(['FACTORY', 'NCC', 'MULTI', ...(onReturnCreated ? (['RETURN'] as const) : [])] as const).map(t => (
                <button key={t} type="button"
                  onClick={() => {
                    setSourceType(t)
                    if (t !== 'RETURN') {
                      setGateRegId(''); setMaterialId(''); setLocationId(''); setNccId(''); setNccRows([emptyNccRow()]); setNccErr('')
                    }
                  }}
                  className={['flex-1 py-2 sm:py-1.5 px-1 text-[11px] sm:text-xs font-medium whitespace-nowrap transition-colors',
                    sourceType === t ? 'bg-primary text-white' : 'bg-white text-slate-600 hover:bg-slate-50'].join(' ')}>
                  {t === 'FACTORY' ? 'Nhập SX' : t === 'NCC' ? 'Nhập NCC' : t === 'MULTI' ? 'Nhiều mã' : 'Hàng trả về'}
                </button>
              ))}
            </div>
          )}

          {/* ─── RETURN (Hàng trả về) ─── */}
          {sourceType === 'RETURN' && returnForm.body}

          {/* ─── FACTORY ─── */}
          {sourceType === 'FACTORY' && (<>
            {apiError && !factoryPutBlock && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">{apiError}</div>}
            {factoryPutBlock && (
              <PutawayViolationBox message={factoryPutBlock} canOverride={canPutawayOverride} busy={isPending}
                onPickOther={resetCreateOrder} onReason={code => handleFactorySubmit(code)} />
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Kho <span className="text-red-500">*</span></Label>
                {canPickWarehouse ? (
                  <WarehouseSingleSelect
                    warehouses={(warehouses as { id: string; code: string; name: string; inventory_mode?: string | null }[]).filter(w => (!dialogAllowedWhIds || dialogAllowedWhIds.has(w.id)) && w.inventory_mode !== 'NONE')}
                    value={warehouseId}
                    onChange={v => { setWarehouseId(v); setSubType(''); setLocationId(''); setMaterialId('') }}
                    placeholder="Chọn kho"
                    triggerClassName="mt-0.5"
                  />
                ) : (
                  <div className="flex h-11 sm:h-9 items-center rounded-md border bg-white px-2.5 text-xs text-slate-700 mt-0.5">
                    {(warehouses as { id: string; name: string }[]).find(w => w.id === warehouseId)?.name ?? (warehouseId || '—')}
                  </div>
                )}
              </div>

              <div>
                <Label className="text-xs">Loại kho <span className="text-red-500">*</span></Label>
                <SingleSelect
                  options={loaiKhoOpts.map(v => ({ value: v, label: v }))}
                  value={subType}
                  onChange={v => { setSubType(v); setLocationId(''); setMaterialId('') }}
                  placeholder="Chọn loại kho"
                  searchable={false}
                  disabled={!warehouseId}
                  triggerClassName="mt-0.5"
                />
              </div>

              {/* Chọn Mã hàng TRƯỚC → từ đó gợi ý vị trí phù hợp (full-width: search + tên dài) */}
              <div className="col-span-2">
                <Label className="text-xs">Mã hàng <span className="text-red-500">*</span></Label>
                <SingleSelect
                  value={materialId}
                  onChange={v => {
                    setMaterialId(v)
                    setLocationId('')
                    setPickedMat((materials as MatItem[]).find(m => m.id === v) ?? null)
                  }}
                  disabled={!subType}
                  serverSearch
                  onSearchChange={setMatTerm}
                  selectedLabel={selectedMat ? `${selectedMat.material_code} ${selectedMat.short_name ?? ''}` : undefined}
                  searchPlaceholder={`Tìm hàng ${subType || ''}…`}
                  triggerClassName="mt-0.5"
                  placeholder={!subType ? 'Chọn loại kho trước' : 'Chọn mã hàng'}
                  options={(materials as any[]).map(m => ({
                    value: m.id,
                    label: `${m.material_code} ${m.short_name ?? m.material_description ?? ''}`,
                    node: (
                      <span className="flex-1 flex items-baseline gap-2 truncate">
                        <span className="font-mono text-[11px] text-slate-500 shrink-0">{m.material_code}</span>
                        <span className="text-[11px] text-slate-700 truncate">{m.short_name ?? m.material_description}</span>
                        {m.no_qr_tracking && <span className="ml-auto text-[10px] text-slate-400 border border-slate-200 rounded px-1 shrink-0">no-QR</span>}
                      </span>
                    ),
                  }))}
                />
              </div>

              <div className="col-span-2">
                {factoryNoQr ? (
                  <div className="rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-[11px] text-slate-500">
                    Mã hàng không theo dõi QR — không cần vị trí. Nhập số lượng thủ công ở trang chi tiết sau khi tạo phiếu.
                  </div>
                ) : (<>
                <Label className="text-xs">Vị trí nhập <span className="text-red-500">*</span>
                  <span className="ml-2 text-[10px] font-normal text-slate-400">★ = vị trí nên cất theo quy tắc của kho</span>
                </Label>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <div className="flex-1 min-w-0">
                    <SingleSelect
                      value={locationId}
                      onChange={setLocationId}
                      disabled={!subType || !materialId}
                      searchPlaceholder="Tìm vị trí…"
                      serverSearch
                      onSearchChange={setLocTerm}
                      selectedLabel={locationId
                        ? ([...filteredLocs, ...locPicked] as { id: string; location_code: string }[]).find(l => l.id === locationId)?.location_code
                        : undefined}
                      placeholder={!warehouseId ? 'Chọn kho trước' : !subType ? 'Chọn loại kho trước' : !materialId ? 'Chọn Mã hàng trước' : 'Chọn vị trí'}
                      options={filteredLocs.map(l => ({
                        value: l.id,
                        label: l.location_code,
                        node: <PutawayOption loc={l} />,
                      }))}
                    />
                  </div>
                  {/* Quét tem ô thay vì gõ mã (mã vị trí dài: D_TP1_A81_T4). armWedge=false: form
                      này còn nhiều ô nhập, cò súng chỉ mở khi người dùng bấm nút quét. */}
                  <LocationScanButton
                    warehouseId={warehouseId || null}
                    materialId={materialId || null}
                    nccId={nccId || null}
                    disabled={!subType || !materialId}
                    onPicked={loc => setLocationId(loc.id)}
                  />
                </div>
                {/* Chọn xong thì thấy NGAY ô đó đang chứa gì (user 17/08) — mã đang nhập được
                    tô xanh + ghim đầu, tức nhìn ra lý do ★ thay vì phải tin dấu sao. */}
                <LocationContents locationId={locationId} highlightMaterialId={materialId} />
                </>)}
              </div>

              <div>
                <Label className="text-xs">Ca nhập <span className="text-red-500">*</span></Label>
                <SingleSelect
                  options={(shifts as { id: string; name: string }[]).map(s => ({ value: s.id, label: s.name }))}
                  value={shiftId}
                  onChange={setShiftId}
                  placeholder="Chọn ca"
                  searchable={false}
                  triggerClassName="mt-0.5"
                />
              </div>

              <div>
                <Label className="text-xs">Ngày nhập <span className="text-red-500">*</span></Label>
                <Input type="date" value={importDate} min={TODAY()} className="text-xs mt-0.5" onChange={e => setImportDate(e.target.value)} />
              </div>

              <div>
                <Label className="text-xs">Người nhập</Label>
                <div className="flex h-11 sm:h-9 items-center rounded-md border bg-white px-2.5 text-xs text-slate-600 gap-1.5 mt-0.5">
                  <User className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{user?.name ?? '—'}</span>
                </div>
              </div>

              <div>
                <Label className="text-xs">Ghi chú</Label>
                <Input placeholder="Tùy chọn" value={notes} onChange={e => setNotes(e.target.value)} className="text-xs mt-0.5" />
              </div>

              {/* NCC tùy chọn — chỉ khi cần khai HSD ngoại lệ theo NCC cho hàng SX */}
              <div className="col-span-2">
                {!showFactoryNcc ? (
                  <button type="button" onClick={() => setShowFactoryNcc(true)}
                    className="text-[11px] text-sky-600 hover:text-sky-700 hover:underline">
                    + Thêm NCC (tùy chọn)
                  </button>
                ) : (
                  <div>
                    <div className="flex items-center justify-between">
                      <Label className="text-xs">Nhà cung cấp (NCC)</Label>
                      <button type="button" onClick={() => { setShowFactoryNcc(false); setNccId('') }}
                        className="text-[10px] text-red-400 hover:text-red-600">Bỏ</button>
                    </div>
                    <SingleSelect
                      options={nccList.map(c => {
                        const ms = selectedMat?.supplier_shelf_life_overrides?.filter(o => o.transport_company_id === c.id) ?? []
                        // 1 shelflife → hiện luôn; nhiều shelflife → chọn lô khi quét, ở đây chỉ chọn NCC
                        return { value: c.id, label: ms.length === 1 ? `${c.name} (${ms[0].shelf_life_days} ngày)` : c.name }
                      })}
                      value={nccId}
                      onChange={setNccId}
                      placeholder={nccList.length ? 'Chọn NCC' : 'Chưa có NCC — tạo ở Cấu hình → Nhà cung cấp'}
                      searchable={nccList.length > 5}
                      disabled={nccList.length === 0}
                      triggerClassName="h-8 mt-0.5"
                    />
                  </div>
                )}
              </div>
            </div>
          </>)}

          {/* ─── NCC ─── */}
          {isTableMode && (<>
            {/* Section 1: Thông tin chuyến xe (NCC) / thông tin phiếu (Nhập nhiều mã) */}
            <div className="border rounded-lg bg-slate-50 px-3 py-2.5 space-y-2">
              <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">{sourceType === 'MULTI' ? 'Thông tin phiếu' : 'Thông tin chuyến xe'}</p>
              {sourceType === 'MULTI' && !editGroup?.length && (
                <p className="text-[10px] text-slate-500">Một chứng từ nhiều mã, nhiều NCC: khai mã + số lượng (dán từ Excel được). Mỗi mã thành một phiếu trong cùng nhóm — quét ở từng phiếu hoặc bấm <b>Quét cả nhóm</b> ở trang phiếu.</p>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div>
                  <Label className="text-xs">Kho *</Label>
                  {canPickWarehouse ? (
                    <WarehouseSingleSelect
                      warehouses={(warehouses as any[]).filter(w => (!dialogAllowedWhIds || dialogAllowedWhIds.has(w.id)) && w.inventory_mode !== 'NONE')}
                      value={warehouseId}
                      onChange={v => { setWarehouseId(v); setSubType(''); setGateRegId(''); setNccRows([emptyNccRow()]) }}
                      placeholder="Chọn kho"
                      triggerClassName="h-8 mt-0.5"
                    />
                  ) : (
                    <div className="h-8 flex items-center text-xs text-slate-700 border rounded-md bg-white px-2 mt-0.5">
                      {(warehouses as any[]).find(w => w.id === warehouseId)?.name ?? '—'}
                    </div>
                  )}
                </div>
                <div>
                  <Label className="text-xs">Loại kho *</Label>
                  <SingleSelect
                    options={loaiKhoOpts.map(v => ({ value: v, label: v }))}
                    value={subType}
                    onChange={v => { setSubType(v); setGateRegId(''); setNccRows([emptyNccRow()]) }}
                    placeholder="Chọn loại kho"
                    searchable={false}
                    disabled={!warehouseId}
                    triggerClassName="h-8 mt-0.5"
                  />
                </div>
                {sourceType === 'MULTI' ? (
                  <div className="col-span-2 sm:col-span-1">
                    <Label className="text-xs">Vị trí mặc định {multiNeedsLoc && <span className="text-red-500">*</span>}</Label>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      <div className="flex-1 min-w-0">
                        <SingleSelect
                          value={locationId}
                          onChange={setLocationId}
                          disabled={!warehouseId}
                          searchPlaceholder="Tìm vị trí…"
                          triggerClassName="h-8"
                          serverSearch
                          onSearchChange={setLocTerm}
                          selectedLabel={locationId
                            ? ([...filteredLocs, ...locPicked] as { id: string; location_code: string }[]).find(l => l.id === locationId)?.location_code
                            : undefined}
                          placeholder={!warehouseId ? 'Chọn kho trước' : 'Chọn vị trí'}
                          options={filteredLocs.map(l => ({ value: l.id, label: l.location_code, node: <PutawayOption loc={l} /> }))}
                        />
                      </div>
                      <LocationScanButton
                        warehouseId={warehouseId || null}
                        materialId={null}
                        nccId={nccId || null}
                        disabled={!warehouseId}
                        onPicked={loc => setLocationId(loc.id)}
                        className="h-8 w-8 sm:h-8 sm:w-8"
                      />
                    </div>
                    <p className="mt-0.5 text-[10px] text-slate-400">{editGroup?.length
                      ? 'Đổi ở đây áp cho mọi phiếu CHƯA quét của nhóm (phiếu đã quét giữ nguyên)'
                      : 'Áp cho cả phiếu — lúc quét đổi được vị trí từng tem'}</p>
                  </div>
                ) : (
                <div>
                  <Label className="text-xs">Xe đang vào cổng *</Label>
                  <button
                    type="button"
                    disabled={!warehouseId || !subType}
                    onClick={() => setShowGateDialog(true)}
                    className="mt-0.5 w-full h-8 flex items-center justify-between px-2 rounded-md border border-input bg-white text-xs hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {displayGate ? (
                      <span className="truncate">
                        <span className="font-mono font-semibold">{displayGate.license_plate ?? '—'}</span>
                        <span className="ml-1.5 text-slate-500">{displayGate.company_name_raw ?? ''}</span>
                        {gateLane.get(displayGate.id) && <span className="ml-1.5 text-slate-400">· Lần {gateLane.get(displayGate.id)}</span>}
                        {displayGate.date && displayGate.date !== importDate && <span className="ml-1 text-amber-500">(đk {displayGate.date?.slice(8)}/{displayGate.date?.slice(5, 7)})</span>}
                      </span>
                    ) : (
                      <span className="text-slate-400">
                        {!warehouseId ? 'Chọn kho trước' : !subType ? 'Chọn loại kho' : activeGates.length === 0 ? 'Không có xe INBOUND' : 'Chọn xe...'}
                      </span>
                    )}
                    <ChevronDown className="h-3 w-3 text-slate-400 shrink-0 ml-1" />
                  </button>

                  {/* Dialog chọn xe cổng */}
                  <Dialog open={showGateDialog} onOpenChange={v => { setShowGateDialog(v); if (v) setGateSearch('') }}>
                    <DialogContent className="max-w-md">
                      <DialogHeader className="pb-1">
                        <div className="flex items-center justify-between">
                          <DialogTitle className="text-sm">Chọn xe vào cổng</DialogTitle>
                          <div className="flex items-center gap-3">
                            <span className="text-[10px] text-slate-400">{sortedGates.length} xe</span>
                            <label className="flex items-center gap-1 text-[10px] text-slate-500 cursor-pointer select-none">
                              <input type="checkbox" checked={gateSpecial}
                                onChange={e => setGateSpecial(e.target.checked)}
                                className="h-3 w-3 rounded accent-blue-600" />
                              <span>Trường hợp đặc biệt (xe đã ra · 3 ngày)</span>
                            </label>
                          </div>
                        </div>
                      </DialogHeader>
                      <Input autoFocus value={gateSearch} onChange={e => setGateSearch(e.target.value)}
                        placeholder="Tìm biển số, ĐVVT, tài xế…" className="h-8 text-xs" />
                      <div className="space-y-1 max-h-[64vh] overflow-y-auto pr-0.5">
                        {sortedGates.length === 0 ? (
                          <div className="text-center text-xs text-slate-400 py-4">
                            {gateQ ? 'Không có xe khớp từ khóa' : gateSpecial ? 'Không có xe INBOUND trong 3 ngày' : 'Không có xe INBOUND đang vào cổng — tích "Trường hợp đặc biệt" để xem xe đã ra'}
                          </div>
                        ) : (
                          sortedGates.map(g => {
                            const takenBy      = takenGateMap.get(g.id)
                            const isDateBefore = importDate && g.date > importDate
                            const isDisabled   = !!isDateBefore
                            return (
                            <button
                              key={g.id}
                              type="button"
                              disabled={isDisabled}
                              onClick={() => { setGateRegId(g.id); setShowGateDialog(false) }}
                              className={`w-full text-left rounded border px-2 py-1 transition-colors disabled:cursor-not-allowed ${
                                isDisabled
                                  ? 'border-slate-200 bg-slate-50 opacity-60'
                                  : gateRegId === g.id
                                    ? 'border-blue-400 bg-blue-50'
                                    : g.date !== importDate
                                      ? 'border-amber-200 bg-amber-50 hover:border-amber-300'
                                      : 'border-slate-200 bg-white hover:border-blue-200 hover:bg-blue-50/40'
                              }`}
                            >
                              <div className="flex items-center gap-1.5">
                                <span className={`font-mono font-semibold text-[11px] ${isDisabled ? 'text-slate-400' : 'text-slate-800'}`}>
                                  {g.license_plate ?? '—'}
                                </span>
                                {g.company_name_raw && <span className="text-[10px] text-slate-500 truncate">{g.company_name_raw}</span>}
                                {g.status !== 'IN' && <span className="text-[8px] px-1 py-0.5 rounded bg-slate-200 text-slate-500 shrink-0">đã ra</span>}
                                <span className="ml-auto text-[10px] text-slate-400 shrink-0">
                                  {g.date?.slice(8)}/{g.date?.slice(5, 7)} · Lần {gateLane.get(g.id)}
                                  {g.date !== importDate && !isDateBefore && <span className="ml-1 text-amber-500">(trước)</span>}
                                </span>
                              </div>
                              {takenBy && (
                                <div className="text-[10px] text-amber-600 mt-0.5">
                                  Đã có phiếu {[...new Set(takenBy.map(t => t.code))].join(', ')} — lượt này chỉ tạo thêm cho NCC KHÁC (cùng NCC → dùng “Sửa nhóm”)
                                </div>
                              )}
                              {isDateBefore && (
                                <div className="text-[10px] text-amber-600 mt-0.5">Đăng ký ({g.date}) sau ngày nhập — đổi ngày nhập trước</div>
                              )}
                              {!isDisabled && (g.driver_name || g.content) && (
                                <div className="text-[10px] text-slate-400 truncate mt-0.5">
                                  {[g.driver_name, g.content].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </button>
                            )
                          })
                        )}
                      </div>
                      {gateRegId && (
                        <div className="pt-1 border-t">
                          <button type="button" onClick={() => { setGateRegId(''); setShowGateDialog(false) }}
                            className="text-[10px] text-red-400 hover:text-red-600">
                            Bỏ chọn xe
                          </button>
                        </div>
                      )}
                    </DialogContent>
                  </Dialog>
                </div>
                )}
              </div>
              <div>
                <Label className="text-xs">Nhà cung cấp (NCC) {sourceType === 'NCC'
                  ? <span className="text-red-500">*</span>
                  : <span className="font-normal text-slate-400">(tùy chọn — để trống thì app đọc mã NCC trên tem)</span>}
                  {sourceType === 'MULTI' && nccId && (
                    <button type="button" onClick={() => setNccId('')} className="ml-2 text-[10px] font-normal text-red-400 hover:text-red-600">Bỏ NCC</button>
                  )}
                </Label>
                <SingleSelect
                  options={nccList.map(c => ({ value: c.id, label: c.name }))}
                  value={nccId}
                  onChange={setNccId}
                  placeholder={nccList.length ? 'Chọn NCC' : 'Chưa có NCC — tạo ở Cấu hình → Nhà cung cấp'}
                  searchable={nccList.length > 5}
                  disabled={nccList.length === 0}
                  triggerClassName="h-8 mt-0.5"
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div>
                  <Label className="text-xs">Ngày nhập *</Label>
                  <Input type="date" value={importDate} min={editGroup?.length ? undefined : TODAY()} onChange={e => {
                    setImportDate(e.target.value)
                    if (selectedGate && e.target.value < selectedGate.date) setGateRegId('')
                  }} className="h-8 text-xs mt-0.5" />
                </div>
                <div>
                  <Label className="text-xs">Ca nhập *</Label>
                  <SingleSelect
                    options={(shifts as { id: string; name: string }[]).map(s => ({ value: s.id, label: s.name }))}
                    value={shiftId}
                    onChange={setShiftId}
                    placeholder="Chọn ca"
                    searchable={false}
                    triggerClassName="h-8 mt-0.5"
                  />
                </div>
                <div>
                  <Label className="text-xs">Người nhập</Label>
                  <div className="h-8 flex items-center text-xs text-slate-600 border rounded-md bg-white px-2 mt-0.5 gap-1.5">
                    <User className="h-3 w-3 text-slate-400 shrink-0" />
                    <span className="truncate">{user?.name ?? '—'}</span>
                  </div>
                </div>
              </div>
              <div className={!editGroup?.length || editGroup[0].receipt_group ? 'grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2' : ''}>
                {(!editGroup?.length || !!editGroup[0].receipt_group) && (
                  <div>
                    <Label className="text-xs">Số chứng từ <span className="font-normal text-slate-400">(tùy chọn — số trên giấy / phiếu nội bộ)</span></Label>
                    <Input placeholder="VD: PNK-0123" value={docNo} maxLength={60} onChange={e => setDocNo(e.target.value)} className="h-8 text-xs mt-0.5" data-testid="receipt-doc-no" />
                  </div>
                )}
                <div>
                  <Label className="text-xs">Ghi chú</Label>
                  <Input placeholder="Tùy chọn" value={notes} onChange={e => setNotes(e.target.value)} className="h-8 text-xs mt-0.5" />
                </div>
              </div>
            </div>

            {/* Phiếu hiện có (edit mode) */}
            {editGroup?.length && editRows.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                  Phiếu hiện có ({editRows.length})
                </p>
                <div className="overflow-x-auto border rounded-lg">
                  <table className="min-w-max text-[10px]">
                    <thead className="bg-slate-50 border-b">
                      <tr>
                        <th className="px-2 py-1.5 text-left text-[10px] font-medium text-slate-500">Mã hàng</th>
                        <th className="px-2 py-1.5 text-left text-[10px] font-medium text-slate-500">Tên hàng</th>
                        <th className="px-2 py-1.5 text-center text-[10px] font-medium text-slate-500 w-14">Vị trí</th>
                        <th className="px-2 py-1.5 text-center text-[10px] font-medium text-slate-500 w-8">PL</th>
                        <th className="px-2 py-1.5 text-center text-[10px] font-medium text-slate-500 w-16">Thùng</th>
                        <th className="px-2 py-1.5 text-center text-[10px] font-medium text-slate-500 w-16">Hộp</th>
                        <th className="px-2 py-1.5 text-left text-[10px] font-medium text-slate-500">Ghi chú</th>
                        <th className="w-6"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {editRows.map((row, idx) => (
                        <tr key={row.id} className={row.toCancel ? 'bg-red-50 opacity-60' : ''}>
                          <td className="px-2 py-1">
                            <div className="flex items-center gap-1">
                              {planMatIds.has(row.material_id) && (
                                <span className="text-[8px] bg-green-100 text-green-700 px-1 py-0.5 rounded shrink-0">KH</span>
                              )}
                              <span className="font-mono font-semibold">{row.materialCode}</span>
                            </div>
                          </td>
                          <td className="px-2 py-1 text-slate-600 whitespace-nowrap">{row.matName || '—'}</td>
                          <td className="px-2 py-1 text-center font-mono text-slate-500">{row.locationCode || '—'}</td>
                          <td className="px-2 py-1 text-center tabular-nums font-semibold">{row.palletCount}</td>
                          {/* BASE UNIT tách 2 cột Thùng | Hộp — value/onChange = BASE */}
                          <td className="px-1.5 py-1 align-top">
                            {!row.toCancel && (
                              <QtyInput compact part="entry" value={Math.max(0, Number(row.planned_cartons) || 0)} mat={row.mat_units}
                                onChange={b => setEditRows(prev => prev.map((r, i) => i !== idx ? r : { ...r, planned_cartons: b || null }))} />
                            )}
                          </td>
                          <td className="px-1.5 py-1 align-top">
                            {!row.toCancel && (
                              <QtyInput compact part="base" value={Math.max(0, Number(row.planned_cartons) || 0)} mat={row.mat_units}
                                onChange={b => setEditRows(prev => prev.map((r, i) => i !== idx ? r : { ...r, planned_cartons: b || null }))} />
                            )}
                          </td>
                          <td className="px-1.5 py-1">
                            {row.toCancel
                              ? <span className="text-[10px] text-red-500 italic">Sẽ hủy</span>
                              : <input type="text" value={row.notes}
                                  onChange={e => setEditRows(prev => prev.map((r, i) => i !== idx ? r : { ...r, notes: e.target.value }))}
                                  className="w-full h-6 px-1.5 text-[10px] border border-slate-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-blue-400"
                                  placeholder="—" />}
                          </td>
                          <td className="px-1 py-1 text-center">
                            {row.palletCount === 0 ? (
                              <button type="button"
                                onClick={() => setEditRows(prev => prev.map((r, i) => i !== idx ? r : { ...r, toCancel: !r.toCancel }))}
                                className={row.toCancel ? 'text-slate-400 hover:text-slate-600' : 'text-slate-300 hover:text-red-500'}
                                title={row.toCancel ? 'Bỏ hủy' : 'Hủy dòng'}>
                                <X className="h-3.5 w-3.5" />
                              </button>
                            ) : <span className="block w-3.5" />}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Section 2: Danh sách hàng */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">{editGroup?.length ? 'Thêm hàng mới vào nhóm' : 'Danh sách hàng'}</p>
                  <span className="hidden sm:inline text-[10px] text-slate-400" data-testid="ncc-paste-hint">dán từ Excel: Mã hàng | Số thùng | Số lẻ</span>
                  {sourceType === 'MULTI' && !editGroup?.length && (
                    <button type="button"
                      disabled={!warehouseId || !importDate || !shiftId}
                      title={!warehouseId || !importDate || !shiftId ? 'Chọn Kho, Ngày nhập, Ca nhập (và vị trí mặc định) ở trên trước — file chỉ có mã + số lượng' : 'Nạp mã + số lượng từ file Excel — kiểm trước, chưa ghi gì cho tới khi bấm Xác nhận'}
                      onClick={() => setShowGroupUpload(true)}
                      className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-40 disabled:cursor-not-allowed"
                      data-testid="group-upload-btn">
                      <Upload className="h-3 w-3" /> Nhập Excel
                    </button>
                  )}
                </div>
                {gateRegId && activePlanLines.length > 0 && (
                  <button type="button" onClick={loadFromPlan}
                    className="text-[10px] text-blue-600 hover:text-blue-700 underline">
                    {/* Đếm MÃ distinct (khớp số dòng sau khi nạp-gộp) — KH có thể nhiều PO cùng mã, đếm dòng gây hiểu lầm "3 mã" */}
                    Nạp từ kế hoạch ({planMatIds.size} mã{activePlanLines.length > planMatIds.size ? ` · ${activePlanLines.length} PO` : ''})
                  </button>
                )}
              </div>
              <div className="border rounded-lg">
                <table className="min-w-full text-[10px]">
                  <thead className="bg-slate-50 border-b">
                    <tr>
                      <th className="px-2 py-1.5 text-left text-[10px] font-medium text-slate-500 w-32">Mã hàng</th>
                      <th className="px-2 py-1.5 text-left text-[10px] font-medium text-slate-500">Tên hàng</th>
                      <th className="px-2 py-1.5 text-center text-[10px] font-medium text-slate-500 w-16">ĐVT</th>
                      <th className="px-2 py-1.5 text-center text-[10px] font-medium text-slate-500 w-16">Thùng</th>
                      <th className="px-2 py-1.5 text-center text-[10px] font-medium text-slate-500 w-16">Hộp</th>
                      <th className="w-6"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {nccRows.map((row, idx) => (
                      <NccRowItem
                        key={idx}
                        row={row}
                        idx={idx}
                        isDup={row.material_code !== '' && nccDuplicateCodes.has(row.material_code)}
                        noType={!subType && !editGroup?.length}
                        dropdownOpen={nccDropdownIdx === idx}
                        planMatIds={planMatIds}
                        onCodeChange={handleNccMatCodeChange}
                        onCodePaste={handleNccMatCodePaste}
                        onQtyPaste={handleNccQtyPaste}
                        onField={setNccRowField}
                        onRemove={removeNccRow}
                        onDropdownFocus={handleNccDropdownFocus}
                        onDropdownBlur={handleNccDropdownBlur}
                        onSelectMat={selectNccMatFromDropdown}
                        getMatches={getNccDropdownMatches}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
              <button type="button" onClick={addNccRow}
                className="text-[10px] text-blue-600 hover:text-blue-800 flex items-center gap-1 transition-colors">
                <Plus className="h-3 w-3" /> Thêm dòng hàng
              </button>
              {nccDuplicateCodes.size > 0 && (
                <p className="text-[10px] text-red-600">Mã hàng bị trùng: {[...nccDuplicateCodes].join(', ')}</p>
              )}
            </div>

            {nccErr && <p className="text-xs text-red-500">{nccErr}</p>}
            {multiPutBlock && sourceType === 'MULTI' && (
              <PutawayViolationBox message={multiPutBlock} canOverride={canPutawayOverride} busy={nccSaving}
                pickOtherLabel="Chọn vị trí mặc định khác" onPickOther={() => setMultiPutBlock(null)}
                onReason={code => void handleMultiSubmit(code)} />
            )}

            {showGroupUpload && (
              <UploadExcelDialog
                title="Nạp danh sách Nhập nhiều mã từ Excel"
                hint={`Đầu phiếu (cả Số chứng từ) lấy từ form: kho ${(warehouses as { id: string; name: string }[]).find(w => w.id === warehouseId)?.name ?? ''} · ngày ${importDate} · ca ${(shifts as { id: string; name: string }[]).find(s => s.id === shiftId)?.name ?? ''}${locationId ? ' · vị trí mặc định đã chọn' : ''}${nccId ? ' · NCC đã chọn' : ' · NCC đọc trên tem'}. File chỉ có Mã hàng + số lượng; loại kho theo từng mã. Tạo MỘT phiếu nhập chung nhiều mã — một dòng lỗi là không tạo gì.`}
                onClose={() => setShowGroupUpload(false)}
                onDownloadTemplate={async () => { await downloadTemplate({
                  file: 'mau_nhap_nhieu_ma.xlsx', sheet: 'Nhập nhiều mã', title: 'NẠP DANH SÁCH NHẬP NHIỀU MÃ TỪ EXCEL',
                  header: [['Mã hàng *', 'Tên hàng', 'Số thùng', 'Số lẻ (ĐVT gốc)', 'Ghi chú']],
                  notes: [
                    'Kho, vị trí mặc định, ngày, ca, NCC chọn trên form "Nhập nhiều mã" — file chỉ có mã và số lượng.',
                    'Loại kho lấy theo từng mã — một file trộn được NVL và bao bì.',
                    'Mã có quy cách thùng: ghi Số thùng (+ Số lẻ nếu có). Mã tính KG, L, cái…: ghi ở cột Số lẻ (ĐVT gốc).',
                    'Một mã ghi nhiều dòng thì app cộng gộp thành một phiếu. Cột Tên hàng chỉ để dễ đọc — app không dùng.',
                  ],
                  examples: [['210000262', 'Đường kính trắng', '', 1000, ''], ['220000105', 'Sữa bột gầy (bao 25 kg)', '', 500, 'xe 2'], ['310000044', 'Thùng carton 24 hộp', 12, 0, '']],
                  colWidths: [16, 30, 10, 16, 24],
                }) }}
                onUpload={async (file, preflight) => {
                  const r = await uploadGroupAsync({ file, preflight, head: {
                    warehouse_id: warehouseId, import_date: importDate, shift_id: shiftId,
                    location_id: locationId || undefined, ncc_id: nccId || undefined, notes: notes || undefined,
                    doc_no: docNo.trim() || undefined,
                  } })
                  if (!preflight && r.inserted > 0 && r.receipt_group) {
                    setShowGroupUpload(false); onClose(); navigate(`/wms/inbound/phieu/${r.receipt_group}`)
                  }
                  return r
                }}
              />
            )}
          </>)}
        </div>
    </FormSheet>
  )
}

type BracketPos = 'first' | 'middle' | 'last' | 'only' | 'none'

// Khóa nhóm "cùng chuyến" để vẽ bracket nối phiếu: theo lệnh TMS (chuyển kho) HOẶC biển số xe (gate) cho NCC nhiều mã cùng chuyến.
export function inboundGroupKey(o: InboundOrder): string | null {
  // 26/11 PHIẾU CHUNG đứng trước (nhóm NCC phiếu chung cũng mang lượt xe / lệnh TMS) — mirror RPC inbound_orders_page (migration 20261126e)
  if (o.receipt_group) return `grp:${o.receipt_group}`
  const tms = (o as { tms_order?: { order_code?: string } }).tms_order?.order_code
  if (tms) return `tms:${tms}`
  const gate = (o as { gate_registration_id?: string | null }).gate_registration_id
  if (o.source_type === 'NCC' && gate) return `gate:${gate}`
  return null
}

// (27/07) Các filter Material/Chu kỳ/Máy/Ca/Nguồn/Người nhập đã chuyển XUỐNG SERVER
// (RPC inbound_orders_page — TRANSFER vẫn được miễn filter Chu kỳ/Máy/Ca như trước).
// List phân trang server nên KHÔNG còn lọc/sort client-side trên trang.

// Cấu hình cột Inbound (thứ tự khớp với các <TableCell> trong InboundRow)
const INBOUND_COLS: { id: string; label: string; w: number; align?: 'right'; resize?: false }[] = [
  { id: 'pin',      label: '',            w: 34,  resize: false },
  { id: 'date',     label: 'Ngày nhập',   w: 104 },
  { id: 'loc',      label: 'Vị trí',      w: 84 },
  { id: 'matcode',  label: 'Mã hàng',     w: 110 },
  { id: 'matname',  label: 'Tên hàng',    w: 150 },
  { id: 'ncc',      label: 'NCC',         w: 130 },
  { id: 'actual',   label: 'Thực nhập',   w: 84,  align: 'right' },
  { id: 'plan',     label: 'Thùng KH',    w: 84,  align: 'right' },
  { id: 'progress', label: 'Tiến độ',     w: 78,  align: 'right' },
  { id: 'plate',    label: 'Biển số xe',  w: 110 },
  { id: 'do',       label: 'Số DO',       w: 110 },
  { id: 'code',     label: 'Mã phiếu',    w: 120 },
  { id: 'tms',      label: 'Mã lệnh',     w: 120 },
  { id: 'pallet',   label: 'Pallet',      w: 64,  align: 'right' },
  { id: 'imp',      label: 'Người nhập',  w: 104 },
  { id: 'shift',    label: 'Ca',          w: 64 },
  { id: 'note',     label: 'Ghi chú',     w: 120 },
  { id: 'wh',       label: 'Kho nhập',    w: 110 },
  { id: 'status',   label: 'Trạng thái',  w: 92 },
]
const INBOUND_COL_DEFAULTS = INBOUND_COLS.map(c => c.w)

// Phát hiện desktop (lg+) để quyết định click row = chọn (hiện pane) hay điều hướng
function useIsDesktop() {
  const [d, setD] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const h = () => setD(mq.matches)
    mq.addEventListener('change', h)
    return () => mq.removeEventListener('change', h)
  }, [])
  return d
}

// ─── Pane phải + Live Tiles (Manhattan Insight) ───
function InboundPane({ order, onClose, canScan }: { order: InboundOrder; onClose: () => void; canScan: boolean }) {
  const navigate = useNavigate()
  const matName = order.material?.short_name ?? order.material?.material_description ?? '—'
  const matCode = order.material?.material_code ?? ''
  const pallets = order._count.inventory_entries
  const cartons = order.total_cartons ?? 0
  const st = inboundStatus(order)
  return (
    <aside className="hidden lg:flex flex-col w-56 shrink-0 border-l border-slate-200 bg-slate-50">
      <div className="px-3 py-2 border-b border-slate-200 bg-white">
        <div className="flex items-center justify-between">
          <Badge variant={st.variant} className="px-1.5 py-0 text-[10px] font-medium">{st.label}</Badge>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600" title="Đóng"><X className="h-3.5 w-3.5" /></button>
        </div>
        <div className={`mt-1 text-sm font-semibold leading-tight ${statusText(inboundKey(order))}`}>{matName}</div>
        {matCode && <div className="text-[11px] font-mono text-slate-400">{matCode}</div>}
        <div className="text-[11px] text-slate-500 mt-1">Vị trí: <span className="font-mono font-semibold text-slate-700">{order.location?.location_code ?? '—'}</span></div>
        {order.import_code && <div className="text-[11px] text-slate-500">Phiếu: <span className="font-mono font-semibold text-slate-700">{order.import_code}</span></div>}
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-sky-600 text-white px-2 py-2.5 text-center">
            <div className="text-xl font-bold leading-none">{pallets}</div>
            <div className="text-[10px] mt-1 text-sky-100 uppercase tracking-wide">Pallet</div>
          </div>
          <div className="rounded-lg bg-sky-700 text-white px-2 py-2.5 text-center">
            <div className="text-xl font-bold leading-none tabular-nums">{qtyEntryText(cartons, qtyMainUnits(order.material))}</div>
            <div className="text-[10px] mt-1 text-sky-100 uppercase tracking-wide">Thực nhập ({qtyUnitLabel(qtyMainUnits(order.material))})</div>
            <QtyPackHintLine qty={cartons} mat={order.material} className="!text-sky-100 mt-0.5" />
          </div>
        </div>

        <button onClick={() => navigate(`/wms/inbound/${order.id}`)}
          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 transition-colors flex items-center justify-between">
          Mở chi tiết <ArrowRight className="h-3.5 w-3.5" />
        </button>

        {canScan && order.status === 'OPEN' && !!order.location_id && (
          <button onClick={() => { unlockAudio(); navigate(`/wms/inbound/${order.id}?scan=1`) }}
            className="w-full rounded-lg bg-blue-600 text-white px-3 py-2 text-xs font-medium hover:bg-blue-700 transition-colors flex items-center justify-center gap-1.5">
            <ScanIcon className="h-3.5 w-3.5" /> Quét thêm pallet
          </button>
        )}
      </div>
    </aside>
  )
}

// ─── Main page ───────────────────────────────────────────────

/** Trang Nhập kho: tab "Phiếu nhập" (danh sách phiếu) · "Nhập upload" (27/12) */
export default function Inbound() {
  const { tab, node } = useInboundTabs()
  return tab === 'upload' ? <InboundUploads tabs={node} /> : <InboundOrderList tabs={node} />
}

function InboundOrderList({ tabs }: { tabs: React.ReactNode }) {
  const navigate  = useNavigate()
  const user      = useAuthStore(s => s.user)
  const perms     = user?.module_permissions as ModulePermissions | null ?? null
  const { inbound: f, setInbound } = useWmsFilterStore()
  const { pin, unpin, isPinned } = useActiveInboundStore()
  const [createMode,   setCreateMode]   = useState<null | 'FACTORY' | 'RETURN'>(null)
  const [locOpen,      setLocOpen]      = useState(false)
  const [dense,        setDense]        = useState(() => localStorage.getItem('inbound_density') !== 'comfortable')
  const [editNccGroup, setEditNccGroup] = useState<InboundOrder[] | null>(null)
  const [selectedId,   setSelectedId]   = useState<string | null>(null)
  const [scanOrderId,  setScanOrderId]  = useState<string | null>(null)
  const isDesktop = useIsDesktop()
  const { widths: colW, startResize, totalWidth } = useColumnResize('inbound_col_widths', INBOUND_COL_DEFAULTS)

  function toggleDensity() {
    setDense(d => { localStorage.setItem('inbound_density', d ? 'comfortable' : 'compact'); return !d })
  }

  const { data: shifts     = [] } = useImportShifts()
  const { data: warehouses = [] } = useWarehouses(true)
  const { data: whTypes = [] } = useScopedWhTypes()
  const categories = whTypes.map(t => t.value)

  // Compute allowed warehouses + categories from user's scope
  const inboundAllowedWhIds = user?.warehouse_scope !== 'NATIONAL' && user?.warehouse_ids?.length
    ? new Set(user.warehouse_ids)
    : null
  const inboundAllowedCats = user?.warehouse_scope === 'NATIONAL'
    ? null
    : user?.allowed_categories?.length
      ? user.allowed_categories.map(normCatFe)
      : null

  // Resolve effective warehouse: UI filter override → user's single fixed warehouse → let backend scope handle multi-warehouse
  const effectiveWarehouseId = f.warehouseId || user?.warehouse_id || undefined

  // Null-safe defaults for all array/string fields (guards against stale session state)
  const filterMaterials = f.filterMaterials ?? []
  const filterCycles    = f.filterCycles    ?? []
  const filterMachines  = f.filterMachines  ?? []
  const filterShiftIds  = f.filterShiftIds  ?? []
  const filterSourceTypes = f.filterSourceTypes ?? []
  const importerSearch  = f.importerSearch  ?? ''
  const page     = f.page     || 1     // state cũ persist chưa có field → fallback
  const pageSize = f.pageSize || 500

  // Ô gõ chữ (tìm kiếm + người nhập) debounce 250ms trước khi gọi server
  const debSearch   = useDebouncedValue(f.search, 250)
  const debImporter = useDebouncedValue(importerSearch, 250)

  // PHÂN TRANG SERVER (27/07): mọi filter xuống SQL; list chỉ tải 1 trang; tổng
  // SummaryBand + bảng vị trí = RPC tính trên TOÀN BỘ kết quả lọc (không phải trang).
  const listParams = inboundListParamsOf(
    { ...f, importerSearch: debImporter }, user?.warehouse_id, debSearch)
  const { data: pageData, isLoading, error: listErr } = useInboundOrdersPaged({ ...listParams, page, limit: pageSize })
  const serverOrders = pageData?.items ?? []
  const total        = pageData?.total ?? 0
  const totalPages   = Math.max(1, pageData?.total_pages ?? Math.ceil(total / pageSize))
  const { data: summary } = useInboundSummary(listParams)
  const { data: facets }  = useInboundFacets({
    warehouse_id:      effectiveWarehouseId,
    material_category: f.materialCategory || undefined,
    date_from:         f.dateFrom || undefined,
    date_to:           f.dateTo   || undefined,
  })
  // Prefetch chi tiết phiếu ĐANG MỞ khi có mạng → offline quét được cả phiếu chưa bấm vào
  usePrefetchInboundOrders(serverOrders)

  // Filter co kết quả lại khi đang đứng trang sau → kéo về trang cuối còn dữ liệu
  useEffect(() => {
    if (!isLoading && total > 0 && page > totalPages) setInbound({ page: totalPages })
  }, [isLoading, total, page, totalPages, setInbound])

  const filteredOrders = serverOrders   // filter đã áp ở server — giữ tên cho phần render phía dưới

  // Shift options for multi-select (from master data, not derived from orders)
  const shiftOptions = useMemo(() =>
    (shifts as { id: string; name: string }[]).map(s => ({ value: s.id, label: s.name })),
    [shifts]
  )

  // Thứ tự dòng do RPC quyết định (ngày desc → nhóm theo chuyến → ca → giờ tạo) —
  // KHÔNG sort lại client (sort trong 1 trang sẽ phá thứ tự xuyên trang).
  const sortedOrders = filteredOrders

  // PHIẾU CHUNG (26/11): các dòng mã cùng receipt_group gộp thành MỘT dòng cha; ▸ mở xem từng mã (RPC đã xếp liền khối)
  const [openReceipts, setOpenReceipts] = useState<Set<string>>(() => new Set())
  const receiptBlocks = useMemo(() => {
    const m = new Map<string, InboundOrder[]>()
    for (const o of sortedOrders) if (o.receipt_group) { const a = m.get(o.receipt_group) ?? []; a.push(o); m.set(o.receipt_group, a) }
    return m
  }, [sortedOrders])
  const toggleReceipt = (rg: string) => setOpenReceipts(prev => { const s = new Set(prev); s.has(rg) ? s.delete(rg) : s.add(rg); return s })

  // Tính vị trí bracket cho mỗi row trong nhóm "cùng chuyến" (lệnh TMS hoặc xe NCC)
  const bracketPositions = useMemo(() => {
    const pos = new Map<string, BracketPos>()
    const n = sortedOrders.length
    for (let i = 0; i < n; i++) {
      const o = sortedOrders[i]
      const key = inboundGroupKey(o)
      if (!key) { pos.set(o.id, 'none'); continue }
      const prevOk = i > 0 && sortedOrders[i - 1].import_date === o.import_date && inboundGroupKey(sortedOrders[i - 1]) === key
      const nextOk = i < n - 1 && sortedOrders[i + 1].import_date === o.import_date && inboundGroupKey(sortedOrders[i + 1]) === key
      if (!prevOk && !nextOk) pos.set(o.id, 'only')
      else if (!prevOk) pos.set(o.id, 'first')
      else if (!nextOk) pos.set(o.id, 'last')
      else pos.set(o.id, 'middle')
    }
    return pos
  }, [sortedOrders])

  async function openEditNccGroup(order: InboundOrder) {
    if (order.receipt_group) {   // nhóm "Nhập nhiều mã" (26/11) — lấy trọn nhóm từ server (nhóm có thể vắt qua trang)
      try {
        const { data } = await apiClient.get('/wms/inbound-orders', { params: { receipt_group: order.receipt_group } })
        const group = ((data?.data ?? []) as InboundOrder[]).filter(o => o.receipt_group === order.receipt_group)
        if (group.length > 0) { setEditNccGroup(group); return }
      } catch { /* fallback dưới */ }
      const group = sortedOrders.filter(o => o.receipt_group === order.receipt_group)
      setEditNccGroup(group.length > 0 ? group : [order])
      return
    }
    // Nhóm sửa PHẢI khớp đúng nhóm bracket hiển thị (cùng inboundGroupKey = cùng chuyến/cổng).
    // Phiếu NCC chưa gắn xe → key null → chỉ chính nó, KHÔNG gom theo ngày+kho (tránh kéo nhầm phiếu khác chuyến vào).
    // Phân trang server: nhóm có thể nằm VẮT qua ranh giới trang → lấy đủ nhóm từ server theo
    // lượt cổng (mode cũ trả mảng enrich đủ), lỗi mạng thì fallback nhóm trên trang hiện tại.
    const gate = (order as { gate_registration_id?: string | null }).gate_registration_id
    if (order.source_type === 'NCC' && gate) {
      try {
        const { data } = await apiClient.get('/wms/inbound-orders', { params: { gate_registration_id: gate } })
        // cùng lượt xe VÀ cùng NCC — xe ghép nhiều NCC là nhiều nhóm (sameLegacyNccGroup)
        const group = ((data?.data ?? []) as InboundOrder[]).filter(o => sameLegacyNccGroup(o, order))
        if (group.length > 0) { setEditNccGroup(group); return }
      } catch { /* fallback dưới */ }
      const key = inboundGroupKey(order)
      const group = sortedOrders.filter(o => sameLegacyNccGroup(o, order) && inboundGroupKey(o) === key)
      setEditNccGroup(group.length > 0 ? group : [order])
      return
    }
    setEditNccGroup([order])
  }

  // Options cho các multi-select — DISTINCT dưới DB theo filter nền (RPC inbound_orders_facets),
  // không còn gom từ toàn bộ dòng đã tải (đã bỏ nạp-cả-list vào trình duyệt)
  const materialOptions = facets?.materials ?? []
  const cycleOptions    = useMemo(() => (facets?.cycles ?? []).map(c => ({ value: c, label: c })), [facets])
  // nhãn đoạn 3 theo Loại kho đang lọc: hàng NCC ⇒ Lot; thành phẩm ⇒ Chu kỳ; chưa lọc ⇒ "Chu kỳ / Lot" (17/11)
  const isNccAtInb = useIsNccAt()
  const inboundNcc = !!f.materialCategory && isNccAtInb(f.warehouseId || null, f.materialCategory)
  const inboundCycleLabel = temCycleHeader(f.materialCategory ? [inboundNcc] : [])
  const machineOptions  = useMemo(() => (facets?.machines ?? []).map(m => ({ value: m, label: m })), [facets])

  // Totals + bảng "Vị trí hàng nhập" — SQL tính trên TOÀN BỘ kết quả lọc (RPC inbound_orders_summary,
  // quy đổi thùng per-mã như qtyEntryDecimal). Cộng trên trang hiện tại = SỐ SAI (thiếu các trang kia).
  const totalPallets = Number(summary?.total_pallets ?? 0)
  const totalCartons = Number(summary?.total_cartons ?? 0)
  const srcCounts = { sx: summary?.sx ?? 0, ncc: summary?.ncc ?? 0, tf: summary?.tf ?? 0, rt: summary?.rt ?? 0 }
  const locationSummary = summary?.locations ?? []

  // Date label
  const hasDate = f.dateFrom || f.dateTo
  const isToday = f.dateFrom === TODAY() && f.dateTo === TODAY()
  let dateLabel = 'Tất cả ngày'
  if (f.dateFrom && f.dateTo) {
    dateLabel = f.dateFrom === f.dateTo
      ? format(parseISO(f.dateFrom), 'dd-MM-yyyy', { locale: vi })
      : `${format(parseISO(f.dateFrom), 'dd-MM-yyyy')} – ${format(parseISO(f.dateTo), 'dd-MM-yyyy')}`
  } else if (f.dateFrom) {
    dateLabel = `Từ ${format(parseISO(f.dateFrom), 'dd-MM-yyyy')}`
  } else if (f.dateTo) {
    dateLabel = `Đến ${format(parseISO(f.dateTo), 'dd-MM-yyyy')}`
  }

  const hasClientFilters = filterMaterials.length > 0 || filterCycles.length > 0 || filterMachines.length > 0 || !!importerSearch || filterShiftIds.length > 0 || filterSourceTypes.length > 0

  // ─── Filter chip bar (kiểu Manhattan Active WMS) ───
  const warehouseOptions = useMemo(() =>
    (warehouses as { id: string; name: string }[])
      .filter(w => !inboundAllowedWhIds || inboundAllowedWhIds.has(w.id))
      .map(w => ({ value: w.id, label: w.name })),
    [warehouses, inboundAllowedWhIds])
  const categoryOptions = (categories as string[])
    .filter(c => !inboundAllowedCats || inboundAllowedCats.includes(c))
    .map(c => ({ value: c, label: c }))

  // Mọi filter đổi phải reset page: 1 (đang đứng trang 5 mà đổi lọc → trang 5 của bộ lọc mới là vô nghĩa)
  const filterDefs: FilterDef[] = [
    { key: 'date',     label: 'Ngày',       type: 'daterange', from: f.dateFrom, to: f.dateTo,
      onChange: (from, to) => setInbound({ dateFrom: from, dateTo: to, page: 1 }) },
    { key: 'warehouse', label: 'Kho',       type: 'single', options: warehouseOptions, value: f.warehouseId || '', allLabel: 'Tất cả kho',
      onChange: v => setInbound({ warehouseId: v, filterMaterials: [], filterCycles: [], filterMachines: [], page: 1 }) },
    { key: 'category', label: 'Loại kho',   type: 'single', options: categoryOptions, value: f.materialCategory || '', allLabel: 'Tất cả loại',
      onChange: v => setInbound({ materialCategory: v, filterMaterials: [], filterCycles: [], filterMachines: [], page: 1 }) },
    { key: 'source',   label: 'Nguồn gốc',  type: 'multi', searchable: false, selected: filterSourceTypes,
      options: [{ value: 'FACTORY', label: 'SX' }, { value: 'NCC', label: 'NCC' }, { value: 'TRANSFER', label: 'TF' }, { value: 'RETURN', label: 'RT (trả về)' }],
      onChange: v => setInbound({ filterSourceTypes: v, page: 1 }) },
    { key: 'shift',    label: 'Ca',         type: 'multi', options: shiftOptions,    selected: filterShiftIds, searchable: false,
      onChange: v => setInbound({ filterShiftIds: v, page: 1 }) },
    { key: 'material', label: 'Material',   type: 'multi', options: materialOptions, selected: filterMaterials, searchable: true,
      onChange: v => setInbound({ filterMaterials: v, page: 1 }) },
    { key: 'cycle',    label: inboundCycleLabel, type: 'multi', options: cycleOptions,    selected: filterCycles,
      onChange: v => setInbound({ filterCycles: v, page: 1 }) },
    // hàng NCC không có máy (đoạn 4 tem là mã NCC) ⇒ lọc Loại kho hàng NCC thì bỏ ô Máy (17/11)
    ...(inboundNcc ? [] : [{ key: 'machine', label: 'Máy', type: 'multi' as const, options: machineOptions, selected: filterMachines,
      onChange: (v: string[]) => setInbound({ filterMachines: v, page: 1 }) }]),
    { key: 'importer', label: 'Người nhập', type: 'text',  value: importerSearch, placeholder: 'Tên người nhập…',
      onChange: v => setInbound({ importerSearch: v, page: 1 }) },
  ]

  // ─── Saved Views ───
  const viewSnapshot = {
    search: f.search, dateFrom: f.dateFrom, dateTo: f.dateTo, filterShiftIds, filterSourceTypes,
    warehouseId: f.warehouseId, materialCategory: f.materialCategory,
    filterMaterials, filterCycles, filterMachines, importerSearch,
  }
  const savedViews = useSavedViewsStore(s => s.views['inbound'] ?? [])
  const activeViewId = useMemo(() => {
    const cur = JSON.stringify(viewSnapshot)
    return savedViews.find(v => JSON.stringify(v.filters) === cur)?.id ?? null
  }, [savedViews, viewSnapshot])

  const selectedOrder = selectedId ? (sortedOrders.find(o => o.id === selectedId) ?? null) : null

  return (
    <div className="flex flex-col h-full sm:p-3">
     <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
      {/* Header */}
      <div className="border-b bg-white px-3 py-1.5 shrink-0 space-y-1 sm:py-2 sm:space-y-2 sm:rounded-t-xl">
        {/* Row 1: Title + Search + Views + Density + Create */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Mobile ẩn tiêu đề (khuôn Đợt 1 24/08 — tên trang đã có ở nav, nhường chỗ dữ liệu) */}
          <span className="hidden sm:inline text-sm font-semibold text-slate-700 shrink-0">Nhập kho</span>
          {tabs}
          <SearchInput value={f.search} onChange={v => setInbound({ search: v, page: 1 })} placeholder="Tìm mã phiếu, số chứng từ, hàng hóa, tem pallet…" className={`flex-1 ${tabs ? 'min-w-[96px] sm:min-w-[140px]' : 'min-w-[140px]'}`} />
          <FilterSheetButton defs={filterDefs} className="sm:hidden" />
          {/* Mobile: SavedViews + action GOM 1 hàng (PDA); desktop sm:contents → như cũ */}
          <div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">
          <SavedViews
            module="inbound"
            currentFilters={viewSnapshot}
            activeId={activeViewId}
            onApply={(filters) => setInbound({ ...(filters as Partial<typeof f>), page: 1 })}
          />
          <button type="button" onClick={toggleDensity}
            className="hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 transition-colors shrink-0"
            title={dense ? 'Đang: dày · bấm để thoáng' : 'Đang: thoáng · bấm để dày'}>
            {dense ? <AlignJustify className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
          </button>
          {/* Cụm action toolbar — ActionCluster chuẩn (desktop inline, mobile icon+chữ / menu ⋮) */}
          <ActionCluster className="shrink-0" mobileInline items={[
            ...(can(perms, 'inbound', 'create') ? [{
              key: 'create', icon: Plus, label: 'Tạo phiếu', tip: 'Tạo phiếu nhập kho mới', primary: true,
              onClick: () => setCreateMode('FACTORY'),
            } satisfies ActionItem, {
              // 26/10: nhập HÀNG TRẢ VỀ — mở thẳng tab Hàng trả về trong cùng CreateOrderDialog
              key: 'return', icon: Undo2, label: 'Nhập trả về', tip: 'Nhập hàng trả về: chọn chuyến xuất gốc để điền sẵn hàng đã xuất, hoặc lập tay',
              onClick: () => setCreateMode('RETURN'),
            } satisfies ActionItem] : []),
          ]} />
          </div>
        </div>

        {/* Row 2: Filter chip bar (desktop) — mobile dùng nút Lọc ở hàng trên */}
        <div className="hidden sm:flex items-center gap-1.5 flex-wrap">
          <FilterBar defs={filterDefs} />
          {!isToday && (
            <button className="inline-flex h-7 px-2 text-[11px] text-blue-600 hover:text-blue-800 hover:underline whitespace-nowrap"
              onClick={() => setInbound({ dateFrom: TODAY(), dateTo: TODAY(), page: 1 })}>
              Hôm nay
            </button>
          )}
        </div>

        {/* Bối cảnh ngày (số liệu tổng đã đưa vào SummaryBand bên dưới).
            Mobile ẨN (hiến pháp UI mục 20 — dòng meta phụ): ở 360 px dòng này cộng với dải 7 ô tổng
            đẩy dòng dữ liệu đầu tiên xuống y=382, quá xa mốc ~300 và người dùng chỉ còn thấy 3 phiếu
            trên cả màn. Ngày vẫn đọc được ở cột NGÀY NHẬP của từng dòng và trong tấm Lọc. */}
        <p className="hidden sm:block text-xs text-slate-500 -mt-1">
          {hasDate ? (
            <>
              <span className="font-medium text-slate-700">{dateLabel}</span>
              {isToday && <span className="ml-1.5 text-blue-600 font-medium">· Hôm nay</span>}
            </>
          ) : (
            <span className="italic">Hiển thị tất cả ngày</span>
          )}
        </p>

        {/* Vị trí hàng nhập – collapsible trong header (số liệu = RPC summary, toàn bộ kết quả lọc) */}
        {!isLoading && locationSummary.length > 0 && (
          <div className="rounded-md border border-slate-200 overflow-hidden">
            <button
              className="w-full flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-50 hover:bg-slate-100 text-left"
              onClick={() => setLocOpen(v => !v)}>
              <MapPin className="h-3.5 w-3.5 text-slate-400" />
              {/* tổng nhiều mã = số QUY ĐỔI (mã kg / cái góp số gốc) — không gọi là "thùng" */}
              Vị trí hàng nhập ({locationSummary.length} vị trí) · {totalPallets} pallet · <span title={QTY_CONVERTED_TIP}>{QTY_CONVERTED_LABEL} {totalCartons.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}</span>
              <ChevronDown className={`h-3 w-3 ml-auto transition-transform ${locOpen ? 'rotate-180' : ''}`} />
            </button>
            {locOpen && (
              <div className="px-3 py-2 overflow-x-auto border-t border-slate-200 bg-white">
                {/* Filter info */}
                {(() => {
                  const parts = [
                    hasDate ? dateLabel : null,
                    f.warehouseId ? (warehouses as { id: string; name: string }[]).find(w => w.id === f.warehouseId)?.name : null,
                    f.materialCategory || null,
                    filterShiftIds.length > 0 ? `Ca: ${filterShiftIds.map(id => (shifts as { id: string; name: string }[]).find(s => s.id === id)?.name ?? id).join(', ')}` : null,
                  ].filter(Boolean)
                  return parts.length > 0 ? (
                    <p className="text-[10px] text-slate-400 mb-1.5">Lọc: {parts.join(' · ')}</p>
                  ) : null
                })()}
                <table className="text-[11px] w-full max-w-sm">
                  <thead>
                    <tr className="text-slate-400 border-b">
                      <th className="py-1 pr-6 text-left font-medium">Vị trí</th>
                      <th className="py-1 pr-6 text-right font-medium">Pallet</th>
                      <th className="py-1 text-right font-medium" title={QTY_CONVERTED_TIP}>{QTY_CONVERTED_LABEL}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {locationSummary.map(row => (
                      <tr key={row.loc} className="border-b border-slate-100">
                        <td className="py-1 pr-6 font-mono text-slate-700">{row.loc}</td>
                        <td className="py-1 pr-6 text-right tabular-nums font-semibold">{row.pallets}</td>
                        <td className="py-1 text-right tabular-nums">{row.cartons.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="text-slate-500 font-semibold border-t">
                      <td className="py-1 pr-6">Tổng</td>
                      <td className="py-1 pr-6 text-right tabular-nums">{totalPallets}</td>
                      <td className="py-1 text-right tabular-nums">{totalCartons.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Dải tile tổng hợp (Manhattan Insight) */}
      <ListErrorBanner error={listErr} />
      <SummaryBand tiles={[
        { label: 'Phiếu nhập', value: summary?.total_orders ?? total },
        { label: 'SX',         value: srcCounts.sx },
        { label: 'NCC',        value: srcCounts.ncc },
        { label: 'TF',         value: srcCounts.tf },
        { label: 'RT',         value: srcCounts.rt },
        { label: 'Pallet',    value: totalPallets },
        { label: 'Thực nhập',  value: totalCartons.toLocaleString('vi-VN', { maximumFractionDigits: 1 }), tip: QTY_CONVERTED_TIP },
        { label: 'Hoàn thành', value: summary?.completed ?? 0 },
        ...(totalPages > 1 ? [{ label: 'Trang', value: `${page}/${totalPages}` }] : []),
      ]} />

      {/* Scrollable content + Pane (Manhattan Insight) */}
      <div className="flex flex-1 min-h-0">
       <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {isLoading ? (
          <div className="p-4"><TableSkeleton rows={5} cols={6} /></div>
        ) : filteredOrders.length === 0 ? (
          <EmptyState
            icon={PackagePlus}
            title="Chưa có phiếu nhập"
            description={hasClientFilters ? 'Không có kết quả phù hợp với bộ lọc' : hasDate ? 'Không có phiếu nhập trong khoảng thời gian đã chọn' : 'Tạo phiếu nhập kho để bắt đầu quét hàng vào kho.'}
            action={!hasClientFilters && can(perms, 'inbound', 'create') ? (
              <Button onClick={() => setCreateMode('FACTORY')}>
                <Plus className="h-4 w-4 mr-2" /> Tạo phiếu nhập
              </Button>
            ) : undefined}
          />
        ) : (
          <>
            {/* Orders table — cột kéo giãn được (colgroup + table-fixed), scroll ngang ở đáy */}
            <Table className="table-fixed [&_td]:overflow-hidden [&_th]:overflow-hidden [&_th]:border-r [&_th]:border-slate-200 [&_td]:border-r [&_td]:border-slate-100" style={{ width: totalWidth, minWidth: '100%' }}>
                <colgroup>
                  {colW.map((w, i) => <col key={i} style={{ width: w }} />)}
                </colgroup>
                <TableHeader>
                  <TableRow>
                    {INBOUND_COLS.map((c, i) => (
                      <TableHead key={c.id}
                        className={`text-[10px] font-medium text-slate-500 py-1.5 whitespace-nowrap ${i === 0 ? 'px-0' : 'px-2'} ${c.align === 'right' ? 'text-right' : ''} ${c.id === 'date' ? 'sticky left-0 z-20 bg-slate-50' : ''}`}>
                        {c.label}
                        {c.resize !== false && i > 0 && (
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
                  {sortedOrders.flatMap((order, i) => {
                    if (order.receipt_group) {
                      const rg = order.receipt_group
                      const block = receiptBlocks.get(rg) ?? [order]
                      const k = block.findIndex(o => o.id === order.id)
                      const open = openReceipts.has(rg)
                      const out: React.ReactNode[] = []
                      if (k === 0) out.push(
                        <ReceiptRow key={`rc-${rg}`} lines={block} open={open} dense={dense}
                          onToggle={e => { e.stopPropagation(); toggleReceipt(rg) }}
                          onOpen={() => navigate(`/wms/inbound/phieu/${rg}`)}
                          onScan={block.some(o => o.status === 'OPEN' && o.material?.no_qr_tracking !== true) && can(perms, 'inbound', 'scan')
                            ? e => { e.stopPropagation(); unlockAudio(); navigate(`/wms/inbound/phieu/${rg}?scan=1`) } : undefined}
                          onEdit={block.some(o => o.status === 'OPEN') && can(perms, 'inbound', 'edit')
                            ? e => { e.stopPropagation(); openEditNccGroup(order) } : undefined} />)
                      if (open) out.push(
                        <InboundRow key={order.id} order={order} dense={dense} selected={order.id === selectedId}
                          onClick={() => navigate(`/wms/inbound/${order.id}`)}
                          onScan={order.status === 'OPEN' && !!order.location_id && can(perms, 'inbound', 'scan')
                            ? (e) => { e.stopPropagation(); unlockAudio(); setScanOrderId(order.id) } : undefined}
                          bracketPos={k === block.length - 1 ? 'last' : 'middle'} />)
                      return out
                    }
                    const bpos     = bracketPositions.get(order.id) ?? 'none'
                    const prevBpos = i > 0 ? (bracketPositions.get(sortedOrders[i - 1].id) ?? 'none') : 'none'
                    // Hàng trống ~10px ngăn cách giữa các nhóm (không border, không nền) — như margin giữa 2 card
                    const spacerBefore = bpos === 'first' && i > 0 && prevBpos !== 'last'
                    const spacerAfter  = bpos === 'last'
                    const nodes: React.ReactNode[] = []
                    if (spacerBefore) nodes.push(<tr key={`sp-b-${order.id}`} aria-hidden><td colSpan={INBOUND_COLS.length} className="p-0 border-0 bg-transparent"><div className="h-2.5" /></td></tr>)
                    nodes.push(
                      <InboundRow
                        key={order.id}
                        order={order}
                        dense={dense}
                        selected={order.id === selectedId}
                        onClick={() => { if (isDesktop) setSelectedId(order.id); else navigate(`/wms/inbound/${order.id}`) }}
                        onDoubleClick={() => navigate(`/wms/inbound/${order.id}`)}
                        onScan={order.status === 'OPEN' && !!order.location_id && can(perms, 'inbound', 'scan')
                          ? (e) => { e.stopPropagation(); unlockAudio(); setScanOrderId(order.id) }
                          : undefined}
                        onEditGroup={(order.source_type === 'NCC' || !!order.receipt_group) && order.status === 'OPEN' && can(perms, 'inbound', 'edit')
                          ? (e) => { e.stopPropagation(); openEditNccGroup(order) }
                          : undefined}
                        pinned={isPinned(order.id)}
                        onPin={(e) => {
                          e.stopPropagation()
                          isPinned(order.id)
                            ? unpin(order.id)
                            : pin({ id: order.id, import_code: order.import_code ?? order.id.slice(0, 8), status: order.status, location_code: order.location?.location_code, mat_code: order.material?.material_code })
                        }}
                        bracketPos={bpos}
                      />
                    )
                    if (spacerAfter) nodes.push(<tr key={`sp-a-${order.id}`} aria-hidden><td colSpan={INBOUND_COLS.length} className="p-0 border-0 bg-transparent"><div className="h-2.5" /></td></tr>)
                    return nodes
                  })}
                </TableBody>
              </Table>

              <PagerNav page={page} totalPages={totalPages} onPage={p => setInbound({ page: p })} />
          </>
        )}
       </div>
       {selectedOrder && (
         <InboundPane order={selectedOrder} onClose={() => setSelectedId(null)} canScan={can(perms, 'inbound', 'scan')} />
       )}
      </div>

      {!isLoading && (
        <ListFooter
          page={page} pageSize={pageSize} total={total} unit="dòng"   // phân trang theo DÒNG mã — phiếu chung nhiều dòng (26/11); ô Phiếu nhập ở dải tổng đếm phiếu
          onPageSize={n => setInbound({ pageSize: n, page: 1 })}
          right={`${totalPallets} pallet · ${QTY_CONVERTED_LABEL} ${totalCartons.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}`}
        />
      )}
     </div>

      <CreateOrderDialog
        open={createMode !== null || !!editNccGroup}
        initialMode={createMode ?? 'FACTORY'}
        onClose={() => { setCreateMode(null); setEditNccGroup(null) }}
        editGroup={editNccGroup}
        onReturnCreated={r => {
          setCreateMode(null)
          // một mã ⇒ mở thẳng phiếu nhập để quét; nhiều mã ⇒ ở lại danh sách (các phiếu "RT" vừa lập hiện đầu ngày hôm nay)
          if (r.imports.length === 1) navigate(`/wms/inbound/${r.imports[0].id}`)
          else toast({ title: `Đã lập phiếu trả ${r.return_code}`, description: `${r.imports.length} phiếu nhập: ${r.imports.map(i => i.import_code).join(', ')}` })
        }}
      />

      {/* Quét QR ngay trên trang danh sách (không rời sang chi tiết) */}
      {scanOrderId && (
        <InboundScanSheetById importId={scanOrderId} employeeId={user?.id} onClose={() => setScanOrderId(null)} />
      )}

    </div>
  )
}

// Trạng thái dòng nhập → key dùng chung (màu chữ + gạch ngang, không fill nền)
export function inboundKey(order: InboundOrder): RowStatusKey {
  if (order.status === 'COMPLETED') return 'completed'
  const used = order.location_used_slots ?? 0
  const max  = order.location?.max_pallets ?? 0
  if (max > 0 && used >= max) return 'full'
  if ((order._count?.inventory_entries ?? 0) > 0) return 'inProgress'
  return 'pending'
}

type StatusInfo = { label: string; variant: 'success' | 'info' | 'warning' | 'slate' }
export const INBOUND_BADGE: Record<RowStatusKey, StatusInfo> = {
  completed:  { label: 'Hoàn thành', variant: 'info' },
  full:       { label: 'Đầy vị trí', variant: 'info' },
  inProgress: { label: 'Đang nhập',  variant: 'warning' },
  pending:    { label: 'Chưa nhập',  variant: 'slate' },
  scanDone:   { label: 'Đang nhập',  variant: 'warning' },
  assigned:   { label: 'Đang nhập',  variant: 'warning' },
  paused:     { label: 'Đang nhập',  variant: 'warning' },
  // hai khóa thêm cho tình trạng mẻ MES (18/11) — phiếu nhập không bao giờ ra hai khóa này
  review:     { label: 'Chưa nhập',  variant: 'slate' },
  cancelled:  { label: 'Chưa nhập',  variant: 'slate' },
}
function inboundStatus(order: InboundOrder): StatusInfo {
  return INBOUND_BADGE[inboundKey(order)]
}

// Ô TIẾN ĐỘ (% + thanh) — MỘT khuôn cho dòng phiếu ở danh sách, dòng mã của trang phiếu chung và dòng phiếu chung (luật % / đủ:
// utils/inboundProgress.ts — user 26/11 "các format khi hàng đủ, thiếu, xong… tương tự như khi xem ở 1 phiếu bình thường").
export function InboundProgress({ p }: { p: InboundProgressInfo | null }) {
  if (!p) return <span className="text-[10px] text-slate-300">—</span>
  return (
    <div className="flex flex-col items-end gap-0.5" data-testid="inbound-progress">
      <span className={`text-[10px] font-semibold tabular-nums ${p.done ? 'text-green-600' : 'text-amber-600'}`}>{p.pct}%</span>
      <div className="h-1 w-12 rounded-full bg-slate-200 overflow-hidden">
        <div className={`h-full ${p.done ? 'bg-green-500' : 'bg-amber-500'}`} style={{ width: `${Math.min(100, p.pct)}%` }} />
      </div>
    </div>
  )
}

function InboundRow({ order, onClick, onDoubleClick, onScan, onEditGroup, onPin, pinned, bracketPos = 'none', dense = true, selected = false }: {
  order: InboundOrder; onClick: () => void
  onDoubleClick?: () => void
  onScan?: (e: React.MouseEvent) => void
  onEditGroup?: (e: React.MouseEvent) => void
  onPin?: (e: React.MouseEvent) => void
  pinned?: boolean
  bracketPos?: BracketPos
  dense?: boolean
  selected?: boolean
}) {
  const dateFull = order.import_date ? format(parseISO(order.import_date), 'dd-MM-yy', { locale: vi }) : '—'
  const isRowToday = order.import_date?.slice(0, 10) === TODAY()
  const importer = order.imported_by_emp?.name ?? order.created_by_emp?.name ?? '—'
  const matName  = order.material?.short_name ?? order.material?.material_description ?? '—'
  const matCode  = order.material?.material_code ?? ''
  const pallets  = order._count.inventory_entries
  const doCodes  = order.source_type === 'TRANSFER' ? (order as any).from_gdo_delivery_codes as string[] | undefined : undefined
  const tmsCode  = (order as any).tms_order?.order_code ?? null
  const isTransfer = order.source_type === 'TRANSFER'
  // Biển số xe: NCC → từ đăng ký cổng; TF → từ GDO nguồn; SX → trống (không cổng, không GDO nguồn)
  const plateNo  = (isTransfer ? (order as any).from_gdo?.license_plate : (order as any).gate_registration?.license_plate) || null
  // Số DO: chỉ chuyển kho (TF) mới có (mã DO của GDO nguồn)
  const doText   = isTransfer && doCodes?.length ? doCodes.join(', ') : null

  // Mô hình "1 phiếu = 1 vị trí": ô Vị trí hiện vị trí HIỆN TẠI của phiếu (order.location, =vị trí
  // chọn cuối). Nếu có pallet đang nằm ở vị trí KHÁC (lệch) → CẢNH BÁO (không tự dời dữ liệu).
  const curLocCode = order.location?.location_code ?? null
  const palletLocs = [...new Set(
    (((order as any).entries_by_location ?? []) as { loc: string }[])
      .map(e => e.loc.split('-')[0])
      .filter(c => c && c !== '(chưa xác định)')
  )]
  const offLocs   = palletLocs.filter(c => c !== curLocCode)
  const locText   = curLocCode ?? (palletLocs[0] ?? '—')
  const locMismatch = offLocs.length > 0
  const locTitle  = locMismatch ? `⚠ Pallet đang ở vị trí khác: ${offLocs.join(', ')}` : undefined

  const showBracket = bracketPos !== 'none' && bracketPos !== 'only'
  const st = inboundStatus(order)

  return (
    <TableRow className={`cursor-pointer ${rowText(inboundKey(order))} ${dense ? '' : '[&_td]:py-2.5'} ${selected ? 'bg-sky-50' : showBracket ? 'bg-slate-50' : ''} ${showBracket && bracketPos === 'first' ? '[&_td]:border-t [&_td]:!border-t-slate-300' : ''} ${showBracket && bracketPos === 'last' ? '[&_td]:!border-b-slate-300' : ''}`} onClick={onClick} onDoubleClick={onDoubleClick}>
      {/* Col 1: Pin + bracket connector */}
      <TableCell className="w-8 px-0 py-0 relative">
        {showBracket && (
          <div className="absolute pointer-events-none" style={{
            right: 0,
            width: '10px',
            top: bracketPos === 'first' ? '50%' : 0,
            bottom: bracketPos === 'last' ? '50%' : 0,
            borderLeft: '2px solid #0f172a',
            ...(bracketPos === 'first' ? { borderTop: '2px solid #0f172a', borderTopLeftRadius: '3px' } : {}),
            ...(bracketPos === 'last'  ? { borderBottom: '2px solid #0f172a', borderBottomLeftRadius: '3px' } : {}),
          }} />
        )}
        <div className="flex items-center justify-center py-1 pl-1 pr-3 h-full">
          {onPin && (
            <button
              onClick={onPin}
              title={pinned ? 'Bỏ đánh dấu' : 'Đánh dấu đang làm'}
              className="p-0.5 rounded hover:bg-slate-100 transition-colors"
            >
              <Bookmark className={`h-3.5 w-3.5 transition-colors ${pinned ? 'fill-amber-400 text-amber-500' : 'text-slate-300 hover:text-slate-500'}`} />
            </button>
          )}
        </div>
      </TableCell>

      {/* Col 2: Ngày nhập (sticky-left để giữ context khi scroll ngang) */}
      <TableCell className={`px-2 py-1 whitespace-nowrap sticky left-0 z-10 ${selected ? 'bg-sky-50' : showBracket ? 'bg-slate-50' : 'bg-white'}`}>
        <div className="flex items-center gap-0.5">
          <span className="text-[10px] font-medium tabular-nums">{dateFull}</span>
          {isRowToday && <span className="text-[10px] text-blue-600 font-medium ml-0.5">HN</span>}
          <span className={`text-[8px] px-1 py-0.5 rounded font-medium ml-0.5 ${
            order.source_type === 'NCC'      ? 'bg-amber-100 text-amber-700'
            : order.source_type === 'TRANSFER' ? 'bg-purple-100 text-purple-700'
            : order.source_type === 'RETURN'   ? 'bg-rose-100 text-rose-700'
            : 'bg-blue-100 text-blue-600'
          }`} title={order.source_type === 'RETURN' && order.inbound_return ? `Trả về ${order.inbound_return.return_code}${order.inbound_return.group_code ? ` · chuyến ${order.inbound_return.group_code}` : ' (lập tay)'} · ${order.inbound_return.reason}` : undefined}>
            {order.source_type === 'NCC' ? 'NCC' : order.source_type === 'TRANSFER' ? 'TF' : order.source_type === 'RETURN' ? 'RT' : 'SX'}</span>
          {onEditGroup && (
            <button onClick={onEditGroup} title="Sửa nhóm"
              className="text-slate-300 hover:text-blue-500 transition-colors ml-1">
              <Pencil className="h-3 w-3" />
            </button>
          )}
        </div>
      </TableCell>

      {/* Col 3: Vị trí */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        <div className="flex items-center justify-between gap-1 w-full">
          <span className="flex items-center gap-0.5 min-w-0">
            <span className="text-[10px] font-mono font-semibold truncate" title={locTitle}>{locText}</span>
            {locMismatch && <AlertTriangle className="h-3 w-3 text-amber-500 shrink-0" />}
          </span>
          {onScan && (
            <button
              onClick={onScan}
              className="flex items-center gap-0.5 text-[10px] font-medium text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 rounded px-1.5 py-1 transition-colors"
              title="Thêm pallet"
            >
              <ScanIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </TableCell>

      {/* Col 4: Mã hàng */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {matCode
          ? <span className="text-[10px] text-slate-500 font-mono truncate block" title={matCode}>{matCode}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>

      {/* Col 5: Tên hàng */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        <span className="text-[10px] font-medium truncate block" title={matName}>{matName}</span>
      </TableCell>

      {/* Col 6: NCC (nhà cung cấp) — sau Tên hàng */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {(order as any).ncc?.name
          ? <span className="text-[10px] truncate block" title={(order as any).ncc.name}>{(order as any).ncc.name}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>

      {/* Col 7: Thực nhập */}
      <TableCell className="px-2 py-1 text-right whitespace-nowrap">
        <span className="text-[10px] font-semibold tabular-nums">{qtyEntryText(order.total_cartons ?? 0, qtyMainUnits(order.material))}</span>
        <span className="text-[10px] text-slate-400 ml-0.5">{qtyUnitLabel(qtyMainUnits(order.material))}</span>
        <QtyPackHintLine qty={order.total_cartons ?? 0} mat={order.material} />
      </TableCell>

      {/* Col 8: Thùng KH */}
      <TableCell className="px-2 py-1 text-right whitespace-nowrap">
        {order.planned_cartons != null ? (
          <>
            <span className={`text-[10px] font-semibold tabular-nums ${(order.total_cartons ?? 0) < order.planned_cartons ? 'text-red-600' : ''}`}>
              {qtyEntryText(order.planned_cartons, qtyMainUnits(order.material))}
            </span>
            <span className="text-[10px] text-slate-400 ml-0.5">{qtyUnitLabel(qtyMainUnits(order.material))}</span>
            <QtyPackHintLine qty={order.planned_cartons} mat={order.material} />
          </>
        ) : (
          <span className="text-[10px] text-slate-300">—</span>
        )}
      </TableCell>

      {/* Col 9: Tiến độ (Thực nhập / Thùng KH) */}
      <TableCell className="px-2 py-1 whitespace-nowrap text-right">
        <InboundProgress p={inboundProgressOf(order.total_cartons ?? 0, order.planned_cartons)} />
      </TableCell>

      {/* Col 10: Biển số xe */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {plateNo
          ? <span className={`text-[10px] font-mono truncate block ${isTransfer ? 'text-purple-600' : 'text-slate-600'}`} title={plateNo}>{plateNo}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>

      {/* Col 11: Số DO (chỉ TF) */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {doText
          ? <span className="text-[10px] font-mono text-purple-600 truncate block" title={doText}>{doText}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>

      {/* Col 12: Mã phiếu */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {order.import_code
          ? <span className="text-[10px] font-mono font-semibold truncate block" title={order.import_code}>{order.import_code}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>

      {/* Col 13: Mã lệnh (TMS) */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {tmsCode
          ? <span className="text-[10px] font-mono truncate block opacity-80" title={tmsCode}>{tmsCode}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>

      {/* Col 14: Pallet */}
      <TableCell className="px-2 py-1 text-right whitespace-nowrap">
        <span className="text-[10px] font-semibold tabular-nums">{pallets}</span>
        <span className="text-[10px] text-slate-400 ml-0.5">pl</span>
      </TableCell>

      {/* Col 15: Người nhập */}
      <TableCell className="px-2 py-1">
        <div className="text-[10px] max-w-[90px] truncate" title={importer}>{importer}</div>
      </TableCell>

      {/* Col 10: Ca */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {order.shift
          ? <span className="text-[10px] font-medium">{order.shift.name}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>

      {/* Col 11: Ghi chú */}
      <TableCell className="px-2 py-1">
        <div className="text-[10px] truncate" title={order.notes ?? undefined}>{order.notes ?? '—'}</div>
      </TableCell>

      {/* Col: Kho nhập */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {order.warehouse?.name
          ? <span className="text-[10px] truncate block" title={order.warehouse.name}>{order.warehouse.name}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>

      {/* Col cuối: Trạng thái */}
      <TableCell className="px-2 py-1 whitespace-nowrap">
        <Badge variant={st.variant} className="px-1.5 py-0 text-[10px] font-medium">{st.label}</Badge>
      </TableCell>

    </TableRow>
  )
}

// ─── Dòng PHIẾU CHUNG (26/11) — một dòng cho cả chứng từ nhiều mã; cột khớp INBOUND_COLS ───
function ReceiptRow({ lines, open, dense = true, onToggle, onOpen, onScan, onEdit }: {
  lines: InboundOrder[]; open: boolean; dense?: boolean
  onToggle: (e: React.MouseEvent) => void; onOpen: () => void
  onScan?: (e: React.MouseEvent) => void; onEdit?: (e: React.MouseEvent) => void
}) {
  const f = lines[0]
  const rc = f.receipt
  const dateFull = f.import_date ? format(parseISO(f.import_date), 'dd-MM-yy', { locale: vi }) : '—'
  const isRowToday = f.import_date?.slice(0, 10) === TODAY()
  const n = lines.length
  const got = lines.filter(o => (o.total_cartons ?? 0) > 0).length
  const withPlan = lines.filter(o => (o.planned_cartons ?? 0) > 0)
  const full = withPlan.filter(o => (o.total_cartons ?? 0) >= (o.planned_cartons ?? 0) - 1e-9).length
  const short = withPlan.filter(o => (o.total_cartons ?? 0) > 0 && (o.total_cartons ?? 0) < (o.planned_cartons ?? 0) - 1e-9).length
  const over = withPlan.filter(o => (o.total_cartons ?? 0) > (o.planned_cartons ?? 0) + 1e-9).length
  const pallets = lines.reduce((a, o) => a + (o._count?.inventory_entries ?? 0), 0)
  const prog = receiptProgressOf(lines.map(o => ({ received: o.total_cartons ?? 0, planned: o.planned_cartons })))
  const key: RowStatusKey = lines.every(o => o.status === 'COMPLETED') ? 'completed' : got > 0 ? 'inProgress' : 'pending'
  const st = INBOUND_BADGE[key]
  const loc = lines.find(o => o.location?.location_code)?.location?.location_code ?? '—'
  const plate = (f as { gate_registration?: { license_plate?: string | null } | null }).gate_registration?.license_plate ?? null
  const tmsCode = (f as { tms_order?: { order_code?: string } | null }).tms_order?.order_code ?? null
  const importer = f.imported_by_emp?.name ?? f.created_by_emp?.name ?? '—'
  const ncc = (f as { ncc?: { name?: string } | null }).ncc?.name ?? null
  const isNcc = f.source_type === 'NCC'
  return (
    <TableRow data-testid="receipt-row" className={`cursor-pointer ${rowText(key)} ${dense ? '' : '[&_td]:py-2.5'} bg-sky-50/60 hover:bg-sky-50 ${open ? '[&_td]:border-t [&_td]:!border-t-slate-300' : ''}`} onClick={onOpen}>
      <TableCell className="w-8 px-0 py-0 relative">
        {open && <div className="absolute pointer-events-none" style={{ right: 0, width: '10px', top: '50%', bottom: 0, borderLeft: '2px solid #0f172a', borderTop: '2px solid #0f172a', borderTopLeftRadius: '3px' }} />}
        <div className="flex items-center justify-center py-1 pl-1 pr-3 h-full">
          <button onClick={onToggle} title={open ? 'Thu gọn các mã' : `Xem ${n} mã của phiếu`} data-testid="receipt-toggle"
            className="p-0.5 rounded hover:bg-white text-slate-500">
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
        </div>
      </TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap sticky left-0 z-10 bg-sky-50">
        <div className="flex items-center gap-0.5">
          <span className="text-[10px] font-medium tabular-nums">{dateFull}</span>
          {isRowToday && <span className="text-[10px] text-blue-600 font-medium ml-0.5">HN</span>}
          <span className={`text-[8px] px-1 py-0.5 rounded font-medium ml-0.5 ${isNcc ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-600'}`}>{isNcc ? 'NCC' : 'SX'}</span>
          {onEdit && (
            <button onClick={onEdit} title="Sửa phiếu" className="text-slate-300 hover:text-blue-500 transition-colors ml-1"><Pencil className="h-3 w-3" /></button>
          )}
        </div>
      </TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap">
        <div className="flex items-center justify-between gap-1 w-full">
          <span className="text-[10px] font-mono font-semibold truncate">{loc}</span>
          {onScan && (
            <button onClick={onScan} title="Quét tem — app tự vào đúng mã" data-testid="receipt-row-scan"
              className="flex items-center gap-0.5 text-[10px] font-medium text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 rounded px-1.5 py-1 transition-colors">
              <ScanIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap"><span className="text-[10px] font-semibold text-sky-700 inline-flex items-center gap-0.5"><Layers className="h-3 w-3" />{n} mã</span></TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap">
        <span className="text-[10px] font-semibold truncate block" title={rc?.doc_no ? `Số chứng từ ${rc.doc_no}` : undefined}>
          Phiếu chung{rc?.doc_no ? <span className="font-normal text-slate-500"> · CT {rc.doc_no}</span> : null}
        </span>
      </TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap">
        {ncc ? <span className="text-[10px] truncate block" title={ncc}>{ncc}</span> : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>
      <TableCell className="px-2 py-1 text-right whitespace-nowrap" title="Số mã đã nhận hàng / số mã của phiếu">
        <span className="text-[10px] font-semibold tabular-nums">{got}/{n}</span><span className="text-[10px] text-slate-400 ml-0.5">mã</span>
      </TableCell>
      <TableCell className="px-2 py-1 text-right whitespace-nowrap" title="Mã nhận thiếu / thừa so kế hoạch">
        {short || over
          ? <span className="text-[10px] font-semibold">{short ? <span className="text-red-600">thiếu {short}</span> : null}{short && over ? ' · ' : ''}{over ? <span className="text-blue-600">thừa {over}</span> : null}</span>
          : <span className="text-[10px] text-slate-300">—</span>}
      </TableCell>
      {/* Tiến độ cùng khuôn % + thanh với dòng phiếu thường; % = trung bình tiến độ từng mã */}
      <TableCell className="px-2 py-1 whitespace-nowrap text-right" title={withPlan.length ? `${full}/${withPlan.length} mã đủ kế hoạch — % là trung bình tiến độ từng mã` : undefined}>
        <InboundProgress p={prog} />
      </TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap">{plate ? <span className="text-[10px] font-mono text-slate-600 truncate block">{plate}</span> : <span className="text-[10px] text-slate-300">—</span>}</TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap"><span className="text-[10px] text-slate-300">—</span></TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap">
        <span className="text-[10px] font-mono font-semibold truncate block text-sky-700" title={rc?.receipt_code ?? undefined}>{rc?.receipt_code ?? '—'}</span>
      </TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap">{tmsCode ? <span className="text-[10px] font-mono truncate block opacity-80">{tmsCode}</span> : <span className="text-[10px] text-slate-300">—</span>}</TableCell>
      <TableCell className="px-2 py-1 text-right whitespace-nowrap"><span className="text-[10px] font-semibold tabular-nums">{pallets}</span><span className="text-[10px] text-slate-400 ml-0.5">pl</span></TableCell>
      <TableCell className="px-2 py-1"><div className="text-[10px] max-w-[90px] truncate" title={importer}>{importer}</div></TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap">{f.shift ? <span className="text-[10px] font-medium">{f.shift.name}</span> : <span className="text-[10px] text-slate-300">—</span>}</TableCell>
      <TableCell className="px-2 py-1"><div className="text-[10px] truncate" title={f.notes ?? undefined}>{f.notes ?? '—'}</div></TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap">{f.warehouse?.name ? <span className="text-[10px] truncate block">{f.warehouse.name}</span> : <span className="text-[10px] text-slate-300">—</span>}</TableCell>
      <TableCell className="px-2 py-1 whitespace-nowrap"><Badge variant={st.variant} className="px-1.5 py-0 text-[10px] font-medium">{st.label}</Badge></TableCell>
    </TableRow>
  )
}
