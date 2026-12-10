// Ca DỮ LIỆU LỚN cho các helper đọc (10/12) — chạy hoàn toàn trong bộ nhớ, KHÔNG chạm staging.
// DB giả (`fakeDb`) cắt mỗi phản hồi ở 1.000 dòng và báo lỗi khi .in() quá 300 id, giống Supabase thật;
// `stats` đếm request + byte để so với khe PostgREST (~10) và trần phản hồi 4,5 MB của Vercel.
import { describe, it, expect } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'
import { fetchAllRowsParallel, fetchAllByIdChunks, fetchUpTo, rowCapForBytes, mapLimit, ID_CHUNK_CONCURRENCY } from '../../src/utils/pagination'

const pallets = (n: number, wh = 'W1') =>
  Array.from({ length: n }, (_, i) => ({ id: 'p' + String(i).padStart(7, '0'), warehouse_id: wh, qty: 10 }))

describe('Supabase giả cư xử như thật', () => {
  it('select trần trên 5.000 dòng chỉ về 1.000 dòng — cắt ÂM THẦM, không báo lỗi', async () => {
    const db = fakeDb({ InventoryEntry: pallets(5000) })
    const r = await db.from('InventoryEntry').select('*')
    expect(r.error).toBeNull()
    expect((r.data as unknown[]).length).toBe(1000)
    expect(db.stats.truncated).toBe(1)
  })
  it('.in() với 301 id ⇒ lỗi 414, không phải mảng rỗng', async () => {
    const db = fakeDb({ InventoryEntry: pallets(10) })
    const r = await db.from('InventoryEntry').select('*').in('id', pallets(301).map(p => p.id))
    expect(r.error?.code).toBe('414')
  })
})

describe('fetchAllRowsParallel — kho 205.000 pallet', () => {
  it('đủ 205.000 dòng, không trùng, số request ≈ số trang', async () => {
    const db = fakeDb({ InventoryEntry: pallets(205_000) })
    const rows = await fetchAllRowsParallel(() => db.from('InventoryEntry').select('*').eq('warehouse_id', 'W1').order('id'))
    expect(rows.length).toBe(205_000)
    expect(new Set(rows.map(r => r.id)).size).toBe(205_000)
    expect(db.stats.requests).toBeLessThanOrEqual(207)   // 206 trang + tối đa 1 trang rỗng của lô cuối
    expect(db.stats.maxResponseRows).toBeLessThanOrEqual(1000)
  })
  it('tập nhỏ (< 1.000) chỉ tốn ĐÚNG 1 request', async () => {
    const db = fakeDb({ InventoryEntry: pallets(999) })
    await fetchAllRowsParallel(() => db.from('InventoryEntry').select('*').order('id'))
    expect(db.stats.requests).toBe(1)
  })
})

describe('fetchAllByIdChunks — 6.000 id', () => {
  it('không lô nào vượt 300 id, đủ dòng', async () => {
    const all = pallets(8000)
    const db = fakeDb({ InventoryEntry: all })
    const ids = all.slice(0, 6000).map(p => p.id)
    const rows = await fetchAllByIdChunks(ids, c => db.from('InventoryEntry').select('*').in('id', c).order('id'))
    expect(db.stats.inTooLong).toBe(0)
    expect(rows.length).toBe(6000)
  })
})

describe('fetchAllByIdChunks — không chiếm hết khe PostgREST', () => {
  it('6.000 id (20 lô) ⇒ tối đa ID_CHUNK_CONCURRENCY request cùng lúc, kết quả đúng thứ tự lô', async () => {
    let inFlight = 0, peak = 0
    const ids = pallets(6000).map(p => p.id)
    const slowQuery = (chunk: string[]) => ({
      range: () => new Promise<{ data: { id: string }[]; error: null }>(res => {
        inFlight++; peak = Math.max(peak, inFlight)
        setTimeout(() => { inFlight--; res({ data: chunk.map(id => ({ id })), error: null }) }, 5)
      }),
    })
    const rows = await fetchAllByIdChunks(ids, slowQuery)
    expect(rows.map(r => r.id)).toEqual(ids)
    expect(peak).toBeLessThanOrEqual(ID_CHUNK_CONCURRENCY)
    expect(peak).toBeLessThan(10)   // ~10 khe PostgREST cho cả app
  })
  it('mapLimit giữ thứ tự và không vượt giới hạn', async () => {
    let inFlight = 0, peak = 0
    const out = await mapLimit([5, 1, 4, 2, 3, 0], 2, async (x) => {
      inFlight++; peak = Math.max(peak, inFlight)
      await new Promise(r => setTimeout(r, x)); inFlight--
      return x * 10
    })
    expect(out).toEqual([50, 10, 40, 20, 30, 0])
    expect(peak).toBe(2)
  })
})

describe('fetchUpTo — chặn thay vì kéo cả năm', () => {
  it('50.000 dòng, trần 10.000 ⇒ truncated, dừng sau ~11 request', async () => {
    const db = fakeDb({ OutboundItem: pallets(50_000) })
    const r = await fetchUpTo(() => db.from('OutboundItem').select('*').order('id'), 10_000)
    expect(r.truncated).toBe(true)
    expect(r.rows.length).toBe(10_000)
    expect(db.stats.requests).toBeLessThanOrEqual(11)
  })
})

describe('rowCapForBytes — trần theo BYTE, không theo số dòng', () => {
  it.each([333, 650, 1044, 1500, 5000])('%i B/dòng ⇒ trần × byte/dòng ≤ 3,5 MB (dưới 4,5 MB của Vercel)', b => {
    const cap = rowCapForBytes(b)
    expect(cap).toBeGreaterThanOrEqual(500)
    if (cap > 500) expect(cap * b).toBeLessThanOrEqual(3_500_000)
  })
})
