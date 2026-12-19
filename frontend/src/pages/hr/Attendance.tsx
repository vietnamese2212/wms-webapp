import { useState, useEffect, useMemo } from 'react'
import { exportErrorMessage } from '@/api/fetchAllPages'
import { toast } from '@/components/ui/use-toast'
import * as XLSX from 'xlsx'
import { saveWorkbook } from '@/utils/saveExcel'
import { sanitizeRows } from '@/utils/excelSafe'
import { Save, Trash2, ChevronLeft, ChevronRight, Plus, CheckCircle2, Clock, Flag, Download, Rows3, AlignJustify } from 'lucide-react'
import { format, startOfMonth, endOfMonth, startOfWeek, endOfWeek, addDays, addMonths, subMonths, isSameMonth } from 'date-fns'
import { vi } from 'date-fns/locale'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SavedViews } from '@/components/shared/SavedViews'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { PagerNav, ListFooter } from '@/components/shared/ListPager'
import {
  useDepartments, useJobTitles, useAttendanceMatrix, fetchAttendanceRowsAll,
  useAttendance, useUpsertAttendance, useDeleteAttendance, type AttendanceRow,
  useLeaves, useHolidayOverrides, useStandardWorkHours,
} from '@/api/hooks'
import { useScopedWarehouses } from '@/hooks/useUserScope'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { SelfKpiPanel } from '@/components/hr/SelfKpiPanel'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { formatDate, formatDateTime } from '@/utils/formatters'
import { apiErrorMessage } from '@/utils/apiError'
import { getHoliday } from '@/utils/vnHolidays'
import { LeaveSection, CreateLeaveDialog } from './LeaveManagement'
import { ATTENDANCE_KINDS, shiftOptions, shiftLabel, shiftShort, shiftCell } from '@/config/shifts'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'

// Ca làm việc: MỘT nguồn ở config/shifts.ts (mã · nhãn · thứ tự · màu) — xem ghi chú ở file đó
const KINDS = shiftOptions(ATTENDANCE_KINDS)
const kindLabel = shiftLabel
const kindVariant = (k: string): 'info' | 'success' | 'warning' | 'slate' =>
  k === 'LEAVE' ? 'slate' : k === 'HC' ? 'success' : 'info'
const TODAY = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const MONTH_START = () => { const d = TODAY(); return d.slice(0, 8) + '01' }

// `std` = giờ công chuẩn một ngày (Cài đặt WMS → Hệ thống). Mọi con số trên trang dùng CÙNG một giờ chuẩn: trước 16/12 ô tổng đọc cấu hình còn
// từng dòng đóng cứng 8 ⇒ đổi cấu hình là tổng không bằng các dòng cộng lại.
// tổng công 1 ngày (giờ): nghỉ phép = 0; còn lại = giờ chuẩn + OT − về sớm
const rowTotal = (r: { kind: string; ot_hours: number; early_leave_hours: number }, std: number) =>
  r.kind === 'LEAVE' ? 0 : Math.round((std + (r.ot_hours || 0) - (r.early_leave_hours || 0)) * 10) / 10
// đơn vị công = giờ ÷ giờ chuẩn (làm tròn 2 chữ số): một ngày đủ giờ luôn là 1 công
const toCong = (hours: number, std: number) => Math.round((hours / std) * 100) / 100
// liệt kê ngày YYYY-MM-DD trong [from, to]
function eachDate(from: string, to: string): string[] {
  const out: string[] = []
  let d = new Date(`${from}T00:00:00`)
  const end = new Date(`${to}T00:00:00`)
  while (d <= end) { out.push(format(d, 'yyyy-MM-dd')); d = addDays(d, 1) }
  return out
}

// màu ô lịch + nhãn ngắn theo loại công — lấy từ sổ ca dùng chung
const DOW = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']
const dowOf = (ds: string) => DOW[(new Date(`${ds}T00:00:00`).getDay() + 6) % 7]

export default function Attendance() {
  const user  = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const canSelf = can(perms, 'attendance', 'self_log')
  const canView = can(perms, 'attendance', 'view')
  const canReport = can(perms, 'attendance', 'report')
  const canLeave = can(perms, 'leave', 'view') || can(perms, 'leave', 'request')

  const canSheet = canView || canReport
  const [tab, setTab] = useState<'me' | 'leave' | 'team'>(canSelf ? 'me' : canLeave ? 'leave' : 'team')
  // Dải tab đã lọc theo quyền — key khớp PAGE_TABS['/hr/attendance'] (config/mobileSurface.ts)
  const permTabs = useMemo(() => [
    ...(canSelf  ? [{ key: 'me'    as const, label: 'Của tôi' }]   : []),
    ...(canLeave ? [{ key: 'leave' as const, label: 'Nghỉ phép' }] : []),
    ...(canSheet ? [{ key: 'team'  as const, label: 'Bảng công' }] : []),
  ], [canSelf, canLeave, canSheet])
  // Lớp thứ hai sau quyền: superadmin ẩn tab khỏi điện thoại (cờ mobile_surface, 21/09)
  const tabs = useMobileTabs('/hr/attendance', permTabs, tab, setTab)

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b border-slate-200 px-3 py-2.5 sm:rounded-t-xl flex items-center gap-3">
          <h1 className="text-base font-semibold text-slate-800">Chấm công</h1>
          <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-medium">
            {tabs.map((t, i) => (
              <button key={t.key} onClick={() => setTab(t.key)} className={`px-3 py-1.5 ${i > 0 ? 'border-l border-slate-200 ' : ''}${tab === t.key ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{t.label}</button>
            ))}
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-auto p-3">
          {tab === 'me' && canSelf ? <MySection />
            : tab === 'leave' && canLeave ? <LeaveSection />
            : canSheet ? <TeamSection perms={perms} />
            : <p className="text-sm text-slate-400 text-center py-16">Không có quyền.</p>}
        </div>
      </div>
    </div>
  )
}

// ─── Của tôi (lịch tháng để chấm công + bảng công theo khoảng ngày) ──────────
const MY_FROM_KEY = 'hr_my_att_from'

function MySection() {
  const user = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const canEditPast = can(perms, 'attendance', 'edit')
  const canRequestLeave = can(perms, 'leave', 'request')
  const stdHours = useStandardWorkHours()
  const upsert = useUpsertAttendance()
  const del = useDeleteAttendance()

  const [month, setMonth] = useState(() => new Date())
  const monthStart = startOfMonth(month)
  const monthEnd   = endOfMonth(month)
  const gridStart  = startOfWeek(monthStart, { weekStartsOn: 1 })
  const gridEnd    = endOfWeek(monthEnd, { weekStartsOn: 1 })
  const fromStr = format(monthStart, 'yyyy-MM-dd')
  const toStr   = format(monthEnd, 'yyyy-MM-dd')
  const days: Date[] = []
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) days.push(d)

  const { data: rows = [] } = useAttendance({ employee_id: user?.id, date_from: fromStr, date_to: toStr }, !!user?.id)
  const byDate = new Map(rows.map(r => [r.work_date, r]))

  // đơn xin nghỉ của bản thân trong tháng → map ngày -> trạng thái (ưu tiên APPROVED)
  const { data: myLeaves = [] } = useLeaves({ employee_id: user?.id, date_from: fromStr, date_to: toStr }, !!user?.id)
  const leaveByDate = useMemo(() => {
    const m = new Map<string, 'APPROVED' | 'PENDING'>()
    for (const l of myLeaves) {
      if (l.status === 'REJECTED') continue
      for (const d of eachDate(l.date_from, l.date_to)) {
        if (l.status === 'APPROVED' || m.get(d) !== 'APPROVED') m.set(d, l.status as 'APPROVED' | 'PENDING')
      }
    }
    return m
  }, [myLeaves])

  const holidayOverrides = useHolidayOverrides()   // lịch nghỉ lễ khai tay (tab Hệ thống)
  const today = TODAY()
  const [sel, setSel]     = useState<string | null>(null)
  const [kind, setKind]   = useState('CA1')
  const [ot, setOt]       = useState(0)
  const [early, setEarly] = useState(0)
  const [err, setErr]     = useState<string | null>(null)
  const [openLeave, setOpenLeave] = useState(false)

  // seed form khi chọn ngày
  useEffect(() => {
    if (!sel) return
    const e = byDate.get(sel)
    setKind(e?.kind ?? 'CA1'); setOt(e?.ot_hours ?? 0); setEarly(e?.early_leave_hours ?? 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel])

  const selEntry = sel ? byDate.get(sel) : undefined
  const selLeave = sel ? leaveByDate.get(sel) : undefined
  const selHoliday = sel ? getHoliday(sel, holidayOverrides) : null
  const isPast = !!sel && sel < today
  const approvedLeave = selLeave === 'APPROVED'                 // đã duyệt nghỉ → khỏi chấm công
  const locked = (isPast && !canEditPast) || approvedLeave
  const isLeave = kind === 'LEAVE'
  const totalCong = isLeave ? 0 : Math.round((stdHours + ot - early) * 10) / 10
  // Chỉ cho chọn "Nghỉ phép" khi ngày đó đã có đơn nghỉ (chờ/đã duyệt) hoặc bản ghi sẵn là LEAVE
  const canPickLeave = !!selLeave || selEntry?.kind === 'LEAVE'
  const kindOptions = canPickLeave ? KINDS : KINDS.filter(k => k.value !== 'LEAVE')

  function pickKind(k: string) { setKind(k); if (k === 'LEAVE') { setOt(0); setEarly(0) } }
  function pickOt(v: number) { setOt(v); if (v > 0) setEarly(0) }
  function pickEarly(v: number) { setEarly(v); if (v > 0) setOt(0) }

  async function save() {
    if (!sel || locked) return
    setErr(null)
    try { await upsert.mutateAsync({ employee_id: user?.id, warehouse_id: user?.warehouse_id, work_date: sel, kind, ot_hours: ot, early_leave_hours: early }) }
    catch (e) { setErr(apiErrorMessage(e)) }
  }
  async function remove() {
    if (!selEntry) return
    setErr(null)
    try { await del.mutateAsync(selEntry.id); setSel(null) } catch (e) { setErr(apiErrorMessage(e)) }
  }

  return (
    <div className="space-y-4">
      {/* Ôn đầu ca · Quy định · KPI của tôi — chỉ hiện khi kho bật module Quy định & KPI */}
      <SelfKpiPanel />
      {/* Khối 1: Lịch tháng + form chấm công */}
      <div className="flex flex-col lg:flex-row gap-4 max-w-4xl">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setMonth(m => subMonths(m, 1))}><ChevronLeft className="h-4 w-4" /></Button>
            <div className="text-sm font-semibold text-slate-700 w-28 sm:w-32 text-center">{format(month, 'MMMM yyyy', { locale: vi })}</div>
            <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setMonth(m => addMonths(m, 1))}><ChevronRight className="h-4 w-4" /></Button>
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setMonth(new Date()); setSel(today) }}>Hôm nay</Button>
            <div className="flex-1" />
            {canRequestLeave && (
              <ActionCluster className="shrink-0" items={[{
                key: 'leave-request', icon: Plus, label: 'Xin nghỉ phép', tip: 'Gửi đơn xin nghỉ phép cho chính mình',
                primary: true, variant: 'default',
                onClick: () => setOpenLeave(true),
              } satisfies ActionItem]} />
            )}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {DOW.map(d => <div key={d} className="text-center text-[10px] font-medium text-slate-400 py-1">{d}</div>)}
            {days.map(day => {
              const ds = format(day, 'yyyy-MM-dd')
              const e = byDate.get(ds)
              const lv = leaveByDate.get(ds)
              const inMonth = isSameMonth(day, month)
              const isToday = ds === today
              const isFuture = ds > today
              const isSel = ds === sel
              const cong = e ? toCong(rowTotal(e, stdHours), stdHours) : 0
              const hol = getHoliday(ds, holidayOverrides)
              return (
                <button key={ds} type="button" disabled={isFuture}
                  onClick={() => setSel(ds)}
                  className={`relative min-h-[58px] rounded-lg border p-1 text-left flex flex-col transition-colors
                    ${isSel ? 'border-sky-500 ring-1 ring-sky-400' : 'border-slate-200'}
                    ${!inMonth ? 'opacity-40' : ''} ${isFuture ? 'bg-slate-50 cursor-not-allowed' : 'hover:border-sky-300'}
                    ${e ? shiftCell(e.kind) : 'bg-white'}`}>
                  <div className="flex items-center justify-between gap-0.5">
                    <span className={`text-[11px] font-semibold leading-none ${hol ? 'text-red-600' : isToday ? 'text-sky-600' : ''}`}>{format(day, 'd')}</span>
                    <span className="flex items-center gap-0.5">
                      {hol && <Flag className="h-2.5 w-2.5 text-red-500" aria-label={hol} />}
                      {lv === 'APPROVED' && <CheckCircle2 className="h-3 w-3 text-slate-500" aria-label="Đã duyệt nghỉ" />}
                      {lv === 'PENDING' && <Clock className="h-3 w-3 text-amber-500" aria-label="Chờ duyệt nghỉ" />}
                    </span>
                  </div>
                  {e && (
                    <div className="mt-auto flex items-end justify-between gap-0.5 leading-none">
                      <span className="text-[10px] font-medium">{shiftShort(e.kind)}{(e.ot_hours > 0 || e.early_leave_hours > 0) && <span className="text-[8px] text-slate-500 ml-0.5">{e.ot_hours > 0 ? `+${e.ot_hours}` : `−${e.early_leave_hours}`}</span>}</span>
                      {e.kind !== 'LEAVE' && <span className="text-xs font-bold tabular-nums">{cong}</span>}
                    </div>
                  )}
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap gap-2 mt-2 items-center">
            {KINDS.map(k => <span key={k.value} className={`text-[10px] px-1.5 py-0.5 rounded ${shiftCell(k.value)}`}>{k.label}</span>)}
            <span className="text-[10px] text-slate-500 flex items-center gap-0.5"><CheckCircle2 className="h-3 w-3 text-slate-500" /> Nghỉ đã duyệt</span>
            <span className="text-[10px] text-slate-500 flex items-center gap-0.5"><Clock className="h-3 w-3 text-amber-500" /> Chờ duyệt</span>
          </div>
        </div>

        {/* Form ngày đã chọn */}
        <div className="lg:w-64 shrink-0">
          {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
          {!sel ? (
            <div className="border border-dashed border-slate-200 rounded-lg p-4 text-center text-xs text-slate-400">Chọn 1 ngày trên lịch để chấm công</div>
          ) : (
            <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/50 space-y-2.5">
              <p className="text-sm font-medium text-slate-700">{formatDate(sel)} <span className="text-[11px] text-slate-400">({dowOf(sel)})</span>{isPast && <span className="text-[10px] text-slate-400 ml-1">(ngày đã qua)</span>}</p>
              {selHoliday && <div className="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5 flex items-center gap-1.5"><Flag className="h-3.5 w-3.5 shrink-0" /> {selHoliday}</div>}
              {approvedLeave ? (
                <div className="text-[11px] text-slate-700 bg-slate-100 border border-slate-200 rounded px-2 py-1.5 flex items-start gap-1.5"><CheckCircle2 className="h-3.5 w-3.5 mt-0.5 text-slate-500 shrink-0" /> Đơn nghỉ phép đã được duyệt — ngày này tự tính là Nghỉ phép, không cần chấm công.</div>
              ) : (
                <>
                  {selLeave === 'PENDING' && <div className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5 flex items-start gap-1.5"><Clock className="h-3.5 w-3.5 mt-0.5 shrink-0" /> Đơn nghỉ đang chờ duyệt — bạn vẫn có thể chấm công cho tới khi được duyệt.</div>}
                  {locked && <div className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">Ngày đã qua — cần quyền "Sửa công" mới chỉnh được.</div>}
                  <div className="space-y-1">
                    <label className="text-xs text-slate-600">Loại công</label>
                    <SingleSelect
                      value={kind}
                      disabled={locked}
                      searchable={false}
                      onChange={pickKind}
                      options={kindOptions.map(o => ({ value: o.value, label: o.label }))}
                    />
                    {!canPickLeave && <p className="text-[10px] text-slate-400 mt-0.5">Muốn chấm Nghỉ phép? Hãy gửi đơn xin nghỉ trước.</p>}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div><label className="text-[11px] text-slate-500">Giờ OT</label>
                      <Input type="number" min={0} step={0.5} value={ot || ''} disabled={locked || isLeave || early > 0}
                        onChange={e => pickOt(Number(e.target.value) || 0)} className="h-8 text-sm disabled:bg-slate-100" /></div>
                    <div><label className="text-[11px] text-slate-500">Giờ về sớm</label>
                      <Input type="number" min={0} step={0.5} value={early || ''} disabled={locked || isLeave || ot > 0}
                        onChange={e => pickEarly(Number(e.target.value) || 0)} className="h-8 text-sm disabled:bg-slate-100" /></div>
                  </div>
                  <div className="text-xs text-slate-600">Tổng công: <b className="text-slate-800">{toCong(totalCong, stdHours)} công</b> <span className="text-[10px] text-slate-400">({totalCong}h{!isLeave && ot > 0 ? ` · OT ${ot}` : ''}{!isLeave && early > 0 ? ` · về sớm ${early}` : ''})</span></div>
                  <div className="flex gap-2 pt-1">
                    <Button onClick={save} disabled={upsert.isPending || locked} className="h-8 flex-1"><Save className="h-4 w-4 mr-1" />{selEntry ? 'Cập nhật' : 'Lưu'}</Button>
                    {selEntry && <Button variant="outline" onClick={remove} disabled={del.isPending || locked} className="h-8 text-red-600"><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Khối 2: Bảng công của tôi theo khoảng ngày (độc lập với lịch) */}
      <MyRangeSheet employeeId={user?.id} />

      {openLeave && <CreateLeaveDialog wh={user?.warehouse_id ?? ''} dept="" fixedEmployeeId={user?.id} onClose={() => setOpenLeave(false)} />}
    </div>
  )
}

// Bảng công của bản thân theo khoảng ngày tùy chọn (chu kỳ công không tròn tháng)
function MyRangeSheet({ employeeId }: { employeeId?: string }) {
  const stdHours = useStandardWorkHours()   // giờ công chuẩn — cấu hình ở tab Hệ thống, cùng nguồn với BE
  const from = useWmsFilterStore(s => s.attendanceMy.from)
  const setFrom = (v: string) => useWmsFilterStore.getState().setAttendanceMy({ from: v })
  const [to, setTo]     = useState<string>(TODAY())

  const { data: rows = [], isLoading } = useAttendance(
    { employee_id: employeeId, date_from: from, date_to: to }, !!employeeId,
  )
  const sorted = [...rows].sort((a, b) => a.work_date.localeCompare(b.work_date))
  const sum = useMemo(() => {
    let workDays = 0, ot = 0, early = 0, leave = 0
    for (const r of rows) {
      if (r.kind === 'LEAVE') { leave++; continue }
      workDays++; ot += r.ot_hours || 0; early += r.early_leave_hours || 0
    }
    const hours = workDays * stdHours + ot - early
    return { workDays, ot, early, leave, cong: toCong(hours, stdHours) }
  }, [rows, stdHours])

  return (
    <div className="border-t border-slate-200 pt-3 space-y-2 max-w-4xl">
      <div className="flex flex-wrap items-end gap-2">
        <h2 className="text-base font-medium text-slate-700 mr-2">Bảng công của tôi</h2>
        <div>
          <label className="text-[11px] text-slate-500 block">Từ ngày</label>
          <Input type="date" value={from} onChange={e => setFrom(e.target.value)} className="h-7 text-xs w-36" />
        </div>
        <div>
          <label className="text-[11px] text-slate-500 block">Tới ngày</label>
          <Input type="date" value={to} onChange={e => setTo(e.target.value)} className="h-7 text-xs w-36" />
        </div>
      </div>
      <SummaryBand className="rounded-lg" tiles={[
        { label: 'Tổng công', value: sum.cong, accent: true },
        { label: 'Ngày công', value: sum.workDays },
        { label: 'Giờ OT', value: sum.ot || '—' },
        { label: 'Giờ về sớm', value: sum.early || '—' },
        { label: 'Nghỉ phép', value: sum.leave || '—' },
      ]} />
      {isLoading ? <p className="text-xs text-slate-400 py-6 text-center">Đang tải…</p>
        : <AttTable rows={sorted} showName={false} />}
    </div>
  )
}

// ─── Bảng công chung (ma trận người × ngày + raw data) ───────────────────────
type QuizCell = { done: boolean; asked: number; correct: number; at: string | null }
// quiz: null = người này không thuộc diện ôn (kho chưa bật / không có câu) → không vẽ gì (hr_rules.md C9)
type MatrixRow = { id: string; name: string; code: string; job: string | null; byDate: Map<string, AttendanceRow>; left: boolean; hours: number; missingDays: string[]; quiz: Map<string, QuizCell> | null }

function TeamSection({ perms }: { perms: ModulePermissions | null }) {
  const canEdit = can(perms, 'attendance', 'edit')
  const stdHours = useStandardWorkHours()   // giờ công chuẩn — cấu hình ở tab Hệ thống, cùng nguồn với BE
  const { data: warehouses = [] } = useScopedWarehouses(true)
  const { data: departments = [] } = useDepartments()
  const { data: jobTitles = [] } = useJobTitles()
  const del = useDeleteAttendance()
  const today = TODAY()

  // Filter trong store (persist theo user qua scopedPersist)
  const f = useWmsFilterStore(s => s.attendanceTeam)
  const setAtt = useWmsFilterStore(s => s.setAttendanceTeam)
  const { view, warehouseId: wh, deptId: dept, jt, q, status, from, to } = f
  const [dense, setDense] = useState(() => localStorage.getItem('attendance_density') === '1')
  const toggleDense = () => setDense(d => { localStorage.setItem('attendance_density', d ? '0' : '1'); return !d })

  const holidayOverrides = useHolidayOverrides()
  const dates = useMemo(() => eachDate(from, to), [from, to])
  // ngày cần chấm công = trong khoảng, đã qua (≤ hôm nay), không phải Chủ nhật, không phải ngày lễ
  const isWorkDay = (ds: string) => ds <= today && dowOf(ds) !== 'CN' && !getHoliday(ds, holidayOverrides)

  // TRANG = NGƯỜI. Đo thật 28/07: trả cả bảng thì 3.000 NV × 28 ngày = 82.914 dòng = 44MB /
  // 18,9s ⇒ vượt trần 4,5MB response của Vercel từ khoảng ~290 NV. Nay chỉ tải công của người
  // trên trang; các ô tổng + "Lượt thiếu" do server đếm trên TOÀN BỘ roster.
  // Danh sách ngày CẦN chấm gửi xuống server (FE giữ bảng lễ VN + luật bỏ CN + chỉ ngày đã qua).
  const workDatesParam = useMemo(() => dates.filter(isWorkDay).join(','),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dates.join(','), today])
  const matrixFilter = {
    warehouse_id: wh || undefined, department_id: dept || undefined,
    job_title: jt || undefined, search: q.trim() || undefined,
    date_from: from, date_to: to, work_dates: workDatesParam, status,
  }
  const { data: mx, isLoading } = useAttendanceMatrix({ ...matrixFilter, page: f.page, page_size: f.pageSize })
  const rows = mx?.rows ?? []
  const rosterTotal = mx?.total ?? 0
  const rosterPages = Math.max(1, Math.ceil(rosterTotal / f.pageSize))
  // Server đã lọc theo chức danh + tìm kiếm → KHÔNG lọc lại (lọc lần hai chỉ mất dòng)
  const filtered = rows

  // Ma trận của TRANG hiện tại: roster do server trả (đã lọc + sắp theo tên), ô lấy từ công của trang
  const recByKey = useMemo(() => {
    const m = new Map<string, AttendanceRow>()
    for (const r of rows) m.set(`${r.employee_id}|${r.work_date}`, r)
    return m
  }, [rows])
  // Ôn đầu ca theo người × ngày — chỉ nhắc, không chặn (hr_rules.md C2)
  const quizByEmp = useMemo(() => {
    const applicable = new Set(mx?.quiz?.applicable ?? [])
    const m = new Map<string, Map<string, QuizCell>>()
    for (const id of applicable) m.set(id, new Map())
    for (const d of mx?.quiz?.days ?? []) {
      const x = m.get(d.employee_id) ?? new Map<string, QuizCell>()
      x.set(d.work_date, { done: !!d.completed_at, asked: d.asked, correct: d.correct, at: d.completed_at })
      m.set(d.employee_id, x)
    }
    return m
  }, [mx?.quiz])
  const matrixEmps = useMemo<MatrixRow[]>(() => (mx?.employees ?? []).map(e => {
    const byDate = new Map<string, AttendanceRow>()
    let hours = 0
    for (const d of dates) {
      const r = recByKey.get(`${e.id}|${d}`)
      if (r) { byDate.set(d, r); hours += rowTotal(r, stdHours) }
    }
    const missingDays = e.left ? [] : dates.filter(d => isWorkDay(d) && !byDate.has(d))   // đã nghỉ việc: không tính thiếu công
    return { id: e.id, left: !!e.left, name: e.name, code: e.code, job: e.job, byDate, hours, missingDays, quiz: quizByEmp.get(e.id) ?? null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [mx?.employees, dates.join(','), recByKey, today, stdHours, quizByEmp])

  // MỌI ô tổng đếm trên TOÀN BỘ bộ lọc (server), không phải trang đang xem
  const totalMissing = mx?.missing_total ?? 0
  const sum = {
    workDays: mx?.work_days ?? 0,
    ot:       mx?.ot ?? 0,
    early:    mx?.early ?? 0,
    leave:    mx?.leave_days ?? 0,
    cong:     toCong((mx?.work_days ?? 0) * stdHours + (mx?.ot ?? 0) - (mx?.early ?? 0), stdHours),
  }

  const defs: FilterDef[] = [
    { key: 'warehouse', label: 'Kho', type: 'single', value: wh, onChange: v => setAtt({ warehouseId: v, page: 1 }), allLabel: 'Tất cả kho',
      options: (warehouses as { id: string; name: string }[]).map(w => ({ value: w.id, label: w.name })) },
    { key: 'dept', label: 'Phòng ban', type: 'single', value: dept, onChange: v => setAtt({ deptId: v, page: 1 }), allLabel: 'Tất cả phòng',
      options: (departments as { id: string; name: string }[]).map(d => ({ value: d.id, label: d.name })) },
    { key: 'jt', label: 'Chức danh', type: 'single', value: jt, onChange: v => setAtt({ jt: v, page: 1 }), allLabel: 'Tất cả chức danh',
      options: jobTitles.map(j => ({ value: j.name, label: j.name })) },
    ...(view === 'matrix' ? [{ key: 'status', label: 'Tình trạng', type: 'single' as const,
      value: status === 'all' ? '' : status, onChange: (v: string) => setAtt({ status: (v || 'all') as 'all' | 'done' | 'missing', page: 1 }),
      allLabel: 'Tất cả tình trạng',
      options: [{ value: 'done', label: 'Đã chấm đủ' }, { value: 'missing', label: 'Còn thiếu' }] }] : []),
    { key: 'range', label: 'Khoảng ngày', type: 'daterange', from, to, onChange: (ff, tt) => setAtt({ from: ff, to: tt, page: 1 }) },
  ]
  const viewSnapshot = { warehouseId: wh, deptId: dept, jt, q, status, from, to }
  const savedViews = useSavedViewsStore(s => s.views['attendance'] ?? [])
  const activeViewId = savedViews.find(v => JSON.stringify(v.filters) === JSON.stringify(viewSnapshot))?.id ?? null

  // Xuất = dòng công của MỌI nhân viên trong bộ lọc (duyệt hết trang người) — trước 20/11 chỉ người của trang đang xem.
  // Xoá công là dữ liệu tính lương: hỏi lại, và báo khi máy chủ từ chối (trước đây bấm thùng rác là xoá ngay, lỗi thì im)
  async function removeRow(r: AttendanceRow) {
    if (await confirmDialog({ title: `Xoá công ngày ${formatDate(r.work_date)} của ${r.employee?.name ?? ''}?`, danger: true }) === null) return
    try { await del.mutateAsync(r.id) }
    catch (e) { toast({ variant: 'destructive', title: 'Không xoá được dòng công', description: apiErrorMessage(e) }) }
  }
  const [exporting, setExporting] = useState(false)
  async function exportExcel() {
    setExporting(true)
    try { await doExport() }
    catch (e) { toast({ variant: 'destructive', title: 'Không xuất được bảng công', description: exportErrorMessage(e) }) }
    finally { setExporting(false) }
  }
  async function doExport() {
    const all = await fetchAttendanceRowsAll(matrixFilter)
    if (!all.length) { toast({ title: 'Không có dòng chấm công nào trong khoảng lọc để xuất' }); return }
    const sheet = all.map((r: AttendanceRow) => ({
      'Ngày': formatDate(r.work_date), 'Nhân viên': r.employee?.name ?? '', 'Mã NV': r.employee?.employee_code ?? '',
      'Chức danh': r.employee?.job_title ?? '', 'Loại': shiftShort(r.kind),
      'OT (giờ)': r.ot_hours || '', 'Về sớm (giờ)': r.early_leave_hours || '',
    }))
    const ws = XLSX.utils.json_to_sheet(sanitizeRows(sheet))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Bảng công')
    saveWorkbook(wb, `bang_cong_${from}_${to}.xlsx`)
  }

  return (
    <div className="flex flex-col h-full min-h-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <div className="flex rounded-md border border-slate-200 overflow-hidden text-xs font-medium">
          <button onClick={() => setAtt({ view: 'matrix' })} className={`px-2.5 py-1 ${view === 'matrix' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>Ma trận</button>
          <button onClick={() => setAtt({ view: 'raw' })} className={`px-2.5 py-1 border-l border-slate-200 ${view === 'raw' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>Raw data</button>
        </div>
        <Input value={q} onChange={e => setAtt({ q: e.target.value, page: 1 })} placeholder="Tìm tên / mã NV…" className="h-7 text-xs w-44" />
        <div className="flex-1" />
        {/* Mobile: SavedViews + action GOM 1 hàng (PDA); desktop sm:contents → như cũ */}
        <div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">
        <SavedViews module="attendance" currentFilters={viewSnapshot} activeId={activeViewId}
          onApply={(fl) => setAtt(fl as Partial<typeof f>)} />
        <button type="button" onClick={toggleDense}
          className="hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 shrink-0"
          title={dense ? 'Đang: dày · bấm để thóang' : 'Đang: thóang · bấm để dày'}>
          {dense ? <AlignJustify className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
        </button>
        <ActionCluster className="shrink-0" mobileInline items={[
          // Xuất bảng công = dữ liệu nhân sự → dùng quyền attendance.report (đã có sẵn, đúng nghĩa "báo cáo"),
          // KHÔNG để ai xem được là xuất được (attendance.self_log có ở 10/19 chức danh).
          ...(can(perms, 'attendance', 'report') ? [{
            key: 'export', icon: Download, label: exporting ? 'Đang xuất…' : 'Xuất Excel',
            // Nút bật/tắt theo SỐ DÒNG CÔNG, còn màn hình đếm theo SỐ NGƯỜI: khoảng ngày chưa ai
            // chấm thì lưới vẫn hiện đủ người + "Lượt thiếu", mà nút lại mờ. Nói thẳng lý do thay
            // vì để người dùng đoán (đo 06/09: 40 người trên màn, nút mờ, tooltip không giải thích).
            tip: filtered.length
              ? `Xuất Excel dòng chấm công của cả ${rosterTotal.toLocaleString('vi-VN')} nhân viên trong bộ lọc — mọi trang (dữ liệu thô, mỗi dòng = 1 người × 1 ngày)`
              : 'Chưa có dòng chấm công nào trong khoảng lọc — không có gì để xuất. Lưới đang hiện danh sách người và lượt thiếu, nhưng file xuất chỉ gồm ngày đã chấm.',
            mobileHidden: true, // xuất báo cáo chỉ dùng trên PC
            disabled: !filtered.length || exporting, busy: exporting,
            onClick: () => void exportExcel(),
          } satisfies ActionItem] : []),
        ]} />
        <FilterSheetButton defs={defs} className="sm:hidden" />
        </div>
        <div className="hidden sm:block"><FilterBar defs={defs} /></div>
      </div>

      <SummaryBand className="rounded-lg shrink-0" tiles={[
        { label: 'Số người', value: rosterTotal },
        { label: 'Tổng công', value: sum.cong, accent: true },
        { label: 'Ngày công', value: sum.workDays },
        { label: 'Giờ OT', value: sum.ot || '—' },
        { label: 'Giờ về sớm', value: sum.early || '—' },
        { label: 'Nghỉ phép', value: sum.leave || '—' },
        { label: 'Lượt thiếu', value: totalMissing || '—', accent: totalMissing > 0 },
      ]} />

      {isLoading ? <p className="text-xs text-slate-400 py-8 text-center">Đang tải…</p>
        : view === 'matrix'
          ? <MatrixTable emps={matrixEmps} dates={dates} isWorkDay={isWorkDay} dense={dense} std={stdHours} />
          : <AttTable rows={filtered} onDelete={canEdit ? (r => void removeRow(r)) : undefined} showName dense={dense} />}

      {/* Phân trang theo NGƯỜI — chuẩn dùng chung mọi list page */}
      <div className="shrink-0">
        <PagerNav page={f.page} totalPages={rosterPages} onPage={p => setAtt({ page: p })} />
        <ListFooter page={f.page} pageSize={f.pageSize} total={rosterTotal} unit="nhân viên"
          onPageSize={n => setAtt({ pageSize: n, page: 1 })}
          right={view === 'raw' ? `${filtered.length.toLocaleString('vi-VN')} dòng công trên trang` : undefined} />
      </div>
    </div>
  )
}

// Ma trận: dòng = người (roster), cột = từng ngày; ô có ca = đã chấm, ô trống ngày làm việc = chưa chấm (đỏ)
function MatrixTable({ emps, dates, isWorkDay, dense, std }: { emps: MatrixRow[]; dates: string[]; isWorkDay: (ds: string) => boolean; dense: boolean; std: number }) {
  const pad = dense ? 'py-0.5' : 'py-1'
  return (
    <div className="flex-1 min-h-0 overflow-auto border border-slate-200 rounded-lg">
      <table className="text-xs min-w-max border-collapse">
        <thead className="bg-slate-50 text-[10px] text-slate-500">
          <tr>
            <th className="text-left px-2 py-1.5 font-medium sticky left-0 top-0 z-30 bg-slate-50 border-r border-slate-200 min-w-[120px]">Nhân viên</th>
            <th className="text-left px-2 py-1.5 font-medium sticky top-0 z-10 bg-slate-50 border-r border-slate-100 min-w-[70px]">Mã NV</th>
            <th className="text-left px-2 py-1.5 font-medium sticky top-0 z-10 bg-slate-50 border-r border-slate-200 min-w-[100px]">Chức danh</th>
            {dates.map(d => (
              <th key={d} className="px-1 py-1 font-medium text-center sticky top-0 z-10 bg-slate-50 border-r border-slate-100 min-w-[42px]">
                <div className="text-[10px] text-slate-400">{dowOf(d)}</div>
                <div className="tabular-nums">{format(new Date(`${d}T00:00:00`), 'dd/MM')}</div>
              </th>
            ))}
            <th className="text-right px-2 py-1.5 font-medium sticky top-0 z-10 bg-slate-50 border-l border-slate-200 min-w-[44px]">Thiếu</th>
            <th className="text-right px-2 py-1.5 font-medium sticky right-0 top-0 z-30 bg-slate-50 border-l border-slate-200">Tổng công</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {emps.length === 0 ? (
            <TableEmptyRow colSpan={dates.length + 5}>Không có nhân viên phù hợp</TableEmptyRow>
          ) : emps.map(g => (
            <tr key={g.id} className="hover:bg-slate-50/60">
              <td className={`px-2 ${pad} sticky left-0 z-10 bg-white border-r border-slate-200 font-medium text-slate-700 whitespace-nowrap max-w-[160px] truncate`} title={g.left ? `${g.name} — đã nghỉ việc / tạm dừng` : g.name}>{g.name}{g.left && <span className="ml-1 text-[10px] font-normal text-slate-400">(đã nghỉ)</span>}</td>
              <td className={`px-2 ${pad} font-mono text-slate-500 border-r border-slate-100 whitespace-nowrap`}>{g.code}</td>
              <td className={`px-2 ${pad} text-slate-600 border-r border-slate-200 whitespace-nowrap max-w-[140px] truncate`} title={g.job ?? ''}>{g.job ?? '—'}</td>
              {dates.map(d => {
                const e = g.byDate.get(d)
                if (e) {
                  const qz = g.quiz && e.kind !== 'LEAVE' ? (g.quiz.get(d) ?? { done: false, asked: 0, correct: 0, at: null }) : null
                  return (
                    <td key={d} className={`px-1 ${pad} text-center border-r border-slate-100 ${shiftCell(e.kind)}`}
                      title={qz ? (qz.done ? `Đã ôn quy định: đúng ${qz.correct}/${qz.asked}${qz.at ? ` lúc ${formatDateTime(qz.at)}` : ''}` : 'Chưa ôn quy định đầu ca') : undefined}>
                      <div className="leading-none">
                        <div className="text-[10px] font-medium">{shiftShort(e.kind)}{qz && <span className={`ml-0.5 text-[9px] font-bold ${qz.done ? 'text-blue-600' : 'text-amber-600'}`}>{qz.done ? '✓' : '!'}</span>}</div>
                        {(e.ot_hours > 0 || e.early_leave_hours > 0) && <div className="text-[8px] text-slate-500">{e.ot_hours > 0 ? `+${e.ot_hours}` : `−${e.early_leave_hours}`}</div>}
                      </div>
                    </td>
                  )
                }
                const missing = !g.left && isWorkDay(d)
                return (
                  <td key={d} className={`px-1 ${pad} text-center border-r border-slate-100 ${missing ? 'bg-red-50' : ''}`} title={missing ? 'Chưa chấm công' : ''}>
                    <span className={missing ? 'text-red-400' : 'text-slate-300'}>{missing ? '–' : '·'}</span>
                  </td>
                )
              })}
              <td className={`px-2 ${pad} text-right border-l border-slate-200 tabular-nums font-semibold ${g.missingDays.length ? 'text-red-600' : 'text-slate-400'}`}>{g.missingDays.length || '—'}</td>
              <td className={`px-2 ${pad} text-right sticky right-0 z-10 bg-white border-l border-slate-200 font-semibold text-slate-700 tabular-nums`}>{toCong(g.hours, std)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function AttTable({ rows, onDelete, showName, dense }: { rows: AttendanceRow[]; onDelete?: (r: AttendanceRow) => void; showName: boolean; dense?: boolean }) {
  const std = useStandardWorkHours()
  const pad = dense ? 'py-1' : 'py-1.5'
  return (
    <div className="flex-1 min-h-0 overflow-auto border border-slate-200 rounded-lg">
      <table className="w-full text-xs min-w-max [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
        <thead className="bg-slate-50 text-[10px] text-slate-500">
          <tr>
            {showName && <th className="text-left px-2 py-2 font-medium sticky left-0 top-0 z-30 bg-slate-50">Nhân viên</th>}
            {showName && <th className="text-left px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Mã NV</th>}
            {showName && <th className="text-left px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Chức danh</th>}
            <th className="text-left px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Ngày</th>
            <th className="text-left px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Thứ</th>
            <th className="text-left px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Loại</th>
            <th className="text-right px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Giờ OT</th>
            <th className="text-right px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Về sớm</th>
            <th className="text-right px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Tổng giờ</th>
            <th className="text-right px-2 py-2 font-medium sticky top-0 z-10 bg-slate-50">Tổng công</th>
            {onDelete && <th className="px-2 py-2 sticky top-0 z-10 bg-slate-50"></th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.length === 0 ? (
            <TableEmptyRow colSpan={showName ? 11 : 8}>Chưa có dữ liệu</TableEmptyRow>
          ) : rows.map(r => (
            <tr key={r.id} className="hover:bg-slate-50/60">
              {showName && <td className={`px-2 ${pad} font-medium text-slate-700 sticky left-0 z-10 bg-white max-w-[160px] truncate`} title={r.employee?.name ?? ''}>{r.employee?.name ?? '—'}</td>}
              {showName && <td className={`px-2 ${pad} font-mono text-slate-500`}>{r.employee?.employee_code ?? '—'}</td>}
              {showName && <td className={`px-2 ${pad} text-slate-600 max-w-[140px] truncate`} title={r.employee?.job_title ?? ''}>{r.employee?.job_title ?? '—'}</td>}
              <td className={`px-2 ${pad} tabular-nums`}>{formatDate(r.work_date)}</td>
              <td className={`px-2 ${pad} text-slate-500`}>{dowOf(r.work_date)}</td>
              <td className={`px-2 ${pad}`}><Badge variant={kindVariant(r.kind)}>{kindLabel(r.kind)}</Badge></td>
              <td className={`px-2 ${pad} text-right tabular-nums`}>{r.ot_hours > 0 ? r.ot_hours : '—'}</td>
              <td className={`px-2 ${pad} text-right tabular-nums`}>{r.early_leave_hours > 0 ? r.early_leave_hours : '—'}</td>
              <td className={`px-2 ${pad} text-right tabular-nums text-slate-500`}>{rowTotal(r, std)}h</td>
              <td className={`px-2 ${pad} text-right tabular-nums font-semibold text-slate-700`}>{toCong(rowTotal(r, std), std)}</td>
              {onDelete && <td className={`px-2 ${pad} text-right`}><button onClick={() => onDelete(r)} className="text-slate-400 hover:text-red-600 hover:bg-red-50 rounded p-1"><Trash2 className="h-3.5 w-3.5" /></button></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
