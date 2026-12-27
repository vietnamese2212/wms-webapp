// Chia pallet của lô Nhập upload (27/12). Bất biến: tổng các pallet ĐÚNG BẰNG số của dòng, không pallet nào ≤ 0.
import { describe, it, expect } from 'vitest'
import { splitEven, splitFull, splitStep, sumQty, sameQty } from '../../src/utils/palletSplit'
import { rng, N, SEED } from '../helpers/rng'

describe('chia đầy theo quy cách', () => {
  it('pallet cuối giữ phần lẻ', () => {
    expect(splitFull(2780, 1200)).toEqual([1200, 1200, 380])
    expect(splitFull(2400, 1200)).toEqual([1200, 1200])
    expect(splitFull(90, 1200)).toEqual([90])
    expect(splitFull(12.345, 5)).toEqual([5, 5, 2.345])
  })
  it('chưa khai quy cách ⇒ không tự đoán', () => { expect(splitFull(100, 0)).toEqual([]) })
})
describe('chia đều khi sửa số pallet', () => {
  it('chênh nhau tối đa một bước, phần lẻ dồn pallet cuối', () => {
    expect(splitEven(10120, 7)).toEqual([1446, 1446, 1446, 1446, 1446, 1445, 1445])
    expect(splitEven(105, 2, 10)).toEqual([50, 55])
    expect(splitEven(3, 5)).toBeNull()
    expect(splitEven(3.5, 1)).toEqual([3.5])
  })
  it('mã có thùng / bao chia theo thùng / bao nguyên', () => {
    expect(splitStep(1000, { base_unit: 'EA', entry_unit: 'CAR', units_per_carton: 12 })).toBe(12)
    expect(splitStep(1000, { base_unit: 'KG' })).toBe(1)
    expect(splitStep(10.5, { base_unit: 'KG' })).toBe(0.001)
  })
})
it(`tổng luôn khớp, không pallet rỗng (seed ${SEED})`, () => {
  const r = rng()
  for (let i = 0; i < N; i++) {
    const total = Number(r.str('123456789', 1, 5)) / (i % 3 === 0 ? 1000 : 1), n = 1 + (i % 40), per = Number(r.str('123456789', 1, 4))
    for (const a of [splitFull(total, per), splitEven(total, n, splitStep(total, null))]) {
      if (!a) continue
      expect(sameQty(sumQty(a), total), `${total}`).toBe(true)
      expect(a.every(q => q > 0), `${total}/${n}/${per}`).toBe(true)
    }
    const e = splitEven(total, n, splitStep(total, null)); if (e) expect(e).toHaveLength(n)
  }
})
