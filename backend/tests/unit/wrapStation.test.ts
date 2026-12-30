// Trạm "Đọc pallet trên máy quấn" (scripts/sentech/wrap-*.mjs) — bảng tình huống người dùng chốt 29/12: docs/plans/WRAP_STATION_PLAN.md.
import { describe, it, expect, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { wrapRaw, wrapResult, wrapTems, wrapTotals, type WrapRow } from '../../../frontend/src/utils/wrapCam'

const file = (f: string) => pathToFileURL(path.resolve(__dirname, '../../../scripts/sentech', f)).href
interface Code { text: string; first: number; last: number; reads: number }
interface Pass { type: 'pass'; id: string; start: number; end: number; spin: number; codes: Code[]; photos: { n: number; tag: string }[]; again?: Record<string, number>; main?: string; cut?: boolean }
interface Gap { type: 'gap'; from: number; to: number; why: string }
interface Station { on(): boolean; decodes(t: number): boolean; onHalf(px: Uint8Array, w: number, h: number, t: number): void; onCode(text: string, t: number, p: number[][]): void
  handle(req: object, url: URL, res: object, json: (code: number, body: unknown) => void): Promise<boolean>; prune(): number }
const W = 480, H = 400, A = '191226_510000488_5_P_109_D', B = '191226_510000488_5_P_113_D', T0 = Date.UTC(2026, 11, 29, 3)
const dirs: string[] = []
afterAll(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })))

/** Bàn quấn giả: trên là xưởng lộn xộn, dưới là con lăn sọc chéo; pallet = khối thùng có vân dọc trượt theo góc quay. `lamp` = độ sáng xưởng, `shift` = camera bị xê dịch (điểm ảnh), `look` = pallet khác thì vân khác. */
const drawn = new Map<string, Uint8Array>()
function scene({ pallet = false, angle = 0, person = false, lamp = 1, shift = 0, look = 0, slide = 0 }) {
  const turn = angle % 30, key = [pallet, turn, person, lamp, shift, look, slide].join()   // cùng cảnh thì dùng lại hình đã vẽ
  const old = drawn.get(key) ?? draw(pallet, turn, person, lamp, shift, look * 23 + slide)
  drawn.set(key, old)
  return old.slice()
}
const clutter = (x: number, y: number) => Math.floor(y / 13 + 3 * Math.sin(y * 0.05 + (x / 14 | 0) * 1.7)) + 9      // đồ đạc cao thấp lộn xộn, không lặp đều như khe thùng
function draw(pallet: boolean, angle: number, person: boolean, lamp: number, shift: number, slide: number) {
  const px = new Uint8Array(W * H)
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const x = X + shift, y = Y + shift, u = x + angle * 26 + slide
    let v = (y > 300 ? 60 + ((y + x * 0.6) % 24 < 12 ? 50 : 0) : 70 + ((x / 14 | 0) * 71 + clutter(x, y) * 97) % 60) + (x % 80 < 6 ? -30 : 0)
    if (pallet && x > 90 && x < 390 && y > 40 && y < 370) v = 90 + (u % 60 < 8 ? -60 : 0) + (y % 40 < 5 ? -50 : 0) + (((u / 60 | 0) * 37 + (y / 40 | 0) * 53) % 40)
    if (person && x > 200 && x < 260 && y > 100 && y < 370) v = 30 + (((x + angle) * 7 + y * 3) % 23)
    px[Y * W + X] = Math.min(255, Math.max(0, 4 + v * lamp + ((x * 31 + y * 17 + angle) % 5) - 2))
  }
  return px
}
async function open(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrap-')), photoNow = true) {
  dirs.push(dir)
  const { createWrapStation }: { createWrapStation(o: object): Station } = await import(file('wrap-station.mjs'))
  const bridge = { want: { exposure: 1000, gain: 1 }, state: 'READY', shots: 0 }, st = createWrapStation({ dir, bridge, photoNow })
  const call = async <R>(method: string, url: string): Promise<R> => { let out: unknown; await st.handle({ method }, new URL(url, 'http://x'), {}, (_c, b) => { out = b }); return out as R }
  let t = T0, held: Uint8Array | null = null
  const c = {
    dir, st, bridge, call, get t() { return t }, set t(v: number) { t = v }, awake: 0, looks: 0,
    /** Chạy `sec` giây, 4 hình mỗi giây; `code` = mã đọc được mỗi nửa giây khi trạm đang giải mã. */
    run(sec: number, o: { pallet?: boolean; spin?: boolean; person?: boolean; lamp?: number; code?: string; at?: number; shift?: number; look?: number; flicker?: boolean }) {
      if (held && !o.pallet) for (let i = 0; i < 8; i++) { t += 250; st.onHalf(held.slice(), W, H, t) }      // pallet không biến mất khi đang quay: bàn dừng 2 giây rồi mới đi
      held = null
      for (let i = 0; i < sec * 4; i++) {
        t += 250; const px = scene({ pallet: o.pallet, person: o.person, lamp: o.flicker ? [0.75, 1.3, 1, 1.2, 0.8][i % 5] : o.lamp, shift: o.shift, look: o.look, angle: o.spin ? t / 250 : 0 })
        st.onHalf(px, W, H, t); if (o.pallet) held = px
        c.looks++; if (st.decodes(t)) { c.awake++; if (o.code && i % 2) { const x = o.at ?? 0.5; st.onCode(o.code, t, [[x, .5], [x + .03, .5], [x + .03, .54], [x, .54]]) } }
      }
    },
    async start() { await call('POST', '/wrap/set?on=1'); c.run(1, {}) },
    rows: async () => (await call<{ rows: (Pass | Gap)[] }>('GET', '/wrap/day?day=2026-12-29')).rows,
    passes: async () => (await c.rows()).filter((r): r is Pass => r.type === 'pass'),
  }
  return c
}

describe('máy quấn: bảng tình huống', () => {
  it('một tem đọc nhiều vòng, có lúc bàn dừng ⇒ một pallet, có ảnh; pallet sau là lượt khác', async () => {
    const c = await open(); await c.start()
    c.run(12, { pallet: true, spin: true, code: A }); c.run(20, { pallet: true }); c.run(6, { pallet: true, spin: true, code: A }); c.run(5, {})
    c.run(12, { pallet: true, spin: true, code: B }); c.run(5, {})
    const p = await c.passes()
    expect(p.map(x => x.codes.map(k => k.text))).toEqual([[A], [B]])
    expect(p[0].codes[0].reads).toBeGreaterThan(20); expect(p[0].end - p[0].start).toBeGreaterThan(37_000); expect(p[0].end - p[0].start).toBeLessThan(41_000)
    expect(p[0].photos.map(x => x.tag)).toContain('tem')
    expect(fs.readdirSync(path.join(c.dir, 'anh', '2026-12-29')).length).toBe(p[0].photos.length + p[1].photos.length)
  })
  it('không đọc được tem ⇒ báo khi pallet còn trên bàn và vẫn ghi một lượt không mã', async () => {
    const c = await open(); await c.start(); c.run(34, { pallet: true, spin: true })
    expect((await c.call<{ alarm: { seq: number } }>('GET', '/wrap/state')).alarm.seq).toBe(1)
    c.run(5, {}); const p = await c.passes(); expect(p).toHaveLength(1); expect(p[0].codes).toEqual([])
  })
  it('quấn nhanh dưới nửa phút mà không đọc được tem ⇒ vẫn có một dòng "Không có mã", không lặng lẽ bỏ qua', async () => {
    const c = await open(); await c.start(); c.run(18, { pallet: true, spin: true }); c.run(5, {})
    expect((await c.passes()).map(p => p.codes)).toEqual([[]])
  })
  it('hai tem khác mã trên một pallet ⇒ một lượt, ghi cả hai mã, tìm mã nào cũng ra', async () => {
    const c = await open(); await c.start(); c.run(6, { pallet: true, spin: true, code: A }); c.run(6, { pallet: true, spin: true, code: B }); c.run(5, {})
    expect((await c.passes()).map(x => x.codes.map(k => k.text))).toEqual([[A, B]])
    expect((await c.call<{ rows: Pass[] }>('GET', '/wrap/find?q=p_113')).rows).toHaveLength(1)
  })
  it('mã đã qua bàn trước đó ⇒ kèm giờ lần trước, kể cả sau khi khởi động lại cầu nối', async () => {
    const c = await open(); await c.start(); c.run(10, { pallet: true, spin: true, code: A }); c.run(5, {})
    const d = await open(c.dir); d.t = c.t + 1000; d.run(10, { pallet: true, spin: true, code: A }); d.run(5, {})
    const p = await d.passes(); expect(p).toHaveLength(2); expect(p[0].again).toBeUndefined(); expect(p[1].again?.[A]).toBe(p[0].end)
  })
  it('người đi qua, đứng làm việc cạnh bàn ⇒ không ghi gì', async () => {
    const c = await open(); await c.start(); c.run(30, { person: true, spin: true }); c.run(5, {}); expect(await c.rows()).toEqual([])
  })
  it('xe nâng đưa pallet lên rồi lấy đi ngay, không quay, không mã ⇒ không ghi, không để lại ảnh', async () => {
    const c = await open(); await c.start(); c.run(5, { pallet: true, spin: true }); c.run(10, { pallet: true }); c.run(5, {})
    expect(await c.rows()).toEqual([]); expect(fs.readdirSync(path.join(c.dir, 'anh', '2026-12-29'))).toEqual([])
  })
  it('tem của pallet xếp chờ bên cạnh (không quay) ⇒ không tính', async () => {
    const c = await open(); await c.start(); c.run(36, { pallet: true, spin: true, code: B, at: 0.92 }); c.run(5, {})
    expect((await c.passes())[0].codes).toEqual([])
  })
  it('bàn trống hoặc pallet đứng yên ⇒ nghỉ giải mã; quay lại là giải tiếp', async () => {
    const c = await open(); await c.start(); c.awake = c.looks = 0
    c.run(60, {}); expect(c.awake).toBe(0)
    c.run(8, { pallet: true, spin: true }); c.awake = 0; c.run(60, { pallet: true }); expect(c.awake).toBeLessThan(16)
    c.awake = 0; c.run(5, { pallet: true, spin: true }); expect(c.awake).toBeGreaterThan(16)
  })
  it('đèn xưởng sáng thêm, tối còn một nửa hoặc nhấp nháy ⇒ không tưởng là pallet, vẫn nghỉ giải mã được', async () => {
    const c = await open(); await c.start(); c.run(10, { lamp: 0.5 }); c.run(10, { lamp: 1.4 }); c.run(10, { lamp: 0.45 }); c.awake = 0; c.run(20, { flicker: true }); expect(c.awake).toBeLessThan(16); expect(await c.rows()).toEqual([])
    c.run(10, { pallet: true, spin: true, lamp: 0.5, code: A }); c.run(5, { lamp: 0.5 }); expect(await c.passes()).toHaveLength(1)
  })
  it('mất camera giữa lượt ⇒ chốt lượt dở, ghi khoảng không theo dõi; người tắt thì ghi đúng lý do', async () => {
    const c = await open(); await c.start(); c.run(10, { pallet: true, spin: true, code: A })
    const lost = c.t; c.t += 60_000; c.run(3, {})
    const r = await c.rows(); expect(r.map(x => x.type)).toEqual(['pass', 'gap'])
    expect((r[0] as Pass).cut).toBe(true); expect((r[1] as Gap).from).toBe(lost); expect((r[1] as Gap).to - lost).toBeGreaterThan(60_000)
    await c.call('POST', '/wrap/set?on=0'); c.t += 60_000; await c.call('POST', '/wrap/set?on=1'); c.run(1, {})
    expect(((await c.rows()).at(-1) as Gap).why).toContain('tắt')
  })
  it('máy tắt ngang giữa lượt ⇒ mở lại vẫn còn lượt đó và khoảng trống', async () => {
    const c = await open(); await c.start(); c.run(12, { pallet: true, spin: true, code: A })
    fs.appendFileSync(path.join(c.dir, 'so', '2026-12-29.jsonl'), '{"type":"pa')   // dòng viết dở lúc mất điện
    const d = await open(c.dir); d.t = c.t + 300_000; d.run(2, {})
    const r = await d.rows(); expect(r.map(x => x.type)).toEqual(['pass', 'gap']); expect((r[0] as Pass).codes[0].text).toBe(A)
  })
  it('camera bị xê dịch giữa các lượt, và ngay lúc đang quấn ⇒ vẫn đúng từng pallet', async () => {
    const c = await open(); await c.start(); const codes = [A, B, '291226_510000219_73_U_48_B']
    for (const [i, code] of codes.entries()) {
      const shift = i * 17
      c.run(12, { pallet: true, spin: true, shift, code }); c.run(20, { pallet: true, spin: true, shift: shift + 9, code }); c.run(6, { pallet: true, shift: shift + 9 }); c.run(10, { shift: shift + 9 })
    }
    const p = await c.passes(); expect(p.map(x => x.codes.map(k => k.text))).toEqual(codes.map(x => [x]))
    for (let i = 1; i < p.length; i++) expect(p[i].start).toBeGreaterThanOrEqual(p[i - 1].end)
  })
  it('bật máy khi pallet đang quấn dở ⇒ ghi ngay, hiện mã khi pallet còn trên bàn', async () => {
    const c = await open(); await c.call('POST', '/wrap/set?on=1'); c.run(8, { pallet: true, spin: true, code: A })
    expect((await c.call<{ pass: { codes: Code[] } | null }>('GET', '/wrap/state')).pass?.codes[0].text).toBe(A)
  })
  it('pallet sau lên ngay, máy không kịp thấy bàn trống ⇒ vẫn là hai pallet, kể cả khi pallet sau không có tem', async () => {
    const c = await open(); await c.start()
    c.run(40, { pallet: true, spin: true, code: A }); c.run(6, { pallet: true }); c.run(2, { person: true, spin: true, pallet: true })
    c.run(8, { pallet: true, look: 1 }); c.run(40, { pallet: true, spin: true, look: 1 }); c.run(6, { pallet: true, look: 1 }); c.run(6, {})
    expect((await c.passes()).map(p => p.codes.map(k => k.text))).toEqual([[A], []])
  })
  it('pallet A còn dính tem cũ B ⇒ một pallet, tem của pallet là A (cùng lô với pallet vừa quấn), B là tem khác — dù đọc được B trước, dù khởi động lại cầu nối', async () => {
    const OLD = '011126_510000219_73_R_41_B', LOT = (n: number) => `191226_510000488_5_P_${n}_D`
    const c = await open(); await c.start(); c.run(10, { pallet: true, spin: true, code: LOT(107) }); c.run(6, {})
    c.run(6, { pallet: true, spin: true, code: OLD }); c.run(6, { pallet: true, spin: true, code: LOT(108) })
    expect((await c.call<{ pass: Pass }>('GET', '/wrap/state')).pass.main).toBe(LOT(108)); c.run(6, {})      // thấy ngay khi pallet còn trên bàn
    const p = await c.passes(); expect(p).toHaveLength(2); expect(p[1].main).toBe(LOT(108)); expect(wrapResult(p[1])).toBe('multi')
    expect(wrapTems(p[1] as never).map(x => [x.text, x.role])).toEqual([[LOT(108), 'own'], [OLD, 'other']])
  })
  it('không đủ căn cứ thì để "chưa rõ", không đoán: chưa có pallet nào trước đó · hai tem cùng một lô · tem cùng lô đã qua bàn còn tem kia chưa', async () => {
    const { mainCode, lotOf }: { mainCode(c: { text: string }[], lots: string[], seen?: (s: string) => boolean): string | null; lotOf(s: string): string } = await import(file('wrap-logic.mjs'))
    const X = '011126_510000219_73_R_41_B', c = (...s: string[]) => s.map(text => ({ text })), lots = [lotOf(A)]
    expect(mainCode(c(A, X), [])).toBeNull(); expect(mainCode(c(A, B), lots)).toBeNull(); expect(mainCode(c(A, X), lots, s => s === A)).toBeNull()
    expect(mainCode(c(X, A), lots)).toBe(A); expect(mainCode(c(X, A), lots, () => true)).toBe(A); expect(mainCode(c(X), lots)).toBe(X)
    expect(lotOf('510000488;1;TA260705A018;05/07/2026;05/07/2027;1;10:20')).toBe(lotOf('510000488;1;TA260705A019.2;05/07/2026;05/07/2027;1;10:25'))
  })
  it('hai pallet khác nhau in trùng mã, đi liền nhau ⇒ hai dòng, dòng sau kèm giờ lần trước (không gộp làm mất một pallet)', async () => {
    const c = await open(); await c.start()
    c.run(20, { pallet: true, spin: true, code: A }); c.run(8, {}); c.run(20, { pallet: true, spin: true, look: 1, code: A }); c.run(6, {})
    const p = await c.passes(); expect(p.map(x => x.codes.map(k => k.text))).toEqual([[A], [A]]); expect(p[0].again).toBeUndefined(); expect(p[1].again?.[A]).toBe(p[0].end)
    expect(p.map(wrapResult)).toEqual(['ok', 'again'])
    expect(fs.readdirSync(path.join(c.dir, 'anh', '2026-12-29')).sort()).toEqual(p.flatMap(x => x.photos.map(f => `${x.id}-${f.n}.jpg`)).sort())
  })
  it('mới bật máy, chưa thấy bàn trống lần nào sau một pallet: nhích bàn sang góc khác rồi quấn tiếp ⇒ ghi cả hai lần quấn, lần sau là "Trùng mã" nên không lẫn vào số "Đọc được"', async () => {
    const c = await open(); await c.start()
    c.run(10, { pallet: true, spin: true, code: A }); c.run(6, { pallet: true }); c.run(20, { pallet: true, look: 1 }); c.run(10, { pallet: true, spin: true, code: A }); c.run(6, {})
    expect(wrapTotals(await c.passes() as WrapRow[])).toMatchObject({ turns: 2, ok: 1, again: 1 })
  })
  /** Hai pallet đầu ngày: máy tự học bàn trống trông thế nào. */
  const learnt = async (shift = 0) => { const c = await open(); await c.start(); c.run(10, { shift }); c.run(20, { pallet: true, spin: true, code: A, shift }); c.run(10, { shift }); return c }
  const codesOf = (p: Pass[]) => p.map(x => x.codes.map(k => k.text))
  it('từ lúc vào tới lúc ra là một pallet: nhích bàn sang góc khác nhiều lần rồi quấn tiếp vẫn một dòng', async () => {
    const c = await learnt()
    for (const look of [0, 1, 2]) { c.run(12, { pallet: true, spin: true, look, code: B }); c.run(20, { pallet: true, look }) }
    c.run(10, {})
    const p = await c.passes(); expect(codesOf(p)).toEqual([[A], [B]]); expect((p[1].end - p[1].start) / 1000).toBeGreaterThan(90)
  })
  it('tem thứ hai chỉ hiện ra ở lần quấn sau, khi pallet chưa ra ⇒ là hai tem trên một pallet', async () => {
    const c = await learnt()
    c.run(40, { pallet: true, spin: true, code: B }); c.run(15, { pallet: true }); c.run(40, { pallet: true, spin: true, look: 1, code: '291226_510000219_73_U_48_B' }); c.run(10, {})
    expect(codesOf(await c.passes())).toEqual([[A], [B, '291226_510000219_73_U_48_B']])
  })
  it('hai pallet trùng mã, pallet nào cũng nhích bàn ⇒ đúng hai dòng, không thừa không thiếu', async () => {
    const c = await learnt()
    for (const look of [0, 5]) { c.run(12, { pallet: true, spin: true, look, code: B }); c.run(10, { pallet: true, look: look + 1 }); c.run(12, { pallet: true, spin: true, look, code: B }); c.run(8, {}) }
    expect(codesOf(await c.passes())).toEqual([[A], [B], [B]])
  })
  it('bàn trống mà hình không yên, không giống lần trước (bàn xoay không, người đi qua, pallet kế chờ sát mép) ⇒ hết thấy khe thùng là pallet đã ra, không dính pallet sau (hiện trường 30/12)', async () => {
    interface Thumb { v: Float32Array; w: number; h: number; light: number }
    const L = await import(file('wrap-logic.mjs')) as { newWrapState(): object; wrapStep(s: object, f: { t: number; thumb: Thumb; boxes: number | null }): { type: string; pass: Pass }[]; wrapCode(s: object, h: { text: string; t: number; x: number; y: number }): unknown }
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const noise = (): Thumb => ({ v: Float32Array.from({ length: 80 * 80 }, () => 20 + 80 * rnd()), w: 80, h: 80, light: 1 }), rest = noise()
    const play = (khe: boolean) => {
      const s = L.newWrapState(), out: string[][] = []; let t = 1e12
      const run = (sec: number, boxes: number, still: boolean, text?: string) => { for (let i = 0; i < sec * 4; i++) { t += 250; for (const e of L.wrapStep(s, { t, thumb: still ? rest : noise(), boxes: khe ? boxes : null })) if (e.type === 'close') out.push(e.pass.codes.map(c => c.text)); if (text && i % 4 === 0) L.wrapCode(s, { text, t, x: .5, y: .5 }) } }
      for (const code of [A, B]) { run(40, 0.8, false, code); run(3, 0.8, true); run(12, 0.05, false) }
      return out
    }
    expect(play(true)).toEqual([[A], [B]])
    expect(play(false)).not.toEqual([[A], [B]])          // chỉ nhìn cảnh trống thì dính: đúng lỗi đã gặp
  })
  it('camera bị xê dịch nhiều khi pallet đang trên bàn và có nhích bàn ⇒ không dính hai pallet làm một', async () => {
    const c = await learnt()
    for (const [i, code] of [B, '291226_510000219_73_U_48_B', '291226_510000219_73_U_49_B'].entries()) { const shift = 60 + i * 5; c.run(30, { pallet: true, spin: true, shift, code }); c.run(8, { pallet: true, shift }); c.run(12, { shift }) }
    expect(codesOf(await c.passes())).toEqual([[A], [B], ['291226_510000219_73_U_48_B'], ['291226_510000219_73_U_49_B']])
  })
  it('ảnh nén ở luồng riêng: lượt bị bỏ khi ảnh còn đang nén ⇒ ảnh đúng tên, không sót ảnh thừa', async () => {
    const c = await open(undefined, false); await c.start(); const pics = () => fs.readdirSync(path.join(c.dir, 'anh', '2026-12-29')).sort()
    c.run(10, { pallet: true, spin: true, code: A }); c.run(6, {})
    c.run(5, { pallet: true, spin: true }); c.run(6, {})                    // không mã, quay ít: bỏ
    const p = await c.passes(), want = p[0].photos.map(x => `${p[0].id}-${x.n}.jpg`).sort(); expect(p).toHaveLength(1); expect(want.length).toBeGreaterThan(2)
    await expect.poll(() => { try { return pics().length } catch { return 0 } }, { timeout: 15_000 }).toBeGreaterThanOrEqual(want.length)
    await new Promise(r => setTimeout(r, 300)); expect(pics()).toEqual(want)
  }, 20_000)
  it('bàn chậm dần rồi mới dừng hẳn, dừng nhiều lần ⇒ vẫn một pallet, không cắt vụn', async () => {
    const c = await open(); await c.start()
    for (let k = 0; k < 4; k++) {
      c.run(8, { pallet: true, spin: true, code: A })
      for (let i = 1; i <= 16; i++) { c.t += 250; c.st.onHalf(scene({ pallet: true, slide: Math.round(30 * (1 - (1 - i / 16) ** 2)) }), W, H, c.t) }     // bốn giây chậm dần, mỗi hình chỉ nhích vài điểm
      for (let i = 0; i < 40; i++) { c.t += 250; c.st.onHalf(scene({ pallet: true, slide: 30 }), W, H, c.t) }
    }
    c.run(6, {}); expect((await c.passes()).map(p => p.codes.map(k => k.text))).toEqual([[A]])
  })
  it('hai pallet nối nhau mà bàn không dừng lần nào ⇒ tách theo mã khi mã cũ đã lâu không thấy', async () => {
    const c = await open(); await c.start()
    c.run(20, { pallet: true, spin: true, code: A }); c.run(30, { pallet: true, spin: true }); c.run(20, { pallet: true, spin: true, code: B }); c.run(6, {})
    expect((await c.passes()).map(p => p.codes.map(k => k.text))).toEqual([[A], [B]])
  })
  it('dừng năm phút vá màng, có người đứng trước pallet, rồi quấn tiếp ⇒ vẫn một pallet', async () => {
    const c = await open(); await c.start()
    c.run(15, { pallet: true, spin: true, code: A }); c.run(120, { pallet: true }); c.run(60, { pallet: true, person: true }); c.run(120, { pallet: true }); c.run(15, { pallet: true, spin: true, code: A }); c.run(6, {})
    expect((await c.passes()).map(p => p.codes.map(k => k.text))).toEqual([[A]])
  })
  it('hai tem khác mã thay nhau hiện ra theo vòng quay ⇒ vẫn là một pallet', async () => {
    const c = await open(); await c.start()
    for (let i = 0; i < 6; i++) { c.run(4, { pallet: true, spin: true, code: i % 2 ? B : A }); c.run(4, { pallet: true, spin: true }) }
    c.run(5, {}); expect((await c.passes()).map(p => p.codes.length)).toEqual([2])
  })
  it('camera lắp xoay 90° ⇒ vị trí tem tính trên hình đã xoay', async () => {
    const { rotate, rotatePoint }: { rotate(p: Uint8Array, w: number, h: number, d: number): { px: Uint8Array; w: number; h: number }; rotatePoint(p: number[], d: number): number[] } = await import(file('wrap-logic.mjs'))
    const w = 4, h = 3, src = new Uint8Array(12); src[1 * w + 3] = 9
    for (const d of [0, 90, 180, 270]) { const r = rotate(src, w, h, d), i = r.px.indexOf(9), [x, y] = rotatePoint([3.5 / w, 1.5 / h], d); expect([i % r.w + .5, (i / r.w | 0) + .5]).toEqual([Math.round(x * r.w * 2) / 2, Math.round(y * r.h * 2) / 2]) }
  })
})

describe('máy quấn: báo cáo và dữ liệu thô (máy chỉ ghi nhận, người đối chiếu kết luận)', () => {
  const code = (text: string) => ({ text, first: T0, last: T0, reads: 3 })
  const pass = (n: number, codes: string[], again?: Record<string, number>): WrapRow => ({ type: 'pass', id: 'L' + n, start: T0 + n * 60_000, end: T0 + n * 60_000 + 40_000, spin: 30_000, codes: codes.map(code), others: [], photos: [], again })
  const rows: WrapRow[] = [pass(1, [A]), pass(2, []), pass(3, [A], { [A]: T0 }), pass(4, [A, B], { [A]: T0 }), pass(5, [A, B], { [A]: T0, [B]: T0 }), { type: 'gap', from: T0, to: T0 + 5000, why: 'Mất camera' }]
  it('pallet nhiều mã luôn là "Nhiều mã", kể cả khi có mã đã qua bàn; bốn ô cộng lại đúng bằng số lượt quấn', () => {
    expect(rows.flatMap(r => r.type === 'pass' ? [wrapResult(r)] : [])).toEqual(['ok', 'none', 'again', 'multi', 'multi'])
    const t = wrapTotals(rows); expect(t).toEqual({ turns: 5, ok: 1, none: 1, again: 1, multi: 2, blindMs: 5000 }); expect(t.ok + t.none + t.again + t.multi).toBe(t.turns)
  })
  it('dữ liệu thô: mỗi mã một dòng, không mã vẫn có dòng, đủ ngày giờ Việt Nam và giờ lần trước', () => {
    const raw = wrapRaw(rows)
    expect(raw.map(r => [r['Số lượt'], r['Mã tem']])).toEqual([['L1', A], ['L2', ''], ['L3', A], ['L4', A], ['L4', B], ['L5', A], ['L5', B], ['', '']])
    expect(raw[0]).toMatchObject({ 'Giờ vào': '2026-12-29 10:01:00', 'Vai trò tem': 'Tem của pallet', 'Mã hàng': '510000488', 'Kết quả': 'Đọc được', 'Lần trước qua bàn': '' })
    expect(raw[3]['Vai trò tem']).toBe('Chưa rõ tem nào đúng'); expect(raw[3]['Lần trước qua bàn']).toBe('2026-12-29 10:00:00'); expect(raw[4]['Lần trước qua bàn']).toBe(''); expect(raw[7]['Ghi chú']).toBe('Mất camera')
    expect(new Set(raw.map(r => Object.keys(r).join())).size).toBe(1)
  })
})

describe('gói cầu nối cho máy khác', () => {
  it('chép đủ mọi file mà cầu nối nạp (thiếu một file là mở lên sập ngay)', () => {
    const dir = path.resolve(__dirname, '../../../scripts/sentech'), seen = new Set<string>(), walk = (f: string) => {
      if (seen.has(f)) return; seen.add(f)
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/['"](\.{1,2}\/[\w./-]+\.mjs)['"]/g)) { const q = path.resolve(path.dirname(f), m[1]); if (fs.existsSync(q)) walk(q) }
    }
    walk(path.join(dir, 'bridge.mjs')); const pack = fs.readFileSync(path.join(dir, 'pack.mjs'), 'utf8')
    expect(seen.size).toBeGreaterThan(8)
    expect([...seen].map(f => path.basename(f)).filter(f => !pack.includes('/' + f + "'"))).toEqual([])
  })
})

describe('máy quấn: ghi mẫu để chỉnh máy', () => {
  interface Sampler { idle(): boolean; state(): { on: boolean; passes: number; bytes: number }; set(v: boolean): boolean; clear(): void; begin(p: object, r: number[], d: number): void; end(p: object, l: object): void; drop(): void
    onFull(i: Uint8Array, w: number, h: number, t: number, s: { moving: boolean; empty: boolean }): void }
  const w = 320, h = 256, img = Uint8Array.from({ length: w * h }, (_, i) => (i * 7919) % 251)
  /** Chờ tới khi tấm vừa gửi ghi xong (không chờ theo giờ cố định: máy đang nặng thì luồng nén khởi động mất cả giây). */
  const written = async (s: Sampler) => { do await new Promise(r => setTimeout(r, 5)); while (!s.idle()) }
  async function record(limits: object, passes: number, shots: number) {
    const { createSampler }: { createSampler(d: string, o: object): Sampler } = await import(file('wrap-sample.mjs'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrap-')); dirs.push(dir)
    const s = createSampler(dir, { limits }); let t = T0
    s.set(true); s.onFull(img, w, h, t += 1000, { moving: false, empty: true }); await written(s)
    for (let p = 0; p < passes; p++) {
      const pass = { id: `20261229-1000${String(p).padStart(2, '0')}`, start: t, end: t + 9, codes: [] }
      s.begin(pass, [0.25, 0.25, 0.75, 0.75], 90)
      for (let i = 0; i < shots; i++) { s.onFull(img, w, h, t += 400, { moving: true, empty: false }); await written(s) }
      s.end(pass, {})
    }
    let real = 0; const add = (d: string) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, f.name); if (f.isDirectory()) add(q); else real += fs.statSync(q).size } }
    add(path.join(dir, 'mau'))
    return { s, dir, real }
  }
  it('không bao giờ vượt trần dung lượng, tự dừng khi đủ; bật lại khi đã đủ thì không ghi thêm', async () => {
    const { s, real } = await record({ bytes: 600_000, passes: 4, shots: 99, everyMs: 300, quality: 90 }, 6, 8)
    expect(real).toBeLessThanOrEqual(600_000); expect(real).toBeGreaterThan(200_000); expect(s.state().bytes).toBe(real)
    expect(s.state().passes).toBeLessThanOrEqual(4); expect(s.state().on).toBe(false); expect(s.set(true)).toBe(false)
    s.clear(); expect(s.state()).toMatchObject({ passes: 0, bytes: 0 }); expect(s.set(true)).toBe(true)
  })
  it('đủ số tấm của một pallet thì thôi; mẫu đọc lại đúng vùng của hình gốc dù camera lắp xoay', async () => {
    const { dir } = await record({ bytes: 9e6, passes: 4, shots: 3, everyMs: 300, quality: 95 }, 1, 8), d = path.join(dir, 'mau', '20261229-100000')
    const shots = fs.readdirSync(d).filter(f => f.endsWith('.jpg')); expect(shots).toHaveLength(3)
    const { readJpegGray }: { readJpegGray(b: Buffer): { px: Uint8Array; w: number; h: number } } = await import(file('jpeg.mjs'))
    const a = readJpegGray(fs.readFileSync(path.join(d, shots[0]))), { crop } = JSON.parse(fs.readFileSync(path.join(d, 'tin.json'), 'utf8'))
    expect([a.w, a.h]).toEqual([crop.w, crop.h]); let off = 0
    for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) off += Math.abs(a.px[y * a.w + x] - img[(crop.y + y) * w + crop.x + x])
    expect(off / a.px.length).toBeLessThan(6)
  })
  it('người đi qua (lượt bị bỏ) ⇒ bỏ luôn mẫu của lượt đó', async () => {
    const { s } = await record({ bytes: 9e6, passes: 4, shots: 9, everyMs: 300, quality: 80 }, 1, 2), one = s.state().bytes
    s.begin({ id: '20261229-110000', start: T0 }, [0, 0, 1, 1], 0); s.onFull(img, w, h, T0 + 1e6, { moving: true, empty: false }); await written(s); s.drop()
    expect(s.state()).toMatchObject({ passes: 1, bytes: one })
  })
})

describe('máy quấn: ảnh trên đĩa', () => {
  it('file sổ đang bị chương trình khác giữ ⇒ không sập, không mất dòng, nhả ra là ghi bù', async () => {
    const { openStore }: { openStore(d: string): { add(r: object, t: number): void; flush(): boolean; read(d: string): object[] } } = await import(file('wrap-store.mjs'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrap-')); dirs.push(dir)
    const s = openStore(dir), f = path.join(dir, 'so', '2026-12-29.jsonl')
    fs.mkdirSync(f); s.add({ type: 'gap', from: 1 }, T0); s.add({ type: 'gap', from: 2 }, T0); expect(s.flush()).toBe(false)
    fs.rmdirSync(f); expect(s.flush()).toBe(true); expect(s.read('2026-12-29')).toHaveLength(2)
  })
  it('quá hạn hoặc quá dung lượng thì xoá ngày cũ trước, không đụng ảnh hôm nay và không đụng sổ', async () => {
    const { openStore }: { openStore(d: string, o: object): { addPhoto(id: string, n: number, t: number, b: Buffer): void; add(r: object, t: number): void; prune(now: number): number; photo(d: string, i: string, n: string): Buffer | null } } = await import(file('wrap-store.mjs'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrap-')); dirs.push(dir)
    const s = openStore(dir, { photoDays: 30, photoGb: 0.000002 }), day = 86400000
    for (const back of [40, 2, 1, 0]) { s.addPhoto('20261229-100000', 1, T0 - back * day, Buffer.alloc(900)); s.add({ type: 'gap' }, T0 - back * day) }
    s.prune(T0)
    expect(fs.readdirSync(path.join(dir, 'anh'))).toEqual(['2026-12-28', '2026-12-29']); expect(fs.readdirSync(path.join(dir, 'so'))).toHaveLength(4)
    expect(s.photo('2026-12-29', '../../cai-dat', '1')).toBeNull(); expect(s.photo('..', '20261229-100000', '1')).toBeNull()
  })
})

describe('máy quấn: xóa dữ liệu để đếm lại', () => {
  it('sổ, ảnh, dấu "trùng mã" về không; cài đặt giữ nguyên; pallet đang trên bàn vẫn được ghi; bản xóa còn cất lại', async () => {
    const c = await open(); await c.start()
    c.run(12, { pallet: true, spin: true, code: A }); c.run(5, {}); expect(await c.passes()).toHaveLength(1)
    c.run(5, { pallet: true, spin: true, code: B })
    expect(await c.call('POST', '/wrap/clear')).toEqual({ ok: true })
    expect(await c.rows()).toEqual([])
    c.run(8, { pallet: true, spin: true, code: B }); c.run(5, {}); c.run(12, { pallet: true, spin: true, code: A }); c.run(5, {})
    const p = await c.passes(); expect(p.map(x => x.codes.map(k => k.text))).toEqual([[B], [A]]); expect(p.every(x => !x.again && x.photos.length > 0)).toBe(true)
    expect(fs.readdirSync(path.join(c.dir, 'da-xoa', 'so'))).toEqual(['2026-12-29.jsonl'])
  })
  it('xóa lúc đang tắt ⇒ bật lại không đẻ dòng "Không theo dõi" cho quãng trước khi xóa', async () => {
    const c = await open(); await c.start(); c.run(12, { pallet: true, spin: true, code: A }); c.run(5, {})
    await c.call('POST', '/wrap/set?on=0'); await c.call('POST', '/wrap/clear'); await c.call('POST', '/wrap/clear')      // bấm hai lần liền
    c.t += 3 * 3600_000; await c.call('POST', '/wrap/set?on=1'); c.run(2, {}); c.run(12, { pallet: true, spin: true, code: B }); c.run(5, {})
    expect((await c.rows()).map(r => r.type)).toEqual(['pass'])
  })
})

describe('máy quấn: hình xem trực tiếp', () => {
  it('đang xem mà đưa tem vào thì đọc và hiện ngay; không ghi sổ, không dính vào pallet lên sau', async () => {
    const c = await open(); await c.call('POST', '/wrap/set?on=1')
    const wave = () => { for (let i = 0; i < 4; i++) { c.t += 250; c.st.onHalf(scene({ pallet: true, angle: i * 3 }), W, H, c.t) } }
    wave(); expect(c.st.decodes(c.t)).toBe(true)                     // có chuyển động là đọc, kể cả khi không ai xem
    void c.st.handle({ method: 'GET' }, new URL('/wrap/view', 'http://x'), { writeHead() { return this }, end() {} }, () => {})
    wave(); expect(c.st.decodes(c.t)).toBe(true); expect(c.st.decodes(c.t + 60_000)).toBe(false)      // hết chuyển động lại nghỉ
    c.st.onCode(A, Date.now(), [[.5, .5], [.53, .5], [.53, .54], [.5, .54]])
    expect((await c.call<{ glimpse: { text: string } | null }>('GET', '/wrap/state')).glimpse?.text).toBe(A)
    await c.start(); c.run(1, {}); c.st.onCode(A, c.t, [[.5, .5], [.53, .5], [.53, .54], [.5, .54]]); c.run(5, {})
    c.run(12, { pallet: true, spin: true, code: B }); c.run(5, {})
    expect((await c.passes()).map(p => p.codes.map(k => k.text))).toEqual([[B]])
  })
  it('trạng thái giữ đủ các mục mà bản app đang chạy trên mạng đọc: thiếu một mục là trắng trang (29/12)', async () => {
    const c = await open(); await c.start(); c.run(2, { pallet: true, spin: true, code: A })
    const s = await c.call<Record<string, unknown>>('GET', '/wrap/state')
    for (const k of ['cfg', 'dir', 'camera', 'today', 'now', 'hasEmpty', 'stale', 'presence', 'moving', 'decoding', 'light', 'alarm', 'sample', 'seen', 'pass']) expect(s, k).toHaveProperty(k)
    expect(Array.isArray(s.seen)).toBe(true); expect(s.hasEmpty).toBe(true); expect(s.cfg).toMatchObject({ region: expect.any(Array), fill: expect.any(Number) })      // bản app cũ còn mở vẫn chạy
    expect(await c.call('POST', '/wrap/empty')).toMatchObject({ ok: true })
  })
  it('có người xem thì mỗi hình về là một hình mới cho màn; không ai xem thì không dựng hình', async () => {
    const c = await open(), S = c.st as Station & { watched(): boolean }; await c.start()
    expect(S.watched()).toBe(false)
    const got: { id: number; size: number }[] = []
    const view = async (after: number) => { let id = 0; await c.st.handle({ method: 'GET' }, new URL('/wrap/view?after=' + after, 'http://x'), { writeHead(_c: number, h: Record<string, string>) { id = Number(h['X-Frame-Id']); return this }, end(b: Buffer) { got.push({ id, size: b.length }) } }, () => {}); return id }
    const t = Date.now(); let after = 0
    for (let i = 1; i <= 5; i++) { const p = view(after); expect(S.watched()).toBe(true); c.st.onHalf(scene({}), W, H, t + i * 50); after = await p }     // 50 ms một hình, dày hơn nhịp so hình 240 ms
    expect(got.map(x => x.id - t)).toEqual([50, 100, 150, 200, 250])
    expect(got[0].size).toBe(54 + 1024 + (W / 2) * (H / 2))
  })
})
