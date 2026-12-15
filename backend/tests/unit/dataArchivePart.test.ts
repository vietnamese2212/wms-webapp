// ST-27 (rà Gemini 10/12, sửa 15/12): lưu trữ một phần = ghi tệp lên Storage rồi xoá dòng. Xoá hỏng (quá giờ) mà tệp nằm lại thì lượt
// sau đọc lại đúng các dòng đó và ghi thêm .p2, .p3… mãi — Storage đầy tệp trùng, DB không bớt dòng nào. Và `force` (bỏ giãn cách 30 phút)
// chỉ dành cho quản trị hệ thống, dù cửa POST mở cho cả quyền Điều vận › Chốt.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response } from 'express'

type Call = { op: string; args: unknown[] }
const h = vi.hoisted(() => ({
  calls: [] as { op: string; args: unknown[] }[],
  deleteFails: false,
  runArgs: null as null | Record<string, unknown>,
}))

vi.mock('../../src/lib/supabase', () => {
  const rows = Array.from({ length: 3 }, (_, i) => ({ id: `r${i}`, created_at: `2014-05-0${i + 1}T00:00:00`, note: `n${i}` }))
  const db = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      h.calls.push({ op: `rpc:${name}`, args: [args] })
      if (name === 'archive_oldest') return { data: '2014-05-01T00:00:00', error: null }
      if (name === 'archive_fetch') return { data: args.p_after_id ? [] : rows, error: null }
      if (name === 'archive_delete') return h.deleteFails ? { data: null, error: { message: 'canceling statement due to statement timeout', code: '57014' } } : { data: rows.length, error: null }
      return { data: null, error: null }
    },
    storage: {
      from: (bucket: string) => ({
        list: async () => { h.calls.push({ op: 'list', args: [bucket] }); return { data: [], error: null } },
        upload: async (path: string) => { h.calls.push({ op: 'upload', args: [path] }); return { data: { path }, error: null } },
        remove: async (paths: string[]) => { h.calls.push({ op: 'remove', args: [paths] }); return { data: [], error: null } },
      }),
    },
  }
  return { db, supabase: db }
})

import { archivePart, ARCHIVE_SPECS } from '../../src/services/dataArchive'

const spec = ARCHIVE_SPECS.find(s => s.table === 'admin_audit_events')!
const ops = () => h.calls.map(c => c.op)

describe('archivePart — xoá dòng hỏng thì gỡ tệp vừa ghi (ST-27)', () => {
  beforeEach(() => { h.calls = []; h.deleteFails = false })

  it('xoá thành công: ghi tệp, xoá dòng, KHÔNG gỡ tệp', async () => {
    const r = await archivePart(spec, 30)
    expect(r).toMatchObject({ status: 'archived', rows: 3, deleted: 3, path: 'admin_audit_events/2014-05.csv.gz' })
    expect(ops()).toContain('upload')
    expect(ops()).not.toContain('remove')
  })

  it('xoá quá giờ: ném lỗi VÀ gỡ đúng tệp vừa ghi (không để lại tệp trùng cho lượt sau)', async () => {
    h.deleteFails = true
    await expect(archivePart(spec, 30)).rejects.toMatchObject({ code: '57014' })
    const rm = h.calls.find(c => c.op === 'remove') as Call | undefined
    expect(rm?.args[0]).toEqual(['admin_audit_events/2014-05.csv.gz'])
    expect(ops().indexOf('remove')).toBeGreaterThan(ops().indexOf('rpc:archive_delete'))
  })
})
