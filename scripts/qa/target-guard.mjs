// Đích bắn của bộ QA. Mặc định là app chạy TẠI MÁY, không phải Vercel Preview.
//
// Lý do (10/12/2026): hai tài khoản Vercel gói Hobby đã bị tạm dừng (27/11, 10/12) vì hết hạn mức CPU
// hàm; người dùng chỉ thao tác vài lần mỗi ngày, phần lớn tải là các gói QA / Playwright bắn vào Preview.
// Một lần tạm dừng đánh sập mọi dự án trong nhóm Vercel cho tới khi kỳ 30 ngày quay vòng.
//
// Muốn bắn vào Preview (lượt nghiệm thu cuối, vài request; hoặc workflow CI chạy tay) phải nói rõ:
// QA_BASE_URL=<url Preview> QA_ALLOW_PREVIEW=1.
export function qaTarget(localDefault) {
  const url = process.env.QA_BASE_URL || localDefault
  if (/\.vercel\.app/i.test(url) && process.env.QA_ALLOW_PREVIEW !== '1') {
    console.error(
      `QA dừng: đích ${url} là Vercel Preview. Bộ QA mặc định chạy vào app tại máy ` +
      `(cd backend && npm run dev). Muốn bắn vào Preview thật sự thì đặt thêm QA_ALLOW_PREVIEW=1.`)
    process.exit(2)
  }
  return url
}
