// In tem pallet — đợt sửa 16/12 (rà Gemini). Bảy lỗi, mỗi lỗi một lưới:
//  (1) sổ in giữ số lượng NGUYÊN mà In lại ghi số tồn THẬP PHÂN ⇒ cả lệnh ghi sổ hỏng (tem in ra, sổ không có dòng);
//  (2) `fail` cục bộ đẩy mọi lỗi DB thành 500 · ngày lọc không có thật ném RangeError ⇒ 500;
//  (3) tra sổ theo 500 mã tem `;` qua query string ⇒ URL ~43 KB, và backend chỉ chia lô theo số mã ⇒ 414;
//  (4) ô SL/pallet là số gốc trần đứng cạnh "Thùng/pallet" ⇒ gõ 40 thùng ra 40 hộp;
//  (5) ô Máy tem V2 nhận chữ số ⇒ mã lô không bóc được Máy/STT · dấu `;` trong một đoạn V1 biến tem thành V2;
//  (6) mở trang là bắn 4 truy vấn tồn kho của tab khác;
//  (7) ghi sổ in xong không làm mới Lịch sử in (thiếu 2 khoá).
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'
import { inValueBytes, IN_URL_BUDGET } from '../../src/utils/pagination'
import { parseInboundQR } from '../../src/utils/qrParser'
import { validate } from '../../src/middlewares/validate'
import * as LC from '../../../frontend/src/utils/palletLabelCode'
import { rng, N, SEED } from '../helpers/rng'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const ROOT = join(__dirname, '../../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const USER = { is_superadmin: true, warehouse_scope: 'NATIONAL', sub: 'emp1', name: 'Người in', module_permissions: {} }
type Res = { statusCode: number; body: { success: boolean; data?: unknown; error?: { code?: string; message: string } } }
const asRes = (r: unknown) => r as Res

/** Tem V2 thật ~66 ký tự: các đoạn ngăn `;`, số đệm khoảng trắng. */
const v2 = (i: number) => `510000306;      1;TA260705A${String(i % 1000).padStart(3, '0')}.${i};05/07/2026;05/03/2027;      1;05:26`

/** Đo độ dài URL của mọi `.in()` (PostgREST đặt danh sách giá trị trên URL). */
function measureIn() {
  const box = { maxInBytes: 0 }
  const from = h.db.from.bind(h.db)
  h.db.from = (t: string) => {
    const b = from(t) as unknown as { in: (c: string, vs: unknown[]) => unknown }
    const orig = b.in.bind(b)
    b.in = (c: string, vs: unknown[]) => {
      box.maxInBytes = Math.max(box.maxInBytes, vs.reduce<number>((s, v) => s + inValueBytes(String(v)), 0))
      return orig(c, vs)
    }
    return b as unknown as ReturnType<typeof from>
  }
  return box
}

const printRows = (codes: string[]) => codes.map((c, i) => ({
  id: `p${i}`, batch_id: 'b1', qr_code: c, material_code: '510000306', category: 'TP', cycle: null, machine: 'A', seq: '001',
  nmsx: null, qty: 12.5, mode: 'REPRINT', printed_by_name: 'Người in', created_at: `2026-12-16T0${i % 10}:00:00Z`, warehouse_id: null,
}))

describe('(1) sổ in tem nhận số lượng thập phân', () => {
  it('có migration đổi PalletLabelPrint.qty sang numeric', () => {
    const dir = join(ROOT, 'backend/migrations')
    const hit = readdirSync(dir).filter(f => f.endsWith('.sql'))
      .filter(f => /ALTER\s+TABLE\s+"PalletLabelPrint"\s+ALTER\s+COLUMN\s+qty\s+TYPE\s+numeric/i.test(readFileSync(join(dir, f), 'utf8')))
    expect(hit.length).toBeGreaterThan(0)
  })
})

describe('(2) lỗi đi qua fail() dùng chung — không còn "mọi lỗi = 500"', () => {
  it('ghi sổ gặp 22P02 ⇒ 400 (bản cũ: 500 "Lỗi hệ thống")', async () => {
    h.db = fakeDb({})
    const from = h.db.from.bind(h.db)
    h.db.from = (t: string) => (t === 'PalletLabelPrint'
      ? { insert: () => Promise.resolve({ data: null, error: { code: '22P02', message: 'invalid input syntax for type integer: "12.5"' } }) }
      : from(t)) as unknown as ReturnType<typeof from>
    const { logPrints } = await import('../../src/controllers/wms/palletPrintController')
    const { req, res } = fakeReqRes({ body: { mode: 'REPRINT', labels: [{ qr_code: 'X_1', qty: 12.5 }] }, user: USER })
    await logPrints(req, res)
    expect(asRes(res).statusCode).toBe(400)
  })

  it('ô lọc rỗng / sai ⇒ 400 có lời nhắn, không 500', async () => {
    h.db = fakeDb({})
    const { logPrints } = await import('../../src/controllers/wms/palletPrintController')
    const { req, res } = fakeReqRes({ body: { mode: 'GENERATE', labels: [] }, user: USER })
    await logPrints(req, res)
    expect(asRes(res).statusCode).toBe(400)
  })

  it('quá hạn truy vấn ở ô lọc Lịch sử in ⇒ 503 (quá tải), không 500', async () => {
    h.db = fakeDb({})
    h.db.rpcHandler = () => ({ __error: { code: '57014', message: 'canceling statement due to statement timeout' } })
    const { listPrintFacets } = await import('../../src/controllers/wms/palletPrintController')
    const { req, res } = fakeReqRes({ query: { date_from: '2026-12-01' }, user: USER })
    await listPrintFacets(req, res)
    expect(asRes(res).statusCode).toBe(503)
  })

  it.each([
    ['listPrintFacets', { date_from: 'abc' }],
    ['listPrintFacets', { date_to: '2026-02-31' }],
    ['listPrints', { page: '1', date_from: '2026-13-01' }],
    ['listPrints', { date_to: 'hôm qua' }],
  ] as const)('%s với ngày không có thật %o ⇒ 400 (bản cũ: RangeError ⇒ 500, hoặc âm thầm cuộn ngày)', async (fn, query) => {
    h.db = fakeDb({ PalletLabelPrint: [] })
    h.db.rpcHandler = () => ({ rows: [], total: 0 })
    const ctrl = await import('../../src/controllers/wms/palletPrintController')
    const { req, res } = fakeReqRes({ query, user: USER })
    await ctrl[fn](req, res)
    expect(asRes(res).statusCode).toBe(400)
    expect(h.db.rpcs).toHaveLength(0)
  })

  it('route GET chặn ngày sai tại biên (validate) và cho qua ngày đúng / ô trống / tham số khác', async () => {
    const { zPrintListQuery } = await import('../../src/controllers/wms/palletPrintController')
    const run = (query: Record<string, unknown>) => {
      const { req, res } = fakeReqRes({ query })
      let passed = false
      validate({ query: zPrintListQuery })(req, res, () => { passed = true })
      return { passed, status: asRes(res).statusCode, q: (req as unknown as { query: Record<string, unknown> }).query }
    }
    expect(run({ date_from: '2026-02-31' }).passed).toBe(false)
    expect(run({ date_to: 'abc' }).status).toBe(400)
    const okRun = run({ date_from: '2026-12-01', date_to: '', page: '2', search: 'TA26' })
    expect(okRun.passed).toBe(true)
    expect(okRun.q).toMatchObject({ page: '2', search: 'TA26' })   // passthrough: không nuốt tham số khác
  })

  it('hai route GET sổ in khai validate', () => {
    const src = read('backend/src/routes/wms.ts')
    for (const path of ["'/pallet-prints/facets'", "'/pallet-prints'"]) {
      const stmt = src.match(new RegExp(`router\\.get\\(${path.replace(/[/]/g, '\\/')}[\\s\\S]*?palletPrint\\.\\w+\\)`))?.[0] ?? ''
      expect(stmt, path).toMatch(/validate\(\{\s*query:\s*palletPrint\.zPrintListQuery/)
    }
  })

  it('controller không còn `fail` cục bộ', () => {
    const src = read('backend/src/controllers/wms/palletPrintController.ts')
    expect(src).not.toMatch(/function\s+fail\s*\(/)
    expect(src).not.toMatch(/fail\(res,\s*\w+\.message,\s*500\)/)
  })
})

describe('(3) tra sổ in theo 500 mã tem `;` — URL dưới trần', () => {
  const codes = Array.from({ length: 500 }, (_, i) => v2(i))

  it('POST /pallet-prints/lookup: trả đủ 500 dòng, mọi .in() dưới trần URL', async () => {
    h.db = fakeDb({ PalletLabelPrint: printRows(codes) })
    const box = measureIn()
    const { lookupPrints } = await import('../../src/controllers/wms/palletPrintController')
    const { req, res } = fakeReqRes({ body: { qr_codes: codes }, user: USER })
    await lookupPrints(req, res)
    expect(asRes(res).statusCode).toBe(200)
    expect((asRes(res).body.data as unknown[]).length).toBe(500)
    expect(h.db.stats.inTooLong).toBe(0)
    expect(box.maxInBytes).toBeLessThanOrEqual(IN_URL_BUDGET)
  })

  it('GET ?qr_codes= (bundle cũ) cũng chia lô theo độ dài URL — bản cũ chia 300 mã ⇒ ~27 KB ⇒ 414', async () => {
    h.db = fakeDb({ PalletLabelPrint: printRows(codes) })
    const box = measureIn()
    const { listPrints } = await import('../../src/controllers/wms/palletPrintController')
    const { req, res } = fakeReqRes({ query: { qr_codes: codes.join(',') }, user: USER })
    await listPrints(req, res)
    expect((asRes(res).body.data as unknown[]).length).toBe(500)
    expect(box.maxInBytes).toBeLessThanOrEqual(IN_URL_BUDGET)
  })

  it('?qr_codes= rỗng ⇒ trả rỗng, KHÔNG bỏ lọc mà đổ cả sổ', async () => {
    h.db = fakeDb({ PalletLabelPrint: printRows(codes) })
    const { listPrints } = await import('../../src/controllers/wms/palletPrintController')
    const { req, res } = fakeReqRes({ query: { qr_codes: '' }, user: USER })
    await listPrints(req, res)
    expect(asRes(res).body.data).toEqual([])
  })

  it('thân lookup: rỗng / quá trần / sai kiểu ⇒ 400 tại biên', async () => {
    const { zPrintLookup, PRINT_LOOKUP_MAX } = await import('../../src/controllers/wms/palletPrintController')
    const run = (body: unknown) => {
      const { req, res } = fakeReqRes({ body })
      let passed = false
      validate({ body: zPrintLookup })(req, res, () => { passed = true })
      return passed
    }
    expect(run({ qr_codes: [] })).toBe(false)
    expect(run({ qr_codes: 'a,b' })).toBe(false)
    expect(run({ qr_codes: Array.from({ length: PRINT_LOOKUP_MAX + 1 }, (_, i) => `c${i}`) })).toBe(false)
    expect(run({ qr_codes: codes, qty_semantics: 'base' })).toBe(true)
  })

  it('route lookup cùng bộ quyền với GET /pallet-prints và có validate', () => {
    const src = read('backend/src/routes/wms.ts')
    const perms = (s: string) => [...s.matchAll(/\[\s*'(\w+)'\s*,\s*'(\w+)'\s*\]/g)].map(m => `${m[1]}.${m[2]}`).sort()
    const get = src.match(/router\.get\('\/pallet-prints',[\s\S]*?palletPrint\.listPrints\)/)?.[0] ?? ''
    const post = src.match(/router\.post\('\/pallet-prints\/lookup',[\s\S]*?palletPrint\.lookupPrints\)/)?.[0] ?? ''
    expect(post).toMatch(/validate\(\{\s*body:\s*palletPrint\.zPrintLookup/)
    expect(perms(post)).toEqual(perms(get))
    expect(perms(post).length).toBeGreaterThan(0)
  })

  it('FE tra theo tập mã qua POST lookup, không nhồi qr_codes vào URL', () => {
    const hooks = read('frontend/src/api/hooks.ts')
    const page = read('frontend/src/pages/wms/PalletLabels.tsx')
    const byCodes = hooks.slice(hooks.indexOf('export function usePalletPrintsByCodes'))
    expect(byCodes).toMatch(/apiClient\.post\('\/wms\/pallet-prints\/lookup'/)
    expect(page).not.toMatch(/qr_codes:/)
    expect(page.match(/usePalletPrintsByCodes\(/g)?.length).toBe(2)
  })
})

describe('(4) ô SL/pallet nhập theo thùng + hộp (QtyInput), giá trị vẫn là số gốc', () => {
  it('trang In tem không còn ô số trần gán thẳng vào qty', () => {
    const page = read('frontend/src/pages/wms/PalletLabels.tsx')
    expect(page).not.toMatch(/<Input\b[^>]*value=\{qty\}/)
    expect(page).toMatch(/<QtyInput\b[^>]*value=\{Number\(qty\)/)
  })
})

describe('(5) chuỗi QR sinh ra bóc lại đúng bằng parseInboundQR', () => {
  it('ô Máy tem V2 chỉ nhận MỘT CHỮ CÁI; Máy nào lọt qua cũng bóc lại được Máy + STT', () => {
    const inputs = ['A', 'z', '1', '9', 'M1', '1M', ' b ', '#', '', 'Đ', 'aB']
    for (const raw of inputs) {
      const m = LC.v2MachineChar(raw)
      expect(m, raw).toMatch(/^[A-Z]?$/)
      if (!m) continue
      const batch = LC.buildBatchV2({ prefix: 'TA', yymmdd: '260705', machine: m, seq: 18 })
      const qr = LC.buildQRv2({ code: '50033', qaOk: true, batch, nsxDisplay: '05/07/2026', hsdDisplay: '05/03/2027', hour: 1, minSec: '05:26' })
      const p = parseInboundQR(qr)
      expect(p.is_valid, qr).toBe(true)
      expect(p.machine_code, qr).toBe(m)
      expect(p.pallet_sequence, qr).toBe('018')
    }
    expect(LC.v2MachineChar('1')).toBe('')   // chữ số bị chặn — bản cũ nhận ⇒ mã lô TA2607051018 không bóc được Máy
  })

  it(`tem V1: đoạn người dùng gõ chứa _ ; khoảng trắng vẫn ra tem V1 hợp lệ, đúng từng đoạn (seed ${SEED}, N=${N})`, () => {
    const r = rng()
    const junk = ['_', ';', ' ', '  ', '\t']
    const seg = (base: string) => {
      let s = base
      for (let k = r.int(0, 3); k > 0; k--) { const at = r.int(0, s.length); s = s.slice(0, at) + r.pick(junk) + s.slice(at) }
      return s
    }
    for (let i = 0; i < N; i++) {
      const code = seg(r.pick(['510000127', '50033', 'ABC1'])), cycle = seg(r.pick(['C05', '12', 'LOT9']))
      const machine = seg(r.pick(['M1', 'A', '10008728'])), nmsx = seg(r.pick(['B', 'D', 'O']))
      const seq = String(r.int(1, 999))
      const qr = LC.buildQR({ ddmmyy: '070526', code, cycle, machine, seq, nmsx })
      const p = parseInboundQR(qr)
      const ctx = JSON.stringify({ code, cycle, machine, nmsx, qr })
      expect(p.format, ctx).toBe('v1')
      expect(p.is_valid, ctx).toBe(true)
      expect([p.material_code, p.cycle, p.machine_code, p.manufacturer_code], ctx)
        .toEqual([LC.clean(code), LC.clean(cycle), LC.clean(machine), LC.clean(nmsx)])
    }
  })

  it('mã hàng chứa `;` không đẻ thêm đoạn trong tem V2', () => {
    const qr = LC.buildQRv2({ code: '500;33', qaOk: true, batch: 'TA260705A018', nsxDisplay: '05/07/2026', hsdDisplay: '05/03/2027', hour: 1, minSec: '05:26' })
    const p = parseInboundQR(qr)
    expect(p.is_valid).toBe(true)
    expect(p.material_code).toBe('50033')
    expect(p.batch).toBe('TA260705A018')
  })

  it('trang In tem và component tem dùng chung một bản dựng QR (không chép tay)', () => {
    const page = read('frontend/src/pages/wms/PalletLabels.tsx')
    const comp = read('frontend/src/components/shared/palletLabel.tsx')
    for (const src of [page, comp]) {
      expect(src).not.toMatch(/(const|function)\s+(clean|buildQR|buildQRv2|buildBatchV2)\b/)
      expect(src).toMatch(/from '@\/utils\/palletLabelCode'/)
    }
    expect(page).not.toMatch(/\[\^A-Z0-9\]/)
  })
})

describe('(6) mở trang In tem không bắn truy vấn tồn kho của tab khác', () => {
  it('mọi useInventoryEntries / useInventoryFacets trên trang có cổng `tab === …`', () => {
    const page = read('frontend/src/pages/wms/PalletLabels.tsx')
    const calls: string[] = []
    for (const m of page.matchAll(/\buse(InventoryEntries|InventoryFacets)\(/g)) {
      // lấy trọn lời gọi bằng đếm ngoặc
      let depth = 0, j = m.index! + m[0].length - 1
      for (; j < page.length; j++) { if (page[j] === '(') depth++; else if (page[j] === ')' && --depth === 0) break }
      calls.push(page.slice(m.index!, j + 1))
    }
    expect(calls.length).toBeGreaterThanOrEqual(6)
    // đối số cuối (sau object lọc) phải là điều kiện theo tab
    const ungated = calls.filter(c => !/\}\s*,\s*tab\s*===\s*'(reprint|audit|generate)'/.test(c.replace(/\s+/g, ' ')))
    expect(ungated).toEqual([])
    // ô quét In lại: rỗng / dưới 3 ký tự thì không hỏi
    expect(page).toMatch(/tab === 'reprint' && palletQ\.trim\(\)\.length >= 3\)/)
  })
})

describe('(7) ghi / gỡ sổ in làm mới đủ mọi khoá realtime của bảng sổ in', () => {
  it('useLogPalletPrints + useCancelPalletPrintBatch invalidate đủ khoá TABLE_QUERY_MAP.PalletLabelPrint', () => {
    const rt = read('frontend/src/api/realtimeEvents.ts')
    const keys = [...(rt.match(/PalletLabelPrint:\s*\[(.*)\],?/)?.[1] ?? '').matchAll(/\['([\w-]+)'\]/g)].map(m => m[1])
    expect(keys.length).toBeGreaterThanOrEqual(3)
    const hooks = read('frontend/src/api/hooks.ts')
    const body = (name: string) => { const i = hooks.indexOf(`export function ${name}`); return hooks.slice(i, hooks.indexOf('\nexport ', i + 1)) }
    for (const fn of ['useLogPalletPrints', 'useCancelPalletPrintBatch']) {
      const b = body(fn)
      for (const k of keys) expect(b, `${fn} thiếu ['${k}']`).toContain(`queryKey: ['${k}']`)
    }
  })
})
