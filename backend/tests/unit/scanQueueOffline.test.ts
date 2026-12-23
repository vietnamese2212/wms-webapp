// Hàng đợi quét khi mất mạng (frontend/src/offline/scanQueue.ts): hai tab, hết phiên, đổi người trên cùng máy.
// Mỗi "tab" là một lần nạp lại module; kho IndexedDB và ổ khoá giữa các tab dùng chung.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = new Map<string, unknown>()
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms))
let user: { id: string } | null
let subs: (() => void)[]
let post: ReturnType<typeof vi.fn>
let turn: Promise<unknown>
const httpErr = (status: number, code = '', message = '') => Object.assign(new Error(message), { isAxiosError: true, response: { status, data: { error: { code, message } } } })
const netErr = () => Object.assign(new Error('Network Error'), { isAxiosError: true })

// thư viện nằm ở node_modules của frontend nên phải trỏ thẳng tệp mà frontend nạp
vi.mock('../../../frontend/node_modules/idb-keyval/dist/index.js', () => ({
  get: async (k: string) => { await tick(); return structuredClone(disk.get(k)) },
  set: async (k: string, v: unknown) => { await tick(); disk.set(k, structuredClone(v)) },
  update: async (k: string, f: (v: unknown) => unknown) => { await tick(); disk.set(k, structuredClone(f(structuredClone(disk.get(k))))) },
  del: async (k: string) => { disk.delete(k) },
}))
vi.mock('@/api/client', () => ({ apiClient: { post: (...a: unknown[]) => post(...a) }, OfflineError: class OfflineError extends Error {} }))
vi.mock('@/api/queryClient', () => ({ queryClient: { invalidateQueries: () => {}, clear: () => {} } }))
vi.mock('@/api/inboundKeys', () => ({ invalidateInbound: () => {} }))
vi.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => ({ user }), subscribe: (f: () => void) => { subs.push(f) } } }))

type Tab = typeof import('@/offline/scanQueue')
async function tab(): Promise<Tab> { vi.resetModules(); const m = await import('@/offline/scanQueue'); m.initScanQueue(); await tick(20); return m }
const scan = (code: string) => ({ kind: 'inbound' as const, url: '/scan', body: { qr_code: code }, pallet_code: code, label: code, orderId: 'P1' })
const items = (t: Tab) => t.useScanQueue.getState().items
const login = (id: string | null) => { user = id ? { id } : null; subs.forEach(f => f()) }

beforeEach(() => {
  disk.clear(); subs = []; turn = Promise.resolve(); user = { id: 'an' }
  post = vi.fn(async () => { throw netErr() })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.stubGlobal('navigator', { onLine: true, locks: { request: (_n: string, f: () => Promise<void>) => { const p = turn.then(f); turn = p.catch(() => {}); return p } } })
})

describe('hàng đợi quét khi mất mạng', () => {
  it('hai tab cùng xếp hàng ⇒ không tab nào ghi đè mất lượt của tab kia', async () => {
    const a = await tab(), b = await tab()
    a.enqueueScan(scan('PAL-A')); b.enqueueScan(scan('PAL-B'))
    await tick(60)
    const c = await tab()
    expect(items(c).map(i => i.pallet_code).sort()).toEqual(['PAL-A', 'PAL-B'])
  })

  it('mạng về, hai tab cùng gửi ⇒ mỗi pallet gửi đúng một lần, không tab nào báo đỏ', async () => {
    const a = await tab()
    a.enqueueScan(scan('PAL-A')); a.enqueueScan(scan('PAL-B')); await tick(40)
    const b = await tab(); await tick(60)
    const seen = new Set<string>()
    post = vi.fn(async (_u: string, body: { qr_code: string }) => { await tick(10); if (seen.has(body.qr_code)) throw httpErr(409, 'DUPLICATE_PALLET', 'đang tồn kho'); seen.add(body.qr_code); return {} })
    await Promise.all([a.processScanQueue(), b.processScanQueue()]); await b.processScanQueue(); await tick(60)
    expect(post).toHaveBeenCalledTimes(2)
    for (const t of [a, b]) expect(items(t).map(i => i.status)).toEqual(['done', 'done'])
  })

  it('hết phiên giữa lúc gửi ⇒ lượt quét vẫn chờ; đăng nhập lại thì gửi tiếp', async () => {
    const a = await tab()
    a.enqueueScan(scan('PAL-A')); await tick(40)
    post = vi.fn(async () => { throw httpErr(401, 'UNAUTHORIZED', 'Phiên hết hạn') })
    await a.processScanQueue(); await tick(40)
    expect(items(a).map(i => i.status)).toEqual(['pending'])
    post = vi.fn(async () => ({}))
    const b = await tab(); await tick(40)
    expect(items(b).map(i => i.status)).toEqual(['done'])
  })

  it('máy chủ bận (429, 503) ⇒ giữ chờ, không báo đỏ', async () => {
    for (const s of [429, 503]) {
      disk.clear(); const a = await tab()
      a.enqueueScan(scan('PAL-A')); post = vi.fn(async () => { throw httpErr(s) })
      await a.processScanQueue(); await tick(20)
      expect(items(a).map(i => i.status)).toEqual(['pending'])
    }
  })

  it('người khác đăng nhập trên cùng máy ⇒ không thấy, không gửi hộ; chủ cũ vào lại thì còn nguyên', async () => {
    const a = await tab()
    a.enqueueScan(scan('PAL-A')); await tick(40)
    login(null); await tick(20); expect(items(a)).toHaveLength(0)
    post = vi.fn(async () => ({}))
    login('binh'); await tick(40)
    expect(items(a)).toHaveLength(0); expect(post).not.toHaveBeenCalled()
    a.enqueueScan(scan('PAL-B')); await a.processScanQueue(); await tick(40)
    expect(post).toHaveBeenCalledTimes(1)
    login('an'); await tick(60)
    expect(items(a).map(i => [i.pallet_code, i.status])).toEqual([['PAL-A', 'done']])
  })

  it('gửi rồi mất trả lời, gửi lại máy chủ báo trùng ⇒ coi là đã lên', async () => {
    const a = await tab()
    a.enqueueScan(scan('PAL-A')); await a.processScanQueue()
    expect(items(a)[0]).toMatchObject({ status: 'pending', uncertain: true })
    post = vi.fn(async () => { throw httpErr(409, 'DUPLICATE_PALLET', 'đang tồn kho') })
    await a.processScanQueue()
    expect(items(a)[0].status).toBe('done')
  })
})
