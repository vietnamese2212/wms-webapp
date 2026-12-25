// Quy định & ôn đầu ca (19/12/2026) — sổ quy định thay tin nhắn trôi trong nhóm chat. Luật: docs/modules/hr_rules.md.
// Tab Quy định: viết / sửa (đổi cách làm ⇒ phiên bản mới, mọi người xác nhận lại), câu hỏi ôn, dòng nhắc ở màn làm việc, ai đã đọc.
// Tab Báo cáo ôn: tỉ lệ ôn từng người và các câu hay sai nhất.
import { useMemo, useState } from 'react'
import { Pencil, Plus, Tags, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { FormSheet } from '@/components/shared/FormSheet'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { MultiSelectFilter } from '@/components/shared/MultiSelectFilter'
import { SearchInput } from '@/components/shared/SearchInput'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { InfoTip } from '@/components/shared/InfoTip'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { useScopedWarehouses } from '@/hooks/useUserScope'
import { useAuthStore } from '@/stores/authStore'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { can, isAdmin, type ModulePermissions } from '@/config/permissions'
import { useJobTitles, useSkills } from '@/api/hooks'
import { formatDate, formatDateTime, formatTimestampDate } from '@/utils/formatters'
import { TODAY } from '@/utils/kpiPeriods'
import { apiErrorMessage } from '@/utils/apiError'
import { toast } from '@/components/ui/use-toast'
import { RuleClip } from '@/components/hr/RuleClip'
import { SCENES } from '@/components/hr/RuleScene'
import { fmtPct } from '@/components/hr/kpiFormat'
import { useHrRules, useHrRule, useRuleAcks, useRuleMutations, useQuizReport, useRuleCategories, type HrRule, type HrQuestion } from '@/api/staffKpi'
import { RuleFactsEditor, factReady, toBody, toDraft, type FactDraft } from '@/components/hr/RuleFactsEditor'
import { RuleCategoriesSheet } from '@/components/hr/RuleCategoriesSheet'
import { RULE_SCREENS } from '@/components/hr/RuleReminder'

type Tab = 'rules' | 'report'
const STATUS = {
  live: { label: 'Đang áp', tone: 'green' }, draft: { label: 'Bản nháp', tone: 'slate' }, soon: { label: 'Chưa tới ngày', tone: 'slate' },
  ended: { label: 'Hết hiệu lực', tone: 'slate' }, off: { label: 'Đã tắt', tone: 'slate' },
} as const

export default function HrRules() {
  const user = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const admin = isAdmin(user)
  const canManage = admin || can(perms, 'hr_rules', 'manage')
  const canReport = admin || can(perms, 'hr_rules', 'report')
  const permTabs = useMemo(() => [
    { key: 'rules' as const, label: 'Quy định' },
    ...(canReport ? [{ key: 'report' as const, label: 'Báo cáo ôn' }] : []),
  ], [canReport])
  const [tab, setTab] = useState<Tab>('rules')
  const tabs = useMobileTabs('/hr/rules', permTabs, tab, setTab)
  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b border-slate-200 px-3 py-2 sm:rounded-t-xl flex items-center gap-x-3 gap-y-2 flex-wrap xl:flex-nowrap">
          <h1 className="text-base font-semibold text-slate-800 whitespace-nowrap hidden sm:inline">Quy định & ôn đầu ca</h1>
          <div className="flex rounded-lg border border-slate-200 overflow-x-auto text-xs font-medium max-w-full">
            {tabs.map((t, i) => (
              <button key={t.key} onClick={() => setTab(t.key)} className={`px-3 min-h-10 sm:min-h-8 whitespace-nowrap ${i > 0 ? 'border-l border-slate-200 ' : ''}${tab === t.key ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{t.label}</button>
            ))}
          </div>
        </div>
        {tab === 'report' && canReport ? <ReportTab /> : <RulesTab canManage={canManage} />}
      </div>
    </div>
  )
}

function RulesTab({ canManage }: { canManage: boolean }) {
  const { data = [], isLoading, error } = useHrRules()
  const { data: warehouses = [] } = useScopedWarehouses()
  const { data: titles = [] } = useJobTitles()
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<string | 'new' | null>(null)
  const [acks, setAcks] = useState<HrRule | null>(null)
  const [catsOpen, setCatsOpen] = useState(false)
  const [cat, setCat] = useState('')
  const [st, setSt] = useState('')
  const { data: cats = [] } = useRuleCategories()
  const status = (r: HrRule) => !r.is_active ? 'off' : r.is_draft ? 'draft' : r.active_from && r.active_from > TODAY() ? 'soon' : r.active_to && r.active_to < TODAY() ? 'ended' : 'live'
  const whName = (id: string) => (warehouses as { id: string; name: string }[]).find(w => w.id === id)?.name ?? '…'
  const tName = (id: string) => (titles as { id: string; name: string }[]).find(t => t.id === id)?.name ?? '…'
  const rows = data.filter(r => (!cat || r.category_id === cat) && (!st || (st === 'review' ? r.is_active && !!r.review_note : status(r) === st))).filter(r => !q.trim() || `${r.title} ${r.body}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => Number(b.is_active) - Number(a.is_active) || b.updated_at.localeCompare(a.updated_at))
  const defs: FilterDef[] = [
    { key: 'cat', label: 'Loại', type: 'single', options: cats.map(c => ({ value: c.id, label: c.name })), value: cat, onChange: setCat },
    { key: 'st', label: 'Trạng thái', type: 'single', options: [...Object.entries(STATUS).map(([value, x]) => ({ value, label: x.label })), { value: 'review', label: 'Cần làm rõ' }], value: st, onChange: setSt },
  ]
  const actions: ActionItem[] = canManage ? [{ key: 'add', icon: Plus, label: 'Thêm quy định', tip: 'Viết một quy định mới kèm câu hỏi ôn', primary: true, variant: 'default', onClick: () => setEdit('new') },
    { key: 'cats', icon: Tags, label: 'Loại quy định', tip: 'Loại quy định và tỷ lệ câu trong một buổi ôn', onClick: () => setCatsOpen(true) }] : []
  const cols: RtColDef[] = [
    { id: 'title', label: 'Quy định', w: 250 }, { id: 'st', label: 'Trạng thái', w: 136 }, { id: 'cat', label: 'Loại', w: 112 }, { id: 'scope', label: 'Áp cho', w: 190 }, { id: 'ver', label: 'Phiên bản', w: 70, align: 'center' },
    { id: 'q', label: 'Số ý', w: 62, align: 'right' }, { id: 'ack', label: 'Đã đọc', w: 70, align: 'right' }, { id: 'screen', label: 'Nhắc ở màn', w: 110 },
    { id: 'upd', label: 'Sửa', w: 120 }, { id: 'act', label: '', w: 80, stickyRight: true },
  ]
  return (
    <>
      <div className="px-3 py-1.5 border-b space-y-1.5">
        <div className="flex items-center gap-2 flex-wrap xl:flex-nowrap">
          <div className="flex-1 min-w-[140px]"><SearchInput noScan value={q} onChange={setQ} placeholder="Tìm quy định…" /></div>
          <FilterSheetButton defs={defs} className="sm:hidden" />
          <ActionCluster items={actions} mobileInline />
        </div>
        <div className="hidden sm:flex"><FilterBar defs={defs} /></div>
      </div>
      {error && <div className="mx-3 mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{apiErrorMessage(error)}</div>}
      <SummaryBand tiles={[
        { label: 'Đang áp', value: data.filter(r => status(r) === 'live').length },
        { label: 'Bản nháp', value: data.filter(r => status(r) === 'draft').length },
        { label: 'Cần làm rõ', value: data.filter(r => r.is_active && r.review_note).length, tip: 'Quy định nháp còn ghi chú phải hỏi lại' },
        { label: 'Có câu ôn', value: data.filter(r => r.is_active && (r.question_count ?? 0) > 0).length },
        { label: 'Có dòng nhắc', value: data.filter(r => r.is_active && r.screen_key && r.reminder).length },
      ]} />
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        <ResizableTable storageKey="hr_rules_cols_v2" cols={cols}>
          <TableBody>
            {isLoading ? <TableEmptyRow colSpan={cols.length}>Đang tải…</TableEmptyRow>
              : !rows.length ? <TableEmptyRow colSpan={cols.length}>Chưa có quy định nào</TableEmptyRow>
              : rows.map(r => {
                const scope = [r.warehouse_ids.length ? r.warehouse_ids.map(whName).join(', ') : 'Mọi kho', r.job_title_ids.length ? r.job_title_ids.map(tName).join(', ') : r.skill_ids.length ? '' : 'Chung mọi chức danh', r.skill_ids.length ? `${r.skill_ids.length} vị trí` : ''].filter(Boolean).join(' · ')
                return (
                  <TableRow key={r.id} className={`text-[11px] cursor-pointer ${r.is_active ? '' : 'text-slate-400'}`} onClick={() => setEdit(r.id)}>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap sticky left-0 bg-white truncate font-medium" title={r.title}>{r.title}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap"><span className="inline-flex items-center gap-1"><StatusBadge tone={STATUS[status(r)].tone}>{STATUS[status(r)].label}</StatusBadge>{r.review_note && <span title={r.review_note}><StatusBadge tone="amber">Cần rõ</StatusBadge></span>}</span></TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap truncate">{cats.find(c => c.id === r.category_id)?.name ?? ''}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap truncate" title={scope}>{scope}</TableCell>
                    <TableCell className="px-1 py-1.5 whitespace-nowrap text-center tabular-nums">{r.version}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums">{r.question_count || '—'}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums">{r.ack_count ?? 0}</TableCell>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap truncate">{RULE_SCREENS.find(s => s.value === r.screen_key)?.label ?? ''}</TableCell>
                    <TableCell className="px-2 py-1 whitespace-nowrap"><div className="text-[10px] text-slate-600 truncate">{r.updated_by_name ?? r.created_by_name}</div><div className="text-[9px] text-slate-400">{formatTimestampDate(r.updated_at, true)}</div></TableCell>
                    <TableCell className="px-1 py-1 whitespace-nowrap sticky right-0 z-10 bg-white">
                      <div className="flex items-center gap-1 justify-end">
                        <button type="button" title="Ai đã đọc" aria-label="Ai đã đọc" className="px-1.5 py-1 rounded text-slate-600 hover:bg-slate-100" onClick={e => { e.stopPropagation(); setAcks(r) }}><Users className="h-3.5 w-3.5" /></button>
                        {canManage && <button type="button" title="Sửa" aria-label="Sửa" className="px-1.5 py-1 rounded text-slate-600 hover:bg-slate-100" onClick={e => { e.stopPropagation(); setEdit(r.id) }}><Pencil className="h-3.5 w-3.5" /></button>}
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
          </TableBody>
        </ResizableTable>
      </div>
      {edit && <RuleSheet id={edit === 'new' ? null : edit} readOnly={!canManage} onClose={() => setEdit(null)} />}
      {catsOpen && <RuleCategoriesSheet categories={cats} onClose={() => setCatsOpen(false)} />}
      {acks && <AcksSheet rule={acks} whName={whName} onClose={() => setAcks(null)} />}
    </>
  )
}

function RuleSheet({ id, readOnly, onClose }: { id: string | null; readOnly: boolean; onClose: () => void }) {
  const { data: r, isLoading } = useHrRule(id)
  if (id && (isLoading || !r)) return <FormSheet open onClose={onClose} size="lg" title="Quy định"><p className="text-sm text-slate-400">Đang tải…</p></FormSheet>
  return <RuleForm key={r?.id ?? 'new'} rule={r ?? null} readOnly={readOnly} onClose={onClose} />
}

function RuleForm({ rule, readOnly, onClose }: { rule: (HrRule & { questions: HrQuestion[] }) | null; readOnly: boolean; onClose: () => void }) {
  const { save } = useRuleMutations()
  const { data: warehouses = [] } = useScopedWarehouses()
  const { data: titles = [] } = useJobTitles()
  const { data: skills = [] } = useSkills({ all: true })
  const user = useAuthStore(s => s.user)
  const scoped = user?.warehouse_scope !== 'NATIONAL' && !isAdmin(user)
  const globalWh = useGlobalScopeStore(s => s.warehouseId)
  const [title, setTitle] = useState(rule?.title ?? '')
  const [body, setBody] = useState(rule?.body ?? '')
  const [whIds, setWhIds] = useState<string[]>(rule?.warehouse_ids ?? (globalWh ? [globalWh] : []))
  const [titleIds, setTitleIds] = useState<string[]>(rule?.job_title_ids ?? [])
  const [skillIds, setSkillIds] = useState<string[]>(rule?.skill_ids ?? [])
  const [screen, setScreen] = useState(rule?.screen_key ?? '')
  const [reminder, setReminder] = useState(rule?.reminder ?? '')
  const [active, setActive] = useState(rule?.is_active ?? true)
  const [facts, setFacts] = useState<FactDraft[]>(() => rule?.questions.map(toDraft) ?? [])
  const [err, setErr] = useState<string | null>(null)
  const changedContent = !!rule && body.trim() !== rule.body.trim()
  // Đổi ý (con số, trường hợp, các bước…) cũng là đổi cách làm; đổi lời câu hỏi hay tắt một cách hỏi thì không
  const core = (f: FactDraft) => { const b = toBody(f) as { data?: Record<string, unknown> }; const { off: _o, text: _t, ...d } = b.data ?? {}; return { ...b, data: d } }
  const [facts0] = useState(() => JSON.stringify(facts.map(core)))
  const changedFacts = !!rule && JSON.stringify(facts.map(core)) !== facts0
  const [bump, setBump] = useState(true)
  const qOk = facts.every(factReady)
  const { data: cats = [] } = useRuleCategories()
  const [cat, setCat] = useState(rule?.category_id ?? '')
  const [draft, setDraft] = useState(rule?.is_draft ?? false)
  const [from, setFrom] = useState(rule?.active_from ?? '')
  const [to, setTo] = useState(rule?.active_to ?? '')
  const [clipUrl, setClipUrl] = useState(rule?.clip_url ?? '')
  const [scene, setScene] = useState(rule?.clip_scene ?? '')
  const [note, setNote] = useState(rule?.review_note ?? '')
  const needsReview = !draft && !!note.trim()
  const ok = !needsReview && title.trim() && body.trim() && qOk && (!scoped || whIds.length > 0)

  async function submit() {
    setErr(null)
    try {
      await save.mutateAsync({ id: rule?.id, body: {
        title: title.trim(), body: body.trim(), warehouse_ids: whIds, job_title_ids: titleIds, skill_ids: skillIds,
        screen_key: screen || null, reminder: screen && reminder.trim() ? reminder.trim() : null, is_active: active,
        bump_version: !!rule && !rule.is_draft && (changedContent || changedFacts) && bump,
        category_id: cat || null, is_draft: draft, active_from: from || null, active_to: to || null, clip_url: clipUrl.trim() || null, clip_scene: scene || null, review_note: note.trim() || null,
        questions: facts.filter(f => f.id || f.question.trim()).map(toBody),
      } })
      toast({ title: rule ? 'Đã lưu quy định' : 'Đã thêm quy định' })
      onClose()
    } catch (e) { setErr(apiErrorMessage(e)) }
  }

  return (
    <FormSheet open onClose={onClose} size="lg" title={rule ? (readOnly ? rule.title : `Sửa quy định — phiên bản ${rule.version}`) : 'Thêm quy định'}
      footer={readOnly ? <Button variant="outline" className="h-11 sm:h-9 flex-1" onClick={onClose}>Đóng</Button>
        : <><Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
          <Button className="h-11 sm:h-9 flex-1" disabled={!ok || save.isPending} onClick={submit}>{save.isPending ? 'Đang lưu…' : 'Lưu'}</Button></>}>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
      <fieldset disabled={readOnly} className="space-y-3 min-w-0">
        <div className="space-y-1"><label className="text-xs">Tên quy định <span className="text-red-500">*</span></label><Input className="h-11 sm:h-9" value={title} onChange={e => setTitle(e.target.value)} maxLength={200} /></div>
        <div className="space-y-1"><label className="text-xs">Nội dung <span className="text-red-500">*</span></label>
          <textarea rows={6} value={body} onChange={e => setBody(e.target.value)} maxLength={20000} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 outline-none disabled:bg-slate-50" /></div>
        {(changedContent || changedFacts) && !rule?.is_draft && !readOnly && (
          <label className="flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
            <input type="checkbox" className="mt-0.5" checked={bump} onChange={e => setBump(e.target.checked)} />
            <span>Đây là thay đổi cách làm — lên phiên bản {rule!.version + 1}, mọi người phải đọc và xác nhận lại, câu ôn được hỏi lại sớm. Bỏ tích nếu chỉ sửa chính tả.</span>
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><label className="text-xs flex items-center gap-1">Kho áp dụng{scoped && <span className="text-red-500">*</span>}<InfoTip tip="Để trống = mọi kho (chỉ người phụ trách toàn quốc chọn được). Kho chưa bật module thì quy định chưa hiện cho nhân viên." /></label>
            <MultiSelectFilter label="Kho" width="w-full" selected={whIds} onChange={setWhIds} options={(warehouses as { id: string; name: string }[]).map(w => ({ value: w.id, label: w.name }))} /></div>
          <div className="space-y-1"><label className="text-xs flex items-center gap-1">Chức danh<InfoTip tip="Chọn được nhiều chức danh. Để trống cả chức danh lẫn vị trí = quy định chung, áp cho mọi người ở kho đã chọn." /></label>
            <MultiSelectFilter label="Chức danh" width="w-full" selected={titleIds} onChange={setTitleIds} options={(titles as { id: string; name: string }[]).map(t => ({ value: t.id, label: t.name }))} /></div>
          <div className="space-y-1 sm:col-span-2"><label className="text-xs flex items-center gap-1">Vị trí công việc<InfoTip tip="Chọn được nhiều vị trí. Người được phân công một trong các vị trí này trong ngày sẽ được hỏi; hôm đó chưa phân công thì tính theo vị trí trong hồ sơ. Chọn cả chức danh và vị trí = đúng một trong hai là được hỏi." /></label>
            <MultiSelectFilter label="Vị trí" width="w-full" selected={skillIds} onChange={setSkillIds} options={skills.filter(s => s.is_active).map(s => ({ value: s.id, label: s.job_title ? `${s.name} (${s.job_title})` : s.name }))} /></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-[200px_1fr]">
          <div className="space-y-1"><label className="text-xs">Nhắc ở màn làm việc</label>
            <SingleSelect searchable={false} value={screen} onChange={setScreen} options={[{ value: '', label: '— Không nhắc —' }, ...RULE_SCREENS]} /></div>
          {screen && <div className="space-y-1"><label className="text-xs">Dòng nhắc (ngắn)</label><Input className="h-11 sm:h-9" value={reminder} onChange={e => setReminder(e.target.value)} maxLength={160} placeholder="Ví dụ: Kiểm date trước khi bốc" /></div>}
        </div>
        <div className="grid gap-3 grid-cols-2 sm:grid-cols-5">
          <div className="space-y-1 col-span-2 sm:col-span-1"><label className="text-xs">Loại</label><SingleSelect searchable={false} value={cat} onChange={setCat} options={[{ value: '', label: '— Chưa chọn —' }, ...cats.filter(c => c.is_active || c.id === cat).map(c => ({ value: c.id, label: c.name }))]} /></div>
          <div className="space-y-1"><label className="text-xs">Hiệu lực từ</label><Input type="date" className="h-11 sm:h-9" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} /></div>
          <div className="space-y-1"><label className="text-xs">Hết hiệu lực</label><Input type="date" className="h-11 sm:h-9" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} /></div>
          <div className="space-y-1 col-span-2 sm:col-span-1"><label className="text-xs flex items-center gap-1">Link video<InfoTip tip="Không bắt buộc. App đã tự sinh clip chữ cho mỗi ý; dán link video tự quay nếu có." /></label><Input className="h-11 sm:h-9" placeholder="https://…" value={clipUrl} maxLength={500} onChange={e => setClipUrl(e.target.value)} /></div>
          <div className="space-y-1 col-span-2 sm:col-span-1"><label className="text-xs flex items-center gap-1">Phim minh họa<InfoTip tip="Phim 3D dựng sẵn, hiện phía trên các clip ngắn của từng dòng. Phim không tự đổi theo quy định: đổi cách làm thì xem lại phim còn đúng không." /></label><SingleSelect searchable={false} value={scene} onChange={setScene} options={[{ value: '', label: 'Không có phim' }, ...SCENES.map(x => ({ value: x.value, label: x.label }))]} /></div>
        </div>
        {scene && <RuleClip key={scene} clip={null} scene={scene} />}
        <div className={`rounded-lg border p-3 space-y-2 ${draft ? 'border-amber-300 bg-amber-50/60' : 'border-slate-200'}`}>
          <label className="flex items-center gap-2 text-sm"><Switch checked={draft} onCheckedChange={setDraft} disabled={readOnly} />Bản nháp — nhân viên chưa thấy</label>
          {(draft || note) && <div className="space-y-1"><label className="text-xs flex items-center gap-1">Cần làm rõ<InfoTip tip="Ghi chỗ còn phải hỏi lại. Còn ghi chú này thì chưa phát hành được, để không đem câu sai đi hỏi mỗi ngày." /></label>
            <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} maxLength={1000} className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-sky-500 outline-none" /></div>}
          {needsReview && <p className="text-xs text-red-600">Xử lý xong thì xoá ghi chú rồi mới phát hành được.</p>}
        </div>
        <label className="flex items-center gap-2 text-sm"><Switch checked={active} onCheckedChange={setActive} disabled={readOnly} />Đang áp dụng</label>

        <RuleFactsEditor facts={facts} onChange={setFacts} readOnly={readOnly} />
        {rule && <p className="text-[11px] text-slate-400">Tạo: {rule.created_by_name} · Sửa gần nhất: {rule.updated_by_name ?? '—'} {formatDateTime(rule.updated_at)}</p>}
      </fieldset>
    </FormSheet>
  )
}

function AcksSheet({ rule, whName, onClose }: { rule: HrRule; whName: (id: string) => string; onClose: () => void }) {
  const { data, isLoading } = useRuleAcks(rule.id)
  const [only, setOnly] = useState<'all' | 'no'>('no')
  const people = (data?.people ?? []).filter(p => only === 'all' || !p.acked_at)
  return (
    <FormSheet open onClose={onClose} size="md" title={`Ai đã đọc — ${rule.title}`}
      footer={<Button variant="outline" className="h-11 sm:h-9 flex-1" onClick={onClose}>Đóng</Button>}>
      {isLoading ? <p className="text-sm text-slate-400">Đang tải…</p> : (
        <div className="space-y-2">
          <p className="text-sm">Phiên bản {data?.version}: <b>{data?.acked ?? 0}/{data?.total ?? 0}</b> người đã xác nhận.</p>
          <div className="w-44"><SingleSelect searchable={false} value={only} onChange={v => setOnly(v as 'all' | 'no')} options={[{ value: 'no', label: 'Chưa đọc' }, { value: 'all', label: 'Tất cả' }]} /></div>
          <table className="w-full text-xs border-collapse">
            <tbody>
              {people.map(p => (
                <tr key={p.id} className="border-t border-slate-100">
                  <td className="py-1.5">{p.name} <span className="text-slate-400">{p.employee_code}</span></td>
                  <td className="py-1.5 text-slate-500">{p.warehouse_id ? whName(p.warehouse_id) : ''}</td>
                  <td className="py-1.5 text-right">{p.acked_at ? <span className="text-blue-700">{formatDateTime(p.acked_at)}</span> : <StatusBadge tone="amber">Chưa đọc</StatusBadge>}</td>
                </tr>
              ))}
              {!people.length && <tr><td className="py-3 text-slate-400">Không có ai.</td></tr>}
            </tbody>
          </table>
          <p className="text-[11px] text-slate-400">Chỉ tính người ở kho đã bật module.</p>
        </div>
      )}
    </FormSheet>
  )
}

function ReportTab() {
  // Chỉ kho đã bật Quy định & KPI mới có bài ôn: mở báo cáo ra phải thấy đúng kho có số
  const { data: scopedWh = [] } = useScopedWarehouses()
  const warehouses = (scopedWh as { id: string; name: string; kpi_enabled?: boolean }[]).filter(w => w.kpi_enabled)
  const globalWh = useGlobalScopeStore(s => s.warehouseId)
  const [wh, setWh] = useState(globalWh)
  const today = TODAY()
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`)
  const [to, setTo] = useState(today)
  const whId = warehouses.find(w => w.id === wh)?.id ?? warehouses[0]?.id ?? ''
  const { data, isLoading, error } = useQuizReport({ warehouse_id: whId, from, to })
  const people = data?.people ?? []
  const asked = people.reduce((a, p) => a + p.asked, 0), correct = people.reduce((a, p) => a + p.correct, 0)
  const pct = (a: number, b: number) => (b ? `${Math.round(a / b * 100)}%` : '—')
  const cols: RtColDef[] = [{ id: 'n', label: 'Nhân viên', w: 190 }, { id: 'w', label: 'Ngày đi làm', w: 90, align: 'right' }, { id: 'd', label: 'Ngày đã ôn', w: 90, align: 'right' }, { id: 'r', label: 'Chuyên cần', w: 90, align: 'right' }, { id: 'c', label: 'Trả lời đúng', w: 90, align: 'right' }, { id: 'm', label: 'Độ thuộc', w: 90, align: 'right' }]
  const t = data?.targets
  const sum = (k: 'work_days' | 'done_days' | 'tested' | 'mastered') => people.reduce((a, p) => a + (p.score?.[k] ?? 0), 0)
  const low = (v: number | null | undefined, min: number | undefined) => (v != null && min != null && v < min ? 'text-red-600' : v == null ? 'text-slate-400' : '')
  return (
    <>
      <div className="px-3 py-1.5 border-b flex items-center gap-2 flex-wrap">
        <div className="w-44"><SingleSelect value={whId} onChange={setWh} options={warehouses.map(w => ({ value: w.id, label: w.name }))} /></div>
        <Input type="date" className="h-11 sm:h-9 w-40" value={from} max={to} onChange={e => setFrom(e.target.value)} />
        <span className="text-xs text-slate-400">→</span>
        <Input type="date" className="h-11 sm:h-9 w-40" value={to} min={from} max={today} onChange={e => setTo(e.target.value)} />
      </div>
      {error && <div className="mx-3 mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{apiErrorMessage(error)}</div>}
      <SummaryBand tiles={[
        { label: 'Người', value: people.length },
        { label: 'Chuyên cần', value: pct(sum('done_days'), sum('work_days')), tip: `Số ngày đi làm có ôn / số ngày đi làm (theo chấm công, không tính nghỉ phép, tính từ ngày kho bắt đầu ôn)${t ? `. Mốc đạt: ${t.min_diligence}%` : ''}` },
        { label: 'Trả lời đúng', value: pct(correct, asked) },
        { label: 'Độ thuộc', value: pct(sum('mastered'), sum('tested')), tip: t ? `Số ý đã trả lời đúng ${t.streak} lần liên tiếp / số ý đã được hỏi từ ${t.streak} lần. Cần ít nhất ${t.min_facts} ý mới tính cho từng người. Mốc đạt: ${t.min_mastery}%` : undefined },
      ]} />
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4 space-y-3">
        <ResizableTable storageKey="hr_quiz_report_cols_v2" cols={cols}>
          <TableBody>
            {isLoading ? <TableEmptyRow colSpan={cols.length}>Đang tải…</TableEmptyRow>
              : !people.length ? <TableEmptyRow colSpan={cols.length}>Chưa có lượt ôn trong khoảng ngày</TableEmptyRow>
              : people.map(p => (
                <TableRow key={p.employee_id} className="text-[11px]">
                  <TableCell className="px-2 py-1.5 whitespace-nowrap sticky left-0 bg-white truncate">{p.name ?? '—'} <span className="text-slate-400">{p.employee_code}</span></TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums">{p.score?.work_days || '—'}</TableCell>
                  <TableCell className={`px-2 py-1.5 whitespace-nowrap text-right tabular-nums ${p.served ? '' : 'text-red-600'}`}>{p.served ? p.done : 'Chưa mở'}</TableCell>
                  <TableCell className={`px-2 py-1.5 whitespace-nowrap text-right tabular-nums ${low(p.score?.diligence, t?.min_diligence)}`} title={p.score?.work_days ? `Ôn ${p.score.done_days} trong ${p.score.work_days} ngày đi làm` : 'Chưa có chấm công trong khoảng này'}>{fmtPct(p.score?.diligence)}</TableCell>
                  <TableCell className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums">{pct(p.correct, p.asked)}</TableCell>
                  <TableCell className={`px-2 py-1.5 whitespace-nowrap text-right tabular-nums ${low(p.score?.mastery, t?.min_mastery)}`} title={p.score ? `Thuộc ${p.score.mastered} trong ${p.score.tested} ý đã hỏi đủ lần` : ''}>{fmtPct(p.score?.mastery)}</TableCell>
                </TableRow>
              ))}
          </TableBody>
        </ResizableTable>
        {(data?.questions.length ?? 0) > 0 && (
          <div className="px-3">
            <p className="text-xs font-semibold text-slate-600 mb-1">Câu hay sai nhất <span className="font-normal text-slate-400">— thường là quy định viết khó hiểu hoặc khó làm</span></p>
            <table className="w-full text-xs border-collapse">
              <tbody>{data!.questions.slice(0, 15).map(qq => (
                <tr key={qq.question_id} className="border-t border-slate-100"><td className="py-1.5">{qq.question}</td><td className="py-1.5 text-right tabular-nums whitespace-nowrap text-red-600">sai {qq.wrong}/{qq.asked}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <p className="px-3 text-[11px] text-slate-400">Từ {formatDate(from)} đến {formatDate(to)}.</p>
      </div>
    </>
  )
}
