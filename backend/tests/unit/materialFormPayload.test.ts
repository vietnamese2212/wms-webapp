// Form Thêm / Sửa Mã hàng — ô để trống phải gửi null (xoá), không gửi undefined (16/12).
// Lỗi cũ: payload gửi `|| undefined` / `?? undefined` cho Tên rút gọn, Loại hàng, Loại SP, Đv/Thùng, Pallet/EA, KL, HSD, Mã cũ,
// Mã tắt, Ghi chú ⇒ JSON bỏ khoá ⇒ API sửa mã hiểu là "không đổi": xoá trắng ô rồi Lưu thì báo thành công mà giá trị cũ vẫn nguyên.
// Thùng/Pallet để trống gửi Number('') = 0 với mã phi hàng hoá.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EMPTY_MATERIAL_FORM, materialFormFields } from '../../../frontend/src/utils/materialForm'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const CLEARABLE = ['custom_short_name', 'category', 'product_type', 'cartons_per_pallet', 'units_per_carton', 'pallet_per_ea',
  'weight_kg', 'shelf_life_days', 'old_code', 'batch_prefix', 'notes'] as const

describe('materialFormFields — payload từ ô chữ của form Mã hàng', () => {
  it('ô trống ⇒ null (khoá còn nguyên sau JSON), không bao giờ undefined; Thùng/Pallet trống ⇒ null, không phải 0', () => {
    const out = materialFormFields({ ...EMPTY_MATERIAL_FORM, material_description: ' Nước mắm ' }, '.')
    const wire = JSON.parse(JSON.stringify(out)) as Record<string, unknown>
    for (const k of CLEARABLE) {
      expect(k in wire, `${k} bị JSON bỏ (undefined)`).toBe(true)
      expect(wire[k], k).toBeNull()
    }
    for (const [k, v] of Object.entries(out)) expect(v, k).not.toBeUndefined()
    expect(out.material_description).toBe('Nước mắm')
  })

  it('ô có giá trị: số kiểu dấu phẩy, mã viết hoa, chữ bỏ khoảng trắng', () => {
    const out = materialFormFields({
      ...EMPTY_MATERIAL_FORM, material_description: 'Đường', custom_short_name: ' Đường TT ', category: 'FG01', product_type: ' SP ',
      cartons_per_pallet: '50', units_per_carton: '20', pallet_per_ea: '0,02', base_unit: ' kg ', entry_unit: 'bao', weight_kg: '20,5',
      shelf_life_days: '365', old_code: ' C1 ', batch_prefix: 'dt', notes: ' ghi chú ', max_stack_layers: '4',
    }, ',')
    expect(out).toMatchObject({
      custom_short_name: 'Đường TT', category: 'FG01', product_type: 'SP', cartons_per_pallet: 50, units_per_carton: 20,
      pallet_per_ea: 0.02, base_unit: 'KG', entry_unit: 'BAO', weight_kg: 20.5, shelf_life_days: 365, old_code: 'C1',
      batch_prefix: 'DT', notes: 'ghi chú', max_stack_layers: 4, loose_stack_layers: null,
    })
  })

  it('API sửa mã nhận null: xoá trắng các ô ⇒ DB về null, tên ngắn dựng lại từ Tên hàng', async () => {
    h.db = fakeDb({
      Material: [{
        id: 'm1', material_code: 'M001', material_description: 'Cũ', short_name: 'Tên riêng [001]', custom_short_name: 'Tên riêng',
        category: 'FG01', product_type: 'SP', base_unit: 'HOP', entry_unit: null, units_per_carton: null, pack_unit: null, pack_size: null,
        cartons_per_pallet: 10, cartons_per_pallet_mn: null, warehouse_pallet_overrides: [], pallet_per_ea: 0.1, weight_kg: 2,
        shelf_life_days: 90, old_code: 'OLD', batch_prefix: 'AB', notes: 'ghi chú', is_semi_finished: false, is_non_stock: false,
        is_pallet_carrier: false, liters_per_kg: null,
      }],
      LookupValue: [{ type: 'warehouse_type', value: 'FG01', meta: {} }],
    })
    const { updateMaterial } = await import('../../src/controllers/masterdata/materialController')
    const body = materialFormFields({ ...EMPTY_MATERIAL_FORM, material_description: 'Nước mắm', category: 'FG01', base_unit: 'HOP', cartons_per_pallet: '10' }, '.')
    const { req, res } = fakeReqRes({ params: { id: 'm1' }, body, user: { is_superadmin: true, warehouse_scope: 'NATIONAL', name: 'T' } })
    await updateMaterial(req, res)
    expect((res as unknown as { statusCode: number }).statusCode).toBe(200)
    expect(h.db.tables.Material[0]).toMatchObject({
      material_description: 'Nước mắm', short_name: 'Nước mắm [001]', custom_short_name: null, product_type: null,
      units_per_carton: null, pallet_per_ea: null, weight_kg: null, shelf_life_days: null, old_code: null, batch_prefix: null, notes: null,
    })
  })

  it('màn Mã hàng dựng payload bằng materialFormFields, không còn `undefined` trong payload', () => {
    const src = readFileSync(join(__dirname, '../../../frontend/src/pages/masterdata/Materials.tsx'), 'utf8')
    const start = src.indexOf('const payload = {')
    expect(start, 'không thấy payload của handleSave').toBeGreaterThan(0)
    const block = src.slice(start, src.indexOf('let savedId', start))
    expect(block).toMatch(/\.\.\.materialFormFields\(form, decSep\)/)
    expect(block).not.toMatch(/\bundefined\b/)
  })
})
