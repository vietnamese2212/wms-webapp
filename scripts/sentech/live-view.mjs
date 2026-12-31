// Hình xem trực tiếp của các trạm camera (máy quấn · xe nâng): xoay đứng, tự tăng sáng cho dễ nhìn, khung xanh bám theo mã, trả hình cho màn của app. Chỉ dựng khi có người đang xem.
import { halve } from './enhance.mjs'
import { toBmp } from './jpeg.mjs'
import { createTracker, tagPatch } from './track.mjs'
import { brightOf, nextExposure, rotate, rotatePoint } from './wrap-logic.mjs'

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** `rotation()`: góc xoay đang dùng · `mark(text, p)`: phần ghi thêm cho mỗi khung (p = góc theo tỉ lệ hình đã xoay). */
export function createLiveView({ rotation, mark = () => ({}) }) {
  const tracker = createTracker()                      // khung bám tem, chỉ để vẽ
  let watchedAt = 0, viewers = [], gain = 0, tracking = false, view = null
  const lut = () => Uint8Array.from({ length: 256 }, (_, i) => clamp((i - 4) * (gain || 1), 0, 255))
  return {
    /** Đang có màn hình mở xem ⇒ cầu nối lấy hình nhanh cho mượt; đóng màn là về nhịp nhẹ. */
    watched: () => Date.now() - watchedAt < 1500,
    /** Hình cỡ nửa mới (chưa xoay); `thumb` = hình thu nhỏ gần nhất, để biết sáng tối. */
    frame(px, w, h, t, thumb) {
      if (Date.now() - watchedAt >= 1500) { if (tracking) { tracker.clear(); tracking = false } return }
      const small = halve(px, w, h), s = rotate(small, w >> 1, h >> 1, rotation())
      tracker.frame(small, w >> 1, h >> 1, t); tracking = true
      if (thumb) { const k = clamp(225 / Math.max(10, brightOf(thumb, [0, 0, 1, 1], 0.98) - 4), 1, 12); gain = gain ? gain + (k - gain) * 0.1 : k }   // nhích dần, hình không nhấp nháy
      view = { t, marks: tracker.marks().map(m => { const p = m.p.map(c => rotatePoint(c, rotation())); return { text: m.text, p, ...mark(m.text, p) } }), bmp: toBmp(s.px, s.w, s.h, lut()) }
      viewers.forEach(f => f()); viewers = []
    },
    /** Mã vừa giải, kèm hình gốc của lần giải đó. */
    code(text, t, corners, full) { if (tracking && full && corners?.length === 4) tracker.code(text, t, corners, tagPatch(new Uint8Array(full.gray), full.width, full.height, corners)) },
    marks: (t, ms = 800) => (view && t - view.t < ms ? view.marks : []),
    /** `after` = hình màn đang có: chờ tới khi có hình mới hơn, nên màn hỏi liên tục mà không hỏi thừa. */
    async answer(q, res, json, on, state) {
      const after = Number(q.get('after')) || 0, newer = () => view && view.t > after && Date.now() - view.t < 3000
      watchedAt = Date.now()
      if (on() && !newer()) await new Promise(done => { viewers.push(done); setTimeout(done, 1000) })
      if (on() && newer()) res.writeHead(200, { 'Content-Type': 'image/bmp', 'X-Frame-Id': String(view.t), 'X-Marks': encodeURIComponent(JSON.stringify(view.marks)) }).end(view.bmp)
      else json(503, { state: state() })
    },
    clear() { view = null; gain = 0 },
  }
}

/** Tự chỉnh sáng: mỗi 1,5 giây một lần, lệch ít thì thôi. Trả giờ mà từ đó hình đã chụp bằng mức mới (0 = không đổi). */
export function createLight(bridge) {
  let at = 0
  return (t, thumb, region, maxMs) => {
    if (t - at < 1500) return 0
    at = t
    const now = bridge.want, next = nextExposure(now, brightOf(thumb, region), maxMs)
    if (Math.abs(next.exposure * next.gain - now.exposure * now.gain) < 0.12 * now.exposure * now.gain && next.exposure <= maxMs * 1000) return 0
    bridge.want = next
    return t + 500                                     // vài hình tới còn chụp bằng mức cũ
  }
}
