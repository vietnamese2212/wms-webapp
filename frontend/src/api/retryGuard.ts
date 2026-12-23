import type { AxiosAdapter, AxiosError, AxiosResponse, InternalAxiosRequestConfig } from 'axios'

// BẤM LẶP + BẤM LẠI SAU RỚT MẠNG (23/12/2026) — nửa máy chủ: backend/src/middlewares/retryGuard.ts.
// · Cùng một lệnh ghi (cửa + nội dung) đang bay ⇒ lần bấm thứ hai dùng chung kết quả, không gửi thêm.
// · Gửi rồi mà không nhận được trả lời ⇒ nhớ mã lượt đó; bấm lại cùng nội dung trong RETRY_MS thì gửi kèm mã cũ,
//   máy chủ đã ghi xong thì trả lại kết quả cũ thay vì ghi lần hai.
// Quét pallet không cần (máy chủ tự chặn trùng tem, xem offline/scanQueue.ts); tệp lớn cũng không.
const RETRY_MS = 5 * 60_000
const MAX_BODY = 20_000
const SKIP = /\/(scan|check-scan|check|preview|lookup|read|sign|login|change-password)$|\/preview|\/upload/

const flying = new Map<string, Promise<AxiosResponse>>()
const lost = new Map<string, { key: string; at: number }>()

function newKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128   // trang mở qua http nội bộ không có randomUUID
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function fingerprint(c: InternalAxiosRequestConfig): string | null {
  const method = (c.method ?? 'get').toLowerCase(), url = c.url ?? ''
  if (method === 'get' || SKIP.test(url.split('?')[0])) return null
  if (c.data != null && (typeof c.data !== 'string' || c.data.length > MAX_BODY)) return null
  return [method, url, JSON.stringify(c.params ?? null), c.data ?? '', String(c.headers?.Authorization ?? '')].join('\n')
}

/** Không rõ lượt gửi đã tới nơi chưa: không có trả lời, hoặc cổng phía trước cắt ngang (504 của Vercel). */
function outcomeUnknown(err: unknown): boolean {
  const e = err as AxiosError<{ error?: { code?: string } }>
  if (!e?.isAxiosError || e.code === 'ERR_CANCELED') return false
  if (!e.response) return true
  return e.response.status === 504 || e.response.data?.error?.code === 'RETRY_RUNNING'
}

export function withRetryGuard(send: AxiosAdapter, onReplayed: () => void = () => {}): AxiosAdapter {
  return (config) => {
    const fp = fingerprint(config)
    if (!fp) return send(config)
    const same = flying.get(fp)
    if (same) return same
    const prev = lost.get(fp), retry = !!prev && Date.now() - prev.at < RETRY_MS
    const key = retry ? prev.key : newKey()
    config.headers.set('X-Idem-Key', key)
    if (retry) config.headers.set('X-Idem-Retry', '1')
    const p = send(config).then(
      (r) => { lost.delete(fp); if (r.headers?.['x-idem-replayed'] === '1') onReplayed(); return r },
      (err) => { if (outcomeUnknown(err)) lost.set(fp, { key, at: Date.now() }); else lost.delete(fp); throw err },
    ).finally(() => { flying.delete(fp) })
    flying.set(fp, p)
    return p
  }
}
