// Đầu đọc Cognex DataMan làm nguồn camera: cầu nối `scripts/cognex/bridge.mjs` (chạy trên cùng máy tính) đưa hình qua localhost,
// ở đây vẽ lên canvas rồi phát thành MediaStream ⇒ các màn quét dùng y như webcam (cùng engine, cùng khung màu).
export const COGNEX_URL = 'http://localhost:8362'
// Phóng 2× trước khi tìm mã. Đo 16/12 trên khung rộng 1,2 m (tem pallet 33 ô ≈ 2,8 px/ô, ảnh hơi nhòe): để nguyên đọc 1/12, phóng 2× đọc 12/12, ~50 ms/khung.
const UPSCALE = 2
const LIGHT_MIN = 0.2, LIGHT_MAX = 3100   // ms × khuếch đại

/** Một con số "lượng sáng" → phơi sáng (µs) + khuếch đại. Ưu tiên phơi ngắn (tem di chuyển không nhòe), rồi tới ít nhiễu. */
export function lightToCamera(light: number): { exposure: number; gain: number } {
  let left = Math.min(LIGHT_MAX, Math.max(LIGHT_MIN, light)), ms = 1, gain = 1
  const take = (v: number, cap: number) => { const r = Math.min(cap, Math.max(1, v)); left /= r; return r }
  if (left < 1) return { exposure: Math.round(left * 1000), gain: 1 }
  ms *= take(left, 15); gain *= take(left, 8); ms *= take(left, 40 / 15); gain *= take(left, 31 / 8); ms *= take(left, 2.5)
  return { exposure: Math.round(ms * 1000), gain: Math.round(gain * 100) / 100 }
}
/** Lượng sáng kế tiếp để vùng sáng của khung (giấy trắng) về mức `target`, không cháy. `bright` = mức xám của 5% điểm sáng nhất. */
export function nextLight(light: number, bright: number, target: number): number {
  if (Math.abs(bright - target) <= target * 0.12) return light
  const k = bright >= 250 ? 0.5 : Math.min(3, Math.max(0.4, target / Math.max(4, bright)))
  return Math.min(LIGHT_MAX, Math.max(LIGHT_MIN, light * k))
}
/** Độ nét vùng giữa khung, 0–100: độ gắt của mép so với khoảng sáng tối trong vùng (không phụ thuộc phơi sáng). Dùng để vặn ống kính. */
export function focusScore(luma: ArrayLike<number>, w: number, h: number): number {
  const sorted = Float32Array.from(luma).sort(), at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
  const range = Math.max(40, at(0.98) - at(0.02)), d: number[] = []
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w - 2; x++) { const i = y * w + x; d.push(Math.abs(luma[i + 2] - luma[i])) }
  d.sort((a, b) => b - a)
  return Math.min(100, Math.round(100 * (d[Math.floor(d.length * 0.02)] ?? 0) / range))
}

export interface CognexInfo { fps: number; exposureMs: number; gain: number; focus: number; focusMax: number; problem: string | null }
export interface CognexCam {
  stream: MediaStream
  info(): CognexInfo
  /** Gọi lại sau mỗi khung hình và khi mất / có lại kết nối; trả hàm huỷ. */
  onChange(cb: () => void): () => void
  /** Từ lần gọi trước <video> đã có hình MỚI chưa — 6 khung/s, không hỏi thì một khung bị giải nhiều lần và mã rác đủ "số lần thấy" để được nhận. */
  hasNewFrame(video: HTMLVideoElement): boolean
  /** Sáng hơn / tối hơn mức máy tự chỉnh. */
  bias(step: 1 | -1): void
  stop(): void
}
type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }
const PROBLEM: Record<string, string> = { NO_DEVICE: 'Không thấy đầu đọc Cognex — kiểm tra nguồn và dây mạng.', CONNECTING: 'Đang nối đầu đọc Cognex…' }
const NO_BRIDGE = 'Chưa chạy cầu nối Cognex trên máy tính này. Mở file scripts/cognex/noi-cognex.cmd rồi thử lại.'

async function fetchFrame(after: number, signal: AbortSignal): Promise<{ id: number; bmp: ImageBitmap } | { problem: string }> {
  let r: Response
  try { r = await fetch(`${COGNEX_URL}/frame?after=${after}`, { signal, cache: 'no-store' }) } catch { return { problem: NO_BRIDGE } }
  if (!r.ok) {
    const body: { state?: string } = await r.json().catch(() => ({}))
    return { problem: PROBLEM[body.state ?? ''] ?? 'Đầu đọc Cognex chưa trả hình.' }
  }
  return { id: Number(r.headers.get('X-Frame-Id')) || after + 1, bmp: await createImageBitmap(await r.blob()) }
}

/** Mở Cognex làm camera. Ném lỗi (lời cho người dùng) khi chưa chạy cầu nối hoặc không thấy đầu đọc. */
export async function openCognexCam(): Promise<CognexCam> {
  const abort = new AbortController()
  const first = await fetchFrame(0, abort.signal)
  if ('problem' in first) throw new Error(first.problem)
  const canvas = document.createElement('canvas')
  canvas.width = first.bmp.width * UPSCALE; canvas.height = first.bmp.height * UPSCALE
  const ctx = canvas.getContext('2d'), small = document.createElement('canvas'), focusCv = document.createElement('canvas')
  const sctx = small.getContext('2d', { willReadFrequently: true }), fctx = focusCv.getContext('2d', { willReadFrequently: true })
  if (!ctx || !sctx || !fctx) throw new Error('Trình duyệt không vẽ được hình camera.')
  small.width = 160; small.height = 128; focusCv.width = 384; focusCv.height = 384
  let light = 60, target = 190, settle = 0, problem: string | null = null, focusMax = 0, focus = 0, stopped = false
  const times: number[] = [], listeners = new Set<() => void>()
  const notify = () => listeners.forEach(f => f())
  const red = (c: CanvasRenderingContext2D, w: number, h: number) => { const d = c.getImageData(0, 0, w, h).data, o = new Float32Array(w * h); for (let i = 0; i < o.length; i++) o[i] = d[i * 4]; return o }
  const pushLight = () => {
    const c = lightToCamera(light)
    settle = 2   // hai khung kế tiếp còn chụp bằng mức cũ
    void fetch(`${COGNEX_URL}/camera?exposure=${c.exposure}&gain=${c.gain}`, { method: 'POST', signal: abort.signal }).catch(() => { /* vòng lấy hình sẽ báo */ })
  }
  const show = (bmp: ImageBitmap) => {
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    sctx.drawImage(bmp, 0, 0, 160, 128)
    const g = red(sctx, 160, 128).sort()
    fctx.drawImage(bmp, (bmp.width - 384) / 2, (bmp.height - 384) / 2, 384, 384, 0, 0, 384, 384)
    focus = focusScore(red(fctx, 384, 384), 384, 384); focusMax = Math.max(focusMax, focus)
    bmp.close()
    times.push(performance.now()); if (times.length > 12) times.shift()
    if (settle > 0) { settle--; return }
    const next = nextLight(light, g[Math.floor(g.length * 0.95)], target)
    if (next !== light) { light = next; pushLight() }
  }
  show(first.bmp); pushLight()
  let last = first.id
  void (async () => {
    while (!stopped) {
      const f = await fetchFrame(last, abort.signal)
      if (stopped) return
      if ('problem' in f) { problem = f.problem; last = 0; notify(); await new Promise(r => setTimeout(r, 1000)); continue }
      problem = null; last = f.id; show(f.bmp); notify()
    }
  })()

  let watched: FrameVideo | null = null, fresh = true
  return {
    stream: canvas.captureStream(),
    info: () => {
      const c = lightToCamera(light), span = times.length > 1 ? times[times.length - 1] - times[0] : 0
      return { fps: span ? Math.round((times.length - 1) * 10000 / span) / 10 : 0, exposureMs: c.exposure / 1000, gain: c.gain, focus, focusMax, problem }
    },
    onChange: cb => { listeners.add(cb); return () => { listeners.delete(cb) } },
    hasNewFrame: video => {
      const v: FrameVideo = video
      if (!v.requestVideoFrameCallback) return true
      if (watched !== v) { watched = v; const on = () => { fresh = true; if (!stopped) v.requestVideoFrameCallback?.(on) }; v.requestVideoFrameCallback(on) }
      const r = fresh; fresh = false
      return r
    },
    bias: step => { target = Math.min(245, Math.max(60, target + step * 30)); settle = 0 },
    stop: () => { stopped = true; abort.abort() },
  }
}
