// Gửi sổ máy quấn lên app (scripts/sentech/wrap-upload.mjs): không mất dòng, không gửi ảnh, mất mạng thì gửi lại.
import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const file = (f: string) => pathToFileURL(path.resolve(__dirname, '../../../scripts/sentech', f)).href
type Row = { type: string; id: string; photos?: number; codes?: unknown[] }
interface Store { add(r: object, t: number): void; clear(): boolean }
interface Up { tick(): Promise<void>; reset(): void; state(): { on: boolean; pending: number; error: string } }
const T0 = Date.UTC(2026, 11, 30, 3), pass = (i: number) => ({ type: 'pass', id: `20261230-${String(100000 + i)}`, start: T0 + i * 1000.4, end: T0 + i * 1000 + 900, spin: 500.7, codes: [{ text: 'A' + i, first: 1, last: 2, reads: 3 }], others: [], photos: [{ n: 1, t: T0, tag: 'x' }] })

let dir: string, store: Store, clock: number, sent: { url: string; key: string; body: { station_code: string; warehouse_id: string; rows: Row[] } }[], reply: (rows: Row[]) => number
const make = async (chosen?: () => string | null): Promise<Up> => {
  const { createUploader } = await import(file('wrap-upload.mjs')) as { createUploader(o: object): Up }
  return createUploader({ store, ...(chosen ? { chosen } : {}), now: () => clock, fetchFn: async (url: string, o: { headers: Record<string, string>; body: string }) => {
    const body = JSON.parse(o.body), s = reply(body.rows)
    if (s === 0) throw new Error('mất mạng')
    if (s === 200) sent.push({ url, key: o.headers['X-API-Key'], body })
    return { ok: s === 200, status: s, json: async () => ({ error: { message: 'dòng hỏng' } }) }
  } })
}
const config = (v: object = {}) => fs.writeFileSync(path.join(dir, 'gui-len-app.json'), JSON.stringify({ url: 'https://app.test/', key: 'k', station_code: 'MQ1', warehouse_id: 'w', ...v }))
const ids = () => sent.flatMap(s => s.body.rows.map(r => r.id))

describe('gửi sổ máy quấn lên app', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrap-up-')); sent = []; reply = () => 200; clock = T0
    const { openStore } = await import(file('wrap-store.mjs')) as { openStore(d: string): Store }
    store = openStore(dir)
  })
  it('chưa khai nơi gửi thì không gọi gì', async () => {
    store.add(pass(1), T0); const u = await make(); await u.tick()
    expect(sent).toEqual([]); expect(u.state().on).toBe(false)
  })
  it('gửi đủ, không gửi lại dòng cũ, khởi động lại vẫn nhớ, ảnh chỉ gửi số lượng', async () => {
    config(); for (let i = 0; i < 450; i++) store.add(pass(i), T0)
    store.add({ type: 'gap', from: T0 + 1.5, to: T0 + 9, why: 'tắt' }, T0)
    let u = await make(); await u.tick()
    expect(sent.map(s => s.body.rows.length)).toEqual([200, 200, 51]); expect(new Set(ids()).size).toBe(451); expect(u.state()).toMatchObject({ pending: 0, error: '' })
    expect(sent[0]).toMatchObject({ url: 'https://app.test/api/integration/v1/automation/wrap', key: 'k', body: { station_code: 'MQ1' } })
    expect(sent[0].body.rows[1]).toEqual({ type: 'pass', id: '20261230-100001', start: T0 + 1000, end: T0 + 1900, spin: 501, codes: [{ text: 'A1', reads: 3 }], photos: 1 })
    expect(sent[2].body.rows.at(-1)).toMatchObject({ type: 'gap', id: `gap-${T0 + 2}`, why: 'tắt' })
    await u.tick(); expect(sent.length).toBe(3)
    u = await make(); store.add(pass(999), T0); await u.tick()
    expect(sent.length).toBe(4); expect(sent[3].body.rows.map(r => r.id)).toEqual(['20261230-100999'])
  })
  it('mất mạng: báo lỗi, nghỉ giãn dần, có mạng thì gửi tiếp không sót', async () => {
    config(); store.add(pass(1), T0); reply = () => 0
    const u = await make(); await u.tick()
    expect(u.state()).toMatchObject({ pending: 1, error: 'Không gọi được app (mất mạng?)' })
    reply = () => 200; await u.tick(); expect(sent).toEqual([])           // đang nghỉ
    clock += 15_001; await u.tick(); expect(ids()).toEqual(['20261230-100001']); expect(u.state()).toMatchObject({ pending: 0, error: '' })
  })
  it('mất mạng lâu: có mạng lại thì gửi trong 30 giây; app trả lỗi thì vẫn giãn tới 5 phút', async () => {
    const after = async (s: number) => { sent = []; reply = () => s; const u = await make(); for (let i = 0; i < 120; i++) { await u.tick(); clock += 5000 } reply = () => 200; for (let i = 1; i < 100; i++) { await u.tick(); if (sent.length) return i * 5; clock += 5000 } return 999 }
    config(); store.add(pass(1), T0); expect(await after(0)).toBeLessThanOrEqual(35)
    store.add(pass(2), T0); expect(await after(401)).toBeGreaterThan(60)
  })
  it('một dòng app không nhận thì chỉ bỏ dòng đó, các dòng khác vẫn lên', async () => {
    config(); for (let i = 0; i < 9; i++) store.add(pass(i), T0)
    reply = rows => (rows.some(r => r.id.endsWith('4')) ? 400 : 200)
    const u = await make(); await u.tick()
    expect(ids().length).toBe(8); expect(u.state()).toMatchObject({ pending: 0, error: '' })
  })
  it('khoá sai hay bị thu hồi thì giữ nguyên dòng chờ', async () => {
    config(); store.add(pass(1), T0); reply = () => 401
    const u = await make(); await u.tick(); expect(u.state()).toMatchObject({ pending: 1, error: 'dòng hỏng' })
  })
  it('xóa sổ rồi đếm lại: dòng mới vẫn lên dù ít hơn số đã gửi', async () => {
    config(); for (let i = 0; i < 5; i++) store.add(pass(i), T0)
    const u = await make(); await u.tick(); store.clear(); u.reset(); store.add(pass(50), T0); await u.tick()
    expect(ids().at(-1)).toBe('20261230-100050')
  })
  it('một máy nhiều kho: đổi kho khi còn dòng chưa gửi thì dòng nào về đúng kho dòng đó', async () => {
    config({ warehouse_id: 'K0' }); let wh = 'KA'
    const put = (i: number, w?: string) => store.add({ ...pass(i), ...(w ? { wh: w } : {}) }, T0), where = () => sent.map(s => [s.body.warehouse_id, s.body.rows.map(r => Number(r.id.slice(-2)))])
    put(1); put(2, 'KA'); put(3, 'KA'); put(4, 'KB'); put(5, 'KA')                 // dòng 1 của bản cũ, chưa mang kho ⇒ kho khai trong file
    let u = await make(() => wh); wh = 'KB'
    reply = rows => (rows.some(r => r.id.endsWith('04')) ? 500 : 200); await u.tick()
    expect(where()).toEqual([['K0', [1]], ['KA', [2, 3]]]); expect(u.state().pending).toBe(2)
    sent = []; reply = () => 200; u = await make(() => wh); await u.tick()       // khởi động lại giữa chừng: đi tiếp từ chỗ dừng
    expect(where()).toEqual([['KB', [4]], ['KA', [5]]]); expect(u.state()).toMatchObject({ pending: 0, error: '' })
  })
  it('file không khai kho: chưa chọn kho thì chưa gửi, chọn rồi thì gửi', async () => {
    config({ warehouse_id: undefined }); store.add(pass(1), T0); let wh: string | null = null
    const u = await make(() => wh); await u.tick(); expect(sent).toEqual([]); expect(u.state().on).toBe(false)
    wh = 'KA'; await u.tick(); expect(sent.map(s => s.body.warehouse_id)).toEqual(['KA'])
  })
  it('không gửi khoá qua đường không mã hoá', async () => {
    config({ url: 'http://app.test' }); store.add(pass(1), T0); const u = await make(); await u.tick()
    expect(sent).toEqual([]); expect(u.state().error).toContain('https')
  })
})
