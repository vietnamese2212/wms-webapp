// HẾT PHIÊN KHI ĐANG NHẬP DỞ (23/12/2026, người dùng duyệt): không đá về trang đăng nhập — hỏi mật khẩu ngay trên form, phần đã gõ còn nguyên.
// Không có form nào đang nhập dở thì vẫn về trang đăng nhập như cũ (máy dùng chung: không để dữ liệu người trước nằm trên màn).
import { hasUnsaved } from '@/lib/backStack'

let show: (() => void) | null = null
let open = false
export const setReloginHost = (f: (() => void) | null) => { show = f; if (!f) open = false }
export const reloginDone = () => { open = false }
/** true = đã giữ người dùng ở lại và mở ô đăng nhập lại; false = nơi gọi tự đăng xuất như cũ. Mật khẩu vừa bị đổi thì không giữ. */
export function keepForRelogin(code?: string): boolean {
  if (open) return true            // nhiều lời gọi cùng nhận 401: chỉ một hộp
  if (code === 'PASSWORD_CHANGED' || !show || !hasUnsaved()) return false
  open = true; show()
  return true
}
/** Lời gọi POST chỉ hỏi, không ghi: không tính là đã lưu form. */
const ASK_ONLY = /\/(auth|lookup|lookup-unit|sign|check|preview|fit-check|preview-move|check-scan|stocktake-check)(\/|$)|[?&]preview/
export const isSave = (method?: string, url?: string) => !/^get$/i.test(method ?? 'get') && !ASK_ONLY.test(url ?? '')
