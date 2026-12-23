import { useEffect } from 'react'
import { holdPageDraft } from '@/lib/backStack'

/** Trang (không phải form trượt / hộp thoại) có thay đổi chưa lưu ⇒ hết phiên thì đăng nhập lại tại chỗ, không mất phần đang gõ (lib/relogin.ts). */
export function usePageDraft(dirty: boolean): void {
  useEffect(() => (dirty ? holdPageDraft() : undefined), [dirty])
}
