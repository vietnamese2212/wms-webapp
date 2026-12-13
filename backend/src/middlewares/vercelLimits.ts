// GIỚI HẠN VERCEL KHI CHẠY TẠI MÁY (13/12/2026): test tải / dữ liệu lớn chạy vào backend tại máy + DB tại máy
// (scripts/localdb) để không đốt hạn mức Vercel / Supabase. Vercel có hai giới hạn mà máy không có: phản hồi
// tối đa 4,5 MB và mỗi lượt gọi tối đa 60 giây (maxDuration). Chỉ bật khi LOCAL_VERCEL_LIMITS=1 — trên Vercel
// không bao giờ đặt cờ này nên middleware là no-op. Vượt giới hạn ⇒ trả lỗi giống Vercel để test đỏ đúng chỗ.
import type { Request, Response, NextFunction } from 'express'

const MAX_BYTES = 4.5 * 1024 * 1024
const MAX_MS = 60_000

export function vercelLimits(req: Request, res: Response, next: NextFunction) {
  if (process.env.LOCAL_VERCEL_LIMITS !== '1') return next()
  const started = Date.now()
  const timer = setTimeout(() => {
    console.warn(`[vercel-limit] ${req.method} ${req.originalUrl} quá ${MAX_MS / 1000} giây`)
    if (!res.headersSent) res.status(504).json({ success: false, error: { code: 'FUNCTION_INVOCATION_TIMEOUT', message: 'Quá 60 giây (giới hạn Vercel)' } })
  }, MAX_MS)
  res.on('finish', () => clearTimeout(timer))
  res.on('close', () => clearTimeout(timer))

  const send = res.send.bind(res)
  res.send = ((body?: unknown) => {
    const bytes = typeof body === 'string' || Buffer.isBuffer(body) ? Buffer.byteLength(body as string) : 0
    res.setHeader('X-Local-Duration-Ms', String(Date.now() - started))
    if (bytes > MAX_BYTES) {
      console.warn(`[vercel-limit] ${req.method} ${req.originalUrl} trả ${(bytes / 1048576).toFixed(1)} MB > 4,5 MB`)
      res.status(500).setHeader('content-type', 'application/json')
      return send(JSON.stringify({ success: false, error: { code: 'FUNCTION_PAYLOAD_TOO_LARGE', message: `Phản hồi ${(bytes / 1048576).toFixed(1)} MB vượt 4,5 MB (giới hạn Vercel)` } }))
    }
    return send(body as never)
  }) as Response['send']
  next()
}
