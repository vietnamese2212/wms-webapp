// MIRROR chuỗi tem V1: BE `utils/palletLabelCode` (lô Nhập upload tự cấp tem) ⇄ FE `utils/palletLabelCode` (trang In tem pallet).
// Lệch = hai tem của cùng một pallet khác chuỗi ⇒ quét không khớp hoặc hai pallet trùng số.
import { describe, it, expect } from 'vitest'
import * as BE from '../../src/utils/palletLabelCode'
import * as FE from '../../../frontend/src/utils/palletLabelCode'
import { parseInboundQR } from '../../src/utils/qrParser'
import { rng, N, SEED } from '../helpers/rng'

const CH = 'ABCDEFGHKLMN0123456789_; .-'
describe(`tem V1 BE ⇄ FE (seed ${SEED})`, () => {
  it('clean · toDdmmyy · buildQR ra cùng chuỗi; tiền tố là phần đứng trước STT', () => {
    const r = rng()
    for (let i = 0; i < N; i++) {
      const iso = `20${String(20 + (i % 10))}-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`
      const p = { iso, code: r.str(CH, 1, 12), cycle: r.str(CH, 1, 5), machine: r.str(CH, 1, 10), nmsx: r.str(CH, 1, 2), seq: String(1 + (i % 999)) }
      expect(BE.clean(p.code)).toBe(FE.clean(p.code))
      expect(BE.toDdmmyy(iso)).toBe(FE.toDdmmyy(iso))
      const be = BE.buildQR(p)
      expect(be).toBe(FE.buildQR({ ...p, ddmmyy: FE.toDdmmyy(iso) }))
      expect(be.startsWith(BE.temPrefix(p))).toBe(true)
    }
  })
  it('app bóc lại đúng từng đoạn của tem hàng NCC', () => {
    const qr = BE.buildQR({ iso: '2026-12-07', code: '210000343', cycle: '04', machine: '10009402', seq: '12', nmsx: 'B' })
    expect(qr).toBe('071226_210000343_04_10009402_12_B')
    const p = parseInboundQR(qr)
    expect(p).toMatchObject({ material_code: '210000343', cycle: '04', machine_code: '10009402' })
    expect(Number(p!.pallet_sequence)).toBe(12)
  })
})
