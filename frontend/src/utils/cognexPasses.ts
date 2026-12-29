// Khung "Đo tốc độ" của Cognex (Quét loạt): gom các lần đầu đọc tự giải thành từng LƯỢT TEM ĐI QUA.
// Cùng một mã đọc lại cách lần trước ≤ PASS_GAP_MS ⇒ vẫn là lượt đó; vắng lâu hơn ⇒ lượt mới (tem quay lại lần nữa).
// Số lần đọc trong một lượt là thước đo khả năng: 1 lần = vừa đủ bắt (chạy nhanh hơn là trượt), ≥ 3 = còn dư.
import { scanKey } from './qr'

export const PASS_GAP_MS = 700
/** Số lượt giữ trên màn trong một phiên quét. */
export const PASS_KEEP = 500

export interface CognexPass {
  key: string; text: string; first: number; last: number; reads: number
  /** Số hình giải mỗi giây lúc tem đi qua (0 = chưa biết). */
  rate?: number
  /** Chỉ khi cầu nối gửi 4 góc mã — đơn vị là bề ngang khung: cỡ tem trung bình · quãng tâm tem đã đi · tâm ở lần đọc cuối. */
  size?: number; path?: number; at?: [number, number]
}
interface PassHit { text: string; t: number; p?: [number, number][] }
interface PassCtx { rate?: number; /** cao / ngang của khung hình */ aspect?: number }
/** Tâm + cỡ (cạnh trung bình) của mã, theo bề ngang khung. */
function place(p: [number, number][] | undefined, aspect: number): { at: [number, number]; size: number } | null {
  if (!p || p.length < 4) return null
  const q = p.map(([x, y]) => [x, y * aspect]), side = (a: number, b: number) => Math.hypot(q[a][0] - q[b][0], q[a][1] - q[b][1])
  return { at: [q.reduce((s, c) => s + c[0], 0) / q.length, q.reduce((s, c) => s + c[1], 0) / q.length], size: (side(0, 1) + side(1, 2) + side(2, 3) + side(3, 0)) / 4 }
}

/** Thêm các lần đọc (có giờ) vào danh sách lượt; trả danh sách mới, lượt mới nhất ở cuối, giữ tối đa `keep` lượt. */
export function addHits(passes: CognexPass[], hits: PassHit[], gap = PASS_GAP_MS, keep = PASS_KEEP, { rate, aspect = 1 }: PassCtx = {}): CognexPass[] {
  const out = passes.slice()
  for (const h of [...hits].sort((a, b) => a.t - b.t)) {
    const key = scanKey(h.text), pos = place(h.p, aspect)
    let open: CognexPass | undefined
    for (let i = out.length - 1; i >= 0; i--) if (out[i].key === key) { open = out[i]; break }
    if (open && h.t - open.last <= gap && h.t >= open.first) {
      const i = out.indexOf(open)
      const next: CognexPass = { ...open, last: Math.max(open.last, h.t), reads: open.reads + 1, rate: rate || open.rate }
      if (pos && open.at && open.size != null && open.path != null) {
        next.size = (open.size * open.reads + pos.size) / next.reads
        // nhiều luồng giải trả về lệch thứ tự: hình cũ hơn không tính vào quãng đường (đi tới rồi lùi lại là quãng ảo)
        if (h.t > open.last) { next.path = open.path + Math.hypot(pos.at[0] - open.at[0], pos.at[1] - open.at[1]); next.at = pos.at }
      }
      out[i] = next
    } else out.push({ key, text: h.text, first: h.t, last: h.t, reads: 1, rate, ...(pos ? { size: pos.size, path: 0, at: pos.at } : {}) })
  }
  return out.length > keep ? out.slice(-keep) : out
}

/** Tốc độ tem ước tính (km/h): khung rộng `fieldM` (LINKED_CAMS[…].fieldM) chia cho thời gian tem nằm trong khung.
 *  Thời gian trong khung ≈ từ lần đọc đầu tới lần cuối + một nhịp chụp (tem đã vào trước lần đọc đầu và còn sau lần cuối).
 *  Chỉ là ước tính: chưa biết tem chạy ngang hay dọc khung, nên null khi chưa rõ nhịp chụp. */
export function estimateKmh(p: CognexPass, shotsPerSec: number, fieldM: number): number | null {
  if (!(shotsPerSec > 0)) return null
  const dwellS = (p.last - p.first) / 1000 + 1 / shotsPerSec
  return Math.round((fieldM / dwellS) * 3.6 * 10) / 10
}

/** Tốc độ một lượt (km/h). Có vị trí tem trong hình ⇒ quãng tem thật sự đi / thời gian (tem giơ yên ra ~0); một lần đọc thì chưa có quãng, trả null.
 *  Không có vị trí (Cognex) ⇒ ước theo thời gian nằm trong khung. */
export function passKmh(p: CognexPass, fieldM: number): number | null {
  if (p.path == null) return estimateKmh(p, p.rate ?? 0, fieldM)
  if (p.last <= p.first) return null
  return Math.round(((p.path * fieldM * 1000) / (p.last - p.first)) * 3.6 * 10) / 10
}
/** Phần trăm hình đọc được trong lúc tem ở trong khung (từ lần đọc đầu tới lần cuối). Dưới 3 hình thì chưa nói được gì. */
export function passReadPct(p: CognexPass): number | null {
  const shots = p.rate ? ((p.last - p.first) / 1000) * p.rate + 1 : 0
  return shots < 3 ? null : Math.min(100, Math.round((p.reads / shots) * 100))
}

/** Lần chụp mỗi giây của đầu đọc, từ các mốc (giờ, tổng số lần chụp) trong vài giây gần nhất. */
export function shotRate(samples: { now: number; shots: number }[], windowMs = 3000): number {
  if (samples.length < 2) return 0
  const last = samples[samples.length - 1]
  const first = samples.find(s => last.now - s.now <= windowMs && s.now < last.now) ?? samples[samples.length - 2]
  const dt = last.now - first.now, dn = last.shots - first.shots
  return dt > 0 && dn >= 0 ? Math.round((dn * 10000) / dt) / 10 : 0
}
