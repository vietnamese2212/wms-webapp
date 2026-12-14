// Nạp TRƯỚC mọi script chạy qua scripts/localdb/qa.mjs (`node --import`): chỉ cho kết nối mạng vào máy này.
// Lý do (14/12): script kiểm thử tự viết (của Gemini, của phiên khác) không nhất thiết import lib.mjs, nên chốt
// fetch trong target-guard không phủ được. Chốt ở tầng socket thì fetch, http(s), pg, WebSocket đều đi qua.
// Lời gọi ra ngoài ⇒ ném lỗi + exit code 2, không âm thầm tốn hạn mức Supabase / Vercel.
import net from 'node:net'
import { installLocalOnlyGuard } from '../qa/target-guard.mjs'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', ''])
const realConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  // net.connect() gọi socket.connect với MẢNG đã chuẩn hoá [options, cb] — bóc ra trước
  const a0 = Array.isArray(args[0]) ? args[0][0] : args[0]
  let host
  if (a0 && typeof a0 === 'object') host = a0.path ? '' : (a0.host ?? 'localhost')
  else if (typeof a0 === 'number' || /^\d+$/.test(String(a0))) host = typeof args[1] === 'string' ? args[1] : 'localhost'
  else host = ''   // đường IPC / named pipe
  if (!LOOPBACK.has(String(host).toLowerCase())) {
    const msg = `[net-guard] chặn kết nối ra máy ngoài (${host}). Chạy tại máy thì chỉ được gọi localhost — ` +
      'Supabase / Vercel thật không được đụng tới (xem GEMINI.md).'
    console.error(`  ✗ ${msg}`)
    process.exitCode = 2
    throw new Error(msg)
  }
  return realConnect.apply(this, args)
}
installLocalOnlyGuard()
