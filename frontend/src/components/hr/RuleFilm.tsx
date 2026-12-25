// PHIM 3D MINH HOẠ (24/12/2026) — phát trong app, có chia bước: dừng, lùi / tới từng bước, đổi tốc độ; lời của bước nằm dưới hình.
// Tệp ở `frontend/public/rule-films/`, máy khách giữ bản tải về một năm (vercel.json) ⇒ dựng lại phim thì đặt TÊN TỆP MỚI (…-2.mp4).
// Phim không có tiếng. Bước khai theo giây trong SCENES (RuleScene.tsx).
import { useEffect, useRef, useState } from 'react'
import { Pause, Play, SkipBack, SkipForward } from 'lucide-react'

/** `ok` bỏ trống = đoạn mở đầu, không phải làm đúng / làm sai */
export type FilmStep = { at: number; text: string; note: string; ok?: boolean }
export type Film = { src: string; poster: string; seconds: number; steps: FilmStep[] }

const SPEEDS = [{ rate: 1, label: 'vừa' }, { rate: 0.6, label: 'chậm' }, { rate: 1.5, label: 'nhanh' }]
const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Hình cuối đứng lại chừng này rồi mới sang khung tổng kết */
const HOLD_MS = 900

/** onEnd: phim chạy hết ⇒ RuleClip thay phim bằng khung quy trình. autoPlay: chỉ phát khi hình đã nằm trong màn; trang có nhiều phim thì để người xem tự bấm. */
export function RuleFilm({ film, label, autoPlay = false, onEnd }: { film: Film; label: string; autoPlay?: boolean; onEnd?: () => void }) {
  const video = useRef<HTMLVideoElement>(null), hold = useRef(0)
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(0)
  const [failed, setFailed] = useState(false)
  const { steps, seconds } = film
  const at = Math.max(0, steps.filter(s => t >= s.at - 0.02).length - 1), cur = steps[at]
  const endOf = (i: number) => steps[i + 1]?.at ?? seconds

  useEffect(() => {
    const v = video.current
    if (!v || !autoPlay || calm() || typeof IntersectionObserver !== 'function') return
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { void v.play().catch(() => {}); io.disconnect() } }, { threshold: 0.6 })
    io.observe(v)
    return () => io.disconnect()
  }, [autoPlay])
  useEffect(() => () => clearTimeout(hold.current), [])
  // Thanh tiến độ chạy theo khung hình; sự kiện timeupdate chỉ có khoảng 4 lần mỗi giây
  useEffect(() => {
    if (!playing) return
    let id = 0
    const tick = () => { if (video.current) setT(video.current.currentTime); id = requestAnimationFrame(tick) }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [playing])

  const play = () => { void video.current?.play().catch(() => {}) }
  const toggle = () => { if (video.current?.paused) play(); else video.current?.pause() }
  const go = (i: number) => {
    const v = video.current; if (!v) return
    v.currentTime = steps[Math.min(steps.length - 1, Math.max(0, i))].at + 0.02; setT(v.currentTime); play()
  }
  // Mở phim này thì phim khác trong trang dừng lại
  const onPlay = () => { setPlaying(true); document.querySelectorAll<HTMLVideoElement>('video[data-rule-film]').forEach(v => { if (v !== video.current) v.pause() }) }
  const ctl = 'grid h-11 min-w-11 place-items-center rounded-lg text-white hover:bg-slate-800'

  return (
    <div className="overflow-hidden rounded-xl bg-slate-900 text-white" data-testid="rule-film" data-step={at} role="group" aria-label={`Phim ${label}`}>
      <div className="relative">
        <video ref={video} data-rule-film src={film.src} poster={film.poster} muted playsInline preload={autoPlay ? 'auto' : 'none'} className="block aspect-video w-full cursor-pointer bg-slate-800 object-cover"
          onClick={toggle} onPlay={onPlay} onPause={() => setPlaying(false)} onEnded={() => { hold.current = window.setTimeout(() => { if (video.current?.ended) onEnd?.() }, HOLD_MS) }} onTimeUpdate={e => setT(e.currentTarget.currentTime)} onError={() => setFailed(true)} />
        {cur.ok !== undefined && <span className={`absolute left-2.5 top-2.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${cur.ok ? 'bg-green-700' : 'bg-red-600'}`}>{cur.ok ? 'Làm đúng' : 'Làm sai'}</span>}
        {!playing && !failed && <button type="button" onClick={play} aria-label="Phát phim" className="absolute inset-0 m-auto grid h-16 w-16 place-items-center rounded-full bg-slate-900/80"><Play className="ml-1 h-7 w-7 fill-current" /></button>}
      </div>
      <div className="min-h-[92px] px-3.5 pt-3">
        <p className="text-base font-semibold leading-snug">{cur.text}</p>
        <p className="mt-0.5 text-sm leading-snug text-slate-300">{failed ? 'Chưa tải được phim, kiểm tra mạng rồi mở lại.' : cur.note}</p>
      </div>
      <div className="flex gap-1 px-3.5">
        {steps.map((s, i) => (
          <button key={s.at} type="button" onClick={() => go(i)} aria-label={`Xem đoạn: ${s.text}`} className="h-6 flex-1 py-2">
            <span className="block h-1.5 overflow-hidden rounded-full bg-slate-600"><span className={`block h-full ${s.ok === false ? 'bg-red-500' : 'bg-sky-400'}`} style={{ width: `${Math.min(1, Math.max(0, (t - s.at) / (endOf(i) - s.at))) * 100}%` }} /></span>
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1 px-1.5 pb-1.5">
        <button type="button" className={ctl} aria-label="Bước trước" onClick={() => go(t - cur.at < 1 ? at - 1 : at)}><SkipBack className="h-5 w-5" /></button>
        <button type="button" className={ctl} aria-label={playing ? 'Tạm dừng' : 'Phát'} onClick={toggle}>{playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}</button>
        <button type="button" className={ctl} aria-label="Bước sau" onClick={() => go(at + 1)}><SkipForward className="h-5 w-5" /></button>
        <button type="button" className={`${ctl} ml-auto px-3 text-sm font-medium`} onClick={() => { const n = (speed + 1) % SPEEDS.length; setSpeed(n); if (video.current) video.current.playbackRate = SPEEDS[n].rate }}>Tốc độ: {SPEEDS[speed].label}</button>
      </div>
    </div>
  )
}
