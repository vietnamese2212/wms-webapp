// Form Thêm / Sửa Mã hàng (pages/masterdata/Materials.tsx) — trạng thái các ô chữ và phần payload dựng từ chúng.
//
// 16/12: ô để trống phải gửi null (= xoá), không gửi undefined. Bản cũ gửi `|| undefined` / `?? undefined` cho Tên rút gọn, Loại hàng,
// Loại SP, Đv/Thùng, Pallet/EA, KL, HSD, Mã cũ, Mã tắt, Ghi chú: JSON bỏ hẳn khoá undefined nên API sửa mã hiểu là "không đổi" —
// người dùng xoá trắng ô rồi Lưu, màn báo thành công mà giá trị cũ vẫn nằm nguyên. Thùng/Pallet để trống gửi Number('') = 0 cho mã
// phi hàng hoá. Backend (createMaterial / updateMaterial) nhận null cho mọi ô dưới đây. Hàm thuần — test ở backend/tests/unit.
import { parseDecimalInput, type DecSep } from './decimalSep'

export const EMPTY_MATERIAL_FORM = {
  material_code: '',
  material_description: '',
  custom_short_name: '',
  category: '',
  product_type: '',
  cartons_per_pallet: '',
  units_per_carton: '',
  pallet_per_ea: '',
  base_unit: '',
  entry_unit: '',
  weight_kg: '',
  shelf_life_days: '',
  carton_length_mm: '',
  carton_width_mm: '',
  carton_height_mm: '',
  max_stack_layers: '',
  loose_stack_layers: '',
  old_code: '',
  batch_prefix: '',
  notes: '',
}
export type MaterialFormState = typeof EMPTY_MATERIAL_FORM

const textOrNull = (v: string): string | null => v.trim() || null
const codeOrNull = (v: string): string | null => v.trim().toUpperCase() || null
const numOrNull = (v: string): number | null => (v ? Number(v) : null)

/** Phần payload tạo / sửa mã đến từ các ô chữ của form. Ô trống ⇒ null (xoá), không bao giờ undefined. */
export function materialFormFields(form: MaterialFormState, decSep: DecSep) {
  return {
    material_description: form.material_description.trim(),
    custom_short_name:    textOrNull(form.custom_short_name),
    category:             form.category || null,
    product_type:         textOrNull(form.product_type),
    cartons_per_pallet:   numOrNull(form.cartons_per_pallet),
    units_per_carton:     numOrNull(form.units_per_carton),
    pallet_per_ea:        parseDecimalInput(form.pallet_per_ea, decSep),
    base_unit:            codeOrNull(form.base_unit),
    entry_unit:           codeOrNull(form.entry_unit),
    weight_kg:            parseDecimalInput(form.weight_kg, decSep),
    shelf_life_days:      numOrNull(form.shelf_life_days),
    carton_length_mm:     parseDecimalInput(form.carton_length_mm, decSep),
    carton_width_mm:      parseDecimalInput(form.carton_width_mm, decSep),
    carton_height_mm:     parseDecimalInput(form.carton_height_mm, decSep),
    max_stack_layers:     numOrNull(form.max_stack_layers),
    loose_stack_layers:   numOrNull(form.loose_stack_layers),
    old_code:             textOrNull(form.old_code),
    batch_prefix:         codeOrNull(form.batch_prefix),
    notes:                textOrNull(form.notes),
  }
}
