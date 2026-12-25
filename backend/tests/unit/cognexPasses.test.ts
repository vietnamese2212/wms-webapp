// Khung "Đo tốc độ" Cognex (frontend/src/utils/cognexPasses.ts): gom lần đọc thành lượt tem đi qua, ước tính tốc độ, lần chụp / giây.
import { describe, it, expect } from 'vitest'
import { addHits, estimateKmh, shotRate } from '../../../frontend/src/utils/cognexPasses'

const A = 'TEST-MAT-001;QA;LOT001;01/12/2026;01/12/2027'
const B = 'TEST-MAT-002;QA;LOT002;01/12/2026;01/12/2027'

describe('addHits', () => {
  it('các lần đọc sát nhau của một tem là một lượt, vắng lâu là lượt mới', () => {
    let p = addHits([], [{ text: A, t: 1000 }, { text: A, t: 1077 }, { text: A, t: 1154 }])
    expect(p).toHaveLength(1); expect(p[0]).toMatchObject({ reads: 3, first: 1000, last: 1154 })
    p = addHits(p, [{ text: A, t: 3000 }])   // tem quay lại lần nữa
    expect(p).toHaveLength(2); expect(p[1].reads).toBe(1)
  })
  it('hai tem cùng lúc tách hai lượt; lô đến không theo thứ tự vẫn gom đúng', () => {
    const p = addHits([], [{ text: B, t: 1100 }, { text: A, t: 1000 }, { text: A, t: 1050 }, { text: B, t: 1150 }])
    expect(p.map(x => [x.text, x.reads])).toEqual([[A, 2], [B, 2]])
  })
  it('mã vạch đọc ra 12 số (UPC-A) rồi 13 số (EAN-13) là một lượt — cùng khoá với danh sách Quét loạt', () => {
    const p = addHits([], [{ text: '036000291452', t: 1000 }, { text: '0036000291452', t: 1050 }])
    expect(p).toHaveLength(1)
  })
  it('giữ tối đa số lượt cho phép', () => {
    const p = addHits([], Array.from({ length: 10 }, (_, i) => ({ text: A, t: i * 5000 })), 700, 4)
    expect(p).toHaveLength(4); expect(p[3].first).toBe(45000)
  })
})

describe('estimateKmh', () => {
  it('tem đọc 3 lần ở 13 lần chụp/s trong khung 41 cm', () => {
    // nằm trong khung ≈ 0,154 s + 1/13 s = 0,231 s ⇒ 0,41 m / 0,231 s = 1,78 m/s ≈ 6,4 km/h
    expect(estimateKmh({ key: 'a', text: A, first: 0, last: 154, reads: 3 }, 13, 0.41)).toBeCloseTo(6.4, 1)
  })
  it('chưa biết nhịp chụp thì không ước tính', () => {
    expect(estimateKmh({ key: 'a', text: A, first: 0, last: 0, reads: 1 }, 0, 0.41)).toBeNull()
  })
})

describe('shotRate', () => {
  it('tính lần chụp / giây trên vài giây gần nhất', () => {
    expect(shotRate([{ now: 0, shots: 0 }, { now: 1000, shots: 13 }, { now: 2000, shots: 26 }])).toBe(13)
    expect(shotRate([{ now: 0, shots: 0 }])).toBe(0)
  })
})
