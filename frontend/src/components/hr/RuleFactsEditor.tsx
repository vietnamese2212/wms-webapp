// KHAI Ý CỦA QUY ĐỊNH (23/12/2026) — người quản lý điền ô theo kiểu, máy chủ sinh câu hỏi + đáp án + clip (utils/ruleQuiz.ts ở backend).
// Màn này không tự sinh câu: phần xem trước hỏi máy chủ, để thứ xem trước đúng là thứ nhân viên sẽ gặp.
import { useState } from 'react'
import { Eye, Plus, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { InfoTip } from '@/components/shared/InfoTip'
import { apiErrorMessage } from '@/utils/apiError'
import { previewFacts, type FactKind, type HrQuestion, type FactPreview } from '@/api/staffKpi'
import { RuleClip } from './RuleClip'
import { PicPicker } from './PicPicker'

/** Bản nháp trên màn: ô số giữ dạng chữ để gõ được "7," rồi mới tới "7,5". */
export type FactDraft = {
  id?: string; key: string; kind: FactKind; question: string; is_active: boolean
  options: string[]; correct_index: number
  value: string; unit: string; op: 'eq' | 'max' | 'min' | 'lt' | 'gt' | 'from'; wrongNums: string
  rows: { when: string; then: string; examples: string; pic: string }[]
  /** Mã clip song song với steps / dos / donts; onePic = ý chỉ có một dòng (con số, người phụ trách, câu tự viết) */
  stepPics: string[]; doPics: string[]; dontPics: string[]; onePic: string
  steps: string[]; dos: string[]; donts: string[]; who: string; others: string[]; wrong: string[]
  off: string[]; text: Record<string, string>
}
const KINDS: { value: FactKind; label: string; hint: string; ph: string }[] = [
  { value: 'number', label: 'Con số', hint: 'Một con số hoặc giới hạn phải nhớ.', ph: 'Nói về việc gì, ví dụ: Pallet lên máy quấn màng, chiều cao' },
  { value: 'cases', label: 'Trường hợp → cách làm', hint: 'Mỗi trường hợp có cách làm riêng.', ph: 'Nói về việc gì, ví dụ: Date xuất hàng' },
  { value: 'steps', label: 'Các bước', hint: 'Việc phải làm đúng thứ tự.', ph: 'Tên việc, ví dụ: Rút sạc xe nâng' },
  { value: 'dos', label: 'Được / không được', hint: 'Danh sách việc đúng và việc cấm.', ph: 'Nói về việc gì, ví dụ: Khi làm rơi hàng' },
  { value: 'who', label: 'Ai phụ trách', hint: 'Việc này báo hoặc giao cho ai.', ph: 'Việc gì, ví dụ: Phát hiện pallet hỏng' },
  { value: 'manual', label: 'Câu tự viết', hint: 'Tự viết câu hỏi và đáp án. Nhập nhiều đáp án sai thì mỗi lần app rút vài cái khác nhau.', ph: 'Câu hỏi' },
]
let seq = 0
const newRow = () => ({ when: '', then: '', examples: '', pic: '' })
export const newFact = (kind: FactKind = 'cases'): FactDraft => ({
  key: `n${++seq}`, kind, question: '', is_active: true, options: ['', ''], correct_index: 0, value: '', unit: '', op: 'eq', wrongNums: '',
  rows: [newRow(), newRow()], stepPics: [], doPics: [], dontPics: [], onePic: '', steps: ['', '', ''], dos: [''], donts: [''], who: '', others: ['', ''], wrong: [], off: [], text: {},
})
type Data = { value?: number; unit?: string; op?: FactDraft['op']; wrong?: (number | string)[]; rows?: { when: string; then: string; examples?: string[] }[]; steps?: string[]; dos?: string[]; donts?: string[]; who?: string; others?: string[]; off?: string[]; text?: Record<string, string>; pics?: Record<string, string> }
const vnNum = (n: number) => String(n).replace('.', ',')
export function toDraft(q: HrQuestion): FactDraft {
  const d = (q.data ?? {}) as Data, b = newFact(q.kind ?? 'manual'), pics = d.pics ?? {}
  const picOfLine = (x: string) => pics[x] ?? ''
  return {
    ...b, id: q.id, key: q.id, question: q.question, is_active: q.is_active, options: q.options.length ? [...q.options] : b.options, correct_index: q.correct_index,
    value: d.value !== undefined ? vnNum(d.value) : '', unit: d.unit ?? '', op: d.op ?? 'eq', wrongNums: q.kind === 'number' ? (d.wrong ?? []).map(n => vnNum(Number(n))).join('; ') : '',
    rows: d.rows?.map(r => ({ when: r.when, then: r.then, examples: (r.examples ?? []).join('; '), pic: picOfLine(r.when) })) ?? b.rows,
    stepPics: (d.steps ?? []).map(picOfLine), doPics: (d.dos ?? []).map(picOfLine), dontPics: (d.donts ?? []).map(picOfLine), onePic: picOfLine('*'),
    steps: d.steps ?? b.steps, dos: d.dos ?? b.dos, donts: d.donts ?? b.donts, who: d.who ?? '', others: d.others ?? b.others,
    wrong: q.kind === 'number' ? [] : (d.wrong ?? []).map(String), off: d.off ?? [], text: d.text ?? {},
  }
}
const clean = (xs: string[]) => xs.map(x => x.trim()).filter(Boolean)
const num = (s: string) => { const t = s.trim().replace(/\s/g, '').replace(',', '.'); return t && Number.isFinite(Number(t)) ? Number(t) : undefined }
/** Chữ của dòng → mã clip (máy chủ tra theo chữ, nên sửa chữ thì khoá đi theo). */
function picsBody(f: FactDraft) {
  const pairs: [string, string][] = f.kind === 'cases' ? f.rows.map(r => [r.when, r.pic])
    : f.kind === 'steps' ? f.steps.map((x, i) => [x, f.stepPics[i] ?? ''])
    : f.kind === 'dos' ? [...f.dos.map((x, i): [string, string] => [x, f.doPics[i] ?? '']), ...f.donts.map((x, i): [string, string] => [x, f.dontPics[i] ?? ''])]
    : [['*', f.onePic]]
  const m = Object.fromEntries(pairs.map(([k, v]) => [k.trim(), v]).filter(([k, v]) => k && v))
  return Object.keys(m).length ? { pics: m } : {}
}
export function toBody(f: FactDraft) {
  const head = { ...(f.id ? { id: f.id } : {}), kind: f.kind, question: f.question.trim(), is_active: f.is_active }
  if (f.kind === 'manual') {
    const o = f.options.map(x => x.trim())
    return { ...head, options: clean(o), correct_index: Math.max(0, clean(o).indexOf(o[f.correct_index])), data: picsBody(f) }
  }
  const meta = { ...picsBody(f), ...(f.off.length ? { off: f.off } : {}), ...(Object.keys(f.text).length ? { text: f.text } : {}) }
  const wrong = clean(f.wrong)
  const data = f.kind === 'number' ? { value: num(f.value), unit: f.unit.trim(), op: f.op, wrong: f.wrongNums.split(/[;\n]/).map(num).filter((n): n is number => n !== undefined) }
    : f.kind === 'cases' ? { rows: f.rows.filter(r => r.when.trim() || r.then.trim()).map(r => ({ when: r.when.trim(), then: r.then.trim(), examples: clean(r.examples.split(/[;\n]/)) })), wrong }
    : f.kind === 'steps' ? { steps: clean(f.steps), wrong }
    : f.kind === 'dos' ? { dos: clean(f.dos), donts: clean(f.donts) }
    : { who: f.who.trim(), others: clean(f.others) }
  return { ...head, data: { ...data, ...meta } }
}
/** Đủ để gửi đi chưa (máy chủ kiểm kỹ và báo tên ý sai). */
export const factReady = (f: FactDraft): boolean => {
  if (!f.is_active) return !!f.question.trim()
  if (!f.question.trim()) return false
  switch (f.kind) {
    case 'manual': return clean(f.options).length >= 2 && !!f.options[f.correct_index]?.trim()
    case 'number': return num(f.value) !== undefined
    case 'cases': { const r = f.rows.filter(x => x.when.trim() || x.then.trim()); return r.length > 0 && r.every(x => x.when.trim() && x.then.trim()) }
    case 'steps': return clean(f.steps).length >= 2
    case 'dos': return clean(f.dos).length > 0 && clean(f.donts).length > 0
    default: return !!f.who.trim() && clean(f.others).length > 0
  }
}

const IN = 'h-11 sm:h-9'
function Lines({ label, tip, items, pics, onChange, placeholder, numbered, min = 1, add }: { label: string; tip?: string; items: string[]; pics?: string[]; onChange: (x: string[], pics: string[]) => void; placeholder: string; numbered?: boolean; min?: number; add: string }) {
  const ps = items.map((_, i) => pics?.[i] ?? '')
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-slate-600 flex items-center gap-1">{label}{tip && <InfoTip tip={tip} />}</p>
      {items.map((x, i) => (
        <div key={i} className="flex items-center gap-1.5">
          {numbered && <span className="w-5 text-right text-xs text-slate-500 shrink-0">{i + 1}.</span>}
          <Input className={`${IN} flex-1 min-w-0`} value={x} maxLength={300} placeholder={placeholder} onChange={e => onChange(items.map((y, k) => k === i ? e.target.value : y), ps)} />
          {pics && <PicPicker value={ps[i]} name={x} onChange={v => onChange(items, ps.map((y, k) => k === i ? v : y))} />}
          {items.length > min && <button type="button" aria-label="Bỏ dòng" className="h-11 sm:h-9 w-9 shrink-0 inline-flex items-center justify-center text-slate-400 hover:text-red-600" onClick={() => onChange(items.filter((_, k) => k !== i), ps.filter((_, k) => k !== i))}><X className="h-4 w-4" /></button>}
        </div>
      ))}
      {items.length < 12 && <button type="button" className="text-xs text-blue-700 min-h-8" onClick={() => onChange([...items, ''], [...ps, ''])}>+ {add}</button>}
    </div>
  )
}

function Preview({ f, up, readOnly }: { f: FactDraft; up: (p: Partial<FactDraft>) => void; readOnly: boolean }) {
  const [data, setData] = useState<FactPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [stamp, setStamp] = useState('')
  const now = JSON.stringify(toBody({ ...f, off: [], text: {} }))
  async function load() {
    setBusy(true); setErr(null)
    try { const [p] = await previewFacts([toBody(f)]); if (p.error) { setErr(p.error); setData(null) } else { setData(p); setStamp(now) } }
    catch (e) { setErr(apiErrorMessage(e)) } finally { setBusy(false) }
  }
  const stale = !!data && stamp !== now
  return (
    <div className="space-y-2">
      <button type="button" disabled={busy || !factReady(f)} onClick={load} className="inline-flex items-center gap-1 text-xs text-blue-700 min-h-8 disabled:text-slate-400"><Eye className="h-3.5 w-3.5" />{busy ? 'Đang sinh câu…' : data ? 'Sinh lại' : 'Xem câu sẽ hỏi'}</button>
      {err && <p className="text-xs text-red-600">{err}</p>}
      {stale && <p className="text-xs text-amber-700">Bạn vừa sửa ý này — bấm Sinh lại để xem câu mới.</p>}
      {data && !stale && (
        <div className="space-y-2 rounded-lg bg-slate-50 border border-slate-200 p-2.5" data-testid="fact-preview">
          <p className="text-xs text-slate-600">{data.variants.length} cách hỏi. Mỗi lần nhân viên gặp một cách, đáp án sai và vị trí đổi mỗi lần.</p>
          {data.variants.map(v => {
            const off = f.off.includes(v.key)
            return (
              <div key={v.key} className={`rounded border border-slate-200 bg-white p-2 space-y-1.5 ${off ? 'opacity-60' : ''}`}>
                <div className="flex items-start gap-2">
                  <textarea rows={2} readOnly={readOnly || f.kind === 'manual'} aria-label="Lời câu hỏi" className="flex-1 min-w-0 resize-none rounded border border-transparent hover:border-slate-300 focus:border-sky-500 outline-none px-1.5 py-1 text-xs font-medium text-slate-800"
                    value={f.text[v.key] ?? v.auto} maxLength={500}
                    onChange={e => { const { [v.key]: _old, ...rest } = f.text; up({ text: e.target.value.trim() && e.target.value !== v.auto ? { ...rest, [v.key]: e.target.value } : rest }) }} />
                  {!readOnly && f.kind !== 'manual' && <label className="flex items-center gap-1 text-xs text-slate-600 whitespace-nowrap min-h-8"><input type="checkbox" checked={!off} onChange={e => up({ off: e.target.checked ? f.off.filter(k => k !== v.key) : [...f.off, v.key] })} />Hỏi</label>}
                </div>
                <p className="text-xs text-slate-600 px-1.5">{v.options.map((o, i) => <span key={i} className={i === v.correct_index ? 'font-semibold text-blue-700' : ''}>{i > 0 && ' / '}{o}</span>)}</p>
              </div>
            )
          })}
          <div className="max-w-md"><RuleClip clip={data.clip} /></div>
        </div>
      )}
    </div>
  )
}

export function RuleFactsEditor({ facts, onChange, readOnly }: { facts: FactDraft[]; onChange: (f: (s: FactDraft[]) => FactDraft[]) => void; readOnly: boolean }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-slate-600 flex items-center gap-1">Ý cần nhớ — app tự sinh câu hỏi ôn <InfoTip tip="Chọn kiểu, điền ô, app sinh ra nhiều cách hỏi, tự lấy đáp án sai. Nhân viên trả lời xong sẽ thấy khung quy trình bằng chữ, app tự dựng từ các ô này. Muốn dòng nào có clip 3D thì bấm ô chữ T cạnh dòng đó để chọn." /></p>
      {facts.map((f, i) => {
        const up = (p: Partial<FactDraft>) => onChange(s => s.map(x => x.key === f.key ? { ...x, ...p } : x))
        const k = KINDS.find(x => x.value === f.kind) ?? KINDS[0]
        return (
          <div key={f.key} className={`rounded-lg border p-3 space-y-2.5 ${f.is_active ? 'border-slate-200' : 'border-slate-100 opacity-60'}`} data-testid="fact">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-semibold text-slate-500 shrink-0">Ý {i + 1}</span>
              <div className="w-48 sm:w-52 min-w-0"><SingleSelect searchable={false} value={f.kind} onChange={v => up({ kind: v as FactKind, off: [], text: {} })} options={KINDS.map(x => ({ value: x.value, label: x.label }))} /></div>
              <InfoTip tip={k.hint} />
              <span className="flex-1 hidden sm:block" />
              {f.id && <label className="flex items-center gap-1 text-xs text-slate-600 whitespace-nowrap"><input type="checkbox" checked={f.is_active} onChange={e => up({ is_active: e.target.checked })} />Đang dùng</label>}
              {!readOnly && !f.id && <button type="button" aria-label="Bỏ ý" className="h-9 w-9 inline-flex items-center justify-center rounded text-red-600 hover:bg-red-50" onClick={() => onChange(s => s.filter(x => x.key !== f.key))}><Trash2 className="h-4 w-4" /></button>}
            </div>
            <div className="flex items-center gap-1.5">
              <Input className={`${IN} flex-1 min-w-0`} placeholder={k.ph} aria-label={`Ý ${i + 1}`} value={f.question} maxLength={300} onChange={e => up({ question: e.target.value })} />
              {['number', 'who', 'manual'].includes(f.kind) && <PicPicker value={f.onePic} name={f.question} onChange={onePic => up({ onePic })} />}
            </div>
            {f.kind === 'number' && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="space-y-1"><label className="text-xs">Loại số</label><SingleSelect searchable={false} value={f.op} onChange={v => up({ op: v as FactDraft['op'] })} options={[{ value: 'eq', label: 'Đúng bằng' }, { value: 'max', label: 'Tối đa' }, { value: 'min', label: 'Tối thiểu' }, { value: 'lt', label: 'Dưới' }, { value: 'gt', label: 'Trên' }, { value: 'from', label: 'Từ … trở lên' }]} /></div>
                <div className="space-y-1"><label className="text-xs">Con số <span className="text-red-500">*</span></label><Input className={IN} inputMode="decimal" value={f.value} onChange={e => up({ value: e.target.value })} /></div>
                <div className="space-y-1"><label className="text-xs">Đơn vị</label><Input className={IN} placeholder="%, kg, ngày…" value={f.unit} maxLength={30} onChange={e => up({ unit: e.target.value })} /></div>
                <div className="space-y-1"><label className="text-xs flex items-center gap-1">Số sai hay nhầm<InfoTip tip="Không bắt buộc, cách nhau bằng dấu chấm phẩy. App tự thêm các số gần đó." /></label><Input className={IN} placeholder="60; 70" value={f.wrongNums} onChange={e => up({ wrongNums: e.target.value })} /></div>
              </div>
            )}
            {f.kind === 'cases' && (
              <div className="space-y-2">
                {f.rows.map((r, ri) => {
                  const upR = (p: Partial<FactDraft['rows'][number]>) => up({ rows: f.rows.map((x, n) => n === ri ? { ...x, ...p } : x) })
                  return (
                    <div key={ri} className="flex items-start gap-1.5 border-l-2 border-slate-200 pl-2">
                      <div className="flex-1 min-w-0 grid gap-1.5 sm:grid-cols-3">
                        <Input className={IN} placeholder="Trường hợp" value={r.when} maxLength={300} onChange={e => upR({ when: e.target.value })} />
                        <Input className={IN} placeholder="Cách làm đúng" value={r.then} maxLength={300} onChange={e => upR({ then: e.target.value })} />
                        <Input className={IN} placeholder="Ví dụ; cách nhau dấu ;" value={r.examples} maxLength={900} onChange={e => upR({ examples: e.target.value })} />
                      </div>
                      <PicPicker value={r.pic} name={r.when} onChange={v => upR({ pic: v })} />
                      {f.rows.length > 1 && <button type="button" aria-label="Bỏ trường hợp" className="h-11 sm:h-9 w-9 shrink-0 inline-flex items-center justify-center text-slate-400 hover:text-red-600" onClick={() => up({ rows: f.rows.filter((_, n) => n !== ri) })}><X className="h-4 w-4" /></button>}
                    </div>
                  )
                })}
                {f.rows.length < 30 && <button type="button" className="text-xs text-blue-700 min-h-8" onClick={() => up({ rows: [...f.rows, newRow()] })}>+ Thêm trường hợp</button>}
              </div>
            )}
            {f.kind === 'steps' && <Lines label="Các bước theo đúng thứ tự" items={f.steps} pics={f.stepPics} min={2} numbered placeholder="Bước" add="Thêm bước" onChange={(steps, stepPics) => up({ steps, stepPics })} />}
            {f.kind === 'dos' && <div className="grid gap-3 sm:grid-cols-2">
              <Lines label="Được / phải làm" items={f.dos} pics={f.doPics} placeholder="Việc đúng" add="Thêm việc" onChange={(dos, doPics) => up({ dos, doPics })} />
              <Lines label="Không được làm" items={f.donts} pics={f.dontPics} placeholder="Việc cấm" add="Thêm việc" onChange={(donts, dontPics) => up({ donts, dontPics })} />
            </div>}
            {f.kind === 'who' && <>
              <div className="space-y-1"><label className="text-xs">Người / chức danh phụ trách <span className="text-red-500">*</span></label><Input className={IN} value={f.who} maxLength={200} onChange={e => up({ who: e.target.value })} /></div>
              <Lines label="Người hay bị nhầm (đáp án sai)" items={f.others} placeholder="Chức danh khác" add="Thêm" onChange={others => up({ others })} />
            </>}
            {(f.kind === 'cases' || f.kind === 'steps') && <Lines label="Đáp án sai thêm vào" tip="Không bắt buộc. App đã lấy đáp án sai từ các dòng khác; thêm lỗi hay gặp ngoài thực tế thì câu hỏi sát hơn." min={0} items={f.wrong} placeholder="Cách làm sai hay gặp" add="Thêm đáp án sai" onChange={wrong => up({ wrong })} />}
            {f.kind === 'manual' && (
              <div className="space-y-1.5">
                {f.options.map((o, oi) => (
                  <div key={oi} className="flex items-center gap-2">
                    <input type="radio" name={`ans-${f.key}`} className="h-4 w-4" checked={f.correct_index === oi} onChange={() => up({ correct_index: oi })} title="Đáp án đúng" />
                    <Input className={`${IN} flex-1 ${f.correct_index === oi ? 'border-blue-500' : ''}`} placeholder={`Đáp án ${oi + 1}`} value={o} maxLength={300} onChange={e => up({ options: f.options.map((y, n) => n === oi ? e.target.value : y) })} />
                    {f.options.length > 2 && <button type="button" aria-label="Bỏ đáp án" className="h-9 w-8 inline-flex items-center justify-center text-slate-400" onClick={() => up({ options: f.options.filter((_, n) => n !== oi), correct_index: f.correct_index > oi ? f.correct_index - 1 : f.correct_index === oi ? 0 : f.correct_index })}><X className="h-3.5 w-3.5" /></button>}
                  </div>
                ))}
                {f.options.length < 12 && <button type="button" className="text-xs text-blue-700 min-h-8" onClick={() => up({ options: [...f.options, ''] })}>+ Thêm đáp án</button>}
                <p className="text-xs text-slate-500">Chấm tròn đánh dấu đáp án đúng.</p>
              </div>
            )}
            <Preview f={f} up={up} readOnly={readOnly} />
          </div>
        )
      })}
      {!readOnly && facts.length < 50 && <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={() => onChange(s => [...s, newFact()])}><Plus className="h-4 w-4 mr-1" />Thêm ý</Button>}
    </div>
  )
}
