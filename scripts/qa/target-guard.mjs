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

// Chế độ DB tại máy (scripts/localdb, QA_LOCALDB=1): lượt chạy KHÔNG được chạm Supabase hay Vercel.
// Gói nào còn tự đọc khoá staging (frontend/.env, backend/.env) mà quên đi qua ENV của lib.mjs thì
// lời gọi ra máy ngoài sẽ dừng ngay và báo đỏ, thay vì âm thầm tốn hạn mức staging.
export const LOCAL_MODE = process.env.QA_LOCALDB === '1'
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
function assertLoopback(raw, kind) {
  let host = ''
  try { host = new URL(String(raw?.url ?? raw)).hostname } catch { return }
  if (!LOOPBACK.has(host)) {
    const msg = `QA_LOCALDB=1 chặn ${kind} ra máy ngoài (${host}). Chạy tại máy thì mọi lời gọi phải vào ` +
      `localhost — gói này còn đọc khoá staging ở đâu đó, hãy cho nó đi qua ENV của lib.mjs.`
    console.error(`  ✗ ${msg}`)
    process.exitCode = 2
    throw new Error(msg)
  }
}
export function installLocalOnlyGuard() {
  if (!LOCAL_MODE || globalThis.__qaLocalGuard) return
  globalThis.__qaLocalGuard = true
  const realFetch = globalThis.fetch
  globalThis.fetch = (input, init) => { assertLoopback(input, 'fetch'); return realFetch(input, init) }
  if (globalThis.WebSocket) {
    const RealWS = globalThis.WebSocket
    globalThis.WebSocket = class extends RealWS {
      constructor(url, ...rest) { assertLoopback(url, 'WebSocket'); super(url, ...rest) }
    }
  }
}
