// Bám tem giữa hai lần đọc: đọc ra mã chỉ được vài hình mỗi giây và chậm ~nửa giây so với hình đang xem, nên khung vẽ thẳng theo lần đọc sẽ nhảy cóc và tụt lại sau.
// Ở đây lấy mảnh hình của tem lúc đọc được, dò nó qua từng hình đã về kể từ lúc đó cho tới hình đang xem, rồi bám tiếp hình sau. Chỉ để VẼ, không dính gì tới sổ.
// Dò trên hình thu còn 1/4 mỗi chiều (đúng hình đang xem): ô tem 3 điểm ảnh gốc mà dò ở cỡ to thì lệch nửa điểm là hết giống; thu nhỏ thì bớt hạt, tính thêm phần lẻ dưới một điểm.
const KEEP_MS = 1500, KEEP_MAX = 30                    // giữ hình đã về để đuổi kịp (đọc một hình mất 0,3–0,8 giây)
const GOOD = 0.6, RENEW = 0.9, FAR = 6 // khớp hình trước · đổi mảnh mẫu khi tem đã xoay khác · đi quá chừng này lần bề rộng tem mà không đọc lại được thì thôi
const COAST_MS = 450, PULL = 0.001                     // màng lóa che tem: đi tiếp theo đà chừng này rồi mới bỏ · vệt lóa đứng yên không kéo được khung ra khỏi hướng đang chạy
const HOLD_MS = 1200                                   // không đọc lại được mã chừng này thì bỏ khung, dù mảnh hình trông vẫn giống (người dùng 30/12: hết bắt được thì khung phải mất)
const REACH = 16, NEAR = 14 // tầm dò khi chưa biết tốc độ / khi đã biết
export const TRACK_SCALE = 4

/** Mảnh hình của tem lúc vừa đọc được, cắt từ hình gốc và thu còn 1/4. Trả null khi ô không giống tem. */
export function tagPatch(full, W, H, corners) {
  const S = TRACK_SCALE, xs = corners.map(c => c[0] * W / S), ys = corners.map(c => c[1] * H / S), pad = 2
  const x = Math.max(0, Math.round(Math.min(...xs) - pad)), y = Math.max(0, Math.round(Math.min(...ys) - pad))
  const w = Math.min(Math.floor(W / S) - x, Math.round(Math.max(...xs) + pad) - x), h = Math.min(Math.floor(H / S) - y, Math.round(Math.max(...ys) + pad) - y)
  if (w < 8 || h < 8 || w > 130 || h > 130) return null
  const v = new Float32Array(w * h)
  for (let j = 0; j < h * S; j++) for (let i = 0, a = (y * S + j) * W + x * S, r = (j / S | 0) * w; i < w * S; i++) v[r + (i / S | 0)] += full[a + i] / (S * S)
  return { x, y, w, h, v: soften(v, w, h) }
}
/** Làm mịn 3×3: ô tem lệch nửa điểm giữa hai hình vẫn còn giống nhau. */
function soften(v, w, h) {
  const a = new Float32Array(w * h), o = new Float32Array(w * h)
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) a[p] = (v[x ? p - 1 : p] + 2 * v[p] + v[x < w - 1 ? p + 1 : p]) / 4
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) o[p] = (a[y ? p - w : p] + 2 * a[p] + a[y < h - 1 ? p + w : p]) / 4
  return o
}
const cut = (f, x, y, w, h) => { const v = new Float32Array(w * h); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) v[j * w + i] = f.px[(y + j) * f.w + x + i]; return { x, y, w, h, v } }

/** Độ giống nhau −1…1 giữa mảnh mẫu và hình tại (x, y), không phụ thuộc sáng tối. */
function likeness(tpl, f, x, y) {
  if (x < 0 || y < 0 || x + tpl.w > f.w || y + tpl.h > f.h) return -1
  let a = 0, b = 0, aa = 0, bb = 0, ab = 0
  const n = tpl.w * tpl.h
  for (let j = 0; j < tpl.h; j++) for (let i = 0, r = j * tpl.w, q = (y + j) * f.w + x; i < tpl.w; i++) { const p = tpl.v[r + i], s = f.px[q + i]; a += p; b += s; aa += p * p; bb += s * s; ab += p * s }
  const va = aa - a * a / n, vb = bb - b * b / n
  return va < n * 0.3 || vb < n * 0.3 ? -1 : (ab - a * b / n) / Math.sqrt(va * vb)      // vùng phẳng lì không so được
}
const peak = (l, m, r) => { const d = l - 2 * m + r; return d < 0 && l > -1 && r > -1 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * d))) : 0 }
/** Chỗ giống mảnh mẫu nhất quanh (x, y); `pull` = điểm trừ theo bình phương khoảng cách tới chỗ đoán trước. */
function search(tpl, f, x, y, reach, pull) {
  let s = -1, v = -1, bx = Math.round(x), by = Math.round(y)
  const cx = bx, cy = by
  for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) { const l = likeness(tpl, f, cx + i, cy + j), p = l - pull * ((cx + i - x) ** 2 + (cy + j - y) ** 2); if (p > s) { s = p; v = l; bx = cx + i; by = cy + j } }
  return { s: v, x: bx, y: by, fx: v < 0 ? 0 : peak(likeness(tpl, f, bx - 1, by), v, likeness(tpl, f, bx + 1, by)), fy: v < 0 ? 0 : peak(likeness(tpl, f, bx, by - 1), v, likeness(tpl, f, bx, by + 1)) }
}

export function createTracker() {
  let past = [], tags = []
  const reads = new Map()                                // lần đọc gần nhất của từng mã
  /** Dời một tem sang hình f. Trả false khi đã mất dấu. (ox, oy) = tem lệch bao nhiêu so với mảnh mẫu đang dùng. */
  function step(k, f) {
    const dt = f.t - k.t, gx = k.x + k.vx * dt, gy = k.y + k.vy * dt, m = search(k.tpl, f, gx - k.ox, gy - k.oy, k.sure ? NEAR : REACH, k.sure ? PULL : 0)
    if (m.s < GOOD) {                                    // không thấy: chưa biết tốc độ thì đứng chờ, biết rồi thì đi theo đà
      if (f.t - k.ok > COAST_MS) return false
      if (k.sure) { k.x = gx; k.y = gy; k.t = f.t; return true }
      return true
    }
    const x = m.x + m.fx + k.ox, y = m.y + m.fy + k.oy
    if (dt > 0) { const e = k.sure ? 0.25 : 1; k.vx += ((x - k.x) / dt - k.vx) * e; k.vy += ((y - k.y) / dt - k.vy) * e; k.sure = true }
    k.ok = f.t; k.x = x; k.y = y; k.t = f.t
    if (Math.hypot(x - k.x0, y - k.y0) > FAR * Math.max(k.tpl.w, k.tpl.h)) return false
    if (m.s < RENEW) { k.tpl = cut(f, m.x, m.y, k.tpl.w, k.tpl.h); k.ox = x - m.x; k.oy = y - m.y }
    return true
  }
  return {
    /** Hình 1/4 mới về. */
    frame(px, w, h, t) {
      const f = { px: soften(px, w, h), w, h, t }
      past.push(f); while (past.length > KEEP_MAX || t - past[0].t > KEEP_MS) past.shift()
      tags = tags.filter(k => t - k.read < HOLD_MS && step(k, f))
    },
    /** Vừa đọc ra `text` ở hình lúc t; corners theo tỉ lệ khung; patch = tagPatch của chính hình đó. */
    code(text, t, corners, patch) {
      const last = past[past.length - 1]
      if (!last || !patch) return
      const old = tags.find(k => k.text === text), was = reads.get(text), dt = was ? t - was.t : 0, mid = corners.reduce((n, c) => [n[0] + c[0] * last.w / 4, n[1] + c[1] * last.h / 4], [0, 0])
      if (dt < 0) return                                 // hình cũ giải xong sau hình mới
      if (old) old.read = t
      const fast = dt >= 250 && dt < 1200 ? [(mid[0] - was.mid[0]) / dt, (mid[1] - was.mid[1]) / dt] : null       // hai lần đọc gần nhau cho biết ngay tốc độ, chắc hơn dò hình
      const v = old?.sure ? (fast ? [(old.vx + fast[0]) / 2, (old.vy + fast[1]) / 2] : [old.vx, old.vy]) : fast ?? [0, 0]
      if (!was || dt >= 250) reads.set(text, { t, mid })
      const k = { text, corners: corners.map(c => [c[0] * last.w - patch.x, c[1] * last.h - patch.y]), tpl: patch, x0: patch.x, y0: patch.y, x: patch.x, y: patch.y, ox: 0, oy: 0, vx: v[0], vy: v[1], t, ok: t, read: t, sure: !!(old?.sure || fast) }
      for (const f of past) if (f.t >= t && !step(k, f)) return                     // không đuổi kịp thì để nguyên khung đang bám
      tags = [...tags.filter(o => o !== old), k]
    },
    /** Khung của các tem trên hình mới nhất: 4 góc theo tỉ lệ khung. */
    marks() { const f = past[past.length - 1]; return f ? tags.map(k => ({ text: k.text, p: k.corners.map(c => [(k.x + c[0]) / f.w, (k.y + c[1]) / f.h]) })) : [] },
    clear() { past = []; tags = []; reads.clear() },
  }
}
