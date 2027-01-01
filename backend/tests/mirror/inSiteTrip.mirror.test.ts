// MIRROR cặp kho trong khuôn viên: BE `services/transferDest.isInSitePair` (xuất: miễn biển số · nhận: miễn booking) ⇄ FE `utils/inSiteTrip` (ẩn / hiện ô).
// C230: cửa NHẬN từng chép tay luật này, chỉ một chiều cha → phụ ⇒ kho chính không nhận được hàng chế biến trả về.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { isInSitePair as be } from '../../src/services/transferDest'
import { isInSitePair as fe } from '../../../frontend/src/utils/inSiteTrip'

const P = { id: 'P', parent_warehouse_id: null }, K1 = { id: 'K1', parent_warehouse_id: 'P' }, K2 = { id: 'K2', parent_warehouse_id: 'P' }, X = { id: 'X' }
const ALL = [P, K1, K2, X, null, undefined]

describe('isInSitePair BE ⇄ FE', () => {
  it('cha ↔ phụ đúng cả hai chiều; hai kho phụ cùng cha, kho lạ, cùng một kho, thiếu kho ⇒ không', () => {
    for (const f of [be, fe]) {
      expect([f(P, K1), f(K1, P)]).toEqual([true, true])
      expect([f(K1, K2), f(P, X), f(X, K1), f(P, P), f(null, P), f(K1, undefined)]).toEqual([false, false, false, false, false, false])
    }
  })
  it('hai bản ra cùng kết quả với mọi cặp', () => { for (const a of ALL) for (const b of ALL) expect(fe(a, b)).toBe(be(a, b)) })
  it('cửa nhận chuyển kho hỏi hàm chung, không so parent_warehouse_id tại chỗ', () => {
    const s = readFileSync(join(__dirname, '../../src/controllers/tms/orderController.ts'), 'utf8')
    const body = s.slice(s.indexOf('export async function confirmTransferReceipt'), s.indexOf('CHỐT NHẬN NGUYÊN TỬ'))
    expect(body).toContain('isInSitePair(')
    expect(body).not.toMatch(/parent_warehouse_id\s*===/)
  })
})
