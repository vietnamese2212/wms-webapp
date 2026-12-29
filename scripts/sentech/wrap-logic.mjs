// Luật của trạm "Đọc pallet trên máy quấn" — hàm THUẦN (không camera, không đĩa), kiểm ở backend/tests/unit/wrapStation.test.ts.
// Camera đứng yên nhìn bàn quấn 24/7. Một pallet lên bàn tới lúc rời bàn = MỘT LƯỢT. Bảng luật: docs/plans/WRAP_STATION_PLAN.md.
//   Bàn trống → so với hình mẫu "bàn trống"; có vật che đủ `fill` ô của vùng bàn trong `enterMs` ⇒ mở lượt.
//   Trong lượt: vật còn quay thì giải mã, đứng yên quá `restMs` thì nghỉ (vẫn giữ lượt). Vùng bàn trống lại `leaveMs` ⇒ chốt lượt.
//   Mã mới xuất hiện sau khi vùng bàn vừa vơi đi, hoặc sau khi mã cũ đã quay lâu không thấy ⇒ đó là pallet KHÁC: chốt lượt cũ, mở lượt mới. Lưới này không dựa vào
//   hình bàn trống, nên camera lệch / đồ đạc đổi chỗ thì các pallet vẫn không dính vào nhau (29/12: 5 pallet gộp một dòng vì camera lệch vài điểm ảnh).
//   Lượt không có mã mà quay chưa đủ `spinMs` ⇒ người / xe nâng đi qua, bỏ.

export const WRAP_DEFAULTS = {
  on: false,
  region: [0.1, 0.05, 0.9, 0.95],   // vùng bàn trên hình đã xoay: trái, trên, phải, dưới (tỉ lệ 0–1)
  rotate: 0,                        // camera lắp xoay: 0 / 90 / 180 / 270 độ theo chiều kim đồng hồ
  fill: 0.5,                       // tỉ lệ ô khác bàn trống để coi là có pallet
  maxMs: 1,                         // phơi tối đa (ms): bàn quay chậm thì tăng cho sáng, nhanh quá thì tem nhòe
}
export const WRAP_RULES = { enterMs: 1000, leaveMs: 2500, restMs: 3000, spinMs: 8000, alarmSpinMs: 20000, photoEveryMs: 2500, maxAngles: 6, gapMs: 10000, dip: 0.78, dipMs: 1200, staleSpinMs: 25000 }
/** Trống trở lại khi xuống dưới 60% ngưỡng có hàng — khoảng đệm để không chập chờn quanh một ngưỡng. */
export const emptyAt = fill => fill * 0.6
/** Tỉ lệ ô đổi giữa hai hình liền nhau (~250 ms) từ mức này là đang chuyển động. */
export const MOVE_AT = 0.06

const BLACK = 4, B = 8                       // mức đen của cảm biến · cạnh một ô so sánh (điểm ảnh của hình thu nhỏ)
export const SHRINK = 8

/** Xoay ảnh xám theo chiều kim đồng hồ. */
export function rotate(src, w, h, deg) {
  if (!deg) return { px: src, w, h }
  const W = deg === 180 ? w : h, H = deg === 180 ? h : w, out = new Uint8Array(W * H)
  for (let y = 0; y < h; y++) for (let x = 0, i = y * w; x < w; x++, i++) {
    const X = deg === 90 ? h - 1 - y : deg === 180 ? w - 1 - x : y, Y = deg === 90 ? x : deg === 180 ? h - 1 - y : w - 1 - x
    out[Y * W + X] = src[i]
  }
  return { px: out, w: W, h: H }
}
/** Điểm (tỉ lệ 0–1) trên hình gốc → trên hình đã xoay. */
export const rotatePoint = ([x, y], deg) => (deg === 90 ? [1 - y, x] : deg === 180 ? [1 - x, 1 - y] : deg === 270 ? [y, 1 - x] : [x, y])

/** Thu nhỏ SHRINK lần, đổi về "lượng sáng thật" (trừ mức đen, chia mức phơi × khuếch đại) ⇒ camera tự chỉnh sáng không làm hình khác đi. */
export function thumbOf(px, w, h, light = 1) {
  const W = Math.floor(w / SHRINK), H = Math.floor(h / SHRINK), v = new Float32Array(W * H), k = 1 / (SHRINK * SHRINK)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0
    for (let j = 0; j < SHRINK; j++) { const r = (y * SHRINK + j) * w + x * SHRINK; for (let i = 0; i < SHRINK; i++) s += px[r + i] }
    v[y * W + x] = Math.max(0, s * k - BLACK) / light
  }
  return { v, w: W, h: H, light }
}
function eachBlock(t, region, f) {
  const x0 = Math.floor(region[0] * t.w), y0 = Math.floor(region[1] * t.h), x1 = Math.ceil(region[2] * t.w), y1 = Math.ceil(region[3] * t.h)
  for (let y = y0; y + B <= y1; y += B) for (let x = x0; x + B <= x1; x += B) f(x, y)
}
/** Tỉ lệ ô trong vùng KHÁC hình bàn trống (0–1). So HÌNH DẠNG trong từng ô chứ không so sáng tối: bật / tắt đèn, trời tối dần không thành "có pallet". */
export function presenceOf(t, empty, region) {
  if (!empty || empty.w !== t.w || empty.h !== t.h) return null
  let n = 0, diff = 0
  eachBlock(t, region, (x, y) => {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0
    for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) {
      const p = (y + j) * t.w + x + i, a = t.v[p] * t.light, b = empty.v[p] * empty.light   // về mức xám của chính hình đó: hạt nhiễu tính theo mức xám
      sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b
    }
    const N = B * B, va = Math.max(0, saa / N - (sa / N) ** 2), vb = Math.max(0, sbb / N - (sb / N) ** 2)
    const ta = Math.sqrt(va) > Math.max(1, 0.05 * sa / N), tb = Math.sqrt(vb) > Math.max(1, 0.05 * sb / N)   // ô có nét gì để so không
    n++
    if (!ta && !tb) return                                                                  // cả hai đều trơn: không kết luận
    if (ta !== tb || (sab / N - (sa / N) * (sb / N)) / Math.sqrt(va * vb) < 0.6) diff++
  })
  return n ? diff / n : 0
}
/** Tỉ lệ ô trong vùng đổi giữa hai hình liền nhau. */
export function motionOf(t, prev, region) {
  if (!prev || prev.w !== t.w || prev.h !== t.h) return 0
  let n = 0, moved = 0
  eachBlock(t, region, (x, y) => {
    let d = 0, s = 0
    for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) { const p = (y + j) * t.w + x + i; d += Math.abs(t.v[p] - prev.v[p]); s += t.v[p] }
    n++
    if (d * t.light > Math.max(1.5 * B * B, 0.08 * s * t.light)) moved++
  })
  return n ? moved / n : 0
}

/** Mã trông như tem pallet (`_` hoặc `;`) — chỉ để biết pallet đã có tem hay chưa; màn hình soi kỹ lại bằng isValidTem. */
export const looksLikeTem = s => s.split(';').length >= 5 || s.split('_').length >= 6

export const newWrapState = () => ({ pass: null, above: 0, below: 0, last: 0, lastMove: 0, pending: [], presence: 0, moving: false, peak: 0, dipAt: 0, low: null, readSpin: 0 })
/** Có cần giải mã lúc này không: trong lượt thì khi còn chuyển động (và vài giây đầu); ngoài lượt thì khi có vật đang vào bàn. */
export function wantsDecode(s, t, { fill }, rules = WRAP_RULES) {
  if (s.pass) return t - s.lastMove < rules.restMs || t - s.pass.start < 5000
  return s.presence >= emptyAt(fill) && t - s.lastMove < rules.restMs
}
function addCode(list, { text, t }) {
  const c = list.find(x => x.text === text)
  if (c) { c.reads++; c.last = Math.max(c.last, t); return false }
  list.push({ text, first: t, last: t, reads: 1 })
  return true
}
/** Quên các dấu hiệu "đang đổi pallet" của lượt trước. */
const settle = s => { s.peak = s.presence; s.dipAt = 0; s.low = null; s.readSpin = s.pass?.spin ?? 0 }
/** Một lần đọc mã trong vùng bàn. Trả true khi là mã MỚI của lượt đang mở; { done } khi mã đó là của pallet khác vừa thay lên bàn (`done` = lượt cũ, null nếu không đáng ghi). */
export function wrapCode(s, hit, rules = WRAP_RULES) {
  if (!s.pass) { s.pending = s.pending.filter(h => hit.t - h.t < 5000); s.pending.push(hit); return false }
  if (looksLikeTem(hit.text)) {
    const old = s.pass, known = old.codes.some(c => c.text === hit.text)
    if (!known && (s.low || old.codes.length && old.spin - s.readSpin >= rules.staleSpinMs)) {
      const at = s.low?.t ?? hit.t, spin = s.low?.spin ?? s.readSpin
      s.pass = { start: at, spin: old.spin - spin, codes: [], others: [] }; s.below = 0
      addCode(s.pass.codes, hit); settle(s)
      return { done: old.codes.length || spin >= rules.spinMs ? { ...old, spin, end: Math.max(at, old.start) } : null, old }
    }
    if (known && !s.low || !old.codes.length) settle(s)
    else if (known && hit.t - s.low.t > 1000) settle(s)          // vơi đi rồi lại thấy đúng mã cũ: vẫn là pallet đó
    return addCode(old.codes, hit)
  }
  if (s.pass.others.length < 10 || s.pass.others.some(o => o.text === hit.text)) addCode(s.pass.others, hit)
  return false
}
/** Chốt lượt đang mở. Trả lượt, hoặc null khi không đáng ghi (đi ngang qua, không mã). */
export function closePass(s, end, extra = {}, rules = WRAP_RULES) {
  const p = s.pass
  s.pass = null; s.above = s.below = 0; s.pending = []
  if (!p || (!p.codes.length && p.spin < rules.spinMs)) return null
  return { ...p, end: Math.max(end, p.start), ...extra }
}
/** Một hình mới. Trả các việc xảy ra: { type: 'open' | 'nocode' | 'close' | 'skip', pass }. */
export function wrapStep(s, { t, presence, moving }, cfg, rules = WRAP_RULES) {
  const out = [], dt = s.last ? Math.min(1000, Math.max(0, t - s.last)) : 0
  s.last = t; s.presence = presence; s.moving = moving
  if (moving) s.lastMove = t
  if (!s.pass) {
    if (presence < cfg.fill) { s.above = 0; return out }
    if (!s.above) s.above = t
    if (t - s.above < rules.enterMs) return out
    s.pass = { start: s.above, spin: 0, codes: [], others: [] }
    s.below = 0; settle(s)
    const early = s.pending; s.pending = []
    early.filter(h => t - h.t < 5000).forEach(h => wrapCode(s, h))   // tem đọc được lúc pallet đang vào bàn
    out.push({ type: 'open', pass: s.pass })
    return out
  }
  const p = s.pass
  if (moving && presence >= emptyAt(cfg.fill)) p.spin += dt
  s.peak = Math.max(s.peak, presence)
  if (presence >= s.peak * rules.dip) s.dipAt = 0
  else if (!s.dipAt) s.dipAt = t
  else if (t - s.dipAt >= rules.dipMs && (!s.low || presence < s.low.presence)) { s.low = { t, presence, spin: p.spin }; out.push({ type: 'low', pass: p }) }
  if (!p.alarmed && !p.codes.length && p.spin >= rules.alarmSpinMs) { p.alarmed = true; out.push({ type: 'nocode', pass: p }) }
  if (presence >= emptyAt(cfg.fill)) { s.below = 0; return out }
  if (!s.below) s.below = t
  if (t - s.below >= rules.leaveMs) { const done = closePass(s, s.below, {}, rules); out.push(done ? { type: 'close', pass: done } : { type: 'skip', pass: p }) }
  return out
}

/** Mức phơi + khuếch đại kế tiếp để chỗ sáng trong vùng bàn (`bright`, 0–255) về ~190. Phơi tới trần trước rồi mới khuếch đại (bớt hạt). Trong khoảng 130–225 thì để yên. */
export function nextExposure({ exposure, gain }, bright, maxMs, maxGain = 10.9) {
  if (exposure <= maxMs * 1000 && bright >= 130 && bright <= 225) return { exposure, gain }
  const light = (exposure / 1000) * gain, k = bright >= 250 ? 0.5 : Math.min(3, Math.max(0.4, 186 / Math.max(3, bright - BLACK)))
  const want = Math.min(maxMs * maxGain, Math.max(0.1, light * k)), ms = Math.min(maxMs, want)
  return { exposure: Math.round(ms * 1000), gain: Math.round(Math.min(maxGain, Math.max(1, want / ms)) * 100) / 100 }
}
/** Mức xám của `q` phần sáng nhất trong vùng (hình thu nhỏ, mức xám của cảm biến). */
export function brightOf(t, region, q = 0.97) {
  const a = []
  for (let y = Math.floor(region[1] * t.h); y < Math.floor(region[3] * t.h); y++) for (let x = Math.floor(region[0] * t.w); x < Math.floor(region[2] * t.w); x++) a.push(t.v[y * t.w + x])
  a.sort((m, n) => m - n)
  return a.length ? a[Math.floor((a.length - 1) * q)] * t.light + BLACK : 0
}
