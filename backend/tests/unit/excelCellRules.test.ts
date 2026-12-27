// Luật đọc MỘT ô Excel (27/12, C209): ô gõ sai kiểu không được đọc thành một giá trị hợp lệ khác.
import { describe, it, expect } from 'vitest'
import { dayCellProblem, numberCellProblem, parseExcelDate, rowCellProblems } from '../../src/utils/excelCellRules'
import { parseSheetByHeader } from '../../src/utils/excelHeader'
import { vnNumberInput } from '../../src/utils/vnNumber'
import { excelNumber } from '../../src/utils/excelNumber'
import * as XLSX from 'xlsx'

describe('ô ngày', () => {
  it.each([[46363, '2026-12-07'], ['46363', '2026-12-07'], [46363.75, '2026-12-07'], ['07/12/2026', '2026-12-07'], ['7.12.2026', '2026-12-07'], ['07-12-2026 08:30', '2026-12-07'],
    ['2026-12-07', '2026-12-07'], ['2026-12-07T00:00:00Z', '2026-12-07'], ['29/02/2028', '2028-02-29']])('%s ⇒ %s', (v, d) => {
    expect(parseExcelDate(v)).toBe(d); expect(dayCellProblem(v)).toBeNull()
  })
  it.each([2026, 1, 20261207, '2026', '07/12/26', '12.2026', 'tháng 12', '31/02/2026', '29/02/2026', '32.13.2026', '01/01/1900', '07.12.1926', true])('%s ⇒ không đoán, báo rõ', v => {
    expect(parseExcelDate(v)).toBeNull(); expect(dayCellProblem(v)).toMatch(/không phải một ngày — ghi đủ ngày, tháng, năm/)
  })
  it('trống và 00.00.0000 của SAP không phải lỗi', () => { for (const v of ['', '  ', null, undefined, '00.00.0000']) expect(dayCellProblem(v)).toBeNull() })
})
describe('ô số', () => {
  it('"1,900" dạng chữ: hai cách đọc ⇒ báo, gợi ý đúng cả hai', () => {
    expect(numberCellProblem('1,900')).toBe('"1,900" không rõ là hàng nghìn hay số lẻ — gõ 1900 hoặc 1,9')
    expect(numberCellProblem('1,000')).toMatch(/gõ 1000 hoặc 1$/)
    expect(numberCellProblem('1,235')).toMatch(/gõ 1235 hoặc 1,2350/)
    expect(numberCellProblem('1,900.50')).toMatch(/không rõ dấu nào là số lẻ — gõ 1900,5$/)
    expect(numberCellProblem('2,386.00')).toMatch(/gõ 2386$/)       // có thật trong file Booking của kho: từng đọc thành 2,386 thùng
    expect(numberCellProblem('1,900 thùng')).toMatch(/không rõ/)
  })
  it.each([1900, 1900.5, '1900', '1.900', '1.900,5', '1.234.567', '1,234,567', '12,5', '12.5', '0,125', '12 thùng', '', ' ', null, undefined, '-', '70%'])('%s ⇒ rõ', v => expect(numberCellProblem(v)).toBeNull())
  it.each(['abc', 'N/A', '#REF!', '?'])('%s ⇒ không phải số', v => expect(numberCellProblem(v)).toMatch(/không phải số/))
  it('cột vốn là số lẻ nhỏ (pallet / tấn một xe): "19,112" là mười chín phẩy', () => { expect(numberCellProblem('19,112', true)).toBeNull(); expect(numberCellProblem('abc', true)).toMatch(/không phải số/) })
  it('ô nào luật cho qua thì bộ đọc ra đúng MỘT số', () => {
    for (let i = 0; i < 4000; i++) {
      const x = Math.round((i * 7919.137) % 5_000_000 * 1000) / 1000
      expect(numberCellProblem(vnNumberInput(x), true), String(x)).toBeNull()
      const vn = x.toLocaleString('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })
      if (!numberCellProblem(vn)) expect(excelNumber(vn), vn).toBeCloseTo(x, 1)
    }
  })
})
describe('cả dòng', () => {
  it('kể đủ ô sai theo tên cột', () => {
    expect(rowCellProblems([['Số thùng', 'num', '1,900'], ['Ngày SX', 'day', 2026], ['Pallet', 'dec', '19,112']])).toEqual([
      'cột "Số thùng": "1,900" không rõ là hàng nghìn hay số lẻ — gõ 1900 hoặc 1,9', 'cột "Ngày SX": "2026" không phải một ngày — ghi đủ ngày, tháng, năm (vd 07/12/2026)'])
  })
  it('parseSheetByHeader chỉ soi cột có khai `kind`, chỉ số theo dòng đọc được', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Mã', 'SL', 'Ghi chú'], ['A', 5, '1,900'], [], ['B', '1,900', '']])
    const p = parseSheetByHeader(ws, [{ key: 'ma', label: 'Mã', aliases: ['ma'] }, { key: 'sl', label: 'SL', aliases: ['sl'], kind: 'num' }, { key: 'note', label: 'Ghi chú', aliases: ['ghi chu'] }])
    expect([...p.badCells.keys()]).toEqual([1]); expect(p.rowNums[1]).toBe(4)
  })
})
