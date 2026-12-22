// VỊ TRÍ CÓ NHẬN LOẠI KHO CỦA HÀNG KHÔNG — một luật cho mọi cửa đưa hàng vào ô: quét nhập / đổi vị trí phiếu / nhận trả · chuyển vị trí /
// đổi ô khi kiểm kê / Tối ưu vị trí · dồn · tách · upload tồn · Fill · máy lập việc hạ hàng xuống ô nhặt lẻ.
// Trước 22/12 chỉ cửa nhập và Fill kiểm: chuyển vị trí đưa được nguyên liệu vào ô thành phẩm, Việc cần làm đưa hàng lạnh vào ô nhặt lẻ hàng
// thường. Rỗng ở bên nào cũng cho qua (ô chưa khai loại = dùng chung; hàng chưa khai loại = không kết luận).
export function locationTakesCategory(locCats: string[] | null | undefined, category: string | null | undefined): boolean {
  if (!locCats?.length || !category) return true
  return locCats.includes(category)
}

export const LOCATION_CATEGORY_CODE = 'LOCATION_CATEGORY_MISMATCH'
export function locationCategoryError(
  loc: { location_code?: string | null; categories?: string[] | null } | null | undefined, category: string | null | undefined, what = 'loại hàng',
): string | null {
  if (locationTakesCategory(loc?.categories, category)) return null
  return `Vị trí ${loc?.location_code ?? ''} thuộc loại "${(loc?.categories ?? []).join(', ')}" — không khớp ${what} "${category}". Chọn vị trí đúng loại.`
}
