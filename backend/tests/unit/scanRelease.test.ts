// Gỡ dòng quét xuất (10/12, rà Gemini ST-11): mô phỏng sổ InventoryEntry qua cả vòng soạn → xác nhận → gỡ.
import { describe, it, expect } from 'vitest'
import { scanReleaseDelta } from '../../src/utils/scanRelease'

type Inv = { rem: number; res: number }
const apply = (i: Inv, dRem: number, dRes: number): Inv => ({ rem: Math.max(0, i.rem + dRem), res: Math.max(0, i.res + dRes) })

describe('scanReleaseDelta', () => {
  it('chuyến A nhặt lẻ 10 + xác nhận, chuyến B giữ 20; gỡ dòng của A ⇒ phần giữ của B còn nguyên', () => {
    let inv: Inv = { rem: 100, res: 0 }
    inv = apply(inv, 0, 10)          // A soạn
    inv = apply(inv, -10, -10)       // A xác nhận
    inv = apply(inv, 0, 20)          // B soạn
    const d = scanReleaseDelta({ cartons_scanned: 10, is_loose_picking: true, loose_confirmed: true })
    inv = apply(inv, d.remaining, d.reserved)
    expect(inv).toEqual({ rem: 100, res: 20 })
  })
  it('nhặt lẻ chưa xác nhận ⇒ chỉ nhả giữ chỗ', () => {
    expect(scanReleaseDelta({ cartons_scanned: '7', is_loose_picking: true, loose_confirmed: false })).toEqual({ remaining: 0, reserved: -7 })
  })
  it('quét thường ⇒ hoàn remaining', () => {
    expect(scanReleaseDelta({ cartons_scanned: 5, is_loose_picking: false, loose_confirmed: null })).toEqual({ remaining: 5, reserved: 0 })
  })
})
