// CHIA SỐ LƯỢNG THÀNH PALLET (27/12, Nhập upload) — hàm thuần, số theo ĐƠN VỊ GỐC. Bất biến: tổng các pallet = đúng số lượng của dòng,
// không pallet nào ≤ 0 (tests/unit/palletSplit.test.ts). Tính trên phần nghìn (số nguyên) để hàng cân (12,345 kg) không lệch số lẻ nhị phân.
import { hasEntry, packOf, type MatUnits } from './qtyUnits'

const K = 1000
const toK = (n: number) => Math.round(n * K)
const fromK = (n: number) => n / K

/** Một lô tối đa bấy nhiêu tem — nhập kho cả lô chạy trong một giao dịch, gõ nhầm "số / pallet = 1" không sinh ra hàng nghìn tem. */
export const UPLOAD_MAX_PALLETS = 500

/** Chia ĐẦY theo quy cách, phần lẻ nằm ở pallet cuối: 2.780 / 1.200 ⇒ 1.200 + 1.200 + 380. */
export function splitFull(total: number, per: number): number[] {
  const t = toK(total), p = toK(per)
  if (!(t > 0) || !(p > 0)) return []
  const out = Array.from({ length: Math.floor(t / p) }, () => fromK(p))
  if (t % p > 0) out.push(fromK(t % p))
  return out
}

/** Bước chia đều: mã có thùng / bao thì chia theo thùng / bao nguyên; đơn vị đếm chia theo 1; hàng cân lẻ chia tới phần nghìn. */
export function splitStep(total: number, m?: MatUnits | null): number {
  const unit = hasEntry(m) ? Number(m!.units_per_carton) : packOf(m)?.size
  if (unit && unit > 0) return unit
  return Number.isInteger(total) ? 1 : 1 / K
}

/** Chia ĐỀU ra đúng `n` pallet: 10.120 ra 7 ⇒ 5 pallet 1.446 + 2 pallet 1.445. Phần lẻ dưới một bước dồn vào pallet cuối.
 *  null = không chia được (nhiều pallet hơn số bước). */
export function splitEven(total: number, n: number, step = 1): number[] | null {
  const t = toK(total), s = Math.max(1, toK(step))
  if (!(t > 0) || !Number.isInteger(n) || n < 1) return null
  const steps = Math.floor(t / s), rest = t - steps * s
  if (steps < n) return n === 1 ? [fromK(t)] : null
  const base = Math.floor(steps / n), more = steps % n
  const out = Array.from({ length: n }, (_, i) => (base + (i < more ? 1 : 0)) * s)
  out[n - 1] += rest
  return out.map(fromK)
}

export const sumQty = (a: readonly number[]): number => fromK(a.reduce((s, x) => s + toK(x), 0))
export const sameQty = (a: number, b: number): boolean => toK(a) === toK(b)
