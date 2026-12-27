// C150 (30/11): form Mở mẻ cho mở mẻ khi mã CHƯA CÓ CÔNG THỨC (chỉ in một dòng vàng) và nút lưu mờ đi mà không nói thiếu gì.
// User chốt: không có công thức thì không được tiếp tục + phải có cảnh báo. Danh sách "còn thiếu gì" là hàm thuần này.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { batchOpenBlockers, type BatchOpenFacts } from '../../../frontend/src/utils/batchOpenBlockers'

const ok: BatchOpenFacts = {
  editing: false, qaMade: false, hasWarehouse: true, hasMaterial: true, hasDate: true, hasShift: true, cycleOk: true, batchNoOk: true,
  plannedBad: false, ratioBad: false, holdBad: false, tankCount: 1, noTankOption: false, tightTank: null,
  recipesLoading: false, recipeCount: 1, recipeNoQty: false, codesCount: 0, firstStep: 'Trộn Base', noDichBranch: false, dich: null,
}
const dichOk = { hasMaterial: true, plannedBad: false, ratioBad: false, holdBad: false, tankCount: 1, noTankOption: false, tightTank: null,
  recipesLoading: false, recipeCount: 1, recipeNoQty: false, codesCount: 0, firstStep: 'Trộn Dịch', routeHasDich: true }

describe('batchOpenBlockers — còn thiếu gì thì chưa mở được mẻ', () => {
  it('đủ mọi thứ ⇒ không còn việc nào', () => expect(batchOpenBlockers(ok)).toEqual([]))
  it('mã chưa có công thức ⇒ chặn, chỉ chỗ khai (Định mức)', () => {
    const b = batchOpenBlockers({ ...ok, recipeCount: 0 })
    expect(b).toHaveLength(1); expect(b[0]).toMatch(/chưa có công thức/); expect(b[0]).toMatch(/Định mức/)
  })
  it('kho không định mức cũng cần công thức (chỉ danh sách mã)', () => {
    const b = batchOpenBlockers({ ...ok, qaMade: true, recipeCount: 0, codesCount: 3 })
    expect(b.some(x => /chưa có công thức/.test(x) && /danh sách mã/.test(x))).toBe(true)
  })
  it('kho QA nhập số (27/12): còn mã chưa có số ⇒ chưa lập được, nói rõ còn mấy mã; đủ số ⇒ lập được', () => {
    const b = batchOpenBlockers({ ...ok, qaMade: true, codesCount: 3, qtyMissing: 2 })
    expect(b).toHaveLength(1); expect(b[0]).toMatch(/Nhập số lượng cho 2 nguyên liệu/)
    expect(batchOpenBlockers({ ...ok, qaMade: true, codesCount: 3, qtyMissing: 0 })).toEqual([])
  })
  it('kho QA nhập số: mẻ dịch lập kèm cũng phải đủ số; sửa mẻ thì không xét lại', () => {
    const b = batchOpenBlockers({ ...ok, qaMade: true, codesCount: 3, dich: { ...dichOk, codesCount: 2, qtyMissing: 1 } })
    expect(b).toHaveLength(1); expect(b[0]).toMatch(/1 nguyên liệu của mã dịch/)
    expect(batchOpenBlockers({ ...ok, editing: true, qaMade: true, codesCount: 0, qtyMissing: 4 })).toEqual([])
  })
  it('đang tải công thức ⇒ chưa cho lưu', () => expect(batchOpenBlockers({ ...ok, recipesLoading: true, recipeCount: 0 })).toHaveLength(1))
  it('sửa mẻ ⇒ không xét lại công thức', () => expect(batchOpenBlockers({ ...ok, editing: true, recipeCount: 0 })).toEqual([]))
  it('mẻ dịch mở kèm: mã dịch chưa có công thức ⇒ chặn cả hai mẻ', () => {
    const b = batchOpenBlockers({ ...ok, dich: { ...dichOk, recipeCount: 0 } })
    expect(b).toHaveLength(1); expect(b[0]).toMatch(/[Mm]ã dịch chưa có công thức/)
  })
  it('kho không có bồn đúng chặng đầu ⇒ nói tên chặng và chỗ khai bồn; có bồn mà chưa chọn ⇒ nhắc chọn', () => {
    expect(batchOpenBlockers({ ...ok, tankCount: 0, noTankOption: true })[0]).toMatch(/chặng "Trộn Base".*trang Bồn/)
    expect(batchOpenBlockers({ ...ok, tankCount: 0 })[0]).toMatch(/^Chọn bồn cho chặng "Trộn Base"/)
  })
  it('mỗi ô còn thiếu là một dòng riêng', () => {
    const b = batchOpenBlockers({ ...ok, hasShift: false, cycleOk: false, plannedBad: true, ratioBad: true, tightTank: 'TR-01', dich: { ...dichOk, routeHasDich: false, tankCount: 0 } })
    expect(b).toHaveLength(7)
  })
  it('form dùng đúng danh sách này để khoá nút và in ra màn', () => {
    const src = readFileSync(path.join(__dirname, '../../../frontend/src/components/wms/production/BatchFormSheet.tsx'), 'utf8')
    expect(src).toMatch(/const canSave = !blockers\.length/)
    expect(src).toMatch(/data-testid="batch-blockers"/)
    expect(src).toMatch(/data-testid="batch-no-recipe"/)
    expect(src).not.toMatch(/phiếu của mẻ sẽ trống/)
  })
})
