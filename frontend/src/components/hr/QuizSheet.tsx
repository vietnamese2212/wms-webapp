// ÔN ĐẦU CA — mỗi lần một câu (23/12/2026): chạm đáp án là chấm ngay → thấy đúng / sai + minh họa → câu tiếp theo → kết quả.
// Mỗi thông tin nói MỘT lần, ở một chỗ (02/01/2027, người dùng báo màn đáp án rối mắt): dải đáy = đúng hay sai · danh sách = đáp án nào đúng, mình chọn cái nào, vì sao ·
// bên phải / bên dưới = một hình minh họa (AnswerMedia.tsx). Chỉ đáp án đúng được tô nền; đáp án chọn sai chỉ có dấu và chữ; các đáp án khác mờ đi, đứng yên tại chỗ.
// Điện thoại phủ kín màn, máy tính là hộp giữa màn; bàn phím 1–9 / A–J trả lời, Enter đi tiếp.
// Chấm xong đứng yên cho người học đọc và xem phim; chỉ sang câu mới khi bấm "Câu tiếp theo" (24/12, thay bản tự nhảy câu).
// Không có nút "Trả lời" riêng: 23/12 người dùng chọn xong tưởng đã trả lời, thấy app đứng yên. Nút "Câu tiếp theo" luôn hiện, mờ tới khi chấm xong.
// Lựa chọn đã trả lời thì khoá ở máy chủ; thoát giữa chừng, đổi máy ⇒ mở lại đúng câu đang dở. Luật: docs/modules/hr_rules.md.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowRight, BookOpen, Check, ChevronDown, User, Users, X } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { apiErrorCode, apiErrorMessage } from '@/utils/apiError'
import { formatDateTime } from '@/utils/formatters'
import { KPI_KEYS, quizOn, useMyRules, useQuizAnswer, useQuizPractice, useQuizToday, type QuizOn, type QuizQuestion } from '@/api/staffKpi'
import { AnswerMedia } from './AnswerMedia'
import { fmtPct } from './kpiFormat'

const LETTERS = 'ABCDEFGHIJ'
/** Màn vừa đổi câu thì chưa nhận chạm trong chừng này: cú chạm đó nhắm vào câu cũ, mà chạm là chấm luôn. */
const TAP_GUARD_MS = 400
const isAnswered = (x: QuizQuestion) => x.choice !== undefined
const isRight = (x: QuizQuestion) => isAnswered(x) && x.choice === x.correct_index

/** Mỗi ngày một bài: sang ngày mới (app để mở qua đêm) thì dựng lại từ đầu, không mang vị trí câu và đáp án của bài hôm trước. */
export function QuizSheet({ onClose }: { onClose: () => void }) {
  const q = quizOn(useQuizToday(true).data)
  const more = useQuizPractice()
  const [set, setSet] = useState<{ n: number; questions: QuizQuestion[] } | null>(null)
  if (!q) return null
  // Luyện thêm: máy tự chấm, không gửi gì về máy chủ
  const practise = { run: () => more.mutate(undefined, { onSuccess: questions => setSet(s => ({ n: (s?.n ?? 0) + 1, questions })) }), busy: more.isPending, err: more.error ? apiErrorMessage(more.error) : null }
  return set ? <Player key={`luyen-${set.n}`} q={{ ...q, questions: set.questions, completed_at: null, month: null }} practice more={practise} onClose={onClose} />
    : <Player key={q.work_date} q={q} more={practise} onClose={onClose} />
}

type More = { run: () => void; busy: boolean; err: string | null }
function Player({ q, practice = false, more, onClose }: { q: QuizOn; practice?: boolean; more: More; onClose: () => void }) {
  const qc = useQueryClient()
  const answer = useQuizAnswer()
  // Phần giải thích giữ tại màn: lượt tải lại nền sau câu cuối không được làm mất clip đang xem
  const [revealed, setRevealed] = useState<Record<string, QuizQuestion>>({})
  const qs = q.questions.map(x => revealed[x.id] ?? x)
  const [at, setAt] = useState(() => { const i = qs.findIndex(x => !isAnswered(x)); return i < 0 ? qs.length : i })
  const [pick, setPick] = useState<number | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [armed, setArmed] = useState(false)
  const body = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null), main = useRef<HTMLButtonElement>(null)
  const cur = qs[at]
  const done = cur ? isAnswered(cur) : false
  // Câu mới ⇒ về đầu, đặt tiêu điểm vào câu hỏi (máy đọc màn hình đọc câu, phím số dùng được ngay); chấm xong ⇒ tiêu điểm vào nút đi tiếp
  useEffect(() => { body.current?.scrollTo({ top: 0 }); heading.current?.focus({ preventScroll: true }) }, [at])
  useEffect(() => {
    const b = body.current
    if (!done || !b) return
    main.current?.focus({ preventScroll: true }); b.scrollTo({ top: 0 })
    // Câu dài: đáp án đúng nằm dưới mép màn thì kéo lên vừa đủ thấy
    const right = b.querySelector('[data-state=right]'), over = right ? right.getBoundingClientRect().bottom + 12 - b.getBoundingClientRect().bottom : 0
    if (over > 0) b.scrollTo({ top: over })
  }, [done])

  useEffect(() => { setArmed(false); const id = setTimeout(() => setArmed(true), TAP_GUARD_MS); return () => clearTimeout(id) }, [at])

  async function send(choice: number) {
    if (!cur || done || answer.isPending) return
    setErr(null); setPick(choice)
    if (practice) { setRevealed(m => ({ ...m, [cur.id]: { ...cur, choice } })); return }
    try {
      const r = await answer.mutateAsync({ question_id: cur.id, choice })
      setRevealed(m => ({ ...m, [cur.id]: r.question }))
    } catch (e) {
      setErr(apiErrorMessage(e)); setPick(null)
      // Quy định vừa sửa, hoặc máy khác đã làm xong ⇒ lấy bộ câu hiện tại
      if (['QUIZ_STALE', 'QUIZ_DONE'].includes(apiErrorCode(e) ?? '')) {
        await qc.invalidateQueries({ queryKey: KPI_KEYS.quiz })
        setRevealed({})
        const now = quizOn(qc.getQueryData(KPI_KEYS.quiz))?.questions ?? []
        const i = now.findIndex(x => !isAnswered(x))
        setAt(i < 0 ? now.length : i)
      }
    }
  }
  function next() { setPick(null); setErr(null); setAt(i => { const k = qs.findIndex((x, n) => n > i && !isAnswered(x)); return k < 0 ? qs.length : k }) }
  const last = !qs.some((x, n) => n !== at && !isAnswered(x))

  function onKey(e: KeyboardEvent<HTMLElement>) {
    if (!cur || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'Enter') {
      if ((e.target as HTMLElement).closest('summary,a,[data-back-close],[data-quiz-main],[data-testid=rule-clip]')) return
      if (done) { e.preventDefault(); next() }
      return
    }
    if (done || answer.isPending || e.key.length !== 1) return
    const i = /[1-9]/.test(e.key) ? Number(e.key) - 1 : LETTERS.indexOf(e.key.toUpperCase())
    if (i >= 0 && i < cur.options.length) void send(i)
  }
  const btn = 'h-12 shrink-0 px-5 text-sm font-semibold sm:h-10 sm:min-w-[160px]'

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent data-testid="quiz" aria-describedby={undefined} onKeyDown={onKey} onOpenAutoFocus={e => { e.preventDefault(); heading.current?.focus() }}
        className="max-sm:[&>[data-back-close]]:right-1.5 max-sm:[&>[data-back-close]]:top-1.5 max-sm:[&>[data-back-close]]:h-11 max-sm:[&>[data-back-close]]:w-11 flex h-[100dvh] max-h-none w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:h-[min(760px,calc(100dvh-3rem))] sm:w-full sm:max-w-2xl lg:max-w-5xl sm:rounded-xl sm:border">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 pl-4 pr-14 sm:pl-6">
          <DialogTitle className="shrink-0 text-sm font-semibold text-slate-800">{practice ? (cur ? 'Luyện thêm' : 'Kết quả luyện') : cur ? 'Ôn đầu ca' : 'Kết quả ôn'}</DialogTitle>
          {cur && <Progress qs={qs} at={at} />}
        </header>
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-10 sm:py-8 lg:px-8 lg:py-6">
          {cur ? (
            <div key={cur.id} className="mx-auto grid max-w-xl gap-5 animate-in fade-in duration-150 lg:max-w-none lg:grid-cols-2 lg:items-start lg:gap-8">
              <div className="min-w-0 space-y-5">
              <div className="space-y-2.5">
                <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-slate-500">
                  {cur.common !== undefined && <><Audience common={cur.common} /><span aria-hidden>·</span></>}
                  <span className="min-w-0">{cur.rule_title}</span>
                </p>
                <h3 ref={heading} tabIndex={-1} className="text-xl font-semibold leading-snug text-slate-900 outline-none [text-wrap:pretty]" data-testid="quiz-question">{cur.question}</h3>
              </div>
              <Options q={cur} pick={pick} onPick={i => void send(i)} disabled={answer.isPending || !armed} />
              </div>
              {done ? (
                <div className="min-w-0 space-y-3 animate-in fade-in duration-200" data-testid="quiz-feedback">
                  <AnswerMedia key={cur.id} q={cur} />
                  {cur.rule_body && <RuleText body={cur.rule_body} />}
                </div>
              ) : <div className="hidden aspect-[4/3] place-items-center rounded-xl bg-slate-50 text-sm text-slate-500 lg:grid">Trả lời xong sẽ có minh họa ở đây</div>}
            </div>
          ) : <div className="mx-auto max-w-xl"><Result qs={qs} at={q.completed_at} month={q.month ?? null} practice={practice} /></div>}
        </div>
        <footer className={`shrink-0 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-colors duration-200 sm:px-10 sm:py-4 lg:px-8 ${!cur || !done ? 'border-slate-200 bg-white' : isRight(cur) ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50'}`}>
          {/* Một hàng ở mọi cỡ màn: nút đi tiếp không đổi chỗ trước và sau khi trả lời. Báo lỗi dài thì đứng riêng một hàng bên trên. */}
          <div className="mx-auto flex max-w-xl flex-wrap items-center justify-end gap-x-3 gap-y-2 lg:max-w-none">
            <div aria-live="polite" className={`min-w-0 flex-1 ${err || (!cur && more.err) ? 'max-sm:basis-full' : ''}`}>
              {err || (!cur && more.err) ? <p role="alert" className="text-sm text-red-700">{err || more.err}</p>
                : cur && done ? <Verdict q={cur} />
                  : cur ? <p className="text-sm text-slate-500">{answer.isPending ? 'Đang chấm…' : 'Chọn một đáp án'}{!answer.isPending && <span className="hidden [@media(hover:hover)]:sm:inline"> (phím 1–{cur.options.length})</span>}</p> : null}
            </div>
            {!cur ? <div className="flex gap-2">{(practice || q.completed_at) && qs.length > 0 && <Button variant="outline" className={btn} disabled={more.busy} onClick={more.run}>{more.busy ? 'Đang lấy câu…' : practice ? 'Luyện tiếp' : 'Luyện thêm'}</Button>}<Button className={btn} onClick={onClose}>Đóng</Button></div>
              : <Button ref={main} data-quiz-main className={btn} disabled={!done} onClick={next}>{last ? 'Xem kết quả' : 'Câu tiếp theo'}{!last && <ArrowRight className="ml-1.5 h-4 w-4" />}</Button>}
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  )
}

/** Dải đáy sau khi chấm: chỉ nói đúng hay sai. Đáp án và lý do nằm ngay trên dòng của nó, không nhắc lại ở đây. */
function Verdict({ q }: { q: QuizQuestion }) {
  const ok = isRight(q), Icon = ok ? Check : X
  return (
    <p className={`flex items-center gap-2.5 text-lg font-semibold leading-tight ${ok ? 'text-green-800' : 'text-red-800'}`} data-testid="quiz-verdict">
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-white ${ok ? 'bg-green-600' : 'bg-red-600'}`}><Icon className="h-5 w-5" aria-hidden /></span>{ok ? 'Chính xác' : 'Chưa đúng'}
    </p>
  )
}

function Audience({ common }: { common: boolean }) {
  const Icon = common ? Users : User
  return <span className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-slate-600"><Icon className="h-3.5 w-3.5" aria-hidden />{common ? 'Chung cả kho' : 'Theo vị trí của bạn'}</span>
}

/** Chỉ nói đang ở câu mấy. Đúng / sai của từng câu xem ở màn kết quả, không thêm một dải xanh đỏ ở đầu màn. */
function Progress({ qs, at }: { qs: QuizQuestion[]; at: number }) {
  return (
    <>
      <div className="flex min-w-0 flex-1 gap-1" aria-hidden>
        {qs.map((x, i) => (
          <span key={x.id} className={`h-2 flex-1 rounded-full transition-colors duration-200 ${isAnswered(x) ? 'bg-blue-600' : i === at ? 'bg-blue-300' : 'bg-slate-200'}`} />
        ))}
      </div>
      <span className="shrink-0 text-xs font-semibold tabular-nums text-slate-600" aria-label={`Câu ${at + 1} trên ${qs.length}`}>{at + 1}/{qs.length}</span>
    </>
  )
}

function Options({ q, pick, onPick, disabled }: { q: QuizQuestion; pick: number | null; onPick: (i: number) => void; disabled: boolean }) {
  const done = isAnswered(q)
  // Đúng / Sai, Đạt / Không đạt: hai nút cạnh nhau
  const pair = q.options.length === 2 && q.options.every(o => o.length <= 14)
  return (
    <div role="radiogroup" aria-label={q.question} className={pair ? 'grid grid-cols-2 gap-2' : 'space-y-2'}>
      {q.options.map((text, i) => {
        const mine = i === q.choice, state = !done ? (pick === i ? 'picked' : 'open') : i === q.correct_index ? 'right' : mine ? 'wrong' : 'rest', look = LOOK[state]
        // Lý do chỉ ở hai dòng người học cần: đáp án đúng và đáp án mình vừa chọn
        const label = state === 'right' ? (mine ? 'Bạn chọn đúng' : 'Đáp án đúng') : state === 'wrong' ? 'Bạn chọn' : '', why = label ? q.why?.[i] : ''
        return (
          <button key={i} type="button" role="radio" aria-checked={done ? mine : pick === i} disabled={done || disabled} onClick={() => onPick(i)} data-state={state}
            className={`flex min-h-[56px] w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-[15px] transition-colors duration-150 ${look.box}`}>
            <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg text-sm font-semibold ${look.mark}`}>
              {state === 'right' ? <Check className="h-5 w-5" aria-hidden /> : state === 'wrong' ? <X className="h-5 w-5" aria-hidden /> : LETTERS[i]}
            </span>
            <span className="min-w-0 flex-1 break-words leading-snug">
              {text}
              {label && <span className="mt-1 block text-sm font-normal text-slate-600" data-testid="quiz-why"><b className={`font-semibold ${look.label}`}>{label}</b>{why && ` · ${why}`}</span>}
            </span>
          </button>
        )
      })}
    </div>
  )
}
const LOOK = {
  open: { box: 'border-slate-300 text-slate-800 hover:border-slate-400 hover:bg-slate-50', mark: 'bg-slate-100 text-slate-600', label: '' },
  picked: { box: 'border-blue-600 bg-blue-50 text-blue-900', mark: 'bg-blue-600 text-white', label: '' },
  right: { box: 'border-green-600 bg-green-50 font-semibold text-slate-900 ring-1 ring-green-600', mark: 'bg-green-600 text-white', label: 'text-green-800' },
  wrong: { box: 'border-slate-300 text-slate-800', mark: 'bg-white text-red-600 ring-1 ring-inset ring-red-600', label: 'text-red-700' },
  rest: { box: 'border-transparent text-slate-500', mark: 'text-slate-400', label: '' },
} as const

function RuleText({ body }: { body: string }) {
  return (
    <details className="group/rule rounded-lg border border-slate-200">
      <summary className="flex min-h-11 sm:min-h-9 cursor-pointer list-none items-center gap-2 px-3 text-xs font-medium text-slate-700 [&::-webkit-details-marker]:hidden">
        <BookOpen className="h-4 w-4 text-slate-400" /><span className="flex-1">Đọc quy định đầy đủ</span><ChevronDown className="h-4 w-4 text-slate-400 transition-transform duration-150 group-open/rule:rotate-180" />
      </summary>
      <p className="whitespace-pre-wrap border-t border-slate-200 px-3 py-2.5 text-sm leading-relaxed text-slate-700">{body}</p>
    </details>
  )
}

function Result({ qs, at, month, practice }: { practice: boolean; qs: QuizQuestion[]; at: string | null; month: NonNullable<ReturnType<typeof quizOn>>['month'] }) {
  const right = qs.filter(isRight).length, n = qs.length, part = n ? right / n : 0
  const R = 42, C = 2 * Math.PI * R
  const tone = part >= 0.8 ? 'stroke-green-500' : part >= 0.5 ? 'stroke-amber-500' : 'stroke-red-500'
  if (!n) return <p className="text-sm text-slate-500">Hôm nay không có câu ôn.</p>
  return (
    <div className="space-y-5 animate-in fade-in duration-150" data-testid="quiz-result">
      <div className="flex items-center gap-4">
        <svg viewBox="0 0 100 100" className="h-24 w-24 shrink-0" role="img" aria-label={`Đúng ${right}/${n} câu`}>
          <circle cx="50" cy="50" r={R} fill="none" strokeWidth="9" className="stroke-slate-100" />
          <circle cx="50" cy="50" r={R} fill="none" strokeWidth="9" strokeLinecap="round" className={tone} strokeDasharray={`${C * part} ${C}`} transform="rotate(-90 50 50)" />
          <text x="50" y="58" textAnchor="middle" className="fill-slate-900 text-[24px] font-semibold">{right}/{n}</text>
        </svg>
        <div className="min-w-0">
          <p className="text-lg font-semibold text-slate-900">{right === n ? 'Đúng hết' : `Đúng ${right}/${n} câu`}</p>
          <p className="text-sm text-slate-500">{practice ? 'Bài luyện, không tính vào kết quả ôn.' : right === n ? 'Hẹn bạn buổi ôn tiếp theo.' : 'Xem lại câu sai bên dưới.'}</p>
          {at && <p className="mt-0.5 text-xs text-slate-400">{formatDateTime(at)}</p>}
        </div>
      </div>
      {month && (
        <dl className="grid grid-cols-2 divide-x divide-slate-200 rounded-xl border border-slate-200" data-testid="quiz-month">
          <Stat label="Chuyên cần tháng này" value={fmtPct(month.diligence)} note={month.work_days ? `${month.done_days}/${month.work_days} ngày đi làm` : 'Chưa có chấm công'} />
          <Stat label="Độ thuộc" value={fmtPct(month.mastery)} note={month.mastery == null ? 'Ôn thêm để có số' : `${month.mastered}/${month.tested} ý đã thuộc`} />
        </dl>
      )}
      <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">{qs.map(x => <ResultItem key={x.id} x={x} />)}</ul>
    </div>
  )
}

/** Một câu ở màn kết quả: câu sai ghi sẵn mình chọn gì và đáp án; minh họa chỉ mở khi bấm, mỗi câu tự quyết. */
function ResultItem({ x }: { x: QuizQuestion }) {
  const [open, setOpen] = useState(false)
  const rules = useMyRules(true), rule = rules.data?.rules.find(r => r.id === x.rule_id)
  const ok = isRight(x), Icon = ok ? Check : X, full = { ...x, clip_scene: x.clip_scene ?? rule?.clip_scene, rule_body: x.rule_body || rule?.body || '' }
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-12 w-full items-start gap-2.5 px-3 py-3 text-left">
        <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-white ${ok ? 'bg-green-600' : 'bg-red-600'}`}><Icon className="h-3 w-3" aria-label={ok ? 'Đúng' : 'Sai'} /></span>
        <span className="min-w-0 flex-1 space-y-1 text-sm">
          <span className="block font-medium text-slate-900">{x.question}</span>
          {!ok && x.choice !== undefined && <span className="block text-slate-600">Bạn chọn: {x.options[x.choice]}</span>}
          {(!ok || open) && x.correct_index !== undefined && <span className="block text-slate-900"><b className="font-semibold text-green-800">Đáp án đúng:</b> {x.options[x.correct_index]}</span>}
        </span>
        <ChevronDown className={`mt-0.5 h-4 w-4 shrink-0 text-slate-400 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && <div className="space-y-2 px-3 pb-3 sm:pl-[42px]"><AnswerMedia q={full} />{full.rule_body && <RuleText body={full.rule_body} />}</div>}
    </li>
  )
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="px-3 py-2.5">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums text-slate-900">{value}</dd>
      <dd className="text-xs text-slate-500">{note}</dd>
    </div>
  )
}
