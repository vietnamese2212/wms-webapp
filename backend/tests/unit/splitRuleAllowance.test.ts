// OUT-11 (rà Gemini 10/12, sửa 15/12): dòng CHIA PHẦN date ("10 × ≥ 90 % · 10 × không đòi mốc") ở cửa quét chỉ hỏi
// "pallet đạt MỘT phần bất kỳ không" ⇒ pallet 1 % quét liền 20 vẫn lọt, phần ≥ 90 % không bao giờ được lấp.
// `splitRuleAllowance` chia lượng đã quét vào các phần (phần khắt khe trước) và trả chỗ trống của phần pallet mới đạt.
// Gói 57 [19f–19i] gác cửa quét thật trên DB tại máy; test này gác luật chia ở tầng rẻ.
import { describe, it, expect } from 'vitest'
import { splitRuleAllowance, type DateRule, type DateRulePallet } from '../../src/services/directedTasks'

const day = 86_400_000
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString().slice(0, 10)
// %Date = phần hạn còn lại / tổng hạn — NSX lùi xa, HSD gần ⇒ % thấp
const LOW: DateRulePallet = { pallet_code: 'LOW', production_date: iso(-300), expiry_date: iso(4) }
const HIGH: DateRulePallet = { pallet_code: 'HIGH', production_date: iso(-5), expiry_date: iso(600) }
const MID: DateRulePallet = { pallet_code: 'MID', production_date: iso(-100), expiry_date: iso(300) }  // ~75 %

const SPLIT: DateRule = { kind: 'SPLIT', parts: [{ qty_base: 10, kind: 'MIN_PCT', value: 90 }, { qty_base: 10, kind: 'FEFO' }] }

describe('splitRuleAllowance — hạn mức từng phần (OUT-11)', () => {
  it('dòng không chia phần ⇒ null (không giới hạn thêm)', () => {
    expect(splitRuleAllowance({ kind: 'MIN_PCT', value: 50 }, 20, [], null, LOW)).toBeNull()
    expect(splitRuleAllowance(null, 20, [], null, LOW)).toBeNull()
  })
  it('chưa quét gì: pallet 1 % chỉ được lấp phần FEFO (10), không phải cả dòng (20)', () => {
    expect(splitRuleAllowance(SPLIT, 20, [], null, LOW)).toBe(10)
  })
  it('pallet đạt cả hai phần được lấp tổng chỗ trống của cả hai', () => {
    expect(splitRuleAllowance(SPLIT, 20, [], null, HIGH)).toBe(20)
  })
  it('phần FEFO đã đủ bằng pallet thấp ⇒ pallet thấp khác bị chặn (0), pallet cao vẫn còn 10', () => {
    const prior = [{ pallet: LOW, qty: 10 }]
    expect(splitRuleAllowance(SPLIT, 20, prior, null, LOW)).toBe(0)
    expect(splitRuleAllowance(SPLIT, 20, prior, null, HIGH)).toBe(10)
  })
  it('pallet cao quét trước lấp phần khắt khe trước, tràn sang FEFO khi phần đó đầy', () => {
    const prior = [{ pallet: HIGH, qty: 15 }]   // 10 vào ≥ 90 %, 5 tràn sang FEFO
    expect(splitRuleAllowance(SPLIT, 20, prior, null, LOW)).toBe(5)
    expect(splitRuleAllowance(SPLIT, 20, prior, null, HIGH)).toBe(5)
  })
  it('phần ngưỡng cao được xếp trước phần ngưỡng thấp dù khai sau', () => {
    const r: DateRule = { kind: 'SPLIT', parts: [{ qty_base: 10, kind: 'MIN_PCT', value: 50 }, { qty_base: 10, kind: 'MIN_PCT', value: 90 }] }
    // pallet cao quét 10 phải vào phần ≥ 90 % ⇒ phần ≥ 50 % còn nguyên cho pallet 75 %
    expect(splitRuleAllowance(r, 20, [{ pallet: HIGH, qty: 10 }], null, MID)).toBe(10)
  })
  it('các phần bị cắt theo số đặt (dòng giảm SL sau khi chốt)', () => {
    expect(splitRuleAllowance(SPLIT, 12, [], null, LOW)).toBe(2)
  })
})
