// Đơn vị tính — chỗ còn hở (23/12, đợt làm hỏng code).
import { describe, it, expect } from 'vitest'
import { isPackHintMaterial, packOf, qtyLabel, qtyPackHint, qtyTotalsByUnit, qtyTotalsPairText, qtyTotalsText, qtyUnitLabel } from '../../../src/utils/qtyUnits'
const kg = { base_unit: 'KG', pack_unit: ' bag ', pack_size: 20 }, box = { base_unit: 'EA', entry_unit: 'CAR', units_per_carton: 48 }
describe('quy cách gợi ý', () => {
  it('mã bao: cắt khoảng trắng, viết hoa; thiếu cỡ hoặc không khai ⇒ không có', () => {
    expect(packOf(kg)).toEqual({ unit: 'BAG', size: 20 })
    for (const m of [null, undefined, {}, { base_unit: 'KG' }, { ...kg, pack_size: 0 }, { ...kg, pack_size: null }, { ...kg, pack_unit: '  ' }]) expect(isPackHintMaterial(m)).toBe(false)
  })
  it('đúng một bao thì đã gợi ý; dưới một bao hoặc 0 thì không; số âm giữ dấu', () => {
    expect(qtyPackHint(20, kg)).not.toBeNull(); expect(qtyPackHint(19.999, kg)).toBeNull(); expect(qtyPackHint(0, kg)).toBeNull(); expect(qtyPackHint(-40, kg)?.[0]).toBe('-'); expect(qtyPackHint(40, kg)?.[0]).toBe('2')
  })
})
describe('nhãn và tổng', () => {
  it('đơn vị viết thường hay thừa khoảng trắng vẫn là một đơn vị', () => {
    expect(qtyTotalsByUnit([{ qty: 1, mat: { base_unit: 'kg' } }, { qty: 2, mat: { base_unit: ' KG ' } }, { qty: 96, mat: { ...box, entry_unit: ' car ' } }, { qty: 48, mat: box }])).toEqual([{ unit: 'KG', qty: 3 }, { unit: 'CAR', qty: 3 }])
    expect(qtyUnitLabel({ base_unit: ' kg ' })).toBe(qtyUnitLabel({ base_unit: 'KG' }))
  })
  it('0 thùng ⇒ "0 <thùng>", không phải "0 <hộp>"; dưới một thùng ⇒ chỉ số lẻ', () => {
    expect(qtyLabel(0, box)).toBe(`0 ${qtyUnitLabel(box)}`); expect(qtyLabel(5, box)).toBe(`5 ${qtyUnitLabel({ base_unit: 'EA' })}`)
  })
  it('không dòng nào ⇒ 0', () => { expect(qtyTotalsText([])).toBe('0'); expect(qtyTotalsPairText([{ unit: 'KG', qty: 1 }], [])).toBe('0/0') })
})
