// Xử lý ảnh xám trước khi giải mã, cho hình PHƠI NGẮN (tem chạy nhanh): khử hạt 3×3 rồi kéo sáng theo từng vùng 64×64.
// Vì sao (đo + mô phỏng 25/12 với nhiễu thật của STC-MBS500U3V, tem 4,1 px/ô, ánh sáng trong phòng): phơi 1 ms thì giấy trắng chỉ cao hơn nền
// ~6 mức xám; zxing coi ô 8×8 chênh ≤ 24 mức là phẳng nên không thấy mã (0%). Khử hạt + kéo sáng: 5 km/h 97%, 10 km/h 90% mỗi hình.
// Kéo theo vùng chứ không theo cả khung: một vệt sáng (đèn, tường) ở chỗ khác không dìm tem đang tối.
const TILE = 64, BLACK = 4, WHITE = 235, MAX_GAIN = 5   // dò 3–12: 5 tốt nhất khi thiếu sáng (cao hơn thì hạt nhiễu cũng thành ô đen trắng)

/** Thu ảnh xám còn một nửa mỗi chiều (gộp 2×2) — hình để xem trên màn: nhẹ 4 lần, bớt hạt. */
export function halve(src, w, h) {
  const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    const o = y * W, a = 2 * y * w, b = a + w
    for (let x = 0; x < W; x++) { const i = 2 * x; out[o + x] = (src[a + i] + src[a + i + 1] + src[b + i] + src[b + i + 1] + 2) >> 2 }
  }
  return out
}

/** @param {Uint8Array} src ảnh xám w×h; trả ảnh mới cùng cỡ. */
export function enhance(src, w, h, maxGain = MAX_GAIN) {
  const tmp = new Uint16Array(w * h), fine = new Uint16Array(w * h), out = new Uint8ClampedArray(w * h)
  for (let y = 0; y < h; y++) {                                   // 1-2-1 theo hàng (giá trị ×4)
    const r = y * w
    tmp[r] = src[r] * 4; tmp[r + w - 1] = src[r + w - 1] * 4
    for (let p = r + 1, e = r + w - 1; p < e; p++) tmp[p] = src[p - 1] + 2 * src[p] + src[p + 1]
  }
  const tw = Math.ceil(w / TILE), th = Math.ceil(h / TILE), peak = new Uint16Array(tw * th), near = new Float32Array(tw * th)
  for (let y = 0; y < h; y++) {                                   // 1-2-1 theo cột (giá trị ×16: làm tròn sớm là mất nét tem tối) + mức sáng nhất từng vùng
    const r = y * w, up = y ? r - w : r, dn = y < h - 1 ? r + w : r, ty = (y / TILE | 0) * tw
    for (let x = 0; x < w; x++) {
      const v = tmp[up + x] + 2 * tmp[r + x] + tmp[dn + x]
      fine[r + x] = v
      const t = ty + (x >> 6); if (v > peak[t]) peak[t] = v
    }
  }
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {     // lấy cả vùng kề: tem nằm vắt qua mép vùng không bị chia hai mức sáng quá khác
    let m = 0
    for (let j = Math.max(0, y - 1); j <= Math.min(th - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(tw - 1, x + 1); i++) m = Math.max(m, peak[j * tw + i])
    near[y * tw + x] = Math.min(maxGain, Math.max(1, (WHITE - BLACK) / Math.max(1, m / 16 - BLACK))) / 16
  }
  for (let y = 0; y < h; y++) {
    const r = y * w, ty = (y / TILE | 0) * tw
    for (let x = 0; x < w; x++) out[r + x] = (fine[r + x] - BLACK * 16) * near[ty + (x >> 6)]
  }
  return out
}

const cubic = t => { t = Math.abs(t); return t < 1 ? 1.5 * t ** 3 - 2.5 * t * t + 1 : t < 2 ? -0.5 * t ** 3 + 2.5 * t * t - 4 * t + 2 : 0 }
const TAPS = [0.75, 0.25].map(f => [-1, 0, 1, 2].map(j => cubic(f - j)))       // điểm chẵn nằm ở 3/4, điểm lẻ ở 1/4 giữa hai điểm gốc
/** Cắt ô (x, y, W, H) quanh một tem, làm mịn hạt (`soft`), phóng gấp đôi và kéo sáng riêng cho ô đó. */
export function zoomTag(src, w, x, y, W, H, soft) {
  let c = new Float32Array(W * H)
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) c[j * W + i] = src[(y + j) * w + x + i]
  if (soft) {
    const a = new Float32Array(W * H), b = new Float32Array(W * H), S = 0.21, M = 0.58
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const p = j * W + i; a[p] = c[p] * M + S * (c[i ? p - 1 : p] + c[i < W - 1 ? p + 1 : p]) }
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const p = j * W + i; b[p] = a[p] * M + S * (a[j ? p - W : p] + a[j < H - 1 ? p + W : p]) }
    c = b
  }
  const sorted = Float32Array.from(c).sort(), lo = sorted[Math.floor(sorted.length * 0.02)], k = 255 / Math.max(4, sorted[Math.floor(sorted.length * 0.9)] - lo)
  const W2 = W * 2, H2 = H * 2, a = new Float32Array(W2 * H), out = new Uint8ClampedArray(W2 * H2), at = v => [Math.floor((v + 0.5) / 2 - 0.5), TAPS[v & 1]]
  for (let i = 0; i < W2; i++) { const [m, t] = at(i), n = [0, 1, 2, 3].map(q => Math.min(W - 1, Math.max(0, m - 1 + q))); for (let j = 0; j < H; j++) { const r = j * W; a[j * W2 + i] = t[0] * c[r + n[0]] + t[1] * c[r + n[1]] + t[2] * c[r + n[2]] + t[3] * c[r + n[3]] } }
  for (let j = 0; j < H2; j++) { const [m, t] = at(j), n = [0, 1, 2, 3].map(q => Math.min(H - 1, Math.max(0, m - 1 + q)) * W2); for (let i = 0; i < W2; i++) out[j * W2 + i] = (t[0] * a[n[0] + i] + t[1] * a[n[1] + i] + t[2] * a[n[2] + i] + t[3] * a[n[3] + i] - lo) * k }
  return { px: out, w: W2, h: H2 }
}
