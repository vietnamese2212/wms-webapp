import { useState, useEffect, useMemo, Fragment } from 'react'
import type { AxiosError } from 'axios'
import { Plus, Pencil, Trash2, Truck, Clock, Building2, Settings2, X, GripVertical, ChevronUp, ChevronDown } from 'lucide-react'
import { formatDate, formatDateTime, normalizeLicensePlate, normalizePhone } from '@/utils/formatters'
import { Button }   from '@/components/ui/button'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import { Input }    from '@/components/ui/input'
import { Label }    from '@/components/ui/label'
import { Switch }   from '@/components/ui/switch'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { FormSheet } from '@/components/shared/FormSheet'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SearchInput } from '@/components/shared/SearchInput'
import { PickWarehouse, ScopeLead } from '@/components/shared/ScopeBadge'
import { WarehouseSingleSelect } from '@/components/shared/WarehouseSingleSelect'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { PagerNav, ListFooter } from '@/components/shared/ListPager'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { toast } from '@/components/ui/use-toast'
import {
  useVehicleTypes, useCreateVehicleType, useUpdateVehicleType, useReorderVehicleTypes, useDeleteVehicleType,
  useSlotTemplates, useUpdateSlotTemplate, useDeleteSlotTemplate, useBatchSlotTemplates, useSlotApplyInfo, useDeleteSlotTemplateCluster,
  useTransportCompanies, useCreateTransportCompany, useUpdateTransportCompany, useDeleteTransportCompany,
  useTmsVehicles, useTmsVehiclesPaged, useCreateTmsVehicle, useUpdateTmsVehicle, useDeleteTmsVehicle,
} from '@/api/hooks'
import { useScopedWarehouses, useScopedWhTypes } from '@/hooks/useUserScope'
import { VehicleModelsPanel } from '@/components/tms/VehicleModelsPanel'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { can, canAccess, type ModulePermissions } from '@/config/permissions'
import { useAuthStore } from '@/stores/authStore'
import { useSharedEdit } from '@/hooks/useSharedEdit'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import type { TmsVehicleType, SlotTemplate, TransportCompany, TmsVehicle } from '@/types'

const DOW_LABEL: Record<number, string> = { 1:'T2', 2:'T3', 3:'T4', 4:'T5', 5:'T6', 6:'T7', 0:'CN' }
const DOW_BUTTONS = [1, 2, 3, 4, 5, 6, 0]   // T2–T7 rồi CN cuối
const dowOrder = (d: number) => (d === 0 ? 7 : d)   // CN xếp cuối khi hiển thị

function apiMsg(err: unknown) {
  return (err as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? String(err)
}

// ─── VehicleType form ────────────────────────────────────────────────────────

function VehicleTypeDialog({ vt, open, onClose }: { vt: TmsVehicleType | null; open: boolean; onClose: () => void }) {
  const isEdit = !!vt
  const [code, setCode] = useState(vt?.code ?? '')
  const [name, setName] = useState(vt?.name ?? '')
  const [isActive, setIsActive] = useState(vt?.is_active ?? true)
  // Xe chở hàng ĐÃ LÊN PALLET (26/08) — quyết định CÁCH VẼ sơ đồ xếp xe, không dính gì tới đặt lịch.
  // Là CỜ chứ không đọc tên: danh mục đang có 'XE PALLET (16-17 PALLET)' / 'XE XÁ' nên tên đã ngầm
  // phân biệt, nhưng đổi tên danh mục sẽ làm luồng hỏng ÂM THẦM (ratchet role_by_vietnamese_name).
  const [isPalletTruck, setIsPalletTruck] = useState(vt?.is_pallet_truck ?? false)
  // Điều vận (07/10, user: "dòng xe pallet, container không ghép xe, chỉ Xá, SCA"): mặc định cho mọi dòng xe con — con / kho đè được
  const [allowMulti, setAllowMulti] = useState(vt?.allow_multi_vehicle ?? true)
  // Điều vận (08/10, user: "config TMS ở kho là không phù hợp — chuyển sang dòng xe cha"): xe tuyến liên tỉnh — đường vòng tối đa %
  const [detour, setDetour] = useState(vt?.detour_pct == null ? '' : String(Number(vt.detour_pct)))
  const [err, setErr] = useState('')

  const { mutate: create, isPending: creating } = useCreateVehicleType()
  const { mutate: update, isPending: updating } = useUpdateVehicleType()
  const isPending = creating || updating

  function handleSubmit() {
    setErr('')
    if (!code || !name) { setErr('Mã và tên là bắt buộc'); return }
    const dn = detour.trim() === '' ? null : Number(detour.replace(',', '.'))
    if (dn != null && !(Number.isFinite(dn) && dn >= 0 && dn <= 100)) { setErr('Đường vòng tối đa phải từ 0 đến 100 %, hoặc để trống'); return }
    if (isEdit) {
      update({ id: vt.id, name, is_active: isActive, is_pallet_truck: isPalletTruck, allow_multi_vehicle: allowMulti, detour_pct: dn }, { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
    } else {
      create({ code, name, is_pallet_truck: isPalletTruck, allow_multi_vehicle: allowMulti, detour_pct: dn }, { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
    }
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? 'Sửa loại xe' : 'Thêm loại xe'} size="sm"
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
        <Button size="sm" onClick={handleSubmit} disabled={isPending || !code || !name}>
          {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
        </Button>
      </>}>
      <div className="space-y-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
        <div className="space-y-1"><Label className="text-xs">Mã *</Label>
          <Input value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="PALLET, SCA, XA…"
            disabled={isEdit} className={isEdit ? 'bg-slate-50 cursor-not-allowed' : ''} />
          {isEdit && <p className="text-[10px] text-slate-400">Mã là định danh cố định, không sửa được.</p>}</div>
        <div className="space-y-1"><Label className="text-xs">Tên *</Label>
          <Input value={name} onChange={e => setName(e.target.value)} placeholder="Xe pallet, Xe SCA…" /></div>
        <div className="space-y-1 rounded border border-slate-200 bg-slate-50 px-2.5 py-2">
          <div className="flex items-center gap-2">
            <Switch id="vt-pallet" checked={isPalletTruck} onCheckedChange={setIsPalletTruck} />
            <Label htmlFor="vt-pallet" className="text-sm cursor-pointer">Xe chở pallet</Label>
          </div>
          <p className="text-[10px] text-slate-500">
            Bật: sơ đồ xếp xe <b>gom hàng lên pallet</b> rồi xếp pallet (sức chứa tính bằng chỗ pallet).
            Tắt: xếp <b>từng thùng</b> như xe xá, và không xếp khối pallet lên xe.
          </p>
        </div>
        <div className="space-y-1 rounded border border-slate-200 bg-slate-50 px-2.5 py-2">
          <div className="flex items-center gap-2">
            <Switch id="vt-multi" checked={allowMulti} onCheckedChange={setAllowMulti} />
            <Label htmlFor="vt-multi" className="text-sm cursor-pointer">Ghép nhiều xe trên một thẻ (điều vận)</Label>
          </div>
          <p className="text-[10px] text-slate-500">
            Bật: máy điều vận được dựng <b>một Số xe gồm nhiều xe</b> thuộc loại này (vd 8 tấn + 2 tấn). Tắt: mỗi thẻ một xe; đơn lớn hơn xe
            lớn nhất được vào nằm ở <b>khung chờ</b> cho người quyết. Là mặc định cho mọi dòng xe con — từng dòng xe / từng kho đổi riêng
            được ở tab Mã dòng xe.
          </p>
        </div>
        <div className="space-y-1 rounded border border-slate-200 bg-slate-50 px-2.5 py-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="vt-detour" className="text-sm flex-1">Xe tuyến liên tỉnh — đường vòng tối đa (%)</Label>
            <Input id="vt-detour" type="number" min={0} max={100} step={1} className="h-7 w-20 text-xs text-right"
              value={detour} onChange={e => setDetour(e.target.value)} placeholder="Tắt" />
          </div>
          <p className="text-[10px] text-slate-500">
            Máy điều vận được ghép đơn <b>khác tỉnh</b> lên xe loại này khi quãng kho → các điểm (gần trước) không dài hơn đi thẳng tới
            điểm xa nhất quá số % này. Trống = không ghép khác tỉnh. Là mặc định cho mọi dòng xe con — từng dòng xe / từng kho đổi riêng
            được ở tab Mã dòng xe (0 = tắt riêng).
          </p>
        </div>
        {isEdit && <div className="flex items-center gap-2">
          <Switch id="vt-active" checked={isActive} onCheckedChange={setIsActive} />
          <Label htmlFor="vt-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
        </div>}
      </div>
    </FormSheet>
  )
}

// ─── SlotTemplate: form gộp (tạo + sửa cả cụm) ───────────────────────────────
// Form đại diện SETUP khung giờ của 1 (loại xe × loại hàng): tick thứ + BẢNG khung giờ (giờ từ/đến/max).
// Lưu → BE upsert lưới (thứ × khung giờ) rồi áp xuống các ngày tương lai chưa booking.

type SlotRowDraft = { time_from: string; time_to: string; max_vehicles: string }

function SlotBatchDialog({ open, onClose, preset, warehouseId, warehouseName, vehicleTypes, cargoOptions, allTemplates }: {
  open: boolean; onClose: () => void
  preset: { vtId: string; cargoType: string } | null   // null = thêm mới
  warehouseId: string; warehouseName: string
  vehicleTypes: TmsVehicleType[]; cargoOptions: string[]; allTemplates: SlotTemplate[]
}) {
  const [vtId,      setVtId]      = useState(preset?.vtId ?? '')
  const [cargoType, setCargoType] = useState(preset?.cargoType ?? '')
  const [days,      setDays]      = useState<number[]>([1,2,3,4,5,6])
  const [slots,     setSlots]     = useState<SlotRowDraft[]>([{ time_from:'', time_to:'', max_vehicles:'1' }])
  const [loadedKey, setLoadedKey] = useState('')
  const [err, setErr] = useState('')

  const { mutate: batch, isPending } = useBatchSlotTemplates()
  const { data: applyInfo } = useSlotApplyInfo({ warehouse_id: warehouseId || undefined, vehicle_type_id: vtId || undefined, cargo_type: cargoType || undefined })

  const groupKey = vtId ? `${vtId}|${cargoType}` : ''
  const existingRows = allTemplates.filter(t => t.vehicle_type_id === vtId && t.cargo_type === cargoType)

  // Khi chọn (loại xe, loại hàng) → nạp cấu hình hiện có (nếu có) để sửa cả cụm; không có → khởi tạo trống
  useEffect(() => {
    if (!vtId || loadedKey === groupKey) return
    setLoadedKey(groupKey)
    const rows = allTemplates.filter(t => t.vehicle_type_id === vtId && t.cargo_type === cargoType)
    if (rows.length) {
      setDays([...new Set(rows.map(r => r.day_of_week))].sort((a,b) => a-b))
      const byTime = new Map<string, string>()
      for (const r of rows) { const k = `${r.time_from.slice(0,5)}|${r.time_to.slice(0,5)}`; if (!byTime.has(k)) byTime.set(k, String(r.max_vehicles)) }
      setSlots([...byTime.entries()].map(([k, max]) => { const [f,t] = k.split('|'); return { time_from:f, time_to:t, max_vehicles:max } }))
    } else {
      setDays([1,2,3,4,5,6]); setSlots([{ time_from:'', time_to:'', max_vehicles:'1' }])
    }
  }, [groupKey, vtId, cargoType, loadedKey, allTemplates])

  function toggleDay(d: number) { setDays(prev => prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d].sort((a,b) => a-b)) }
  function setSlot(i: number, patch: Partial<SlotRowDraft>) { setSlots(prev => prev.map((s, idx) => idx === i ? { ...s, ...patch } : s)) }

  function handleSubmit() {
    setErr('')
    if (!vtId) { setErr('Vui lòng chọn loại xe'); return }
    if (!cargoType) { setErr('Vui lòng chọn loại kho'); return }
    if (!days.length) { setErr('Chọn ít nhất 1 thứ'); return }
    const seen = new Set<string>()
    for (const s of slots) {
      const mv = Number(s.max_vehicles)
      if (!s.time_from || !s.time_to) { setErr('Mỗi khung giờ cần giờ bắt đầu và kết thúc'); return }
      if (s.max_vehicles === '' || !Number.isInteger(mv) || mv < 0) { setErr('Số xe tối đa phải là số ≥ 0 (đặt 0 để khóa khung giờ)'); return }
      if (s.time_from >= s.time_to) { setErr(`Giờ kết thúc phải sau giờ bắt đầu (${s.time_from}–${s.time_to})`); return }
      const k = `${s.time_from}-${s.time_to}`; if (seen.has(k)) { setErr(`Khung giờ ${s.time_from}–${s.time_to} bị lặp`); return } seen.add(k)
    }
    const clean = slots.map(s => ({ time_from: s.time_from, time_to: s.time_to, max_vehicles: Number(s.max_vehicles) }))
    batch({ warehouse_id: warehouseId, vehicle_type_id: vtId, cargo_type: cargoType, days_of_week: days, time_slots: clean },
      { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
  }

  const hasExisting = existingRows.length > 0
  return (
    <FormSheet
      open={open} onClose={onClose}
      title={preset ? 'Sửa cả cụm khung giờ' : 'Thêm khung giờ'}
      size="xl"
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
        <Button size="sm" onClick={handleSubmit} disabled={isPending}>
          {isPending ? 'Đang lưu…' : 'Lưu'}
        </Button>
      </>}
    >
        <div className="space-y-3">
          {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}

          <div className="text-[11px] text-slate-500">Kho: <span className="font-medium text-slate-700">{warehouseName}</span></div>

          {/* 2 dòng info khi cấu hình đã tồn tại */}
          {hasExisting && applyInfo && (
            <div className="rounded-lg bg-sky-50 border border-sky-200 px-3 py-2 space-y-1 text-[11px]">
              <div className="text-sky-800">Áp dụng được từ ngày: <span className="font-semibold">{applyInfo.applicable_from ? formatDate(applyInfo.applicable_from) : '—'}</span></div>
              {applyInfo.nearest_blocked
                ? <div className="text-amber-700">Ngày gần nhất còn dữ liệu cũ: <span className="font-semibold">{formatDate(applyInfo.nearest_blocked.date)}</span> — {applyInfo.nearest_blocked.booked} xe đã booking. <span className="text-amber-600">Gỡ booking ngày này rồi lưu lại để cập nhật.</span></div>
                : <div className="text-slate-500">Chưa ngày nào bị booking chặn — thay đổi áp cho mọi ngày tương lai.</div>}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label className="text-xs">Loại xe *</Label>
              <Select value={vtId || '__none__'} onValueChange={v => setVtId(v === '__none__' ? '' : v)} disabled={!!preset}>
                <SelectTrigger className={preset ? 'bg-slate-50' : ''}><SelectValue placeholder="Chọn loại xe" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— Chọn loại xe —</SelectItem>
                  {vehicleTypes.filter(v => v.is_active).map(v => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label className="text-xs">Loại kho *</Label>
              <Select value={cargoType || '__none__'} onValueChange={v => setCargoType(v === '__none__' ? '' : v)} disabled={!!preset}>
                <SelectTrigger className={preset ? 'bg-slate-50' : ''}><SelectValue placeholder="— Chọn loại kho —" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— Chọn loại kho —</SelectItem>
                  {cargoType && cargoType !== '__none__' && !cargoOptions.includes(cargoType) && (
                    <SelectItem value={cargoType}>{cargoType === 'ALL' ? 'Tất cả loại kho' : cargoType}</SelectItem>
                  )}
                  {cargoOptions.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Áp dụng thứ * <span className="font-normal text-slate-400">(mặc định T2–T7; chọn CN nếu cần)</span></Label>
            <div className="flex gap-1.5 flex-wrap">
              {DOW_BUTTONS.map(d => (
                <button key={d} type="button" onClick={() => toggleDay(d)}
                  className={`w-9 h-9 rounded-lg text-xs font-semibold border transition-all
                    ${days.includes(d) ? 'bg-blue-600 text-white border-blue-600' : 'border-slate-200 text-slate-500 hover:border-slate-400'}`}>
                  {DOW_LABEL[d]}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs">Khung giờ *</Label>
              <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[10px] gap-1" onClick={() => setSlots(prev => [...prev, { time_from:'', time_to:'', max_vehicles:'1' }])}>
                <Plus className="h-3 w-3" /> Thêm khung
              </Button>
            </div>
            <div className="rounded-lg border border-slate-200 divide-y divide-slate-100">
              <div className="grid grid-cols-[1fr_1fr_auto_auto] gap-2 px-2 py-1.5 bg-slate-50 text-[10px] font-medium text-slate-500 uppercase">
                <span>Giờ bắt đầu</span><span>Giờ kết thúc</span><span className="text-right w-16">Max xe</span><span className="w-6" />
              </div>
              {slots.map((s, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto_auto] gap-2 px-2 py-1.5 items-center">
                  <Input type="time" value={s.time_from} onChange={e => setSlot(i, { time_from: e.target.value })} className="h-8" />
                  <Input type="time" value={s.time_to} onChange={e => setSlot(i, { time_to: e.target.value })} className="h-8" />
                  <Input type="number" min="0" value={s.max_vehicles} onChange={e => setSlot(i, { max_vehicles: e.target.value })} className="h-8 w-16 text-right" />
                  <button type="button" disabled={slots.length <= 1} onClick={() => setSlots(prev => prev.filter((_, idx) => idx !== i))}
                    className="text-slate-400 hover:text-red-500 disabled:opacity-30 disabled:hover:text-slate-400 p-1" title="Xóa khung giờ này">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-slate-400">Lưu sẽ tạo khung giờ cho từng thứ đã chọn × từng dòng khung giờ.</p>
          </div>
        </div>
    </FormSheet>
  )
}

// ─── SlotTemplate: sửa lẻ 1 dòng (tùy biến giờ/số xe của riêng 1 thứ) ─────────

function SlotRowEditDialog({ st, open, onClose, cargoOptions }: {
  st: SlotTemplate; open: boolean; onClose: () => void; cargoOptions: string[]
}) {
  const [cargoType,   setCargoType]   = useState(st.cargo_type)
  const [timeFrom,    setTimeFrom]    = useState(st.time_from.slice(0,5))
  const [timeTo,      setTimeTo]      = useState(st.time_to.slice(0,5))
  const [maxVehicles, setMaxVehicles] = useState(String(st.max_vehicles))
  const [isActive,    setIsActive]    = useState(st.is_active)
  const [err, setErr] = useState('')

  const { mutate: update, isPending } = useUpdateSlotTemplate()

  function handleSubmit() {
    setErr('')
    const mv = Number(maxVehicles)
    if (!timeFrom || !timeTo || maxVehicles === '' || !Number.isInteger(mv) || mv < 0) { setErr('Vui lòng điền đủ thông tin (số xe tối đa ≥ 0)'); return }
    if (timeFrom >= timeTo) { setErr('Giờ kết thúc phải sau giờ bắt đầu'); return }
    update({ id: st.id, time_from: timeFrom, time_to: timeTo, max_vehicles: Number(maxVehicles), cargo_type: cargoType, is_active: isActive },
      { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
  }

  return (
    <FormSheet open={open} onClose={onClose} title={<>Sửa khung giờ · {DOW_LABEL[st.day_of_week] ?? st.day_of_week}</>} size="sm"
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
        <Button size="sm" onClick={handleSubmit} disabled={isPending}>
          {isPending ? 'Đang lưu…' : 'Lưu'}
        </Button>
      </>}>
      <div className="space-y-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
        <p className="text-[11px] text-slate-500">Sửa riêng dòng <span className="font-medium text-slate-700">{st.vehicle_type?.name ?? '—'} · {DOW_LABEL[st.day_of_week] ?? st.day_of_week}</span>. Thay đổi áp xuống các ngày tương lai chưa booking.</p>
        <div className="space-y-1"><Label className="text-xs">Loại hàng</Label>
          <Select value={cargoType} onValueChange={setCargoType}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Tất cả loại hàng</SelectItem>
              {cargoOptions.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label className="text-xs">Giờ bắt đầu *</Label>
            <Input type="time" value={timeFrom} onChange={e => setTimeFrom(e.target.value)} /></div>
          <div className="space-y-1"><Label className="text-xs">Giờ kết thúc *</Label>
            <Input type="time" value={timeTo} onChange={e => setTimeTo(e.target.value)} /></div>
        </div>
        <div className="space-y-1"><Label className="text-xs">Số xe tối đa *</Label>
          <Input type="number" min="0" value={maxVehicles} onChange={e => setMaxVehicles(e.target.value)} /></div>
        <div className="flex items-center gap-2">
          <Switch id="st-active" checked={isActive} onCheckedChange={setIsActive} />
          <Label htmlFor="st-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
        </div>
      </div>
    </FormSheet>
  )
}

// ─── TransportCompany form ───────────────────────────────────────────────────

function TransportCompanyDialog({ co, open, onClose }: { co: TransportCompany | null; open: boolean; onClose: () => void }) {
  const isEdit = !!co
  const [code,     setCode]     = useState(co?.code         ?? '')
  const [name,     setName]     = useState(co?.name         ?? '')
  const [type,     setType]     = useState<'ĐVVT' | 'NCC'>(co?.type ?? 'ĐVVT')
  const [aliasCodes, setAliasCodes] = useState((co?.alias_codes ?? []).join(', '))
  const [contact,  setContact]  = useState(co?.contact_name  ?? '')
  const [phone,    setPhone]    = useState(co?.contact_phone ?? '')
  const [isActive, setIsActive] = useState(co?.is_active ?? true)
  const [tenderRequired, setTenderRequired] = useState(co?.tender_required === true)
  const [err, setErr] = useState('')

  const { mutate: create, isPending: creating } = useCreateTransportCompany()
  const { mutate: update, isPending: updating } = useUpdateTransportCompany()
  const isPending = creating || updating

  function handleSubmit() {
    setErr('')
    if (!code || !name) { setErr('Mã và tên là bắt buộc'); return }
    const tender_required = type === 'ĐVVT' && tenderRequired
    if (isEdit) {
      update({ id: co.id, name, type, contact_name: contact || undefined, contact_phone: phone || undefined, is_active: isActive, alias_codes: aliasCodes, tender_required },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
    } else {
      create({ code, name, type, contact_name: contact || undefined, contact_phone: phone || undefined, alias_codes: aliasCodes, tender_required },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
    }
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? 'Sửa ĐVVT/NCC' : 'Thêm ĐVVT/NCC'} size="sm"
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
        <Button size="sm" onClick={handleSubmit} disabled={isPending || !code || !name}>
          {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
        </Button>
      </>}>
      <div className="space-y-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label className="text-xs">Mã *</Label>
            <Input value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="DVVT01…"
              disabled={isEdit} className={isEdit ? 'bg-slate-50 cursor-not-allowed' : ''} /></div>
          <div className="space-y-1"><Label className="text-xs">Tên *</Label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="Công ty vận tải A…" /></div>
        </div>
        <div className="space-y-1"><Label className="text-xs">Loại *</Label>
          <Select value={type} onValueChange={v => setType(v as 'ĐVVT' | 'NCC')}>
            <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ĐVVT" className="text-xs">ĐVVT – Đơn vị vận tải</SelectItem>
              <SelectItem value="NCC"  className="text-xs">NCC – Nhà cung cấp</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1"><Label className="text-xs">Mã phụ</Label>
          <Input value={aliasCodes} onChange={e => setAliasCodes(e.target.value.toUpperCase())} placeholder="vd: 10009281, 10009290" />
          <p className="text-[10px] text-slate-400">Mã ERP khác của CÙNG nhà cung cấp (cách nhau dấu phẩy). Upload theo mã nào cũng về NCC này; HSD/báo cáo gộp chung.</p>
        </div>
        <div className="space-y-1"><Label className="text-xs">Người liên hệ</Label>
          <Input value={contact} onChange={e => setContact(e.target.value)} /></div>
        <div className="space-y-1"><Label className="text-xs">SĐT liên hệ</Label>
          <Input value={phone} onChange={e => setPhone(normalizePhone(e.target.value))} inputMode="numeric" placeholder="09xxxxxxxx" /></div>
        {type === 'ĐVVT' && (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-2.5 space-y-1">
            <div className="flex items-center gap-2">
              <Switch id="co-tender" checked={tenderRequired} onCheckedChange={setTenderRequired} />
              <Label htmlFor="co-tender" className="text-sm cursor-pointer">Cần ĐVVT phản hồi khi chào chuyến (Điều vận)</Label>
            </div>
            <p className="text-[10px] text-slate-500 leading-snug">
              <b>Bật</b>: xe ghép cho ĐVVT này chờ ĐVVT <i>nhận</i> / <i>từ chối</i> rồi mới vào Kế hoạch xuất — từ chối thì điều vận đổi ĐVVT và chốt lại.
              <b> Tắt</b> (mặc định): xác nhận là vào Kế hoạch xuất ngay; muốn đổi ĐVVT thì điều vận sửa tay ở tab Kế hoạch xuất.
            </p>
          </div>
        )}
        {isEdit && <div className="flex items-center gap-2">
          <Switch id="co-active" checked={isActive} onCheckedChange={setIsActive} />
          <Label htmlFor="co-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
        </div>}
      </div>
    </FormSheet>
  )
}

// ─── Vehicle form ─────────────────────────────────────────────────────────────

function VehicleDialog({ v, open, onClose, companies, vehicleTypes, lockedNccId }: {
  v: TmsVehicle | null; open: boolean; onClose: () => void
  companies: TransportCompany[]; vehicleTypes: TmsVehicleType[]
  lockedNccId?: string | null
}) {
  const isEdit = !!v
  const [nccId,    setNccId]    = useState(v?.ncc_id ?? lockedNccId ?? '')
  const [plate,    setPlate]    = useState(v?.license_plate    ?? '')
  const [vtId,     setVtId]     = useState(v?.vehicle_type_id  ?? '')
  const [isActive, setIsActive] = useState(v?.is_active ?? true)
  // Lòng thùng THẬT của chiếc xe (mm, 26/08) — sơ đồ xếp xe tự điền khi chọn biển số. Tùy chọn:
  // để trống = chưa khai (952 xe hiện có đều vậy), sơ đồ sẽ rơi về nhập tay như cũ.
  const [dimL, setDimL] = useState(v?.box_length_mm != null ? String(v.box_length_mm) : '')
  const [dimW, setDimW] = useState(v?.box_width_mm  != null ? String(v.box_width_mm)  : '')
  const [dimH, setDimH] = useState(v?.box_height_mm != null ? String(v.box_height_mm) : '')
  const [err, setErr] = useState('')

  const { mutate: create, isPending: creating } = useCreateTmsVehicle()
  const { mutate: update, isPending: updating } = useUpdateTmsVehicle()
  const isPending = creating || updating

  function handleSubmit() {
    setErr('')
    if (!nccId || !plate || !vtId) { setErr('Vui lòng điền đủ thông tin'); return }
    // Ô trống gửi null TƯỜNG MINH = xóa số cũ (cùng quy ước max_materials của Vị trí kho)
    const dims = {
      box_length_mm: dimL.trim() ? Number(dimL) : null,
      box_width_mm:  dimW.trim() ? Number(dimW) : null,
      box_height_mm: dimH.trim() ? Number(dimH) : null,
    }
    if (isEdit) {
      update({ id: v.id, ncc_id: nccId, vehicle_type_id: vtId, is_active: isActive, ...dims },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
    } else {
      create({ ncc_id: nccId, license_plate: plate, vehicle_type_id: vtId, ...dims },
        { onSuccess: onClose, onError: e => setErr(apiMsg(e)) })
    }
  }

  return (
    <FormSheet open={open} onClose={onClose} title={isEdit ? 'Sửa xe' : 'Thêm xe'} size="sm"
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
        <Button size="sm" onClick={handleSubmit} disabled={isPending || !nccId || !plate || !vtId}>
          {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Thêm xe'}
        </Button>
      </>}>
      <div className="space-y-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
        <div className="space-y-1"><Label className="text-xs">ĐVVT / NCC *</Label>
          {lockedNccId ? (
            <Input value={companies.find(c => c.id === lockedNccId)?.name ?? lockedNccId} disabled className="bg-slate-50 cursor-not-allowed" />
          ) : (
            <SingleSelect
              options={companies.filter(c => c.is_active).map(c => ({ value: c.id, label: c.name, sub: c.code }))}
              value={nccId} onChange={setNccId}
              placeholder="Chọn ĐVVT" searchPlaceholder="Tìm tên hoặc mã ĐVVT…"
              triggerClassName="w-full h-9" />
          )}
        </div>
        <div className="space-y-1"><Label className="text-xs">Biển số xe *</Label>
          <Input value={plate} onChange={e => setPlate(normalizeLicensePlate(e.target.value))} placeholder="30H1234"
            disabled={isEdit} className={isEdit ? 'bg-slate-50 cursor-not-allowed' : ''} /></div>
        <div className="space-y-1"><Label className="text-xs">Loại xe *</Label>
          <SingleSelect
            options={vehicleTypes.filter(vt => vt.is_active).map(vt => ({ value: vt.id, label: vt.name, sub: vt.code }))}
            value={vtId} onChange={setVtId}
            placeholder="Chọn loại xe" searchPlaceholder="Tìm tên hoặc mã loại xe…"
            triggerClassName="w-full h-9" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Lòng thùng xe D×R×C (mm) — tùy chọn</Label>
          <div className="flex items-center gap-1.5">
            <Input type="number" min={0} className="h-9 text-sm" value={dimL} onChange={e => setDimL(e.target.value)} placeholder="Dài" />
            <span className="text-slate-400 text-xs">×</span>
            <Input type="number" min={0} className="h-9 text-sm" value={dimW} onChange={e => setDimW(e.target.value)} placeholder="Rộng" />
            <span className="text-slate-400 text-xs">×</span>
            <Input type="number" min={0} className="h-9 text-sm" value={dimH} onChange={e => setDimH(e.target.value)} placeholder="Cao" />
          </div>
          <p className="text-[10px] text-slate-400">Khai ở đây thì sơ đồ xếp xe 3D tự nhận kích thước khi chuyến gắn biển số này.</p>
        </div>
        {isEdit && <div className="flex items-center gap-2">
          <Switch id="v-active" checked={isActive} onCheckedChange={setIsActive} />
          <Label htmlFor="v-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
        </div>}
      </div>
    </FormSheet>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function TMSSettings() {
  const user = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const userNccId = user?.ncc_id ?? null   // non-null = ĐVVT user

  // Quyền write từng tab — mịn theo capability (create / edit / delete)
  // Loại xe dùng chung mọi kho ⇒ sửa còn đòi phạm vi Toàn quốc (28/12); dòng xe con thì bản riêng của kho vẫn sửa được, panel tự xét
  const vtShared = useSharedEdit()('tms.vehicle-types')
  const vtCreate = can(perms, 'tms_vehicle_types', 'create') && vtShared
  const vtEdit   = can(perms, 'tms_vehicle_types', 'edit') && vtShared      // sửa + kéo-thả thứ tự
  const vtDelete = can(perms, 'tms_vehicle_types', 'delete') && vtShared
  const vtWrite  = vtCreate || vtEdit || vtDelete               // hiện cột thao tác

  const slotCreate = can(perms, 'tms_slots', 'create')
  const slotEdit   = can(perms, 'tms_slots', 'edit')
  const slotDelete = can(perms, 'tms_slots', 'delete')
  const slotWrite  = slotEdit || slotDelete

  const coCreate = can(perms, 'tms_companies', 'create')
  const coEdit   = can(perms, 'tms_companies', 'edit')
  const coDelete = can(perms, 'tms_companies', 'delete')
  const coWrite  = coEdit || coDelete

  const vCreate = can(perms, 'tms_vehicles', 'create')
  const vEdit   = can(perms, 'tms_vehicles', 'edit')
  const vDelete = can(perms, 'tms_vehicles', 'delete')
  const vWrite  = vEdit || vDelete

  // Tab visibility theo quyền view
  const showVtTab        = canAccess(perms, 'tms_vehicle_types')
  const showSlotsTab     = canAccess(perms, 'tms_slots')
  const showCompaniesTab = canAccess(perms, 'tms_companies')
  const showVehiclesTab  = canAccess(perms, 'tms_vehicles')
  const defaultTab = showVtTab ? 'vehicle-types'
    : showSlotsTab     ? 'slot-templates'
    : showCompaniesTab ? 'companies'
    : 'vehicles'
  const [tab, setTab] = useState(defaultTab)
  // key = khóa cấu hình điện thoại ('/tms/settings#<key>' — config/mobileSurface.ts) = value của TabsTrigger
  const permTabs = useMemo(() => ([
    showVtTab        && { key: 'vehicle-types' as const,  label: 'Loại xe',    icon: Truck },
    // Dòng xe CON mang mã SAP (user 23/09: "cho dòng xe con mở 1 tab là Mã dòng xe") — cùng quyền với cha
    showVtTab        && { key: 'vehicle-models' as const, label: 'Mã dòng xe', icon: Truck },
    showSlotsTab     && { key: 'slot-templates' as const, label: 'Khung giờ',  icon: Clock },
    showCompaniesTab && { key: 'companies' as const,      label: 'ĐVVT / NCC', icon: Building2 },
    showVehiclesTab  && { key: 'vehicles' as const,       label: 'Xe',         icon: Truck },
  ] as const).filter((t): t is Exclude<typeof t, false> => !!t), [showVtTab, showSlotsTab, showCompaniesTab, showVehiclesTab])
  // Lớp thứ hai sau quyền: superadmin ẩn tab khỏi điện thoại (cờ mobile_surface, 21/09)
  const tabs = useMobileTabs('/tms/settings', permTabs, tab, setTab)

  // Warehouse selector — context cho tab Khung giờ. Scope theo phân quyền Kho + Loại kho
  // của user (rule: chỉ thấy/cài khung giờ trong phạm vi được phân).
  const { data: warehouses = [] } = useScopedWarehouses(true)
  const [warehouseId, setWarehouseId] = useState(() => useGlobalScopeStore.getState().warehouseId)

  // Cargo options từ LookupValue(warehouse_type) — cắt theo allowed_categories
  const { data: whTypes = [] } = useScopedWhTypes()
  const cargoOptions = whTypes.map(t => t.value)

  // VehicleType
  const { data: vehicleTypes = [], isLoading: loadingVT } = useVehicleTypes()
  const [editingVT, setEditingVT] = useState<TmsVehicleType | null>(null)
  const [showVTDlg, setShowVTDlg] = useState(false)
  const { mutate: deleteVT } = useDeleteVehicleType()

  // Kéo-thả sắp thứ tự loại xe (kiểu AppSheet: grip + chỉ báo trên/dưới theo nửa dòng)
  const reorderVT = useReorderVehicleTypes()
  const [orderedVT, setOrderedVT] = useState<TmsVehicleType[]>([])
  const [dragVTIdx, setDragVTIdx] = useState<number | null>(null)
  const [overVT, setOverVT] = useState<{ idx: number; below: boolean } | null>(null)
  const vtKey = vehicleTypes.map(v => `${v.id}:${v.code}:${v.name}:${v.is_active}`).join(',')   // gồm nội dung → sửa tên/trạng thái cũng re-sync (tránh loop do fallback [] đổi ref)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (dragVTIdx === null) setOrderedVT(vehicleTypes) }, [vtKey, dragVTIdx])
  function dropVT() {
    const from = dragVTIdx, ov = overVT
    setDragVTIdx(null); setOverVT(null)
    if (from === null || !ov) return
    let toIdx = ov.below ? ov.idx + 1 : ov.idx
    if (from < toIdx) toIdx--
    moveVTTo(from, toIdx)
  }
  // Touch (điện thoại/tablet) KHÔNG kéo-thả HTML5 được → nút ▲▼ là đường đổi thứ tự tương đương
  // (chỉ khi không lọc — index mới khớp orderedVT, cùng điều kiện với kéo-thả)
  function moveVTTo(from: number, to: number) {
    if (to === from || to < 0 || to >= orderedVT.length) return
    const next = [...orderedVT]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setOrderedVT(next)
    reorderVT.mutate(next.map(v => v.id), {
      onError: e => { toast({ variant: 'destructive', title: 'Không lưu được thứ tự', description: apiMsg(e) }); setOrderedVT(vehicleTypes) },
    })
  }

  // Filter tab Loại xe — search + trạng thái. Kéo-thả tắt khi đang lọc (index không khớp).
  const [vtSearch, setVtSearch] = useState('')
  const [vtStatus, setVtStatus] = useState('')   // '' | active | inactive
  const vtFiltering = !!(vtSearch.trim() || vtStatus)
  const shownVT = orderedVT.filter(vt => {
    if (vtStatus && (vtStatus === 'active') !== vt.is_active) return false
    const q = vtSearch.trim().toLowerCase()
    if (q && !`${vt.code} ${vt.name}`.toLowerCase().includes(q)) return false
    return true
  })

  // SlotTemplate — chỉ load khi đã chọn kho, filter client-side
  const [filterVTIds, setFilterVTIds] = useState<string[]>([])
  const [filterCargos, setFilterCargos] = useState<string[]>([])
  const [stSearch, setStSearch] = useState('')
  const [stStatus, setStStatus] = useState('')   // '' | active | inactive
  const { data: templates = [], isLoading: loadingST } = useSlotTemplates({
    warehouse_id: warehouseId || undefined,
  })
  const filteredTemplates = templates.filter(st => {
    if (filterVTIds.length && !filterVTIds.includes(st.vehicle_type_id)) return false
    if (filterCargos.length && !filterCargos.includes(st.cargo_type)) return false
    if (stStatus && (stStatus === 'active') !== st.is_active) return false
    const q = stSearch.trim().toLowerCase()
    if (q && !`${st.vehicle_type?.name ?? ''} ${st.cargo_type ?? ''}`.toLowerCase().includes(q)) return false
    return true
  })
  const { mutate: deleteST, isPending: deletingST } = useDeleteSlotTemplate()
  const { mutate: deleteCluster, isPending: deletingCluster } = useDeleteSlotTemplateCluster()
  const [editingST, setEditingST] = useState<SlotTemplate | null>(null)
  const [showSTDlg, setShowSTDlg] = useState(false)
  const [showBatchDlg, setShowBatchDlg] = useState(false)
  const [batchPreset, setBatchPreset]   = useState<{ vtId: string; cargoType: string } | null>(null)
  // Gom template theo (loại xe × loại hàng) để hiển thị + "Sửa cả cụm"
  const stGroupsMap = new Map<string, { vtId: string; vtName: string; cargo: string; rows: SlotTemplate[] }>()
  for (const st of filteredTemplates) {
    const k = `${st.vehicle_type_id}|${st.cargo_type}`
    if (!stGroupsMap.has(k)) stGroupsMap.set(k, { vtId: st.vehicle_type_id, vtName: st.vehicle_type?.name ?? '—', cargo: st.cargo_type, rows: [] })
    stGroupsMap.get(k)!.rows.push(st)
  }
  const stGroups = [...stGroupsMap.values()]
  // CN (day 0) hiển thị cuối cụm, sau đó theo giờ
  stGroups.forEach(g => g.rows.sort((a, b) => dowOrder(a.day_of_week) - dowOrder(b.day_of_week) || (a.time_from || '').localeCompare(b.time_from || '')))

  // TransportCompany
  const { data: companies = [], isLoading: loadingCo } = useTransportCompanies()
  const { mutate: deleteCo, isPending: deletingCo } = useDeleteTransportCompany()
  const [editingCo, setEditingCo] = useState<TransportCompany | null>(null)
  const [showCoDlg, setShowCoDlg] = useState(false)
  const [coSearch, setCoSearch] = useState('')
  const [coType,   setCoType]   = useState('')   // '' | NCC | ĐVVT
  const [coStatus, setCoStatus] = useState('')   // '' | active | inactive
  const coRank = (t?: string | null) => (t === 'NCC' ? 0 : 1)   // NCC trước, ĐVVT sau
  const filteredCompanies = (companies as TransportCompany[]).filter(co => {
    if (coType && (co.type ?? 'ĐVVT') !== coType) return false
    if (coStatus && (coStatus === 'active') !== co.is_active) return false
    const q = coSearch.trim().toLowerCase()
    if (q && !`${co.code} ${co.name} ${co.contact_name ?? ''} ${co.contact_phone ?? ''}`.toLowerCase().includes(q)) return false
    return true
  }).sort((a, b) => {
    if (coRank(a.type) !== coRank(b.type)) return coRank(a.type) - coRank(b.type)
    return (a.name ?? '').localeCompare(b.name ?? '', 'vi')
  })

  // Vehicle — PHÂN TRANG SERVER + 4 bộ lọc xuống server. Trước đây nạp CẢ đội xe rồi lọc client:
  // 4.953 xe = 2.300KB/lần gọi, 10.000 xe ≈ 4,6MB là vượt trần 4,5MB của Vercel. Biển số xe nằm
  // đúng nhóm danh mục KHÔNG được nạp cả vào trình duyệt (CLAUDE.md).
  const [filterNccs, setFilterNccs] = useState<string[]>([])
  const [vSearch, setVSearch] = useState('')
  const [vVtIds,  setVVtIds]  = useState<string[]>([])
  const [vStatus, setVStatus] = useState('')   // '' | active | inactive
  const [vPage, setVPage]         = useState(1)
  const [vPageSize, setVPageSize] = useState(200)
  const vSearchDeb = useDebouncedValue(vSearch, 250)   // gõ biển số: đợi 250ms mới gọi server
  // Đổi bộ lọc → về trang 1 (đang ở trang 20 mà lọc còn 2 trang = bảng trống)
  useEffect(() => { setVPage(1) }, [filterNccs, vVtIds, vStatus, vSearchDeb])
  const { data: vehPage, isFetching: loadingV } = useTmsVehiclesPaged({
    ncc_ids: filterNccs, vehicle_type_ids: vVtIds,
    is_active: vStatus === '' ? undefined : String(vStatus === 'active'),
    search: vSearchDeb.trim() || undefined,
    page: vPage, page_size: vPageSize,
  }, tab === 'vehicles')
  const filteredVehicles = (vehPage?.items ?? []) as TmsVehicle[]
  const { mutate: deleteV, isPending: deletingV } = useDeleteTmsVehicle()
  const [editingV, setEditingV] = useState<TmsVehicle | null>(null)
  const [showVDlg, setShowVDlg] = useState(false)

  const selectedWarehouse = (warehouses as { id: string; name: string }[]).find(w => w.id === warehouseId)

  // Detail panel state
  const [detailVT, setDetailVT] = useState<TmsVehicleType | null>(null)
  const [detailST, setDetailST] = useState<SlotTemplate | null>(null)
  const [detailCo, setDetailCo] = useState<TransportCompany | null>(null)
  const [detailV,  setDetailV]  = useState<TmsVehicle | null>(null)

  const STATUS_OPTS = [{ value: 'active', label: 'Hoạt động' }, { value: 'inactive', label: 'Tạm dừng' }]
  const vtFilterDefs: FilterDef[] = [
    { key: 'vtst', label: 'Trạng thái', type: 'single', value: vtStatus, onChange: setVtStatus, allLabel: 'Tất cả', options: STATUS_OPTS },
  ]
  const stFilterDefs: FilterDef[] = [
    { key: 'stcargo', label: 'Loại kho', type: 'multi', selected: filterCargos, onChange: setFilterCargos, options: cargoOptions.map(c => ({ value: c, label: c })) },
    { key: 'stvt', label: 'Loại xe', type: 'multi', selected: filterVTIds, onChange: setFilterVTIds, options: vehicleTypes.map(vt => ({ value: vt.id, label: vt.name })) },
    { key: 'stst', label: 'Trạng thái', type: 'single', value: stStatus, onChange: setStStatus, allLabel: 'Tất cả', options: STATUS_OPTS },
  ]
  const coFilterDefs: FilterDef[] = [
    { key: 'cotype', label: 'Loại', type: 'single', value: coType, onChange: setCoType, allLabel: 'Tất cả', options: [{ value: 'NCC', label: 'NCC' }, { value: 'ĐVVT', label: 'ĐVVT' }] },
    { key: 'cost', label: 'Trạng thái', type: 'single', value: coStatus, onChange: setCoStatus, allLabel: 'Tất cả', options: STATUS_OPTS },
  ]
  const vFilterDefs: FilterDef[] = [
    { key: 'vvt', label: 'Loại xe', type: 'multi', selected: vVtIds, onChange: setVVtIds, options: vehicleTypes.map(vt => ({ value: vt.id, label: vt.name })) },
    { key: 'vst', label: 'Trạng thái', type: 'single', value: vStatus, onChange: setVStatus, allLabel: 'Tất cả', options: STATUS_OPTS },
  ]
  if (!userNccId) vFilterDefs.splice(1, 0, { key: 'vncc', label: 'ĐVVT / NCC', type: 'multi', selected: filterNccs, onChange: setFilterNccs, options: companies.map(c => ({ value: c.id, label: c.name })) })

  return (
    <div className="flex flex-col h-full sm:p-3">
     <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
      {/* Tabs CÓ điều khiển: để mỗi tab chỉ gọi API của chính nó (tab Xe phân trang server) */}
      <Tabs value={tab} onValueChange={setTab} className="flex flex-col flex-1 min-h-0">
        {/* Phần trên gọn 1 hàng (tiêu đề + tab) — bảng chiếm toàn bộ phần còn lại */}
        <div className="border-b bg-white px-3 py-2 shrink-0 flex items-center gap-2 flex-wrap sm:rounded-t-xl">
          <span className="hidden sm:flex text-sm font-semibold text-slate-700 shrink-0 items-center gap-1.5">
            <Settings2 className="h-4 w-4 text-slate-500" /> Cài đặt TMS
          </span>
          <TabsList className="h-8 max-w-full overflow-x-auto">
            {tabs.map(t => <TabsTrigger key={t.key} value={t.key} className="gap-1.5 text-xs"><t.icon className="h-3.5 w-3.5" /> {t.label}</TabsTrigger>)}
          </TabsList>
        </div>

        {/* ── Tab: Loại xe ── */}
        <TabsContent value="vehicle-types" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
            <ScopeLead of="tms.vehicle-types" />
            <SearchInput noScan value={vtSearch} onChange={setVtSearch} placeholder="Tìm mã, tên loại xe…" className="flex-1 min-w-[160px]" />
            <FilterBar defs={vtFilterDefs} />
            <FilterSheetButton defs={vtFilterDefs} className="sm:hidden" />
            {vtCreate && (
              <ActionCluster mobileInline className="shrink-0" items={[{
                key: 'add-vt', icon: Plus, label: 'Thêm loại xe', tip: 'Thêm loại xe mới',
                primary: true, variant: 'default',
                onClick: () => { setEditingVT(null); setShowVTDlg(true) },
              } satisfies ActionItem]} />
            )}
          </div>
          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 overflow-auto pb-20 lg:pb-4">
              {loadingVT ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> :
                shownVT.length === 0 ? (
                  <div className="p-12 text-center text-slate-400 text-sm">{vehicleTypes.length === 0 ? 'Chưa có loại xe nào' : 'Không có loại xe khớp bộ lọc'}</div>
                ) : (
                  // nowrap mọi ô (luật bảng, table-format mục 9): 360 px tên "XE PALLET (16-17 PALLET)" bẻ 3 dòng, dòng cao thấp lệch nhau (rà 29/10) — khung ngoài đã cuộn ngang
                  <Table className="[&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
                    <TableHeader>
                      <TableRow>
                        {vtEdit && <TableHead className="px-2 py-1.5 w-7" />}
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Mã</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Tên loại xe</TableHead>
                        {/* Cờ pallet phải NHÌN THẤY từ danh sách — nằm mỗi trong form Sửa thì như
                            chưa tồn tại (user bắt 26/08: "loại xe chưa có 2 mục xe thường/xe pallet") */}
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Kiểu xếp xe</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Trạng thái</TableHead>
                        {vtWrite && <TableHead className="px-2 py-1.5 w-16" />}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {shownVT.map((vt, idx) => {
                        const canDrag = vtEdit && !vtFiltering
                        const isOver = overVT?.idx === idx && dragVTIdx !== null && dragVTIdx !== idx
                        return (
                        <TableRow key={vt.id}
                          draggable={canDrag}
                          onDragStart={() => setDragVTIdx(idx)}
                          onDragOver={canDrag ? (e => {
                            e.preventDefault()
                            const r = e.currentTarget.getBoundingClientRect()
                            const below = (e.clientY - r.top) > r.height / 2
                            if (overVT?.idx !== idx || overVT?.below !== below) setOverVT({ idx, below })
                          }) : undefined}
                          onDrop={canDrag ? (e => { e.preventDefault(); dropVT() }) : undefined}
                          onDragEnd={() => { setDragVTIdx(null); setOverVT(null) }}
                          className={`cursor-pointer ${detailVT?.id === vt.id ? 'bg-slate-100' : 'hover:bg-slate-50'} ${dragVTIdx === idx ? 'opacity-40' : ''} ${isOver && !overVT?.below ? '[&>td]:border-t-2 [&>td]:border-t-sky-500' : ''} ${isOver && overVT?.below ? '[&>td]:border-b-2 [&>td]:border-b-sky-500' : ''}`}
                          onClick={() => setDetailVT(prev => prev?.id === vt.id ? null : vt)}>
                          {vtEdit && (
                            <TableCell className="px-1 py-1 w-14" onClick={e => e.stopPropagation()} title={vtFiltering ? 'Xóa bộ lọc để sắp thứ tự' : 'Kéo hoặc bấm ▲▼ để đổi thứ tự'}>
                              {/* Kéo-thả (chuột) + nút ▲▼ (touch không drag HTML5 được — cùng một đường lưu) */}
                              {!vtFiltering && (
                                <div className="flex items-center gap-0.5">
                                  <span className="text-slate-300 cursor-grab active:cursor-grabbing"><GripVertical className="h-3.5 w-3.5" /></span>
                                  <span className="flex flex-col">
                                    <button type="button" disabled={idx === 0} onClick={() => moveVTTo(idx, idx - 1)}
                                      className="p-0.5 text-slate-400 hover:text-sky-600 disabled:opacity-25" title="Chuyển lên">
                                      <ChevronUp className="h-3 w-3" />
                                    </button>
                                    <button type="button" disabled={idx === shownVT.length - 1} onClick={() => moveVTTo(idx, idx + 1)}
                                      className="p-0.5 text-slate-400 hover:text-sky-600 disabled:opacity-25" title="Chuyển xuống">
                                      <ChevronDown className="h-3 w-3" />
                                    </button>
                                  </span>
                                </div>
                              )}
                            </TableCell>
                          )}
                          <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-600">{vt.code}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] font-medium text-slate-800">{vt.name}</TableCell>
                          <TableCell className="px-2 py-1">
                            <StatusBadge tone={vt.is_pallet_truck ? 'green' : 'slate'}>
                              {vt.is_pallet_truck ? 'Xe pallet' : 'Xe thường'}
                            </StatusBadge>
                            {vt.allow_multi_vehicle === false && <StatusBadge tone="amber" className="ml-1" title="Điều vận: không ghép nhiều xe trên một thẻ (mặc định cho dòng xe con)">Không ghép nhiều xe</StatusBadge>}
                            {Number(vt.detour_pct) > 0 && <StatusBadge tone="sky" className="ml-1" title="Điều vận: ghép đơn khác tỉnh lên xe loại này khi đường vòng ≤ số % này (mặc định cho dòng xe con)">Xe tuyến ≤ {Number(vt.detour_pct)} %</StatusBadge>}
                          </TableCell>
                          <TableCell className="px-2 py-1">
                            <StatusBadge tone={vt.is_active ? 'green' : 'slate'}>
                              {vt.is_active ? 'Hoạt động' : 'Tạm dừng'}
                            </StatusBadge>
                          </TableCell>
                          {vtWrite && (
                            <TableCell className="px-2 py-1">
                              <div className="flex items-center gap-0.5">
                                {vtEdit && (
                                  <button className="text-slate-400 hover:text-blue-500 transition-colors p-1"
                                    onClick={e => { e.stopPropagation(); setEditingVT(vt); setShowVTDlg(true) }}>
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {vtDelete && (
                                  <button className="text-slate-400 hover:text-red-500 transition-colors p-1"
                                    onClick={async e => { e.stopPropagation(); if (await confirmDialog({ title: `Xóa loại xe "${vt.name}"?`, danger: true }) !== null) deleteVT(vt.id, { onError: e2 => toast({ variant: 'destructive', title: 'Không xóa được loại xe', description: apiMsg(e2) }) }) }}>
                                    <Trash2 className="h-3.5 w-3.5" />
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
              )}
            </div>
            {detailVT && (
              <aside className="hidden lg:block w-56 shrink-0 border-l p-3 space-y-2 text-xs overflow-y-auto">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">{detailVT.code} — {detailVT.name}</span>
                  <button onClick={() => setDetailVT(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                <div><span className="text-slate-400">Kiểu xếp xe:</span> <span className="font-medium">{detailVT.is_pallet_truck ? 'Xe pallet — gom hàng lên pallet rồi xếp' : 'Xe thường — xếp từng thùng'}</span></div>
                <div><span className="text-slate-400">Ghép nhiều xe trên một thẻ:</span> <span className="font-medium">{detailVT.allow_multi_vehicle === false ? 'Không — mỗi thẻ một xe' : 'Có'}</span></div>
                <div><span className="text-slate-400">Xe tuyến liên tỉnh:</span> <span className="font-medium">{Number(detailVT.detour_pct) > 0 ? `đường vòng tối đa ${Number(detailVT.detour_pct)} %` : 'Không ghép khác tỉnh'}</span></div>
                <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{detailVT.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{detailVT.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{detailVT.created_at ? formatDateTime(detailVT.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{detailVT.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{detailVT.updated_at ? formatDateTime(detailVT.updated_at) : '—'}</span></div>
                </div>
              </aside>
            )}
          </div>
          <div className="border-t px-3 py-1 text-[10px] text-slate-500 shrink-0">1–{shownVT.length} / {vehicleTypes.length} loại xe</div>
        </TabsContent>

        {/* ── Tab: Mã dòng xe (dòng xe CON mang mã SAP — điều vận dùng để ghép chuyến / tính cước) ── */}
        <TabsContent value="vehicle-models" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <VehicleModelsPanel canCreate={can(perms, 'tms_vehicle_types', 'create')} canEdit={can(perms, 'tms_vehicle_types', 'edit')} canDelete={can(perms, 'tms_vehicle_types', 'delete')} />
        </TabsContent>

        {/* ── Tab: Khung giờ ── */}
        <TabsContent value="slot-templates" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
            <ScopeLead of="tms.slot-templates" />
            <WarehouseSingleSelect warehouses={warehouses as { id: string; code?: string; name: string }[]} value={warehouseId} onChange={setWarehouseId} placeholder="Chọn kho…" triggerClassName="h-8 w-44 shrink-0" />
            <SearchInput noScan value={stSearch} onChange={setStSearch} placeholder="Tìm loại xe, loại hàng…" className="flex-1 min-w-[140px]" />
            <FilterBar defs={stFilterDefs} />
            <FilterSheetButton defs={stFilterDefs} className="sm:hidden" />
            {slotCreate && warehouseId && (
              <ActionCluster mobileInline className="shrink-0" items={[{
                key: 'add-slot', icon: Plus, label: 'Thêm khung giờ', tip: 'Thêm khung giờ mới cho kho đang chọn',
                primary: true, variant: 'default',
                onClick: () => { setBatchPreset(null); setShowBatchDlg(true) },
              } satisfies ActionItem]} />
            )}
          </div>
          {!warehouseId ? (
            <PickWarehouse>Khung giờ và số xe tối đa mỗi kho khai một bản.</PickWarehouse>
          ) : (
            <>
            <div className="flex-1 min-h-0 flex">
                <div className="flex-1 min-w-0 overflow-auto pb-20 lg:pb-4">
                  {loadingST ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> : filteredTemplates.length === 0 ? (
                    <div className="p-12 text-center text-slate-400 space-y-2">
                      <Clock className="h-10 w-10 mx-auto opacity-30" />
                      <p className="text-sm">Chưa có khung giờ nào cho kho này</p>
                      {slotCreate && <Button size="sm" variant="outline" onClick={() => { setBatchPreset(null); setShowBatchDlg(true) }}>
                        <Plus className="h-4 w-4 mr-1" /> Thêm khung giờ đầu tiên
                      </Button>}
                    </div>
                  ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Thứ</TableHead>
                            <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Khung giờ</TableHead>
                            <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500 text-right">Max xe</TableHead>
                            <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Trạng thái</TableHead>
                            {slotWrite && <TableHead className="px-2 py-1.5 w-16" />}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {stGroups.map(g => (
                            <Fragment key={`${g.vtId}|${g.cargo}`}>
                              <TableRow className="bg-slate-50 hover:bg-slate-50">
                                <TableCell colSpan={slotWrite ? 5 : 4} className="px-2 py-1.5">
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <div className="text-[11px] font-semibold text-slate-700">
                                      {g.vtName}
                                      <span className="font-normal text-slate-400"> · {g.cargo === 'ALL' ? 'Tất cả loại kho' : g.cargo} · {g.rows.length} khung</span>
                                    </div>
                                    <ActionCluster className="shrink-0" items={[
                                      ...(slotEdit ? [{
                                        key: 'edit-cluster', icon: Settings2, label: 'Sửa cả cụm',
                                        tip: 'Sửa cả cụm khung giờ (thứ × giờ × max xe) của nhóm này', primary: true,
                                        onClick: () => { setBatchPreset({ vtId: g.vtId, cargoType: g.cargo }); setShowBatchDlg(true) },
                                      } satisfies ActionItem] : []),
                                      ...(slotDelete ? [{
                                        key: 'delete-cluster', icon: Trash2, label: 'Xóa cả cụm',
                                        tip: 'Xóa toàn bộ khung giờ của nhóm này (ngày tương lai chưa booking mất khung giờ)',
                                        danger: true, className: 'border-red-200 text-red-600 hover:bg-red-50', disabled: deletingCluster,
                                        onClick: async () => { if (await confirmDialog({ title: `Xóa cả cụm khung giờ "${g.vtName} · ${g.cargo === 'ALL' ? 'Tất cả loại kho' : g.cargo}"?`, body: 'Các ngày tương lai chưa có xe booking sẽ không còn khung giờ này.', danger: true }) !== null) deleteCluster({ warehouse_id: warehouseId, vehicle_type_id: g.vtId, cargo_type: g.cargo }, { onError: e2 => toast({ variant: 'destructive', title: 'Không xóa được cụm khung giờ', description: apiMsg(e2) }) }) },
                                      } satisfies ActionItem] : []),
                                    ]} />
                                  </div>
                                </TableCell>
                              </TableRow>
                              {g.rows.map(st => (
                                <TableRow key={st.id}
                                  className={`cursor-pointer ${!st.is_active ? 'opacity-50' : ''} ${detailST?.id === st.id ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                                  onClick={() => setDetailST(prev => prev?.id === st.id ? null : st)}>
                                  <TableCell className="px-2 py-1 pl-4 font-semibold text-[10px] text-slate-700">{DOW_LABEL[st.day_of_week] ?? st.day_of_week}</TableCell>
                                  <TableCell className="px-2 py-1 font-mono text-[10px] text-slate-700">
                                    {st.time_from?.slice(0,5)} – {st.time_to?.slice(0,5)}
                                  </TableCell>
                                  <TableCell className="px-2 py-1 text-right font-semibold tabular-nums text-[10px]">{st.max_vehicles}</TableCell>
                                  <TableCell className="px-2 py-1">
                                    <StatusBadge tone={st.is_active ? 'green' : 'slate'}>
                                      {st.is_active ? 'Hoạt động' : 'Tạm dừng'}
                                    </StatusBadge>
                                  </TableCell>
                                  {slotWrite && (
                                    <TableCell className="px-2 py-1">
                                      <div className="flex items-center gap-0.5">
                                        {slotEdit && <button className="text-slate-400 hover:text-blue-500 p-1"
                                          onClick={e => { e.stopPropagation(); setEditingST(st); setShowSTDlg(true) }} title="Sửa riêng dòng này">
                                          <Pencil className="h-3.5 w-3.5" />
                                        </button>}
                                        {slotDelete && <button className="text-slate-400 hover:text-red-500 p-1"
                                          disabled={deletingST}
                                          onClick={async e => { e.stopPropagation(); if (await confirmDialog({ title: 'Xóa khung giờ này?', danger: true }) !== null) deleteST(st.id, { onError: e2 => toast({ variant: 'destructive', title: 'Không xóa được khung giờ', description: apiMsg(e2) }) }) }}>
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </button>}
                                      </div>
                                    </TableCell>
                                  )}
                                </TableRow>
                              ))}
                            </Fragment>
                          ))}
                        </TableBody>
                      </Table>
                  )}
                </div>
                {detailST && (
                  <aside className="hidden lg:block w-56 shrink-0 border-l p-3 space-y-2 text-xs overflow-y-auto">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-700">{detailST.vehicle_type?.name ?? '—'}</span>
                      <button onClick={() => setDetailST(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                    </div>
                    <div><span className="text-slate-400">Loại hàng:</span> <span className="font-medium">{detailST.cargo_type === 'ALL' ? 'Tất cả' : detailST.cargo_type}</span></div>
                    <div><span className="text-slate-400">Thứ:</span> <span className="font-medium">{DOW_LABEL[detailST.day_of_week] ?? detailST.day_of_week}</span></div>
                    <div><span className="text-slate-400">Giờ:</span> <span className="font-mono font-medium">{detailST.time_from?.slice(0,5)} – {detailST.time_to?.slice(0,5)}</span></div>
                    <div><span className="text-slate-400">Max xe:</span> <span className="font-medium">{detailST.max_vehicles}</span></div>
                    <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{detailST.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                    <div className="border-t pt-2 space-y-1.5">
                      <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                      <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{detailST.created_by ?? '—'}</span></div>
                      <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{detailST.created_at ? formatDateTime(detailST.created_at) : '—'}</span></div>
                      <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{detailST.updated_by ?? '—'}</span></div>
                      <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{detailST.updated_at ? formatDateTime(detailST.updated_at) : '—'}</span></div>
                    </div>
                  </aside>
                )}
            </div>
            <div className="border-t px-3 py-1 text-[10px] text-slate-500 shrink-0">{selectedWarehouse?.name} · {filteredTemplates.length} khung giờ</div>
            </>
          )}
        </TabsContent>

        {/* ── Tab: ĐVVT / NCC ── */}
        <TabsContent value="companies" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
            <ScopeLead of="tms.companies" />
            <SearchInput noScan value={coSearch} onChange={setCoSearch} placeholder="Tìm mã, tên, người LH, SĐT…" className="flex-1 min-w-[160px]" />
            <FilterBar defs={coFilterDefs} />
            <FilterSheetButton defs={coFilterDefs} className="sm:hidden" />
            {coCreate && (
              <ActionCluster mobileInline className="shrink-0" items={[{
                key: 'add-co', icon: Plus, label: 'Thêm ĐVVT', tip: 'Thêm đơn vị vận tải / nhà cung cấp mới',
                primary: true, variant: 'default',
                onClick: () => { setEditingCo(null); setShowCoDlg(true) },
              } satisfies ActionItem]} />
            )}
          </div>
          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 overflow-auto pb-20 lg:pb-4">
              {loadingCo ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> : companies.length === 0 ? (
                <div className="p-12 text-center text-slate-400 space-y-2">
                  <Building2 className="h-10 w-10 mx-auto opacity-30" />
                  <p className="text-sm">Chưa có ĐVVT nào</p>
                  {coCreate && <Button size="sm" variant="outline" onClick={() => { setEditingCo(null); setShowCoDlg(true) }}>
                    <Plus className="h-4 w-4 mr-1" /> Thêm ĐVVT đầu tiên
                  </Button>}
                </div>
              ) : filteredCompanies.length === 0 ? (
                <div className="p-12 text-center text-slate-400 text-sm">Không có ĐVVT / NCC khớp bộ lọc</div>
              ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Mã</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Mã phụ</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Loại</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Tên ĐVVT / NCC</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Người liên hệ</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">SĐT</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Trạng thái</TableHead>
                        {coWrite && <TableHead className="px-2 py-1.5 w-16" />}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredCompanies.map(co => (
                        <TableRow key={co.id}
                          className={`cursor-pointer ${detailCo?.id === co.id ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                          onClick={() => setDetailCo(prev => prev?.id === co.id ? null : co)}>
                          <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-600">{co.code}</TableCell>
                          <TableCell className="px-2 py-1 font-mono text-[10px] text-slate-500 whitespace-nowrap">{co.alias_codes?.length ? co.alias_codes.join(', ') : <span className="text-slate-300">—</span>}</TableCell>
                          <TableCell className="px-2 py-1 whitespace-nowrap">
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${co.type === 'NCC' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'}`}>
                              {co.type ?? 'ĐVVT'}
                            </span>
                          </TableCell>
                          <TableCell className="px-2 py-1 text-[10px] font-medium text-slate-800">{co.name}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] text-slate-600">{co.contact_name ?? '—'}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] text-slate-600">{co.contact_phone ?? '—'}</TableCell>
                          <TableCell className="px-2 py-1">
                            <StatusBadge tone={co.is_active ? 'green' : 'slate'}>
                              {co.is_active ? 'Hoạt động' : 'Tạm dừng'}
                            </StatusBadge>
                          </TableCell>
                          {coWrite && (
                            <TableCell className="px-2 py-1">
                              <div className="flex items-center gap-0.5">
                                {coEdit && <button className="text-slate-400 hover:text-blue-500 transition-colors p-1"
                                  onClick={e => { e.stopPropagation(); setEditingCo(co); setShowCoDlg(true) }}>
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>}
                                {coDelete && !userNccId && (
                                  <button className="text-slate-400 hover:text-red-500 transition-colors p-1"
                                    disabled={deletingCo}
                                    onClick={async e => { e.stopPropagation(); if (await confirmDialog({ title: `Xóa ĐVVT "${co.name}"?`, body: 'Tất cả xe và tài khoản lái xe liên kết sẽ bị xóa vĩnh viễn.', danger: true }) !== null) deleteCo(co.id, { onError: e2 => toast({ variant: 'destructive', title: 'Không xóa được ĐVVT', description: apiMsg(e2) }) }) }}>
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
              )}
            </div>
            {detailCo && (
              <aside className="hidden lg:block w-56 shrink-0 border-l p-3 space-y-2 text-xs overflow-y-auto">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">{detailCo.code}</span>
                  <button onClick={() => setDetailCo(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                <div><span className="text-slate-400">Loại:</span> <span className={`ml-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium ${detailCo.type === 'NCC' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'}`}>{detailCo.type ?? 'ĐVVT'}</span></div>
                <div><span className="text-slate-400">Tên:</span> <span className="font-medium">{detailCo.name}</span></div>
                <div><span className="text-slate-400">Mã phụ:</span> <span className="font-mono font-medium">{detailCo.alias_codes?.length ? detailCo.alias_codes.join(', ') : '—'}</span></div>
                <div><span className="text-slate-400">Người LH:</span> <span className="font-medium">{detailCo.contact_name ?? '—'}</span></div>
                <div><span className="text-slate-400">SĐT:</span> <span className="font-medium">{detailCo.contact_phone ?? '—'}</span></div>
                <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{detailCo.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                {detailCo.type !== 'NCC' && <div><span className="text-slate-400">Chào chuyến:</span> <span className="font-medium">{detailCo.tender_required ? 'Cần ĐVVT phản hồi' : 'Điều vận tự chốt'}</span></div>}
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{detailCo.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{detailCo.created_at ? formatDateTime(detailCo.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{detailCo.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{detailCo.updated_at ? formatDateTime(detailCo.updated_at) : '—'}</span></div>
                </div>
              </aside>
            )}
          </div>
          <div className="border-t px-3 py-1 text-[10px] text-slate-500 shrink-0">1–{filteredCompanies.length} / {companies.length} ĐVVT / NCC</div>
        </TabsContent>

        {/* ── Tab: Xe ── */}
        <TabsContent value="vehicles" className="mt-0 flex-1 min-h-0 data-[state=inactive]:hidden flex flex-col">
          <div className="border-b px-3 py-1.5 shrink-0 flex items-center gap-2 flex-wrap">
            <ScopeLead of="tms.vehicles" />
            <SearchInput noScan value={vSearch} onChange={setVSearch} placeholder="Tìm biển số, loại xe, ĐVVT…" className="flex-1 min-w-[160px]" />
            <FilterBar defs={vFilterDefs} />
            <FilterSheetButton defs={vFilterDefs} className="sm:hidden" />
            {vCreate && (
              <ActionCluster mobileInline className="shrink-0" items={[{
                key: 'add-v', icon: Plus, label: 'Thêm xe', tip: 'Thêm xe mới cho ĐVVT / NCC',
                primary: true, variant: 'default',
                onClick: () => { setEditingV(null); setShowVDlg(true) },
              } satisfies ActionItem]} />
            )}
          </div>
          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 overflow-auto pb-20 lg:pb-4">
              {loadingV && !vehPage ? <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div> : (vehPage?.total ?? 0) === 0 ? (
                <div className="p-12 text-center text-slate-400 space-y-2">
                  <Truck className="h-10 w-10 mx-auto opacity-30" />
                  <p className="text-sm">Chưa có xe nào</p>
                  {vCreate && <Button size="sm" variant="outline" onClick={() => { setEditingV(null); setShowVDlg(true) }}>
                    <Plus className="h-4 w-4 mr-1" /> Thêm xe đầu tiên
                  </Button>}
                </div>
              ) : filteredVehicles.length === 0 ? (
                <div className="p-12 text-center text-slate-400 text-sm">Không có xe khớp bộ lọc</div>
              ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Biển số</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Loại xe</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Lòng thùng D×R×C (mm)</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">ĐVVT / NCC</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Trạng thái</TableHead>
                        {vWrite && <TableHead className="px-2 py-1.5 w-16" />}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredVehicles.map(v => (
                        <TableRow key={v.id}
                          className={`cursor-pointer ${!v.is_active ? 'opacity-50' : ''} ${detailV?.id === v.id ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                          onClick={() => setDetailV(prev => prev?.id === v.id ? null : v)}>
                          <TableCell className="px-2 py-1 font-mono font-semibold text-[10px] text-slate-800">{v.license_plate}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] text-slate-700">{v.vehicle_type?.name ?? '—'}</TableCell>
                          <TableCell className="px-2 py-1 text-[10px] text-slate-600 tabular-nums whitespace-nowrap">
                            {v.box_length_mm && v.box_width_mm && v.box_height_mm
                              ? `${v.box_length_mm}×${v.box_width_mm}×${v.box_height_mm}`
                              : <span className="text-slate-300">—</span>}
                          </TableCell>
                          <TableCell className="px-2 py-1 text-[10px] text-slate-600">{v.ncc?.name ?? '—'}</TableCell>
                          <TableCell className="px-2 py-1">
                            <StatusBadge tone={v.is_active ? 'green' : 'slate'}>
                              {v.is_active ? 'Hoạt động' : 'Tạm dừng'}
                            </StatusBadge>
                          </TableCell>
                          {vWrite && (
                            <TableCell className="px-2 py-1">
                              <div className="flex items-center gap-0.5">
                                {vEdit && <button className="text-slate-400 hover:text-blue-500 transition-colors p-1"
                                  onClick={e => { e.stopPropagation(); setEditingV(v); setShowVDlg(true) }}>
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>}
                                {vDelete && <button className="text-slate-400 hover:text-red-500 transition-colors p-1"
                                  disabled={deletingV}
                                  onClick={async e => { e.stopPropagation(); if (await confirmDialog({ title: `Xóa xe "${v.license_plate}"?`, body: 'Tài khoản lái xe liên kết (nếu có) sẽ bị xóa vĩnh viễn.', danger: true }) !== null) deleteV(v.id, { onError: e2 => toast({ variant: 'destructive', title: 'Không xóa được xe', description: apiMsg(e2) }) }) }}>
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>}
                              </div>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
              )}
            </div>
            {detailV && (
              <aside className="hidden lg:block w-56 shrink-0 border-l p-3 space-y-2 text-xs overflow-y-auto">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700 font-mono">{detailV.license_plate}</span>
                  <button onClick={() => setDetailV(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                <div><span className="text-slate-400">Loại xe:</span> <span className="font-medium">{detailV.vehicle_type?.name ?? '—'}</span></div>
                <div><span className="text-slate-400">Lòng thùng:</span> <span className="font-medium tabular-nums">
                  {detailV.box_length_mm && detailV.box_width_mm && detailV.box_height_mm
                    ? `${detailV.box_length_mm}×${detailV.box_width_mm}×${detailV.box_height_mm} mm` : '—'}
                </span></div>
                <div><span className="text-slate-400">ĐVVT:</span> <span className="font-medium">{detailV.ncc?.name ?? '—'}</span></div>
                <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{detailV.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{detailV.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{detailV.created_at ? formatDateTime(detailV.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{detailV.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{detailV.updated_at ? formatDateTime(detailV.updated_at) : '—'}</span></div>
                </div>
              </aside>
            )}
          </div>
          <PagerNav page={vPage} totalPages={Math.max(1, Math.ceil((vehPage?.total ?? 0) / vPageSize))} onPage={setVPage} />
          <ListFooter
            page={vPage} pageSize={vPageSize} total={vehPage?.total ?? 0} unit="xe"
            onPageSize={n => { setVPageSize(n); setVPage(1) }}
            right={loadingV ? 'đang tải…' : `${(vehPage?.active ?? 0).toLocaleString('vi-VN')} đang dùng · ${(vehPage?.inactive ?? 0).toLocaleString('vi-VN')} ngừng`} />
        </TabsContent>
      </Tabs>

      {showVTDlg && <VehicleTypeDialog vt={editingVT} open={showVTDlg} onClose={() => setShowVTDlg(false)} />}
      {showBatchDlg && <SlotBatchDialog open={showBatchDlg} onClose={() => { setShowBatchDlg(false); setBatchPreset(null) }} preset={batchPreset} warehouseId={warehouseId} warehouseName={selectedWarehouse?.name ?? ''} vehicleTypes={vehicleTypes} cargoOptions={cargoOptions} allTemplates={templates} />}
      {showSTDlg && editingST && <SlotRowEditDialog st={editingST} open={showSTDlg} onClose={() => setShowSTDlg(false)} cargoOptions={cargoOptions} />}
      {showCoDlg && <TransportCompanyDialog co={editingCo} open={showCoDlg} onClose={() => setShowCoDlg(false)} />}
      {showVDlg  && <VehicleDialog v={editingV} open={showVDlg} onClose={() => setShowVDlg(false)} companies={companies} vehicleTypes={vehicleTypes} lockedNccId={userNccId} />}
     </div>
    </div>
  )
}
