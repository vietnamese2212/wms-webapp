// Phần tự phục vụ của Quy định & KPI (19/12/2026) — nằm trong Chấm công → Của tôi, màn nhân viên mở mỗi ngày.
// Ba thẻ: Ôn đầu ca (C1–C4, chỉ nhắc, không chặn) · Quy định cần đọc (B1–B2) · KPI của tôi (G1–G2, giải trình D13).
// Kho chưa bật module ⇒ không vẽ gì (hr_rules.md "Bật theo kho").
import { useMemo, useState } from 'react'
import { BookOpenCheck, CheckCircle2, ChevronRight, ClipboardCheck, Trophy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FormSheet } from '@/components/shared/FormSheet'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { formatDate, formatDateTime, utcMs } from '@/utils/formatters'
import { TODAY } from '@/utils/kpiPeriods'
import { apiErrorMessage } from '@/utils/apiError'
import {
  useSelfFlags, useQuizToday, useQuizSubmit, useMyRules, useRuleMutations, useMyKpi, useKpiMutations,
  quizOn, myKpiOn, type QuizResult, type KpiEvent, type MyRule,
} from '@/api/staffKpi'
import { RuleClip } from './RuleClip'
import { fmtPct, fmtPts, gradeTone, levelName, eventStatusTone, eventStatusLabel } from './kpiFormat'

export function SelfKpiPanel() {
  const flags = useSelfFlags()
  const on = flags.data?.kpi_enabled === true
  const quiz = useQuizToday(on)
  const rules = useMyRules(on)
  const year = Number(TODAY().slice(0, 4))
  const kpi = useMyKpi(year)
  const [open, setOpen] = useState<'quiz' | 'rules' | 'kpi' | null>(null)
  if (!on) return null

  const q = quizOn(quiz.data)
  const needAck = rules.data?.rules.filter(r => r.need_ack).length ?? 0
  const totalRules = rules.data?.rules.length ?? 0
  const k = myKpiOn(kpi.data)

  const quizLine = !q ? 'Đang tải…'
    : q.completed_at ? `Đã ôn ${q.correct ?? 0}/${q.asked ?? 0} câu đúng`
    : q.questions.length ? `${q.questions.length} câu, chưa ôn hôm nay` : 'Hôm nay không có câu ôn'

  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 max-w-4xl">
      <Card icon={ClipboardCheck} title="Ôn đầu ca" line={quizLine}
        tone={q?.completed_at ? 'done' : q?.questions.length ? 'todo' : 'idle'}
        onClick={q && (q.questions.length || q.completed_at) ? () => setOpen('quiz') : undefined} />
      <Card icon={BookOpenCheck} title="Quy định" line={needAck ? `${needAck} quy định cần đọc` : `${totalRules} quy định — đã đọc hết`}
        tone={needAck ? 'todo' : 'done'} onClick={totalRules ? () => setOpen('rules') : undefined} />
      <Card icon={Trophy} title={`KPI tháng ${k?.current?.month.slice(5) ?? ''}`.trim()}
        line={k?.current?.total != null ? `${fmtPts(k.current.total)} điểm${k.current.rank ? ` · hạng ${k.current.rank}/${k.current.peers}` : ''}` : k ? 'Chưa có điểm' : 'Vị trí của bạn chưa chấm KPI'}
        tone="idle" onClick={k ? () => setOpen('kpi') : undefined} />

      {open === 'quiz' && q && <QuizSheet onClose={() => setOpen(null)} />}
      {open === 'rules' && rules.data && <RulesSheet rules={rules.data.rules} onClose={() => setOpen(null)} />}
      {open === 'kpi' && k && <MyKpiSheet year={year} onClose={() => setOpen(null)} />}
    </div>
  )
}

function Card({ icon: Icon, title, line, tone, onClick }: { icon: typeof Trophy; title: string; line: string; tone: 'todo' | 'done' | 'idle'; onClick?: () => void }) {
  const ring = tone === 'todo' ? 'border-amber-300 bg-amber-50/60' : tone === 'done' ? 'border-slate-200 bg-white' : 'border-slate-200 bg-white'
  return (
    <button type="button" disabled={!onClick} onClick={onClick}
      className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left min-h-11 active:scale-[0.98] duration-150 ${ring} ${onClick ? 'hover:border-sky-300' : 'cursor-default'}`}>
      <Icon className={`h-5 w-5 shrink-0 ${tone === 'todo' ? 'text-amber-600' : tone === 'done' ? 'text-blue-600' : 'text-slate-400'}`} />
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold text-slate-700">{title}</span>
        <span className="block text-xs text-slate-500 truncate">{line}</span>
      </span>
      {tone === 'done' ? <CheckCircle2 className="h-4 w-4 text-blue-600 shrink-0" /> : onClick ? <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" /> : null}
    </button>
  )
}

// ── Ôn đầu ca: chọn đáp án từng câu → Nộp → thấy đáp án đúng + toàn văn quy định (C3) ──
function QuizSheet({ onClose }: { onClose: () => void }) {
  const { data } = useQuizToday(true)
  const submit = useQuizSubmit()
  const [pick, setPick] = useState<Record<string, number>>({})
  const [result, setResult] = useState<QuizResult | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const q = quizOn(data)
  const qs = q?.questions ?? []
  const allPicked = qs.length > 0 && qs.every(x => pick[x.id] !== undefined)

  async function send() {
    setErr(null)
    try { setResult(await submit.mutateAsync(qs.map(x => ({ question_id: x.id, choice: pick[x.id] })))) }
    catch (e) { setErr(apiErrorMessage(e)) }
  }

  return (
    <FormSheet open onClose={onClose} size="sm" title="Ôn đầu ca"
      footer={result || q?.completed_at ? <Button className="h-11 sm:h-9 flex-1" onClick={onClose}>Đóng</Button>
        : <><Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
          <Button className="h-11 sm:h-9 flex-1" disabled={!allPicked || submit.isPending} onClick={send}>{submit.isPending ? 'Đang gửi…' : 'Nộp bài'}</Button></>}>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
      {result ? (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-slate-700">Đúng {result.correct}/{result.asked} câu{!result.accepted && <span className="ml-1 text-xs font-normal text-slate-500">(hôm nay bạn đã nộp — lần này không tính)</span>}</p>
          {result.results.map((r, i) => (
            <div key={r.question_id} className={`rounded-lg border p-2.5 space-y-1.5 ${r.correct ? 'border-slate-200' : 'border-red-200 bg-red-50/40'}`}>
              <p className="text-xs font-medium text-slate-700">{r.question}</p>
              <p className="text-xs">{r.correct ? <span className="text-blue-700">Bạn chọn đúng: {r.options[r.correct_index]}</span>
                : <><span className="text-red-600">Bạn chọn: {r.options[r.choice]}</span><br /><span className="text-blue-700">Đáp án đúng: {r.options[r.correct_index]}</span></>}</p>
              <RuleClip clip={r.clip} url={r.clip_url} scene={r.clip_scene} seed={i} />
              <details className="text-xs text-slate-600"><summary className="cursor-pointer text-slate-500">Quy định: {r.rule_title}</summary><p className="whitespace-pre-wrap mt-1">{r.rule_body}</p></details>
            </div>
          ))}
        </div>
      ) : q?.completed_at ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">Bạn đã ôn hôm nay lúc {formatDateTime(q.completed_at)} — đúng {q.correct ?? 0}/{q.asked ?? 0} câu.</p>
          {q.month && (
            <div className="grid grid-cols-2 gap-2" data-testid="quiz-month">
              <div className="rounded-lg border border-slate-200 px-3 py-2"><p className="text-xs text-slate-500">Chuyên cần tháng này</p><p className="text-lg font-semibold tabular-nums text-slate-800">{fmtPct(q.month.diligence)}</p><p className="text-xs text-slate-500">{q.month.work_days ? `Ôn ${q.month.done_days}/${q.month.work_days} ngày đi làm` : 'Chưa có chấm công'}</p></div>
              <div className="rounded-lg border border-slate-200 px-3 py-2"><p className="text-xs text-slate-500">Độ thuộc</p><p className="text-lg font-semibold tabular-nums text-slate-800">{fmtPct(q.month.mastery)}</p><p className="text-xs text-slate-500">{q.month.mastery == null ? 'Ôn thêm vài ngày sẽ có' : `Thuộc ${q.month.mastered}/${q.month.tested} ý`}</p></div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {qs.map((x, i) => (
            <div key={x.id} className="space-y-1.5">
              <p className="text-xs text-slate-400">Câu {i + 1} · {x.rule_title}</p>
              <p className="text-sm font-medium text-slate-800">{x.question}</p>
              <div className="space-y-1.5">
                {x.options.map((o, oi) => (
                  <button key={oi} type="button" onClick={() => setPick(p => ({ ...p, [x.id]: oi }))}
                    className={`w-full text-left text-sm rounded-lg border px-3 py-2 min-h-11 sm:min-h-9 ${pick[x.id] === oi ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-slate-200 hover:bg-slate-50'}`}>{o}</button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </FormSheet>
  )
}

// ── Quy định áp cho tôi: đọc + bấm "Tôi đã đọc và hiểu" (mỗi phiên bản một lần) ──
function RulesSheet({ rules, onClose }: { rules: MyRule[]; onClose: () => void }) {
  const { ack } = useRuleMutations()
  const [openId, setOpenId] = useState<string | null>(rules.find(r => r.need_ack)?.id ?? null)
  const [err, setErr] = useState<string | null>(null)
  return (
    <FormSheet open onClose={onClose} size="sm" title="Quy định áp cho bạn"
      footer={<Button className="h-11 sm:h-9 flex-1" variant="outline" onClick={onClose}>Đóng</Button>}>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
      <div className="space-y-2">
        {rules.map(r => (
          <div key={r.id} className={`rounded-lg border ${r.need_ack ? 'border-amber-300' : 'border-slate-200'}`}>
            <button type="button" onClick={() => setOpenId(openId === r.id ? null : r.id)} className="w-full flex items-center gap-2 px-3 py-2 text-left min-h-11 sm:min-h-9">
              <span className="flex-1 min-w-0 text-sm font-medium text-slate-800">{r.title}</span>
              {r.need_ack ? <StatusBadge tone="amber">{r.acked_version ? 'Có thay đổi' : 'Chưa đọc'}</StatusBadge> : <StatusBadge tone="blue">Đã đọc</StatusBadge>}
            </button>
            {openId === r.id && (
              <div className="px-3 pb-3 space-y-2">
                <p className="text-sm text-slate-700 whitespace-pre-wrap">{r.body}</p>
                <RuleClip clip={null} scene={r.clip_scene} />
                <p className="text-[11px] text-slate-400">Phiên bản {r.version} · cập nhật {formatDate(r.updated_at.slice(0, 10))}</p>
                {r.need_ack && (
                  <Button className="h-11 sm:h-9 w-full" disabled={ack.isPending}
                    onClick={async () => { setErr(null); try { await ack.mutateAsync(r.id) } catch (e) { setErr(apiErrorMessage(e)) } }}>
                    Tôi đã đọc và hiểu
                  </Button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </FormSheet>
  )
}

// ── KPI của tôi: điểm từng tháng, kỳ năm, sự việc + giải trình ──
function MyKpiSheet({ year, onClose }: { year: number; onClose: () => void }) {
  const { data } = useMyKpi(year)
  const k = myKpiOn(data)
  const { feedback } = useKpiMutations()
  const [fbFor, setFbFor] = useState<KpiEvent | null>(null)
  const [fbText, setFbText] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const levels = k?.ruleset?.params.levels ?? []
  const fbDays = k?.ruleset?.params.feedback_days ?? 0
  const canFeedback = (e: KpiEvent) => !e.feedback && e.kind === 'violation' && e.source === 'app' && fbDays > 0
    && (Date.now() - utcMs(e.created_at)) / 86_400_000 <= fbDays
  const months = useMemo(() => [...new Set([...(k?.months ?? []), ...(k?.current ? [k.current.month] : [])])].sort(), [k])
  if (!k) return null
  const res = k.period?.result

  return (
    <FormSheet open onClose={onClose} size="md" title={`KPI của tôi — ${year}`}
      footer={<Button className="h-11 sm:h-9 flex-1" variant="outline" onClick={onClose}>Đóng</Button>}>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span className="text-slate-500">Bộ tiêu chí: <b className="text-slate-700">{k.criteria_set.name}</b></span>
          {res && <span className="text-slate-500">Điểm năm: <b className="text-slate-800 tabular-nums">{fmtPts(res.score)}</b> <StatusBadge tone={gradeTone(res.grade)}>Loại {res.grade}</StatusBadge></span>}
        </div>
        <div className="overflow-x-auto">
          <table className="text-xs border-collapse">
            <thead><tr>{months.map(m => <th key={m} className="px-2 py-1 font-semibold text-slate-500 border-b whitespace-nowrap">T{Number(m.slice(5))}</th>)}</tr></thead>
            <tbody><tr>{months.map(m => {
              const v = k.period?.months[m]
              const cur = k.current && k.current.month === m ? k.current.total : null
              const shown = v ?? cur
              return <td key={m} className={`px-2 py-1 text-center tabular-nums whitespace-nowrap ${v == null && cur != null ? 'text-slate-400' : 'text-slate-800'}`}>{shown == null ? '—' : fmtPts(shown)}</td>
            })}</tr></tbody>
          </table>
          <p className="text-[11px] text-slate-400 mt-1">Số xám là tháng chưa chốt, còn thay đổi.</p>
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-slate-600">Sự việc trong năm</p>
          {k.events.length === 0 && <p className="text-xs text-slate-400">Chưa có lỗi hay lời khen nào.</p>}
          {k.events.map(e => (
            <div key={e.id} className="rounded-lg border border-slate-200 px-3 py-2 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-slate-500 tabular-nums">{formatDate(e.event_date)}</span>
                {e.kind === 'commend' ? <StatusBadge tone="green">Khen</StatusBadge> : <StatusBadge tone="red">{levelName(levels, e.level_code)}</StatusBadge>}
                <StatusBadge tone={eventStatusTone(e.status)}>{eventStatusLabel(e.status)}</StatusBadge>
              </div>
              <p className="text-xs text-slate-700">{e.criterion_name ?? e.description ?? ''}{e.criterion_name && e.description ? ` — ${e.description}` : ''}</p>
              {e.feedback && <p className="text-[11px] text-slate-500">Giải trình của bạn: {e.feedback}</p>}
              {canFeedback(e) && <button type="button" className="text-xs text-blue-700 underline" onClick={() => { setFbFor(e); setFbText('') }}>Gửi giải trình</button>}
            </div>
          ))}
        </div>
      </div>
      {fbFor && (
        <FormSheet open onClose={() => setFbFor(null)} size="sm" title="Gửi giải trình"
          footer={<><Button variant="outline" className="h-11 sm:h-9" onClick={() => setFbFor(null)}>Hủy</Button>
            <Button className="h-11 sm:h-9 flex-1" disabled={!fbText.trim() || feedback.isPending}
              onClick={async () => { setErr(null); try { await feedback.mutateAsync({ id: fbFor.id, feedback: fbText.trim() }); setFbFor(null) } catch (e) { setErr(apiErrorMessage(e)); setFbFor(null) } }}>Gửi</Button></>}>
          <p className="text-xs text-slate-500 mb-2">{formatDate(fbFor.event_date)} · {fbFor.criterion_name}</p>
          <textarea value={fbText} onChange={e => setFbText(e.target.value)} rows={5} maxLength={2000}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 outline-none" placeholder="Bạn trình bày lý do hoặc hoàn cảnh…" />
        </FormSheet>
      )}
    </FormSheet>
  )
}
