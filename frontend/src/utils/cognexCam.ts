// Camera công nghiệp nối vào máy tính (Cognex DataMan, OMRON SENTECH) làm nguồn camera: cầu nối `scripts/cognex/bridge.mjs` /
// `scripts/sentech/bridge.mjs` (chạy trên cùng máy tính, chung một giao thức HTTP) đưa hình qua localhost,
// ở đây vẽ lên canvas rồi phát thành MediaStream ⇒ các màn quét dùng y như webcam (cùng engine, cùng khung màu).
export type LinkedCam = 'cognex' | 'sentech'
interface LinkedCamSpec {
  /** `model`: tên ở ô chọn camera của form Kho. */
  label: string; model: string; title: string; url: string
  /** Khuếch đại tối đa (lần) và mức phơi giữ nguyên khi tăng khuếch đại (ms). */
  maxGain: number; baseMs: number
  /** Phơi dài nhất máy tự chỉnh được phép dùng (ms). Đo 25/12 trong phòng: áo tối giữa khung kéo phơi lên 57 ms, tem cầm tay vừa động là nhòe.
   *  Sentech giữ 1 ms: hình tối nhưng cầu nối khử hạt + kéo sáng trước khi giải (scripts/sentech/enhance.mjs). Bấm Sáng hơn thì nới gấp đôi. */
  maxMs: number
  /** Kéo sáng bằng số tối đa cho hình trên màn khi phơi đã chạm trần (chỉ để nhìn và tìm mã trong hình). */
  maxDigital: number
  upscale: number
  /** Cầu nối tự tìm mã trong MỌI hình cỡ đủ ⇒ màn chỉ cần hình để xem thì xin cỡ nửa và không tìm mã lại trong trình duyệt. */
  bridgeDecodes: boolean
  /** Bề ngang khung nhìn ở chỗ tem chạy qua (m) + cách lắp tương ứng — khung Đo tốc độ. */
  fieldM: number; fieldNote: string
  /** Cầu nối có gửi 4 góc mã không, và cỡ hình của cảm biến — để ra cỡ tem và quãng tem đi thật. */
  sendsCorners: boolean; sensorW: number; sensorH: number
  noBridge: string; noDevice: string
}
// Cognex phóng 2× trước khi tìm mã. Đo 16/12 trên khung rộng 1,2 m (tem pallet 33 ô ≈ 2,8 px/ô, ảnh hơi nhòe): để nguyên đọc 1/12, phóng 2× đọc 12/12, ~50 ms/khung.
// Sentech 5 MP gửi hình cỡ đủ (≈ 3,5–4,7 px/ô ở 1,5–2 m với ống 8 mm) nên không phóng. Khuếch đại Sentech tối đa 20,8 dB ≈ 11×.
export const LINKED_CAMS: Record<LinkedCam, LinkedCamSpec> = {
  cognex: {
    label: 'Cognex', model: 'Cognex DM362', title: 'Lấy hình từ đầu đọc Cognex nối vào máy tính này', url: 'http://localhost:8362',
    maxGain: 31, baseMs: 1, maxMs: 100, maxDigital: 1, upscale: 2, bridgeDecodes: false, fieldM: 0.41, fieldNote: 'ống 25 mm, cách 1,5 m', sendsCorners: false, sensorW: 1280, sensorH: 1024,
    noBridge: 'Chưa chạy cầu nối Cognex trên máy tính này. Mở file scripts/cognex/noi-cognex.cmd rồi thử lại.',
    noDevice: 'Không thấy đầu đọc Cognex — kiểm tra nguồn và dây mạng.',
  },
  sentech: {
    label: 'Sentech', model: 'Sentech STC-MBS500U3V', title: 'Lấy hình từ camera Sentech cắm USB vào máy tính này', url: 'http://localhost:8363',
    maxGain: 10.9, baseMs: 0.5, maxMs: 1, maxDigital: 14, upscale: 1, bridgeDecodes: true, fieldM: 1.58, fieldNote: 'ống 8 mm, cách 1,5 m', sendsCorners: true, sensorW: 2448, sensorH: 2048,
    noBridge: 'Chưa chạy cầu nối Sentech trên máy tính này. Mở file scripts/sentech/noi-sentech.cmd rồi thử lại.',
    noDevice: 'Không lấy được hình từ camera Sentech — kiểm tra dây USB và đóng StViewer nếu đang mở.',
  },
}
export const LINKED_CAM_KEYS: LinkedCam[] = ['cognex', 'sentech']
// Nâng vùng tối khi vẽ: chỗ khuất nhìn thấy được mà giấy trắng không cháy; đo cùng bộ trên, đọc bằng hoặc hơn để nguyên.
const GAMMA = 0.6
/** Số độ nét tối thiểu để đọc được tem pallet khi khung rộng ~1,2 m (tem ở giữa khung). Nhòe 0,6 px → 47 · 1,2 → 39 · 2 → 27 · 3 → 18 · 4,5 → 12. */
export const FOCUS_OK = 38
// Đo sáng + độ nét tốn hơn vẽ hình và cần hai lần đo cách nhau đủ lâu để mức phơi mới có tác dụng ⇒ có nhịp riêng, không theo từng hình.
const MEASURE_MS = 140, MEASURE_PREVIEW_MS = 250
const LIGHT_MIN = 0.2, LIGHT_MAX = 3100   // ms × khuếch đại

/** Một con số "lượng sáng" → phơi sáng (µs) + khuếch đại. Ưu tiên phơi ngắn (tem di chuyển không nhòe), rồi tới ít nhiễu. */
export function lightToCamera(light: number, { maxGain, baseMs }: Pick<LinkedCamSpec, 'maxGain' | 'baseMs'> = LINKED_CAMS.cognex): { exposure: number; gain: number } {
  let left = Math.min(LIGHT_MAX, Math.max(LIGHT_MIN, light)) / baseMs, ms = baseMs, gain = 1
  const take = (v: number, cap: number) => { const r = Math.min(cap, Math.max(1, v)); left /= r; return r }
  if (left < 1) return { exposure: Math.round(left * baseMs * 1000), gain: 1 }
  // 20/12: tem CHẠY QUA (pallet 5–10 km/h, đưa tay qua) ⇒ giữ phơi ngắn (Cognex 1 ms, Sentech 0,5 ms), tăng khuếch đại hết trước rồi mới phơi dài.
  // Thứ tự cũ (phơi tới 15 ms trước) làm mã đưa qua nhòe thành vệt, không đọc được.
  gain *= take(left, maxGain); ms *= take(left, 100 / baseMs)
  return { exposure: Math.round(ms * 1000), gain: Math.round(gain * 100) / 100 }
}
/** Lượng sáng tối đa máy tự chỉnh được dùng, sau `steps` lần bấm Sáng hơn (+) / Tối hơn (−). */
export function lightCap({ maxGain, maxMs }: Pick<LinkedCamSpec, 'maxGain' | 'maxMs'>, steps = 0): number {
  return Math.min(LIGHT_MAX, maxGain * Math.min(100, maxMs * 2 ** Math.max(0, steps)))
}
/** Lượng sáng kế tiếp để vùng giữa khung về mức `target`. `bright` = mức xám của 3% điểm sáng nhất ở GIỮA khung — giữ cho tem giấy không cháy trắng. */
export function nextLight(light: number, bright: number, target: number, max = LIGHT_MAX): number {
  if (Math.abs(bright - target) <= target * 0.12) return light
  const k = bright >= 250 ? 0.5 : Math.min(3, Math.max(0.4, target / Math.max(4, bright)))
  return Math.min(max, Math.max(LIGHT_MIN, light * k))
}
/** Phần tử đứng thứ `k` (từ nhỏ) — chọn thẳng thay vì sắp xếp cả mảng: 150 nghìn điểm mất ~2 ms thay vì ~25 ms. Mảng truyền vào bị đảo chỗ. */
export function kthSmallest(a: Float64Array, k: number): number {
  let lo = 0, hi = a.length - 1
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1]
    let i = lo, j = hi
    while (i <= j) {
      while (a[i] < pivot) i++
      while (a[j] > pivot) j--
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j-- }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else break
  }
  return a[k]
}
/** Độ nét vùng giữa khung, 0–100: độ gắt của mép so với khoảng sáng tối trong vùng (không phụ thuộc phơi sáng). Dùng để vặn ống kính.
 * `noise` = phần chênh do hạt nhiễu, trừ đi — không trừ thì khung tối, khuếch đại cao vẫn ra số dù ảnh nhòe. */
export function focusScore(luma: ArrayLike<number>, w: number, h: number, noise = 0): number {
  const all = Float64Array.from(luma), at = (q: number) => kthSmallest(all, Math.min(all.length - 1, Math.floor(all.length * q)))
  const range = Math.max(25, at(0.995) - at(0.02)), d = new Float64Array(Math.max(0, Math.ceil((h - 2) / 2) * (w - 2)))
  let n = 0
  const v = (i: number) => luma[i - w] + luma[i] + luma[i + w]   // gộp 3 hàng: điểm chết của cảm biến không giả làm mép nét
  for (let y = 1; y < h - 1; y += 2) for (let x = 0; x < w - 2; x++) { const i = y * w + x; d[n++] = Math.abs(v(i + 2) - v(i)) / 3 }
  const top = n ? kthSmallest(d, n - 1 - Math.floor(n * 0.005)) : 0
  return Math.min(100, Math.round(100 * Math.sqrt(Math.max(0, top * top - noise * noise)) / range))
}

/** Một lượt hỏi /codes: các lần đọc kèm giờ giải (ms, đồng hồ máy chạy cầu nối) + tổng số lần chụp của đầu đọc (null = cầu nối cũ). */
export interface CognexHit { text: string; t: number; /** 4 góc mã theo tỉ lệ khung hình 0–1 (Sentech có, Cognex không). */ p?: [number, number][] }
export interface CognexHits { hits: CognexHit[]; shots: number | null; now: number }
export interface CognexInfo { fps: number; exposureMs: number; gain: number; focus: number; focusMax: number; problem: string | null }
export interface CognexCam {
  kind: LinkedCam
  /** Hình chỉ để xem, mã lấy hết ở `onHits` — màn quét không phải tìm mã trong hình. */
  previewOnly: boolean
  stream: MediaStream
  info(): CognexInfo
  /** Gọi lại sau mỗi khung hình và khi mất / có lại kết nối; trả hàm huỷ. */
  onChange(cb: () => void): () => void
  /** Từ lần gọi trước <video> đã có hình MỚI chưa — 6 khung/s, không hỏi thì một khung bị giải nhiều lần và mã rác đủ "số lần thấy" để được nhận. */
  hasNewFrame(video: HTMLVideoElement): boolean
  /** Sáng hơn / tối hơn mức máy tự chỉnh. */
  bias(step: 1 | -1): void
  /** Mã giải NGOÀI app: Cognex tự giải (~10–15 lần chụp/s), Sentech do cầu nối giải (~25–30 lần/s) — nhanh hơn nhiều so với tìm mã trong hình gửi về, cho tem chạy qua.
   *  Mỗi lần đọc có giờ; gọi cả khi không có mã (để tính lần chụp/giây ở khung Đo tốc độ). Trả hàm huỷ. */
  onHits(cb: (batch: CognexHits) => void): () => void
  stop(): void
}
type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }

async function fetchFrame(spec: LinkedCamSpec, after: number, signal: AbortSignal, preview: boolean): Promise<{ id: number; bmp: ImageBitmap } | { problem: string }> {
  let r: Response
  try { r = await fetch(`${spec.url}/frame?after=${after}${preview ? '&half=1' : ''}`, { signal, cache: 'no-store' }) } catch { return { problem: spec.noBridge } }
  if (!r.ok) {
    const body: { state?: string } = await r.json().catch(() => ({}))
    return { problem: body.state === 'NO_DEVICE' ? spec.noDevice : body.state === 'CONNECTING' ? `Đang nối camera ${spec.label}…` : `Camera ${spec.label} chưa trả hình.` }
  }
  return { id: Number(r.headers.get('X-Frame-Id')) || after + 1, bmp: await createImageBitmap(await r.blob()) }
}

/** Mở camera nối máy tính (Cognex / Sentech). Ném lỗi (lời cho người dùng) khi chưa chạy cầu nối hoặc không thấy camera.
 *  `viaHits`: màn lấy mã qua `onHits` ⇒ camera có cầu nối tự giải thì chỉ xin hình cỡ nửa. Đo 29/12 trên laptop (camera giả lập): 2 → ~17 hình/giây.
 *  Màn tự tìm mã trong hình (Camera xe nâng) để mặc định: cần hình cỡ đủ. */
export async function openCognexCam(kind: LinkedCam = 'cognex', { viaHits = false }: { viaHits?: boolean } = {}): Promise<CognexCam> {
  const spec = LINKED_CAMS[kind], preview = viaHits && spec.bridgeDecodes
  const abort = new AbortController()
  const first = await fetchFrame(spec, 0, abort.signal, preview)
  if ('problem' in first) throw new Error(first.problem)
  const canvas = document.createElement('canvas')
  canvas.width = first.bmp.width * spec.upscale; canvas.height = first.bmp.height * spec.upscale
  const ctx = canvas.getContext('2d'), small = document.createElement('canvas'), focusCv = document.createElement('canvas')
  const sctx = small.getContext('2d', { willReadFrequently: true }), fctx = focusCv.getContext('2d', { willReadFrequently: true })
  const native = document.createElement('canvas'), nctx = native.getContext('2d', { willReadFrequently: true })
  const BLACK = 5   // mức đen của cảm biến — chỉ trừ khi kéo sáng bằng số
  let digital = 1
  // Bảng tra ra thẳng một điểm ảnh RGBA (xám, đục) — ghi một lần 4 byte thay vì ba lần 1 byte.
  const lutFor = (k: number) => Uint32Array.from({ length: 256 }, (_, i) => (Math.round(255 * Math.min(1, Math.max(0, k > 1 ? (i - BLACK) * k : i) / 255) ** GAMMA) * 0x010101 | 0xff000000) >>> 0)
  let LUT = lutFor(1)
  if (!ctx || !sctx || !fctx || !nctx) throw new Error('Trình duyệt không vẽ được hình camera.')
  native.width = first.bmp.width; native.height = first.bmp.height
  small.width = 160; small.height = 128; focusCv.width = 384; focusCv.height = 384
  let measuredAt = 0, light = Math.min(60, lightCap(spec)), target = 200, steps = 0, prev: Float32Array | null = null, avg: Float32Array | null = null, settle = 0, problem: string | null = null, focusMax = 0, focus = 0, stopped = false
  const times: number[] = [], listeners = new Set<() => void>()
  const notify = () => listeners.forEach(f => f())
  const red = (c: CanvasRenderingContext2D, w: number, h: number) => { const d = c.getImageData(0, 0, w, h).data, o = new Float32Array(w * h); for (let i = 0; i < o.length; i++) o[i] = d[i * 4]; return o }
  const pushLight = () => {
    const c = lightToCamera(light, spec)
    settle = 2   // hai khung kế tiếp còn chụp bằng mức cũ
    void fetch(`${spec.url}/camera?exposure=${c.exposure}&gain=${c.gain}`, { method: 'POST', signal: abort.signal }).catch(() => { /* vòng lấy hình sẽ báo */ })
  }
  const show = (bmp: ImageBitmap) => {
    nctx.drawImage(bmp, 0, 0)
    const px = nctx.getImageData(0, 0, bmp.width, bmp.height), d = new Uint32Array(px.data.buffer)
    for (let i = 0; i < d.length; i++) d[i] = LUT[d[i] & 255]
    nctx.putImageData(px, 0, 0)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(native, 0, 0, canvas.width, canvas.height)
    const at = performance.now()
    times.push(at); if (times.length > 12) times.shift()
    if (at - measuredAt < (preview ? MEASURE_PREVIEW_MS : MEASURE_MS)) { bmp.close(); return }
    measuredAt = at
    sctx.drawImage(bmp, 0, 0, 160, 128)
    const g = red(sctx, 160, 128).filter((_, i) => { const x = i % 160, y = Math.floor(i / 160); return x >= 32 && x < 128 && y >= 26 && y < 102 }).sort()
    const side = Math.min(preview ? 384 : 768, bmp.width, bmp.height)   // hình cỡ nửa: cùng vùng nhìn, cùng thang độ nét · cầu nối gửi hình cỡ nửa (640×512) từ 20/12 ⇒ vùng giữa nhỏ hơn
    fctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 384, 384)
    const cur = red(fctx, 384, 384)
    if (prev && avg && settle === 0) {   // trung bình trượt + đo nhiễu bằng chênh lệch hai khung liền nhau
      const before = prev, mean = avg
      const mad = kthSmallest(Float64Array.from(cur, (v, i) => Math.abs(v - before[i])), cur.length >> 1)
      for (let i = 0; i < mean.length; i++) mean[i] = mean[i] * 0.7 + cur[i] * 0.3
      focus = focusScore(digital > 1 ? mean.map(v => (v - BLACK) * digital) : mean, 384, 384, 1.05 * mad * digital); focusMax = Math.max(focusMax, focus)
    } else avg = cur.slice()
    prev = cur
    bmp.close()
    if (settle > 0) { settle--; return }
    const bright = g[Math.floor(g.length * 0.97)], cap = lightCap(spec, steps)
    const next = nextLight(light, bright, target, cap)
    const want = next >= cap ? Math.min(spec.maxDigital, Math.max(1, target / Math.max(4, bright - BLACK))) : 1
    if (Math.abs(want - digital) > digital * 0.15 || (want === 1 && digital !== 1)) { digital = want; LUT = lutFor(digital) }
    if (next !== light) { light = next; pushLight() }
  }
  show(first.bmp); pushLight()
  let last = first.id
  const ask = () => fetchFrame(spec, last, abort.signal, preview).catch(() => ({ problem: spec.noBridge }))
  void (async () => {
    let next = ask()
    while (!stopped) {
      const f = await next
      if (stopped) return
      if ('problem' in f) { problem = f.problem; last = 0; notify(); await new Promise(r => setTimeout(r, 1000)); next = ask(); continue }
      problem = null; last = f.id; next = ask()   // xin hình kế trong lúc vẽ hình này
      show(f.bmp); notify()
    }
  })()

  // Mã đầu đọc tự giải: hỏi dồn /codes (cầu nối giữ tới khi có mã mới). Cầu nối cũ chưa có /codes ⇒ 404, thôi hỏi.
  const hitListeners = new Set<(batch: CognexHits) => void>()
  void (async () => {
    let after = -1
    while (!stopped) {
      let r: Response
      try { r = await fetch(`${spec.url}/codes?after=${Math.max(0, after)}`, { signal: abort.signal, cache: 'no-store' }) } catch { if (stopped) return; await new Promise(res => setTimeout(res, 1000)); continue }
      if (r.status === 404) return
      const body: { seq?: number; codes?: string[]; hits?: CognexHit[]; shots?: number; now?: number } = await r.json().catch(() => ({}))
      const seq = body.seq ?? 0
      if (after >= 0 && hitListeners.size) {   // lần hỏi đầu chỉ lấy mốc, bỏ mã cũ
        const now = body.now ?? Date.now()   // cầu nối cũ không ghi giờ ⇒ lấy giờ nhận
        const batch: CognexHits = { hits: body.hits ?? (body.codes ?? []).map(text => ({ text, t: now })), shots: body.shots ?? null, now }
        hitListeners.forEach(f => f(batch))
      }
      after = seq
    }
  })()

  let watched: FrameVideo | null = null, fresh = true
  return {
    kind, previewOnly: preview,
    stream: canvas.captureStream(),
    info: () => {
      const c = lightToCamera(light, spec), span = times.length > 1 ? times[times.length - 1] - times[0] : 0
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
    onHits: cb => { hitListeners.add(cb); return () => { hitListeners.delete(cb) } },
    bias: step => { steps = Math.min(5, Math.max(0, steps + step)); target = Math.min(245, Math.max(50, target + step * 30)); settle = 0 },
    stop: () => { stopped = true; abort.abort() },
  }
}
