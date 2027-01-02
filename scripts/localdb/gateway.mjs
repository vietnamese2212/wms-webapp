// Cổng giả Supabase tại máy: /rest/v1/* → PostgREST. Storage / realtime không có tại máy ⇒ trả 501 rõ ràng.
// Đếm lượt gọi + byte trả về để test đo "tốn bao nhiêu" thay cho số giây (máy này mạnh hơn máy staging nhiều).
import http from 'node:http'
import { PGRST_PORT, API_PORT } from './lib.mjs'
const stats = { calls: 0, bytes: 0, since: Date.now() }
http.createServer((req, res) => {
  if (req.url === '/__stats') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(stats)) }
  if (req.url === '/__stats/reset') { Object.assign(stats, { calls: 0, bytes: 0, since: Date.now() }); return res.end('ok') }
  if (!req.url.startsWith('/rest/v1')) { res.writeHead(501, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ message: `localdb: ${req.url.split('?')[0]} không có tại máy (chỉ có /rest/v1)` })) }
  const up = http.request({ host: '127.0.0.1', port: PGRST_PORT, method: req.method, path: req.url.slice('/rest/v1'.length) || '/', headers: { ...req.headers, host: `127.0.0.1:${PGRST_PORT}` } }, (r) => {
    stats.calls++
    res.writeHead(r.statusCode, r.headers)
    r.on('data', (c) => { stats.bytes += c.length })
    r.pipe(res)
  })
  up.on('error', (e) => { if (res.headersSent) return res.destroy(); res.writeHead(502); res.end(String(e.message)) })   // đứt giữa chừng: cắt, không viết tiêu đề lần hai (từng làm chết cả cổng)
  req.pipe(up)
}).listen(API_PORT, '127.0.0.1', () => console.log(`gateway :${API_PORT} → PostgREST :${PGRST_PORT}`))
