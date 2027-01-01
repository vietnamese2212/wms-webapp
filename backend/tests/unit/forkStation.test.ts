// CAMERA XE NÂNG (Sentech) — luật lấy / đặt của trạm: scripts/sentech/fork-logic.mjs. Bảng luật: docs/plans/FORK_STATION_PLAN.md.
// Dùng lại 39 tình huống xe chạy quanh kho đã dựng 2/12 (forkliftCamScenarios.test.ts, của tab thử cũ), đo bằng thước của camera mới, thêm các ca của riêng luật này.
import { beforeAll, describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalizeLocScan } from '../../src/utils/locationScan'

interface Move { type: string; start: number; end: number; codes: { text: string; reads: number }[]; from: string | null; loc: string | null; choices?: string[]; sure: boolean; why?: string }
interface Logic {
  newForkState(): object; forkFlush(s: object, t: number): Move[]
  forkCode(s: object, c: { text: string; t: number; kind: string; x: number; y: number; side: number }): void
  forkLook(s: object, l: { t: number; detail: number; limit: number }): Move[]
  codeKind(text: string, places: Map<string, string> | null): { kind: string; text: string }
  normLoc(s: string): string; usable(a: number, b: number): boolean; sharpLimit(c: { open: number; load: number }): number
  detailOf(px: Uint8Array, w: number, h: number): { v: number }
}
let L: Logic
beforeAll(async () => { L = await import(pathToFileURL(path.resolve(__dirname, '../../../scripts/sentech/fork-logic.mjs')).href) as Logic })

const T = (n: number) => `201126_510000093_81_G_${n}_B`
const P = T(10), Q = T(11), R = T(12), N = T(13), O = T(14), X = T(15), A = T(1), B = T(2)
const NAME: Record<string, string> = { [P]: 'P', [Q]: 'Q', [R]: 'R', [N]: 'N', [O]: 'O', [X]: 'X', [A]: 'A', [B]: 'B' }
const PLACES = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'DOCK1', 'DOCK3', 'K1-T3', 'K1-T2']
type Code = string | [string, number, number?, number?]   // mã · [mã, cạnh, lệch ngang, lệch dọc] — số đo của camera cũ, hình camera này to gấp đôi
type Seg = [number, number, Code[], boolean | null]        // [từ giây, tới giây, mã, càng có hàng?]; null = mất hình
/** Chạy qua luật, trả các dòng ghi ra. Nhãn vị trí mặc định thấp hơn tem một chút như nhãn ở thanh kệ. */
function play(segs: Seg[]) {
  const s = L.newForkState(), out: Move[] = [], places = new Map(PLACES.map(p => [L.normLoc(p), p]))
  let last = 0
  for (const [from, to, codes, loaded] of segs) for (let t = from; t <= to + 0.25; t += 0.25) {   // khung cũ cách nhau 0,5 s ⇒ phủ nốt nửa bước cuối
    if (loaded === null) continue
    last = Math.round(t * 1000)
    for (const c of codes) {
      const [text, side, dx, dy] = typeof c === 'string' ? [c, 60, 0, undefined] : [c[0], c[1], c[2] ?? 0, c[3]], k = L.codeKind(text, places)
      L.forkCode(s, { text: k.text, t: last, kind: k.kind, x: dx * 2, y: dy !== undefined ? dy * 2 : k.kind === 'location' ? 300 : 0, side: side * 2 })
    }
    out.push(...L.forkLook(s, { t: last, detail: loaded ? 5 : 45, limit: 15 }))
  }
  out.push(...L.forkFlush(s, last))
  return out
}
const nm = (m: Move) => m.codes.map(c => NAME[c.text] ?? c.text).join('+') || '?'
/** lượt đặt: pallet>vị trí · "?" = không rõ tem · "-" = không thấy nhãn · [a/b] = để người chọn · dấu ~ cuối = chưa chắc */
const moves = (out: Move[]) => out.filter(m => m.type === 'move').map(m => `${nm(m)}>${m.loc ?? (m.choices ? `[${m.choices.join('/')}]` : '-')}${m.sure ? '' : '~'}`)
const seen = (out: Move[]) => out.filter(m => m.type === 'seen').map(m => `${nm(m)}@${m.loc}`)

interface Scn { id: string; name: string; segs: Seg[]; want: string[]; note?: string }
const C1 = 'https://truyxuat.vn/sp?c=8934673', C2 = 'https://truyxuat.vn/sp?c=8934674'
const SCN: Scn[] = [
  { id: 'S01', name: 'Lấy P ở L1, chở, đặt L2, lùi ra thấy nhãn + tem', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S02', name: 'Pallet dán 2 tem giống hệt (2 mặt) cùng thấy', segs: [[0, 2, [P, P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S03', name: 'Thùng trên pallet có QR truy xuất (in sẵn trên vỏ thùng), to hơn nhãn vị trí L2 ở xa', segs: [[0, 2, [[P, 70], [C1, 40, -100], [C2, 40, 100], ['L1', 30]], false], [2.5, 20, [], true], [20.5, 22, [[P, 70], [C1, 45, -100], [C2, 45, 100], ['L2', 30, 300]], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S04', name: 'Như S03 nhưng ô đặt không có nhãn (chỉ thấy QR thùng)', segs: [[0, 2, [[P, 70], [C1, 40]], false], [2.5, 20, [], true], [20.5, 22, [[P, 70], [C1, 45]], false], [22.5, 30, [], false]], want: ['P>-~'] },
  { id: 'S05', name: 'Biển QR an toàn / kiểm định PCCC dán trụ kệ, to hơn nhãn vị trí', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, ['PCCC-KT-2026-0012', 70, -150], ['L2', 35, 60]], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S06', name: 'Pallet còn tem CŨ chưa gỡ (O) cạnh tem mới P, cùng cỡ', segs: [[0, 2, [[P, 60, -40], [O, 60, 40], 'L1'], false], [2.5, 20, [], true], [20.5, 22, [[P, 60, -40], [O, 60, 40], 'L2'], false], [22.5, 30, [], false]], want: ['P+O>L2~'] },
  { id: 'S07', name: 'Xúc xiên: tem pallet bên cạnh N gần ống kính hơn (to hơn) P', segs: [[0, 2, [[N, 100, -260], [P, 70, 60], 'L1'], false], [2.5, 20, [], true], [20.5, 22, [[P, 80], 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S08', name: 'Xe khác chở pallet X lướt sát ống kính ngay trước lúc xúc', segs: [[0, 1.5, [[P, 70], 'L1'], false], [2, 2.5, [[X, 120, 80], [P, 70]], false], [3, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2~'] },
  { id: 'S09', name: 'Cắm càng vào P rồi đổi ý rút ra (ảnh mờ vì sát pallet), ô có nhãn', segs: [[0, 2, [P, 'L1'], false], [2.5, 6, [], true], [6.5, 8, [P, 'L1'], false], [8.5, 20, [], false]], want: [] },
  { id: 'S10', name: 'Như S09 nhưng ô không có nhãn đọc được', segs: [[0, 2, [P], false], [2.5, 6, [], true], [6.5, 8, [P], false], [8.5, 20, [], false]], want: [] },
  { id: 'S11', name: 'Pallet thấp / nửa pallet không che ống kính ⇒ ảnh vẫn nét suốt lúc chở', segs: [[0, 2, [P, 'L1'], false], [2.5, 12, [], false], [12.5, 13, ['L4'], false], [13.5, 20, [], false], [20.5, 22, [P, 'L2'], false], [22.5, 30, [], false]], want: [] },
  { id: 'S12', name: 'Đang chở, ảnh chợt nét 6 s đúng lúc chạy ngang nhãn L5, rồi đặt ở L7', segs: [[0, 2, [P, 'L1'], false], [2.5, 10, [], true], [10.5, 16.5, ['L5'], false], [17, 30, [], true], [30.5, 32, [P, 'L7'], false], [32.5, 40, [], false]], want: ['P>L7'] },
  { id: 'S13', name: 'Đang chở, ảnh chợt nét 2 s lúc ngang kệ, đọc được tem R của pallet trên kệ', segs: [[0, 2, [P, 'L1'], false], [2.5, 10, [], true], [10.5, 12, [[R, 50]], false], [12.5, 30, [], true], [30.5, 32, [P, 'L7'], false], [32.5, 40, [], false]], want: ['P>L7'] },
  { id: 'S14', name: 'Kệ 2 sâu: hạ tạm P xuống sàn (không nhãn), lấy Q phía sau, 30 s sau lấy lại P cất vào L2', segs: [[0, 2, [P, 'L1'], false], [2.5, 8, [], true], [8.5, 10, [P], false], [10.5, 12, [], false], [12.5, 14, [Q, 'L1'], false], [14.5, 30, [], true], [30.5, 32, [Q, 'DOCK1'], false], [32.5, 50, [], false], [50.5, 52, [P], false], [52.5, 70, [], true], [70.5, 72, [P, 'L2'], false], [72.5, 80, [], false]], want: ['P>-~', 'Q>DOCK1', 'P>L2'], note: 'P rời L1 thật nên chờ người; cất vào L2 xong thì dòng chờ tự hết (Có lượt sau)' },
  { id: 'S15', name: 'Xếp lên xe tải ở cửa xuất: trong thùng xe không nhãn, lùi ra 6 s sau mới thấy nhãn to DOCK3', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21, [P], false], [21.5, 26, [], false], [26.5, 28, [['DOCK3', 90]], false], [28.5, 35, [], false]], want: ['P>-~'] },
  { id: 'S16', name: 'Đặt P chỗ không nhãn, lùi ra quay đầu nhanh: 3 s sau thấy nhãn L9 của dãy đối diện', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21.5, [P], false], [22, 23, [], false], [23.5, 24.5, ['L9'], false], [25, 35, [], false]], want: ['P>-~'] },
  { id: 'S17', name: 'Đặt P ở L2, trong 15 s xúc ngay Q cạnh bên (tem Q bẩn không đọc được), đặt Q ở L5', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 26, [], false], [26.5, 40, [], true], [40.5, 42, ['L5'], false], [42.5, 50, [], false]], want: ['P>L2', '?>L5~'] },
  { id: 'S18', name: 'Chở pallet không đọc được tem, đặt ở L2; 3 s sau xúc ngay Q đọc được tem, đặt Q ở L5', segs: [[0, 2, ['L1'], false], [2.5, 20, [], true], [20.5, 21.5, ['L2'], false], [22, 23.5, [Q], false], [24, 40, [], true], [40.5, 42, [Q, 'L5'], false], [42.5, 50, [], false]], want: ['?>L2~', 'Q>L5'] },
  { id: 'S19', name: 'Chở pallet không đọc được tem, đặt ở L2; lùi ra thấy tem Q của ô bên (chưa lấy), 8 s sau mới xúc Q', segs: [[0, 2, ['L1'], false], [2.5, 20, [], true], [20.5, 21.5, ['L2'], false], [22, 24, [[Q, 50, 200]], false], [24.5, 28, [], false], [28.5, 30, [Q], false], [30.5, 45, [], true], [45.5, 47, [Q, 'L5'], false], [47.5, 55, [], false]], want: ['?>L2~', 'Q>L5'] },
  { id: 'S20', name: 'Ống kính bám bụi / đọng hơi nước (ra vào kho lạnh): ảnh mờ suốt 5 phút dù càng trống', segs: [[0, 300, [], true]], want: [] },
  { id: 'S21', name: 'Càng trống chạy nhanh trên nền xóc: ảnh nhoè 3 s ngay sau khi lướt qua tem R trên kệ', segs: [[0, 2, [[R, 40, 200]], false], [2.5, 5, [], true], [5.5, 7, ['L4'], false], [7.5, 20, [], false]], want: [] },
  { id: 'S22', name: 'Điện thoại khoá màn / app chạy nền 60 s giữa lúc chở; mở lại khi đã đặt xong và đang ở chỗ khác (thấy L8)', segs: [[0, 2, [P, 'L1'], false], [2.5, 10, [], true], [70, 80, ['L8'], false]], want: ['P>-~'] },
  { id: 'S23', name: 'Chở chồng 2 pallet A, B (tem trên dưới, cùng giữa khung)', segs: [[0, 2, [[A, 60, 0], [B, 58, 5], 'L1'], false], [2.5, 20, [], true], [20.5, 22, [[A, 60, 0], [B, 58, 5], 'L2'], false], [22.5, 30, [], false]], want: ['A+B>L2~'] },
  { id: 'S24', name: 'Hai nhãn ô kề nhau cùng cỡ, không nhãn nào giữa khung hơn hẳn', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, ['L2', 40, -60], ['L3', 40, 70]], false], [22.5, 30, [], false]], want: ['P>[L2/L3]~'] },
  { id: 'S25', name: 'Đặt nhầm L2, nhấc lại ngay (trong 15 s) dời sang L3', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 25, [], false], [25.5, 30, [], true], [30.5, 32, [P, 'L3'], false], [32.5, 40, [], false]], want: ['P>L2', 'P>L3'] },
  { id: 'S26', name: 'Đặt ở L2, 20 s sau quay lại đẩy sâu thêm (nhấc lên hạ xuống tại chỗ)', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 40, [], false], [40.5, 42, [P, 'L2'], false], [42.5, 46, [], true], [46.5, 48, [P, 'L2'], false], [48.5, 55, [], false]], want: ['P>L2'] },
  { id: 'S27', name: 'Tem đọc được lúc lấy, lúc đặt không thấy lại (lùi nhanh)', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21, ['L2'], false], [21.5, 30, [], false]], want: ['P>L2~'] },
  { id: 'S28', name: 'Tem rách / màng co loá cả lúc lấy lẫn lúc đặt', segs: [[0, 2, ['L1'], false], [2.5, 20, [], true], [20.5, 22, ['L2'], false], [22.5, 30, [], false]], want: ['?>L2~'] },
  { id: 'S29', name: 'Lấy từ thùng xe tải ở cửa nhập (không nhãn), cất lên kệ L2', segs: [[0, 2, [P, [Q, 30, 200]], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S30', name: 'Đặt P lên chồng trên pallet R ở sàn (block stack), lùi ra thấy cả 2 tem', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, [R, 55, 0], 'L6'], false], [22.5, 30, [], false]], want: ['P>L6'] },
  { id: 'S31', name: 'Xe nâng chạy dọc kệ lướt qua 5 tem + 3 nhãn, không nhấc gì', segs: [[0, 1, [[A, 30], 'L1'], false], [1.5, 2.5, [[B, 30], 'L2'], false], [3, 4, [[R, 30], 'L3'], false], [4.5, 10, [], false]], want: [] },
  { id: 'S32', name: 'Nâng / hạ nhấp nhả dưới 1 s (xóc) lúc càng trống', segs: [[0, 2, [P, 'L1'], false], [2.5, 2.5, [], true], [3, 10, [], false]], want: [] },
  { id: 'S33', name: 'Như S19 nhưng 20 s sau mới xúc Q (quá thời gian gộp)', segs: [[0, 2, ['L1'], false], [2.5, 20, [], true], [20.5, 21.5, ['L2'], false], [22, 24, [[Q, 50, 200]], false], [24.5, 40, [], false], [40.5, 42, [Q], false], [42.5, 55, [], true], [55.5, 57, [Q, 'L5'], false], [57.5, 65, [], false]], want: ['?>L2~', 'Q>L5'] },
  { id: 'S34', name: 'Đặt lên tầng 3: nhãn tầng 2 và tầng 3 thẳng hàng dọc, cùng cỡ', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, ['K1-T3', 40, 0], ['K1-T2', 40, 0]], false], [22.5, 30, [], false]], want: ['P>[K1-T3/K1-T2]~'] },
  { id: 'S35', name: 'Đặt P xong, trong 5 s xúc luôn Q ngay cạnh (tem Q đọc được)', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21.5, [P, 'L2'], false], [22, 23, [Q, 'L2'], false], [23.5, 40, [], true], [40.5, 42, [Q, 'L5'], false], [42.5, 50, [], false]], want: ['P>L2', 'Q>L5'] },
  { id: 'S36', name: '(Gemini 4.6) Đặt P, lùi ra thấy P, 3 s sau xúc ngay Q tem quay vào trong, đặt Q ở L5', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21.5, [P, 'L2'], false], [22, 23, [], false], [23.5, 40, [], true], [40.5, 42, ['L5'], false], [42.5, 50, [], false]], want: ['P>L2', '?>L5~'] },
  { id: 'S37', name: '(Gemini 2.5) Tem P to đã khuất 2 s, một tem nhỏ X ở xa lọt khung ngay trước lúc càng có hàng', segs: [[0, 5, [[P, 120], 'L1'], false], [5.5, 6, [], false], [6.5, 7, [[X, 20, 150]], false], [7.5, 25, [], true], [25.5, 27, [P, 'L2'], false], [27.5, 35, [], false]], want: ['P>L2'] },
  { id: 'S38', name: '(Gemini 1.3) Tem pallet in lỗi ngày (tháng 13) — app coi là nhãn vị trí', segs: [[0, 2, ['301326_510000093_81_G_10_B', 'L1'], false], [2.5, 20, [], true], [20.5, 22, [['301326_510000093_81_G_10_B', 80], ['L2', 40]], false], [22.5, 30, [], false]], want: ['301326_510000093_81_G_10_B>L2'] },
  { id: 'S39', name: '(Gemini 7.3) Người mặc áo trơn đứng sát ống kính 3 s lúc càng trống, ngay sau khi thấy tem R', segs: [[0, 2, [[R, 60]], false], [2.5, 5.5, [], true], [6, 7, ['L4'], false], [7.5, 20, [], false]], want: [] },
]

const EXTRA: Scn[] = [
  { id: 'M01', name: 'Đặt lên kệ: nhãn của ô nằm dưới tem, nhãn ô kế bên cách 1,2 m cùng trong hình ⇒ lấy nhãn sát tem', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 23, [[P, 60, 0, 0], ['L2', 80, 30, 200], ['L3', 80, 560, 200]], false], [23.5, 40, [], false]], want: ['P>L2'] },
  { id: 'M02', name: 'Hạ pallet mới (chưa từng thấy chỗ cũ), thấy lại tem + nhãn ⇒ chắc', segs: [[0, 2, [P], false], [2.5, 12, [], true], [12.5, 15, [P, 'L4'], false], [15.5, 30, [], false]], want: ['P>L4'] },
  { id: 'M03', name: 'Chở qua dãy kệ 10 phút rồi mới đặt', segs: [[0, 2, [P, 'L1'], false], [2.5, 600, [], true], [600.5, 603, [P, 'L4'], false], [603.5, 620, [], false]], want: ['P>L4'] },
  { id: 'M04', name: 'Rút dây camera lúc đang chở, cắm lại khi đã hạ xong', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 60, [], null], [60.5, 80, [], false]], want: ['P>-~'] },
  { id: 'M05', name: 'Đặt vào ô có pallet khác ngay bên cạnh, tem R và nhãn L3 của ô bên cũng lọt hình', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 23, [[P, 60], ['L2', 80, 0, 200], [R, 58, 550, 0], ['L3', 78, 550, 200]], false], [23.5, 40, [], false]], want: ['P>L2'] },
  { id: 'M06', name: 'Lấy P, chạy một vòng rồi trả lại đúng ô cũ ⇒ không có gì để ghi', segs: [[0, 2, [P, 'L1'], false], [2.5, 60, [], true], [60.5, 63, [P, 'L1'], false], [63.5, 80, [], false]], want: [] },
  { id: 'M07', name: 'Ba lượt liền nhau', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 23, [P, 'L2'], false], [23.5, 40, [], false], [40.5, 42, [Q, 'L1'], false], [42.5, 60, [], true], [60.5, 63, [Q, 'L3'], false], [63.5, 80, [], false], [80.5, 82, [R], false], [82.5, 100, [], true], [100.5, 103, [R, 'L4'], false], [103.5, 120, [], false]], want: ['P>L2', 'Q>L3', 'R>L4'] },
]
describe('camera xe nâng (Sentech) — tình huống xe chạy quanh kho', () => {
  for (const c of SCN) it(`${c.id} ${c.name}`, () => { expect(moves(play(c.segs))).toEqual(c.want) })
  for (const c of EXTRA) it(`${c.id} ${c.name}`, () => { expect(moves(play(c.segs))).toEqual(c.want) })
  it('đủ 39 ca của bộ cũ', () => { expect(SCN.filter(c => c.id.startsWith('S')).length).toBe(39) })
})

describe('camera xe nâng — chở ngắn tới chỗ không có nhãn (01/01/2027)', () => {
  const go = (carry: number, from: string[], to: string[]) => moves(play([[0, 2, [P, ...from], false], [2.5, 2.5 + carry, [], true], [3 + carry, 5 + carry, [P, ...to], false], [5.5 + carry, 25 + carry, [], false]]))
  it('lúc lấy có thấy nhãn: chở bao lâu cũng báo "chưa rõ vị trí", không bỏ im lặng', () => { for (const s of [5, 8, 12, 14, 16, 25]) expect(go(s, ['L1'], []), `chở ${s}s`).toEqual(['P>-~']) })
  it('cắm càng rồi rút, vẫn đúng nhãn cũ: không ghi', () => { for (const s of [5, 12]) expect(go(s, ['L1'], ['L1'])).toEqual([]) })
  it('không thấy nhãn cả hai đầu mà chở ngắn: coi như cắm càng rồi rút', () => { expect(go(8, [], [])).toEqual([]) })
})

describe('camera xe nâng — thấy khi lướt qua', () => {
  it('chạy dọc kệ: ghi tem nào nằm ở ô nào, không coi là lượt chuyển', () => {
    const out = play([[0, 1, [[A, 40], 'L1'], false], [3, 4, [[B, 40], 'L2'], false], [7, 8, [[R, 40], 'L3'], false], [8.5, 14, [], false]])
    expect(moves(out)).toEqual([]); expect(seen(out)).toEqual(['A@L1', 'B@L2', 'R@L3'])
  })
  it('thấy lại đúng chỗ đó thì không ghi thêm; đổi chỗ thì ghi', () => {
    expect(seen(play([[0, 1, [A, 'L1'], false], [1.5, 60, [], false], [60.5, 61.5, [A, 'L1'], false], [62, 90, [], false], [90.5, 91.5, [A, 'L4'], false], [92, 100, [], false]]))).toEqual(['A@L1', 'A@L4'])
  })
  it('thấy tem mà không thấy nhãn, hoặc hai nhãn ngang nhau: không ghi gì', () => {
    expect(play([[0, 2, [A], false], [2.5, 10, [], false]])).toEqual([])
    expect(play([[0, 2, [A, ['L2', 40, -60], ['L3', 40, 70]], false], [2.5, 10, [], false]])).toEqual([])
  })
  it('pallet vừa đặt không bị ghi thêm một dòng "thấy ở"', () => {
    expect(seen(play([[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 26, [P, 'L2'], false], [26.5, 40, [], false]]))).toEqual([])
  })
})

describe('camera xe nâng — mã là gì, hình nét hay bị che', () => {
  const places = () => new Map(['D_TP1_SX CHỜ XỬ LÝ', 'A_B_C_D_E_F'].map(p => [L.normLoc(p), p]))
  it('danh mục vị trí của kho xét trước dạng tem', () => {
    expect(L.codeKind(' d_tp1_sx  chờ xử lý\r\n', places())).toEqual({ kind: 'location', text: 'D_TP1_SX CHỜ XỬ LÝ' })
    expect(L.codeKind('A_B_C_D_E_F', places()).kind).toBe('location')
    expect(L.codeKind(P, places()).kind).toBe('pallet')
    expect(L.codeKind('50033;      1;TA260705A045;05/07/2026;05/03/2027;      1;05:26', places()).kind).toBe('pallet')
    expect(L.codeKind('PCCC-KT-2026-0012', places()).kind).toBe('other')
    expect(L.codeKind('PCCC-KT-2026-0012', null).kind).toBe('location')
    expect(L.codeKind('https://truyxuat.vn/a_b_c_d_e_f_g', null).kind).toBe('other')
  })
  it('chuẩn hoá mã vị trí như app (không phân biệt hoa thường)', () => {
    for (const x of ['D_RM01_NGOÀI ĐƯỜNG', '  a  b\t', 'Lý\u200B', 'e\u0301', '\uFEFFX1\r']) expect(L.normLoc(x)).toBe(normalizeLocScan(x).toUpperCase())
  })
  it('hình nét khác hẳn hình nhòe, dù tối hay sáng', () => {
    const w = 1024, h = 1024, rnd = (() => { let a = 7; return () => (a = (a * 16807) % 2147483647) / 2147483647 })()
    const img = (light: number, sharp: boolean) => Uint8Array.from({ length: w * h }, (_, i) => {
      const x = i % w, y = (i / w) | 0, v = sharp ? (y < 200 ? 0.3 : (((x >> 5) * 7 + (y >> 5) * 13) % 5) / 5) : 0.5 + 0.3 * Math.sin(x / 200)
      return Math.max(0, Math.min(255, 4 + v * light + (rnd() - 0.5) * 6))
    })
    for (const light of [60, 200]) { expect(L.detailOf(img(light, true), w, h).v).toBeGreaterThan(20); expect(L.detailOf(img(light, false), w, h).v).toBeLessThan(10) }
  })
  it('hai số đo quá sát nhau thì không dùng, quay về mốc sẵn', () => {
    expect(L.usable(40, 5)).toBe(true); expect(L.usable(20, 15)).toBe(false)
    expect(L.sharpLimit({ open: 40, load: 10 })).toBe(20); expect(L.sharpLimit({ open: 20, load: 15 })).toBe(15); expect(L.sharpLimit({ open: 0, load: 0 })).toBe(15)
  })
})

describe('camera xe nâng — ghi vào kho nào', () => {
  interface Station { onHalf(px: Uint8Array, w: number, h: number, t: number): void; onCode(text: string, t: number, corners: number[][], full: object): void; upload(): Promise<void>
    handle(req: object, url: URL, res: object, json: (code: number, body: unknown) => void): Promise<boolean> }
  interface State { warehouse_id: string | null; places: number; blocked: boolean; cfg: { on: boolean } }
  const W = 512, full = { width: 1024, height: 1024 }
  const img = (sharp: boolean) => Uint8Array.from({ length: W * W }, (_, i) => { const x = i % W, y = (i / W) | 0; return sharp ? (y < 120 ? 90 : 40 + (((x >> 4) * 7 + (y >> 4) * 13) % 5) * 40) : 120 + 40 * Math.sin(x / 100) })
  const clear = img(true), dark = img(false), quad = (x: number, y: number, s: number) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]].map(p => p.map(v => v / 1024))
  async function rig(dir: string) {
    const { createForkStation } = await import(pathToFileURL(path.resolve(__dirname, '../../../scripts/sentech/fork-station.mjs')).href) as { createForkStation(o: object): Station }
    const sent: { wh: string; loc: (string | null)[]; type: string[] }[] = [], asked: string[] = []
    const st = createForkStation({ dir, bridge: { want: { exposure: 500, gain: 1 }, state: 'READY', shots: 0 }, fetchFn: async (u: string, o: { body?: string }) => {
      const url = new URL(u)
      if (url.pathname.endsWith('/locations')) { const wh = url.searchParams.get('warehouse_id')!; asked.push(wh); return { ok: true, status: 200, json: async () => ({ data: { codes: wh === 'KA' ? ['A-1', 'A-2'] : ['B-1'] } }) } }
      const b = JSON.parse(o.body!) as { warehouse_id: string; rows: { type: string; loc?: string | null }[] }
      sent.push({ wh: b.warehouse_id, loc: b.rows.map(r => r.loc ?? null), type: b.rows.map(r => r.type) }); return { ok: true, status: 200, json: async () => ({ data: {} }) }
    } })
    const call = async <R>(method: string, url: string) => { let out: unknown; await st.handle({ method }, new URL(url, 'http://x'), {}, (_c, b) => { out = b }); return out as R }
    let t = Date.now()
    const run = (sec: number, px: Uint8Array, codes: [string, number][] = []) => { for (const end = t + sec * 1000; t < end; t += 130) { for (const [text, y] of codes) st.onCode(text, t, quad(430, y, 160), full); st.onHalf(px, W, W, t) } }
    return { st, sent, asked, call, run, state: () => call<State>('GET', '/fork/state'), settle: () => new Promise(r => setTimeout(r, 30)) }
  }
  const put = (r: Awaited<ReturnType<typeof rig>>, tem: string, loc: string) => { r.run(2, clear, [[tem, 300]]); r.run(6, dark); r.run(9, clear, [[tem, 300], [loc, 560]]); r.run(1, clear) }
  const file = (dir: string, v: object) => fs.writeFileSync(path.join(dir, 'gui-len-app.json'), JSON.stringify({ url: 'https://app.test', key: 'k', station_code: 'XN1', ...v }))
  const book = (dir: string) => fs.readdirSync(path.join(dir, 'so')).flatMap(f => fs.readFileSync(path.join(dir, 'so', f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { type: string; wh?: string; loc?: string | null; codes?: { text: string }[] })).filter(r => r.type === 'move')

  it('chọn kho rồi mới ghi, đổi kho giữa lúc đang chở thì lượt dở về kho cũ, lượt sau về kho mới, danh mục vị trí đổi theo', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-kho-')); file(dir, {})
    const r = await rig(dir)
    expect(await r.state()).toMatchObject({ warehouse_id: null, station_code: 'XN1' })
    await r.call('POST', '/fork/set?warehouse=KA&on=1&auto=0'); await r.settle()
    expect(await r.state()).toMatchObject({ warehouse_id: 'KA', places: 2, cfg: { on: true } })
    put(r, P, 'A-1'); r.run(2, clear, [[Q, 300]]); r.run(6, dark); expect((await r.state()).blocked).toBe(true)
    await r.call('POST', '/fork/set?warehouse=KB'); await r.settle()
    expect(await r.state()).toMatchObject({ warehouse_id: 'KB', places: 1, blocked: false }); expect(r.asked).toEqual(['KA', 'KB'])
    put(r, R, 'B-1'); await r.settle(); await r.st.upload()
    expect(book(dir).filter(x => x.codes?.length).map(x => [x.codes![0].text, x.wh, x.loc ?? null])).toEqual([[P, 'KA', 'A-1'], [Q, 'KA', null], [R, 'KB', 'B-1']])
    expect(r.sent.filter(s => s.wh === 'KB').flatMap(s => s.loc).includes('A-1')).toBe(false); expect(r.sent.some(s => s.wh === 'KB' && s.loc.includes('B-1'))).toBe(true)
    expect(await (await rig(dir)).state()).toMatchObject({ warehouse_id: 'KB', places: 1 })                     // tắt máy mở lại vẫn nhớ kho đã chọn
  })
  it('chưa chọn thì theo kho khai trong file; mã kho lạ kiểu thì bỏ qua', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-kho-')); file(dir, { warehouse_id: 'K0' })
    const r = await rig(dir); expect((await r.state()).warehouse_id).toBe('K0')
    await r.call('POST', '/fork/set?warehouse=' + encodeURIComponent('../x y')); expect((await r.state()).warehouse_id).toBe('K0')
  })
})
