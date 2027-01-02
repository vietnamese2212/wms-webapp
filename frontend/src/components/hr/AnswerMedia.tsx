// MINH HỌA Ở MÀN ĐÁP ÁN (02/01/2027) — mỗi lúc MỘT hình: clip của dòng câu vừa hỏi, các dòng khác nằm sau nút lật; xem hết thì khung quy trình mở ngay bên dưới.
// Trước đây mọi clip (tới 7 ô, ô nào cũng có dấu ✓ / ✗) và khung quy trình mở cùng lúc ⇒ người học không biết nhìn đâu; câu "việc nào KHÔNG được làm"
// còn có dấu ✓ ở đáp án và dấu ✗ ở clip của chính đáp án đó. Nhãn trên hình vì vậy là CHỮ trên nền tối, không dùng màu xanh / đỏ của đúng / sai.
// Màn khai ý và sổ quy định vẫn dùng RuleClip (xem mọi dòng cùng lúc).
import { useRef, useState } from 'react'
import { Ban, Check, ChevronLeft, ChevronRight, ExternalLink, Film, Image, ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { QuizQuestion } from '@/api/staffKpi'
import { PicClip, PlayDot } from './PicMedia'
import { RuleBoard, boardOfClip, boardOfFilm } from './RuleBoard'
import { LineText, RuleClip, ZoomDialog, type Shown } from './RuleClip'
import { sceneOf } from './RuleScene'
import { picOf } from './rulePics'

const wide = 'h-11 w-full bg-white sm:h-9'

export function AnswerMedia({ q }: { q: QuizQuestion }) {
  const clip = q.clip, scene = sceneOf(q.clip_scene), box = useRef<HTMLDivElement>(null)
  const shown: Shown[] = (clip?.lines ?? []).map((line, i) => ({ line, no: clip?.numbered ? i + 1 : null })).filter(x => picOf(x.line.pic))
  const asked = shown.findIndex(x => x.line.hit)
  const sections = q.board?.length ? q.board : clip?.lines.length ? boardOfClip(clip) : scene ? boardOfFilm(scene.film.steps) : []
  // Mở đầu bằng hình sát câu hỏi nhất: clip của dòng vừa hỏi → phim → clip của chuỗi bước. Dòng vừa hỏi không có clip thì vào thẳng khung quy trình.
  const first = asked >= 0 ? 'clip' : scene ? 'film' : clip?.numbered && shown.length ? 'clip' : 'board'
  const [view, setView] = useState<'clip' | 'film' | 'board'>(first)
  const [at, setAt] = useState(Math.max(0, asked))
  const [board, setBoard] = useState(false)   // khung quy trình dưới clip
  const [zoom, setZoom] = useState(false)
  if (!sections.length) return null

  const cur = shown[at], pic = picOf(cur?.line.pic)
  const openBoard = () => { setBoard(true); requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'nearest' })) }
  // Chuỗi bước: hết clip bước này sang bước kế. Còn lại: đứng ở hình cuối cho người học đọc.
  const ended = () => { if (clip?.numbered && at < shown.length - 1) setAt(at + 1); else setBoard(true) }
  const sheet = <RuleBoard title={q.rule_title} sections={sections} />
  const clipButton = shown.length > 0 && <Button type="button" variant="outline" className={wide} onClick={() => { setBoard(false); setView('clip') }}><Image className="mr-1.5 h-4 w-4" />Xem clip</Button>

  return (
    <div className="space-y-2.5" data-testid="rule-clip">
      {view === 'film' && <><RuleClip plain clip={null} board={sections} name={q.rule_title} scene={q.clip_scene} autoPlay />{clipButton}</>}
      {view === 'board' && <>{sheet}{clipButton}</>}
      {view === 'clip' && cur && pic && (
        <>
          <figure className="overflow-hidden rounded-xl border border-slate-200 bg-white" data-testid="rule-pic" data-pic={pic.key}>
            <button type="button" onClick={() => setZoom(true)} aria-label={`Xem lớn: ${cur.line.text}`} className="relative block aspect-[4/3] w-full bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sky-600">
              <PicClip key={pic.key} pic={pic} onEnd={ended} />
              <Tag x={cur} of={clip?.lines.length ?? 0} />
              {pic.clip && <PlayDot />}
            </button>
            <figcaption className="flex min-h-12 items-center gap-1 py-1 pl-3.5 pr-1 text-sm leading-snug">
              <span className="min-w-0 flex-1 py-1.5"><LineText line={{ ...cur.line, ok: true }} /></span>
              {shown.length > 1 && (
                <span className="flex shrink-0 items-center text-slate-600">
                  <Flip label="Clip trước" off={at === 0} onClick={() => setAt(at - 1)}><ChevronLeft className="h-5 w-5" /></Flip>
                  <span className="text-xs font-medium tabular-nums">{at + 1}/{shown.length}</span>
                  <Flip label="Clip sau" off={at === shown.length - 1} onClick={() => setAt(at + 1)}><ChevronRight className="h-5 w-5" /></Flip>
                </span>
              )}
            </figcaption>
          </figure>
          {zoom && <ZoomDialog shown={cur} onClose={() => setZoom(false)} onBoard={openBoard} />}
          {(!board || scene) && (
            <div className="flex flex-col gap-2 sm:flex-row">
              {!board && <Button type="button" variant="outline" className={wide} onClick={openBoard}><ListChecks className="mr-1.5 h-4 w-4" />Xem luôn quy trình</Button>}
              {scene && <Button type="button" variant="outline" className={wide} onClick={() => setView('film')}><Film className="mr-1.5 h-4 w-4" />Xem phim</Button>}
            </div>
          )}
          {board && <div ref={box}>{sheet}</div>}
        </>
      )}
      {q.clip_url && <a href={q.clip_url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 text-xs text-sky-700 sm:min-h-8"><ExternalLink className="h-3.5 w-3.5" />Xem video</a>}
    </div>
  )
}

/** Hình đang tả việc gì. Dòng "trường hợp → cách làm" không có nhãn: pallet hỏng mà ghi "Phải làm" thì dễ hiểu ngược. */
function Tag({ x, of }: { x: Shown; of: number }) {
  if (x.line.then && x.no === null) return null
  const Icon = x.line.ok ? Check : Ban
  return (
    <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-slate-900/80 px-2.5 py-1 text-xs font-semibold text-white">
      {x.no !== null ? `Bước ${x.no}/${of}` : <><Icon className="h-3.5 w-3.5" aria-hidden />{x.line.ok ? 'Làm đúng' : 'Không được làm'}</>}
    </span>
  )
}
function Flip({ label, off, onClick, children }: { label: string; off: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-label={label} disabled={off} onClick={onClick} className="grid h-11 w-11 place-items-center rounded-lg hover:bg-slate-100 disabled:opacity-30 sm:h-9 sm:w-9">{children}</button>
}
