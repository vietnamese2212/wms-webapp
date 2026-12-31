// Cột của file Excel Mã hàng: MỘT danh sách cho cả file mẫu lẫn file xuất, nên xuất ra, sửa rồi nhập lại được (user 31/12).
// Máy chủ đọc theo tên cột (M_FIELDS ở materialController).
import type { Material } from '@/types'

type Cell = string | number
export type MaterialCol = { key: string; label: string; get: (m: Material, codeOf: (id: string) => string) => Cell | null | undefined }
const flag = (v: unknown) => (v ? 1 : 0)

export function materialColumns(o: { batchPrefix: boolean; dich: boolean }): MaterialCol[] {
  return [
    { key: 'material_code',        label: 'Mã hàng *',       get: m => m.material_code },
    { key: 'material_description', label: 'Tên hàng *',      get: m => m.material_description },
    { key: 'category',             label: 'Loại hàng *',     get: m => m.category },
    { key: 'cartons_per_pallet',   label: 'Thùng/Pallet *',  get: m => m.cartons_per_pallet },
    // mã cân / đong giữ quy cách gợi ý ở pack_unit / pack_size nhưng khai cùng hai cột này, như form
    { key: 'units_per_carton',     label: 'Đv/Thùng',        get: m => m.units_per_carton ?? m.pack_size },
    { key: 'pallet_per_ea',        label: 'Pallet/EA',       get: m => m.pallet_per_ea },
    { key: 'weight_kg',            label: 'KL (kg)',         get: m => m.weight_kg },
    { key: 'shelf_life_days',      label: 'HSD (ngày)',      get: m => m.shelf_life_days },
    { key: 'product_type',         label: 'Loại SP',         get: m => m.product_type },
    { key: 'custom_short_name',    label: 'Tên rút gọn',     get: m => m.custom_short_name },
    { key: 'notes',                label: 'Ghi chú',         get: m => m.notes },
    ...(o.batchPrefix ? [{ key: 'batch_prefix', label: 'Mã tắt (mã lô)', get: (m: Material) => m.batch_prefix }] : []),
    { key: 'carton_length_mm',     label: 'Thùng dài (mm)',  get: m => m.carton_length_mm },
    { key: 'carton_width_mm',      label: 'Thùng rộng (mm)', get: m => m.carton_width_mm },
    { key: 'carton_height_mm',     label: 'Thùng cao (mm)',  get: m => m.carton_height_mm },
    { key: 'max_stack_layers',     label: 'Số lớp tối đa',   get: m => m.max_stack_layers },
    { key: 'stack_on_top',         label: 'Xếp trên hàng khác (1/0)', get: m => flag(m.stack_on_top) },
    { key: 'base_unit',            label: 'Base Unit *',     get: m => m.base_unit },
    { key: 'entry_unit',           label: 'Entry Unit',      get: m => m.entry_unit ?? m.pack_unit },
    { key: 'no_qr_tracking',       label: 'Không quản QR (1/0)',    get: m => flag(m.no_qr_tracking) },
    { key: 'is_non_stock',         label: 'Mã phi hàng hóa (1/0)',  get: m => flag(m.is_non_stock) },
    { key: 'is_pallet_carrier',    label: 'Pallet mang hàng (1/0)', get: m => flag(m.is_pallet_carrier) },
    { key: 'loose_stack_layers',   label: 'Chồng xá (lớp)',  get: m => m.loose_stack_layers },
    { key: 'is_semi_finished',     label: 'Bán thành phẩm (1/0)',   get: m => flag(m.is_semi_finished) },
    // Bốn cột MES chỉ người có quyền "Khai mã dịch" mới nạp được, nên file của người khác không có. Cờ tắt để trống.
    ...(o.dich ? [
      { key: 'liters_per_kg',    label: '1 KG = ? L',              get: (m: Material) => m.liters_per_kg },
      { key: 'dich_parent_code', label: 'Mã dịch của mã BTP',      get: (m: Material, codeOf: (id: string) => string) => (m.dich_parent_id ? codeOf(m.dich_parent_id) : '') },
      { key: 'dich_default',     label: 'Mã dịch mặc định (1/0)',  get: (m: Material) => (m.dich_default ? 1 : '') },
      { key: 'dich_required',    label: 'Yêu cầu mẻ dịch (1/0)',   get: (m: Material) => (m.dich_required ? 1 : '') },
    ] : []),
    { key: 'is_active',            label: 'Trạng thái',      get: m => (m.is_active ? 'Đang dùng' : 'Đã ẩn') },
  ]
}

export function materialRows(rows: Material[], cols: MaterialCol[], codeOf: (id: string) => string): Cell[][] {
  return rows.map(m => cols.map(c => c.get(m, codeOf) ?? ''))
}
