// Tab THỬ "Camera xe nâng" của trang Quét loạt (2/12 — user: gắn camera lên xe nâng để tự bắt tem pallet + nhãn vị trí, người lái khỏi quét).
// Độc lập: KHÔNG ghi DB. Ba nguồn hình: camera của máy (gắn lên giá càng), camera nối máy tính Cognex / Sentech (utils/cognexCam.ts), hoặc MỘT CLIP quay sẵn (chạy lại để soi luật).
// Luật lấy / đặt tính theo lúc CÀNG ĐỔI TRẠNG THÁI (utils/forkliftCam.ts — hàm thuần, có test). Tín hiệu càng: user chốt 2/12 chỉ có camera ⇒
// đoán từ độ nét ảnh, hoặc bấm tay để giả lập. Sau này lắp cảm biến ở giá càng thì tín hiệu cảm biến thay vào đúng chỗ `loaded` của camStep.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Cctv, Copy, Film, Play, Trash2, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { unlockAudio, playBeep } from '@/utils/audio'
import { createScanEngine, drawBoxes, type Box, type ScanEngine } from '@/utils/scanEngine'
import ForkliftCamSim from '@/components/wms/ForkliftCamSim'
import CognexInfoBar from '@/components/wms/CognexInfoBar'
import { openCognexCam, LINKED_CAMS, LINKED_CAM_KEYS, type CognexCam, type LinkedCam } from '@/utils/cognexCam'
import { BACK_CAMERA, openCameraStream } from '@/utils/cameraStream'
import {
  camStep, camFlush, camChooseLoc, camKindOf, newCamState, CAM_DEFAULTS, CAM_EVENT_LABEL, UNKNOWN_PALLET, type CamConfig, type CamEvent, type CamState,
  blurLoadStep, frameSharpness, boxLuma, newBlurState, BLUR_DEFAULTS, BLUR_FRAME_HEIGHT, BLUR_BOX, type BlurState,
} from '@/utils/forkliftCam'

const edge = (p: { x: number; y: number }[]) => (p.length < 2 ? 0 : Math.round(Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y)))
const centerX = (p: { x: number; y: number }[]) => (p.length ? p.reduce((a, q) => a + q.x, 0) / p.length : 0)
const EVENT_TONE: Record<CamEvent['type'], string> = {
  SEE: 'text-slate-500', LOST: 'text-slate-400', LOAD: 'text-amber-700', UNLOAD: 'text-sky-700',
  PICK: 'text-amber-700 font-semibold', PLACED: 'text-green-700 font-semibold', NO_LOC: 'text-red-600 font-semibold',
  ASK_LOC: 'text-amber-700 font-semibold', READJUST: 'text-slate-600 font-semibold',
}
type LoadSource = 'image' | 'manual'

export default function ForkliftCamTest({ tabs }: { tabs: ReactNode }) {
  const videoRef = useRef<HTMLVideoElement>(null), overlayRef = useRef<HTMLCanvasElement>(null), wrapRef = useRef<HTMLDivElement>(null), fileRef = useRef<HTMLInputElement>(null)
  const cognexRef = useRef<CognexCam | null>(null)
  const streamRef = useRef<MediaStream | null>(null), engineRef = useRef<ScanEngine | null>(null), stoppedRef = useRef(true)
  const stateRef = useRef<CamState>(newCamState()), srcRef = useRef<'cam' | 'clip' | null>(null), clipUrlRef = useRef<string | null>(null)
  const framesRef = useRef({ total: 0, withCode: 0 }), voiceRef = useRef(true)
  const blurCanvasRef = useRef<HTMLCanvasElement | null>(null), blurRef = useRef<BlurState>(newBlurState())
  const loadLogRef = useRef<{ at: number; median: number; loaded: boolean }[]>([]), paintRef = useRef(0)
  const [source, setSource] = useState<'cam' | 'clip' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [voice, setVoice] = useState(true)
  const [cfg, setCfg] = useState<CamConfig>(CAM_DEFAULTS)
  const [loadSrc, setLoadSrc] = useState<LoadSource>('image')
  const [manualLoaded, setManualLoaded] = useState(false)
  const [threshold, setThreshold] = useState(BLUR_DEFAULTS.threshold)
  const [calib, setCalib] = useState<{ empty: number | null; loaded: number | null }>({ empty: null, loaded: null })
  const cfgRef = useRef(cfg); cfgRef.current = cfg
  const loadSrcRef = useRef(loadSrc); loadSrcRef.current = loadSrc
  const manualRef = useRef(manualLoaded); manualRef.current = manualLoaded
  const thresholdRef = useRef(threshold); thresholdRef.current = threshold
  const [info, setInfo] = useState('')
  const [, setTick] = useState(0)
  voiceRef.current = voice

  const say = (text: string) => {
    if (!voiceRef.current) return
    try { const u = new SpeechSynthesisUtterance(text); u.lang = 'vi-VN'; u.rate = 1.1; window.speechSynthesis?.speak(u) } catch { /* máy không có giọng đọc */ }
  }
  const react = (evs: CamEvent[]) => {
    for (const e of evs) {
      if (!voiceRef.current) continue   // nút Tiếng tắt: im cả bíp lẫn giọng đọc
      if (e.type === 'PICK') playBeep(660, 0.1)
      else if (e.type === 'PLACED') { playBeep(990, 0.15); say(`Đã đặt vào ${e.loc}`) }
      else if (e.type === 'NO_LOC') { playBeep(280, 0.3); say('Chưa thấy nhãn vị trí, quét tay') }
      else if (e.type === 'ASK_LOC') { playBeep(520, 0.2); say('Chọn vị trí trên màn hình') }
    }
    if (evs.length) setTick(v => v + 1)
  }

  /** Độ nét khung hiện tại (thu về cao BLUR_FRAME_HEIGHT px, giữ tỉ lệ) ⇒ đoán càng có hàng. */
  function sampleLoad(video: HTMLVideoElement, now: number): boolean {
    const vw = video.videoWidth, vh = video.videoHeight
    const prev = blurRef.current.samples.at(-1)
    if (!vw || !vh || (prev && now >= prev.at && now - prev.at < 150)) return blurRef.current.loaded   // ~6 lần / giây là đủ cho trung vị 2 s
    const h = BLUR_FRAME_HEIGHT, w = Math.max(8, Math.round(h * vw / vh)), W = w * BLUR_BOX, H = h * BLUR_BOX
    const c = blurCanvasRef.current ?? (blurCanvasRef.current = document.createElement('canvas'))
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H }
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) return blurRef.current.loaded
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(video, 0, 0, W, H)
    const v = frameSharpness(boxLuma(ctx.getImageData(0, 0, W, H).data, W, H, BLUR_BOX), w, h)
    const loaded = blurLoadStep(blurRef.current, v, now, { ...BLUR_DEFAULTS, threshold: thresholdRef.current })
    const log = loadLogRef.current, last = log.at(-1)
    if (!last || now - last.at >= 500) { log.push({ at: now, median: Math.round(blurRef.current.median ?? 0), loaded }); if (log.length > 3000) log.shift() }
    return loaded
  }

  async function loop() {
    const video = videoRef.current
    if (stoppedRef.current || !video) return
    if (video.readyState < 2 || (srcRef.current === 'cam' && document.hidden)) { setTimeout(loop, 150); return }
    if (cognexRef.current && !cognexRef.current.hasNewFrame(video)) { setTimeout(loop, 15); return }
    try {
      const found = await engineRef.current!.detect(video)
      // clip: mốc thời gian = thời gian của clip (chạy lại ra đúng một kết quả); camera: giờ thật
      const now = srcRef.current === 'clip' ? Math.round(video.currentTime * 1000) : Date.now()
      const byImage = sampleLoad(video, now)
      const loaded = loadSrcRef.current === 'manual' ? manualRef.current : byImage
      framesRef.current.total++; if (found.length) framesRef.current.withCode++
      const mid = video.videoWidth / 2
      react(camStep(stateRef.current, found.map(f => ({ text: f.text, size: edge(f.points), dx: Math.round(centerX(f.points) - mid) })), now, loaded, cfgRef.current))
      const boxes: Box[] = found.map(f => ({ points: f.points, kind: camKindOf(f.text) === 'pallet' ? 'valid' : 'pending' }))
      if (overlayRef.current && wrapRef.current) drawBoxes(overlayRef.current, video, wrapRef.current, boxes, 'contain')
      if (performance.now() - paintRef.current > 250) { paintRef.current = performance.now(); setTick(v => v + 1) }   // độ nét / trạng thái càng: vẽ lại 4 lần / giây là đủ
    } catch { /* khung lỗi lẻ — bỏ qua */ }
    if (srcRef.current === 'clip' && video.ended) { stop(false); return }
    if (!stoppedRef.current) setTimeout(loop, 30)
  }

  const openSeq = useRef(0)               // tăng khi mở / dừng / rời tab: camera mở xong mà số đã khác thì không còn ai cần nữa
  async function begin(kind: 'cam' | 'clip', file?: File, linked?: LinkedCam) {
    setError(null); unlockAudio(); stop(true)
    const my = ++openSeq.current, wanted = () => openSeq.current === my
    const video = videoRef.current
    if (!video) return
    try {
      engineRef.current = engineRef.current ?? await createScanEngine('QR')
      if (kind === 'cam') {
        if (linked) {
          const cam = await openCognexCam(linked)
          if (!wanted()) { cam.stop(); return }
          cognexRef.current = cam
        }
        const stream = cognexRef.current?.stream ?? await openCameraStream(BACK_CAMERA, wanted)
        if (!stream) return
        streamRef.current = stream; video.srcObject = stream; video.loop = false
      } else if (file) {
        clipUrlRef.current = URL.createObjectURL(file); video.srcObject = null; video.src = clipUrlRef.current
      } else return
      await new Promise<void>(res => { if (video.readyState >= 1) res(); else video.onloadedmetadata = () => res() })
      await video.play()
      setInfo(`${video.videoWidth}×${video.videoHeight} · ${engineRef.current.kind === 'native' ? 'Native + zxing' : 'zxing'}`)
      stateRef.current = newCamState(); framesRef.current = { total: 0, withCode: 0 }; blurRef.current = newBlurState(); loadLogRef.current = []
      srcRef.current = kind; setSource(kind); stoppedRef.current = false; setTick(v => v + 1)
      loop()
    } catch (e) {
      cognexRef.current?.stop(); cognexRef.current = null
      if (linked && e instanceof Error) { setError(e.message); return }
      setError(kind === 'cam' ? 'Không mở được camera. Kiểm tra quyền truy cập camera.' : 'Không phát được clip này.')
    }
  }
  function stop(clear: boolean) {
    openSeq.current++
    if (!stoppedRef.current && srcRef.current) react(camFlush(stateRef.current, cfgRef.current))   // đang quay mà dừng: chốt lượt đặt đang gom nhãn
    stoppedRef.current = true
    streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null
    cognexRef.current?.stop(); cognexRef.current = null
    const video = videoRef.current
    if (video) { video.pause(); if (clear) { video.srcObject = null; video.removeAttribute('src'); video.load() } }
    if (clear && clipUrlRef.current) { URL.revokeObjectURL(clipUrlRef.current); clipUrlRef.current = null }
    srcRef.current = null; setSource(null)
  }
  useEffect(() => () => { openSeq.current++; stoppedRef.current = true; cognexRef.current?.stop(); streamRef.current?.getTracks().forEach(t => t.stop()); if (clipUrlRef.current) URL.revokeObjectURL(clipUrlRef.current); try { window.speechSynthesis?.cancel() } catch { /* bỏ qua */ } }, [])

  const s = stateRef.current
  const blur = blurRef.current
  const loadedNow = s.load.on
  const isClip = source === 'clip' || (!source && !!clipUrlRef.current)
  const fmt = (ms: number) => (isClip ? `${(ms / 1000).toFixed(1)}s` : new Date(ms).toLocaleTimeString('vi-VN'))
  const tracks = [...s.tracks.values()].sort((a, b) => a.firstAt - b.firstAt)
  const events = [...s.events].reverse()
  const fr = framesRef.current
  const carryText = s.carrying ? (s.carrying.pallets.join(' hoặc ') || UNKNOWN_PALLET) : '—'
  const copy = () => navigator.clipboard?.writeText(JSON.stringify({ config: cfg, load: { source: loadSrc, threshold, calib, log: loadLogRef.current }, frames: fr, video: info, device: navigator.userAgent, placements: s.placements, tracks, events: s.events }, null, 2)).catch(() => {})
  const reset = () => { stateRef.current = newCamState(); framesRef.current = { total: 0, withCode: 0 }; setTick(v => v + 1) }
  const choose = (i: number, loc: string) => react(camChooseLoc(stateRef.current, i, loc))
  const measure = (k: 'empty' | 'loaded') => {
    const m = blur.median
    if (m == null) return
    const next = { ...calib, [k]: Math.round(m) }
    setCalib(next)
    if (next.empty != null && next.loaded != null && next.empty > next.loaded) setThreshold(Math.round(Math.sqrt(next.empty * next.loaded)))
  }
  const num = (label: string, key: keyof CamConfig, tip: string) => (
    <label className="inline-flex items-center gap-1" title={tip}>{label}
      <input type="number" min={0.5} step={0.5} value={cfg[key] / 1000} onChange={e => { const v = Number(e.target.value); if (v > 0) setCfg(c => ({ ...c, [key]: Math.round(v * 1000) })) }}
        className="h-6 w-14 rounded border border-slate-300 px-1 text-right text-[10px] tabular-nums" />s
    </label>
  )
  const seg = (v: LoadSource, label: string) => (
    <button type="button" onClick={() => setLoadSrc(v)} data-testid={`fork-loadsrc-${v}`}
      className={`px-2 py-0.5 text-[10px] font-medium ${loadSrc === v ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{label}</button>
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
              : <>
                {LINKED_CAM_KEYS.map(k => (
                  <Button key={k} size="sm" variant="outline" className="h-7 px-2 text-xs !min-h-0" data-testid={`fork-${k}`}
                    title={LINKED_CAMS[k].title} onClick={() => void begin('cam', undefined, k)}>
                    <Cctv className="h-3.5 w-3.5 mr-1" />{LINKED_CAMS[k].label}
                  </Button>
                ))}
                <Button size="sm" className="h-7 px-3 text-xs !min-h-0 bg-blue-600 hover:bg-blue-700" onClick={() => void begin('cam')}><Play className="h-3.5 w-3.5 mr-1" />Mở camera</Button>
              </>}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto">
          <div className="flex flex-col lg:flex-row gap-3 p-2 sm:p-3">
            <div className="lg:w-[45%] shrink-0">
              <div ref={wrapRef} className={`relative rounded-xl overflow-hidden border border-slate-200 bg-slate-900 h-[42vh] sm:h-auto ${source && cognexRef.current ? 'sm:aspect-[5/4]' : 'sm:aspect-[4/3] lg:aspect-[3/4]'}`}>
                <video ref={videoRef} className="absolute inset-0 w-full h-full object-contain" playsInline muted />
                <canvas ref={overlayRef} className="absolute inset-0 w-full h-full pointer-events-none" />
                <div className="absolute top-2 left-2 right-2 flex flex-col gap-1 pointer-events-none" data-testid="fork-status">
                  <div className={`rounded-lg px-3 py-1.5 text-white ${loadedNow ? 'bg-amber-600/90' : 'bg-black/60'}`}>
                    <span className="text-[10px] text-white/80">Càng </span>
                    <span className="text-xs font-bold" data-testid="fork-load-state">{loadedNow ? 'có hàng' : 'trống'}</span>
                    <span className="text-[10px] text-white/80"> · Đang chở </span>
                    <span className="font-mono text-xs font-bold break-all">{carryText}</span>
                  </div>
                  <div className="rounded-lg bg-black/60 px-3 py-1 text-white">
                    <span className="text-[10px] text-white/80">Nhãn vị trí thấy gần nhất </span>
                    <span className="font-mono text-xs font-bold break-all">{s.lastLoc?.code ?? '—'}</span>
                  </div>
                </div>
                {!source && !error && !clipUrlRef.current && <div className="absolute inset-0 flex items-center justify-center pointer-events-none"><span className="text-slate-400 text-sm">Mở camera hoặc chọn một clip quay sẵn</span></div>}
                {error && <div className="absolute inset-0 bg-slate-900 flex items-center justify-center p-4"><p className="text-red-300 text-xs text-center">{error}</p></div>}
              </div>

              {source && cognexRef.current && <CognexInfoBar cam={cognexRef.current} />}
              <div className="mt-2 rounded-lg border border-slate-200 p-2 space-y-1.5" data-testid="fork-load">
                <div className="flex items-center gap-2 flex-wrap text-[10px] text-slate-600">
                  <span className="font-semibold text-slate-700">Càng có hàng hay trống</span>
                  <span className="inline-flex overflow-hidden rounded border border-slate-300">{seg('image', 'Đoán từ ảnh')}{seg('manual', 'Bấm tay')}</span>
                  {loadSrc === 'manual' && (
                    <Button size="sm" variant={manualLoaded ? 'default' : 'outline'} className="h-7 px-3 text-xs !min-h-0" data-testid="fork-manual-load" onClick={() => setManualLoaded(v => !v)}>
                      {manualLoaded ? 'Đang có hàng — bấm khi hạ xong' : 'Càng trống — bấm khi xúc hàng'}
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-2 flex-wrap text-[10px] text-slate-500">
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 tabular-nums" data-testid="fork-sharp" data-median={blur.median == null ? '' : Math.round(blur.median)} data-loaded={blur.loaded ? '1' : '0'}>
                    Độ nét ảnh <b>{blur.median == null ? '—' : Math.round(blur.median)}</b> · ảnh đoán: <b>{blur.loaded ? 'có hàng' : 'trống'}</b>
                  </span>
                  <label className="inline-flex items-center gap-1" title="Độ nét (trung vị 2 giây) dưới ngưỡng này thì coi là càng có hàng — pallet áp sát ống kính nên ảnh mờ">Ngưỡng
                    <input type="number" min={10} step={10} value={threshold} onChange={e => { const v = Number(e.target.value); if (v > 0) setThreshold(v) }}
                      className="h-6 w-16 rounded border border-slate-300 px-1 text-right text-[10px] tabular-nums" data-testid="fork-threshold" />
                  </label>
                  <button type="button" disabled={blur.median == null} onClick={() => measure('empty')} className="rounded border border-slate-300 px-1.5 py-0.5 hover:bg-slate-50 disabled:opacity-40">Đo lúc càng trống{calib.empty != null ? `: ${calib.empty}` : ''}</button>
                  <button type="button" disabled={blur.median == null} onClick={() => measure('loaded')} className="rounded border border-slate-300 px-1.5 py-0.5 hover:bg-slate-50 disabled:opacity-40">Đo lúc có hàng{calib.loaded != null ? `: ${calib.loaded}` : ''}</button>
                </div>
              </div>

              <div className="mt-2 flex items-center gap-2 flex-wrap text-[10px] text-slate-500">
                {info && <span className="rounded bg-slate-100 px-1.5 py-0.5">{info}</span>}
                <span className="rounded bg-slate-100 px-1.5 py-0.5" data-testid="fork-frames">Khung có mã: <b>{fr.withCode}</b>/{fr.total}</span>
                <button type="button" onClick={() => setVoice(v => !v)} className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 hover:bg-slate-50">
                  {voice ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}Tiếng {voice ? 'bật' : 'tắt'}
                </button>
                {num('Nhìn lại lúc lấy', 'pickLookbackMs', 'Lúc càng vào hàng: xét tem thấy trong bấy nhiêu giây trước đó — tem to nhất, gần giữa khung là pallet được xúc')}
                {num('Gom nhãn quanh lúc đặt', 'dropWindowMs', 'Lúc hạ hàng: nhãn vị trí đọc được trong ± bấy nhiêu giây là vị trí của pallet')}
              </div>
              <p className="mt-1 text-[10px] text-slate-400 leading-snug">
                Khung <span className="text-green-600 font-semibold">xanh</span> = tem pallet · <span className="text-amber-600 font-semibold">vàng</span> = mã khác, coi là nhãn vị trí.
                Chỉ tính lúc càng đổi trạng thái: trống → có hàng = lấy pallet có tem gần nhất · có hàng → trống = đặt vào nhãn đọc được quanh lúc hạ.
                Xe lướt qua kệ, xe khác chạy ngang, đọc tem mà không nhấc: chỉ ghi nhật ký. Không ghi dữ liệu.
              </p>
            </div>

            <div className="flex-1 min-w-0 space-y-3">
              <ForkliftCamSim placements={s.placements} />
              <div>
                <div className="flex items-center gap-2 mb-1.5">
                  <p className="text-xs font-semibold text-slate-700">Lượt đặt pallet suy ra ({s.placements.filter(p => !p.voided).length})</p>
                  <div className="ml-auto flex gap-1.5">
                    <Button size="sm" variant="outline" className="h-6 px-2 text-[10px] !min-h-0" onClick={copy} disabled={!s.events.length}><Copy className="h-3 w-3 mr-1" />Copy kết quả</Button>
                    <Button size="sm" variant="outline" className="h-6 px-2 text-[10px] !min-h-0 text-red-600" onClick={reset} disabled={!s.events.length}><Trash2 className="h-3 w-3 mr-1" />Xóa</Button>
                  </div>
                </div>
                {s.placements.length === 0 ? <p className="text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg p-4 text-center">Chưa có lượt nào</p> : (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100" data-testid="fork-placements">
                    {s.placements.map((p, i) => (
                      <div key={i} className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 py-1.5 ${p.voided ? 'opacity-50 line-through' : ''}`}>
                        <span className="font-mono text-[11px] font-semibold text-slate-800 break-all">{p.pallet ?? (p.palletChoices?.length ? `chưa rõ: ${p.palletChoices.join(' hoặc ')}` : UNKNOWN_PALLET)}</span>
                        {p.confirmed && <span className="text-[9px] text-green-700" title="Thấy lại đúng tem này khi xe lùi ra sau lúc đặt">✓ thấy lại tem</span>}
                        <span className="text-slate-400">→</span>
                        {p.loc ? <span className="rounded bg-green-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-green-800 break-all">{p.loc}</span>
                          : p.locChoices?.length ? (
                            <span className="inline-flex flex-wrap items-center gap-1 no-underline">
                              <span className="text-[10px] font-semibold text-amber-700">Lái xe chọn:</span>
                              {p.locChoices.map(c => <button key={c} type="button" onClick={() => choose(i, c)} className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-900 hover:bg-amber-100">{c}</button>)}
                            </span>
                          ) : <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">không thấy nhãn vị trí</span>}
                        {p.voided && <span className="text-[10px] text-slate-500 no-underline">nhấc lại tại chỗ — gộp vào lượt sau</span>}
                        <span className="ml-auto text-[10px] tabular-nums text-slate-500">{p.fromLoc ? `từ ${p.fromLoc} · ` : ''}{p.pickedAt != null ? `lấy ${fmt(p.pickedAt)} · ` : ''}đặt {fmt(p.at)}</span>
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
                        <span className="font-mono text-slate-700 break-all">{e.type === 'PICK' && e.choices ? e.choices.join(' hoặc ') : e.code}{e.loc ? ` → ${e.loc}` : ''}{e.type === 'ASK_LOC' && e.choices ? ` → ${e.choices.join(' hoặc ')}` : ''}</span>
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
