// Dùng chung cho cửa nhập Excel DANH MỤC (Mã hàng, NCC, ĐVVT): người dùng tải danh mục về, sửa rồi nhập lại cả file.

/** Ô "Trạng thái": true = đang dùng · false = ngưng · null = để trống (giữ nguyên) · undefined = không hiểu, cửa nạp phải báo lỗi */
export function activeCell(v: unknown): boolean | null | undefined {
  const s = String(v ?? '').trim().toLowerCase().normalize('NFC')
  if (!s) return null
  if (['hoạt động', 'đang hoạt động', 'đang dùng', '1', 'true'].includes(s)) return true
  if (['tạm dừng', 'đã ẩn', 'ẩn', 'ngưng dùng', 'ngừng dùng', '0', 'false'].includes(s)) return false
  return undefined
}

/** Dòng đang dùng trong app mà file không có. Chỉ kể khi file phủ từ một nửa danh mục trở lên: file vài dòng thì vắng là bình thường. */
export function missingFromFile<T>(active: T[], inFile: (x: T) => boolean): T[] {
  const miss = active.filter(x => !inFile(x))
  return miss.length * 2 <= active.length ? miss : []
}
