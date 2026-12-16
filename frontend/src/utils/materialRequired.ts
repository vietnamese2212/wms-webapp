// MIRROR của backend/src/utils/materialRequired.ts — ô BẮT BUỘC của một mã hàng (C125). Test gác hai bản khớp nhau:
// backend/tests/mirror/materialRequired.mirror.test.ts. Sửa luật thì sửa CẢ HAI bản và hàm SQL materials_page / materials_summary
// (cột is_incomplete — migration 20261216mc).
//
// 16/12: danh mục Mã hàng tô đỏ "Thiếu thông tin" bằng một hàm riêng thiếu các nhánh miễn của luật này — mã phi hàng hoá, mã bán
// thành phẩm, mã pallet mang hàng bị báo thiếu Loại hàng / Thùng-Pallet / HSD / Pallet-EA mà form Thêm mã hàng không đòi.
import { needsShelfLife, needsPalletPerEa, type WhTypeMetaMap } from './cargoCategory'

export interface MaterialRequiredInput {
  category?: string | null
  base_unit?: string | null
  cartons_per_pallet?: number | null
  shelf_life_days?: number | null
  pallet_per_ea?: number | null
  is_non_stock?: boolean | null
  is_semi_finished?: boolean | null
  is_pallet_carrier?: boolean | null
}
/** Luật HSD / Pallet-EA của Loại kho: sl = bắt HSD, pe = bắt Pallet/EA */
export type CategoryRule = { sl: boolean; pe: boolean }

/** Danh sách ô còn thiếu (rỗng = đủ), tên ô đúng như trên form / file mẫu */
export function materialMissingFields(m: MaterialRequiredInput, rule: CategoryRule | undefined): string[] {
  if (m.is_non_stock || m.is_semi_finished) return []
  const miss: string[] = []
  if (!m.category) miss.push('Loại hàng')
  if (!String(m.base_unit ?? '').trim()) miss.push('Base Unit')
  if (!(Number(m.cartons_per_pallet) > 0)) miss.push('Thùng/Pallet')
  if (!m.is_pallet_carrier && m.category && rule?.sl && m.shelf_life_days == null) miss.push('HSD (ngày)')
  if (!m.is_pallet_carrier && m.category && rule?.pe && m.pallet_per_ea == null) miss.push('Pallet/EA')
  return miss
}

/** Luật HSD / Pallet-EA của một Loại kho từ meta (cờ của loại, chưa khai cờ thì theo danh sách cũ — như getMaterialCategoryRules). */
export function categoryRuleOf(category: string | null | undefined, metaMap?: WhTypeMetaMap): CategoryRule {
  return { sl: needsShelfLife(category, metaMap), pe: needsPalletPerEa(category, metaMap) }
}
