// KPI nhân viên (19/12/2026) — thay file Excel chấm KPI. Luật: docs/modules/staff_kpi.md.
// Khung cố định trong code; mọi con số (mức lỗi, trọng số, điểm nhóm, thưởng, mốc xếp loại, trừ kỳ) nằm ở tab Cấu hình.
import { useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { CheckCheck, Download, Lock, Unlock, Plus, Target, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { FormSheet } from '@/components/shared/FormSheet'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import { InfoTip } from '@/components/shared/InfoTip'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { useAuthStore } from '@/stores/authStore'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { can, isAdmin, type ModulePermissions } from '@/config/permissions'
import { formatDate, formatDateTime } from '@/utils/formatters'
import { TODAY } from '@/utils/kpiPeriods'
import { apiErrorMessage } from '@/utils/apiError'
import { sanitizeRows } from '@/utils/excelSafe'
import { saveWorkbook } from '@/utils/saveExcel'
import { toast } from '@/components/ui/use-toast'
import {
  useKpiConfig, useKpiMonth, useKpiPeriod, useKpiEvents, useKpiMutations, fetchSuggestion,
  type KpiConfig, type MonthRow, type MonthView, type KpiEvent, type Ruleset, type Suggestion,
} from '@/api/staffKpi'
import { QUIZ_REASON, fmtPct, fmtPts, gradeTone, levelName, eventStatusLabel, eventStatusTone } from '@/components/hr/kpiFormat'
import { KpiConfigTab } from '@/components/hr/KpiConfigTab'

type Tab = 'score' | 'events' | 'rank' | 'config'
const MONTHS = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1).padStart(2, '0'), label: `Tháng ${i + 1}` }))
const BONUS_REASON: Record<string, string> = { ok: '', none: '', violation: 'mất vì có lỗi', team: 'mất vì nhóm không đạt', commend: 'không cộng cùng khen' }

export default function StaffKpi() {
  const user = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const admin = isAdmin(user)
  const c = (a: string) => admin || can(perms, 'staff_kpi', a)
  const canView = c('view'), canConfig = c('configure')
  const permTabs = useMemo(() => [
    ...(canView ? [{ key: 'score' as const, label: 'Bảng điểm' }, { key: 'events' as const, label: 'Sổ sự việc' }, { key: 'rank' as const, label: 'Xếp hạng' }] : []),
    ...(canConfig ? [{ key: 'config' as const, label: 'Cấu hình' }] : []),
  ], [canView, canConfig])
  const [tab, setTab] = useState<Tab>(canView ? 'score' : 'config')
  const tabs = useMobileTabs('/hr/kpi', permTabs, tab, setTab)

  const cfg = useKpiConfig()
  const enabledWh = (cfg.data?.warehouses ?? []).filter(w => w.kpi_enabled)
  const globalWh = useGlobalScopeStore(s => s.warehouseId)
  const [whPick, setWhPick] = useState('')
  const wh = whPick || (enabledWh.some(w => w.id === globalWh) ? globalWh : enabledWh[0]?.id ?? '')
  const today = TODAY()
  const [year, setYear] = useState(today.slice(0, 4))
  const [mm, setMm] = useState(today.slice(5, 7))
  const month = `${year}-${mm}`
  const years = useMemo(() => { const y = Number(today.slice(0, 4)); const out: string[] = []; for (let i = 2026; i <= y + 1; i++) out.push(String(i)); return out }, [today])

  const needsWh = tab !== 'config'
  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b border-slate-200 px-3 py-2 sm:rounded-t-xl flex items-center gap-x-3 gap-y-2 flex-wrap xl:flex-nowrap">
          <h1 className="text-base font-semibold text-slate-800 whitespace-nowrap hidden sm:inline">KPI nhân viên</h1>
          <div className="flex rounded-lg border border-slate-200 overflow-x-auto text-xs font-medium max-w-full">
            {tabs.map((t, i) => (
              <button key={t.key} onClick={() => setTab(t.key)} className={`px-3 min-h-10 sm:min-h-8 whitespace-nowrap ${i > 0 ? 'border-l border-slate-200 ' : ''}${tab === t.key ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{t.label}</button>
            ))}
          </div>
          {needsWh && (
            <div className="flex items-center gap-1.5 w-full sm:w-auto min-w-0">
              <div className="flex-1 min-w-0 sm:flex-none sm:w-44"><SingleSelect value={wh} onChange={setWhPick} placeholder="Chọn kho" options={enabledWh.map(w => ({ value: w.id, label: w.name }))} /></div>
              {tab !== 'rank' && <div className="w-[104px] shrink-0"><SingleSelect searchable={false} value={mm} onChange={setMm} options={MONTHS} /></div>}
              <div className="w-[88px] shrink-0"><SingleSelect searchable={false} value={year} onChange={setYear} options={years.map(y => ({ value: y, label: y }))} /></div>
            </div>
          )}
        </div>
        {cfg.error && <div className="m-3 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{apiErrorMessage(cfg.error)}</div>}
        {needsWh && cfg.data && !enabledWh.length ? (
          <p className="text-sm text-slate-500 text-center py-16 px-4">Chưa kho nào bật KPI nhân viên.{canConfig ? ' Bật ở tab Cấu hình.' : ''}</p>
        ) : tab === 'score' && wh ? <ScoreTab wh={wh} month={month} cfg={cfg.data} c={c} />
          : tab === 'events' && wh ? <EventsTab wh={wh} month={month} c={c} />
          : tab === 'rank' && wh ? <RankTab wh={wh} year={Number(year)} />
          : tab === 'config' && cfg.data ? <KpiConfigTab cfg={cfg.data} />
          : null}
      </div>
    </div>
  )
}

// ════ BẢNG ĐIỂM THÁNG ════════════════════════════════════════════════════════════════════════════════════════════════
function ScoreTab({ wh, month, cfg, c }: { wh: string; month: string; cfg?: KpiConfig; c: (a: string) => boolean }) {
  const { data: v, isLoading, error } = useKpiMonth(wh, month)
  const m = useKpiMutations()
  const [sheet, setSheet] = useState<null | 'log' | 'team' | { bonus: MonthRow } | { person: MonthRow }>(null)
  const [err, setErr] = useState<string | null>(null)
  const closed = v?.status === 'closed'
  const rows = useMemo(() => [...(v?.rows ?? [])].sort((a, b) =>
    (a.criteria_set_name ?? '').localeCompare(b.criteria_set_name ?? '') || (a.rank ?? 9999) - (b.rank ?? 9999) || a.name.localeCompare(b.name)), [v?.rows])
  const scored = rows.filter(r => r.total != null)
  const avg = scored.length ? scored.reduce((a, r) => a + (r.total ?? 0), 0) / scored.length : null
  const teamPending = (v?.teams ?? []).filter(t => !t.result).length

  async function close() {
    setErr(null)
    try { await m.close.mutateAsync({ warehouse_id: wh, month }); toast({ title: `Đã chốt tháng ${month}` }) }
    catch (e) {
      const ax = e as { response?: { data?: { error?: { code?: string; message?: string } } } }
      if (ax.response?.data?.error?.code === 'KPI_UNSCORED_BONUS') {
        const ok = await confirmDialog({ title: 'Còn người chưa chấm thưởng năng lực', body: ax.response.data.error.message, confirmLabel: 'Vẫn chốt' })
        if (ok === null) return
        try { await m.close.mutateAsync({ warehouse_id: wh, month, confirm_unscored: true }); toast({ title: `Đã chốt tháng ${month}` }) } catch (e2) { setErr(apiErrorMessage(e2)) }
      } else setErr(apiErrorMessage(e))
    }
  }
  async function reopen() {
    const reason = await confirmDialog({ title: `Mở lại tháng ${month}`, body: 'Mở lại thì điểm tháng này tính lại theo sổ hiện tại cho tới khi chốt lần nữa.', input: { label: 'Lý do', required: true }, confirmLabel: 'Mở lại' })
    if (!reason) return
    setErr(null)
    try { await m.reopen.mutateAsync({ warehouse_id: wh, month, reason }) } catch (e) { setErr(apiErrorMessage(e)) }
  }
  async function toggleExclude(r: MonthRow) {
    setErr(null)
    if (r.excluded) { try { await m.unexclude.mutateAsync({ employee_id: r.employee_id, month }) } catch (e) { setErr(apiErrorMessage(e)) } return }
    const reason = await confirmDialog({ title: `Không tính KPI tháng ${month} cho ${r.name}`, input: { label: 'Lý do (nghỉ dài ngày, mới vào…)', required: true }, confirmLabel: 'Không tính' })
    if (!reason) return
    try { await m.exclude.mutateAsync({ employee_id: r.employee_id, month, reason }) } catch (e) { setErr(apiErrorMessage(e)) }
  }
  function exportExcel() {
    if (!v) return
    const groupNames = [...new Set(rows.flatMap(r => r.breakdown?.groups.map(g => g.name) ?? []))]
    const data = rows.map(r => {
      const o: Record<string, unknown> = { 'Mã NV': r.employee_code ?? '', 'Họ tên': r.name, 'Bộ tiêu chí': r.criteria_set_name ?? '' }
      for (const g of groupNames) o[g] = r.breakdown?.groups.find(x => x.name === g)?.score ?? ''
      o['KPI nhóm'] = r.breakdown?.team.member ? r.breakdown.team.points : ''
      o['Khen'] = r.breakdown?.commendPoints || ''
      o['Thưởng năng lực'] = r.breakdown?.bonus.applied || ''
      o['Chuyên cần ôn (%)'] = r.breakdown?.quiz?.diligence ?? ''
      o['Độ thuộc (%)'] = r.breakdown?.quiz?.mastery ?? ''
      o['Điểm ôn quy định'] = r.breakdown?.quiz?.points || ''
      o['Tổng'] = r.excluded ? 'Không tính' : r.total ?? ''
      o['Hạng'] = r.rank ?? ''
      o['Ghi chú'] = r.excluded ? r.exclude_reason ?? '' : ''
      return o
    })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeRows(data)), `KPI ${month}`)
    saveWorkbook(wb, `kpi_${month}.xlsx`)
  }

  const actions: ActionItem[] = [
    ...(c('log') && !closed ? [{ key: 'log', icon: Plus, label: 'Ghi sự việc', tip: 'Ghi lỗi hoặc lời khen cho một hay nhiều người', primary: true, variant: 'default' as const, onClick: () => setSheet('log') }] : []),
    ...(c('team_result') && !closed && (v?.teams.length ?? 0) > 0 ? [{ key: 'team', icon: Target, label: 'KPI nhóm', tip: 'Nhập số đo KPI nhóm của tháng (Đạt / Không đạt tự tính theo mốc)', onClick: () => setSheet('team') }] : []),
    ...(c('close_month') && !closed ? [{ key: 'close', icon: Lock, label: 'Chốt tháng', tip: 'Khoá điểm tháng này; muốn sửa phải mở lại', disabled: m.close.isPending, onClick: () => void close() }] : []),
    ...(c('reopen_month') && closed ? [{ key: 'reopen', icon: Unlock, label: 'Mở lại', tip: 'Mở lại tháng đã chốt (cần lý do)', onClick: () => void reopen() }] : []),
    ...(c('export') ? [{ key: 'export', icon: Download, label: 'Xuất Excel', tip: 'Xuất bảng điểm tháng', mobileHidden: true, disabled: !rows.length, onClick: exportExcel }] : []),
  ]
  const quizCounts = v?.ruleset?.params.quiz.score?.count === true || rows.some(r => (r.breakdown?.quiz?.points ?? 0) > 0)
  const cols: RtColDef[] = [
    { id: 'name', label: 'Nhân viên', w: 170 }, { id: 'set', label: 'Bộ tiêu chí', w: 150 }, { id: 'rank', label: 'Hạng', w: 52, align: 'center' },
    { id: 'viol', label: 'Lỗi', w: 52, align: 'right' }, { id: 'ded', label: 'Bị trừ', w: 64, align: 'right' }, { id: 'team', label: 'KPI nhóm', w: 74, align: 'right' },
    { id: 'com', label: 'Khen', w: 56, align: 'right' }, { id: 'bonus', label: 'Thưởng', w: 70, align: 'right' }, ...(quizCounts ? [{ id: 'quiz', label: 'Ôn', w: 60, align: 'right' as const }] : []), { id: 'total', label: 'Tổng', w: 70, align: 'right' },
  ]

  return (
    <>
      <div className="px-3 py-1.5 border-b flex items-center gap-2 flex-wrap xl:flex-nowrap">
        {v && <StatusBadge tone={closed ? 'blue' : 'amber'}>{closed ? 'Đã chốt' : 'Đang mở'}</StatusBadge>}
        {closed && v?.closed_at && <span className="text-xs text-slate-500">{v.closed_by_name} · {formatDateTime(v.closed_at)}</span>}
        {!v?.ruleset && v && <span className="text-xs text-red-600">Chưa có bộ luật áp cho tháng này</span>}
        <div className="flex-1" />
        <ActionCluster items={actions} mobileInline />
      </div>
      {err && <div className="mx-3 mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{err}</div>}
      {error && <div className="mx-3 mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{apiErrorMessage(error)}</div>}
      <SummaryBand tiles={[
        { label: 'Số người', value: rows.filter(r => !r.excluded).length },
        { label: 'Điểm TB', value: fmtPts(avg) },
        { label: 'Chờ duyệt', value: v?.pending_events || '—', accent: (v?.pending_events ?? 0) > 0, tip: 'Sự việc chưa được duyệt — chưa tính điểm' },
        { label: 'Chưa chấm thưởng', value: v?.unscored_bonus || '—', tip: 'Người chưa được chấm thưởng năng lực tháng này' },
        { label: 'KPI nhóm chưa nhập', value: teamPending || '—', accent: teamPending > 0 },
      ]} />
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        <ResizableTable storageKey="staff_kpi_month_cols_v1" cols={cols}>
          <TableBody>
            {isLoading ? <TableEmptyRow colSpan={cols.length}>Đang tải…</TableEmptyRow>
              : !rows.length ? <TableEmptyRow colSpan={cols.length}>Kho này chưa có ai thuộc bộ tiêu chí KPI</TableEmptyRow>
              : rows.map(r => {
                const b = r.breakdown
                const ded = b ? b.groups.reduce((a, g) => a + g.deducted, 0) : 0
                return (
                  <TableRow key={r.employee_id} className={`cursor-pointer text-[11px] ${r.excluded ? 'text-slate-400' : ''}`} onClick={() => setSheet({ person: r })}>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap sticky left-0 bg-white truncate" title={r.name}>{r.name}<span className="ml-1 text-[10px] text-slate-400">{r.employee_code}</span></TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap truncate" title={r.criteria_set_name ?? ''}>{r.criteria_set_name}</TableCell>
                    <TableCell className="px-1 py-1.5 whitespace-nowrap text-center tabular-nums">{r.rank ?? '—'}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums">{b?.violations || '—'}{b?.pendingEvents ? <span className="text-amber-600"> +{b.pendingEvents}</span> : null}</TableCell>
                    <TableCell className={`px-2 py-1.5 whitespace-nowrap text-right tabular-nums ${ded > 0 ? 'text-red-600' : ''}`}>{ded > 0 ? `−${fmtPts(ded)}` : '—'}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums">{!b?.team.member ? '' : b.team.pending ? <span className="text-amber-600">chưa nhập</span> : b.team.met ? fmtPts(b.team.points) : <span className="text-red-600">0</span>}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums">{b?.commendPoints ? `+${fmtPts(b.commendPoints)}` : '—'}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums" title={b ? BONUS_REASON[b.bonus.reason] : ''}>
                      {b?.bonus.applied ? `+${fmtPts(b.bonus.applied)}` : b?.bonus.scored ? <s className="text-slate-400">+{fmtPts(b.bonus.scored)}</s> : r.bonus_scored ? '0' : <span className="text-slate-300">—</span>}
                    </TableCell>
                    {quizCounts && <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums" title={b?.quiz ? `Chuyên cần ${fmtPct(b.quiz.diligence)} · độ thuộc ${fmtPct(b.quiz.mastery)} (${QUIZ_REASON[b.quiz.reason]})` : ''}>{b?.quiz?.points ? `+${fmtPts(b.quiz.points)}` : '—'}</TableCell>}
                    <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums font-semibold">{r.excluded ? 'Không tính' : fmtPts(r.total)}</TableCell>
                  </TableRow>
                )
              })}
          </TableBody>
        </ResizableTable>
      </div>
      {sheet === 'log' && v && cfg && <LogEventSheet view={v} cfg={cfg} onClose={() => setSheet(null)} />}
      {sheet === 'team' && v && <TeamResultSheet view={v} onClose={() => setSheet(null)} />}
      {sheet && typeof sheet === 'object' && 'bonus' in sheet && v?.ruleset && <BonusSheet row={sheet.bonus} month={month} ruleset={v.ruleset} onClose={() => setSheet(null)} />}
      {sheet && typeof sheet === 'object' && 'person' in sheet && v && <PersonSheet row={sheet.person} view={v} onClose={() => setSheet(null)}
        onBonus={c('score_bonus') && !closed && !sheet.person.excluded && v.ruleset ? () => setSheet({ bonus: sheet.person }) : undefined}
        onExclude={c('close_month') && !closed ? () => { const r = sheet.person; setSheet(null); void toggleExclude(r) } : undefined} />}
    </>
  )
}

// ── Chi tiết một người trong tháng: điểm từng nhóm + sự việc ──
function PersonSheet({ row, view, onClose, onBonus, onExclude }: { row: MonthRow; view: MonthView; onClose: () => void; onBonus?: () => void; onExclude?: () => void }) {
  const ev = useKpiEvents({ warehouse_id: view.warehouse_id, month: view.month })
  const mine = (ev.data ?? []).filter(e => e.employee_id === row.employee_id)
  const levels = view.ruleset?.params.levels ?? []
  const b = row.breakdown
  return (
    <FormSheet open onClose={onClose} size="md" title={`${row.name} — tháng ${view.month}`}
      footer={<>
        <Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>Đóng</Button>
        {onExclude && <Button variant="outline" className="h-11 sm:h-9" onClick={onExclude}>{row.excluded ? 'Tính lại tháng này' : 'Không tính tháng này'}</Button>}
        {onBonus && <Button className="h-11 sm:h-9 flex-1" onClick={onBonus}>{row.bonus_scored ? 'Sửa thưởng năng lực' : 'Chấm thưởng năng lực'}</Button>}
      </>}>
      <div className="space-y-4 text-xs">
        {row.excluded && <p className="text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">Không tính KPI tháng này: {row.exclude_reason}</p>}
        {b && (
          <table className="w-full border-collapse">
            <thead><tr className="text-[10px] text-slate-500"><th className="text-left py-1">Nhóm</th><th className="text-right">Điểm nhóm</th><th className="text-right">Bị trừ</th><th className="text-right">Còn</th></tr></thead>
            <tbody>
              {b.groups.map(g => <tr key={g.id} className="border-t border-slate-100"><td className="py-1">{g.name}</td><td className="text-right tabular-nums">{fmtPts(g.points)}</td><td className="text-right tabular-nums text-red-600">{g.deducted ? `−${fmtPts(g.deducted)}` : ''}</td><td className="text-right tabular-nums">{fmtPts(g.score)}</td></tr>)}
              {b.team.member && <tr className="border-t border-slate-100"><td className="py-1">KPI nhóm{row.team_name ? ` (${row.team_name})` : ''}</td><td colSpan={2} className="text-right text-slate-500">{b.team.pending ? 'chưa nhập' : b.team.met ? 'Đạt' : 'Không đạt'}</td><td className="text-right tabular-nums">{fmtPts(b.team.points)}</td></tr>}
              {b.commendPoints > 0 && <tr className="border-t border-slate-100"><td className="py-1">Khen ({b.commends})</td><td colSpan={2} /><td className="text-right tabular-nums">+{fmtPts(b.commendPoints)}</td></tr>}
              {b.bonus.scored > 0 && <tr className="border-t border-slate-100"><td className="py-1">Thưởng năng lực {BONUS_REASON[b.bonus.reason] && <span className="text-slate-400">({BONUS_REASON[b.bonus.reason]})</span>}</td><td colSpan={2} /><td className="text-right tabular-nums">+{fmtPts(b.bonus.applied)}</td></tr>}
              {b.quiz && <tr className="border-t border-slate-100"><td className="py-1">Ôn quy định <span className="text-slate-400">({QUIZ_REASON[b.quiz.reason]})</span></td><td colSpan={2} className="text-right text-slate-500">chuyên cần {fmtPct(b.quiz.diligence)} · độ thuộc {fmtPct(b.quiz.mastery)}</td><td className="text-right tabular-nums">{b.quiz.points ? `+${fmtPts(b.quiz.points)}` : ''}</td></tr>}
              <tr className="border-t-2 border-slate-300 font-semibold"><td className="py-1">Tổng</td><td colSpan={2} /><td className="text-right tabular-nums">{fmtPts(b.total)}</td></tr>
            </tbody>
          </table>
        )}
        {row.bonus_items.length > 0 && (
          <div><p className="font-semibold text-slate-600 mb-1">Căn cứ thưởng năng lực</p>
            {row.bonus_items.map((i, k) => <p key={k} className="text-slate-600">• {view.ruleset?.params.bonus.criteria.find(x => x.code === i.code)?.name ?? i.code}: {i.example}</p>)}</div>
        )}
        <div className="space-y-1.5">
          <p className="font-semibold text-slate-600">Sự việc</p>
          {!mine.length && <p className="text-slate-400">Không có sự việc nào.</p>}
          {mine.map(e => <EventLine key={e.id} e={e} levels={levels} />)}
        </div>
      </div>
    </FormSheet>
  )
}

function EventLine({ e, levels }: { e: KpiEvent; levels: Ruleset['params']['levels'] }) {
  return (
    <div className="rounded-lg border border-slate-200 px-3 py-2 space-y-0.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="tabular-nums text-slate-500">{formatDate(e.event_date)}</span>
        {e.kind === 'commend' ? <StatusBadge tone="green">Khen</StatusBadge> : <StatusBadge tone="red">{levelName(levels, e.level_code)}</StatusBadge>}
        {e.intentional && <StatusBadge tone="orange">Cố ý</StatusBadge>}
        {e.repeat_index > 1 && <StatusBadge tone="purple">Lần {e.repeat_index}</StatusBadge>}
        <StatusBadge tone={eventStatusTone(e.status)}>{eventStatusLabel(e.status)}</StatusBadge>
        {e.source === 'import' && <span className="text-[10px] text-slate-400">nạp từ file</span>}
      </div>
      <p className="text-slate-700">{e.group_name ? <span className="text-slate-400">{e.group_name} · </span> : null}{e.criterion_name}{e.description ? ` — ${e.description}` : ''}</p>
      {e.override_reason && <p className="text-[11px] text-slate-500">Đổi mức gợi ý: {e.override_reason}</p>}
      {e.feedback && <p className="text-[11px] text-slate-500">Giải trình: {e.feedback}</p>}
      <p className="text-[10px] text-slate-400">Ghi: {e.created_by_name}{e.decided_by_name && e.status !== 'pending' ? ` · ${e.status === 'approved' ? 'Duyệt' : 'Từ chối'}: ${e.decided_by_name}` : ''}{e.decision_note ? ` — ${e.decision_note}` : ''}</p>
    </div>
  )
}

// ── Ghi sự việc: chọn người (cùng bộ tiêu chí) · tiêu chí đúng chức danh · mức gợi ý (cố ý / tái phạm) ──
function LogEventSheet({ view, cfg, onClose }: { view: MonthView; cfg: KpiConfig; onClose: () => void }) {
  const { createEvents } = useKpiMutations()
  const today = TODAY()
  const lastDay = `${view.month}-${new Date(Number(view.month.slice(0, 4)), Number(view.month.slice(5)), 0).getDate()}`
  const [kind, setKind] = useState<'violation' | 'commend'>('violation')
  const [emps, setEmps] = useState<string[]>([])
  const [date, setDate] = useState(today.startsWith(view.month) ? today : lastDay < today ? lastDay : `${view.month}-01`)
  const [critId, setCritId] = useState('')
  const [intentional, setIntentional] = useState(false)
  const [level, setLevel] = useState('')
  const [reason, setReason] = useState('')
  const [desc, setDesc] = useState('')
  const [sug, setSug] = useState<Suggestion | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const people = view.rows.filter(r => !r.excluded && r.criteria_set_id)
  const setId = people.find(p => p.employee_id === emps[0])?.criteria_set_id ?? null
  const set = cfg.criteria_sets.find(s => s.id === setId)
  const levels = view.ruleset?.params.levels ?? []
  const crit = set?.groups.flatMap(g => g.criteria).find(x => x.id === critId)

  async function refreshSuggestion(nextCrit = critId, nextInt = intentional, nextEmp = emps[0], nextDate = date) {
    setSug(null)
    if (!nextCrit || !nextEmp) return
    try { const s = await fetchSuggestion({ employee_id: nextEmp, criterion_id: nextCrit, event_date: nextDate, intentional: nextInt }); setSug(s); setLevel(s.suggested) }
    catch (e) { setErr(apiErrorMessage(e)) }
  }
  const overridden = kind === 'violation' && !!sug && !!level && level !== sug.suggested
  const ready = emps.length > 0 && !!date && (kind === 'commend' ? !!desc.trim() : !!critId && (!crit?.is_other || !!desc.trim()) && (!overridden || !!reason.trim()))

  async function save() {
    setErr(null)
    try {
      const out = await createEvents.mutateAsync({
        employee_ids: emps, event_date: date, kind,
        ...(kind === 'violation' ? { criterion_id: critId, intentional, level_code: overridden ? level : null, override_reason: overridden ? reason.trim() : null } : {}),
        description: desc.trim() || null,
      })
      const pending = out.filter(x => x.status === 'pending').length
      toast({ title: `Đã ghi ${out.length} sự việc${pending ? ` — ${pending} chờ duyệt` : ''}` })
      onClose()
    } catch (e) { setErr(apiErrorMessage(e)) }
  }

  return (
    <FormSheet open onClose={onClose} size="md" title="Ghi sự việc"
      footer={<><Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
        <Button className="h-11 sm:h-9 flex-1" disabled={!ready || createEvents.isPending} onClick={save}>{createEvents.isPending ? 'Đang lưu…' : 'Lưu'}</Button></>}>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
      <div className="space-y-3">
        <div className="flex rounded-lg border overflow-hidden text-sm">
          {(['violation', 'commend'] as const).map(k => (
            <button key={k} type="button" onClick={() => setKind(k)} className={`flex-1 min-h-11 sm:min-h-9 ${kind === k ? 'bg-primary text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{k === 'violation' ? 'Lỗi' : 'Khen'}</button>
          ))}
        </div>
        <div className="space-y-1">
          <label className="text-xs">Nhân viên <span className="text-red-500">*</span></label>
          <SingleSelect value="" placeholder={emps.length ? `Thêm người (${emps.length} đã chọn)` : 'Chọn nhân viên'}
            options={people.filter(p => !emps.includes(p.employee_id) && (!setId || kind === 'commend' || p.criteria_set_id === setId)).map(p => ({ value: p.employee_id, label: p.name, sub: p.criteria_set_name ?? '' }))}
            onChange={id => { const next = [...emps, id]; setEmps(next); if (next.length === 1) { setCritId(''); setSug(null) } }} />
          {emps.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {emps.map(id => <span key={id} className="inline-flex items-center gap-1 text-xs bg-slate-100 rounded px-2 py-1">{people.find(p => p.employee_id === id)?.name}
                <button type="button" aria-label="Bỏ" onClick={() => { const next = emps.filter(x => x !== id); setEmps(next); if (!next.length) { setCritId(''); setSug(null) } }}><X className="h-3 w-3" /></button></span>)}
            </div>
          )}
          {kind === 'violation' && emps.length > 0 && <p className="text-[11px] text-slate-400">Ghi chung cho nhiều người chỉ chọn được người cùng bộ tiêu chí ({set?.name}).</p>}
        </div>
        <div className="space-y-1">
          <label className="text-xs">Ngày sự việc <span className="text-red-500">*</span></label>
          <Input type="date" className="h-11 sm:h-9" value={date} min={`${view.month}-01`} max={lastDay < today ? lastDay : today}
            onChange={e => { setDate(e.target.value); void refreshSuggestion(critId, intentional, emps[0], e.target.value) }} />
        </div>
        {kind === 'violation' && (
          <>
            <div className="space-y-1">
              <label className="text-xs">Tiêu chí <span className="text-red-500">*</span></label>
              <SingleSelect value={critId} disabled={!set} placeholder={set ? 'Chọn tiêu chí bị vi phạm' : 'Chọn nhân viên trước'}
                options={(set?.groups ?? []).flatMap(g => g.criteria.filter(x => x.is_active).map(x => ({ value: x.id, label: x.name, sub: `${g.name} · mặc định ${levelName(levels, x.default_level)}` })))}
                onChange={id => { setCritId(id); void refreshSuggestion(id) }} />
            </div>
            <label className="flex items-center gap-2 text-sm min-h-11 sm:min-h-9">
              <input type="checkbox" className="h-4 w-4" checked={intentional} onChange={e => { setIntentional(e.target.checked); void refreshSuggestion(critId, e.target.checked) }} />
              Cố ý (biết quy định mà vẫn làm, hoặc giấu lỗi)
            </label>
            {sug && (
              <div className="space-y-1">
                <label className="text-xs flex items-center gap-1">Mức <InfoTip tip="App gợi ý theo mức mặc định của tiêu chí, cộng thêm khi cố ý hoặc tái phạm trong thời hạn của bộ luật. Chọn mức khác phải ghi lý do." /></label>
                <SingleSelect searchable={false} value={level} onChange={setLevel} options={levels.map(l => ({ value: l.code, label: l.name, sub: `trừ ${l.pct}% điểm nhóm${l.needs_approval ? ' · cần duyệt' : ''}${l.code === sug.suggested ? ' · gợi ý' : ''}` }))} />
                <p className="text-[11px] text-slate-500">Gợi ý: <b>{levelName(levels, sug.suggested)}</b>{sug.prior.length ? ` — lần thứ ${sug.repeat_index} trong thời hạn tái phạm` : ''}{emps.length > 1 ? ' (của người đầu tiên; mỗi người tự tính theo lịch sử của mình)' : ''}</p>
                {sug.unacked && <p className="text-[11px] text-amber-700">Người này chưa xác nhận đã đọc quy định gắn với tiêu chí này.</p>}
              </div>
            )}
            {overridden && (
              <div className="space-y-1"><label className="text-xs">Lý do chọn mức khác gợi ý <span className="text-red-500">*</span></label>
                <Input className="h-11 sm:h-9" value={reason} onChange={e => setReason(e.target.value)} maxLength={500} /></div>
            )}
          </>
        )}
        <div className="space-y-1">
          <label className="text-xs">{kind === 'commend' ? 'Lý do khen' : 'Mô tả sự việc'}{(kind === 'commend' || crit?.is_other) && <span className="text-red-500"> *</span>}</label>
          <textarea value={desc} onChange={e => setDesc(e.target.value)} rows={3} maxLength={2000}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 outline-none" />
          {kind === 'commend' && (view.ruleset?.params.commend.reasons.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-1">{view.ruleset?.params.commend.reasons.map(r => <button key={r} type="button" className="text-[11px] rounded border px-2 py-1 hover:bg-slate-50" onClick={() => setDesc(r)}>{r}</button>)}</div>
          )}
        </div>
      </div>
    </FormSheet>
  )
}

// ── KPI nhóm: nhập số đo từng chỉ tiêu, Đạt / Không đạt máy tự so mốc ──
const OP_LABEL: Record<string, string> = { le: '≤', lt: '<', ge: '≥', gt: '>' }
function TeamResultSheet({ view, onClose }: { view: MonthView; onClose: () => void }) {
  const { teamResult } = useKpiMutations()
  const [vals, setVals] = useState<Record<string, Record<string, string>>>(() =>
    Object.fromEntries(view.teams.map(t => [t.id, Object.fromEntries(t.metrics.map(m => [m.id, t.result?.values[m.id] != null ? String(t.result.values[m.id]) : '']))])))
  const [err, setErr] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)
  async function save(teamId: string) {
    const t = view.teams.find(x => x.id === teamId)
    if (!t) return
    const v = vals[teamId] ?? {}
    if (t.metrics.some(m => v[m.id] === '' || !Number.isFinite(Number(v[m.id])))) { setErr(`${t.name}: nhập đủ số cho mọi chỉ tiêu`); return }
    setErr(null); setSavingId(teamId)
    try { await teamResult.mutateAsync({ team_id: teamId, month: view.month, values: Object.fromEntries(t.metrics.map(m => [m.id, Number(v[m.id])])) }) }
    catch (e) { setErr(apiErrorMessage(e)) } finally { setSavingId(null) }
  }
  return (
    <FormSheet open onClose={onClose} size="md" title={`KPI nhóm — tháng ${view.month}`}
      footer={<Button variant="outline" className="h-11 sm:h-9 flex-1" onClick={onClose}>Đóng</Button>}>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
      <div className="space-y-3">
        {view.teams.map(t => (
          <div key={t.id} className="rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-slate-700 flex-1 min-w-0">{t.name}</span>
              {t.result ? <StatusBadge tone={t.result.met ? 'green' : 'red'}>{t.result.met ? 'Đạt' : 'Không đạt'}</StatusBadge> : <StatusBadge tone="slate">Chưa nhập</StatusBadge>}
            </div>
            {t.metrics.map(m => (
              <div key={m.id} className="grid grid-cols-[1fr_110px] gap-2 items-center">
                <span className="text-xs text-slate-600">{m.name} <span className="text-slate-400">(đạt khi {OP_LABEL[m.op]} {m.threshold}{m.unit ? ` ${m.unit}` : ''})</span></span>
                <Input type="number" inputMode="decimal" className="h-11 sm:h-9 text-right" value={vals[t.id]?.[m.id] ?? ''}
                  onChange={e => setVals(s => ({ ...s, [t.id]: { ...s[t.id], [m.id]: e.target.value } }))} />
              </div>
            ))}
            <div className="flex justify-end"><Button className="h-11 sm:h-9" disabled={savingId === t.id} onClick={() => void save(t.id)}>{savingId === t.id ? 'Đang lưu…' : 'Lưu'}</Button></div>
            {t.result?.entered_by_name && <p className="text-[10px] text-slate-400">{t.result.entered_by_name} · {formatDateTime(t.result.updated_at)}</p>}
          </div>
        ))}
      </div>
    </FormSheet>
  )
}

// ── Thưởng năng lực: mỗi tiêu chí đạt phải kèm ví dụ cụ thể ──
function BonusSheet({ row, month, ruleset, onClose }: { row: MonthRow; month: string; ruleset: Ruleset; onClose: () => void }) {
  const { bonus } = useKpiMutations()
  const p = ruleset.params.bonus
  const crit = p.mode === 'flat' ? [{ code: 'FLAT', name: 'Làm tốt hơn mặt bằng vị trí' }] : p.criteria
  const [ex, setEx] = useState<Record<string, string>>(() => Object.fromEntries(row.bonus_items.map(i => [i.code, i.example])))
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(row.bonus_items.map(i => [i.code, true])))
  const [err, setErr] = useState<string | null>(null)
  const picked = crit.filter(c => on[c.code])
  const missing = picked.some(c => !(ex[c.code] ?? '').trim())
  const pts = p.mode === 'flat' ? (picked.length ? p.flat_points : 0) : Math.min(p.max_points, picked.length * p.points_each)
  async function save() {
    setErr(null)
    try { await bonus.mutateAsync({ employee_id: row.employee_id, month, items: picked.map(c => ({ code: c.code, example: (ex[c.code] ?? '').trim() })) }); onClose() }
    catch (e) { setErr(apiErrorMessage(e)) }
  }
  return (
    <FormSheet open onClose={onClose} size="sm" title={`Thưởng năng lực — ${row.name}`}
      footer={<><Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
        <Button className="h-11 sm:h-9 flex-1" disabled={missing || bonus.isPending} onClick={save}>{bonus.isPending ? 'Đang lưu…' : `Lưu (+${fmtPts(pts)})`}</Button></>}>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
      <p className="text-xs text-slate-500 mb-3">Tháng {month}. Không tích tiêu chí nào rồi Lưu = đã chấm, không thưởng.</p>
      <div className="space-y-3">
        {crit.map(c => (
          <div key={c.code} className="space-y-1">
            <label className="flex items-center gap-2 text-sm min-h-11 sm:min-h-9"><input type="checkbox" className="h-4 w-4" checked={!!on[c.code]} onChange={e => setOn(s => ({ ...s, [c.code]: e.target.checked }))} />{c.name}</label>
            {on[c.code] && <Input className="h-11 sm:h-9" placeholder="Ví dụ cụ thể (bắt buộc)" value={ex[c.code] ?? ''} maxLength={500} onChange={e => setEx(s => ({ ...s, [c.code]: e.target.value }))} />}
          </div>
        ))}
      </div>
    </FormSheet>
  )
}

// ════ SỔ SỰ VIỆC ═════════════════════════════════════════════════════════════════════════════════════════════════════
function EventsTab({ wh, month, c }: { wh: string; month: string; c: (a: string) => boolean }) {
  const [status, setStatus] = useState<'' | 'pending' | 'approved' | 'rejected'>('')
  const { data = [], isLoading, error } = useKpiEvents({ warehouse_id: wh, month, ...(status ? { status } : {}) })
  const mv = useKpiMonth(wh, month)
  const levels = mv.data?.ruleset?.params.levels ?? []
  const closed = mv.data?.status === 'closed'
  const m = useKpiMutations()
  const [err, setErr] = useState<string | null>(null)
  const user = useAuthStore(s => s.user)
  const rows = [...data].sort((a, b) => b.event_date.localeCompare(a.event_date) || b.created_at.localeCompare(a.created_at))

  async function decide(e: KpiEvent, decision: 'approve' | 'reject') {
    const note = decision === 'reject' ? await confirmDialog({ title: 'Không tính sự việc này', input: { label: 'Lý do', required: true }, confirmLabel: 'Không tính', danger: true }) : ''
    if (note === null) return
    setErr(null)
    try { await m.decide.mutateAsync({ id: e.id, decision, note: note || null }) } catch (x) { setErr(apiErrorMessage(x)) }
  }
  async function remove(e: KpiEvent) {
    const ok = await confirmDialog({ title: 'Xóa sự việc đang chờ duyệt?', confirmLabel: 'Xóa', danger: true })
    if (ok === null) return
    setErr(null)
    try { await m.deleteEvent.mutateAsync(e.id) } catch (x) { setErr(apiErrorMessage(x)) }
  }
  const cols: RtColDef[] = [
    { id: 'date', label: 'Ngày', w: 84 }, { id: 'emp', label: 'Nhân viên', w: 160 }, { id: 'kind', label: 'Loại / mức', w: 110 },
    { id: 'crit', label: 'Tiêu chí / mô tả', w: 280 }, { id: 'st', label: 'Trạng thái', w: 90 }, { id: 'by', label: 'Người ghi', w: 120 },
    { id: 'fb', label: 'Giải trình', w: 160 }, { id: 'act', label: '', w: 150, stickyRight: true },
  ]
  return (
    <>
      <div className="px-3 py-1.5 border-b flex items-center gap-2 flex-wrap">
        <div className="w-40"><SingleSelect searchable={false} value={status} onChange={v => setStatus(v as typeof status)}
          options={[{ value: '', label: 'Mọi trạng thái' }, { value: 'pending', label: 'Chờ duyệt' }, { value: 'approved', label: 'Đã tính' }, { value: 'rejected', label: 'Không tính' }]} /></div>
        {closed && <span className="text-xs text-slate-500">Tháng đã chốt — không duyệt hay xóa được</span>}
      </div>
      {(err || error) && <div className="mx-3 mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{err ?? apiErrorMessage(error)}</div>}
      <SummaryBand tiles={[
        { label: 'Sự việc', value: rows.length },
        { label: 'Lỗi', value: rows.filter(r => r.kind === 'violation').length },
        { label: 'Khen', value: rows.filter(r => r.kind === 'commend').length },
        { label: 'Chờ duyệt', value: rows.filter(r => r.status === 'pending').length || '—' },
      ]} />
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        <ResizableTable storageKey="staff_kpi_events_cols_v1" cols={cols}>
          <TableBody>
            {isLoading ? <TableEmptyRow colSpan={cols.length}>Đang tải…</TableEmptyRow>
              : !rows.length ? <TableEmptyRow colSpan={cols.length}>Chưa có sự việc nào trong tháng</TableEmptyRow>
              : rows.map(e => (
                <TableRow key={e.id} className="text-[11px]">
                  <TableCell className="px-2 py-1.5 whitespace-nowrap sticky left-0 bg-white tabular-nums">{formatDate(e.event_date)}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap truncate" title={e.employee?.name ?? ''}>{e.employee?.name ?? '—'}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap">{e.kind === 'commend' ? <StatusBadge tone="green">Khen</StatusBadge> : <StatusBadge tone="red">{levelName(levels, e.level_code)}</StatusBadge>}{e.intentional && <span className="ml-1 text-[10px] text-orange-600">cố ý</span>}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap truncate" title={`${e.criterion_name ?? ''}${e.description ? ` — ${e.description}` : ''}`}>{e.criterion_name}{e.description ? <span className="text-slate-500"> — {e.description}</span> : null}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap"><StatusBadge tone={eventStatusTone(e.status)}>{eventStatusLabel(e.status)}</StatusBadge></TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap truncate">{e.created_by_name}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap truncate" title={e.feedback ?? ''}>{e.feedback ?? ''}</TableCell>
                  <TableCell className="px-1 py-1 whitespace-nowrap sticky right-0 z-10 bg-white">
                    {e.status === 'pending' && !closed && (
                      <div className="flex items-center gap-1 justify-end">
                        {c('approve') && <button type="button" className="px-1.5 py-1 rounded text-[11px] text-blue-700 hover:bg-blue-50 inline-flex items-center gap-0.5" onClick={() => void decide(e, 'approve')}><CheckCheck className="h-3.5 w-3.5" />Duyệt</button>}
                        {c('approve') && <button type="button" className="px-1.5 py-1 rounded text-[11px] text-slate-600 hover:bg-slate-100" onClick={() => void decide(e, 'reject')}>Không tính</button>}
                        {(c('approve') || e.created_by_name === user?.name) && <button type="button" aria-label="Xóa" className="px-1.5 py-1 rounded text-red-600 hover:bg-red-50" onClick={() => void remove(e)}><Trash2 className="h-3.5 w-3.5" /></button>}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </ResizableTable>
      </div>
    </>
  )
}

// ════ XẾP HẠNG QUÝ / NĂM ═════════════════════════════════════════════════════════════════════════════════════════════
function RankTab({ wh, year }: { wh: string; year: number }) {
  const [q, setQ] = useState('')
  const { data, isLoading, error } = useKpiPeriod(wh, year, q ? Number(q) : null)
  const levels = data?.ruleset?.params.levels ?? []
  const rows = useMemo(() => [...(data?.rows ?? [])].sort((a, b) =>
    (a.criteria_set_name ?? '').localeCompare(b.criteria_set_name ?? '') || (a.rank ?? 9999) - (b.rank ?? 9999)), [data?.rows])
  const months = data?.months ?? []
  const cols: RtColDef[] = [
    { id: 'name', label: 'Nhân viên', w: 170 }, { id: 'set', label: 'Bộ tiêu chí', w: 140 }, { id: 'rank', label: 'Hạng', w: 52, align: 'center' },
    ...months.map(m => ({ id: m, label: `T${Number(m.slice(5))}`, w: 58, align: 'right' as const })),
    { id: 'avg', label: 'TB tháng', w: 70, align: 'right' }, { id: 'ded', label: 'Trừ kỳ', w: 62, align: 'right' },
    { id: 'score', label: 'Điểm kỳ', w: 70, align: 'right' }, { id: 'grade', label: 'Xếp loại', w: 74, align: 'center' }, { id: 'lv', label: 'Lỗi theo mức', w: 160 },
  ]
  return (
    <>
      <div className="px-3 py-1.5 border-b flex items-center gap-2 flex-wrap">
        <div className="w-32"><SingleSelect searchable={false} value={q} onChange={setQ} options={[{ value: '', label: 'Cả năm' }, ...[1, 2, 3, 4].map(i => ({ value: String(i), label: `Quý ${i}` }))]} /></div>
        <span className="text-xs text-slate-500">Tháng chưa chốt hiện số xám, còn thay đổi.</span>
        {data?.ruleset && <span className="text-xs text-slate-500">Xếp loại chính thức tính theo {data.ruleset.params.official_period === 'year' ? 'năm' : 'quý'}.</span>}
      </div>
      {error && <div className="mx-3 mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{apiErrorMessage(error)}</div>}
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        <ResizableTable storageKey={`staff_kpi_rank_cols_v1_${months.length}`} cols={cols}>
          <TableBody>
            {isLoading ? <TableEmptyRow colSpan={cols.length}>Đang tải…</TableEmptyRow>
              : !rows.length ? <TableEmptyRow colSpan={cols.length}>Chưa có điểm trong kỳ</TableEmptyRow>
              : rows.map(r => (
                <TableRow key={r.employee_id} className="text-[11px]">
                  <TableCell className="px-2 py-1.5 whitespace-nowrap sticky left-0 bg-white truncate" title={r.name}>{r.name}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap truncate">{r.criteria_set_name}</TableCell>
                  <TableCell className="px-1 py-1.5 whitespace-nowrap text-center tabular-nums">{r.rank ?? '—'}</TableCell>
                  {months.map(m => <TableCell key={m} className={`px-2 py-1.5 whitespace-nowrap text-right tabular-nums ${data?.closed.includes(m) ? '' : 'text-slate-400'}`}>{fmtPts(r.months[m])}</TableCell>)}
                  <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums">{fmtPts(r.result?.avg)}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums text-red-600">{r.result?.deduction ? `−${fmtPts(r.result.deduction)}` : ''}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums font-semibold">{fmtPts(r.result?.score)}</TableCell>
                  <TableCell className="px-1 py-1.5 whitespace-nowrap text-center">{r.result ? <StatusBadge tone={gradeTone(r.result.grade)}>Loại {r.result.grade}</StatusBadge> : '—'}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap truncate">{Object.entries(r.levelCounts).map(([k, n]) => `${levelName(levels, k)} ${n}`).join(' · ')}{r.commends ? `${Object.keys(r.levelCounts).length ? ' · ' : ''}Khen ${r.commends}` : ''}</TableCell>
                </TableRow>
              ))}
          </TableBody>
        </ResizableTable>
      </div>
    </>
  )
}
