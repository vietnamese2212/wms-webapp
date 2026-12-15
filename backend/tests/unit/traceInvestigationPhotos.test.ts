// ST-42 (rà Gemini 10/12, sửa 15/12) — Truy xuất lô:
//  (1) quá hạn truy vấn (57014) khi tra lô lớn là QUÁ TẢI ⇒ 503 + câu "thu hẹp bộ lọc", không phải 500 + cờ đỏ (bản `fail` riêng
//      của traceController không dịch 57014);
//  (3) hồ sơ nhiều ảnh: ảnh hỏng thì chưa tệp nào được tải; tải tới tệp thứ 3 hỏng hoặc ghi hồ sơ hỏng thì gỡ đúng các tệp đã tải
//      (trước đây nằm lại bucket riêng tư, không bản ghi nào trỏ tới — khuôn C169).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response } from 'express'

const h = vi.hoisted(() => ({
  calls: [] as { op: string; args: unknown[] }[],
  failUploadAt: -1,          // upload thứ mấy (0-based) trả lỗi; -1 = không lỗi
  uploads: 0,
  rpcError: null as null | { code: string; message: string },
  insertError: null as null | { code: string; message: string },
}))

vi.mock('../../src/lib/supabase', () => {
  const RUN = { id: '11111111-1111-4111-8111-111111111111', warehouse_id: null }
  const chain = (table: string) => {
    let mode: 'list' | 'insert' = 'list'
    const result = () => {
      if (mode === 'insert') return h.insertError ? { data: null, error: h.insertError } : { data: { id: 'x' }, error: null }
      if (table === 'packing_runs') return { data: RUN, error: null }
      return { data: [], error: null }
    }
    const c: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'neq', 'in', 'order', 'limit', 'or', 'ilike', 'gte', 'lte', 'range'])
      c[m] = () => c
    c.insert = (row: unknown) => { mode = 'insert'; h.calls.push({ op: `insert:${table}`, args: [row] }); return c }
    c.maybeSingle = async () => result()
    c.single = async () => result()
    c.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, ko)
    return c
  }
  const db = {
    from: (t: string) => chain(t),
    rpc: async (name: string) => {
      h.calls.push({ op: `rpc:${name}`, args: [] })
      return h.rpcError ? { data: null, error: h.rpcError } : { data: { shipments: [], stock: [], summary: {} }, error: null }
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string) => {
          const i = h.uploads++
          h.calls.push({ op: 'upload', args: [bucket, path] })
          return i === h.failUploadAt ? { data: null, error: { message: 'storage down' } } : { data: { path }, error: null }
        },
        remove: async (paths: string[]) => { h.calls.push({ op: 'remove', args: [bucket, paths] }); return { data: [], error: null } },
      }),
    },
  }
  return { db, supabase: db }
})

import { uploadAllOrNone } from '../../src/services/storageUpload'
import { lotTrace, createInvestigation } from '../../src/controllers/wms/traceController'

const PNG = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64')

function mockRes() {
  const r = { statusCode: 200, body: undefined as unknown, locals: {} as Record<string, unknown>, req: { method: 'GET', originalUrl: '/api/wms/trace' } }
  const res = {
    ...r,
    status(code: number) { r.statusCode = code; return res },
    json(b: unknown) { r.body = b; return res },
    get statusCode() { return r.statusCode },
    get body() { return r.body },
  }
  return res as unknown as Response & { statusCode: number; body: { success: boolean; error?: { code?: string } } }
}
const superReq = (extra: Partial<Request>) => ({ user: { sub: 'u1', name: 'QA', is_superadmin: true }, query: {}, body: {}, ...extra }) as unknown as Request
const investBody = (photos: unknown[]) => ({
  run_id: '11111111-1111-4111-8111-111111111111', carton_date: '2026-12-01', carton_time: '08:00',
  machine_code: 'M1', cycle: 'C1', photos,
})
const ops = (op: string) => h.calls.filter(c => c.op === op)

beforeEach(() => { h.calls = []; h.failUploadAt = -1; h.uploads = 0; h.rpcError = null; h.insertError = null })

describe('uploadAllOrNone — tất cả hoặc không gì (ST-42)', () => {
  it('tệp thứ 3 lỗi ⇒ gỡ đúng 2 tệp đã tải, báo vị trí lỗi', async () => {
    h.failUploadAt = 2
    const items = [1, 2, 3].map(i => ({ path: `inv/${i}.png`, buf: Buffer.from('x'), contentType: 'image/png' }))
    const r = await uploadAllOrNone('trace-photos', items)
    expect(r).toEqual({ error: 'storage down', index: 2 })
    expect(ops('remove').map(c => c.args)).toEqual([['trace-photos', ['inv/1.png', 'inv/2.png']]])
  })
  it('không lỗi ⇒ trả đủ đường dẫn, không gỡ gì', async () => {
    const r = await uploadAllOrNone('b', [{ path: 'a.png', buf: Buffer.from('x'), contentType: 'image/png' }])
    expect(r).toEqual({ paths: ['a.png'] })
    expect(ops('remove')).toHaveLength(0)
  })
})

describe('createInvestigation — ảnh hồ sơ không mồ côi (ST-42)', () => {
  it('ảnh 3 hỏng ⇒ 422 BAD_PHOTO và CHƯA tải tệp nào', async () => {
    const res = mockRes()
    await createInvestigation(superReq({ body: investBody([PNG, PNG, 'data:image/gif;base64,AAAA']) }), res)
    expect(res.statusCode).toBe(422)
    expect(res.body.error?.code).toBe('BAD_PHOTO')
    expect(ops('upload')).toHaveLength(0)
  })
  it('tải tới ảnh 3 hỏng ⇒ gỡ 2 ảnh đã tải, không ghi hồ sơ', async () => {
    h.failUploadAt = 2
    const res = mockRes()
    await createInvestigation(superReq({ body: investBody([PNG, PNG, PNG]) }), res)
    expect(res.statusCode).toBeGreaterThanOrEqual(500)
    expect(ops('remove')).toHaveLength(1)
    expect((ops('remove')[0].args[1] as string[]).length).toBe(2)
    expect(ops('insert:trace_investigations')).toHaveLength(0)
  })
  it('ghi hồ sơ hỏng ⇒ gỡ mọi ảnh vừa tải', async () => {
    h.insertError = { code: '23505', message: 'duplicate key value violates unique constraint' }
    const res = mockRes()
    await createInvestigation(superReq({ body: investBody([PNG, PNG]) }), res)
    expect(res.statusCode).toBe(409)
    expect(ops('upload')).toHaveLength(2)
    const removed = ops('remove').flatMap(c => c.args[1] as string[])
    expect(removed.sort()).toEqual(ops('upload').map(c => c.args[1] as string).sort())
  })
  it('đủ ảnh hợp lệ ⇒ 201, không gỡ gì', async () => {
    const res = mockRes()
    await createInvestigation(superReq({ body: investBody([PNG]) }), res)
    expect(res.statusCode).toBe(201)
    expect(ops('remove')).toHaveLength(0)
  })
})

describe('lotTrace — quá hạn truy vấn là quá tải, không phải lỗi hệ thống (ST-42)', () => {
  it('RPC 57014 ⇒ 503 QUERY_TIMEOUT', async () => {
    h.rpcError = { code: '57014', message: 'canceling statement due to statement timeout' }
    const res = mockRes()
    await lotTrace(superReq({ query: { kind: 'npp', value: 'a' } as unknown as Request['query'] }), res)
    expect(res.statusCode).toBe(503)
    expect(res.body.error?.code).toBe('QUERY_TIMEOUT')
  })
})
