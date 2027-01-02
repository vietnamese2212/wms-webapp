import { describe, expect, it, vi } from 'vitest'
vi.mock('../../src/lib/supabase', () => ({ db: {}, supabase: {} }))
import { freeSlotText, pickFreeSlots, type HintLoc } from '../../src/services/freeSlotHint'
import { EMPTY_SLOT, PUTAWAY_RULES_DEFAULT, type SlotFacts } from '../../src/utils/putaway'

const L = (code: string, max: number | null, area = 'A', extra: Partial<HintLoc> = {}): HintLoc => ({ id: code, location_code: code, sub_code: area, max_pallets: max, max_materials: null, ...extra })
const F = (m: Record<string, Partial<SlotFacts>>) => (id: string) => ({ ...EMPTY_SLOT, ...(m[id] ?? {}) })
const ctx = { incoming: { material_id: 'M1', ncc_id: null, key: null }, rules: PUTAWAY_RULES_DEFAULT }

describe('gợi ý ô còn chỗ khi ô đang chọn đã đầy', () => {
  it('bỏ ô đầy và ô không đủ chỗ cho cả nhóm pallet', () => {
    const locs = [L('A1', 2), L('A2', 2), L('A3', 5)]
    const facts = F({ A1: { pallets: 2, materials: 1 }, A2: { pallets: 1, materials: 1 } })
    expect(pickFreeSlots(locs, facts, ctx, { need: 1, area: 'A' }).map(s => s.code)).toEqual(['A2', 'A3'])
    expect(pickFreeSlots(locs, facts, ctx, { need: 2, area: 'A' }).map(s => s.code)).toEqual(['A3'])
  })
  it('ô đang có cùng mã đứng trước, rồi ô cùng khu, rồi theo số ô', () => {
    const locs = [L('B1', 5, 'B'), L('A10', 5), L('A2', 5), L('B9', 5, 'B')]
    const s = pickFreeSlots(locs, F({ B9: { pallets: 1, materials: 1, sameMaterial: true } }), ctx, { need: 1, area: 'A', limit: 4 })
    expect(s.map(x => x.code)).toEqual(['B9', 'A2', 'A10', 'B1'])
    expect(freeSlotText(s.slice(0, 2))).toBe(' Còn chỗ: B9 (trống 4, đang có cùng mã) · A2 (trống 5).')
  })
  it('sức chứa 0 = không giới hạn; không còn ô nào thì không nói gì', () => {
    expect(freeSlotText(pickFreeSlots([L('Z', 0)], F({ Z: { pallets: 99, materials: 1 } }), ctx, { need: 3, area: null }))).toBe(' Còn chỗ: Z.')
    expect(freeSlotText([])).toBe('')
  })
  it('không gợi ý ô mà quy tắc cất hàng chặn (trần số mã, ô cấm đưa hàng vào)', () => {
    const locs = [L('A1', 5, 'A', { max_materials: 1 }), L('A2', 5, 'A', { slot_no_in: true })]
    expect(pickFreeSlots(locs, F({ A1: { pallets: 1, materials: 1 } }), ctx, { need: 1, area: 'A' })).toEqual([])
  })
})
