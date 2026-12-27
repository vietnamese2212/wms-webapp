// Đọc file Nhập upload (27/12): ô Excel → giá trị chuẩn, sai quy tắc thì báo đúng dòng.
import { describe, it, expect } from 'vitest'
import { normLot, readUploadRow, uploadDay } from '../../src/utils/inboundUploadRow'
import { parseExcelDate } from '../../src/utils/excelCells'
import { makeNameResolver } from '../../src/utils/nameResolver'
import { dupReasons, splitText } from '../../../frontend/src/utils/inboundUpload'

const T = '2026-12-27'
const row = (x: object = {}) => ({ material_code: '210000343', qty: 2780, lot_conv: '04', production_date: '07.12.2026', issue_no: '261226_NVL', lot: 4, ncc: '10009402', warehouse: 'CBBV', location: 'CBBV_X1_1', ...x })
const errs = (x: object) => readUploadRow(row(x), 5, T).errors.join('|')

describe('ngày trong file', () => {
  it('kiểu SAP dd.mm.yyyy đọc ngày trước tháng sau (từng bị đọc kiểu Mỹ)', () => {
    expect(parseExcelDate('07.12.2026')).toBe('2026-12-07')
    expect(parseExcelDate('07-12-2026')).toBe('2026-12-07')
    expect(parseExcelDate('32.13.2026')).toBeNull()
    expect(uploadDay('07/12/2026')).toBe('2026-12-07')
    expect(uploadDay(46363)).toBe('2026-12-07')
  })
  it('dạng mơ hồ thì không đoán', () => { for (const s of ['07.12.26', 'tháng 12', '12.2026', '']) expect(uploadDay(s), s).toBeNull() })
})
describe('lot', () => {
  it('số 0 đầu bị Excel nuốt được trả lại; ký tự phá tem bị chặn', () => {
    expect(normLot(4)).toBe('04'); expect(normLot('50')).toBe('50'); expect(normLot('a1')).toBe('A1')
    for (const s of ['4_1', '4;1', '4 1', '1234567890123', '']) expect(normLot(s), s).toBeNull()
  })
})
describe('một dòng', () => {
  it('dòng đúng: ngày nhập trống = hôm nay', () => {
    const r = readUploadRow(row(), 5, T)
    expect(r.errors).toEqual([]); expect(r.value).toMatchObject({ lot: '04', production_date: '2026-12-07', import_date: T, qty: 2780 })
  })
  it('thiếu / sai cột nào báo cột đó, kèm số dòng', () => {
    expect(errs({ ncc: '' })).toMatch(/^Dòng 5 — thiếu NCC/)
    expect(errs({ location: '' })).toMatch(/thiếu Vị trí nhập/)
    expect(errs({ qty: 0 })).toMatch(/Số lượng "0" không hợp lệ/)
    expect(errs({ import_date: '28.12.2026' })).toMatch(/ngày tương lai/)
    expect(errs({ import_date: '01.12.2026' })).toMatch(/sau ngày nhập kho/)
    expect(errs({ lot_conv: '', lot: '' })).toMatch(/thiếu Lot quy đổi/)
  })
  it('Lot quy đổi khác Lot ⇒ chỉ cảnh báo, tem theo Lot quy đổi', () => {
    const r = readUploadRow(row({ lot: 12 }), 5, T); expect(r.value?.lot).toBe('04'); expect(r.warnings[0]).toMatch(/tem dùng "04"/)
  })
})
describe('ô ghi mã hoặc tên', () => {
  const r = makeNameResolver([{ id: '1', code: 'N1', name: 'Minh Dương', alias_codes: ['OLD1'] }, { id: '2', code: 'N2', name: 'Trùng' }, { id: '3', code: 'N3', name: 'trùng ' }])
  it('mã, mã phụ, tên đều ra; tên trùng buộc dùng mã', () => {
    expect([r('n1').id, r('old1').id, r(' minh dương ').id]).toEqual(['1', '1', '1'])
    expect(r('Trùng')).toEqual({ id: null, error: 'trùng tên, hãy dùng MÃ' })
    expect(r('lạ').error).toMatch(/không khớp/)
  })
})
describe('câu chữ trên màn lô', () => {
  it('gộp pallet liền nhau cùng số', () => { expect(splitText([1200, 1200, 380], { base_unit: 'KG' })).toBe('2 × 1.200 KG · 1 × 380 KG'); expect(splitText([], null)).toBe('') })
  it('nghi trùng nói rõ lô nào, còn tồn ở kho xuất không tính là nghi trùng', () => {
    expect(dupReasons({ lots: ['NU261226001'], stock_pallets: 2 })).toHaveLength(2)
    expect(dupReasons({ lots: null, stock_pallets: 0 })).toEqual([])
  })
})
