// Khe ngang giữa các lớp thùng — hàm THUẦN. Dùng cho hai việc của trạm máy quấn: biết trên bàn đang có pallet thùng hay không, và đếm số lớp. Ghi chép: docs/plans/WRAP_STATION_PLAN.md.
// Mỗi dải dọc hẹp của hình được gộp thành một cột, cân sáng tại chỗ (đèn xưởng, bóng cần gạt, màng lóa không ăn nhau), rồi tìm khe tối hẹp nằm giữa hai mặt thùng sáng hơn. Khe thùng lặp cách đều; nền xưởng thì không.
// Đo trên hình thật 30/12: có pallet (kể cả đang quay, xoay góc) 6–19 dải trên 19 thấy khe lặp đều · bàn trống 0–2 dải.
export const ROWS = 600                                  // mọi hình đưa về chừng này hàng
const STRIPS = 24, FROM = 0.06, TO = 0.72                // phần khung hay thấy pallet; mép phải bị trụ máy che

/** Cột sáng của từng dải dọc (hình xám đã xoay đứng), đã cân sáng tại chỗ. */
export function columns(px, w, h, strips = STRIPS, from = FROM, to = TO) {
  const out = [], sw = (to - from) * w / strips, step = Math.max(1, Math.round(sw / 16))
  for (let s = 0; s < strips; s++) {
    const x0 = Math.floor(from * w + s * sw), x1 = Math.min(w, Math.floor(x0 + sw)), m = new Float32Array(ROWS)
    for (let r = 0; r < ROWS; r++) {
      const y0 = Math.floor(r * h / ROWS), y1 = Math.max(y0 + 1, Math.floor((r + 1) * h / ROWS))
      let q = 0, n = 0
      for (let y = y0; y < y1; y++) for (let x = x0, i = y * w + x0; x < x1; x += step, i += step) { q += px[i]; n++ }
      m[r] = q / n
    }
    out.push({ x: (x0 + x1) / 2 / w, v: level(m) })
  }
  return out
}
/** Cân sáng dọc theo cột: trừ mức sáng quanh đó, chia độ tương phản quanh đó. */
function level(m, R = 22) {
  const n = m.length, a = new Float64Array(n + 1), b = new Float64Array(n + 1), o = new Float32Array(n)
  for (let i = 0; i < n; i++) { a[i + 1] = a[i] + m[i]; b[i + 1] = b[i] + m[i] * m[i] }
  for (let i = 0; i < n; i++) { const p = Math.max(0, i - R), q = Math.min(n, i + R + 1), k = q - p, u = (a[q] - a[p]) / k; o[i] = (m[i] - u) / Math.max(0.6, Math.sqrt(Math.max(0, (b[q] - b[p]) / k - u * u))) }
  return o
}
/** Mỗi hàng giống khe tới đâu (0–1): tối, hẹp, trên dưới đều sáng hơn. */
export function gaps(v) {
  const n = v.length, s = new Float32Array(n)
  for (let y = 5; y < n - 5; y++) s[y] = Math.min(1.5, Math.max(0, Math.min((v[y - 3] + v[y - 4]) / 2, (v[y + 3] + v[y + 4]) / 2) - Math.min(v[y], (v[y] + v[y + 1]) / 2, (v[y] + v[y - 1]) / 2)))
  const o = new Float32Array(n)
  for (let y = 1; y < n - 1; y++) o[y] = Math.max(s[y], 0.7 * s[y - 1], 0.7 * s[y + 1])
  return o
}
/** Khe lặp đều tới đâu trong khoảng [a, b): { c: 0–1, p: khoảng cách hai khe }. */
export function rhythm(g, a = Math.floor(ROWS * 0.2), b = Math.floor(ROWS * 0.9), lo = 22, hi = 58) {
  let mean = 0, v = 0, c = 0, p = 0
  for (let y = a; y < b; y++) mean += g[y] / (b - a)
  for (let y = a; y < b; y++) v += (g[y] - mean) ** 2
  if (v < 1e-3) return { c: 0, p: 0 }
  for (let k = lo; k <= hi; k++) { let u = 0; for (let y = a; y < b - k; y++) u += (g[y] - mean) * (g[y + k] - mean); const r = u / v * (b - a) / (b - a - k); if (r > c) { c = r; p = k } }
  return { c, p }
}
/** Phần khung thấy khe thùng lặp đều (0–1). */
export function boxShare(px, w, h, min = 0.35) {
  const cols = columns(px, w, h)
  return cols.filter(k => rhythm(gaps(k.v)).c >= min).length / cols.length
}
