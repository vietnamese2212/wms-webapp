// Tab THỬ "Camera xe nâng" của trang Quét loạt (2/12 — user: gắn camera lên xe nâng để tự bắt tem pallet + nhãn vị trí, người lái khỏi quét).
// Độc lập: KHÔNG gọi API, không ghi DB. Hai nguồn hình: camera của máy (gắn lên xe) hoặc MỘT CLIP quay sẵn (chạy lại để soi luật suy đoán).
// Phần suy luận (thấy → mất dấu → thấy lại ⇒ lấy / đặt, gán vị trí) nằm ở utils/forkliftCam.ts — hàm thuần, có test.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Copy, Film, Play, Trash2, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { unlockAudio, playBeep } from '@/utils/audio'
import { createScanEngine, drawBoxes, type Box, type ScanEngine } from '@/utils/scanEngine'
import ForkliftCamSim from '@/components/wms/ForkliftCamSim'
import { camStep, camFlush, camKindOf, newCamState, CAM_DEFAULTS, CAM_EVENT_LABEL, type CamConfig, type CamEvent, type CamState } from '@/utils/forkliftCam'

const edge = (p: { x: number; y: number }[]) => (p.length < 2 ? 0 : Math.round(Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y)))
const EVENT_TONE: Record<CamEvent['type'], string> = {
  SEE: 'text-slate-500', LOST: 'text-slate-400', PICK: 'text-amber-700 font-semibold', DROP: 'text-sky-700 font-semibold',
  PLACED: 'text-green-700 font-semibold', NO_LOC: 'text-red-600 font-semibold',
}

export default function ForkliftCamTest({ tabs }: { tabs: ReactNode }) {
  const videoRef = useRef<HTMLVideoElement>(null), overlayRef = useRef<HTMLCanvasElement>(null), wrapRef = useRef<HTMLDivElement>(null), fileRef = useRef<HTMLInputElement>(null)
  const streamRef = useRef<MediaStream | null>(null), engineRef = useRef<ScanEngine | null>(null), stoppedRef = useRef(true)
  const stateRef = useRef<CamState>(newCamState()), srcRef = useRef<'cam' | 'clip' | null>(null), clipUrlRef = useRef<string | null>(null)
  const framesRef = useRef({ total: 0, withCode: 0 }), voiceRef = useRef(true)
  const [source, setSource] = useState<'cam' | 'clip' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [voice, setVoice] = useState(true)
  const [cfg, setCfg] = useState<CamConfig>(CAM_DEFAULTS)
  const cfgRef = useRef(cfg); cfgRef.current = cfg
  const [info, setInfo] = useState('')
  const [, setTick] = useState(0)
  voiceRef.current = voice

  const say = (text: string) => {
    if (!voiceRef.current) return
    try { const u = new SpeechSynthesisUtterance(text); u.lang = 'vi-VN'; u.rate = 1.1; window.speechSynthesis?.speak(u) } catch { /* máy không có giọng đọc */ }
  }
  const react = (evs: CamEvent[]) => {
    for (const e of evs) {
      if (e.type === 'PICK') playBeep(660, 0.1)
      else if (e.type === 'PLACED') { playBeep(990, 0.15); say(`Đã đặt vào ${e.loc}`) }
      else if (e.type === 'NO_LOC') { playBeep(280, 0.3); say('Chưa thấy nhãn vị trí') }
    }
    if (evs.length) setTick(v => v + 1)
  }

  async function loop() {
    const video = videoRef.current
    if (stoppedRef.current || !video) return
    if (video.readyState < 2 || (srcRef.current === 'cam' && document.hidden)) { setTimeout(loop, 150); return }
    try {
      const found = await engineRef.current!.detect(video)
      // clip: mốc thời gian = thời gian của clip (chạy lại ra đúng một kết quả); camera: giờ thật
      const now = srcRef.current === 'clip' ? Math.round(video.currentTime * 1000) : Date.now()
      framesRef.current.total++; if (found.length) framesRef.current.withCode++
      react(camStep(stateRef.current, found.map(f => ({ text: f.text, size: edge(f.points) })), now, cfgRef.current))
      const boxes: Box[] = found.map(f => ({ points: f.points, kind: camKindOf(f.text) === 'pallet' ? 'valid' : 'pending' }))
      if (overlayRef.current && wrapRef.current) drawBoxes(overlayRef.current, video, wrapRef.current, boxes, 'contain')
    } catch { /* khung lỗi lẻ — bỏ qua */ }
    if (srcRef.current === 'clip' && video.ended) { stop(false); return }
    if (!stoppedRef.current) setTimeout(loop, 30)
  }

  async function begin(kind: 'cam' | 'clip', file?: File) {
    setError(null); unlockAudio(); stop(true)
    const video = videoRef.current
    if (!video) return
    try {
      engineRef.current = engineRef.current ?? await createScanEngine('QR')
      if (kind === 'cam') {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } } })
        streamRef.current = stream; video.srcObject = stream; video.loop = false
      } else if (file) {
        clipUrlRef.current = URL.createObjectURL(file); video.srcObject = null; video.src = clipUrlRef.current
      } else return
      await new Promise<void>(res => { if (video.readyState >= 1) res(); else video.onloadedmetadata = () => res() })
      await video.play()
      setInfo(`${video.videoWidth}×${video.videoHeight} · ${engineRef.current.kind === 'native' ? 'Native + zxing' : 'zxing'}`)
      stateRef.current = newCamState(); framesRef.current = { total: 0, withCode: 0 }
      srcRef.current = kind; setSource(kind); stoppedRef.current = false; setTick(v => v + 1)
      loop()
    } catch { setError(kind === 'cam' ? 'Không mở được camera. Kiểm tra quyền truy cập camera.' : 'Không phát được clip này.') }
  }
  function stop(clear: boolean) {
    if (!stoppedRef.current && srcRef.current) {   // đang quay mà dừng: chốt lượt đặt còn chờ nhãn vị trí
      const v = videoRef.current
      react(camFlush(stateRef.current, srcRef.current === 'clip' && v ? Math.round(v.currentTime * 1000) : Date.now()))
    }
    stoppedRef.current = true
    streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null
    const video = videoRef.current
    if (video) { video.pause(); if (clear) { video.srcObject = null; video.removeAttribute('src'); video.load() } }
    if (clear && clipUrlRef.current) { URL.revokeObjectURL(clipUrlRef.current); clipUrlRef.current = null }
    srcRef.current = null; setSource(null)
  }
  useEffect(() => () => { stoppedRef.current = true; streamRef.current?.getTracks().forEach(t => t.stop()); if (clipUrlRef.current) URL.revokeObjectURL(clipUrlRef.current); try { window.speechSynthesis?.cancel() } catch { /* bỏ qua */ } }, [])

  const s = stateRef.current
  const isClip = source === 'clip' || (!source && !!clipUrlRef.current)
  const fmt = (ms: number) => (isClip ? `${(ms / 1000).toFixed(1)}s` : new Date(ms).toLocaleTimeString('vi-VN'))
  const tracks = [...s.tracks.values()].sort((a, b) => a.firstAt - b.firstAt)
  const events = [...s.events].reverse()
  const fr = framesRef.current
  const copy = () => navigator.clipboard?.writeText(JSON.stringify({ config: cfg, frames: fr, video: info, device: navigator.userAgent, placements: s.placements, tracks, events: s.events }, null, 2)).catch(() => {})
  const reset = () => { stateRef.current = newCamState(); framesRef.current = { total: 0, withCode: 0 }; setTick(v => v + 1) }
  const num = (label: string, key: keyof CamConfig, tip: string) => (
    <label className="inline-flex items-center gap-1" title={tip}>{label}
      <input type="number" min={0.5} step={0.5} value={cfg[key] / 1000} onChange={e => { const v = Number(e.target.value); if (v > 0) setCfg(c => ({ ...c, [key]: Math.round(v * 1000) })) }}
        className="h-6 w-14 rounded border border-slate-300 px-1 text-right text-[10px] tabular-nums" />s
    </label>
  )

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-2 shrink-0 sm:rounded-t-xl flex items-center gap-2 flex-wrap">
          <h1 className="text-sm font-semibold text-slate-800">Camera xe nâng (thử nghiệm)</h1>
          {tabs}
          <div className="ml-auto flex items-center gap-1.5">
            <input ref={fileRef} type="file" accept="video/*" className="hidden" data-testid="fork-clip-input"
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void begin('clip', f) }} />
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs !min-h-0" onClick={() => fileRef.current?.click()}><Film className="h-3.5 w-3.5 mr-1" />Chạy trên clip</Button>
            {source ? <Button size="sm" variant="destructive" className="h-7 px-2 text-xs !min-h-0" onClick={() => stop(true)}>Dừng</Button>
              : <Button size="sm" className="h-7 px-3 text-xs !min-h-0 bg-blue-600 hover:bg-blue-700" onClick={() => void begin('cam')}><Play className="h-3.5 w-3.5 mr-1" />Mở camera</Button>}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto">
          <div className="flex flex-col lg:flex-row gap-3 p-2 sm:p-3">
            <div className="lg:w-[45%] shrink-0">
              <div ref={wrapRef} className="relative rounded-xl overflow-hidden border border-slate-200 bg-slate-900 h-[42vh] sm:h-auto sm:aspect-[4/3] lg:aspect-[3/4]">
                <video ref={videoRef} className="absolute inset-0 w-full h-full object-contain" playsInline muted />
                <canvas ref={overlayRef} className="absolute inset-0 w-full h-full pointer-events-none" />
                <div className="absolute top-2 left-2 right-2 flex flex-col gap-1 pointer-events-none" data-testid="fork-status">
                  <div className={`rounded-lg px-3 py-1.5 text-white ${s.carrying ? 'bg-amber-600/90' : 'bg-black/60'}`}>
                    <span className="text-[10px] text-white/80">Đang chở </span>
                    <span className="font-mono text-xs font-bold break-all">{s.carrying?.code ?? '—'}</span>
                  </div>
                  <div className="rounded-lg bg-black/60 px-3 py-1 text-white">
                    <span className="text-[10px] text-white/80">Vị trí thấy gần nhất </span>
                    <span className="font-mono text-xs font-bold break-all">{s.lastLoc?.code ?? '—'}</span>
                  </div>
                </div>
                {!source && !error && !clipUrlRef.current && <div className="absolute inset-0 flex items-center justify-center pointer-events-none"><span className="text-slate-400 text-sm">Mở camera hoặc chọn một clip quay sẵn</span></div>}
                {error && <div className="absolute inset-0 bg-slate-900 flex items-center justify-center p-4"><p className="text-red-300 text-xs text-center">{error}</p></div>}
              </div>
              <div className="mt-2 flex items-center gap-2 flex-wrap text-[10px] text-slate-500">
                {info && <span className="rounded bg-slate-100 px-1.5 py-0.5">{info}</span>}
                <span className="rounded bg-slate-100 px-1.5 py-0.5" data-testid="fork-frames">Khung có mã: <b>{fr.withCode}</b>/{fr.total}</span>
                <button type="button" onClick={() => setVoice(v => !v)} className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 hover:bg-slate-50">
                  {voice ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}Đọc to {voice ? 'bật' : 'tắt'}
                </button>
                {num('Mất dấu sau', 'lostMs', 'Không thấy mã quá bấy nhiêu giây thì coi là mất dấu (pallet mất dấu = đã lấy lên càng)')}
                {num('Chờ nhãn vị trí', 'locWindowMs', 'Nhãn vị trí thấy cách lúc đặt pallet tối đa bấy nhiêu giây thì gán cho pallet đó')}
              </div>
              <p className="mt-1 text-[10px] text-slate-400 leading-snug">
                Khung <span className="text-green-600 font-semibold">xanh</span> = tem pallet · <span className="text-amber-600 font-semibold">vàng</span> = mã khác, coi là nhãn vị trí.
                Luật thử: thấy pallet rồi mất dấu = đã lấy · đang chở mà thấy lại = đã đặt · nhãn vị trí gần lúc đặt = vị trí của pallet. Không ghi dữ liệu.
              </p>
            </div>

            <div className="flex-1 min-w-0 space-y-3">
              <ForkliftCamSim placements={s.placements} />
              <div>
                <div className="flex items-center gap-2 mb-1.5">
                  <p className="text-xs font-semibold text-slate-700">Lượt đặt pallet suy ra ({s.placements.length})</p>
                  <div className="ml-auto flex gap-1.5">
                    <Button size="sm" variant="outline" className="h-6 px-2 text-[10px] !min-h-0" onClick={copy} disabled={!s.events.length}><Copy className="h-3 w-3 mr-1" />Copy kết quả</Button>
                    <Button size="sm" variant="outline" className="h-6 px-2 text-[10px] !min-h-0 text-red-600" onClick={reset} disabled={!s.events.length}><Trash2 className="h-3 w-3 mr-1" />Xoá</Button>
                  </div>
                </div>
                {s.placements.length === 0 ? <p className="text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg p-4 text-center">Chưa có lượt nào</p> : (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100" data-testid="fork-placements">
                    {s.placements.map((p, i) => (
                      <div key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 py-1.5">
                        <span className="font-mono text-[11px] font-semibold text-slate-800 break-all">{p.pallet}</span>
                        <span className="text-slate-400">→</span>
                        {p.loc ? <span className="rounded bg-green-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-green-800 break-all">{p.loc}</span>
                          : <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">không thấy nhãn vị trí</span>}
                        <span className="ml-auto text-[10px] tabular-nums text-slate-500">{p.pickedAt != null ? `lấy ${fmt(p.pickedAt)} · ` : ''}đặt {fmt(p.at)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <p className="text-xs font-semibold text-slate-700 mb-1.5">Mã camera đã thấy ({tracks.length})</p>
                {tracks.length > 0 && (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100" data-testid="fork-tracks">
                    {tracks.map(t => (
                      <div key={t.code} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 py-1">
                        <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${t.kind === 'pallet' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-800'}`}>{t.kind === 'pallet' ? 'Pallet' : 'Vị trí'}</span>
                        <span className="font-mono text-[10px] font-semibold text-slate-700 break-all">{t.code}</span>
                        <span className="ml-auto text-[10px] tabular-nums text-slate-500">{t.hits} khung · {fmt(t.firstAt)} → {fmt(t.lastAt)} · mã {t.minSize}–{t.maxSize} px</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <p className="text-xs font-semibold text-slate-700 mb-1.5">Dòng thời gian ({events.length})</p>
                {events.length > 0 && (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[40vh] overflow-auto" data-testid="fork-events">
                    {events.map((e, i) => (
                      <div key={events.length - i} className="flex flex-wrap items-center gap-x-2 px-2 py-1 text-[10px]">
                        <span className="w-14 shrink-0 tabular-nums text-slate-400">{fmt(e.at)}</span>
                        <span className={EVENT_TONE[e.type]}>{CAM_EVENT_LABEL[e.type]}{e.type === 'SEE' || e.type === 'LOST' ? (e.kind === 'pallet' ? ' pallet' : ' vị trí') : ''}</span>
                        <span className="font-mono text-slate-700 break-all">{e.code}{e.loc ? ` → ${e.loc}` : ''}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
