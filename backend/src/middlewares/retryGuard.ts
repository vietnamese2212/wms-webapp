import type { NextFunction, Request, Response } from 'express'
import { db } from '../lib/supabase'
import type { Json } from '../types/database'

// CHỐNG GHI HAI LẦN KHI BẤM LẠI SAU RỚT MẠNG (23/12/2026) — migration 20261223a.
// Trình duyệt gắn X-Idem-Key cho mỗi lệnh ghi (frontend/src/api/retryGuard.ts). Lượt không nhận được trả lời thì lần bấm lại
// cùng nội dung mang ĐÚNG mã cũ kèm X-Idem-Retry: 1.
//  · MỌI lượt hỏi mã TRƯỚC khi xử lý: chỉ lượt ghi được mã mới chạy, xong thì lưu trả lời rồi mới gửi ra; mã đã xong ⇒ phát lại
//    trả lời cũ (X-Idem-Replayed: 1). Trước 02/01/2027 lượt đầu chạy song song với việc ghi mã: máy chủ nhận lượt đầu còn đang
//    khởi động thì lượt bấm lại sang máy chủ khác ghi mã trước, cả hai cùng trừ tồn (C238).
// Bảng lỗi / chưa có migration ⇒ chạy như cũ: lưới này không được làm hỏng một lệnh ghi bình thường.
// Không gắn mã ⇒ hành vi cũ (máy quét, ERP, bộ kiểm).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_KEEP = 64_000          // trả lời lớn hơn thì chỉ nhớ "đã xong"
const END_WAIT_MS = 2_000        // DB chậm thì vẫn trả lời người dùng
type Begin = { state: 'new' | 'done' | 'running' | 'unknown' | 'mismatch'; status?: number; response?: unknown }

async function begin(key: string, user: string, route: string): Promise<Begin> {
  try {
    const { data, error } = await db.rpc('api_retry_begin', { p_key: key, p_user: user, p_route: route })
    if (error || !data) return { state: 'new' }
    return data as unknown as Begin
  } catch { return { state: 'new' } }
}

export async function retryGuard(req: Request, res: Response, next: NextFunction) {
  const key = req.get('x-idem-key') ?? '', user = req.user?.sub
  if (!user || req.method === 'GET' || !UUID.test(key)) return next()
  const route = `${req.method} ${req.originalUrl.split('?')[0]}`.slice(0, 300)
  const b = await begin(key, user, route)
  const refuse = (code: string, message: string) => res.status(409).json({ success: false, error: { code, message } })
  if (b.state === 'done') { res.set('X-Idem-Replayed', '1'); return res.status(b.status ?? 200).json(b.response ?? { success: true, data: null }) }
  if (b.state === 'running') return refuse('RETRY_RUNNING', 'Lượt gửi trước vẫn đang xử lý. Chờ vài giây rồi bấm lại.')
  if (b.state === 'unknown') return refuse('RETRY_UNKNOWN', 'Lượt gửi trước bị ngắt giữa chừng. Tải lại màn, kiểm xem đã ghi chưa rồi mới làm lại.')
  if (b.state === 'mismatch') return refuse('RETRY_MISMATCH', 'Lượt gửi lại không khớp lượt trước. Tải lại màn rồi thử lại.')

  const send = res.json.bind(res)
  let captured = false
  res.json = (body: unknown) => {
    if (captured) return res         // handler ném lỗi sau khi đã trả lời ⇒ giữ trả lời đầu
    captured = true
    const status = res.statusCode
    const small = status < 300 && JSON.stringify(body ?? null).length <= MAX_KEEP
    const keep = (small ? body ?? null : null) as Json
    const save = Promise.resolve(db.rpc('api_retry_end', { p_key: key, p_user: user, p_status: status, p_response: keep })).then(() => undefined, () => undefined)
    let timer: NodeJS.Timeout | undefined
    void Promise.race([save, new Promise<void>(r => { timer = setTimeout(r, END_WAIT_MS) })])
      .then(() => { clearTimeout(timer); if (!res.headersSent) { res.status(status); send(body) } })
    return res
  }
  next()
}
