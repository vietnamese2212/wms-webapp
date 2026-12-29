// Cầu nối camera → app (scripts/cognex/bridge-server.mjs): hình cỡ nửa để xem và hình cỡ đủ để tìm mã là hai luồng riêng.
// 29/12: màn Quét loạt nhận hình 5 MP rồi tìm mã lại trong trình duyệt ⇒ 2 hình/giây trên laptop, trong khi cầu nối đã đọc mã sẵn.
import { describe, it, expect } from 'vitest'
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { LINKED_CAMS } from '../../../frontend/src/utils/cognexCam'

const file = (f: string) => pathToFileURL(resolve(__dirname, '../../../scripts', f)).href
interface Bridge { state: string; pushFrame(full: Buffer | null, half?: Buffer | null): void; previewWanted(): boolean; fullWanted(): boolean }
const freePort = () => new Promise<number>(done => { const s = createServer().listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => done(typeof a === 'object' && a ? a.port : 0)) }) })
async function open(halves: boolean) {
  const { startBridge }: { startBridge(o: object): Bridge } = await import(file('cognex/bridge-server.mjs'))
  const port = await freePort(), b = startBridge({ name: 'thử', port, want: { exposure: 1000, gain: 1 }, halves })
  b.state = 'READY'
  const get = async (q: string) => { const r = await fetch(`http://127.0.0.1:${port}/frame?after=0${q}`); return r.ok ? await r.text() : r.status }
  return { b, get }
}

describe('cầu nối camera', () => {
  it('xin cỡ nửa ⇒ nhận cỡ nửa; xin cỡ đủ ⇒ nhận cỡ đủ; biết ai đang xin loại nào', async () => {
    const { b, get } = await open(true)
    expect(b.previewWanted()).toBe(false)
    b.pushFrame(Buffer.from('DU'), Buffer.from('NUA'))
    expect(await get('&half=1')).toBe('NUA'); expect(b.previewWanted()).toBe(true); expect(b.fullWanted()).toBe(false)
    expect(await get('')).toBe('DU'); expect(b.fullWanted()).toBe(true)
  })
  it('chưa có hình cỡ nửa ⇒ chờ hình cỡ nửa, không trả tạm cỡ đủ (màn chốt cỡ khung theo hình đầu tiên)', async () => {
    const { b, get } = await open(true)
    b.pushFrame(Buffer.from('DU'))
    const asked = get('&half=1'); setTimeout(() => b.pushFrame(null, Buffer.from('NUA')), 100)
    expect(await asked).toBe('NUA')
  })
  it('cầu nối không có cỡ nửa (Cognex) ⇒ mọi lượt xin nhận hình cỡ đủ', async () => {
    const { b, get } = await open(false)
    b.pushFrame(Buffer.from('DU')); expect(await get('&half=1')).toBe('DU')
  })
  it('chỉ camera mà cầu nối tự đọc mã mới được bỏ bước tìm mã trong trình duyệt', () => {
    expect(LINKED_CAMS.sentech.bridgeDecodes).toBe(true); expect(LINKED_CAMS.cognex.bridgeDecodes).toBe(false)
  })
  it('thu nửa hình = trung bình từng ô 2×2', async () => {
    const { halve }: { halve(s: Uint8Array, w: number, h: number): Uint8Array } = await import(file('sentech/enhance.mjs'))
    expect([...halve(Uint8Array.from([0, 4, 10, 10, 4, 8, 10, 10]), 4, 2)]).toEqual([4, 10])
  })
})
