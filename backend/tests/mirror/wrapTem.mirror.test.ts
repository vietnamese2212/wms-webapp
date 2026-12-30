// MIRROR đọc một lượt quấn: máy chủ (module Automation) ⇄ màn thử ở máy cắm camera. Lệch nhau thì hai màn nói hai kết quả cho cùng một pallet.
import { describe, it, expect } from 'vitest'
import { wrapResultOf, wrapTemsOf } from '../../src/utils/wrapTem'
import { wrapResult, wrapTems } from '../../../frontend/src/utils/wrapCam'
import { wrapPassTem } from '../../../frontend/src/utils/automationWrap'
import { rng, N, SEED } from '../helpers/rng'

const T1 = '291226_510000281_74_R_35_B', T2 = '291226_510000281_74_U_30_B', T3 = '191226_510000488_5_P_109_D', BAD = 'https://mal.vn/x'
const code = (text: string, reads = 1) => ({ text, reads, first: 0, last: 0 })

describe(`lượt quấn BE ⇄ FE (seed ${SEED})`, () => {
  it('cùng kết quả, cùng vai trò của từng tem', () => {
    const r = rng()
    for (let i = 0; i < N; i++) {
      const texts = [T1, T2, T3, BAD].filter(() => r.bool()), main = texts.length && r.bool() ? texts[r.int(0, texts.length - 1)] : undefined
      const again = texts.length && r.bool() ? { [texts[0]]: Date.UTC(2026, 11, 30) } : undefined, p = { codes: texts.map(t => code(t)), main, again }
      expect(wrapResultOf(p)).toBe(wrapResult(p))
      expect(wrapTemsOf(p).map(t => [t.t, t.r])).toEqual(wrapTems(p).map(t => [t.text, t.role]))
    }
  })
  it('tách tem thành mã, NSX, chu kỳ, máy, số pallet', () => {
    expect(wrapTemsOf({ codes: [code(T1, 23)] })).toEqual([{ t: T1, r: 'own', v: true, n: 23, mat: '510000281', nsx: '2026-12-29', cyc: '74', mc: 'R', seq: '35', no: 35, nm: 'B' }])
    expect(wrapTemsOf({ codes: [code(BAD)] })).toEqual([{ t: BAD, r: 'own', v: false, n: 1 }])                 // sai mẫu: giữ nguyên văn, không bịa phần tách
  })
  it('chưa rõ tem nào đúng thì chỉ hiện phần mọi tem đều giống nhau', () => {
    const at = (a: string[], main?: string) => wrapPassTem(wrapTemsOf({ codes: a.map(t => code(t)), main }))
    expect(at([T1, T2]).shared).toEqual({ mat: '510000281', nsx: '2026-12-29', cyc: '74', nm: 'B' })
    expect(at([T1, T3]).shared).toEqual({}); expect(at([T1, BAD]).shared).toEqual({}); expect(at([]).shared).toEqual({})
    const known = at([T1, T3], T3)
    expect(known.own?.t).toBe(T3); expect(known.shared.cyc).toBe('5'); expect(known.rest.map(c => c.t)).toEqual([T1])
  })
})
