// Đối chiếu Máy quấn ↔ Sổ đóng gói ↔ Nhập kho — bảng luật: docs/plans/WRAP_STATION_PLAN.md, mục "Đối chiếu ba bên".
import { describe, it, expect } from 'vitest'
import { compareBooks, compareTotals, palletCodes, type BookHit } from '../../../frontend/src/utils/wrapCompare'
import type { WrapRow } from '../../../frontend/src/utils/wrapCam'
import { zWrapCompare } from '../../src/controllers/wms/wrapCompareController'

const T = Date.UTC(2026, 11, 29, 3), MIN = 60_000, iso = (m: number) => new Date(T + m * MIN).toISOString()
const pass = (m: number, codes: string[], main?: string): WrapRow => ({ type: 'pass', id: 'L' + m, start: T + m * MIN, end: T + m * MIN + 9e4, spin: 8e4, codes: codes.map(text => ({ text, first: 0, last: 0, reads: 1 })), others: [], photos: [], main })
const hit = (code: string, p: number | null, i: number | null): BookHit => ({ code, packing_at: p === null ? null : iso(p), packing_open: false, inbound_at: i === null ? null : iso(i) })
const kinds = (r: ReturnType<typeof compareBooks>) => Object.fromEntries(r.map(x => [x.code, x.kind]))

describe('đối chiếu máy quấn với hai sổ', () => {
  it('đủ năm tình huống, chỗ lệch đứng trước, khớp đứng cuối', () => {
    const day = [pass(0, ['Z']), pass(1, ['A']), pass(2, ['B']), pass(3, ['C']), pass(4, ['D'])]
    const r = compareBooks(day, day, [hit('A', 0, 20), hit('B', 1, null), hit('C', null, 30), hit('D', null, null), hit('E', 2, 25), hit('Z', 0, 9)])
    expect(kinds(r)).toEqual({ A: 'ok', Z: 'ok', B: 'no_inbound', C: 'no_packing', D: 'machine_only', E: 'not_seen' })
    expect(r[0].kind).toBe('not_seen'); expect(r.at(-1)!.kind).toBe('ok'); expect(compareTotals(r)).toEqual({ ok: 2, no_inbound: 1, no_packing: 1, machine_only: 1, not_seen: 1 })
  })
  it('tem khác còn dính trên pallet không thành một pallet nữa, cũng không bị báo "máy không thấy"', () => {
    const day = [pass(1, ['CU', 'A'], 'A')]
    expect(palletCodes(day)).toEqual(['A']); expect(kinds(compareBooks(day, day, [hit('A', 0, 5), hit('CU', -5, -1)]))).toEqual({ A: 'ok' })
  })
  it('chưa rõ tem nào đúng ⇒ tra cả hai mã và ghi chú; quấn hai lần ⇒ một dòng, ghi số lần', () => {
    const day = [pass(1, ['A', 'B']), pass(9, ['A'])], r = compareBooks(day, day, [hit('A', 0, 5), hit('B', null, null)])
    expect(r.map(x => [x.code, x.note])).toEqual([['B', 'Pallet có nhiều tem, chưa rõ tem nào đúng'], ['A', 'Quấn 2 lần · Pallet có nhiều tem, chưa rõ tem nào đúng']]); expect(r[1].wrapped).toBe(T + MIN)
  })
  it('đóng gói hôm nay mà quấn sau nửa đêm ⇒ không báo "máy không thấy"', () => {
    const day = [pass(0, ['X'])]; expect(kinds(compareBooks(day, [...day, pass(900, ['A'])], [hit('X', 0, 1), hit('A', 890, null)]))).toEqual({ X: 'ok' })
  })
  it('máy không thấy vì lúc đó không theo dõi (mất camera, hoặc chưa bật) ⇒ ghi rõ để không trách oan', () => {
    const day: WrapRow[] = [pass(0, ['X']), { type: 'gap', from: T + 100 * MIN, to: T + 160 * MIN, why: 'Mất camera' }, pass(300, ['Y'])]
    const r = compareBooks(day, day, [hit('A', 90, 130), hit('B', 200, 230), hit('C', -60, -30), hit('D', null, 170)])
    expect(Object.fromEntries(r.filter(x => x.kind === 'not_seen').map(x => [x.code, !!x.note]))).toEqual({ A: true, B: false, C: true, D: true })
  })
  it('máy chưa ghi dòng nào ⇒ mọi pallet trong sổ đều kèm ghi chú, không vỡ', () => {
    expect(compareBooks([], [], [hit('A', 1, 2)])).toMatchObject([{ code: 'A', kind: 'not_seen', note: 'Có lúc máy không theo dõi' }])
  })
  it('cửa máy chủ chặn khoảng ngày quá dài, ngược chiều và danh sách quá lớn', () => {
    const b = { codes: ['A'], from: iso(0), to: iso(1440) }
    expect(zWrapCompare.safeParse(b).success).toBe(true); expect(zWrapCompare.safeParse({ ...b, to: iso(4000) }).success).toBe(false); expect(zWrapCompare.safeParse({ ...b, to: iso(-1) }).success).toBe(false)
    expect(zWrapCompare.safeParse({ ...b, codes: Array(3001).fill('A') }).success).toBe(false)
  })
})
