// Khung "Đo tốc độ" của Cognex (Quét loạt): gom các lần đầu đọc tự giải thành từng LƯỢT TEM ĐI QUA.
// Cùng một mã đọc lại cách lần trước ≤ PASS_GAP_MS ⇒ vẫn là lượt đó; vắng lâu hơn ⇒ lượt mới (tem quay lại lần nữa).
// Số lần đọc trong một lượt là thước đo khả năng: 1 lần = vừa đủ bắt (chạy nhanh hơn là trượt), ≥ 3 = còn dư.
import { scanKey } from './qr'

export const PASS_GAP_MS = 700
/** Bề ngang khung nhìn ở chỗ tem chạy qua: ống 25 mm cách 1,5 m ⇒ 41 × 33 cm (đo 20/12). Dùng ước tính tốc độ. */
export const FIELD_M = 0.41

export interface CognexPass { key: string; text: string; first: number; last: number; reads: number }

/** Thêm các lần đọc (có giờ) vào danh sách lượt; trả danh sách mới, lượt mới nhất ở cuối, giữ tối đa `keep` lượt. */
export function addHits(passes: CognexPass[], hits: { text: string; t: number }[], gap = PASS_GAP_MS, keep = 200): CognexPass[] {
  const out = passes.slice()
  for (const h of [...hits].sort((a, b) => a.t - b.t)) {
    const key = scanKey(h.text)
    let open: CognexPass | undefined
    for (let i = out.length - 1; i >= 0; i--) if (out[i].key === key) { open = out[i]; break }
    if (open && h.t - open.last <= gap && h.t >= open.first) {
      const i = out.indexOf(open)
      out[i] = { ...open, last: Math.max(open.last, h.t), reads: open.reads + 1 }
    } else out.push({ key, text: h.text, first: h.t, last: h.t, reads: 1 })
  }
  return out.length > keep ? out.slice(-keep) : out
}

/** Tốc độ tem ước tính (km/h): khung rộng `fieldM` chia cho thời gian tem nằm trong khung.
 *  Thời gian trong khung ≈ từ lần đọc đầu tới lần cuối + một nhịp chụp (tem đã vào trước lần đọc đầu và còn sau lần cuối).
 *  Chỉ là ước tính: chưa biết tem chạy ngang hay dọc khung, nên null khi chưa rõ nhịp chụp. */
export function estimateKmh(p: CognexPass, shotsPerSec: number, fieldM = FIELD_M): number | null {
  if (!(shotsPerSec > 0)) return null
  const dwellS = (p.last - p.first) / 1000 + 1 / shotsPerSec
  return Math.round((fieldM / dwellS) * 3.6 * 10) / 10
}

/** Lần chụp mỗi giây của đầu đọc, từ các mốc (giờ, tổng số lần chụp) trong vài giây gần nhất. */
export function shotRate(samples: { now: number; shots: number }[], windowMs = 3000): number {
  if (samples.length < 2) return 0
  const last = samples[samples.length - 1]
  const first = samples.find(s => last.now - s.now <= windowMs && s.now < last.now) ?? samples[samples.length - 2]
  const dt = last.now - first.now, dn = last.shots - first.shots
  return dt > 0 && dn >= 0 ? Math.round((dn * 10000) / dt) / 10 : 0
}
