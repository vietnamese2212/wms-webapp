// C235: "Kỳ liền trước" của một khoảng trọn tháng là trọn bấy nhiêu tháng liền trước, không lùi theo số ngày.
import { describe, expect, it } from 'vitest'
import { compareRange } from '../../src/controllers/wms/kpiController'

describe('compareRange prev', () => {
  it.each([
    ['2026-12-01', '2026-12-31', '2026-11-01', '2026-11-30'],   // 31 ngày so với tháng 30 ngày
    ['2027-02-01', '2027-02-28', '2027-01-01', '2027-01-31'],   // 28 ngày so với tháng 31 ngày
    ['2027-01-01', '2027-01-31', '2026-12-01', '2026-12-31'],   // qua năm
    ['2026-10-01', '2026-12-31', '2026-07-01', '2026-09-30'],
    ['2026-01-01', '2026-12-31', '2025-01-01', '2025-12-31'],
    ['2028-03-01', '2028-03-31', '2028-02-01', '2028-02-29'],   // năm nhuận
  ])('%s → %s so với %s → %s', (f, t, pf, pt) => {
    expect(compareRange('prev', f, t)).toEqual({ from: pf, to: pt })
  })
  it('khoảng không trọn tháng vẫn lùi đúng số ngày', () => {
    expect(compareRange('prev', '2026-12-01', '2026-12-15')).toEqual({ from: '2026-11-16', to: '2026-11-30' })
    expect(compareRange('prev', '2026-12-07', '2026-12-13')).toEqual({ from: '2026-11-30', to: '2026-12-06' })
  })
})
