// MÔ PHỎNG luồng NHẬP cho camera xe nâng (2/12 — user: "làm mô phỏng trước ở module Nhập + Quét loạt, chưa áp dụng gì quá mạnh").
// Mỗi cặp "pallet X đặt ở vị trí Y" (camera suy ra, hoặc gõ tay để thử) được hỏi máy chủ — máy chủ CHỈ ĐỌC sổ nhập / tồn / vị trí rồi trả lời
// "sổ đang ghi gì · app SẼ làm gì". Không có gì được ghi. Luật ở backend/src/utils/forkliftCamSim.ts.
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, FlaskConical, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { apiClient } from '@/api/client'
import type { CamPlacement } from '@/utils/forkliftCam'

interface Verdict { pallet_code: string | null; location_code: string | null; code: string; tone: 'ok' | 'warn' | 'bad'; title: string; book: string; now: string; later: string; flags: string[] }
type Row = { key: string; src: 'cam' | 'tay'; v: Verdict }

const TONE = {
  ok: { box: 'border-green-300 bg-green-50', text: 'text-green-800', Icon: CheckCircle2 },
  warn: { box: 'border-amber-300 bg-amber-50', text: 'text-amber-900', Icon: AlertTriangle },
  bad: { box: 'border-red-300 bg-red-50', text: 'text-red-800', Icon: XCircle },
} as const

async function simulate(items: { pallet_code: string | null; location_code: string | null }[]): Promise<Verdict[]> {
  return ((await apiClient.post('/wms/forklift-cam/simulate-inbound', { items })).data.data as { items: Verdict[] }).items
}
const errText = (e: unknown) => (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message ?? 'Không mô phỏng được — thử lại.'

export default function ForkliftCamSim({ placements }: { placements: CamPlacement[] }) {
  const [rows, setRows] = useState<Row[]>([])
  const [pallet, setPallet] = useState(''), [loc, setLoc] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const asked = useRef(new Set<string>())
  // lượt đã gộp (nhấc lại tại chỗ) bỏ đi; lượt còn chờ lái xe chọn nhãn thì chờ chọn xong mới hỏi
  const ready = placements.filter(p => !p.voided && !(p.locChoices?.length && !p.loc)).map(p => ({ p, key: `cam|${p.pallet ?? ''}|${p.loc ?? ''}|${p.at}` }))
  const liveKeys = new Set(ready.map(x => x.key))
  const shown = rows.filter(r => r.src === 'tay' || liveKeys.has(r.key))
  const readyRef = useRef(ready); readyRef.current = ready
  // mảng `placements` được camStep ghi THÊM tại chỗ (cùng một mảng) ⇒ theo dõi chuỗi khoá, không theo dõi mảng (bản 425ebece theo dõi mảng nên lượt camera không bao giờ được hỏi)
  const readySig = ready.map(x => x.key).join('\n')

  // lượt đặt camera vừa suy ra ⇒ tự hỏi máy chủ (mỗi lượt một lần)
  useEffect(() => {
    const fresh = readyRef.current.filter(x => !asked.current.has(x.key))
    if (!fresh.length) return
    fresh.forEach(x => asked.current.add(x.key))
    simulate(fresh.map(x => ({ pallet_code: x.p.pallet, location_code: x.p.loc })))
      .then(vs => { setError(null); setRows(r => [...vs.map((v, i) => ({ key: fresh[i].key, src: 'cam' as const, v })).reverse(), ...r]) })
      .catch(e => { fresh.forEach(x => asked.current.delete(x.key)); setError(errText(e)) })
  }, [readySig])

  async function tryManual() {
    if (busy || (!pallet.trim() && !loc.trim())) return
    setBusy(true); setError(null)
    try {
      const [v] = await simulate([{ pallet_code: pallet.trim() || null, location_code: loc.trim() || null }])
      setRows(r => [{ key: `tay|${Date.now()}`, src: 'tay', v }, ...r])
    } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }

  return (
    <div data-testid="fork-sim">
      <p className="text-xs font-semibold text-slate-700 mb-1.5">Mô phỏng luồng Nhập — app sẽ làm gì <span className="font-normal text-slate-400">(chỉ đọc sổ, không ghi)</span></p>
      <div className="flex flex-wrap items-end gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2">
        <label className="flex min-w-[180px] flex-1 flex-col gap-0.5 text-[10px] text-slate-500">Tem pallet (để trống = không đọc được tem)
          <input value={pallet} onChange={e => setPallet(e.target.value)} data-testid="fork-sim-pallet" placeholder="201126_510000093_81_G_31_B"
            className="h-7 rounded border border-slate-300 bg-white px-2 font-mono text-[11px] text-slate-800" />
        </label>
        <label className="flex min-w-[120px] flex-col gap-0.5 text-[10px] text-slate-500">Vị trí camera thấy (để trống = không đọc được nhãn)
          <input value={loc} onChange={e => setLoc(e.target.value)} data-testid="fork-sim-loc" onKeyDown={e => { if (e.key === 'Enter') void tryManual() }}
            className="h-7 rounded border border-slate-300 bg-white px-2 font-mono text-[11px] text-slate-800" />
        </label>
        <Button size="sm" className="h-7 px-3 text-xs !min-h-0" disabled={busy || (!pallet.trim() && !loc.trim())} onClick={() => void tryManual()} data-testid="fork-sim-go">
          <FlaskConical className="mr-1 h-3.5 w-3.5" />{busy ? 'Đang xem sổ…' : 'Thử một ca'}
        </Button>
      </div>
      {error && <p className="mt-1.5 rounded border border-red-200 bg-red-50 px-2 py-1 text-[11px] text-red-700" role="alert">{error}</p>}
      {shown.length === 0 ? <p className="mt-1.5 text-[10px] text-slate-400">Lượt đặt pallet camera suy ra sẽ tự hiện ở đây; hoặc gõ một cặp tem + vị trí để thử.</p> : (
        <div className="mt-1.5 space-y-1.5" data-testid="fork-sim-rows">
          {shown.map(({ key, src, v }) => {
            const t = TONE[v.tone]
            return (
              <div key={key} className={`rounded-lg border px-2.5 py-1.5 ${t.box}`} data-code={v.code}>
                <div className={`flex items-start gap-1.5 text-xs font-semibold ${t.text}`}>
                  <t.Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span className="break-words">{v.title}</span>
                  <span className="ml-auto shrink-0 rounded bg-white/70 px-1.5 py-0.5 text-[9px] font-medium text-slate-500">{src === 'cam' ? 'camera' : 'gõ tay'}</span>
                </div>
                <p className="mt-0.5 font-mono text-[10px] text-slate-600 break-all">{v.pallet_code ?? '(không đọc được tem)'} → {v.location_code ?? '(không đọc được nhãn vị trí)'}</p>
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px] text-slate-700">
                  <dt className="text-slate-500">Sổ đang ghi</dt><dd className="break-words">{v.book}</dd>
                  <dt className="text-slate-500">Nhắc tại xe</dt><dd className="break-words">{v.now}</dd>
                  <dt className="text-slate-500">Khi tự ghi</dt><dd className="break-words">{v.later}</dd>
                </dl>
                {v.flags.length > 0 && <ul className="mt-1 list-disc pl-4 text-[11px] font-medium text-red-700">{v.flags.map(f => <li key={f}>{f}</li>)}</ul>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
