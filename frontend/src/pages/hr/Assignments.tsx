import { useEffect, useState, useRef, useMemo } from 'react'
import { shiftShort, shiftRank, shiftOptions, shiftPrintBg } from '@/config/shifts'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, Wand2, Send, Trash2, CalendarDays, Save, Layers, X, Loader2, Image as ImageIcon, Share2, Rows3, AlignJustify, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PickWarehouse, ScopeLead } from '@/components/shared/ScopeBadge'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { FormSheet } from '@/components/shared/FormSheet'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { SearchInput } from '@/components/shared/SearchInput'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SavedViews } from '@/components/shared/SavedViews'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { useColumnResize } from '@/components/shared/useColumnResize'
import { EmptyState } from '@/components/shared/EmptyState'
import { TableSkeleton } from '@/components/shared/TableSkeleton'
import { rowText, type RowStatusKey } from '@/lib/rowStatus'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { WarehouseSingleSelect } from '@/components/shared/WarehouseSingleSelect'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { MultiSelectFilter } from '@/components/shared/MultiSelectFilter'
import {
  useSheets, useSheet, useUpsertSheet, useAutoAssign, useSetPositions, usePublishSheet, useDeleteSheet,
  useLayouts, useLayout, useCreateLayout, useUpdateLayout, useDeleteLayout, useSetLayoutSkills, useSetLayoutJobTitles, useSkills, useJobTitles,
  useShiftRules, useCreateShiftRule, useDeleteShiftRule,
  type SheetDetail, type LayoutRow,
} from '@/api/hooks'
import { useScopedWarehouses } from '@/hooks/useUserScope'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { useAuthStore } from '@/stores/authStore'
import { useSharedEdit } from '@/hooks/useSharedEdit'
import { can, isAdmin, type ModulePermissions } from '@/config/permissions'
import { formatDate, formatDateTime, formatTimestampDate } from '@/utils/formatters'
import { apiErrorMessage } from '@/utils/apiError'
import { toast } from '@/components/ui/use-toast'

// nhãn ca lấy từ sổ ca dùng chung (config/shifts.ts) — ô ma trận dùng nhãn NGẮN
const shiftOf = (t: string | null) => (t ? shiftShort(t) : '')
const TODAY = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
// ngày VN + n ngày (mặc định filter "đến ngày")
const DATE_PLUS = (days: number) => { const d = new Date(`${TODAY()}T00:00:00+07:00`); d.setDate(d.getDate() + days); return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }) }
const SCOPE_KEY = 'hr_assign_scope'

// nhãn "Vị trí phân công": {Chức danh}_{Ca}_{Vị trí}  →  "Lái xe nâng_HC_Pallet"
function positionLabel(jobTitle: string | null, skillName: string, shiftTag: string | null) {
  return [jobTitle, shiftOf(shiftTag), skillName].filter(Boolean).join('_')
}

// Ô số lượng: gõ tay được + nút tăng/giảm
function QtyCell({ value, onChange, disabled }: { value: number; onChange: (v: number) => void; disabled?: boolean }) {
  const set = (v: number) => onChange(Math.max(0, Math.min(99, v)))
  return (
    <div className="inline-flex items-center gap-1">
      <button type="button" disabled={disabled || value <= 0} onClick={() => set(value - 1)} className="h-6 w-6 rounded border border-slate-200 text-slate-500 hover:bg-slate-100 disabled:opacity-40 leading-none">−</button>
      <input type="number" min={0} max={99} value={value || ''} placeholder="0" disabled={disabled}
        onChange={e => set(Number(e.target.value) || 0)}
        className="w-12 h-6 text-center text-xs rounded border border-slate-200 focus:border-sky-500 outline-none disabled:bg-slate-50" />
      <button type="button" disabled={disabled} onClick={() => set(value + 1)} className="h-6 w-6 rounded border border-slate-200 text-slate-500 hover:bg-slate-100 disabled:opacity-40 leading-none">+</button>
    </div>
  )
}

export default function Assignments() {
  const user  = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const canCreate = can(perms, 'work_assignment', 'create')
  const admin = isAdmin(user)
  // Tab Layout / Quy tắc ca = quyền riêng (ẩn tab nếu thiếu). Admin thấy hết.
  const canManageLayout     = admin || can(perms, 'work_assignment', 'manage_layout')
  const canManageShiftRules = admin || can(perms, 'work_assignment', 'manage_shift_rules')
  const sharedOk = useSharedEdit()

  const [tab, setTab] = useState<'daily' | 'layout' | 'rules'>('daily')
  // Dải tab đã lọc theo quyền — key khớp PAGE_TABS['/hr/assignments'] (config/mobileSurface.ts)
  const permTabs = useMemo(() => [
    { key: 'daily' as const, label: 'Phân công' },
    ...(canManageLayout     ? [{ key: 'layout' as const, label: 'Layout' }]     : []),
    ...(canManageShiftRules ? [{ key: 'rules'  as const, label: 'Quy tắc ca' }] : []),
  ], [canManageLayout, canManageShiftRules])
  // Lớp thứ hai sau quyền: superadmin ẩn tab khỏi điện thoại (cờ mobile_surface, 21/09)
  const tabs = useMobileTabs('/hr/assignments', permTabs, tab, setTab)

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        {/* flex-wrap + nhãn tab nowrap: 360 px không đủ chỗ cho tiêu đề + 3 tab ⇒ trước đây "Quy tắc ca" bẻ 3 dòng (rà 29/10); nay cụm tab xuống hàng */}
        <div className="border-b border-slate-200 px-3 py-2.5 sm:rounded-t-xl flex items-center gap-x-3 gap-y-2 flex-wrap xl:flex-nowrap">
          <h1 className="text-base font-semibold text-slate-800 whitespace-nowrap">Phân công lịch làm việc</h1>
          <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-medium">
            {tabs.map((t, i) => (
              <button key={t.key} onClick={() => setTab(t.key)} className={`px-3 py-1.5 whitespace-nowrap ${i > 0 ? 'border-l border-slate-200 ' : ''}${tab === t.key ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{t.label}</button>
            ))}
          </div>
        </div>
        <div className="flex-1 min-h-0 flex flex-col">
          {tab === 'daily' ? <DailyTab canCreate={canCreate} perms={perms} />
            : <div className="flex-1 min-h-0 overflow-auto">{tab === 'layout' ? <LayoutTab canCreate={canManageLayout} /> : <ShiftRulesTab canManage={canManageShiftRules && sharedOk('hr.shiftRest')} />}</div>}
        </div>
      </div>
    </div>
  )
}

// ════════ TAB QUY TẮC CA (nghỉ giữa ca — không hardcode) ════════
const RULE_SHIFTS = shiftOptions().map(o => ({ v: o.value, l: o.label }))
const ruleLabel = (v: string) => RULE_SHIFTS.find(s => s.v === v)?.l ?? v
function ShiftRulesTab({ canManage }: { canManage: boolean }) {
  const { data: rules = [], isLoading } = useShiftRules()
  const create = useCreateShiftRule()
  const del = useDeleteShiftRule()
  const [from, setFrom] = useState('CA3')
  const [to, setTo] = useState('CA1')
  const [err, setErr] = useState<string | null>(null)

  async function add() {
    setErr(null)
    try { await create.mutateAsync({ from_shift: from, to_shift: to }) }
    catch (e) { setErr(apiErrorMessage(e)) }
  }

  // gom theo from_shift để hiển thị "làm X → cấm Y, Z"
  const byFrom = new Map<string, typeof rules>()
  for (const r of rules) { const a = byFrom.get(r.from_shift) ?? []; a.push(r); byFrom.set(r.from_shift, a) }

  return (
    <div className="p-3 space-y-3 max-w-3xl">
      <div className="flex"><ScopeLead of="hr.shiftRest" /></div>
      <p className="text-xs text-slate-500">Luật nghỉ giữa ca: làm <b>ca hôm trước</b> thì hôm sau <b>KHÔNG được</b> làm ca đã cấm (auto-xếp sẽ tránh).{canManage && ' Sửa ở đây, không cần đụng code.'}</p>
      {canManage && (
        <div className="flex flex-wrap items-center gap-2 border border-slate-200 rounded-lg p-2 bg-slate-50/50">
          <span className="text-xs font-medium text-slate-600">Thêm luật: làm</span>
          <select value={from} onChange={e => setFrom(e.target.value)} className="border border-slate-200 rounded-md px-2 text-xs h-7 bg-white">{RULE_SHIFTS.map(s => <option key={s.v} value={s.v}>{s.l}</option>)}</select>
          <span className="text-xs text-slate-600">hôm trước → hôm sau KHÔNG được</span>
          <select value={to} onChange={e => setTo(e.target.value)} className="border border-slate-200 rounded-md px-2 text-xs h-7 bg-white">{RULE_SHIFTS.map(s => <option key={s.v} value={s.v}>{s.l}</option>)}</select>
          <Button size="sm" className="h-7" onClick={add} disabled={from === to || create.isPending}><Plus className="h-4 w-4 mr-1" />Thêm</Button>
        </div>
      )}
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{err}</div>}
      {isLoading ? <p className="text-xs text-slate-400 py-6 text-center">Đang tải…</p>
      : rules.length === 0 ? <p className="text-xs text-slate-400 py-6 text-center">Chưa có luật nào — auto-xếp không ràng buộc ca.</p>
      : (
        <div className="space-y-2">
          {[...byFrom.entries()].map(([f, rs]) => (
            <div key={f} className="border border-slate-200 rounded-lg p-2">
              <div className="text-xs"><span className="text-slate-500">Làm</span> <b className="text-slate-700">{ruleLabel(f)}</b> <span className="text-slate-500">hôm trước → hôm sau không được:</span></div>
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {rs.map(r => (
                  <span key={r.id} className="inline-flex items-center gap-1 text-xs bg-red-50 text-red-700 border border-red-200 rounded px-2 py-0.5">
                    {ruleLabel(r.to_shift)}
                    {canManage && <button onClick={() => del.mutate(r.id)} className="text-red-400 hover:text-red-700"><X className="h-3 w-3" /></button>}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ════════ TAB PHÂN CÔNG (danh sách phiếu → chi tiết) ════════
const SHEET_COLS: { id: string; label: string; w: number; align?: 'right' }[] = [
  { id: 'date',    label: 'Ngày',       w: 116 },
  { id: 'wh',      label: 'Kho',        w: 130 },
  { id: 'layout',  label: 'Layout',     w: 180 },
  { id: 'leave',   label: 'Nghỉ phép',  w: 78, align: 'right' },
  { id: 'req',     label: 'Yêu cầu',    w: 78, align: 'right' },
  { id: 'got',     label: 'Đáp ứng',    w: 78, align: 'right' },
  { id: 'diff',    label: 'Chênh lệch', w: 90, align: 'right' },
  { id: 'status',  label: 'Trạng thái', w: 104 },
  { id: 'created', label: 'Tạo',        w: 116 },
  { id: 'updated', label: 'Sửa',        w: 116 },
]
const SHEET_COL_DEFAULTS = SHEET_COLS.map(c => c.w)
const sheetKey = (status: 'DRAFT' | 'PUBLISHED'): RowStatusKey => status === 'PUBLISHED' ? 'full' : 'pending'

function DailyTab({ canCreate, perms }: { canCreate: boolean; perms: ModulePermissions | null }) {
  const { data: warehouses = [] } = useScopedWarehouses(true)
  const whNameById = useMemo(() => new Map((warehouses as { id: string; name: string }[]).map(w => [w.id, w.name])), [warehouses])
  const { assignment: af, setAssignment } = useWmsFilterStore()
  const { search, warehouseId, layoutId, dateFrom } = af
  const [dateTo, setDateTo] = useState<string>(DATE_PLUS(15))   // luôn mặc định +15, không nhớ giá trị cũ
  const [sel, setSel] = useState<string | null>(null)
  const [openCreate, setOpenCreate] = useState(false)
  const { widths: colW, startResize, totalWidth } = useColumnResize('assignment_col_widths', SHEET_COL_DEFAULTS)
  const [dense, setDense] = useState(() => localStorage.getItem('assignment_density') !== 'comfortable')
  const toggleDensity = () => setDense(d => { localStorage.setItem('assignment_density', d ? 'comfortable' : 'compact'); return !d })

  const { data: layouts = [] } = useLayouts(warehouseId || undefined)
  useEffect(() => { if (layoutId && !layouts.some(l => l.id === layoutId)) setAssignment({ layoutId: '' }) }, [layouts, layoutId, setAssignment])

  const { data: sheets = [], isLoading } = useSheets({ warehouse_id: warehouseId || undefined, layout_id: layoutId || undefined, date_from: dateFrom, date_to: dateTo }, true)

  const filtered = sheets.filter(s => {
    if (!search.trim()) return true
    const q = search.toLowerCase()
    return (s.layout_name ?? '').toLowerCase().includes(q) || (s.warehouse_name ?? '').toLowerCase().includes(q)
  })
  const published = filtered.filter(s => s.status === 'PUBLISHED').length
  const totalLeave = filtered.reduce((n, s) => n + (s.total_on_leave || 0), 0)

  const filterDefs: FilterDef[] = [
    { key: 'wh', label: 'Kho', type: 'single', allLabel: 'Tất cả kho',
      options: (warehouses as { id: string; name: string }[]).map(w => ({ value: w.id, label: w.name })),
      value: warehouseId, onChange: v => setAssignment({ warehouseId: v, layoutId: '' }) },
    { key: 'layout', label: 'Layout', type: 'single', allLabel: 'Tất cả layout',
      options: layouts.map(l => ({ value: l.id, label: warehouseId ? l.name : `${l.name} · ${whNameById.get(l.warehouse_id) ?? '—'}` })),
      value: layoutId, onChange: v => setAssignment({ layoutId: v }) },
    { key: 'date', label: 'Ngày', type: 'daterange', from: dateFrom, to: dateTo,
      onChange: (f, t) => { setAssignment({ dateFrom: f }); setDateTo(t) } },
  ]

  const viewSnapshot = { search, warehouseId, layoutId, dateFrom }
  const savedViews = useSavedViewsStore(s => s.views['assignment'] ?? [])
  const activeViewId = useMemo(() => {
    const cur = JSON.stringify(viewSnapshot)
    return savedViews.find(v => JSON.stringify(v.filters) === cur)?.id ?? null
  }, [savedViews, viewSnapshot])

  if (sel) return <div className="flex-1 min-h-0 flex flex-col"><SheetPanel sheetId={sel} warehouses={warehouses as { id: string; name: string }[]} perms={perms} onBack={() => setSel(null)} /></div>

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="border-b bg-white px-3 py-1.5 shrink-0 space-y-1 sm:py-2 sm:space-y-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <SearchInput value={search} onChange={v => setAssignment({ search: v })} placeholder="Tìm kho, layout..." className="flex-1 min-w-[140px]" />
          <FilterSheetButton defs={filterDefs} className="sm:hidden" />
          {/* Mobile: SavedViews + action GOM 1 hàng (PDA); desktop sm:contents → như cũ */}
          <div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">
          <SavedViews module="assignment" currentFilters={viewSnapshot} activeId={activeViewId} onApply={f => setAssignment(f as Partial<typeof af>)} />
          <button type="button" onClick={toggleDensity}
            className="hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 shrink-0"
            title={dense ? 'Đang: dày · bấm để thoáng' : 'Đang: thoáng · bấm để dày'}>
            {dense ? <AlignJustify className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
          </button>
          {canCreate && (
            <ActionCluster className="shrink-0" mobileInline items={[{
              key: 'create', icon: Plus, label: 'Tạo phiếu', tip: 'Tạo phiếu phân công mới (Kho → Layout → Ngày)',
              primary: true, variant: 'default',
              onClick: () => setOpenCreate(true),
            } satisfies ActionItem]} />
          )}
          </div>
        </div>
        <div className="hidden sm:flex items-center gap-1.5 flex-wrap"><FilterBar defs={filterDefs} /></div>
      </div>

      <SummaryBand tiles={[
        { label: 'Tổng phiếu', value: filtered.length },
        { label: 'Đã phát hành', value: published },
        { label: 'Nháp', value: filtered.length - published },
        { label: 'Tổng nghỉ phép', value: totalLeave, accent: totalLeave > 0 },
      ]} />

      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {isLoading ? <div className="p-4"><TableSkeleton rows={6} cols={6} /></div>
        : filtered.length === 0 ? <EmptyState icon={CalendarDays} title="Chưa có phiếu nào — bấm 'Tạo phiếu'" />
        : (
          <Table className="table-fixed [&_td]:overflow-hidden [&_th]:overflow-hidden [&_th]:border-r [&_th]:border-slate-200 [&_td]:border-r [&_td]:border-slate-100" style={{ width: totalWidth, minWidth: '100%' }}>
            <colgroup>{colW.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
            <TableHeader>
              <TableRow>
                {SHEET_COLS.map((c, i) => (
                  <TableHead key={c.id} className={`px-2 py-1.5 text-[10px] font-medium text-slate-500 whitespace-nowrap ${c.align === 'right' ? 'text-right' : ''} ${c.id === 'date' ? 'sticky left-0 z-20 bg-slate-50' : ''}`}>
                    {c.label}
                    {i > 0 && <span onPointerDown={e => startResize(i, e)} onClick={e => e.stopPropagation()} className="absolute top-0 right-0 z-30 h-full w-1.5 cursor-col-resize touch-none hover:bg-sky-400/70" title="Kéo để chỉnh độ rộng cột" />}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(s => {
                const diff = s.total_assigned - s.total_required
                return (
                  <TableRow key={s.id} onClick={() => setSel(s.id)} className={`cursor-pointer ${rowText(sheetKey(s.status))} ${dense ? '' : '[&_td]:py-2.5'}`}>
                    <TableCell className="px-2 py-1 text-[10px] font-semibold tabular-nums whitespace-nowrap sticky left-0 z-10 bg-white">{formatDate(s.work_date)}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap truncate">{s.warehouse_name ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] whitespace-nowrap truncate">{s.layout_name ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] text-right tabular-nums whitespace-nowrap">{s.total_on_leave || <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] text-right tabular-nums whitespace-nowrap">{s.total_required}</TableCell>
                    <TableCell className="px-2 py-1 text-[10px] text-right tabular-nums whitespace-nowrap">{s.total_assigned}</TableCell>
                    <TableCell className={`px-2 py-1 text-[10px] text-right tabular-nums font-semibold whitespace-nowrap ${diff < 0 ? 'text-red-600' : ''}`}>{diff > 0 ? `+${diff}` : diff}</TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap"><span className={`text-[10px] px-1.5 py-0.5 rounded-full ${s.status === 'PUBLISHED' ? 'bg-sky-100 text-sky-700' : 'bg-amber-100 text-amber-700'}`}>{s.status === 'PUBLISHED' ? 'Đã phát hành' : 'Nháp'}</span></TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap">{s.created_at ? <div className="leading-tight"><div className="text-[10px]">{s.created_by ?? <span className="text-slate-300">—</span>}</div><div className="text-[10px] text-slate-400">{formatTimestampDate(s.created_at, true)}</div></div> : <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap">{s.updated_at ? <div className="leading-tight"><div className="text-[10px]">{s.updated_by ?? <span className="text-slate-300">—</span>}</div><div className="text-[10px] text-slate-400">{formatTimestampDate(s.updated_at, true)}</div></div> : <span className="text-slate-300">—</span>}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </div>

      <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-3 py-1 text-[11px] text-slate-500">
        {filtered.length > 0 ? `1–${filtered.length} / ${filtered.length} phiếu` : '0 phiếu'}
      </div>

      {openCreate && <CreateSheetDialog warehouses={warehouses as { id: string; name: string; code?: string }[]} defaultWh={warehouseId} onClose={() => setOpenCreate(false)} onCreated={id => { setOpenCreate(false); setSel(id) }} />}
    </div>
  )
}

// ─── Dialog tạo phiếu mới (Kho → Layout → Ngày); trùng ngày+layout → chặn + cảnh báo ───
function CreateSheetDialog({ warehouses, defaultWh, onClose, onCreated }: {
  warehouses: { id: string; name: string; code?: string }[]; defaultWh: string; onClose: () => void; onCreated: (id: string) => void
}) {
  const [wh, setWh] = useState(defaultWh)
  const [layoutId, setLayoutId] = useState('')
  const [date, setDate] = useState(TODAY())
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { data: layouts = [] } = useLayouts(wh || undefined, !!wh)
  const upsert = useUpsertSheet()
  useEffect(() => { if (layoutId && !layouts.some(l => l.id === layoutId)) setLayoutId('') }, [layouts, layoutId])

  // Kiểm tra trùng NGAY khi chọn ngày + layout (chặn trước, không đợi bấm)
  const { data: sameDay = [] } = useSheets({ layout_id: layoutId || undefined, date_from: date, date_to: date }, !!(layoutId && date))
  const dup = !!(layoutId && date) && sameDay.some(s => s.layout_id === layoutId && s.work_date === date)
  const layoutName = layouts.find(l => l.id === layoutId)?.name ?? ''

  async function submit() {
    if (!wh || !layoutId || !date || dup) return
    setErr(null); setSaving(true)
    try {
      const r = await upsert.mutateAsync({ layout_id: layoutId, work_date: date, create_only: true })
      onCreated(r.id)
    } catch (e) {
      setErr(apiErrorMessage(e))
    } finally { setSaving(false) }
  }

  return (
    <FormSheet
      open
      onClose={onClose}
      title="Tạo phiếu phân công"
      size="sm"
      footer={<>
        <Button size="sm" variant="outline" className="h-8" onClick={onClose}>Hủy</Button>
        <Button size="sm" className="h-8" onClick={submit} disabled={!wh || !layoutId || dup || saving}>{saving ? 'Đang tạo…' : 'Tạo phiếu'}</Button>
      </>}
    >
      <div className="space-y-3">
        <div>
          <label className="text-xs font-medium text-slate-600 block mb-1">Kho</label>
          <WarehouseSingleSelect warehouses={warehouses} value={wh} onChange={v => { setWh(v); setLayoutId('') }} allLabel="Chọn kho" placeholder="Chọn kho" triggerClassName="w-full" />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-600 block mb-1">Layout</label>
          <SingleSelect
            options={layouts.map(l => ({ value: l.id, label: l.name }))}
            value={layoutId} onChange={setLayoutId} disabled={!wh}
            placeholder={wh ? 'Chọn layout…' : 'Chọn kho trước'} searchPlaceholder="Tìm layout…"
            triggerClassName="w-full h-9" />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-600 block mb-1">Ngày</label>
          <Input type="date" min={TODAY()} value={date} onChange={e => setDate(e.target.value)} className="h-9 text-xs" />
        </div>
        {dup
          ? <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">⚠ Ngày <b>{formatDate(date)}</b> đã có phiếu cho layout <b>{layoutName}</b> — không thể tạo trùng.</div>
          : err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">⚠ {err}</div>}
      </div>
    </FormSheet>
  )
}

// ─── Chi tiết 1 phiếu: bước Yêu cầu nhân lực → Kết quả phân công ─────────────
function SheetPanel({ sheetId, warehouses, perms, onBack }: { sheetId: string; warehouses: { id: string; name: string }[]; perms: ModulePermissions | null; onBack: () => void }) {
  const { data: sheet, refetch } = useSheet(sheetId)
  const qc = useQueryClient()
  const canCreate  = can(perms, 'work_assignment', 'create')
  const canEdit    = can(perms, 'work_assignment', 'edit')
  const canPublish = can(perms, 'work_assignment', 'publish')
  const canDelete  = can(perms, 'work_assignment', 'delete')
  const canLayout  = can(perms, 'work_assignment', 'manage_layout')   // Lưu từ phiếu chỉ cập nhật layout mẫu khi có quyền Layout

  const upsert = useUpsertSheet()
  const setLayoutSkills = useSetLayoutSkills()
  const auto   = useAutoAssign()
  const setPositions = useSetPositions()
  const publish = usePublishSheet()
  const del = useDeleteSheet()
  const [err, setErr] = useState<string | null>(null)
  const [step, setStep] = useState<'demand' | 'result'>('demand')
  const [assigning, setAssigning] = useState(false)
  const [showImg, setShowImg] = useState(false)   // xem lịch (ảnh) để chụp/tải gửi
  const currentUserId = useAuthStore(s => s.user?.id ?? null)   // để gạch chân tên người đang đăng nhập
  const [demands, setDemands] = useState<Record<string, number>>({})
  const [demandNotes, setDemandNotes] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!sheet) return
    const d: Record<string, number> = {}, n: Record<string, string> = {}
    for (const dm of sheet.demands) { d[dm.skill_id] = dm.required_count; if (dm.note) n[dm.skill_id] = dm.note }
    setDemands(d); setDemandNotes(n)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet?.id, sheet?.demands])

  if (!sheet) return <div className="p-3 space-y-2"><Button size="sm" variant="ghost" className="h-7" onClick={onBack}>← Danh sách</Button><p className="text-xs text-slate-400 py-8 text-center">Đang tải phiếu…</p></div>

  const published = sheet.status === 'PUBLISHED'
  const locked = published   // đã phát hành → khóa sửa/tự xếp; phải Hoàn tác mới sửa
  const skillById = new Map(sheet.skills.map(s => [s.id, s]))
  const labelOf = (id: string | null) => { const s = id ? skillById.get(id) : null; return s ? positionLabel(s.job_title, s.name, s.shift_tag) : '— Chưa phân —' }
  const whName = warehouses.find(w => w.id === sheet.warehouse_id)?.name ?? ''
  const noteBySkill = new Map(sheet.demands.map(d => [d.skill_id, d.note]))
  const shiftBySkill = new Map(sheet.skills.map(s => [s.id, s.shift_tag]))
  const assignedBySkill = new Map<string, number>()
  for (const a of sheet.assignments) if (a.status === 'ASSIGNED' && a.skill_id) assignedBySkill.set(a.skill_id, (assignedBySkill.get(a.skill_id) ?? 0) + 1)
  const totalRequired = Object.values(demands).reduce((a, b) => a + (b || 0), 0)
  const totalAssigned = sheet.assignments.filter(a => a.status === 'ASSIGNED').length
  const hasResult = sheet.assignments.length > 0
  const demandList = () => Object.entries(demands).filter(([, n]) => n > 0).map(([skill_id, required_count]) => ({ skill_id, required_count, note: demandNotes[skill_id] || undefined }))

  async function saveLayout() {
    setErr(null)
    try {
      const list = demandList()
      // phiếu trước, layout sau: phiếu không lưu được (đã phát hành) thì không đụng layout mẫu.
      // keep_others: vị trí hôm nay để 0 chỉ là hôm nay không cần — không gỡ nó khỏi layout của mọi ngày sau.
      await upsert.mutateAsync({ layout_id: sheet!.layout_id!, work_date: sheet!.work_date, demands: list })
      if (canLayout && list.length) await setLayoutSkills.mutateAsync({ keep_others: true, layout_id: sheet!.layout_id!, skills: list.map((d, i) => ({ skill_id: d.skill_id, required_count: d.required_count, sort_order: i, note: d.note })) })
    } catch (e) { setErr(apiErrorMessage(e)) }
  }
  async function runAuto() {
    if (locked) return   // đã phát hành → không cho tự xếp (phải Hoàn tác)
    setErr(null); setAssigning(true)
    try {
      // gộp lưu yêu cầu + tự xếp trong 1 request
      const r = await auto.mutateAsync({ sheetId: sheet!.id, demands: demandList() })
      if (r.busy_elsewhere) toast({ title: `${r.busy_elsewhere} người đã có việc ở phiếu khác cùng ngày`, description: 'Máy không xếp họ thêm vào phiếu này.' })
      await refetch()   // chờ tải lại kết quả trước khi chuyển bước (tránh hiện "chưa có kết quả")
      setStep('result')
    } catch (e) { setErr(apiErrorMessage(e)) }
    finally { setAssigning(false) }
  }
  async function changePositions(employee_id: string, skill_ids: string[]) {
    if (locked) return
    setErr(null)
    // Cập nhật cache NGAY (optimistic) → chips đổi tức thì, không chờ mạng
    const emp = sheet!.assignments.find(a => a.employee_id === employee_id)?.employee ?? null
    qc.setQueryData<SheetDetail>(['hr-sheet', sheetId], old => {
      if (!old) return old
      const others = old.assignments.filter(a => a.employee_id !== employee_id)
      const rows = skill_ids.length
        ? skill_ids.map(sk => ({ id: `tmp-${employee_id}-${sk}`, employee_id, skill_id: sk, status: 'ASSIGNED' as const, is_manual: true, note: null, employee: emp }))
        : [{ id: `tmp-un-${employee_id}`, employee_id, skill_id: null, status: 'UNASSIGNED' as const, is_manual: true, note: null, employee: emp }]
      return { ...old, assignments: [...others, ...rows] }
    })
    try { await setPositions.mutateAsync({ sheet_id: sheet!.id, employee_id, skill_ids }) }
    catch (e) { setErr(apiErrorMessage(e)); refetch() }
  }
  async function onDelete() {
    if (await confirmDialog({ title: 'Xóa phiếu phân công này?', danger: true }) === null) return
    try { await del.mutateAsync(sheet!.id); onBack() } catch (e) { setErr(apiErrorMessage(e)) }
  }
  // Phát hành (nếu chưa) rồi mở lịch — không cho xem lịch khi chưa phát hành
  async function publishAndView() {
    setErr(null)
    try { if (!published) await publish.mutateAsync({ id: sheet!.id, publish: true }); setShowImg(true) }
    catch (e) { setErr(apiErrorMessage(e)) }
  }

  // thứ tự vị trí: ca (CA1<CA2<CA3) trên cùng, rồi HC, rồi khác — trong cùng nhóm theo sort_order
  const order = new Map(sheet.skills.map((s, i) => [s.id, Math.min(shiftRank(s.shift_tag ?? ''), 4) * 1000 + i]))
  // cho LỊCH (Xem lịch): mỗi vị trí = 1 dòng (người 2 vị trí → 2 dòng)
  const rank = (a: SheetDetail['assignments'][number]) => a.status === 'ASSIGNED' ? (order.get(a.skill_id ?? '') ?? 99999) : a.status === 'UNASSIGNED' ? 100000 : 200000
  const sortedAsg = [...sheet.assignments].sort((x, y) => rank(x) - rank(y) || (x.employee?.name ?? '').localeCompare(y.employee?.name ?? ''))
  const posCount = new Map<string, number>()   // số vị trí ASSIGNED của mỗi người → ★ nếu ≥2
  for (const a of sheet.assignments) if (a.status === 'ASSIGNED' && a.skill_id) posCount.set(a.employee_id, (posCount.get(a.employee_id) ?? 0) + 1)

  // gom theo NGƯỜI (1 người có thể nhiều vị trí) — dùng cho bảng Kết quả (sửa tay)
  const empMap = new Map<string, EmpRow>()
  for (const a of sheet.assignments) {
    let g = empMap.get(a.employee_id)
    if (!g) { g = { eid: a.employee_id, employee: a.employee, positions: [], leave: false, manual: false }; empMap.set(a.employee_id, g) }
    if (a.status === 'LEAVE') g.leave = true
    else if (a.status === 'ASSIGNED' && a.skill_id) { g.positions.push(a.skill_id); if (a.is_manual) g.manual = true }
  }
  for (const g of empMap.values()) g.positions.sort((x, y) => (order.get(x) ?? 99999) - (order.get(y) ?? 99999))
  const empFirst = (g: EmpRow) => g.leave ? 300000 : g.positions.length ? Math.min(...g.positions.map(s => order.get(s) ?? 99999)) : 200000
  const empRows = [...empMap.values()].sort((a, b) => empFirst(a) - empFirst(b) || (a.employee?.name ?? '').localeCompare(b.employee?.name ?? ''))

  const diff = totalAssigned - totalRequired

  // Cụm action của phiếu (chuẩn ActionCluster) — điều kiện render/quyền/disabled giữ nguyên như nút cũ
  const actionItems: ActionItem[] = []
  if (step === 'demand' && canCreate) {
    actionItems.push({
      key: 'save', icon: Save, label: 'Lưu',
      tip: locked ? 'Đã phát hành — bấm Hoàn tác để sửa' : canLayout ? 'Lưu yêu cầu vào phiếu này và cập nhật số người của layout mẫu' : 'Lưu yêu cầu vào phiếu này',
      disabled: locked, busy: upsert.isPending || setLayoutSkills.isPending,
      onClick: () => { void saveLayout() },
    })
    actionItems.push({
      key: 'auto', icon: Wand2, label: 'Tự xếp người', primary: true, variant: 'default',
      tip: locked ? 'Đã phát hành — bấm Hoàn tác để sửa'
        : totalRequired === 0 ? 'Nhập số lượng yêu cầu trước khi tự xếp'
        : 'Lưu yêu cầu + tự động xếp người vào vị trí',
      disabled: locked || totalRequired === 0, busy: assigning,
      onClick: () => { void runAuto() },
    })
  }
  if (step === 'result' && canPublish && !published && hasResult)
    actionItems.push({
      key: 'publish', icon: Send, label: 'Phát hành', primary: true, variant: 'default',
      tip: 'Phát hành phiếu rồi mở lịch (ảnh) để chia sẻ', busy: publish.isPending,
      onClick: () => { void publishAndView() },
    })
  if (step === 'result' && published && hasResult)
    actionItems.push({
      key: 'view-img', icon: ImageIcon, label: 'Xem lịch', primary: true,
      tip: 'Xem lịch dạng ảnh để chia sẻ/tải về',
      onClick: () => setShowImg(true),
    })
  if (step === 'result' && canPublish && published)
    actionItems.push({
      key: 'unpublish', icon: Undo2, label: 'Hoàn tác', tip: 'Hoàn tác phát hành để sửa lại phiếu',
      disabled: publish.isPending,
      onClick: () => publish.mutate({ id: sheet.id, publish: false }, { onError: e => setErr(apiErrorMessage(e)) }),
    })
  if (canDelete)
    actionItems.push({
      key: 'delete', icon: Trash2, label: 'Xóa phiếu', tip: locked ? 'Đã phát hành — bấm Hoàn tác trước khi xoá' : 'Xóa phiếu phân công này (không hoàn tác được)',
      disabled: locked,
      danger: true, className: 'border-red-200 text-red-600 hover:bg-red-50',
      onClick: () => { void onDelete() },
    })

  return (
    <div className="flex flex-col h-full">
      {/* ── Header gọn (shrink-0) ── */}
      <div className="border-b border-slate-200 px-3 py-2 shrink-0 space-y-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <Button size="sm" variant="ghost" className="h-7 -ml-1" onClick={onBack}>← Danh sách</Button>
          <span className="text-sm font-semibold text-slate-800">{sheet.layout_name}</span>
          <Badge variant={published ? 'success' : 'warning'}>{published ? 'Đã phát hành' : 'Nháp'}</Badge>
        </div>
        <div className="flex items-center gap-x-3 gap-y-0.5 flex-wrap text-[11px] text-slate-500">
          <span className="tabular-nums">{formatDate(sheet.work_date)} · {whName}</span>
          <span>Yêu cầu <b className="text-slate-700 tabular-nums">{totalRequired}</b></span>
          <span>Đáp ứng <b className="text-slate-700 tabular-nums">{totalAssigned}</b></span>
          <span>Chênh <b className={`tabular-nums ${diff < 0 ? 'text-red-600' : 'text-green-600'}`}>{diff > 0 ? `+${diff}` : diff}</b></span>
          <div className="flex-1" />
          {sheet.updated_by && <span className="text-slate-400">Sửa: {sheet.updated_by}{sheet.updated_at && ` · ${formatDateTime(sheet.updated_at)}`}</span>}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-medium">
            <button onClick={() => setStep('demand')} className={`px-3 py-1 ${step === 'demand' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>1. Yêu cầu nhân lực</button>
            <button onClick={() => hasResult && setStep('result')} disabled={!hasResult} className={`px-3 py-1 border-l border-slate-200 ${step === 'result' ? 'bg-sky-600 text-white' : hasResult ? 'text-slate-600 hover:bg-slate-50' : 'text-slate-300'}`}>2. Kết quả phân công</button>
          </div>
          <div className="flex-1" />
          <ActionCluster className="shrink-0" items={actionItems} />
        </div>
        {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-1.5">{err}</div>}
        {assigning && <div className="text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded px-3 py-1.5 flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Đang tự xếp người…</div>}
        {locked && <div className="text-[11px] text-slate-600 bg-slate-100 border border-slate-200 rounded px-3 py-1.5">🔒 Đã phát hành — đã khóa. Bấm <b>Hoàn tác</b> để sửa.</div>}
      </div>

      {/* ── Bảng (chiếm phần còn lại, sticky header) ── */}
      <div className="flex-1 min-h-0 overflow-auto">
        {step === 'demand' ? (
          sheet.skills.length === 0 ? <p className="text-xs text-slate-400 p-4 text-center">Layout chưa có vị trí nào.</p>
          : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500 shadow-sm">
                <tr>
                  <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Vị trí</th>
                  <th className="text-left px-2 py-2 font-medium whitespace-nowrap">Chức danh</th>
                  <th className="text-left px-2 py-2 font-medium whitespace-nowrap w-36">Số lượng</th>
                  <th className="text-right px-2 py-2 font-medium whitespace-nowrap">Đáp ứng</th>
                  <th className="text-right px-2 py-2 font-medium whitespace-nowrap">Thiếu</th>
                  <th className="text-left px-2 py-2 font-medium whitespace-nowrap">Ghi chú</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sheet.skills.map(s => {
                  const req = demands[s.id] ?? 0
                  const got = assignedBySkill.get(s.id) ?? 0
                  const short = Math.max(0, req - got)
                  return (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-3 py-1 text-[10px] text-slate-700 whitespace-nowrap">{s.name}{s.shift_tag && <span className="text-slate-400 ml-1">{shiftOf(s.shift_tag)}</span>}</td>
                      <td className="px-2 py-1 text-[10px] text-slate-500 whitespace-nowrap">{s.job_title ?? '—'}</td>
                      <td className="px-2 py-1"><QtyCell value={req} disabled={!canCreate || locked} onChange={v => setDemands(prev => ({ ...prev, [s.id]: v }))} /></td>
                      <td className="px-2 py-1 text-[10px] text-right tabular-nums whitespace-nowrap">{hasResult ? got : '—'}</td>
                      <td className={`px-2 py-1 text-[10px] text-right tabular-nums font-semibold whitespace-nowrap ${hasResult && short > 0 ? 'text-red-600' : 'text-slate-400'}`}>{hasResult ? (short || '—') : '—'}</td>
                      <td className="px-2 py-1"><Input value={demandNotes[s.id] ?? ''} disabled={!canCreate || locked} onChange={e => setDemandNotes(prev => ({ ...prev, [s.id]: e.target.value }))} placeholder="—" className="h-6 text-xs min-w-[120px]" /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )
        ) : (
          !hasResult ? <p className="text-xs text-slate-400 p-4 text-center">Chưa có kết quả — sang bước 1 và bấm "Tự xếp người".</p>
          : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500 shadow-sm">
                <tr>
                  <th className="text-left px-3 py-2 font-medium whitespace-nowrap w-10">STT</th>
                  <th className="text-left px-2 py-2 font-medium whitespace-nowrap">Họ và tên</th>
                  <th className="text-left px-2 py-2 font-medium whitespace-nowrap">Vị trí phân công</th>
                  <th className="text-left px-2 py-2 font-medium whitespace-nowrap">Ghi chú</th>
                  <th className="text-left px-2 py-2 font-medium whitespace-nowrap w-24">Trạng thái</th>
                  <th className="text-left px-2 py-2 font-medium whitespace-nowrap">Chức danh</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {empRows.map((g, i) => {
                  const rowCls = g.leave ? 'text-red-600' : !g.positions.length ? 'text-slate-400' : 'text-slate-700'
                  return (
                    <tr key={g.eid} className={`${rowCls} hover:bg-slate-50`}>
                      <td className="px-3 py-1.5 text-[10px] tabular-nums whitespace-nowrap align-top">{i + 1}</td>
                      <td className="px-2 py-1.5 text-[10px] font-medium whitespace-nowrap align-top">{g.employee?.name ?? '—'}<span className="text-slate-400 font-normal ml-1">{g.employee?.employee_code}</span></td>
                      <td className="px-2 py-1.5 text-[10px] align-top">
                        {g.leave ? <span className="italic whitespace-nowrap">Nghỉ phép</span>
                          : canEdit && !locked ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {g.positions.map(s => (
                                <span key={s} className="inline-flex items-center gap-1 bg-sky-50 text-sky-700 border border-sky-200 rounded px-1.5 py-0.5 whitespace-nowrap">
                                  {labelOf(s)}
                                  <button onClick={() => changePositions(g.eid, g.positions.filter(x => x !== s))} className="text-sky-400 hover:text-sky-700"><X className="h-3 w-3" /></button>
                                </span>
                              ))}
                              <Select key={g.positions.join(',')} onValueChange={v => { if (v) changePositions(g.eid, [...g.positions, v]) }}>
                                <SelectTrigger className="h-6 w-auto gap-1 px-1.5 text-[10px] text-slate-500 border-slate-200"><SelectValue placeholder="+ Thêm…" /></SelectTrigger>
                                <SelectContent>
                                  {sheet.skills.filter(s => !g.positions.includes(s.id)).map(s => {
                                    const cnt = assignedBySkill.get(s.id) ?? 0
                                    return <SelectItem key={s.id} value={s.id} className="text-[11px] whitespace-nowrap">
                                      {positionLabel(s.job_title, s.name, s.shift_tag)} <span className={cnt > 0 ? 'text-orange-600 font-semibold' : 'text-slate-400'}>[{cnt}]</span>
                                    </SelectItem>
                                  })}
                                </SelectContent>
                              </Select>
                              {!g.positions.length && <span className="text-slate-400">Chưa phân</span>}
                            </div>
                          ) : (
                            g.positions.length
                              ? <span className="whitespace-nowrap">{g.positions.map(labelOf).join(', ')}{g.manual && <span className="text-sky-500 ml-1">(tay)</span>}</span>
                              : <span className="whitespace-nowrap">— Chưa phân —</span>
                          )}
                      </td>
                      <td className="px-2 py-1.5 text-[10px] text-slate-500 whitespace-nowrap align-top">{g.positions.map(s => noteBySkill.get(s)).filter(Boolean).join('; ') || '—'}</td>
                      <td className="px-2 py-1.5 whitespace-nowrap align-top">
                        {g.leave ? <Badge variant="slate">Nghỉ phép</Badge> : g.positions.length ? <Badge variant="info">Đã xếp{g.positions.length > 1 ? ` (${g.positions.length})` : ''}</Badge> : <Badge variant="warning">Chưa phân</Badge>}
                      </td>
                      <td className="px-2 py-1.5 text-[10px] whitespace-nowrap align-top">{g.employee?.job_title ?? '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )
        )}
      </div>

      {showImg && <ImagePreview onClose={() => setShowImg(false)} sheet={sheet} whName={whName} labelOf={labelOf} sortedAsg={sortedAsg} posCount={posCount} noteBySkill={noteBySkill} shiftBySkill={shiftBySkill} currentUserId={currentUserId} />}
    </div>
  )
}

// ─── Nội dung phiếu (giống mẫu Lịch làm việc) — mỗi VỊ TRÍ 1 dòng ───
// nền dòng theo ca: Ca 2 = vàng nhạt, Ca 3 = đỏ nhạt; còn lại trắng/zebra
type EmpRow = { eid: string; employee: SheetDetail['assignments'][number]['employee']; positions: string[]; leave: boolean; manual: boolean }
type DocProps = {
  sheet: SheetDetail; whName: string; labelOf: (id: string | null) => string
  sortedAsg: SheetDetail['assignments']; posCount: Map<string, number>
  noteBySkill: Map<string, string | null>; shiftBySkill: Map<string, string | null>
  currentUserId: string | null
}
// Phiếu → ẢNH bằng Canvas 2D (chuẩn xác màu/viền/KHÔNG wrap trên MỌI máy; html-to-image lỗi trên mobile)
type DocRow = { stt: string; name: string; job: string; pos: string; note: string; bg: string; multi: boolean; isMe: boolean }
function buildDocRows(p: DocProps): DocRow[] {
  return p.sortedAsg.map((a, i) => {
    const tag = a.skill_id ? p.shiftBySkill.get(a.skill_id) : null
    const bg = (a.status === 'ASSIGNED' && tag && shiftPrintBg(tag)) ? shiftPrintBg(tag)! : (i % 2 ? '#f8fafc' : '#ffffff')
    return {
      stt: String(i + 1),
      name: a.employee?.name ?? '—',
      job: a.employee?.job_title ?? '—',
      pos: a.status === 'LEAVE' ? 'Nghỉ phép' : a.skill_id ? p.labelOf(a.skill_id) : 'Chưa phân công',
      note: a.skill_id ? (p.noteBySkill.get(a.skill_id) ?? '') : '',
      bg,
      multi: a.status === 'ASSIGNED' && (p.posCount.get(a.employee_id) ?? 0) >= 2,
      isMe: !!p.currentUserId && a.employee_id === p.currentUserId,
    }
  })
}
function drawScheduleCanvas(p: DocProps): HTMLCanvasElement {
  const rows = buildDocRows(p)
  const S = 2, FS = 13, TITLE = 16, SUB = 13, padX = 10, padY = 8
  const cols = ['STT', 'Họ và Tên', 'Vị trí phân công', 'Note', 'Chức danh']
  const m = document.createElement('canvas').getContext('2d')!
  const cellFont = `${FS}px Arial`, headFont = `600 ${FS}px Arial`, boldFont = `700 ${FS}px Arial`
  const tw = (t: string, f: string) => { m.font = f; return m.measureText(t).width }
  const colW = cols.map((c, ci) => {
    let w = tw(c, headFont)
    for (const r of rows) {
      const v = ci === 0 ? r.stt : ci === 1 ? r.name : ci === 2 ? r.pos : ci === 3 ? r.note : r.job
      const ww = tw(v, ci === 1 && r.isMe ? boldFont : cellFont) + (ci === 1 && r.multi ? 16 : 0)
      if (ww > w) w = ww
    }
    return Math.ceil(w) + padX * 2
  })
  const rowH = FS + padY * 2, headerH = 58
  let tableW = colW.reduce((a, b) => a + b, 0)
  const titleW = Math.ceil(tw('BẢNG PHÂN CÔNG LỊCH LÀM VIỆC CHI TIẾT', `700 ${TITLE}px Arial`))
  const W = Math.max(tableW, titleW + 24, 340)
  if (W > tableW) { colW[2] += W - tableW; tableW = W }   // nới cột Vị trí cho khớp bề rộng
  const H = headerH + rowH * (rows.length + 1) + 4
  const cv = document.createElement('canvas')
  cv.width = Math.round(W * S); cv.height = Math.round(H * S)
  const ctx = cv.getContext('2d')!
  ctx.scale(S, S); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H); ctx.textBaseline = 'middle'
  // logo + tiêu đề
  ctx.fillStyle = '#e11d48'; ctx.fillRect(0, 2, 46, 32)
  ctx.fillStyle = '#ffffff'; ctx.font = '800 italic 15px Arial'; ctx.textAlign = 'center'; ctx.fillText('lof', 23, 18)
  ctx.fillStyle = '#0f172a'; ctx.textAlign = 'center'
  ctx.font = `700 ${TITLE}px Arial`; ctx.fillText('BẢNG PHÂN CÔNG LỊCH LÀM VIỆC CHI TIẾT', W / 2, 11)
  ctx.font = `${SUB}px Arial`
  ctx.fillText(`Ngày: ${formatDate(p.sheet.work_date)}    |    Bộ phận: ${p.sheet.layout_name ?? ''}`, W / 2, 30)
  ctx.fillText(`Kho: ${p.whName}`, W / 2, 46)
  // bảng
  const drawRow = (y: number, cells: string[], bg: string, head: boolean, multi: boolean, me: boolean) => {
    ctx.fillStyle = bg; ctx.fillRect(0, y, tableW, rowH)
    let x = 0
    for (let ci = 0; ci < cells.length; ci++) {
      ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, colW[ci], rowH)
      ctx.textAlign = 'left'; ctx.fillStyle = head ? '#ffffff' : '#0f172a'
      ctx.font = head ? headFont : (ci === 1 && me ? boldFont : cellFont)
      const tx = x + padX, ty = y + rowH / 2
      ctx.fillText(cells[ci], tx, ty)
      if (!head && ci === 1) {
        const nameW = tw(cells[1], me ? boldFont : cellFont)
        if (me) { ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(tx, ty + 8); ctx.lineTo(tx + nameW, ty + 8); ctx.stroke() }
        if (multi) { ctx.fillStyle = '#e11d48'; ctx.font = cellFont; ctx.fillText('★', tx + nameW + 4, ty) }
      }
      x += colW[ci]
    }
  }
  let y = headerH
  drawRow(y, cols, '#1e293b', true, false, false); y += rowH
  for (const r of rows) { drawRow(y, [r.stt, r.name, r.pos, r.note, r.job], r.bg, false, r.multi, r.isMe); y += rowH }
  return cv
}

// Xem LỊCH (ảnh canvas) → CHIA SẺ thẳng (Zalo…) hoặc tải ảnh. Thấy sao gửi vậy (cùng 1 canvas).
function ImagePreview({ onClose, ...props }: DocProps & { onClose: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [img, setImg] = useState('')
  const [saving, setSaving] = useState(false)
  const fileName = `PhanCong_${(props.sheet.layout_name || 'lich').replace(/\s+/g, '_')}_${props.sheet.work_date}.png`
  const canShare = typeof navigator !== 'undefined' && !!navigator.canShare
  useEffect(() => {
    const cv = drawScheduleCanvas(props)
    canvasRef.current = cv
    setImg(cv.toDataURL('image/png'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const getBlob = () => new Promise<Blob | null>(res => canvasRef.current ? canvasRef.current.toBlob(res, 'image/png') : res(null))
  const saveFile = (blob: Blob) => {
    const u = URL.createObjectURL(blob); const a = document.createElement('a')
    a.href = u; a.download = fileName; document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(u), 1500)
  }
  async function share() {
    setSaving(true)
    try {
      const blob = await getBlob(); if (!blob) return
      const file = new File([blob], fileName, { type: 'image/png' })
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'Lịch phân công' })
      else saveFile(blob)
    } catch { /* user hủy */ } finally { setSaving(false) }
  }
  async function download() { setSaving(true); try { const b = await getBlob(); if (b) saveFile(b) } finally { setSaving(false) } }
  return (
    <div className="fixed inset-0 z-50 bg-black/60 overflow-auto" onClick={onClose}>
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-slate-900 text-white px-3 py-2 text-xs">
        <span className="truncate">{canShare ? '📤 Bấm Chia sẻ để gửi thẳng (Zalo…)' : '📸 Tải ảnh để gửi'}</span>
        <div className="flex items-center gap-2 shrink-0">
          {canShare && <button onClick={share} disabled={saving} className="inline-flex items-center gap-1 bg-green-600 hover:bg-green-500 disabled:opacity-60 rounded px-2 py-1"><Share2 className="h-3.5 w-3.5" />{saving ? '…' : 'Chia sẻ'}</button>}
          <button onClick={download} disabled={saving} className="inline-flex items-center gap-1 bg-sky-600 hover:bg-sky-500 disabled:opacity-60 rounded px-2 py-1"><ImageIcon className="h-3.5 w-3.5" />Tải ảnh</button>
          <button onClick={onClose} className="inline-flex items-center gap-1 bg-white/15 hover:bg-white/25 rounded px-2 py-1"><X className="h-3.5 w-3.5" />Đóng</button>
        </div>
      </div>
      <div className="p-2 sm:p-4" onClick={e => e.stopPropagation()}>
        {img && <img src={img} alt="Lịch phân công" className="block mx-auto w-full sm:w-[80vw] sm:max-w-[1100px] h-auto rounded-lg shadow-lg bg-white" />}
      </div>
    </div>
  )
}

// ════════ TAB LAYOUT (quản lý mẫu theo Kho) ════════
function LayoutTab({ canCreate }: { canCreate: boolean }) {
  const { data: warehouses = [] } = useScopedWarehouses(true)
  const saved = (() => { try { return JSON.parse(localStorage.getItem(SCOPE_KEY) || '{}') } catch { return {} } })()
  const [wh, setWh] = useState<string>(saved.wh ?? '')
  const { data: layouts = [], isLoading } = useLayouts(wh || undefined, !!wh)
  const del = useDeleteLayout()
  const [form, setForm] = useState<{ id: string | null } | null>(null)  // null=đóng · {id:null}=tạo · {id}=sửa
  const [err, setErr] = useState<string | null>(null)

  const whById = new Map((warehouses as { id: string; name: string }[]).map(w => [w.id, w.name]))
  const whName = whById.get(wh) ?? ''
  useEffect(() => { setForm(null) }, [wh])   // đổi kho → đóng form

  async function removeLayout(id: string, name: string) {
    if (await confirmDialog({ title: `Xóa layout "${name}"?`, danger: true }) === null) return
    setErr(null)
    try { await del.mutateAsync(id); setForm(null) } catch (e) { setErr(apiErrorMessage(e)) }
  }

  return (
    <div className="p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ScopeLead of="hr.layouts" />
        <WarehouseSingleSelect warehouses={warehouses as { id: string; code?: string; name: string }[]} value={wh} onChange={setWh} placeholder="Chọn kho…" triggerClassName="w-40" />
        <div className="flex-1" />
        {canCreate && wh && (
          <ActionCluster className="shrink-0" items={[{
            key: 'create-layout', icon: Plus, label: 'Tạo layout', tip: 'Tạo layout mẫu mới cho kho đang chọn',
            primary: true, variant: 'default',
            onClick: () => setForm({ id: null }),
          } satisfies ActionItem]} />
        )}
      </div>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{err}</div>}

      {!wh ? (
        <PickWarehouse>Layout mỗi kho khai một bản.</PickWarehouse>
      ) : isLoading ? <p className="text-xs text-slate-400 py-8 text-center">Đang tải…</p>
      : layouts.length === 0 ? <p className="text-xs text-slate-400 py-8 text-center">Kho này chưa có layout nào. Bấm <b>Tạo layout</b> để thêm.</p>
      : (
        <div className="max-w-3xl border border-slate-200 rounded-lg">
          <Table className="min-w-full">
            <TableHeader>
              <TableRow>
                <TableHead className="text-[10px] font-medium text-slate-500 px-2 py-1.5 whitespace-nowrap">Kho</TableHead>
                <TableHead className="text-[10px] font-medium text-slate-500 px-2 py-1.5 whitespace-nowrap">Tên layout</TableHead>
                <TableHead className="text-[10px] font-medium text-slate-500 px-2 py-1.5 whitespace-nowrap text-right">Vị trí</TableHead>
                <TableHead className="text-[10px] font-medium text-slate-500 px-2 py-1.5 whitespace-nowrap text-right">Người</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {layouts.map(l => (
                <TableRow key={l.id} className="hover:bg-slate-50 cursor-pointer" onClick={() => setForm({ id: l.id })}>
                  <TableCell className="px-2 py-1.5 text-xs text-slate-600 whitespace-nowrap">{whById.get(l.warehouse_id) ?? whName ?? <span className="text-slate-300">—</span>}</TableCell>
                  <TableCell className="px-2 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5"><Layers className="h-3.5 w-3.5 text-sky-500 shrink-0" />{l.name}</span>
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-xs text-right tabular-nums whitespace-nowrap">{l.positions || <span className="text-slate-300">—</span>}</TableCell>
                  <TableCell className="px-2 py-1.5 text-xs text-right tabular-nums whitespace-nowrap">{l.people || <span className="text-slate-300">—</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {form && wh && (
        <LayoutFormDialog warehouseId={wh} warehouseName={whName} layoutId={form.id}
          onClose={() => setForm(null)}
          onSaved={() => setForm(null)}
          onDelete={form.id ? () => removeLayout(form.id!, layouts.find(l => l.id === form.id)?.name ?? '') : undefined} />
      )}
    </div>
  )
}

// Form layout (DÙNG CHUNG Tạo & Sửa): Tên + Ghi chú + (1) chọn chức danh → (2) gom skill (kèm cấp dưới) → số người.
// Tạo: create rồi setJts/setSkills theo id mới. Sửa: update name/note + setJts/setSkills.
function LayoutFormDialog({ warehouseId, warehouseName, layoutId, onClose, onSaved, onDelete }: {
  warehouseId: string; warehouseName: string; layoutId: string | null
  onClose: () => void; onSaved: () => void; onDelete?: () => void
}) {
  const isEdit = !!layoutId
  const { data: layout } = useLayout(layoutId ?? undefined)
  const { data: jobTitles = [] } = useJobTitles()
  const create = useCreateLayout()
  const update = useUpdateLayout()
  const setSkills = useSetLayoutSkills()
  const setJts = useSetLayoutJobTitles()
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [jts, setJtSel] = useState<string[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!layout) return
    const m: Record<string, number> = {}, n: Record<string, string> = {}
    for (const s of layout.skills) { m[s.skill_id] = s.required_count; if (s.note) n[s.skill_id] = s.note }
    setName(layout.name); setNote(layout.note ?? ''); setCounts(m); setNotes(n); setJtSel(layout.job_title_ids ?? [])
  }, [layout])

  // danh mục skill của các chức danh đã chọn (gồm cả skill kế thừa từ cấp dưới, gộp theo skill_id)
  const { data: catalog = [], isLoading: catalogLoading, isError: catalogErr } = useSkills({ job_title_ids: jts.join(','), with_descendants: true }, jts.length > 0)
  // danh mục vị trí chưa về mà bấm Lưu thì danh sách gửi đi rỗng = xoá sạch vị trí của layout
  const catalogReady = jts.length === 0 || (!catalogLoading && !catalogErr)

  async function submit() {
    if (!name.trim()) { setErr('Nhập tên layout'); return }
    setSaving(true); setErr(null)
    try {
      const catalogIds = new Set(catalog.map(s => s.id))
      const skills = Object.entries(counts).filter(([id, c]) => c > 0 && catalogIds.has(id))
        .map(([skill_id, required_count], i) => ({ skill_id, required_count, sort_order: i, note: notes[skill_id] || undefined }))
      let id = layoutId
      if (isEdit && id) await update.mutateAsync({ id, name: name.trim(), note: note || undefined })
      else { const l = await create.mutateAsync({ warehouse_id: warehouseId, name: name.trim(), note: note || undefined }); id = l.id }
      await setJts.mutateAsync({ layout_id: id!, job_title_ids: jts })
      await setSkills.mutateAsync({ layout_id: id!, skills })
      onSaved()
    } catch (e) { setErr(apiErrorMessage(e)) }
    finally { setSaving(false) }
  }

  return (
    <FormSheet
      open onClose={onClose}
      title={isEdit ? 'Sửa layout' : 'Tạo layout mới'}
      size="lg"
      footer={<>
        {isEdit && onDelete && <Button variant="outline" className="h-8 text-red-600" onClick={onDelete}><Trash2 className="h-3.5 w-3.5 mr-1" />Xóa</Button>}
        <Button variant="outline" className="h-8" onClick={onClose}>Hủy</Button>
        <Button className="h-8" onClick={submit} disabled={!name.trim() || saving || !catalogReady || (isEdit && !layout)}><Save className="h-3.5 w-3.5 mr-1" />{saving ? 'Đang lưu…' : (isEdit ? 'Lưu' : 'Tạo')}</Button>
      </>}
    >
        {isEdit && !layout ? <p className="text-xs text-slate-400 py-6 text-center">Đang tải…</p> : (
        <div className="space-y-3">
          {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{err}</div>}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-500">Kho</label>
              <div className="text-sm font-medium text-slate-700 mt-1">{warehouseName || '—'}</div>
            </div>
            <div>
              <label className="text-xs text-slate-500">Tên layout *</label>
              <Input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="VD: Ca ngày SX" className="h-8 text-sm mt-0.5" />
            </div>
          </div>
          <div>
            <label className="text-xs text-slate-500">Ghi chú</label>
            <Input value={note} onChange={e => setNote(e.target.value)} placeholder="Ghi chú layout (không bắt buộc)" className="h-8 text-sm mt-0.5" />
          </div>

          {/* Bước 1: chọn chức danh */}
          <div className="space-y-1">
            <p className="text-[11px] font-semibold text-slate-600">1. Chọn chức danh (gọi nhóm người cho layout)</p>
            <MultiSelectFilter label="Chức danh" width="w-64" searchable={false}
              options={jobTitles.map(j => ({ value: j.id, label: j.name }))}
              selected={jts} onChange={setJtSel} />
          </div>

          {/* Bước 2: bảng vị trí — số lượng — ghi chú */}
          <div className="space-y-1">
            <p className="text-[11px] font-semibold text-slate-600">2. Vị trí & số người mặc định (để trống = không dùng)</p>
            {jts.length === 0 ? <p className="text-xs text-slate-400">Chọn chức danh ở bước 1 để hiện danh mục vị trí.</p>
            : catalog.length === 0 ? <p className="text-xs text-slate-400">Chức danh đã chọn chưa có vị trí/skill nào.</p>
            : (
              <div className="border border-slate-200 rounded-lg overflow-auto bg-white max-h-[38vh]">
                <table className="w-full text-xs min-w-max">
                  <thead className="bg-slate-50 text-[10px] text-slate-500">
                    <tr>
                      <th className="text-left px-2 py-1.5 font-medium">Vị trí</th>
                      <th className="text-left px-2 py-1.5 font-medium">Chức danh</th>
                      <th className="text-left px-2 py-1.5 font-medium w-36">Số lượng</th>
                      <th className="text-left px-2 py-1.5 font-medium">Ghi chú</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {catalog.map(s => (
                      <tr key={s.id} className="hover:bg-slate-50/60">
                        <td className="px-2 py-1 text-slate-700">{s.name}{s.shift_tag && <span className="text-[10px] text-slate-400 ml-1">{shiftOf(s.shift_tag)}</span>}</td>
                        <td className="px-2 py-1 text-slate-500">{s.job_title ?? '—'}</td>
                        <td className="px-2 py-1"><QtyCell value={counts[s.id] ?? 0} onChange={v => setCounts(p => ({ ...p, [s.id]: v }))} /></td>
                        <td className="px-2 py-1"><Input value={notes[s.id] ?? ''} onChange={e => setNotes(p => ({ ...p, [s.id]: e.target.value }))} placeholder="—" className="h-6 text-xs" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

        </div>
        )}
    </FormSheet>
  )
}

