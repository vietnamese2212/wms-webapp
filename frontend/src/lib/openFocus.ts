// MỞ FORM / HỘP THOẠI: con trỏ không rơi vào nút ⓘ (28/12). Radix đặt tiêu điểm vào phần tử bấm được ĐẦU TIÊN; form chỉ xem (mọi ô khoá) hoặc
// form có ⓘ đứng trước ô đầu tiên thì đó là ⓘ: máy tính bật chú thích che form, điện thoại hiện khung đen đè lên nhãn.
// Gắn sẵn trong components/ui/sheet.tsx và dialog.tsx; form không phải khai gì. Phần tử đầu không phải ⓘ thì để nguyên cách của Radix.
export function skipInfoFocus(e: Event): void {
  if (e.defaultPrevented) return
  const box = e.currentTarget as HTMLElement
  const list = [...box.querySelectorAll<HTMLElement>('input, select, textarea, button, [tabindex]')]
    .filter(x => x.tabIndex >= 0 && !x.matches(':disabled, input[type=hidden]') && x.getClientRects().length > 0)
  if (!list[0]?.hasAttribute('data-info')) return
  e.preventDefault();
  (list.find(x => !x.hasAttribute('data-info')) ?? box).focus({ preventScroll: true })
}
