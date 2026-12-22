import { describe, it, expect } from 'vitest'
import { stripShares } from '../../src/utils/tmsScope'
import { transferUndoable, type TankMove } from '../../src/utils/tankRoute'
import { pctDateShown } from '../../src/utils/shelfLife'

// Luật user chốt 22/12 + lỗi nhỏ tìm ra khi đóng vai vận hành.
describe('nhà xe không thấy tỷ trọng giữa các nhà xe', () => {
  const src = { summary: { trips: 3, shares: [{ code: 'A', pct: 60 }] }, params: { share_targets: [{ share_pct: 40 }], share_base: { x: 1 } }, carriers: [{ id: 'a', target_pct: 40, alloc: 'WARD', total: 5 }], reasons: ['Đúng tỷ trọng 40%', 'Gần nhất'] }
  it('gỡ mọi trường tỷ trọng, giữ phần còn lại', () => {
    expect(stripShares(src)).toEqual({ summary: { trips: 3, shares: [] }, params: { share_targets: [], share_base: null }, carriers: [{ id: 'a', target_pct: null, alloc: null, total: 5 }], reasons: ['Gần nhất'] })
  })
  it('không sửa đối tượng gốc', () => expect(src.summary.shares).toHaveLength(1))
})

describe('nút Hủy chuyển chỉ hiện khi còn huỷ được', () => {
  const mv = (kind: string, tank_id: string, at: string, batch_id = 'B1') => ({ batch_id, tank_id, ref_tank_id: null, kind, qty: 1, machine_code: null, off_route: null, created_at: at }) as TankMove
  const base = [mv('FILL', 'T1', '01'), mv('TRANSFER_OUT', 'T1', '02'), mv('TRANSFER_IN', 'T2', '02')]
  it('vừa chuyển xong ⇒ còn', () => expect(transferUndoable(base, 'T2')).toBe(true))
  it('bồn đích đã rút ⇒ hết', () => expect(transferUndoable([...base, mv('DRAW', 'T2', '03')], 'T2')).toBe(false))
  it('mẻ có thao tác ở bồn khác ⇒ hết', () => expect(transferUndoable([...base, mv('FILL', 'T1', '03')], 'T2')).toBe(false))
  it('mẻ khác ở bồn khác không ảnh hưởng', () => expect(transferUndoable([...base, mv('FILL', 'T9', '03', 'B9')], 'T2')).toBe(true))
  it('chưa từng nhận chuyển ⇒ không', () => expect(transferUndoable(base, 'T1')).toBe(false))
})

describe('%Date hiển thị làm tròn xuống', () => {
  it('69,9% không hiện thành 70%', () => { expect(pctDateShown(69.9)).toBe(69); expect(pctDateShown(null)).toBeNull(); expect(pctDateShown(0)).toBe(0) })
})
