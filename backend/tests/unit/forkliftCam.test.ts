// CAMERA XE NÂNG (thử nghiệm): luật lấy / đặt pallet theo lúc CÀNG ĐỔI TRẠNG THÁI — hàm thuần ở frontend/src/utils/forkliftCam.ts.
// Mỗi ca dưới đây là một dòng của bảng "tình huống → app làm gì" gửi user 2/12. Sáu ca đầu là sáu tình huống luật cũ ("thấy rồi mất tem = đã lấy") làm sai.
import { describe, it, expect } from 'vitest'
import {
  camStep, camFlush, camChooseLoc, newCamState, camKindOf, CAM_DEFAULTS, UNKNOWN_PALLET, type CamState,
  frameSharpness, blurLoadStep, newBlurState, boxLuma, BLUR_DEFAULTS,
} from '../../../frontend/src/utils/forkliftCam'

const T = (n: number) => `201126_510000093_81_G_${n}_B`
const A = T(1), B = T(2), C = T(3), P = T(10), Q = T(11)
type Code = string | [string, number, number?]   // mã · [mã, cạnh px, lệch ngang px]
/** một đoạn khung đều 0,5 s: [từ giây, tới giây, các mã thấy, càng có hàng?] */
type Seg = [number, number, Code[], boolean | null]
const play = (s: CamState, segs: Seg[]) => {
  for (const [from, to, codes, loaded] of segs) for (let t = from; t <= to + 1e-9; t += 0.5)
    camStep(s, codes.map(c => (typeof c === 'string' ? { text: c, size: 60 } : { text: c[0], size: c[1], dx: c[2] ?? 0 })), Math.round(t * 1000), loaded)
}
const ev = (s: CamState) => s.events.filter(e => !['SEE', 'LOST', 'LOAD', 'UNLOAD'].includes(e.type)).map(e => `${e.type}:${e.code}${e.loc ? '>' + e.loc : ''}`)
const live = (s: CamState) => s.placements.filter(p => !p.voided).map(p => `${p.pallet ?? '?'}>${p.loc ?? '-'}`)

describe('forkliftCam — sáu tình huống luật cũ làm sai', () => {
  it('chạy dọc kệ lướt qua 3 pallet, không nhấc ⇒ không ghi gì; sau đó lấy thật P ở L1 đặt ở L2 ⇒ đúng một lượt P > L2', () => {
    const s = newCamState()
    play(s, [[0, 1, [[A, 30]], false], [1.5, 2.5, [[B, 30]], false], [3, 4, [[C, 30]], false], [4.5, 10, [], false],
      [10, 12, ['L1', P], false], [12.5, 30, [], true], [30.5, 33, [P], false], [33.5, 35, ['L2'], false], [35.5, 45, [], false]])
    expect(ev(s)).toEqual(['PICK:' + P + '>L1', 'PLACED:' + P + '>L2'])
    expect(s.placements[0]).toMatchObject({ pallet: P, loc: 'L2', fromLoc: 'L1', confirmed: true, pickedAt: 12500, at: 30500 })
  })
  it('mặt kệ có 3 tem trong khung, xe xúc pallet giữa ⇒ lấy tem ở giữa khung, không lấy tem bên trái', () => {
    const s = newCamState()
    play(s, [[0, 3, [[A, 58, -400], [B, 62, 10], [C, 57, 420]], false], [3.5, 20, [], true], [20.5, 22, [[B, 60], 'L5'], false], [22.5, 30, [], false]])
    expect(live(s)).toEqual([B + '>L5'])
  })
  it('đặt P chỗ không nhãn, lùi ra quay đầu 8 s sau mới thấy nhãn kệ đối diện ⇒ không gán nhãn đó, báo không thấy nhãn', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 15, [], true], [15.5, 17, [P], false], [17.5, 23, [], false], [23.5, 24, ['L9'], false], [24.5, 30, [], false]])
    expect(ev(s)).toEqual(['PICK:' + P, 'NO_LOC:' + P])
  })
  it('đọc tem P rồi đổi ý không nhấc, đi lấy Q ⇒ chỉ có lượt Q', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 8, [], false], [8, 9, [[Q, 30]], false], [9.5, 11.5, [], false],
      [12, 14, [Q], false], [14.5, 30, [], true], [30.5, 32, [Q, 'L3'], false], [32.5, 40, [], false]])
    expect(live(s)).toEqual([Q + '>L3'])
  })
  it('chạy ngang nhãn L5 (không nhấc), 10 s sau đặt pallet đang chở ở chỗ không nhãn ⇒ không gán L5', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 20, [], true], [20, 21, ['L5'], true], [21.5, 30, [], true], [30.5, 32, [P], false], [32.5, 45, [], false]])
    expect(live(s)).toEqual([P + '>-'])
  })
  it('xe nâng khác chở pallet chạy ngang trước camera ⇒ không ghi gì', () => {
    const s = newCamState()
    play(s, [[0, 1, [[T(20), 35]], false], [1.5, 10, [], false]])
    expect(ev(s)).toEqual([]); expect(s.carrying).toBeNull()
  })
})

describe('forkliftCam — các ca còn lại của bảng', () => {
  it('clip mẫu của user: tem đọc lúc tiến tới, chở 26 s camera không thấy gì, lùi ra thấy lại tem, nhãn quá nhỏ không đọc được ⇒ P, không thấy nhãn, đã xác nhận tem', () => {
    const s = newCamState()
    play(s, [[0, 2.5, [P], false], [3, 29.5, [], true], [30, 37.5, [P], false], [38, 49, [], false]])
    expect(s.placements).toEqual([{ pallet: P, loc: null, at: 30000, pickedAt: 3000, fromLoc: null, confirmed: true }])
  })
  it('lúc đặt hai nhãn ngang nhau, không nhãn nào giữa khung hơn hẳn ⇒ hỏi lái xe; chọn xong mới thành vị trí', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 10, [], true], [10.5, 12, [P, ['L7', 60, -20], ['L8', 58, 25]], false], [12.5, 20, [], false]])
    expect(ev(s)).toEqual(['PICK:' + P, 'ASK_LOC:' + P]); expect(s.placements[0]).toMatchObject({ loc: null, locChoices: ['L7', 'L8'] })
    expect(camChooseLoc(s, 0, 'L9')).toEqual([])
    camChooseLoc(s, 0, 'L8'); expect(s.placements[0].loc).toBe('L8'); expect(s.placements[0].locChoices).toBeUndefined()
  })
  it('nhãn ô bên cạnh lọt vào khung nhưng lệch hẳn sang bên ⇒ lấy nhãn giữa khung', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 10, [], true], [10.5, 12, [P, ['L7', 60, 5], ['L8', 60, 380]], false], [12.5, 20, [], false]])
    expect(live(s)).toEqual([P + '>L7'])
  })
  it('chở chồng 2 pallet: hai tem ngang nhau cùng giữa khung lúc lấy, lùi ra thấy lại cả hai ⇒ ghi cả hai vào cùng vị trí', () => {
    const s = newCamState()
    play(s, [[0, 2, [[P, 60, 0], [Q, 58, 30]], false], [2.5, 10, [], true], [10.5, 12, [P, Q, 'L4'], false], [12.5, 20, [], false]])
    expect(live(s)).toEqual([P + '>L4', Q + '>L4'])
  })
  it('hai tem ngang nhau lúc lấy, lùi ra chỉ thấy lại một ⇒ đó là pallet đã chở', () => {
    const s = newCamState()
    play(s, [[0, 2, [[P, 60, -20], [Q, 60, 20]], false], [2.5, 10, [], true], [10.5, 12, [Q, 'L4'], false], [12.5, 20, [], false]])
    expect(live(s)).toEqual([Q + '>L4'])
  })
  it('lúc lấy không đọc được tem (quay vào trong / rách), lùi ra đọc được ⇒ điền mã', () => {
    const s = newCamState()
    play(s, [[0, 2, [], false], [2.5, 10, [], true], [10.5, 12, [P, 'L2'], false], [12.5, 20, [], false]])
    expect(ev(s)).toEqual(['PICK:' + UNKNOWN_PALLET, 'PLACED:' + P + '>L2']); expect(s.placements[0].confirmed).toBe(true)
  })
  it('không đọc được tem cả lúc lấy lẫn lúc đặt ⇒ pallet không rõ mã ở vị trí đó', () => {
    const s = newCamState()
    play(s, [[0, 2, [], false], [2.5, 10, [], true], [10.5, 12, ['L2'], false], [12.5, 20, [], false]])
    expect(s.placements).toMatchObject([{ pallet: null, loc: 'L2', confirmed: false }])
  })
  it('đặt rồi nhấc lên chỉnh lại ngay tại chỗ ⇒ gộp, chỉ còn một lượt đặt, giữ lúc lấy ban đầu', () => {
    const s = newCamState()
    play(s, [[0, 2, [P, 'L1'], false], [2.5, 10, [], true], [10.5, 12, [P, 'L2'], false], [12.5, 16, [P], false], [16.5, 25, [], true], [25.5, 27, [P, 'L2'], false], [27.5, 35, [], false]])
    expect(ev(s)).toEqual(['PICK:' + P + '>L1', 'PLACED:' + P + '>L2', 'READJUST:' + P + '>L2', 'PLACED:' + P + '>L2'])
    expect(live(s)).toEqual([P + '>L2']); expect(s.placements.filter(p => !p.voided)[0]).toMatchObject({ pickedAt: 2500, fromLoc: 'L1' })
  })
  it('đặt P xong rồi lấy ngay pallet khác Q ⇒ hai lượt riêng, không gộp', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 10, [], true], [10.5, 12, [P, 'L2'], false], [12.5, 15.5, [Q], false], [16, 25, [], true], [25.5, 27, [Q, 'L3'], false], [27.5, 35, [], false]])
    expect(live(s)).toEqual([P + '>L2', Q + '>L3'])
  })
  it('đặt P rồi xúc ngay Q khi lượt đặt P còn đang gom nhãn ⇒ chốt P, lấy Q (không huỷ lượt P)', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 10, [], true], [10.5, 11.5, [P, 'L2'], false], [12, 13, [Q], false], [13.5, 25, [], true], [25.5, 27, [Q, 'L3'], false], [27.5, 35, [], false]])
    expect(live(s)).toEqual([P + '>L2', Q + '>L3'])
  })
  it('clip mẫu trên Preview: ảnh chợt nét 2 s giữa lúc chở (càng báo trống rồi có hàng lại, không thấy tem nào) ⇒ không báo "không thấy nhãn" oan, vẫn một lượt', () => {
    const s = newCamState()
    play(s, [[0, 2.5, [P], false], [3, 10.5, [], true], [11, 12.5, [], false], [13, 30.5, [], true], [31, 37.5, [P], false], [38, 49, [], false]])
    expect(ev(s)).toEqual(['PICK:' + P, 'READJUST:' + P, 'NO_LOC:' + P])
    expect(s.placements).toEqual([{ pallet: P, loc: null, at: 31000, pickedAt: 3000, fromLoc: null, confirmed: true }])
  })
  it('lấy mà không đặt ⇒ chưa có lượt nào (quyết định 7: "đã lấy" chỉ tính khi sau đó có đặt)', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 20, [], true]])
    expect(s.carrying?.pallets).toEqual([P]); expect(s.placements).toEqual([])
  })
  it('tín hiệu càng nhảy dưới 1 s (xe xóc) không tính là lấy / đặt', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 3, [], true], [3.5, 6, [], false], [6.5, 6.5, [], true], [7, 10, [], false]])
    expect(ev(s)).toEqual([]); expect(s.load.on).toBe(false)
  })
  it('chưa có tín hiệu càng (null) ⇒ chỉ ghi nhật ký thấy / mất, không suy ra gì', () => {
    const s = newCamState()
    play(s, [[0, 2, [P, 'L1'], null], [2.5, 10, [], null], [10.5, 12, [P, 'L2'], null]])
    expect(ev(s)).toEqual([]); expect(s.events.some(e => e.type === 'SEE')).toBe(true)
  })
  it('dừng quay khi còn đang gom nhãn quanh lúc đặt ⇒ chốt luôn, lượt đặt không mất', () => {
    const s = newCamState()
    play(s, [[0, 2, [P], false], [2.5, 10, [], true], [10.5, 12, [P], false]])
    expect(s.placements).toEqual([])
    expect(camFlush(s).map(e => e.type)).toEqual(['NO_LOC']); expect(s.placements).toHaveLength(1); expect(camFlush(s)).toEqual([])
  })
  it('mã đúng định dạng tem là pallet, mã khác là nhãn vị trí; mã chớp một khung không sinh sự kiện thừa', () => {
    expect(camKindOf(P)).toBe('pallet'); expect(camKindOf('A-30-01')).toBe('location')
    const s = newCamState()
    for (const [t, codes] of [[0, [P]], [500, []], [1000, [P]], [1400, []], [2000, [P]]] as [number, string[]][]) camStep(s, codes.map(text => ({ text, size: 58 })), t, false)
    expect(s.events.map(e => e.type)).toEqual(['SEE']); expect(CAM_DEFAULTS.lostMs).toBe(1500)
  })
})

describe('forkliftCam — đoán càng có hàng từ độ nét ảnh', () => {
  const W = 40, H = 30
  const img = (f: (x: number, y: number) => number) => { const g = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = f(x, y); return g }
  it('ảnh phẳng = 0, ảnh nhiều chi tiết > 0; dải đen hai bên không tính là nét', () => {
    expect(frameSharpness(img(() => 120), W, H)).toBe(0)
    expect(frameSharpness(img((x, y) => ((x + y) % 2 ? 200 : 60)), W, H)).toBeGreaterThan(1000)
    expect(frameSharpness(img(x => (x < 10 || x >= 30 ? 0 : 120)), W, H)).toBe(0)
  })
  it('độ sáng từ RGBA, thu nhỏ bằng trung bình ô (lọc thông thấp — ô bàn cờ 1 px thu 2×2 thành xám phẳng)', () => {
    expect([...boxLuma([255, 255, 255, 255, 0, 0, 0, 255], 2, 1)]).toEqual([255, 0])
    const chk = new Uint8Array(8 * 8 * 4); for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const v = (x + y) % 2 ? 255 : 0; chk.set([v, v, v, 255], (y * 8 + x) * 4) }
    const g = boxLuma(chk, 8, 8, 2); expect(g.length).toBe(16); expect(frameSharpness(g, 4, 4)).toBe(0); expect(frameSharpness(boxLuma(chk, 8, 8), 8, 8)).toBeGreaterThan(1000)
  })
  it('trung vị 2 s dưới ngưỡng ⇒ có hàng; phải vượt ngưỡng × 1,1 mới về trống; một khung lẻ không lật trạng thái', () => {
    const b = newBlurState(), th = BLUR_DEFAULTS.threshold
    const feed = (from: number, to: number, v: number) => { let r = false; for (let t = from; t <= to; t += 200) r = blurLoadStep(b, v, t); return r }
    expect(feed(0, 2000, th * 1.3)).toBe(false)
    expect(feed(2200, 2200, th * 0.5)).toBe(false)
    expect(feed(2400, 5000, th * 0.8)).toBe(true)
    expect(feed(5200, 8000, th * 1.05)).toBe(true)
    expect(feed(8200, 11000, th * 1.2)).toBe(false)
  })
})
