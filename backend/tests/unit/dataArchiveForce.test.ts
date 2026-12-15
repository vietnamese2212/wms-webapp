// ST-27 (15/12): POST /wms/maintenance/archive mở cho quản trị hệ thống HOẶC Điều vận › Chốt (FE gọi nền sau khi app hiện).
// `force: true` bỏ giãn cách 30 phút — chỉ quản trị hệ thống được dùng; người khác gửi force thì vẫn chạy theo giãn cách tự động.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response } from 'express'

const h = vi.hoisted(() => ({ runArgs: null as null | { minGapS: number } }))
vi.mock('../../src/lib/supabase', () => ({ db: {}, supabase: {} }))
vi.mock('../../src/services/dataArchive', () => ({
  ARCHIVE_SPECS: [],
  listArchiveFiles: async () => [],
  runArchive: async (o: { minGapS: number }) => { h.runArgs = o; return { status: 'recent' } },
}))
import { runDataArchive } from '../../src/controllers/wms/dataArchiveController'

const res = () => { const r = { statusCode: 200, body: null as unknown, status(c: number) { r.statusCode = c; return r }, json(b: unknown) { r.body = b; return r } }; return r }
const req = (perms: Record<string, string[]>, body: unknown) =>
  ({ body, user: { id: 'u1', name: 'QA', module_permissions: perms, is_superadmin: false } }) as unknown as Request

describe('runDataArchive — force chỉ cho quản trị hệ thống (ST-27)', () => {
  beforeEach(() => { h.runArgs = null })
  it('quyền Điều vận › Chốt gửi force ⇒ vẫn giữ giãn cách 30 phút', async () => {
    await runDataArchive(req({ dispatch: ['confirm'] }, { force: true }), res() as unknown as Response)
    expect(h.runArgs?.minGapS).toBe(1800)
  })
  it('quản trị hệ thống gửi force ⇒ bỏ giãn cách', async () => {
    await runDataArchive(req({ wms_settings: ['manage_system'] }, { force: true }), res() as unknown as Response)
    expect(h.runArgs?.minGapS).toBe(0)
  })
  it('không gửi force ⇒ giãn cách tự động', async () => {
    await runDataArchive(req({ wms_settings: ['manage_system'] }, {}), res() as unknown as Response)
    expect(h.runArgs?.minGapS).toBe(1800)
  })
})
