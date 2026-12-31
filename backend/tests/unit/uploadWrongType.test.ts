// MỌI CỬA NẠP EXCEL (27/12, C209 LẶP): ô số gõ chữ "1,900" và ô ngày chỉ gõ "2026" phải bị báo đúng cột, KHÔNG ghi gì.
// Chạy CHÍNH controller của từng cửa trên DB giả. Cửa mới: thêm một dòng vào DOORS (luật cổng tĩnh `excel_cells_unchecked` nhắc).
import { describe, it, expect, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const MAT = { id: 'm1', material_code: 'M1', short_name: 'Mã 1', category: 'TP', base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 12, cartons_per_pallet: 50, is_active: true, is_semi_finished: false }
const tables = () => ({
  Material: [{ ...MAT }, { ...MAT, id: 'b1', material_code: 'B1', base_unit: 'KG', entry_unit: null, units_per_carton: null, is_semi_finished: true }],
  Warehouse: [{ id: 'wh1', code: 'K1', name: 'Kho 1', nmsx_code: 'A', is_active: true }], WarehouseZone: [{ warehouse_id: 'wh1', code: 'A', name: 'Khu A', categories: ['TP'] }],
  Location: [{ id: 'l1', location_code: 'L1', warehouse_id: 'wh1', categories: ['TP'], is_active: true }],
  TransportCompany: [{ id: 'n1', code: 'NCC1', name: 'NCC một', type: 'NCC', alias_codes: null, is_active: true }], Employee: [{ id: 'emp1', employee_code: 'NV1', name: 'T' }],
  LookupValue: [{ type: 'cost_item', value: 'THUE', sort_order: 1, meta: { label: 'Thuê kho' } }, { type: 'warehouse_type', value: 'TP', meta: {} }],
})
type Door = { name: string; ctrl: () => Promise<unknown>; fn: string; head: string[]; row: unknown[]; body?: Record<string, unknown>; query?: Record<string, string>; num?: [col: string, label?: string]; day?: [col: string, label?: string] }
const DOORS: Door[] = [
  { name: 'Tồn kho', ctrl: () => import('../../src/controllers/wms/inventoryController'), fn: 'uploadExcel',
    head: ['Mã pallet', 'Mã hàng', 'Kho', 'Vị trí', 'Số thùng', 'Hộp', 'Ngày SX', 'Ngày nhập'], row: ['P1', 'M1', 'K1', 'L1', 5, 0, '07/12/2026', ''], num: ['Số thùng'], day: ['Ngày SX'] },
  { name: 'Mã hàng', ctrl: () => import('../../src/controllers/masterdata/materialController'), fn: 'uploadExcel', head: ['Mã hàng', 'Thùng/Pallet', 'HSD (ngày)'], row: ['M1', 50, 180], num: ['Thùng/Pallet'] },
  { name: 'Nhà cung cấp', ctrl: () => import('../../src/controllers/tms/transportCompanyController'), fn: 'uploadTransportCompanies', query: { type: 'NCC' }, head: ['Mã', 'Tên'], row: ['NCC1', 'NCC một'] },
  { name: 'Vị trí', ctrl: () => import('../../src/controllers/masterdata/locationController'), fn: 'uploadExcel', head: ['Kho', 'Khu', 'Dãy', 'Tầng', 'Sức chứa'], row: ['K1', 'A', '1', '1', 5], num: ['Sức chứa'] },
  { name: 'Chi phí kho', ctrl: () => import('../../src/controllers/wms/warehouseCostController'), fn: 'uploadCostExcel', head: ['Tháng', 'Kho', 'Khoản mục', 'Số tiền'], row: ['12/2026', 'K1', 'THUE', 1000], body: { period: '2026-12' }, num: ['Số tiền'] },
  { name: 'Bảng cước', ctrl: () => import('../../src/controllers/tms/freightController'), fn: 'uploadTariffs', head: ['Phường/Xã (Mới)', 'DVVT', 'Mã xe SAP', 'Hiệu lực từ', 'Cự ly (Km)', 'Cước (VND)'], row: ['Xã A', 'NCC1', '910000001', '01/12/2026', 100, 5000000], num: ['Cước (VND)'], day: ['Hiệu lực từ'] },
  { name: 'Phiếu nhập nhiều mã', ctrl: () => import('../../src/controllers/wms/inboundController'), fn: 'uploadOrderGroup', head: ['Mã hàng', 'Số thùng', 'Số lẻ'], row: ['M1', 5, 0], body: { warehouse_id: 'wh1', import_date: '2026-12-27', shift_id: 's1' }, num: ['Số thùng'] },
  { name: 'Nhập upload', ctrl: () => import('../../src/controllers/wms/inboundUploadController'), fn: 'uploadBatches', head: ['Material', 'Số lượng', 'Lot quy đổi', 'Date', 'Phieu_xuat', 'NCC', 'Kho nhận', 'Vị trí nhập', 'Ngày'],
    row: ['M1', 5, '01', '07/12/2026', 'PX1', 'NCC1', 'K1', 'L1', ''], num: ['Số lượng', 'Số lượng'], day: ['Date'] },
  { name: 'Kế hoạch xuất (đơn hàng chi tiết)', ctrl: () => import('../../src/controllers/wms/outboundController'), fn: 'uploadExcel',
    head: ['Số xe', 'Ngày xuất', 'Kho xuất', 'Loại kho', 'Material', 'Thùng', 'Hộp', 'Loại xuất'], row: ['K1_X_071226_1', '07/12/2026', 'K1', 'TP', 'M1', 5, 0, ''], num: ['Thùng'], day: ['Ngày xuất'] },
  { name: 'Kế hoạch xuất (KHVC)', ctrl: () => import('../../src/controllers/wms/outboundController'), fn: 'uploadKhvc', head: ['Số xe', 'DO', 'Ngày xuất', 'Loại kho booking'], row: ['K1_X_071226_1', '8001', '07/12/2026', 'TP'], day: ['Ngày xuất'] },
  { name: 'Định mức', ctrl: () => import('../../src/controllers/wms/productionController'), fn: 'importRecipes', head: ['Mã BTP', 'Tên công thức', 'Cỡ mẻ chuẩn', 'Mã NVL', 'Số lượng'], row: ['B1', 'CT1', 100, 'M1', 5], num: ['Số lượng', 'Số lượng'] },
]
async function run(d: Door, over: Record<string, unknown>, preflight: boolean) {
  h.db = fakeDb(tables())
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([d.head, d.head.map((c, i) => over[c] ?? d.row[i])]), 'S')
  const { req, res } = fakeReqRes({ file: { buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) }, query: { ...d.query, ...(preflight ? { preflight: '1' } : {}) }, body: d.body ?? {}, user: { is_superadmin: true, warehouse_scope: 'NATIONAL', sub: 'emp1', name: 'T' } })
  await ((await d.ctrl()) as Record<string, (a: unknown, b: unknown) => Promise<unknown>>)[d.fn](req, res)
  return JSON.stringify(res.body)
}
const UNCLEAR = /không rõ là hàng nghìn hay số lẻ/, NOT_DAY = /không phải một ngày|Ngày xuất không hợp lệ|Date \\"2026\\" không đọc được/

describe.each(DOORS)('$name', d => {
  it('dòng đúng kiểu ⇒ không có câu nào về ô sai kiểu', async () => { const s = await run(d, {}, true); expect(s).not.toMatch(UNCLEAR); expect(s).not.toMatch(NOT_DAY); expect(s).not.toMatch(/không phải số/) })
  if (d.num) it(`ô "${d.num[0]}" gõ chữ "1,900" ⇒ báo, không ghi`, async () => {
    expect(await run(d, { [d.num![0]]: '1,900' }, true)).toMatch(UNCLEAR)
    expect(await run(d, { [d.num![0]]: 'abc' }, true)).toMatch(/không phải số|không hợp lệ|phải là số/)
    await run(d, { [d.num![0]]: '1,900' }, false); expect(h.db.writes).toEqual([])
  })
  if (d.day) it(`ô "${d.day[0]}" chỉ gõ năm 2026 ⇒ báo, không ghi`, async () => {
    expect(await run(d, { [d.day![0]]: 2026 }, true)).toMatch(NOT_DAY)
    await run(d, { [d.day![0]]: 2026 }, false); expect(h.db.writes).toEqual([])
  })
})
describe('File SAP (ZSD02) không chặn cả file', () => {
  it('ô ngày không đọc được ⇒ kể đúng dòng để cảnh báo, số giữ cách đọc của SAP', async () => {
    const { ZSD02_FIELDS } = await import('../../src/services/zsd02Parse'); const { parseSheetByHeader } = await import('../../src/utils/excelHeader')
    const p = parseSheetByHeader(XLSX.utils.aoa_to_sheet([['Delivery date', 'SO Qty'], ['07.12.2026', '1,900'], [2026, '1,900']]), ZSD02_FIELDS)
    expect([...p.badCells]).toEqual([[1, [expect.stringMatching(/Delivery date.*không phải một ngày/)]]])
  })
})
describe('Vị trí: sức chứa có phần lẻ', () => {
  it('2,5 / 2.5 / 1,5 ⇒ báo; bản cũ bỏ dấu nên đọc thành 25 và 15', async () => {
    const d = DOORS.find(x => x.name === 'Vị trí')!
    for (const v of [2.5, '2,5', '2.5', '1,5']) { expect(await run(d, { 'Sức chứa': v }, true), String(v)).toMatch(/sức chứa phải là số nguyên/i); await run(d, { 'Sức chứa': v }, false); expect(h.db.writes, String(v)).toEqual([]) }
  })
})
