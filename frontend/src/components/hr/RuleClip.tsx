// MINH HỌA CỦA MỘT Ý — phim (nếu quy định có chọn), rồi từng dòng đúng ✓ / sai ✗ của ý kèm clip 3D ngắn đã chọn cho dòng đó (PicMedia.tsx),
// kết bằng khung quy trình của cả quy định (RuleBoard.tsx). "Xem luôn quy trình" bỏ qua clip, tới thẳng khung đó.
// Nội dung lấy từ chính ý đã khai (backend utils/ruleQuiz) nên sửa quy định thì minh họa đổi theo. Dòng chưa có clip là một khung chữ; cả ý chưa có clip nào thì chỉ có khung quy trình.
import { useState } from 'react'
import { Check, ExternalLink, ListChecks, Play, RotateCcw, X, ZoomIn } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { PicClip, PicStage, PlayDot } from './PicMedia'
import { RuleBoard, TextTile, boardOfClip, boardOfFilm, type BoardSection } from './RuleBoard'
import { RuleScene, sceneOf } from './RuleScene'
import { picOf } from './rulePics'

export type ClipLine = { text: string; ok: boolean; pic?: string; hit?: boolean; then?: string }
export type ClipCard = { title: string; numbered: boolean; lines: ClipLine[] }

/** Dấu ✓ / ✗ chỉ cho việc được / không được làm. Dòng "trường hợp → cách làm" không có dấu: pallet hỏng mà mang dấu ✓ xanh thì dễ hiểu ngược. */
function Mark({ line, no }: { line: ClipLine; no: number | null }) {
  if (line.then && no === null) return null
  return (
    <span className={`mt-px inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1 text-xs font-bold text-white ${line.ok ? 'bg-green-600' : 'bg-red-600'}`}>
      {no !== null ? no : line.ok ? <Check className="h-3 w-3" aria-label="Đúng" /> : <X className="h-3 w-3" aria-label="Không được" />}
    </span>
  )
}
export function LineText({ line, bare }: { line: ClipLine; bare?: boolean }) {
  if (!line.then) return <span className={`min-w-0 break-words ${line.ok ? 'text-slate-800' : 'text-red-700'}`}>{line.text}</span>
  if (bare) return <span className="min-w-0 break-words text-slate-800">{line.text.slice(0, -line.then.length).replace(/ → $/, '')}</span>
  return <span className="min-w-0 break-words text-slate-800">{line.text.slice(0, -line.then.length)}<b className="font-semibold">{line.then}</b></span>
}

export type Shown = { line: ClipLine; no: number | null }
/** Một dòng có clip. `big`: clip chính, chiếm cả bề ngang. */
function PicCard({ x, big, bare, onZoom }: { x: Shown; big?: boolean; bare?: boolean; onZoom: () => void }) {
  const pic = picOf(x.line.pic)!
  return (
    <figure className={`min-w-0 overflow-hidden rounded-lg border bg-white ${big ? 'col-span-2' : ''} ${!x.line.ok ? 'border-red-300' : x.no !== null && x.line.hit ? 'border-green-600 ring-1 ring-green-600' : 'border-slate-200'}`} data-testid="rule-pic" data-pic={pic.key}>
      <button type="button" onClick={onZoom} aria-label={`Xem lớn: ${x.line.text}`} className="group relative block aspect-[4/3] w-full bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sky-600">
        <PicClip pic={pic} />
        {pic.clip ? <PlayDot /> : <span className="absolute bottom-1.5 right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-900/60 text-white"><ZoomIn className="h-3.5 w-3.5" aria-hidden /></span>}
      </button>
      <figcaption className={`flex items-start gap-1.5 px-2.5 py-2 ${big ? 'text-sm' : 'text-xs'}`}><Mark line={x.line} no={x.no} /><LineText line={x.line} bare={bare} /></figcaption>
    </figure>
  )
}

/** Xem lớn một clip; hết clip thì phủ chữ của dòng đó lên khung cuối. */
export function ZoomDialog({ shown: zoom, onClose, onBoard }: { shown: Shown; onClose: () => void; onBoard: () => void }) {
  const pic = picOf(zoom.line.pic)
  if (!pic) return null
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose() }}>
      {/* Chặn phím nổi lên màn ôn: Enter ở đây không được chuyển câu */}
      <DialogContent aria-describedby={undefined} onKeyDown={e => e.stopPropagation()} data-testid="rule-pic-zoom" className="w-[calc(100vw-1rem)] max-w-4xl gap-0 rounded-xl p-0">
        <DialogTitle className="flex min-h-12 items-center py-2 pl-3 pr-14 text-sm font-semibold leading-snug text-slate-800">{pic.label}</DialogTitle>
        <PicStage pic={pic} end={(
          <div className="w-full space-y-3">
            <p className="flex items-start gap-2.5 text-lg font-semibold leading-snug sm:text-2xl">
              {!(zoom.line.then && zoom.no === null) && <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm ${zoom.line.ok ? 'bg-green-600' : 'bg-red-600'}`}>{zoom.no ?? (zoom.line.ok ? <Check className="h-4 w-4" aria-label="Đúng" /> : <X className="h-4 w-4" aria-label="Không được" />)}</span>}
              <span className="min-w-0 break-words">{zoom.line.text}</span>
            </p>
            <Button type="button" variant="outline" className="h-11 bg-white text-slate-900" onClick={() => { onClose(); onBoard() }}><ListChecks className="mr-1.5 h-4 w-4" />Xem luôn quy trình</Button>
          </div>
        )} />
        <p className="flex items-start gap-1.5 px-3 py-3 text-sm"><Mark line={zoom.line} no={zoom.no} /><LineText line={zoom.line} /></p>
      </DialogContent>
    </Dialog>
  )
}

function Lines({ clip, compact, hideTitle, onBoard }: { clip: ClipCard; compact: boolean; hideTitle?: boolean; onBoard: () => void }) {
  const [zoom, setZoom] = useState<Shown | null>(null)
  const all: Shown[] = clip.lines.map((line, i) => ({ line, no: clip.numbered ? i + 1 : null }))
  // Clip lớn = dòng câu vừa hỏi nói tới. Có phim ở trên rồi, hoặc là chuỗi bước, thì các ô bằng nhau.
  const big = all.length === 1 || !(compact || clip.numbered) ? all[0] : null
  // Mọi trường hợp chung một cách làm ⇒ nói một lần ở đầu, dưới clip chỉ còn tên trường hợp
  const then = all[0]?.line.then, same = !!then && all.length > 1 && all.every(x => x.line.then === then)
  return (
    <div className="space-y-2">
      {!hideTitle && <p className="text-sm font-semibold text-slate-800">{clip.title}</p>}
      {same && <p className="text-sm text-slate-800">Các trường hợp sau đều: <b className="font-semibold">{then}</b></p>}
      <div className="grid grid-cols-2 gap-2">
        {all.map((x, i) => picOf(x.line.pic) ? <PicCard key={i} x={x} big={x === big} bare={same} onZoom={() => setZoom(x)} /> : <TextTile key={i} line={x.line} no={x.no} big={x === big} wide={i === all.length - 1 && (all.length - (big ? 1 : 0)) % 2 === 1} bare={same} />)}
      </div>
      {zoom && <ZoomDialog shown={zoom} onClose={() => setZoom(null)} onBoard={onBoard} />}
    </div>
  )
}

/** board: khung quy trình của cả quy định (máy chủ gom); chưa có thì dựng từ ý / phim đang xem. name: tên quy định, làm tiêu đề khung.
 *  hideTitle: màn đang hiện nguyên câu hỏi ngay trên minh họa thì không nhắc lại tiêu đề. autoPlay: phim tự chạy khi vào màn (chỉ màn đang có một phim). plain: không đóng khung (màn đáp án, AnswerMedia.tsx). */
export function RuleClip({ clip, board, name, url, scene, hideTitle, autoPlay, plain }: { autoPlay?: boolean; plain?: boolean; clip: ClipCard | null | undefined; board?: BoardSection[] | null; name?: string; url?: string | null; scene?: string | null; hideTitle?: boolean }) {
  const [only, setOnly] = useState(false)     // chỉ xem khung quy trình, bỏ qua phim và clip
  const [film, setFilm] = useState({ round: 0, ended: false })   // round đổi = dựng lại phim, chạy từ đầu
  const sc = sceneOf(scene), lines = clip?.lines ?? []
  const sections = board?.length ? board : lines.length && clip ? boardOfClip(clip) : sc ? boardOfFilm(sc.film.steps) : []
  if (!sections.length) return null
  const moving = !!sc || lines.some(l => picOf(l.pic))   // có phim hoặc clip để xem
  const replay = () => { setOnly(false); setFilm(f => ({ round: f.round + 1, ended: false })) }
  const title = name || (sc && !lines.length ? sc.label : clip?.title) || ''
  const showBoard = only || !moving
  const filmButton = sc && <Button type="button" variant="outline" className="h-11 shrink-0 border-sky-300 bg-transparent px-3 text-white hover:bg-sky-800 hover:text-white sm:h-9" onClick={replay}><RotateCcw className="mr-1.5 h-4 w-4" />Xem lại phim</Button>
  return (
    <div className={plain ? 'space-y-2' : 'space-y-2 rounded-lg border border-sky-200 bg-sky-50 p-2.5'} data-testid={plain ? undefined : 'rule-clip'}>
      {moving && !(film.ended && !only) && (
        <Button type="button" variant="outline" className="h-11 w-full bg-white sm:h-9" onClick={() => (only ? replay() : setOnly(true))}>
          {only ? <><Play className="mr-1.5 h-4 w-4" />{sc ? 'Xem phim' : 'Xem clip'}</> : <><ListChecks className="mr-1.5 h-4 w-4" />Xem luôn quy trình</>}
        </Button>
      )}
      {showBoard ? <RuleBoard title={title} sections={sections} /> : (
        <>
          {sc && (film.ended ? <RuleBoard title={title} sections={sections} action={filmButton} />
            : <RuleScene key={film.round} code={scene} autoPlay={autoPlay || film.round > 0} onEnd={() => setFilm(f => ({ ...f, ended: true }))} />)}
          {clip && lines.length > 0 && <Lines clip={clip} compact={!!sc} hideTitle={hideTitle} onBoard={() => setOnly(true)} />}
          {!sc && <RuleBoard title={title} sections={sections} />}
        </>
      )}
      {url && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center gap-1 text-xs text-sky-700"><ExternalLink className="h-3.5 w-3.5" />Xem video</a>}
    </div>
  )
}
