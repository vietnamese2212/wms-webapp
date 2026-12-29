// Luật của trạm "Đọc pallet trên máy quấn" — hàm THUẦN (không camera, không đĩa), kiểm ở backend/tests/unit/wrapStation.test.ts. Bảng luật: docs/plans/WRAP_STATION_PLAN.md.
// KHÔNG dùng hình mẫu "bàn trống" và KHÔNG cần vẽ vùng (người dùng chốt 29/12: camera ở xưởng không giữ cố định tuyệt đối được). Pallet được nhận ra vì nó QUAY:
//   Phần lớn khung hình đổi hoa văn liên tục nhiều giây ⇒ có pallet đang quay ⇒ mở lượt. Người, xe nâng đi qua chỉ đổi một phần, trong chốc lát.
//   Bàn dừng ⇒ nhớ hình pallet lúc đứng yên (hình của CHÍNH lượt đó). Lát sau hình yên mà khác hẳn ⇒ pallet đã đi, chốt lượt. Quay tiếp từ đúng hình đó ⇒ vẫn là lượt cũ.
//   Chỗ quay, tự tính cho từng lượt. Tem chỉ tính khi nằm ở chỗ đang quay; tem của pallet đứng chờ bên cạnh thì không.
// Đo trên hình thật 29/12 (tỉ lệ ô đổi hoa văn giữa hai hình cách nhau 0,5–1 giây): pallet đứng yên 0,02–0,15 · người đi qua tới 0,4 trong 1–2 giây · pallet quay 0,36–0,8 liên tục.
// So HOA VĂN chứ không so sáng tối: đèn xưởng nhấp nháy theo điện lưới làm cách so sáng tối thấy "chuyển động" cả lúc đứng yên.

export const WRAP_DEFAULTS = {
  on: false,
  rotate: 0,                        // camera lắp xoay: 0 / 90 / 180 / 270 độ theo chiều kim đồng hồ
  region: [0.1, 0.1, 0.9, 0.95],    // chỗ pallet quay của lượt gần nhất (tự tính) — chỉ dùng để chỉnh sáng và cắt hình mẫu
  maxMs: 1,                         // phơi tối đa (ms): bàn quay chậm thì tăng cho sáng, nhanh quá thì tem nhòe
}
export const WRAP_RULES = {
  backMs: 600,                       // so với hình cách đây chừng này, KHÔNG so với hình liền trước: nhìn càng dày thì hai hình liền nhau càng giống, mức đổi tụt theo nhịp máy
  move: 0.18, turn: 0.27,            // có gì đó động (thì giải mã) · đủ nhiều để là pallet quay
  turnMs: 4000, turnShare: 0.8,      // quay liên tục chừng này mới tính là quay
  restMs: 3000, calmMs: 1500,        // hết động bao lâu thì nghỉ giải mã · thì coi là đứng yên
  same: 0.35, goneMs: 2500,          // hình lúc yên khác hình đã nhớ quá mức này, lâu chừng này ⇒ pallet đã đi
  spinMs: 15000, alarmSpinMs: 20000, // không có mã: quay đủ chừng này thì vẫn ghi "Không có mã" · thì kêu
  staleSpinMs: 25000,                // mã mới hiện ra khi mã cũ đã quay chừng này không thấy ⇒ pallet khác
  photoEveryMs: 2500, maxAngles: 6, gapMs: 10000,
}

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
/** So hoa văn từng ô giữa hai hình: ô nào khác. Tắt / bật đèn, trời tối dần không làm đổi. */
export function changed(t, ref) {
  const cols = Math.floor(t.w / B), rows = Math.floor(t.h / B), on = new Uint8Array(cols * rows)
  if (!ref || ref.w !== t.w || ref.h !== t.h) return { on, cols, rows, share: 0 }
  let diff = 0
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0
    for (let j = 0; j < B; j++) for (let i = 0, p = (r * B + j) * t.w + c * B; i < B; i++, p++) {
      const a = t.v[p] * t.light, b = ref.v[p] * ref.light           // về mức xám của chính hình đó: hạt nhiễu tính theo mức xám
      sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b
    }
    const N = B * B, va = Math.max(0, saa / N - (sa / N) ** 2), vb = Math.max(0, sbb / N - (sb / N) ** 2)
    const ta = Math.sqrt(va) > Math.max(1, 0.05 * sa / N), tb = Math.sqrt(vb) > Math.max(1, 0.05 * sb / N)   // ô có nét gì để so không
    if (!ta && !tb) continue                                          // cả hai đều trơn: không kết luận
    if (ta !== tb || (sab / N - (sa / N) * (sb / N)) / Math.sqrt(va * vb) < 0.6) { on[r * cols + c] = 1; diff++ }
  }
  return { on, cols, rows, share: diff / Math.max(1, cols * rows) }
}
/** Tỉ lệ ô khác hẳn trong những ô đang tính (`heat` ≥ HOT). */
function changedIn(t, ref, heat) {
  const c = changed(t, ref)
  let n = 0, d = 0
  for (let i = 0; i < c.on.length; i++) if (heat[i] >= HOT) { n++; d += c.on[i] }
  return n ? d / n : c.share
}
const HOT = 0.35

/** Mã trông như tem pallet (`_` hoặc `;`) — chỉ để biết pallet đã có tem hay chưa; màn hình soi kỹ lại bằng isValidTem. */
export const looksLikeTem = s => s.split(';').length >= 5 || s.split('_').length >= 6

export const newWrapState = () => ({ pass: null, last: 0, lastMove: 0, moving: false, level: 0, turning: false, past: [], win: [], heat: null, cols: 0, rows: 0, looks: 0, still: null, rest: null, calms: 0, likeAt: 0, off: 0, readSpin: 0, wait: [] })
/** Có cần giải mã lúc này không: có gì đó đang động, hoặc vừa động xong. */
export const wantsDecode = (s, t, rules = WRAP_RULES) => t - s.lastMove < rules.restMs

/** Điểm (x, y tỉ lệ khung) có nằm ở chỗ đang quay không: 2 = giữa chỗ quay, 1 = sát mép, 0 = ngoài. */
export function onTurn(s, x, y) {
  if (!s.heat) return 0
  const c = Math.min(s.cols - 1, Math.floor(x * s.cols)), r = Math.min(s.rows - 1, Math.floor(y * s.rows))
  if (s.heat[r * s.cols + c] >= 0.5) return 2
  for (let j = Math.max(0, r - 1); j <= Math.min(s.rows - 1, r + 1); j++) for (let i = Math.max(0, c - 1); i <= Math.min(s.cols - 1, c + 1); i++) if (s.heat[j * s.cols + i] >= HOT) return 1
  return 0
}
/** Ô chữ nhật ôm chỗ đang quay (tỉ lệ khung), bỏ vài ô lẻ ở rìa. null khi chưa rõ. */
export function turnBox(s) {
  if (!s.heat) return null
  const xs = [], ys = []
  s.heat.forEach((h, i) => { if (h >= HOT) { xs.push(i % s.cols); ys.push(i / s.cols | 0) } })
  if (xs.length < 6) return null
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b)
  const lo = a => a[Math.floor(a.length * 0.03)], hi = a => a[Math.min(a.length - 1, Math.floor(a.length * 0.97))] + 1
  return [lo(xs) / s.cols, lo(ys) / s.rows, hi(xs) / s.cols, hi(ys) / s.rows]
}

function addCode(list, { text, t }) {
  const c = list.find(x => x.text === text)
  if (c) { c.reads++; c.last = Math.max(c.last, t); return false }
  list.push({ text, first: t, last: t, reads: 1 })
  return true
}
const openAt = (s, t, spin) => { s.pass = { start: t, spin, codes: [], others: [] }; s.still = null; s.off = 0; s.readSpin = 0 }
/** Tem ở giữa chỗ quay thì nhận ngay; ở sát mép thì phải thấy nó chạy theo (tem của pallet đứng chờ bên cạnh nằm im). */
function rides(s, hit) {
  const at = onTurn(s, hit.x, hit.y)
  return at === 2 || at === 1 && s.wait.some(h => h.text === hit.text && Math.hypot(h.x - hit.x, h.y - hit.y) > 0.02)
}
/** Một lần đọc mã ({ text, t, x, y }: tâm tem theo tỉ lệ khung). Trả { fresh } khi là mã MỚI của lượt đang mở; { done, old } khi mã đó là của pallet khác vừa thay lên bàn; null khi chưa tính. */
export function wrapCode(s, hit, rules = WRAP_RULES) {
  if (!s.wait.includes(hit)) s.wait = [...s.wait.filter(h => hit.t - h.t < 8000), hit]
  if (!s.pass || s.off >= rules.same || !rides(s, hit)) return null      // chưa quay, hoặc pallet cũ đã đi: giữ lại, có lượt thì tính sau
  if (!looksLikeTem(hit.text)) { if (s.pass.others.length < 10 || s.pass.others.some(o => o.text === hit.text)) addCode(s.pass.others, hit); return null }
  const old = s.pass, known = old.codes.some(c => c.text === hit.text)
  if (!known && old.codes.length && old.spin - s.readSpin >= rules.staleSpinMs) {
    const spin = s.readSpin, end = Math.max(...old.codes.map(c => c.last))
    openAt(s, hit.t, 0); addCode(s.pass.codes, hit)
    return { done: { ...old, spin, end: Math.max(end, old.start) }, old, fresh: true }
  }
  s.readSpin = old.spin
  return { fresh: addCode(old.codes, hit) }
}
/** Chốt lượt đang mở. Trả lượt, hoặc null khi không đáng ghi (không mã và quay chưa đủ lâu). */
export function closePass(s, end, extra = {}, rules = WRAP_RULES) {
  const p = s.pass
  s.pass = null; s.still = null; s.off = 0
  if (!p || (!p.codes.length && p.spin < rules.spinMs)) return null
  return { ...p, end: Math.max(end, p.start), ...extra }
}
/** Lô của một tem = phần chung của các pallet cùng đợt: tem `_` là ngày SX + mã hàng + chu kỳ + máy; tem `;` là mã hàng + mã lô bỏ ba số thứ tự. */
export const lotOf = s => { if (s.includes(';')) { const p = s.split(';').map(x => x.trim()); return p[0] + ';' + (p[2] ?? '').replace(/\d{3}(\.\d+)?$/, '') } return s.split('_').slice(0, 4).join('_') }
/**
 * Pallet có từ hai tem khác mã: tem nào là CỦA pallet, tem nào là tem khác còn dính trên đó. Trả mã của pallet, hoặc null khi không đủ căn cứ (không đoán bừa).
 * Căn cứ: hàng ra theo đợt, nên tem của pallet cùng lô với các pallet vừa quấn (`lots`), tem sót thì không. Mã đã qua bàn mà trên pallet còn mã chưa từng qua ⇒ không nhận nó là tem của pallet.
 */
export function mainCode(codes, lots, wasSeen = () => false) {
  if (codes.length < 2) return codes[0]?.text ?? null
  const fit = codes.filter(c => lots.includes(lotOf(c.text)))
  return fit.length === 1 && (!wasSeen(fit[0].text) || codes.every(c => wasSeen(c.text))) ? fit[0].text : null
}
/** Một hình mới. Trả các việc xảy ra: { type: 'open' | 'nocode' | 'close' | 'skip', pass }. */
export function wrapStep(s, { t, thumb }, rules = WRAP_RULES) {
  const out = [], dt = s.last ? Math.min(1000, Math.max(0, t - s.last)) : 0, c = changed(thumb, s.past.findLast(p => t - p.t >= rules.backMs)?.thumb ?? s.past[0]?.thumb), was = s.turning
  s.past = [...s.past.filter(p => t - p.t < rules.backMs * 2), { t, thumb }]
  s.last = t; s.level = c.share; s.moving = c.share >= rules.move; s.cols = c.cols; s.rows = c.rows
  if (s.moving) s.lastMove = t
  // Bàn vừa dừng (ba hình yên liền nhau) ⇒ giữ hình đó: pallet có thể đi ngay, trước khi máy kịp kết luận là hết quay.
  // Bàn chậm dần chứ không dừng khựng ⇒ còn yên thì cập nhật theo; có gì động lại mới thôi (đó là pallet đi, không được nhớ hình sau đó).
  s.calms = s.moving ? 0 : s.calms + 1
  if (s.rest && t - s.rest.t > 5000) s.rest = null
  if (s.moving && s.rest) s.rest.held = true
  if (s.calms >= 3 && !s.rest?.held) s.rest = { t, thumb }
  s.win = [...s.win.filter(w => t - w.t < rules.turnMs), { t, on: c.on, hard: c.share >= rules.turn }]
  const share = s.win.filter(w => w.hard).length / s.win.length, full = t - s.win[0].t > rules.turnMs * 0.8
  s.turning = was ? share >= 0.4 : full && share >= rules.turnShare
  const close = end => { const p = s.pass, done = closePass(s, end, {}, rules); out.push(done ? { type: 'close', pass: done } : { type: 'skip', pass: p }) }

  if (s.turning && !was) {
    const from = s.win.find(w => w.hard).t
    if (s.pass && s.still && from - s.likeAt > 3000) close(s.likeAt)              // quay lại mà không phải từ hình đã nhớ ⇒ pallet khác đã lên bàn
    s.still = s.rest = null; s.off = 0
    // chỗ quay tính lại từ đầu mỗi lần bắt đầu quay ⇒ camera bị xê dịch lúc nào cũng được
    s.heat = new Float32Array(c.on.length); s.looks = s.win.length
    for (const w of s.win) for (let i = 0; i < w.on.length; i++) s.heat[i] += w.on[i] / s.win.length
    if (!s.pass) {
      openAt(s, from, t - from)
      const early = s.wait.filter(h => h.t >= from - 1500 && h.t <= t)                        // tem đọc được từ lúc vừa bắt đầu quay
      early.forEach(h => wrapCode(s, h, rules))
      out.push({ type: 'open', pass: s.pass })
    }
  } else if (s.turning && c.share >= rules.turn) {
    s.looks++
    const k = 1 / Math.min(24, s.looks)
    for (let i = 0; i < c.on.length; i++) s.heat[i] += (c.on[i] - s.heat[i]) * k
  }
  const p = s.pass
  if (!p) return out
  if (s.turning) { if (s.moving) p.spin += dt }
  else {
    const calm = t - s.lastMove >= rules.calmMs
    if (!s.still && s.rest) { s.still = s.rest.thumb; s.likeAt = s.rest.t }
    if (s.still) {
      s.off = changedIn(thumb, s.still, s.heat)
      if (s.off < rules.same) { s.likeAt = t; if (calm) s.still = thumb }          // nhích theo màng chùng xuống, trời tối dần
      else if (calm && t - s.likeAt >= rules.goneMs) close(s.likeAt)
    }
  }
  if (s.pass && !p.alarmed && !p.codes.length && p.spin >= rules.alarmSpinMs) { p.alarmed = true; out.push({ type: 'nocode', pass: p }) }
  return out
}

/** Mức phơi + khuếch đại kế tiếp để chỗ sáng trong chỗ quay (`bright`, 0–255) về ~190. Phơi tới trần trước rồi mới khuếch đại (bớt hạt). Trong khoảng 130–225 thì để yên. */
export function nextExposure({ exposure, gain }, bright, maxMs, maxGain = 10.9) {
  if (exposure <= maxMs * 1000 && bright >= 130 && bright <= 225) return { exposure, gain }
  const light = (exposure / 1000) * gain, k = bright >= 250 ? 0.5 : Math.min(3, Math.max(0.4, 186 / Math.max(3, bright - BLACK)))
  const want = Math.min(maxMs * maxGain, Math.max(0.1, light * k)), ms = Math.min(maxMs, want)
  return { exposure: Math.round(ms * 1000), gain: Math.round(Math.min(maxGain, Math.max(1, want / ms)) * 100) / 100 }
}
/** Mức xám của `q` phần sáng nhất trong vùng (hình thu nhỏ, mức xám của cảm biến). */
export function brightOf(t, region, q = 0.97) {
  const a = new Float32Array(t.w * t.h)
  let n = 0
  for (let y = Math.floor(region[1] * t.h); y < Math.floor(region[3] * t.h); y++) for (let x = Math.floor(region[0] * t.w); x < Math.floor(region[2] * t.w); x++) a[n++] = t.v[y * t.w + x]
  return n ? a.subarray(0, n).sort()[Math.floor((n - 1) * q)] * t.light + BLACK : 0
}
