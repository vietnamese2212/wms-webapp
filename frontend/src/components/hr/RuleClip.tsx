// MINH HỌA CỦA MỘT Ý — phim (nếu quy định có chọn), rồi từng dòng đúng ✓ / sai ✗ của ý kèm ảnh 3D đã chọn cho dòng đó.
// Nội dung lấy từ chính ý đã khai (backend utils/ruleQuiz.clipOf) nên sửa quy định thì minh họa đổi theo. Dòng nào chưa chọn ảnh thì hiện chữ.
import { useState } from 'react'
import { Check, ExternalLink, RotateCcw, X, ZoomIn } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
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
function LineText({ line, bare }: { line: ClipLine; bare?: boolean }) {
  if (!line.then) return <span className={`min-w-0 break-words ${line.ok ? 'text-slate-800' : 'text-red-700'}`}>{line.text}</span>
  if (bare) return <span className="min-w-0 break-words text-slate-800">{line.text.slice(0, -line.then.length).replace(/ → $/, '')}</span>
  return <span className="min-w-0 break-words text-slate-800">{line.text.slice(0, -line.then.length)}<b className="font-semibold">{line.then}</b></span>
}

type Shown = { line: ClipLine; no: number | null }
/** Một dòng có ảnh. `big`: ảnh chính, chiếm cả bề ngang. */
function PicCard({ x, big, bare, onZoom }: { x: Shown; big?: boolean; bare?: boolean; onZoom: () => void }) {
  const pic = picOf(x.line.pic)!
  return (
    <figure className={`min-w-0 overflow-hidden rounded-lg border bg-white ${big ? 'col-span-2' : ''} ${!x.line.ok ? 'border-red-300' : x.no !== null && x.line.hit ? 'border-green-600 ring-1 ring-green-600' : 'border-slate-200'}`} data-testid="rule-pic" data-pic={pic.key}>
      <button type="button" onClick={onZoom} aria-label={`Phóng to: ${x.line.text}`} className="group relative block aspect-[4/3] w-full bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sky-600">
        <img src={pic.src} alt={pic.label} width={800} height={600} loading="lazy" decoding="async" className="h-full w-full object-cover" />
        <span className="absolute bottom-1.5 right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-900/60 text-white"><ZoomIn className="h-3.5 w-3.5" aria-hidden /></span>
      </button>
      <figcaption className={`flex items-start gap-1.5 px-2.5 py-2 ${big ? 'text-sm' : 'text-xs'}`}><Mark line={x.line} no={x.no} /><LineText line={x.line} bare={bare} /></figcaption>
    </figure>
  )
}

function Lines({ clip, compact, hideTitle }: { clip: ClipCard; compact: boolean; hideTitle?: boolean }) {
  const [zoom, setZoom] = useState<Shown | null>(null)
  const all: Shown[] = clip.lines.map((line, i) => ({ line, no: clip.numbered ? i + 1 : null }))
  const pics = all.filter(x => picOf(x.line.pic)), words = all.filter(x => !picOf(x.line.pic))
  // Ảnh lớn = dòng câu vừa hỏi nói tới. Có phim ở trên rồi, hoặc là chuỗi bước, thì các ảnh bằng nhau.
  const big = compact || clip.numbered ? null : pics[0] ?? null
  // Mọi trường hợp chung một cách làm ⇒ nói một lần ở đầu, dưới ảnh chỉ còn tên trường hợp
  const then = all[0]?.line.then, same = !!then && all.length > 1 && all.every(x => x.line.then === then)
  const zoomPic = picOf(zoom?.line.pic)
  return (
    <div className="space-y-2">
      {!hideTitle && <p className="text-sm font-semibold text-slate-800">{clip.title}</p>}
      {same && <p className="text-sm text-slate-800">Các trường hợp sau đều: <b className="font-semibold">{then}</b></p>}
      {pics.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          {pics.map((x, i) => <PicCard key={i} x={x} big={x === big || pics.length === 1} bare={same} onZoom={() => setZoom(x)} />)}
        </div>
      )}
      {words.length > 0 && (
        <ul className="space-y-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm">
          {words.map((x, i) => <li key={i} className="flex items-start gap-1.5"><Mark line={x.line} no={x.no} /><LineText line={x.line} bare={same} /></li>)}
        </ul>
      )}
      {zoom && zoomPic && (
        <Dialog open onOpenChange={o => { if (!o) setZoom(null) }}>
          {/* Chặn phím nổi lên màn ôn: Enter ở đây không được chuyển câu */}
          <DialogContent aria-describedby={undefined} onKeyDown={e => e.stopPropagation()} data-testid="rule-pic-zoom" className="w-[calc(100vw-1rem)] max-w-4xl gap-0 rounded-xl p-0">
            <DialogTitle className="flex min-h-12 items-center py-2 pl-3 pr-14 text-sm font-semibold leading-snug text-slate-800">{zoomPic.label}</DialogTitle>
            <img src={zoomPic.src} alt={zoomPic.label} width={800} height={600} className="block max-h-[70dvh] w-full bg-slate-900 object-contain" />
            <p className="flex items-start gap-1.5 px-3 py-3 text-sm"><Mark line={zoom.line} no={zoom.no} /><LineText line={zoom.line} /></p>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

/** hideTitle: màn đang hiện nguyên câu hỏi ngay trên minh họa thì không nhắc lại tiêu đề. autoPlay: phim tự chạy khi vào màn (chỉ màn đang có một phim). */
export function RuleClip({ clip, url, scene, hideTitle, autoPlay }: { autoPlay?: boolean; clip: ClipCard | null | undefined; url?: string | null; scene?: string | null; hideTitle?: boolean }) {
  const [round, setRound] = useState(0)   // đổi khoá = dựng lại phim, chạy từ đầu
  const hasScene = !!sceneOf(scene), hasText = !!clip?.lines.length
  if (!hasScene && !hasText) return null
  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50 p-2.5" data-testid="rule-clip">
      <div className="space-y-2">
        {hasScene && <RuleScene key={round} code={scene} autoPlay={autoPlay} />}
        {clip && hasText && <Lines clip={clip} compact={hasScene} hideTitle={hideTitle} />}
      </div>
      {(hasScene || url) && (
        <div className="mt-1.5 flex items-center gap-3 text-xs">
          {hasScene && <button type="button" className="inline-flex items-center gap-1 text-sky-700 min-h-8" onClick={() => setRound(r => r + 1)}><RotateCcw className="h-3.5 w-3.5" />Xem lại</button>}
          {url && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sky-700 min-h-8"><ExternalLink className="h-3.5 w-3.5" />Xem video</a>}
        </div>
      )}
    </div>
  )
}
