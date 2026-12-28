// Tab Cấu hình của KPI nhân viên (19/12/2026). User chốt: "chỉ hard code cái khung" — mọi con số sửa ở đây:
// kho bật module · bộ tiêu chí theo chức danh (nhóm + trọng số + tiêu chí + mức mặc định) · KPI nhóm (chức danh + chỉ tiêu + mốc)
// · bộ luật theo tháng hiệu lực (mức lỗi, điểm nhóm, khen, thưởng, trừ kỳ, mốc xếp loại, ôn đầu ca).
import { useState } from 'react'
import { Copy, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { FormSheet } from '@/components/shared/FormSheet'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { MultiSelectFilter } from '@/components/shared/MultiSelectFilter'
import { SettingsGroup, SettingRow } from '@/components/shared/SettingRow'
import { InfoTip } from '@/components/shared/InfoTip'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import { useSharedEdit } from '@/hooks/useSharedEdit'
import { apiErrorMessage } from '@/utils/apiError'
import { useKpiConfigMutations, type KpiConfig, type CriteriaSet, type KpiTeam, type Ruleset, type KpiParams, type QuizScoreRule } from '@/api/staffKpi'

const errBox = (e: string | null) => e && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{e}</div>
const numOr = (s: string, d: number) => (s.trim() === '' || !Number.isFinite(Number(s)) ? d : Number(s))

export function KpiConfigTab({ cfg }: { cfg: KpiConfig }) {
  const m = useKpiConfigMutations()
  const sharedOk = useSharedEdit()   // bộ luật, bộ tiêu chí áp cho mọi kho ⇒ phạm vi Toàn quốc mới sửa (28/12)
  const [err, setErr] = useState<string | null>(null)
  const [editSet, setEditSet] = useState<CriteriaSet | 'new' | null>(null)
  const [editTeam, setEditTeam] = useState<KpiTeam | 'new' | null>(null)
  const [editRs, setEditRs] = useState<{ rs: Ruleset | null; copyOf?: Ruleset } | null>(null)
  const titleName = (id: string) => cfg.job_titles.find(t => t.id === id)?.name ?? '—'
  const whName = (id: string) => cfg.warehouses.find(w => w.id === id)?.name ?? '—'

  async function del(kind: 'set' | 'team' | 'rs', id: string, name: string) {
    const ok = await confirmDialog({ title: `Xóa "${name}"?`, body: kind === 'team' ? 'Nhóm đã có kết quả thì chỉ tắt, không xóa.' : undefined, confirmLabel: 'Xóa', danger: true })
    if (ok === null) return
    setErr(null)
    try { await (kind === 'set' ? m.deleteSet : kind === 'team' ? m.deleteTeam : m.deleteRuleset).mutateAsync(id) } catch (e) { setErr(apiErrorMessage(e)) }
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto p-3 pb-20 lg:pb-4 space-y-3">
      {errBox(err)}
      <div className="grid gap-3 xl:grid-cols-2">
        <SettingsGroup title="Kho áp dụng" scope="hr.kpiEnabled" tip="Kho chưa bật thì nhân viên ở đó không thấy ôn đầu ca, quy định hay KPI; bảng chấm công cũng không có dấu ôn.">
          {cfg.warehouses.map(w => (
            <SettingRow key={w.id} label={w.name} control={
              <Switch checked={w.kpi_enabled} disabled={m.setEnabled.isPending}
                onCheckedChange={async v => { setErr(null); try { await m.setEnabled.mutateAsync({ id: w.id, enabled: v }) } catch (e) { setErr(apiErrorMessage(e)) } }} />} />
          ))}
        </SettingsGroup>

        <SettingsGroup title="Bộ luật chấm điểm" scope="hr.kpiRulesets" tip="Mỗi bộ luật áp từ tháng hiệu lực trở đi, tới khi có bộ luật mới hơn. Đổi luật năm sau thì nhân bản bộ cũ rồi sửa — tháng đã qua giữ nguyên luật cũ.">
          {[...cfg.rulesets].sort((a, b) => b.effective_from.localeCompare(a.effective_from)).map(r => (
            <SettingRow key={r.id} label={r.name} desc={`Áp từ tháng ${r.effective_from} · ${r.params.levels.map(l => `${l.name} ${l.pct}%`).join(' · ')}`} control={sharedOk('hr.kpiRulesets') &&
              <div className="flex items-center gap-1">
                <IconBtn label="Sửa" icon={Pencil} onClick={() => setEditRs({ rs: r })} />
                <IconBtn label="Nhân bản" icon={Copy} onClick={() => setEditRs({ rs: null, copyOf: r })} />
                <IconBtn label="Xóa" icon={Trash2} danger onClick={() => void del('rs', r.id, r.name)} />
              </div>} />
          ))}
        </SettingsGroup>
      </div>

      <SettingsGroup scope="hr.kpiCriteria" title={<span className="flex items-center gap-2">Bộ tiêu chí theo chức danh {sharedOk('hr.kpiCriteria') && <Button size="sm" variant="outline" className="h-7" onClick={() => setEditSet('new')}><Plus className="h-3.5 w-3.5 mr-1" />Thêm bộ tiêu chí</Button>}</span>}
        tip="Mỗi chức danh thuộc tối đa một bộ. Điểm tuân thủ chia cho các nhóm theo trọng số; mỗi tiêu chí có mức mặc định khi vô ý.">
        {!cfg.criteria_sets.length && <p className="text-xs text-slate-400 px-1">Chưa có bộ tiêu chí nào.</p>}
        {cfg.criteria_sets.map(s => (
          <SettingRow key={s.id} label={<span className="flex items-center gap-1.5">{s.name}{!s.is_active && <StatusBadge tone="slate">Tắt</StatusBadge>}</span>}
            desc={`${s.title_ids.map(titleName).join(', ') || 'Chưa gắn chức danh'} · ${s.groups.map(g => `${g.name} ${g.weight}`).join(' · ')}`}
            control={sharedOk('hr.kpiCriteria') && <div className="flex items-center gap-1"><IconBtn label="Sửa" icon={Pencil} onClick={() => setEditSet(s)} /><IconBtn label="Xóa" icon={Trash2} danger onClick={() => void del('set', s.id, s.name)} /></div>} />
        ))}
      </SettingsGroup>

      <SettingsGroup scope="hr.kpiTeams" title={<span className="flex items-center gap-2">KPI nhóm <Button size="sm" variant="outline" className="h-7" onClick={() => setEditTeam('new')}><Plus className="h-3.5 w-3.5 mr-1" />Thêm nhóm</Button></span>}
        tip="KPI nhóm của nhóm nào chỉ tính cho người thuộc nhóm đó. Nhóm đạt khi mọi chỉ tiêu đạt mốc.">
        {!cfg.teams.length && <p className="text-xs text-slate-400 px-1">Chưa có nhóm nào.</p>}
        {cfg.teams.map(t => (
          <SettingRow key={t.id} label={<span className="flex items-center gap-1.5">{t.name}{!t.is_active && <StatusBadge tone="slate">Tắt</StatusBadge>}</span>}
            desc={`${whName(t.warehouse_id)} · ${t.title_ids.map(titleName).join(', ') || 'Chưa gắn chức danh'} · ${t.metrics.map(x => `${x.name} ${OPS.find(o => o.value === x.op)?.label} ${x.threshold}${x.unit ? ` ${x.unit}` : ''}`).join(' · ')}`}
            control={<div className="flex items-center gap-1"><IconBtn label="Sửa" icon={Pencil} onClick={() => setEditTeam(t)} /><IconBtn label="Xóa" icon={Trash2} danger onClick={() => void del('team', t.id, t.name)} /></div>} />
        ))}
      </SettingsGroup>

      {editSet && <CriteriaSetSheet cfg={cfg} set={editSet === 'new' ? null : editSet} onClose={() => setEditSet(null)} />}
      {editTeam && <TeamSheet cfg={cfg} team={editTeam === 'new' ? null : editTeam} onClose={() => setEditTeam(null)} />}
      {editRs && <RulesetSheet rs={editRs.rs} copyOf={editRs.copyOf} onClose={() => setEditRs(null)} />}
    </div>
  )
}

// Ô số đặt ngoài thân component cha: định nghĩa bên trong sẽ bị dựng lại mỗi lần gõ và mất con trỏ
function N({ v, on, step = 1, w = 'w-20' }: { v: number; on: (n: number) => void; step?: number; w?: string }) {
  const [txt, setTxt] = useState(String(v))
  return <Input type="number" step={step} className={`h-11 sm:h-9 text-right ${w}`} value={txt}
    onChange={e => { setTxt(e.target.value); on(numOr(e.target.value, 0)) }} />
}

function IconBtn({ label, icon: Icon, onClick, danger }: { label: string; icon: typeof Pencil; onClick: () => void; danger?: boolean }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} className={`px-1.5 py-1 rounded ${danger ? 'text-red-600 hover:bg-red-50' : 'text-slate-600 hover:bg-slate-100'}`}><Icon className="h-3.5 w-3.5" /></button>
}

// ── Bộ tiêu chí ──
type GDraft = { id?: string; name: string; weight: string; criteria: { id?: string; name: string; default_level: string; rule_id: string | null; is_other: boolean; is_active: boolean }[] }
function CriteriaSetSheet({ cfg, set, onClose }: { cfg: KpiConfig; set: CriteriaSet | null; onClose: () => void }) {
  const { saveSet } = useKpiConfigMutations()
  const levels = [...cfg.rulesets].sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0]?.params.levels ?? []
  const [name, setName] = useState(set?.name ?? '')
  const [active, setActive] = useState(set?.is_active ?? true)
  const [titles, setTitles] = useState<string[]>(set?.title_ids ?? [])
  const [groups, setGroups] = useState<GDraft[]>(() => set?.groups.map(g => ({ id: g.id, name: g.name, weight: String(g.weight), criteria: g.criteria.map(c => ({ id: c.id, name: c.name, default_level: c.default_level, rule_id: c.rule_id, is_other: c.is_other, is_active: c.is_active })) }))
    ?? [{ name: 'Quy trình', weight: '1', criteria: [] }])
  const [err, setErr] = useState<string | null>(null)
  const sumW = groups.reduce((a, g) => a + numOr(g.weight, 0), 0)
  const upd = (i: number, f: (g: GDraft) => GDraft) => setGroups(gs => gs.map((g, k) => k === i ? f(g) : g))
  const usedElsewhere = new Set(cfg.criteria_sets.filter(s => s.id !== set?.id && s.is_active).flatMap(s => s.title_ids))

  async function save() {
    setErr(null)
    try {
      await saveSet.mutateAsync({ id: set?.id, body: {
        name: name.trim(), is_active: active, title_ids: titles,
        groups: groups.map(g => ({ ...(g.id ? { id: g.id } : {}), name: g.name.trim(), weight: numOr(g.weight, 0),
          criteria: g.criteria.filter(c => c.name.trim()).map(c => ({ ...(c.id ? { id: c.id } : {}), name: c.name.trim(), default_level: c.default_level, rule_id: c.rule_id, is_other: c.is_other, is_active: c.is_active })) })),
      } })
      onClose()
    } catch (e) { setErr(apiErrorMessage(e)) }
  }
  return (
    <FormSheet open onClose={onClose} size="lg" title={set ? `Sửa bộ tiêu chí — ${set.name}` : 'Thêm bộ tiêu chí'}
      footer={<><Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
        <Button className="h-11 sm:h-9 flex-1" disabled={!name.trim() || !groups.length || saveSet.isPending} onClick={save}>{saveSet.isPending ? 'Đang lưu…' : 'Lưu'}</Button></>}>
      {errBox(err)}
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <div className="space-y-1"><label className="text-xs">Tên bộ <span className="text-red-500">*</span></label><Input className="h-11 sm:h-9" value={name} onChange={e => setName(e.target.value)} maxLength={120} /></div>
          <label className="flex items-center gap-2 text-sm sm:pt-5"><Switch checked={active} onCheckedChange={setActive} />Đang dùng</label>
        </div>
        <div className="space-y-1"><label className="text-xs">Chức danh áp dụng</label>
          <MultiSelectFilter label="Chức danh" width="w-full" selected={titles} onChange={setTitles}
            options={cfg.job_titles.filter(t => !usedElsewhere.has(t.id) || titles.includes(t.id)).map(t => ({ value: t.id, label: t.name }))} /></div>
        <p className={`text-xs ${Math.abs(sumW - 1) > 1e-6 ? 'text-amber-700' : 'text-slate-500'}`}>Tổng trọng số: {sumW.toLocaleString('vi-VN')} {Math.abs(sumW - 1) > 1e-6 && '(app tự chia theo tỉ lệ; nên để tổng = 1 cho dễ đọc)'}</p>
        {groups.map((g, i) => (
          <div key={i} className="rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="grid grid-cols-[1fr_90px_auto] gap-2 items-end">
              <div className="space-y-1"><label className="text-xs">Nhóm</label><Input className="h-11 sm:h-9" value={g.name} onChange={e => upd(i, x => ({ ...x, name: e.target.value }))} /></div>
              <div className="space-y-1"><label className="text-xs">Trọng số</label><Input className="h-11 sm:h-9 text-right" type="number" step="0.05" min={0} max={1} value={g.weight} onChange={e => upd(i, x => ({ ...x, weight: e.target.value }))} /></div>
              <IconBtn label="Bỏ nhóm" icon={Trash2} danger onClick={() => setGroups(gs => gs.filter((_, k) => k !== i))} />
            </div>
            {g.criteria.map((c, j) => (
              <div key={j} className="grid grid-cols-1 sm:grid-cols-[1fr_130px_160px_auto] gap-2 items-center border-t border-slate-100 pt-2">
                <Input className="h-11 sm:h-9" placeholder="Tiêu chí" value={c.name} onChange={e => upd(i, x => ({ ...x, criteria: x.criteria.map((y, k) => k === j ? { ...y, name: e.target.value } : y) }))} />
                <SingleSelect searchable={false} value={c.default_level} onChange={v => upd(i, x => ({ ...x, criteria: x.criteria.map((y, k) => k === j ? { ...y, default_level: v } : y) }))} options={levels.map(l => ({ value: l.code, label: l.name }))} />
                <SingleSelect value={c.rule_id ?? ''} placeholder="Gắn quy định" onChange={v => upd(i, x => ({ ...x, criteria: x.criteria.map((y, k) => k === j ? { ...y, rule_id: v || null } : y) }))}
                  options={[{ value: '', label: '— Không gắn —' }, ...cfg.rules.filter(r => r.is_active).map(r => ({ value: r.id, label: r.title }))]} />
                <div className="flex items-center gap-1">
                  <label className="flex items-center gap-1 text-[11px] text-slate-500" title="Tiêu chí 'khác': người ghi phải mô tả sự việc"><input type="checkbox" checked={c.is_other} onChange={e => upd(i, x => ({ ...x, criteria: x.criteria.map((y, k) => k === j ? { ...y, is_other: e.target.checked } : y) }))} />khác</label>
                  <IconBtn label="Bỏ tiêu chí" icon={X} onClick={() => upd(i, x => ({ ...x, criteria: x.criteria.filter((_, k) => k !== j) }))} />
                </div>
              </div>
            ))}
            <Button size="sm" variant="outline" className="h-8" onClick={() => upd(i, x => ({ ...x, criteria: [...x.criteria, { name: '', default_level: levels[0]?.code ?? '', rule_id: null, is_other: false, is_active: true }] }))}><Plus className="h-3.5 w-3.5 mr-1" />Thêm tiêu chí</Button>
          </div>
        ))}
        <Button variant="outline" className="h-9" onClick={() => setGroups(gs => [...gs, { name: '', weight: '0', criteria: [] }])}><Plus className="h-4 w-4 mr-1" />Thêm nhóm</Button>
      </div>
    </FormSheet>
  )
}

// ── KPI nhóm ──
const OPS = [{ value: 'le', label: '≤' }, { value: 'lt', label: '<' }, { value: 'ge', label: '≥' }, { value: 'gt', label: '>' }]
type MDraft = { id?: string; name: string; unit: string; op: 'le' | 'lt' | 'ge' | 'gt'; threshold: string }
function TeamSheet({ cfg, team, onClose }: { cfg: KpiConfig; team: KpiTeam | null; onClose: () => void }) {
  const { saveTeam } = useKpiConfigMutations()
  const [wh, setWh] = useState(team?.warehouse_id ?? cfg.warehouses.find(w => w.kpi_enabled)?.id ?? '')
  const [name, setName] = useState(team?.name ?? '')
  const [active, setActive] = useState(team?.is_active ?? true)
  const [titles, setTitles] = useState<string[]>(team?.title_ids ?? [])
  const [metrics, setMetrics] = useState<MDraft[]>(() => team?.metrics.map(x => ({ id: x.id, name: x.name, unit: x.unit ?? '', op: x.op, threshold: String(x.threshold) })) ?? [{ name: '', unit: '', op: 'le', threshold: '' }])
  const [err, setErr] = useState<string | null>(null)
  const ok = !!wh && !!name.trim() && metrics.length > 0 && metrics.every(x => x.name.trim() && x.threshold.trim() !== '' && Number.isFinite(Number(x.threshold)))
  async function save() {
    setErr(null)
    try {
      await saveTeam.mutateAsync({ id: team?.id, body: { warehouse_id: wh, name: name.trim(), is_active: active, title_ids: titles,
        metrics: metrics.map(x => ({ ...(x.id ? { id: x.id } : {}), name: x.name.trim(), unit: x.unit.trim() || null, op: x.op, threshold: Number(x.threshold) })) } })
      onClose()
    } catch (e) { setErr(apiErrorMessage(e)) }
  }
  return (
    <FormSheet open onClose={onClose} size="md" title={team ? `Sửa nhóm — ${team.name}` : 'Thêm nhóm KPI'}
      footer={<><Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
        <Button className="h-11 sm:h-9 flex-1" disabled={!ok || saveTeam.isPending} onClick={save}>{saveTeam.isPending ? 'Đang lưu…' : 'Lưu'}</Button></>}>
      {errBox(err)}
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><label className="text-xs">Kho <span className="text-red-500">*</span></label><SingleSelect value={wh} onChange={setWh} options={cfg.warehouses.map(w => ({ value: w.id, label: w.name }))} /></div>
          <div className="space-y-1"><label className="text-xs">Tên nhóm <span className="text-red-500">*</span></label><Input className="h-11 sm:h-9" value={name} onChange={e => setName(e.target.value)} maxLength={120} /></div>
        </div>
        <div className="space-y-1"><label className="text-xs">Chức danh thuộc nhóm</label>
          <MultiSelectFilter label="Chức danh" width="w-full" selected={titles} onChange={setTitles} options={cfg.job_titles.map(t => ({ value: t.id, label: t.name }))} /></div>
        <label className="flex items-center gap-2 text-sm"><Switch checked={active} onCheckedChange={setActive} />Đang dùng</label>
        <p className="text-xs font-semibold text-slate-600">Chỉ tiêu (đạt khi mọi chỉ tiêu đạt mốc)</p>
        {metrics.map((x, i) => (
          <div key={i} className="grid grid-cols-[1fr_70px_64px_90px_auto] gap-2 items-center">
            <Input className="h-11 sm:h-9" placeholder="Chỉ tiêu" value={x.name} onChange={e => setMetrics(ms => ms.map((y, k) => k === i ? { ...y, name: e.target.value } : y))} />
            <Input className="h-11 sm:h-9" placeholder="ĐVT" value={x.unit} onChange={e => setMetrics(ms => ms.map((y, k) => k === i ? { ...y, unit: e.target.value } : y))} />
            <SingleSelect searchable={false} value={x.op} onChange={v => setMetrics(ms => ms.map((y, k) => k === i ? { ...y, op: v as MDraft['op'] } : y))} options={OPS} />
            <Input className="h-11 sm:h-9 text-right" type="number" placeholder="Mốc" value={x.threshold} onChange={e => setMetrics(ms => ms.map((y, k) => k === i ? { ...y, threshold: e.target.value } : y))} />
            <IconBtn label="Bỏ" icon={X} onClick={() => setMetrics(ms => ms.filter((_, k) => k !== i))} />
          </div>
        ))}
        <Button size="sm" variant="outline" className="h-8" onClick={() => setMetrics(ms => [...ms, { name: '', unit: '', op: 'le', threshold: '' }])}><Plus className="h-3.5 w-3.5 mr-1" />Thêm chỉ tiêu</Button>
      </div>
    </FormSheet>
  )
}

// ── Bộ luật: form có cấu trúc cho mọi tham số (không phải JSON) ──
function RulesetSheet({ rs, copyOf, onClose }: { rs: Ruleset | null; copyOf?: Ruleset; onClose: () => void }) {
  const { saveRuleset } = useKpiConfigMutations()
  const src = rs ?? copyOf
  const [name, setName] = useState(rs?.name ?? (copyOf ? `${copyOf.name} (bản sao)` : ''))
  const [from, setFrom] = useState(rs?.effective_from ?? '')
  const [p, setP] = useState<KpiParams>(() => structuredClone(src?.params ?? DEFAULT_PARAMS))
  const [err, setErr] = useState<string | null>(null)
  const set = <K extends keyof KpiParams>(k: K, v: KpiParams[K]) => setP(s => ({ ...s, [k]: v }))
  const qs = p.quiz.score ?? DEFAULT_QUIZ_SCORE
  const setQs = (v: Partial<QuizScoreRule>) => set('quiz', { ...p.quiz, score: { ...qs, ...v } })
  async function save() {
    setErr(null)
    try { await saveRuleset.mutateAsync({ id: rs?.id, body: { name: name.trim(), effective_from: from, params: p } }); onClose() }
    catch (e) { setErr(apiErrorMessage(e)) }
  }
  return (
    <FormSheet open onClose={onClose} size="xl" title={rs ? `Sửa bộ luật — ${rs.name}` : 'Thêm bộ luật'}
      footer={<><Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
        <Button className="h-11 sm:h-9 flex-1" disabled={!name.trim() || !/^\d{4}-(0[1-9]|1[0-2])$/.test(from) || saveRuleset.isPending} onClick={save}>{saveRuleset.isPending ? 'Đang lưu…' : 'Lưu'}</Button></>}>
      {errBox(err)}
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><label className="text-xs">Tên bộ luật <span className="text-red-500">*</span></label><Input className="h-11 sm:h-9" value={name} onChange={e => setName(e.target.value)} maxLength={120} /></div>
          <div className="space-y-1"><label className="text-xs flex items-center gap-1">Áp từ tháng <span className="text-red-500">*</span><InfoTip tip="Dạng NĂM-THÁNG, ví dụ 2027-01. Tháng đã chốt không đổi theo bộ luật mới." /></label><Input className="h-11 sm:h-9" placeholder="2027-01" value={from} onChange={e => setFrom(e.target.value.trim())} /></div>
        </div>
        <div className="grid gap-3 xl:grid-cols-2">
          <SettingsGroup title="Mức lỗi" tip="Thứ tự từ nhẹ đến nặng — cố ý / tái phạm đẩy lên các bậc phía dưới. % là phần điểm của nhóm tiêu chí bị trừ.">
            {p.levels.map((l, i) => (
              <div key={i} className="grid grid-cols-[70px_1fr_80px_auto_auto] gap-2 items-center py-1">
                <Input className="h-11 sm:h-9 uppercase" value={l.code} onChange={e => set('levels', p.levels.map((x, k) => k === i ? { ...x, code: e.target.value.toUpperCase() } : x))} />
                <Input className="h-11 sm:h-9" value={l.name} onChange={e => set('levels', p.levels.map((x, k) => k === i ? { ...x, name: e.target.value } : x))} />
                <div className="flex items-center gap-1"><N v={l.pct} w="w-16" on={n => set('levels', p.levels.map((x, k) => k === i ? { ...x, pct: n } : x))} /><span className="text-xs">%</span></div>
                <label className="flex items-center gap-1 text-[11px] text-slate-600 whitespace-nowrap"><input type="checkbox" checked={l.needs_approval} onChange={e => set('levels', p.levels.map((x, k) => k === i ? { ...x, needs_approval: e.target.checked } : x))} />cần duyệt</label>
                <IconBtn label="Bỏ" icon={X} onClick={() => set('levels', p.levels.filter((_, k) => k !== i))} />
              </div>
            ))}
            <Button size="sm" variant="outline" className="h-8" onClick={() => set('levels', [...p.levels, { code: '', name: '', pct: 0, needs_approval: false }])}><Plus className="h-3.5 w-3.5 mr-1" />Thêm mức</Button>
          </SettingsGroup>
          <SettingsGroup title="Cố ý và tái phạm">
            <SettingRow label="Cố ý tăng thêm" desc="Số bậc mức lỗi" control={<N v={p.escalation.intentional_steps} on={n => set('escalation', { ...p.escalation, intentional_steps: n })} />} />
            <SettingRow label="Thời hạn tái phạm" desc="Số ngày; 0 = không xét tái phạm" control={<N v={p.escalation.repeat_window_days} on={n => set('escalation', { ...p.escalation, repeat_window_days: n })} />} />
            <SettingRow label="Mỗi lần tái phạm tăng" desc="Số bậc mức lỗi" control={<N v={p.escalation.repeat_steps} on={n => set('escalation', { ...p.escalation, repeat_steps: n })} />} />
            <SettingRow label="Hạn gửi giải trình" desc="Số ngày sau khi ghi lỗi; 0 = tắt" control={<N v={p.feedback_days} on={n => set('feedback_days', n)} />} />
          </SettingsGroup>
          <SettingsGroup title="Điểm tháng" tip="Tháng không lỗi = 100 (gồm điểm KPI nhóm nếu người đó thuộc nhóm). Khen và thưởng cộng thêm.">
            <SettingRow label="Điểm KPI nhóm" desc="Trích từ 100; người không thuộc nhóm có đủ 100 cho tuân thủ" control={<N v={p.team_points} on={n => set('team_points', n)} />} />
            <SettingRow label="Mỗi lần khen" desc="Điểm cộng" control={<N v={p.commend.points} on={n => set('commend', { ...p.commend, points: n })} />} />
            <SettingRow label="Số lần khen tính tối đa / tháng" control={<N v={p.commend.max_per_month} on={n => set('commend', { ...p.commend, max_per_month: n })} />} />
            <SettingRow label="Khen cần duyệt" control={<Switch checked={p.commend.needs_approval} onCheckedChange={v => set('commend', { ...p.commend, needs_approval: v })} />} />
            <SettingRow label="Lý do khen gợi ý" desc="Mỗi dòng một lý do">
              <textarea rows={3} className="w-full rounded-md border border-slate-300 px-2 py-1 text-xs" value={p.commend.reasons.join('\n')} onChange={e => set('commend', { ...p.commend, reasons: e.target.value.split('\n').map(s => s.trim()).filter(Boolean) })} />
            </SettingRow>
          </SettingsGroup>
          <SettingsGroup title="Thưởng năng lực">
            <SettingRow label="Cách chấm" control={<div className="w-44"><SingleSelect searchable={false} value={p.bonus.mode} onChange={v => set('bonus', { ...p.bonus, mode: v as 'flat' | 'criteria' })} options={[{ value: 'flat', label: 'Một mức cố định' }, { value: 'criteria', label: 'Theo tiêu chí' }]} /></div>} />
            {p.bonus.mode === 'flat'
              ? <SettingRow label="Điểm thưởng" control={<N v={p.bonus.flat_points} step={0.1} on={n => set('bonus', { ...p.bonus, flat_points: n })} />} />
              : <>
                <SettingRow label="Mỗi tiêu chí đạt" desc="Điểm" control={<N v={p.bonus.points_each} step={0.1} on={n => set('bonus', { ...p.bonus, points_each: n })} />} />
                <SettingRow label="Tối đa" desc="Điểm" control={<N v={p.bonus.max_points} step={0.1} on={n => set('bonus', { ...p.bonus, max_points: n })} />} />
                <SettingRow label="Tiêu chí thưởng">
                  {p.bonus.criteria.map((x, i) => (
                    <div key={i} className="grid grid-cols-[90px_1fr_auto] gap-2 py-0.5">
                      <Input className="h-11 sm:h-9 uppercase" value={x.code} onChange={e => set('bonus', { ...p.bonus, criteria: p.bonus.criteria.map((y, k) => k === i ? { ...y, code: e.target.value.toUpperCase() } : y) })} />
                      <Input className="h-11 sm:h-9" value={x.name} onChange={e => set('bonus', { ...p.bonus, criteria: p.bonus.criteria.map((y, k) => k === i ? { ...y, name: e.target.value } : y) })} />
                      <IconBtn label="Bỏ" icon={X} onClick={() => set('bonus', { ...p.bonus, criteria: p.bonus.criteria.filter((_, k) => k !== i) })} />
                    </div>
                  ))}
                  <Button size="sm" variant="outline" className="h-8 mt-1" onClick={() => set('bonus', { ...p.bonus, criteria: [...p.bonus.criteria, { code: '', name: '' }] })}><Plus className="h-3.5 w-3.5 mr-1" />Thêm tiêu chí</Button>
                </SettingRow>
              </>}
            <SettingRow label="Có lỗi trong tháng thì mất thưởng" control={<Switch checked={p.bonus.requires_no_violation} onCheckedChange={v => set('bonus', { ...p.bonus, requires_no_violation: v })} />} />
            <SettingRow label="Nhóm không đạt thì mất thưởng" control={<Switch checked={p.bonus.requires_team_met} onCheckedChange={v => set('bonus', { ...p.bonus, requires_team_met: v })} />} />
            <SettingRow label="Cộng cùng lời khen" desc="Tắt = tháng có khen thì không cộng thưởng" control={<Switch checked={p.bonus.allow_with_commend} onCheckedChange={v => set('bonus', { ...p.bonus, allow_with_commend: v })} />} />
          </SettingsGroup>
          <SettingsGroup title="Điểm quý / năm" tip="Điểm kỳ = trung bình các tháng − phần trừ theo lỗi nặng + bù theo lời khen.">
            <SettingRow label="Cách trừ" control={<div className="w-44"><SingleSelect searchable={false} value={p.period.deduction_mode} onChange={v => set('period', { ...p.period, deduction_mode: v as 'per_occurrence' | 'tiers' })} options={[{ value: 'per_occurrence', label: 'Theo từng lần' }, { value: 'tiers', label: 'Theo bậc (kiểu 2026)' }]} /></div>} />
            {p.period.deduction_mode === 'per_occurrence'
              ? p.levels.map(l => <SettingRow key={l.code} label={`Mỗi lần ${l.name}`} desc="Điểm trừ vào điểm kỳ" control={<N v={p.period.per_occurrence[l.code] ?? 0} on={n => set('period', { ...p.period, per_occurrence: { ...p.period.per_occurrence, [l.code]: n } })} />} />)
              : <SettingRow label="Bậc trừ" desc="Có đủ các mức đã chọn thì trừ — lấy bậc lớn nhất">
                {p.period.tiers.map((t, i) => (
                  <div key={i} className="grid grid-cols-[1fr_80px_auto] gap-2 py-0.5 items-center">
                    <MultiSelectFilter label="Cần có" width="w-full" selected={t.requires} onChange={v => set('period', { ...p.period, tiers: p.period.tiers.map((x, k) => k === i ? { ...x, requires: v } : x) })} options={p.levels.map(l => ({ value: l.code, label: l.name }))} />
                    <N v={t.amount} on={n => set('period', { ...p.period, tiers: p.period.tiers.map((x, k) => k === i ? { ...x, amount: n } : x) })} />
                    <IconBtn label="Bỏ" icon={X} onClick={() => set('period', { ...p.period, tiers: p.period.tiers.filter((_, k) => k !== i) })} />
                  </div>
                ))}
                <Button size="sm" variant="outline" className="h-8 mt-1" onClick={() => set('period', { ...p.period, tiers: [...p.period.tiers, { requires: [], amount: 0 }] })}><Plus className="h-3.5 w-3.5 mr-1" />Thêm bậc</Button>
              </SettingRow>}
            <SettingRow label="Mỗi lần khen bù" desc="Điểm cộng vào điểm kỳ" control={<N v={p.period.commend_offset} on={n => set('period', { ...p.period, commend_offset: n })} />} />
            <SettingRow label="Xếp loại chính thức theo" control={<div className="w-32"><SingleSelect searchable={false} value={p.official_period} onChange={v => set('official_period', v as 'year' | 'quarter')} options={[{ value: 'year', label: 'Năm' }, { value: 'quarter', label: 'Quý' }]} /></div>} />
          </SettingsGroup>
          <SettingsGroup title="Mốc xếp loại" tip="Điểm kỳ đạt mốc nào thì được loại đó; dưới mốc thấp nhất là loại kế dưới.">
            {[...p.rating].map((r, i) => (
              <div key={i} className="grid grid-cols-[auto_70px_auto_90px_auto] gap-2 items-center py-1">
                <span className="text-xs">Loại</span>
                <N v={r.grade} w="w-16" on={n => set('rating', p.rating.map((x, k) => k === i ? { ...x, grade: n } : x))} />
                <SingleSelect searchable={false} value={r.inclusive ? 'ge' : 'gt'} onChange={v => set('rating', p.rating.map((x, k) => k === i ? { ...x, inclusive: v === 'ge' } : x))} options={[{ value: 'ge', label: '≥' }, { value: 'gt', label: '>' }]} />
                <N v={r.min} step={0.01} w="w-24" on={n => set('rating', p.rating.map((x, k) => k === i ? { ...x, min: n } : x))} />
                <IconBtn label="Bỏ" icon={X} onClick={() => set('rating', p.rating.filter((_, k) => k !== i))} />
              </div>
            ))}
            <Button size="sm" variant="outline" className="h-8" onClick={() => set('rating', [...p.rating, { grade: 1, min: 0, inclusive: true }])}><Plus className="h-3.5 w-3.5 mr-1" />Thêm mốc</Button>
          </SettingsGroup>
          <SettingsGroup title="Ôn đầu ca">
            <SettingRow label="Số câu mỗi ca" control={<N v={p.quiz.per_shift} on={n => set('quiz', { ...p.quiz, per_shift: n })} />} />
            <SettingRow label="Số đáp án mỗi câu" desc="Đáp án sai rút ngẫu nhiên, mỗi lần một khác" control={<N v={p.quiz.options ?? 4} on={n => set('quiz', { ...p.quiz, options: n })} />} />
            <SettingRow label="Ngày nào cũng có bài" desc="Hết câu tới hạn thì ôn sớm câu gần hạn nhất" control={<Switch checked={p.quiz.always_fill ?? true} onCheckedChange={v => set('quiz', { ...p.quiz, always_fill: v })} />} />
            <SettingRow label="Trả lời sai thì hỏi lại sau" desc="Số ngày" control={<N v={p.quiz.wrong_retry_days} on={n => set('quiz', { ...p.quiz, wrong_retry_days: n })} />} />
            <SettingRow label="Giãn cách khi trả lời đúng" desc="Số ngày, cách nhau bằng dấu phẩy">
              <Input className="h-11 sm:h-9" value={p.quiz.spacing_days.join(', ')} onChange={e => set('quiz', { ...p.quiz, spacing_days: e.target.value.split(/[,\s]+/).map(Number).filter(n => Number.isInteger(n) && n > 0) })} />
            </SettingRow>
            <SettingRow label="Quy định vừa vi phạm: ưu tiên tới khi đúng" desc="Số lần trả lời đúng" control={<N v={p.quiz.priority_correct_needed} on={n => set('quiz', { ...p.quiz, priority_correct_needed: n })} />} />
          </SettingsGroup>
          <SettingsGroup title="Đánh giá kết quả ôn" tip="Chuyên cần = số ngày đi làm có ôn / số ngày đi làm. Độ thuộc = số ý trả lời đúng liên tiếp đủ lần / số ý đã hỏi đủ lần. Chỉ cộng điểm khi đạt cả hai mốc, không trừ điểm vì trả lời sai.">
            <SettingRow label="Tính vào điểm KPI" desc="Tắt = chỉ ghi nhận, điểm tháng không đổi" control={<Switch checked={qs.count} onCheckedChange={v => setQs({ count: v })} />} />
            {qs.count && <SettingRow label="Điểm cộng khi đạt" desc="Điểm mỗi tháng" control={<N v={qs.points} step={0.5} on={n => setQs({ points: n })} />} />}
            <SettingRow label="Mốc chuyên cần" desc="% ngày đi làm có ôn" control={<N v={qs.min_diligence} on={n => setQs({ min_diligence: n })} />} />
            <SettingRow label="Mốc độ thuộc" desc="% ý đã thuộc" control={<N v={qs.min_mastery} on={n => setQs({ min_mastery: n })} />} />
            <SettingRow label="Tính là thuộc khi đúng liên tiếp" desc="Số lần" control={<N v={qs.streak} on={n => setQs({ streak: n })} />} />
            <SettingRow label="Số ý tối thiểu để tính độ thuộc" desc="Ít hơn thì coi là chưa đủ dữ liệu" control={<N v={qs.min_facts} on={n => setQs({ min_facts: n })} />} />
          </SettingsGroup>
        </div>
      </div>
    </FormSheet>
  )
}

// Khớp mặc định của zKpiParams (backend/src/utils/staffKpi.ts) — bộ luật lưu trước 23/12 chưa có khoá này
const DEFAULT_QUIZ_SCORE: QuizScoreRule = { count: false, points: 2, min_diligence: 80, min_mastery: 70, streak: 2, min_facts: 5 }

const DEFAULT_PARAMS: KpiParams = {
  levels: [
    { code: 'NN', name: 'Nhắc nhở', pct: 10, needs_approval: false },
    { code: 'PB', name: 'Phê bình', pct: 20, needs_approval: false },
    { code: 'HB', name: 'Hạ B', pct: 50, needs_approval: true },
    { code: 'HC', name: 'Hạ C', pct: 100, needs_approval: true },
  ],
  escalation: { intentional_steps: 1, repeat_window_days: 90, repeat_steps: 1 },
  commend: { points: 10, max_per_month: 1, needs_approval: true, reasons: [] },
  team_points: 10,
  bonus: { mode: 'criteria', flat_points: 0.5, points_each: 1, max_points: 5, criteria: [], requires_no_violation: true, requires_team_met: false, allow_with_commend: true },
  period: { deduction_mode: 'per_occurrence', per_occurrence: { HB: 8, HC: 16 }, tiers: [], commend_offset: 8 },
  rating: [{ grade: 5, min: 105, inclusive: true }, { grade: 4, min: 100, inclusive: false }, { grade: 3, min: 90, inclusive: true }, { grade: 2, min: 80, inclusive: true }],
  official_period: 'year',
  feedback_days: 3,
  quiz: { per_shift: 3, wrong_retry_days: 1, spacing_days: [3, 7, 14, 30], priority_correct_needed: 2 },
}
