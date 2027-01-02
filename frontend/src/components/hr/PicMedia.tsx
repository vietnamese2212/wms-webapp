// CLIP CỦA MỘT DÒNG — clip 3D ngắn (4–5 giây, không tiếng) phủ trên ảnh bìa. Ảnh bìa luôn nằm dưới: clip chưa tải xong, hỏng, hoặc mã chưa có clip thì vẫn thấy ảnh.
// Clip kết ở đúng bố cục của ảnh bìa rồi đứng yên cho người học đọc.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Play, RotateCcw } from 'lucide-react'
import { calm, redeal, useClipTurn } from './clipTurn'
import type { RulePic } from './rulePics'

const LAYER = 'absolute inset-0 h-full w-full object-cover'

/** Ô nhỏ trong danh sách: tự chạy một lần khi tới lượt (clipTurn.ts). onEnd: clip chạy hết, hoặc không tải được. */
export function PicClip({ pic, onEnd }: { pic: RulePic; onEnd?: () => void }) {
  const box = useRef<HTMLSpanElement>(null), video = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false), [failed, setFailed] = useState(false)
  const { turn, finish } = useClipTurn(box, !!pic.clip && !failed)
  useEffect(() => {
    const v = video.current
    if (!v) return
    if (turn !== 'on') { v.pause(); return }
    v.play().catch(e => { if ((e as Error).name === 'NotAllowedError') finish() })   // trình duyệt chặn tự chạy ⇒ nhường lượt, còn nút xem lớn
    const slow = setTimeout(() => { if (!v.currentTime) finish() }, 8000)   // mạng quá chậm thì không giữ lượt của các clip sau
    return () => clearTimeout(slow)
  }, [turn, finish])
  return (
    <span ref={box} className="relative block h-full w-full" data-turn={turn}>
      <img src={pic.src} alt={pic.label} width={800} height={600} loading="lazy" decoding="async" className="h-full w-full object-cover" />
      {pic.clip && !failed && (turn !== 'off' || started) && (
        <video ref={video} src={pic.clip} muted playsInline preload="auto" tabIndex={-1} aria-hidden className={`${LAYER} ${started ? '' : 'opacity-0'}`}
          onPlaying={() => setStarted(true)} onEnded={() => { finish(); onEnd?.() }} onError={() => { setFailed(true); finish(); onEnd?.() }} />
      )}
    </span>
  )
}

/** Xem lớn: chạy ngay khi mở. Hết clip thì phủ hình tổng kết (`end`) lên khung cuối, có nút xem lại. */
export function PicStage({ pic, end }: { pic: RulePic; end: ReactNode }) {
  const video = useRef<HTMLVideoElement>(null)
  const [idle, setIdle] = useState(calm()), [ended, setEnded] = useState(false), [failed, setFailed] = useState(false)
  useEffect(() => { redeal(); return redeal }, [])
  const play = () => { const v = video.current; if (v) { v.currentTime = 0; void v.play().catch(() => setIdle(true)) } }
  return (
    <div className="relative bg-slate-900">
      {pic.clip && !failed ? (
        <>
          <video ref={video} data-clip-large src={pic.clip} poster={pic.src} autoPlay={!calm()} muted playsInline aria-label={pic.label} width={800} height={600} className="block max-h-[70dvh] w-full object-contain"
            onPlay={() => { setIdle(false); setEnded(false) }} onEnded={() => { setIdle(true); setEnded(true) }} onError={() => setFailed(true)} />
          {ended && <div className="absolute inset-0 overflow-y-auto bg-slate-900/80 p-4 pb-16 text-white animate-in fade-in duration-200 sm:p-8 sm:pb-16" data-testid="clip-end"><div className="flex min-h-full items-center">{end}</div></div>}
          {idle && (
            <button type="button" onClick={play} className="absolute bottom-3 right-3 inline-flex h-11 items-center gap-1.5 rounded-full bg-slate-900 px-4 text-sm font-medium text-white ring-1 ring-white/40 hover:bg-slate-700">
              <RotateCcw className="h-4 w-4" />Xem lại
            </button>
          )}
        </>
      ) : <img src={pic.src} alt={pic.label} width={800} height={600} className="block max-h-[70dvh] w-full object-contain" />}
    </div>
  )
}

/** Ô trong bảng chọn: rê chuột (hoặc đưa bàn phím tới) thì chạy thử. */
export function PicHover({ pic, live }: { pic: RulePic; live: boolean }) {
  return (
    <span className="relative block aspect-[4/3] w-full bg-slate-200">
      <img src={pic.src} alt="" width={800} height={600} loading="lazy" decoding="async" className="h-full w-full object-cover" />
      {pic.clip && live && !calm() && <video src={pic.clip} poster={pic.src} autoPlay loop muted playsInline aria-hidden className={LAYER} />}
      {pic.clip && !live && <PlayDot />}
    </span>
  )
}
export const PlayDot = () => <span className="absolute bottom-1.5 right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-900/60 text-white"><Play className="ml-0.5 h-3.5 w-3.5 fill-current" aria-hidden /></span>
