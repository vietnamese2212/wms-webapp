// KHUNG QUY TRÌNH (25/12/2026) — cả quy định trên một "hình" bằng chữ: các bước · phải làm / không được làm · trường hợp → cách làm · con số cần nhớ.
// Dùng ở ba chỗ: hình tổng kết khi phim hết, nút "Xem luôn quy trình", và minh họa mặc định của quy định chưa có clip (gồm quy định thêm sau này).
// Nội dung do máy chủ gom từ ý đã khai (backend utils/ruleQuiz.boardOf) ⇒ sửa quy định thì khung đổi theo, không ai phải vẽ lại.
import { ArrowRight, Check, X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ClipCard, ClipLine } from './RuleClip'
import type { FilmStep } from './RuleFilm'

export type BoardSection = { kind: 'steps' | 'dos' | 'cases' | 'facts' | 'text'; title: string; lines: ClipLine[] }

/** Vế trước mũi tên của dòng "trường hợp → cách làm" */
export const whenOf = (l: ClipLine) => (l.then ? l.text.slice(0, -l.then.length).replace(/ → $/, '') : l.text)
/** Khung của riêng một ý, khi chưa có khung cả quy định (màn khai ý: quy định chưa lưu). */
export const boardOfClip = (c: ClipCard): BoardSection[] => [{
  kind: c.numbered ? 'steps' : c.lines.some(l => l.then) ? 'cases' : c.lines.length === 1 ? 'facts' : 'dos', title: '',
  lines: c.lines.length === 1 && !c.numbered && !c.lines[0].then ? [{ ...c.lines[0], text: `${c.title} → ${c.lines[0].text}`, then: c.lines[0].text }] : c.lines,
}]
/** Khung của một phim, khi quy định chưa khai ý nào. */
export const boardOfFilm = (steps: FilmStep[]): BoardSection[] => [{ kind: 'dos', title: '', lines: steps.filter(s => s.ok !== undefined).map(s => ({ text: s.text, ok: s.ok === true })) }]

/** Dòng câu vừa hỏi. Không dùng màu xanh lá / đỏ / vàng: màn đáp án đã dùng chúng để nói đúng hay sai. */
const HIT = 'self-start rounded-md bg-sky-100 ring-4 ring-sky-100'
const words = 'min-w-0 break-words text-[15px] leading-snug'

function Steps({ lines }: { lines: ClipLine[] }) {
  return (
    <ol>
      {lines.map((l, i) => (
        <li key={i} className="relative flex gap-3 pb-3.5 last:pb-0">
          {i < lines.length - 1 && <span aria-hidden className="absolute bottom-0 left-[15px] top-8 w-0.5 bg-sky-200" />}
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sky-800 text-sm font-bold text-white">{i + 1}</span>
          <span className={`mt-1.5 font-medium text-slate-900 ${words} ${l.hit ? HIT : ''}`}>{l.text}</span>
        </li>
      ))}
    </ol>
  )
}
function Marked({ lines, ok, name }: { lines: ClipLine[]; ok: boolean; name: string }) {
  if (!lines.length) return null
  const Icon = ok ? Check : X
  return (
    <div className="min-w-0">
      <p className={`mb-1.5 flex items-center gap-1.5 text-sm font-semibold ${ok ? 'text-green-800' : 'text-red-700'}`}><Icon className="h-4 w-4 shrink-0" aria-hidden />{name}</p>
      <ul className="space-y-1.5">
        {lines.map((l, i) => (
          <li key={i} className="flex gap-2.5 pl-1.5">
            <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
            <span className={`text-slate-900 ${words} ${l.hit ? HIT : ''}`}>{l.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
/** Các trường hợp chung một cách làm thì gộp lại, cách làm chỉ nói một lần. */
function Cases({ lines }: { lines: ClipLine[] }) {
  const by = new Map<string, ClipLine[]>()
  for (const l of lines) by.set(l.then ?? '', [...(by.get(l.then ?? '') ?? []), l])
  return (
    <ul className="space-y-2">
      {[...by].map(([then, ls]) => (
        <li key={then} className="overflow-hidden rounded-lg border border-slate-200">
          <div className={ls.length > 1 ? 'space-y-1 px-3 py-2' : 'px-3 py-2'}>
            {ls.map((l, i) => <p key={i} className={`flex gap-2 text-slate-700 ${words}`}>{ls.length > 1 && <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />}<span className={`min-w-0 ${l.hit ? HIT : ''}`}>{whenOf(l)}</span></p>)}
          </div>
          <p className={`flex gap-2 bg-sky-50 px-3 py-2 font-semibold text-sky-900 ${words}`}><ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-sky-700" aria-hidden /><span className="min-w-0">{then}</span></p>
        </li>
      ))}
    </ul>
  )
}
const Facts = ({ lines }: { lines: ClipLine[] }) => (
  <dl className="divide-y divide-slate-200">
    {lines.map((l, i) => (
      <div key={i} className="py-2 first:pt-0 last:pb-0">
        <dt className="text-sm leading-snug text-slate-600">{whenOf(l)}</dt>
        <dd className={`mt-0.5 w-fit text-base font-bold leading-snug text-sky-900 ${l.hit ? HIT : ''}`}>{l.then}</dd>
      </div>
    ))}
  </dl>
)

/** Nguyên văn quy định chưa khai ý: dòng "1. …" thành bước có số, dòng "- …" thành gạch đầu dòng. */
const Body = ({ lines }: { lines: ClipLine[] }) => (
  <div className="space-y-2.5">
    {lines.map((l, i) => {
      const [, no, step] = l.text.match(/^(\d{1,2})[.)]\s+(.+)$/) ?? [], [, item] = l.text.match(/^[-•+*]\s*(.+)$/) ?? []
      if (step) return <p key={i} className="flex gap-3"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sky-800 text-sm font-bold text-white">{no}</span><span className={`mt-1.5 font-medium text-slate-900 ${words}`}>{step}</span></p>
      if (item) return <p key={i} className={`flex gap-2 pl-1 text-slate-900 ${words}`}><span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-700" /><span className="min-w-0">{item}</span></p>
      return <p key={i} className={`text-slate-900 ${words}`}>{l.text}</p>
    })}
  </div>
)

export function RuleBoard({ title, sections, action }: { title: string; sections: BoardSection[]; action?: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-sky-900 bg-white animate-in fade-in duration-200" data-testid="rule-board" aria-label={`Quy trình: ${title}`}>
      <header className="flex items-center gap-3 bg-sky-900 py-2 pl-3.5 pr-2 text-white">
        <div className="min-w-0 flex-1 py-1">
          <p className="text-xs text-sky-200">Quy trình</p>
          <h4 className="break-words text-base font-semibold leading-snug [text-wrap:balance]">{title}</h4>
        </div>
        {action}
      </header>
      <div className="divide-y divide-slate-200">
        {sections.map((s, i) => (
          <div key={i} className="px-3.5 py-3.5">
            {s.title && s.title !== title && <p className="mb-2.5 text-sm font-semibold text-slate-700">{s.title}</p>}
            {s.kind === 'steps' ? <Steps lines={s.lines} />
              : s.kind === 'dos' ? <div className="space-y-3.5"><Marked ok name="Phải làm" lines={s.lines.filter(l => l.ok)} /><Marked ok={false} name="Không được làm" lines={s.lines.filter(l => !l.ok)} /></div>
              : s.kind === 'cases' ? <Cases lines={s.lines} />
              : s.kind === 'facts' ? <Facts lines={s.lines} />
              : <Body lines={s.lines} />}
          </div>
        ))}
      </div>
    </section>
  )
}

/** Khung chữ của MỘT dòng, đứng cùng hàng với các clip khi dòng đó chưa có clip. */
export function TextTile({ line, no, big, wide, bare }: { line: ClipLine; no: number | null; big?: boolean; wide?: boolean; bare?: boolean }) {
  return (
    <figure className={`flex min-w-0 flex-col justify-center gap-2 rounded-lg p-3 text-white ${big ? 'col-span-2 min-h-40' : wide ? 'col-span-2 min-h-24' : 'min-h-32'} ${line.ok ? 'bg-sky-900' : 'bg-red-800'}`} data-testid="rule-text">
      {!(line.then && no === null) && <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white text-sm font-bold ${line.ok ? 'text-sky-900' : 'text-red-800'}`}>{no ?? (line.ok ? <Check className="h-4 w-4" aria-label="Đúng" /> : <X className="h-4 w-4" aria-label="Không được" />)}</span>}
      <figcaption className={`break-words font-semibold leading-snug [text-wrap:pretty] ${big ? 'text-lg' : 'text-sm'}`}>
        {line.then ? <><span className={bare ? '' : 'font-normal text-sky-100'}>{whenOf(line)}</span>{!bare && <span className="mt-1.5 block"><ArrowRight className="mr-1 inline h-4 w-4 align-[-3px] text-sky-300" aria-hidden />{line.then}</span>}</> : line.text}
      </figcaption>
    </figure>
  )
}
