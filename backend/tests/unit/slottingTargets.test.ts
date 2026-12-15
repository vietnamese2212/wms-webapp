// ST-38 (15/12): bộ lập kế hoạch Tối ưu vị trí chọn đích mà cửa thực hiện từ chối ⇒ ngõ cụt khi quét.
//  · ô nhặt lẻ làm đích (Fill quản ô này); · bỏ qua trần số mã của ô (cửa chuyển chặn MAX_MATERIALS).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { slottingNeverTarget, slottingTakesMaterial } from '../../src/utils/putaway'

describe('slottingNeverTarget — ô không làm đích', () => {
  it('ô thường làm đích được', () => expect(slottingNeverTarget({})).toBe(false))
  it('"không đưa hàng vào" ⇒ không làm đích', () => expect(slottingNeverTarget({ slot_no_in: true })).toBe(true))
  it('ô nhặt lẻ ⇒ không làm đích', () => expect(slottingNeverTarget({ is_pick_face: true })).toBe(true))
})

describe('slottingTakesMaterial — trần số mã của ô (cùng luật MAX_MATERIALS của cửa chuyển)', () => {
  it('ô không khai trần nhận mọi mã', () => expect(slottingTakesMaterial({ max_materials: null }, new Set(['a', 'b']), 'c')).toBe(true))
  it('ô trần 1 đang chứa mã A: nhận thêm A, không nhận B', () => {
    expect(slottingTakesMaterial({ max_materials: 1 }, new Set(['A']), 'A')).toBe(true)
    expect(slottingTakesMaterial({ max_materials: 1 }, new Set(['A']), 'B')).toBe(false)
  })
  it('ô trần 2 đang có 1 mã: nhận mã thứ hai', () => expect(slottingTakesMaterial({ max_materials: 2 }, new Set(['A']), 'B')).toBe(true))
  it('ô có trần mà đang trống: nhận', () => expect(slottingTakesMaterial({ max_materials: 1 }, undefined, 'A')).toBe(true))
})

describe('previewPlan dùng đúng hai luật trên ở mọi chỗ chọn đích', () => {
  const src = readFileSync(path.join(__dirname, '../../src/controllers/wms/slottingController.ts'), 'utf8')
  it('mọi lần tính chỗ trống của ô đi qua noTarget (không còn chỉ hỏi slot_no_in)', () => {
    expect(src).not.toMatch(/freeByLoc\.set\(l\.id, l\.slot_no_in \?/)
    expect((src.match(/freeByLoc\.set\(l\.id, noTarget\(l\) \? 0/g) ?? []).length).toBe(2)
  })
  it('rót vào ô và đích gom đều hỏi canTake', () => {
    expect(src).toMatch(/if \(!canTake\(loc\.id, queue\[0\]\.material_id\)\) continue/)
    expect(src).toMatch(/if \(!canTake\(dest\.loc\.id, mat\.material_id\)\) continue/)
  })
})
