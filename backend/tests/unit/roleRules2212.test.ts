import { describe, it, expect } from 'vitest'
import { stripRivalFreight, stripShares, stripTripFreight, RIVAL_FREIGHT_TEXT } from '../../src/utils/tmsScope'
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

describe('nhà xe không thấy giá cước của nhà xe khác', () => {
  const own = { id: 'A', names: ['VTA', 'Vận tải A'] }
  const trip = (co: string | null) => ({ transport_company_id: co, freight_estimated: 500, detail: { carrier_reasons: ['Cước thấp nhất'], freight: { total: 500, base: 400, surcharges: [{ total: 100 }], reason: null }, vehicles: [{ name: 'x', freight: 500 }] } })
  const plan = { summary: { trips: 2, freight_total: 1000, freight_per_pallet: 7 }, trips: [trip('A'), trip('B'), trip(null)] }
  const out = stripRivalFreight(plan, own) as typeof plan
  it('xe của mình giữ nguyên', () => expect(out.trips[0]).toEqual(trip('A')))
  it('xe nhà khác / chưa có nhà xe: không còn số tiền nào', () => {
    for (const t of out.trips.slice(1)) { expect(JSON.stringify(t)).not.toMatch(/[45]00|100/); expect(t.detail.freight.reason).toBe(RIVAL_FREIGHT_TEXT); expect(t.detail.freight.surcharges).toEqual([]) }
  })
  it('tổng cả kế hoạch cũng che', () => expect(out.summary).toEqual({ trips: 2, freight_total: null, freight_per_pallet: null }))
  it('bảng chọn nhà xe, bảng giá, chuyến xuất', () => {
    const r = stripRivalFreight({ items: [{ id: 'A', tender_required: false, freight: 5 }, { id: 'B', tender_required: false, freight: 6, reason: null }], tariffs: [{ transport_company_id: 'B', price: 9 }], gdos: [{ dvvt: 'Vận tải A', freight_estimated: 5 }, { dvvt: 'Vận tải B', freight_estimated: 6 }] }, own)
    expect(r).toEqual({ items: [{ id: 'A', tender_required: false, freight: 5 }, { id: 'B', tender_required: false, freight: null, reason: RIVAL_FREIGHT_TEXT }], tariffs: [{ transport_company_id: 'B', price: null }], gdos: [{ dvvt: 'Vận tải A', freight_estimated: 5 }, { dvvt: 'Vận tải B', freight_estimated: null }] })
  })
  it('câu có số tiền bị bỏ', () => expect(stripRivalFreight({ reasons: ['Ghép 2 xe 900 ₫', 'Gần nhất'] }, own)).toEqual({ reasons: ['Gần nhất'] }))
})

describe('người kho không có quyền Cước / Điều vận không thấy giá cước của chuyến', () => {
  it('che ba cột tiền, giữ phần còn lại, không sửa bản gốc', () => {
    const src = { items: [{ id: 'g', dvvt: 'A', load: { pct: 80 }, freight_estimated: 5, freight_detail: { total: 5 }, freight_tariff_id: 't' }], total: 1 }
    expect(stripTripFreight(src)).toEqual({ items: [{ id: 'g', dvvt: 'A', load: { pct: 80 }, freight_estimated: null, freight_detail: null, freight_tariff_id: null }], total: 1 })
    expect(src.items[0].freight_estimated).toBe(5)
  })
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
