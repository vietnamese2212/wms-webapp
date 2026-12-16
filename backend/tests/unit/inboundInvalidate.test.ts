// Rà Gemini Nhập kho (16/12): các mutation ghi phiếu nhập chỉ làm mới ['inbound-orders']. TanStack so khoá theo TỪNG PHẦN TỬ nên
// khoá đó KHÔNG khớp 'inbound-orders-paged' / 'inbound-summary' / 'inbound-facets' — trang Nhập kho (danh sách phân trang, dải tổng,
// bộ lọc) đứng số cũ sau khi chính người dùng tạo / sửa / huỷ / hoàn thành phiếu, chờ realtime (mất realtime là đứng hẳn).
// Nay mọi cửa gọi invalidateInbound(qc) (api/inboundKeys.ts) — một danh sách khoá duy nhất.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { invalidateInbound, INBOUND_LIST_KEYS } from '../../../frontend/src/api/inboundKeys'

const root = join(__dirname, '..', '..', '..', 'frontend', 'src')
const hooks = readFileSync(join(root, 'api', 'hooks.ts'), 'utf8')
const scanQueue = readFileSync(join(root, 'offline', 'scanQueue.ts'), 'utf8')
const BARE = /invalidateQueries\(\{\s*queryKey:\s*\['inbound-orders'\]\s*\}\)/g

describe('Làm mới trang Nhập kho sau khi ghi phiếu', () => {
  it('invalidateInbound làm mới đủ 4 khoá của trang Nhập kho', () => {
    const seen: unknown[] = []
    invalidateInbound({ invalidateQueries: (f?: { queryKey?: readonly unknown[] }) => { seen.push(f?.queryKey); return Promise.resolve() } } as never)
    expect(seen).toEqual([['inbound-orders'], ['inbound-orders-paged'], ['inbound-summary'], ['inbound-facets']])
  })

  it('danh sách khoá phủ đúng khoá các query của trang Nhập kho đang dùng', () => {
    const keyOf = (fn: string) => {
      const i = hooks.indexOf(`export function ${fn}(`)
      expect(i, fn).toBeGreaterThan(-1)
      return /queryKey:\s*\['([^']+)'/.exec(hooks.slice(i, hooks.indexOf('\nexport ', i + 10)))?.[1]
    }
    // useInboundOrdersPaged trải inboundPagedQueryOptions — khoá nằm ở hàm đó
    for (const fn of ['useInboundOrders', 'inboundPagedQueryOptions', 'useInboundSummary', 'useInboundFacets']) {
      const k = keyOf(fn)
      expect(k, `${fn}: không tìm thấy queryKey`).toBeTruthy()
      expect(INBOUND_LIST_KEYS as readonly string[], `${fn} → ${k}`).toContain(k)
    }
  })

  it("không mutation nào còn làm mới riêng ['inbound-orders'] (hooks.ts + hàng đợi quét offline)", () => {
    expect(hooks.match(BARE) ?? [], 'hooks.ts').toEqual([])
    expect(scanQueue.match(BARE) ?? [], 'scanQueue.ts').toEqual([])
    expect(hooks).toMatch(/import \{ invalidateInbound \} from '\.\/inboundKeys'/)
    expect(scanQueue).toMatch(/invalidateInbound\(queryClient\)/)
  })
})
