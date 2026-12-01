// C152 (1/12): khung chờ lúc tải chunk của trang vẽ MỘT THẺ TRẮNG LƠ LỬNG giữa màn (user: "mở các module thấy một vạt trắng ở nửa màn").
// Khung chờ phải dùng đúng khung của trang danh sách: thẻ trắng phủ kín vùng nội dung (h-full + flex-1), không tự đặt lề / thẻ riêng.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'

describe('PageFallback — khung chờ trùng khung trang', () => {
  const src = readFileSync(path.join(__dirname, '../../../frontend/src/components/shared/PageFallback.tsx'), 'utf8')
  it('khung ngoài giống trang danh sách: flex-col h-full sm:p-3 → thẻ trắng flex-1', () => {
    expect(src).toMatch(/className="flex flex-col h-full sm:p-3"/)
    expect(src).toMatch(/flex flex-col flex-1 min-h-0 overflow-hidden bg-white sm:rounded-xl/)
  })
  it('không còn thẻ trắng rời đặt giữa nền xám', () => expect(src).not.toMatch(/p-4 sm:p-6 space-y-4/))
})
