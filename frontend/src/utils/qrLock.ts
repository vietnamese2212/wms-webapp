// Khung xanh bám theo mã QR trên hình camera, kiểu Zalo: vừa bắt được thì khung co từ ngoài vào ôm lấy mã, mã đi đâu khung theo đó, mất mã thì mờ dần.
// Vị trí đi theo đúng hình đang hiện (gọi `update` ngay khi vẽ hình đó) nên khung không trễ so với mã; chỉ độ phóng và góc nghiêng là chuyển động mềm.
export interface QrMark { text: string; p: [number, number][]; inside: boolean }

const LOCK_MS = 280, FADE_MS = 220, PAD = 1.22       // khung rộng hơn mã một chút để không che mép tem
interface Box { cx: number; cy: number; shape: number[][]; want: number[][]; born: number; lost: number; color: string }
const easeOut = (k: number) => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3

/** Vẽ lên `canvas` phủ đúng lên hình. Hết mã và hết hiệu ứng thì tự dừng, không tốn máy. */
export function createQrLock(canvas: HTMLCanvasElement) {
  const boxes = new Map<string, Box>()
  let raf = 0
  function paint(now: number) {
    raf = 0
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight, g = canvas.getContext('2d')
    if (!g || !w || !h) return
    const W = Math.round(w * dpr), H = Math.round(h * dpr)
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h)
    g.lineJoin = 'round'
    for (const [key, b] of boxes) {
      const gone = b.lost ? (now - b.lost) / FADE_MS : 0
      if (gone >= 1) { boxes.delete(key); continue }
      b.shape = b.shape.map((c, i) => c.map((v, j) => v + (b.want[i][j] - v) * 0.3))
      const k = easeOut((now - b.born) / LOCK_MS), scale = PAD * (1 + (1 - k) * 1.1)
      const pts = b.shape.map(([x, y]) => [(b.cx + x * scale) * w, (b.cy + y * scale) * h])
      const mid = (a: number[], c: number[]) => [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2], r = 0.22 * Math.min(...pts.map((p, i) => Math.hypot(p[0] - pts[(i + 1) % 4][0], p[1] - pts[(i + 1) % 4][1])))
      g.globalAlpha = (1 - gone) * (0.35 + 0.65 * k)
      g.beginPath(); g.moveTo(...(mid(pts[3], pts[0]) as [number, number]))
      for (let i = 0; i < 4; i++) { const m = mid(pts[i], pts[(i + 1) % 4]); g.arcTo(pts[i][0], pts[i][1], m[0], m[1], r); g.lineTo(m[0], m[1]) }
      g.closePath()
      g.fillStyle = b.color + '26'; g.fill()
      g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 4 * dpr
      g.strokeStyle = b.color; g.lineWidth = 3.5; g.stroke(); g.shadowBlur = 0
    }
    g.globalAlpha = 1
    const busy = [...boxes.values()].some(b => b.lost || now - b.born < LOCK_MS || b.shape.some((c, i) => c.some((v, j) => Math.abs(v - b.want[i][j]) > 0.0005)))
    if (busy) raf = requestAnimationFrame(paint)
  }
  const wake = () => { if (!raf) raf = requestAnimationFrame(paint) }
  return {
    /** Các mã trên hình vừa vẽ (4 góc theo tỉ lệ 0–1 của hình). Mã vắng mặt là đã mất dấu. */
    update(marks: QrMark[]) {
      const now = performance.now(), here = new Set<string>()
      for (const m of marks) {
        if (m.p.length !== 4) continue
        here.add(m.text)
        const cx = m.p.reduce((n, c) => n + c[0], 0) / 4, cy = m.p.reduce((n, c) => n + c[1], 0) / 4, want = m.p.map(c => [c[0] - cx, c[1] - cy]), color = m.inside ? '#22c55e' : '#f59e0b'
        const b = boxes.get(m.text)
        if (b && !b.lost) Object.assign(b, { cx, cy, want, color }); else boxes.set(m.text, { cx, cy, want, shape: want, born: now, lost: 0, color })
      }
      for (const [text, b] of boxes) if (!here.has(text) && !b.lost) b.lost = now
      if (boxes.size) wake()
    },
    stop() { cancelAnimationFrame(raf); raf = 0; boxes.clear(); canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height) },
  }
}
