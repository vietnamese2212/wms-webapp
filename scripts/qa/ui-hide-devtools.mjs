// Ẩn nút nổi của React Query Devtools khi đo giao diện trên bản dev tại máy (vite).
// Nút này (lớp `tsqd-open-btn-container`, góc phải dưới) chỉ có ở bản dev — bản build không có. Trên điện thoại nó nằm đè ô cuối
// của thanh dưới, nên ui-mobile-sweep báo "nút-bị-che 'Đăng ký' bị che bởi <path>" ở mọi trang (21/12): báo oan, che mất lỗi thật.
export async function hideDevtools(ctx) {
  await ctx.addInitScript(() => {
    const css = '.tsqd-parent-container,.tsqd-open-btn-container{display:none!important}'
    const add = () => { const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s) }
    if (document.head) add(); else document.addEventListener('DOMContentLoaded', add)
  })
}
