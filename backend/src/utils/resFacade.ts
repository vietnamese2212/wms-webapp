// Gọi một cửa ghi có sẵn từ TRONG máy chủ mà không chép lại luật của nó: cửa đó trả lời vào đây thay vì trả HTTP.
import type { Request, Response } from 'express'

export interface ResFacade { statusCode: number; payload: unknown; status(c: number): ResFacade; json(p: unknown): ResFacade }
export const resFacade = (): ResFacade => ({ statusCode: 200, payload: null, status(c) { this.statusCode = c; return this }, json(p) { this.payload = p; return this } })

export type InnerResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string }
/** Chạy một controller với params / body khác, giữ nguyên người đăng nhập (mọi kiểm quyền và phạm vi kho của cửa đó vẫn chạy). */
export async function callInside<T>(handler: (req: Request, res: Response) => Promise<unknown>, req: Request, over: { params?: Record<string, string>; body?: object }): Promise<InnerResult<T>> {
  const res = resFacade()
  await handler(Object.create(req, { params: { value: over.params ?? {} }, body: { value: over.body ?? {}, writable: true } }) as Request, res as unknown as Response)
  const p = res.payload as { success?: boolean; data?: T; error?: { code?: string; message?: string } } | null
  if (res.statusCode < 400 && p?.success) return { ok: true, data: p.data as T }
  return { ok: false, status: res.statusCode >= 400 ? res.statusCode : 500, code: p?.error?.code ?? 'SERVER_ERROR', message: p?.error?.message ?? 'Không ghi được' }
}
