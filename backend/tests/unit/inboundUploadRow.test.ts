// Đọc file Nhập upload (27/12): ô Excel → giá trị chuẩn, sai quy tắc thì báo đúng dòng.
import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { normLot, readUploadRow, UPLOAD_FIELDS } from '../../src/utils/inboundUploadRow'
import { parseSheetByHeader } from '../../src/utils/excelHeader'
import { parseExcelDate } from '../../src/utils/excelCellRules'
import { makeNameResolver } from '../../src/utils/nameResolver'
import { buildTemplateWorkbook, templateValidations } from '../../../frontend/src/utils/excelTemplate'
import { dupReasons, printBadge, printStatusOf, splitText, uploadRowKey } from '../../../frontend/src/utils/inboundUpload'

const T = '2026-12-27'
const row = (x: object = {}) => ({ material_code: '210000343', qty: 2780, lot_conv: '04', production_date: '07.12.2026', issue_no: '261226_NVL', lot: 4, ncc: '10009402', warehouse: 'CBBV', location: 'CBBV_X1_1', ...x })
const errs = (x: object) => readUploadRow(row(x), 5, T).errors.join('|')

describe('ngày trong file', () => {
  it('kiểu SAP dd.mm.yyyy đọc ngày trước tháng sau (từng bị đọc kiểu Mỹ)', () => {
    expect(parseExcelDate('07.12.2026')).toBe('2026-12-07')
    expect(parseExcelDate('07-12-2026')).toBe('2026-12-07')
    expect(parseExcelDate('32.13.2026')).toBeNull()
    expect(parseExcelDate('07/12/2026')).toBe('2026-12-07')
    expect(parseExcelDate(46363)).toBe('2026-12-07')
  })
  it('ô chỉ gõ năm / số ngẫu nhiên, năm vô lý ⇒ báo sai, không ra năm 1905', () => {
    for (const s of [2026, 1, 20261207, '07.12.1926', '01/01/1900']) expect(parseExcelDate(s), String(s)).toBeNull()
  })
  it('dạng mơ hồ thì không đoán', () => { for (const s of ['07.12.26', 'tháng 12', '12.2026', '']) expect(parseExcelDate(s), s).toBeNull() })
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
  it('số gõ dạng CHỮ kiểu Mỹ "1,900" ⇒ chặn, không âm thầm thành 1,9', () => {
    for (const s of ['1,900', '1,900.50', '12,345.678', '1,900 ']) expect(errs({ qty: s }), s).toMatch(/không rõ/)
    for (const [s, n] of [['1.900', 1900], ['1.900,5', 1900.5], ['12,345,678', 12345678], ['12,5', 12.5], ['0,125', 0.125], [1900.5, 1900.5]] as const) expect(readUploadRow(row({ qty: s }), 5, T).value?.qty, String(s)).toBe(n)
    for (const s of ['1900 kg', 'abc', -5]) expect(errs({ qty: s }), String(s)).toMatch(/không hợp lệ/)
  })
  it('Lot quy đổi khác Lot ⇒ chỉ cảnh báo, tem theo Lot quy đổi', () => {
    const r = readUploadRow(row({ lot: 12 }), 5, T); expect(r.value?.lot).toBe('04'); expect(r.warnings[0]).toMatch(/tem dùng "04"/)
  })
})
describe('tên cột', () => {
  const sheet = (head: string[]) => parseSheetByHeader(XLSX.utils.aoa_to_sheet([head, head.map((_, i) => `v${i}`)]), UPLOAD_FIELDS)
  const H = ['Material *', 'Số lượng *', 'Lot quy đổi *', 'Date *', 'Phieu_xuat *', 'NCC *', 'Kho nhận *', 'Vị trí nhập *']
  it('thiếu cột bắt buộc thì nêu tên cột', () => { expect(sheet(H.filter(h => !h.startsWith('NCC') && !h.startsWith('Date'))).missingRequired).toEqual(['Date', 'NCC']) })
  it('cột app không nhận ra (gõ sai tên) hoặc trùng ý phải được kể ra, không bỏ êm', () => {
    expect(sheet([...H, 'Ngày hàng về', 'Mã hàng', '']).ignoredHeaders).toEqual(['Ngày hàng về', 'Mã hàng'])
    expect(sheet(H).ignoredHeaders).toEqual([])
  })
})
describe('ô ghi mã hoặc tên', () => {
  const r = makeNameResolver([{ id: '1', code: 'N1', name: 'Minh Dương', alias_codes: ['OLD1'] }, { id: '2', code: 'N2', name: 'Trùng' }, { id: '3', code: 'N3', name: 'trùng ' }])
  it('mã, mã phụ, tên đều ra; tên trùng buộc dùng mã', () => {
    expect([r('n1').id, r('old1').id, r(' minh dương ').id]).toEqual(['1', '1', '1'])
    expect(r('Trùng')).toEqual({ id: null, error: 'trùng tên, hãy dùng MÃ' })
    expect(r('lạ').error).toMatch(/không khớp/)
  })
  it('"Mã - Tên" của ô chọn trong file mẫu (31/12): mã quyết định, tên cũ vẫn nhận; tên của NCC khác thì báo', () => {
    const q = makeNameResolver([{ id: '1', code: '10008728', name: 'Việt An', alias_codes: ['10008729'] }, { id: '2', code: '10008922', name: 'Mitaco' }, { id: '3', code: 'A-B', name: 'Có gạch' }, { id: '4', code: 'X', name: 'Kim - Long' }])
    expect(['10008728 - Việt An', '10008728-việt an', ' 10008728 – Việt An ', '10008729 - Việt An', '10008728 - Tên đã đổi'].map(v => q(v).id)).toEqual(['1', '1', '1', '1', '1'])
    expect([q('A-B').id, q('A-B - Có gạch').id, q('Kim - Long').id, q('X - Kim - Long').id]).toEqual(['3', '3', '4', '4'])
    expect(q('10008728 - Mitaco')).toEqual({ id: null, error: 'có mã và tên thuộc hai mục khác nhau' })
    expect([q('99999 - Việt An').id, q('10008728 -').id, q('- Việt An').id]).toEqual([null, null, null])
  })
  it('file mẫu: danh sách NCC hiện "Mã - Tên" trước, mã trần gõ tay cũng hợp lệ và để dạng số', () => {
    const spec = { file: 'x.xlsx', sheet: 'S', header: [['NCC *']], title: 'T', lists: [{ col: 0, sheet: 'NCC', title: 'NCC', header: ['NCC'], rows: [['10008728 - Việt An', '10008728', 'Việt An']], also: ['10008728'] }] }
    const ws = buildTemplateWorkbook(spec).Sheets.NCC
    expect([ws.A2.v, ws.A3.v, ws.A3.t]).toEqual(['10008728 - Việt An', 10008728, 'n'])
    expect(templateValidations(spec)[0]).toMatchObject({ sqref: 'A2:A2002', source: "'NCC'!$A$2:$A$3" })
  })
})
describe('trạng thái in tem (user 27/12: in xong · in dở · chưa in)', () => {
  it('đếm tem đã in ít nhất một lần; lô chưa có tem thì không có trạng thái in', () => {
    expect([printStatusOf(0, 6), printStatusOf(2, 6), printStatusOf(6, 6), printStatusOf(0, 0)]).toEqual(['NONE', 'PARTIAL', 'DONE', null])
  })
  it('hàng đã vào tồn mà còn tem chưa in ⇒ nhãn đỏ, dòng chưa gạch ngang', () => {
    expect(printBadge('NONE', 0)).toMatchObject({ label: 'Chưa in', tone: 'slate' })
    expect(printBadge('NONE', 6)).toMatchObject({ label: 'Chưa in', tone: 'red' })
    expect(printBadge('PARTIAL', 0)).toMatchObject({ label: 'In dở', tone: 'amber' })
    expect(printBadge('DONE', 6)).toMatchObject({ label: 'In xong', tone: 'green' })
    expect(printBadge(null, 0)).toBeNull()
    expect([uploadRowKey('RECEIVED', 'NONE'), uploadRowKey('RECEIVED', 'PARTIAL'), uploadRowKey('RECEIVED', 'DONE')]).toEqual(['full', 'full', 'completed'])
  })
})
describe('câu chữ trên màn lô', () => {
  it('gộp pallet liền nhau cùng số', () => { expect(splitText([1200, 1200, 380], { base_unit: 'KG' })).toBe('2 × 1.200 KG · 1 × 380 KG'); expect(splitText([], null)).toBe('') })
  it('nghi trùng nói rõ lô nào, còn tồn ở kho xuất không tính là nghi trùng', () => {
    expect(dupReasons({ lots: ['NU261226001'], stock_pallets: 2 })).toHaveLength(2)
    expect(dupReasons({ lots: null, stock_pallets: 0 })).toEqual([])
  })
})
