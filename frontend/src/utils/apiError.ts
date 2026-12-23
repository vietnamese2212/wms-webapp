/** Câu lỗi để hiện cho người dùng: ưu tiên câu tiếng Việt của máy chủ. `String(e.message)` của axios chỉ là
 *  "Request failed with status code 409" — người dùng không biết phải làm gì. */
export function apiErrorMessage(e: unknown, fallback = 'Không thực hiện được — thử lại'): string {
  const ax = e as { response?: { data?: { error?: { message?: string } } }; code?: string; message?: string } | null
  const server = ax?.response?.data?.error?.message
  if (server) return server
  // lỗi do app tự ném (mất mạng, kiểm tại chỗ) đã là tiếng Việt; lỗi axios không có phản hồi thì nói thẳng là mạng
  if (ax?.response || /^(Request failed|Network Error|timeout of)/i.test(String(ax?.message ?? ''))) return ax?.response ? fallback : 'Không kết nối được máy chủ — kiểm tra mạng rồi thử lại'
  return ax?.message || fallback
}

/** Mã lỗi của máy chủ (vd QUIZ_STALE) để màn hình xử lý riêng từng trường hợp; không có thì undefined. */
export const apiErrorCode = (e: unknown): string | undefined => (e as { response?: { data?: { error?: { code?: string } } } } | null)?.response?.data?.error?.code
