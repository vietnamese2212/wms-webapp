// Cặp Entry / Base của Mã hàng — MỘT luật cho form sửa mã và nạp Excel (16/12).
// Lỗi cũ: nạp Excel tự tính giá trị hiệu lực từ entry_unit / units_per_carton THÔ, bỏ qua quy cách gợi ý (pack_unit / pack_size) mà
// form đọc qua declaredEntry. Mã KG có quy cách BAO 20:
//  (a) file điền Entry Unit = BAO, bỏ trống Đv/Thùng ⇒ báo "phải điền Đv/Thùng" oan (form thì cho qua);
//  (b) file đổi Base Unit thành BAO, bỏ trống Entry ⇒ lọt kiểm rồi ghi base = entry = BAO (form thì chặn "Entry phải KHÁC Base").
// Test chạy CHÍNH hai cửa trên DB giả và đòi cùng kết quả.
import { describe, it, expect, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'
import { effectiveEntryPair, entryPairError } from '../../src/utils/materialUnits'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const USER = { is_superadmin: true, warehouse_scope: 'NATIONAL', name: 'T' }
const SUGAR = {
  id: 'k1', material_code: 'K1', material_description: 'Đường trắng', short_name: 'Đường trắng [ K1]', custom_short_name: null,
  category: 'TP', product_type: null, base_unit: 'KG', entry_unit: null, units_per_carton: null, pack_unit: 'BAO', pack_size: 20,
  cartons_per_pallet: 1000, cartons_per_pallet_mn: null, warehouse_pallet_overrides: [], pallet_per_ea: null, shelf_life_days: 365,
  weight_kg: null, notes: null, batch_prefix: null, carton_length_mm: null, carton_width_mm: null, carton_height_mm: null,
  max_stack_layers: null, loose_stack_layers: null, stack_on_top: false, no_qr_tracking: false, is_non_stock: false,
  is_pallet_carrier: false, is_semi_finished: false, liters_per_kg: null, dich_parent_id: null, dich_default: false, dich_required: false,
  is_active: true,
}

function freshDb() {
  h.db = fakeDb({
    Material: [{ ...SUGAR }],
    LookupValue: [
      { type: 'warehouse_type', value: 'TP', meta: {} },
      { type: 'unit_of_measure', value: 'KG', meta: { measure: true } },
      { type: 'unit_of_measure', value: 'BAO', meta: {} },
    ],
    SystemSetting: [],
  })
}

async function viaFile(aoa: unknown[][]) {
  freshDb()
  const { uploadExcel } = await import('../../src/controllers/masterdata/materialController')
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'S')
  const { req, res } = fakeReqRes({ file: { buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) }, user: USER })
  await uploadExcel(req, res)
  const r = res as unknown as { statusCode: number; body: { data?: { errors: string[] } } }
  return { errors: r.body.data?.errors ?? [], row: h.db.tables.Material[0] }
}

async function viaForm(body: Record<string, unknown>) {
  freshDb()
  const { updateMaterial } = await import('../../src/controllers/masterdata/materialController')
  const { req, res } = fakeReqRes({ params: { id: 'k1' }, body, user: USER })
  await updateMaterial(req, res)
  const r = res as unknown as { statusCode: number; body: { error?: { message: string } } }
  return { status: r.statusCode, message: r.body.error?.message ?? '', row: h.db.tables.Material[0] }
}

describe('cặp Entry / Base: nạp Excel kiểm như form (mã KG có quy cách gợi ý BAO 20)', () => {
  it('(a) file điền Entry Unit = BAO, bỏ trống Đv/Thùng ⇒ hệ số lấy từ quy cách đang có, không báo lỗi (form cũng cho qua)', async () => {
    const file = await viaFile([['Mã hàng', 'Entry Unit'], ['K1', 'BAO']])
    expect(file.errors).toEqual([])
    expect(file.row).toMatchObject({ base_unit: 'KG', entry_unit: null, units_per_carton: null, pack_unit: 'BAO', pack_size: 20 })
    const form = await viaForm({ entry_unit: 'BAO' })
    expect(form.status).toBe(200)
    expect(form.row).toMatchObject({ base_unit: 'KG', entry_unit: null, pack_unit: 'BAO', pack_size: 20 })
  })

  it('(b) file đổi Base Unit thành BAO, bỏ trống Entry ⇒ chặn "Entry phải KHÁC Base", không ghi (form cũng chặn)', async () => {
    const file = await viaFile([['Mã hàng', 'Base Unit'], ['K1', 'BAO']])
    expect(file.errors.length).toBe(1)
    expect(file.errors[0]).toMatch(/KHÁC Base/)
    expect(file.row).toMatchObject({ base_unit: 'KG', entry_unit: null, pack_unit: 'BAO', pack_size: 20 })
    const form = await viaForm({ base_unit: 'BAO' })
    expect(form.status).toBe(400)
    expect(form.message).toMatch(/KHÁC Base/)
  })
})

describe('effectiveEntryPair / entryPairError — hàm thuần', () => {
  const cur = { base_unit: 'KG', entry_unit: null, units_per_carton: null, pack_unit: 'BAO', pack_size: 20 }
  it('ô không khai (undefined) giữ bản đang có, đọc cả quy cách gợi ý', () => {
    expect(effectiveEntryPair({}, cur)).toEqual({ entry: 'BAO', factor: 20, base: 'KG' })
    expect(effectiveEntryPair({ entry: ' bao ' }, cur)).toEqual({ entry: 'BAO', factor: 20, base: 'KG' })
  })
  it('null / chuỗi rỗng = xoá', () => {
    expect(effectiveEntryPair({ entry: null, factor: '' }, cur)).toEqual({ entry: null, factor: null, base: 'KG' })
  })
  it('mã mới (không có bản đang có)', () => {
    expect(effectiveEntryPair({ entry: 'thung', factor: '12', base: 'hop' }, null)).toEqual({ entry: 'THUNG', factor: 12, base: 'HOP' })
  })
  it('luật: Entry đòi hệ số > 0, Entry khác Base', () => {
    expect(entryPairError({ entry: 'THUNG', factor: null, base: 'HOP' })).toBe('factor')
    expect(entryPairError({ entry: 'THUNG', factor: 0, base: 'HOP' })).toBe('factor')
    expect(entryPairError({ entry: 'HOP', factor: 12, base: 'HOP' })).toBe('same')
    expect(entryPairError({ entry: 'THUNG', factor: 12, base: 'HOP' })).toBeNull()
    expect(entryPairError({ entry: null, factor: null, base: 'HOP' })).toBeNull()
  })
})
