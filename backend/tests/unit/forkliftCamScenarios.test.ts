// CAMERA XE NÂNG — BỘ TÌNH HUỐNG XE CHẠY QUANH KHO (rà soát 2/12/2026, Claude + Gemini 4 Hydrogen; báo cáo: docs/plans/FORKLIFT_CAM_REVIEW_2026-12-02.md).
// Mỗi ca: chuỗi khung 0,5 s [từ giây, tới giây, mã camera đọc được, càng có hàng?] chạy qua camStep, so với kết quả ĐÚNG mong muốn.
// `gap: true` = LỖ ĐÃ BIẾT: luật hiện tại ra khác kết quả mong muốn ⇒ chạy bằng it.fails (xanh khi còn sai).
// Sửa luật làm một ca đúng thì it.fails ĐỎ ⇒ bỏ `gap` của ca đó. Kết quả mong muốn của S06 (chở chồng), S09 / S10 (cắm càng rồi rút),
// S14 (đặt tạm), S15 (cửa xuất) còn chờ user chốt — xem mục câu hỏi trong báo cáo.
import { describe, it, expect } from 'vitest'
import { camStep, camFlush, newCamState, type CamState } from '../../../frontend/src/utils/forkliftCam'

const T = (n: number) => `201126_510000093_81_G_${n}_B`
const P = T(10), Q = T(11), R = T(12), N = T(13), O = T(14), X = T(15), A = T(1), B = T(2)
const NAME: Record<string, string> = { [P]: 'P', [Q]: 'Q', [R]: 'R', [N]: 'N', [O]: 'O', [X]: 'X', [A]: 'A', [B]: 'B' }
const nm = (c: string | null) => (c == null ? '?' : NAME[c] ?? c)
type Code = string | [string, number, number?]   // mã · [mã, cạnh px, lệch ngang px]
type Seg = [number, number, Code[], boolean | null]
const play = (s: CamState, segs: Seg[]) => {
  for (const [from, to, codes, loaded] of segs) for (let t = from; t <= to + 1e-9; t += 0.5)
    camStep(s, codes.map(c => (typeof c === 'string' ? { text: c, size: 60 } : { text: c[0], size: c[1], dx: c[2] ?? 0 })), Math.round(t * 1000), loaded)
  camFlush(s)
}
/** lượt đặt còn hiệu lực: pallet>vị trí ('?' = chưa rõ mã, '-' = không thấy nhãn, [a/b] = hỏi lái xe) */
const live = (s: CamState) => s.placements.filter(p => !p.voided)
  .map(p => `${nm(p.pallet)}>${p.loc ?? (p.locChoices ? '[' + p.locChoices.join('/') + ']' : '-')}${p.confirmed ? '' : '(chưa thấy lại tem)'}`)

interface Scn { id: string; gap?: true; name: string; segs: Seg[]; want: string[]; note?: string }
const C1 = 'https://truyxuat.vn/sp?c=8934673', C2 = 'https://truyxuat.vn/sp?c=8934674'
const SCN: Scn[] = [
  { id: 'S01', name: 'Lấy P ở L1, chở, đặt L2, lùi ra thấy nhãn + tem', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S02', name: 'Pallet dán 2 tem giống hệt (2 mặt) cùng thấy', segs: [[0, 2, [P, P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S03', gap: true, name: 'Thùng trên pallet có QR truy xuất (in sẵn trên vỏ thùng), to hơn nhãn vị trí L2 ở xa', segs: [[0, 2, [[P, 70], [C1, 40, -100], [C2, 40, 100], ['L1', 30]], false], [2.5, 20, [], true], [20.5, 22, [[P, 70], [C1, 45, -100], [C2, 45, 100], ['L2', 30, 300]], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S04', gap: true, name: 'Như S03 nhưng ô đặt không có nhãn (chỉ thấy QR thùng)', segs: [[0, 2, [[P, 70], [C1, 40]], false], [2.5, 20, [], true], [20.5, 22, [[P, 70], [C1, 45]], false], [22.5, 30, [], false]], want: ['P>-'] },
  { id: 'S05', gap: true, name: 'Biển QR an toàn / kiểm định PCCC dán trụ kệ, to hơn nhãn vị trí', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, ['PCCC-KT-2026-0012', 70, -150], ['L2', 35, 60]], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S06', gap: true, name: 'Pallet còn tem CŨ chưa gỡ (O) cạnh tem mới P, cùng cỡ', segs: [[0, 2, [[P, 60, -40], [O, 60, 40], 'L1'], false], [2.5, 20, [], true], [20.5, 22, [[P, 60, -40], [O, 60, 40], 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S07', gap: true, name: 'Xúc xiên: tem pallet bên cạnh N gần ống kính hơn (to hơn) P', segs: [[0, 2, [[N, 100, -260], [P, 70, 60], 'L1'], false], [2.5, 20, [], true], [20.5, 22, [[P, 80], 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S08', gap: true, name: 'Xe khác chở pallet X lướt sát ống kính ngay trước lúc xúc', segs: [[0, 1.5, [[P, 70], 'L1'], false], [2, 2.5, [[X, 120, 80], [P, 70]], false], [3, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S09', gap: true, name: 'Cắm càng vào P rồi đổi ý rút ra (ảnh mờ vì sát pallet), ô có nhãn', segs: [[0, 2, [P, 'L1'], false], [2.5, 6, [], true], [6.5, 8, [P, 'L1'], false], [8.5, 20, [], false]], want: [], note: 'ghi P>L1 trùng sổ thì vô hại' },
  { id: 'S10', gap: true, name: 'Như S09 nhưng ô không có nhãn đọc được', segs: [[0, 2, [P], false], [2.5, 6, [], true], [6.5, 8, [P], false], [8.5, 20, [], false]], want: [], note: 'báo "không thấy nhãn" ⇒ bắt quét tay oan' },
  { id: 'S11', gap: true, name: 'Pallet thấp / nửa pallet không che ống kính ⇒ ảnh vẫn nét suốt lúc chở', segs: [[0, 2, [P, 'L1'], false], [2.5, 12, [], false], [12.5, 13, ['L4'], false], [13.5, 20, [], false], [20.5, 22, [P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S12', name: 'Đang chở, ảnh chợt nét 6 s đúng lúc chạy ngang nhãn L5, rồi đặt ở L7', segs: [[0, 2, [P, 'L1'], false], [2.5, 10, [], true], [10.5, 16.5, ['L5'], false], [17, 30, [], true], [30.5, 32, [P, 'L7'], false], [32.5, 40, [], false]], want: ['P>L7'] },
  { id: 'S13', gap: true, name: 'Đang chở, ảnh chợt nét 2 s lúc ngang kệ, đọc được tem R của pallet trên kệ', segs: [[0, 2, [P, 'L1'], false], [2.5, 10, [], true], [10.5, 12, [[R, 50]], false], [12.5, 30, [], true], [30.5, 32, [P, 'L7'], false], [32.5, 40, [], false]], want: ['P>L7'] },
  { id: 'S14', gap: true, name: 'Kệ 2 sâu: hạ tạm P xuống sàn (không nhãn), lấy Q phía sau, 30 s sau lấy lại P cất vào L2', segs: [[0, 2, [P, 'L1'], false], [2.5, 8, [], true], [8.5, 10, [P], false], [10.5, 12, [], false], [12.5, 14, [Q, 'L1'], false], [14.5, 30, [], true], [30.5, 32, [Q, 'DOCK1'], false], [32.5, 50, [], false], [50.5, 52, [P], false], [52.5, 70, [], true], [70.5, 72, [P, 'L2'], false], [72.5, 80, [], false]], want: ['Q>DOCK1', 'P>L2'], note: 'quyết định 13: đặt tạm lấy lại trong 10 phút thì không kêu' },
  { id: 'S15', gap: true, name: 'Xếp lên xe tải ở cửa xuất: trong thùng xe không nhãn, lùi ra 6 s sau mới thấy nhãn to DOCK3', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21, [P], false], [21.5, 26, [], false], [26.5, 28, [['DOCK3', 90]], false], [28.5, 35, [], false]], want: ['P>DOCK3'], note: 'cần luật riêng cho cửa xuất' },
  { id: 'S16', gap: true, name: 'Đặt P chỗ không nhãn, lùi ra quay đầu nhanh: 3 s sau thấy nhãn L9 của dãy đối diện', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21.5, [P], false], [22, 23, [], false], [23.5, 24.5, ['L9'], false], [25, 35, [], false]], want: ['P>-'] },
  { id: 'S17', gap: true, name: 'Đặt P ở L2, trong 15 s xúc ngay Q cạnh bên (tem Q bẩn không đọc được), đặt Q ở L5', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 26, [], false], [26.5, 40, [], true], [40.5, 42, ['L5'], false], [42.5, 50, [], false]], want: ['P>L2', '?>L5'] },
  { id: 'S18', gap: true, name: 'Chở pallet không đọc được tem, đặt ở L2; 3 s sau xúc ngay Q đọc được tem, đặt Q ở L5', segs: [[0, 2, ['L1'], false], [2.5, 20, [], true], [20.5, 21.5, ['L2'], false], [22, 23.5, [Q], false], [24, 40, [], true], [40.5, 42, [Q, 'L5'], false], [42.5, 50, [], false]], want: ['?>L2', 'Q>L5'] },
  { id: 'S19', gap: true, name: 'Chở pallet không đọc được tem, đặt ở L2; lùi ra thấy tem Q của ô bên (chưa lấy), 8 s sau mới xúc Q', segs: [[0, 2, ['L1'], false], [2.5, 20, [], true], [20.5, 21.5, ['L2'], false], [22, 24, [[Q, 50, 200]], false], [24.5, 28, [], false], [28.5, 30, [Q], false], [30.5, 45, [], true], [45.5, 47, [Q, 'L5'], false], [47.5, 55, [], false]], want: ['?>L2', 'Q>L5'] },
  { id: 'S20', name: 'Ống kính bám bụi / đọng hơi nước (ra vào kho lạnh): ảnh mờ suốt 5 phút dù càng trống', segs: [[0, 300, [], true]], want: [], note: 'đúng là không ghi gì, nhưng phải BÁO camera hỏng — hiện im lặng' },
  { id: 'S21', gap: true, name: 'Càng trống chạy nhanh trên nền xóc: ảnh nhoè 3 s ngay sau khi lướt qua tem R trên kệ', segs: [[0, 2, [[R, 40, 200]], false], [2.5, 5, [], true], [5.5, 7, ['L4'], false], [7.5, 20, [], false]], want: [] },
  { id: 'S22', gap: true, name: 'Điện thoại khoá màn / app chạy nền 60 s giữa lúc chở; mở lại khi đã đặt xong và đang ở chỗ khác (thấy L8)', segs: [[0, 2, [P, 'L1'], false], [2.5, 10, [], true], [70, 80, ['L8'], false]], want: ['P>?(mất dấu)'] },
  { id: 'S23', name: 'Chở chồng 2 pallet A, B (tem trên dưới, cùng giữa khung)', segs: [[0, 2, [[A, 60, 0], [B, 58, 5], 'L1'], false], [2.5, 20, [], true], [20.5, 22, [[A, 60, 0], [B, 58, 5], 'L2'], false], [22.5, 30, [], false]], want: ['A>L2', 'B>L2'] },
  { id: 'S24', name: 'Hai nhãn ô kề nhau cùng cỡ, không nhãn nào giữa khung hơn hẳn', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, ['L2', 40, -60], ['L3', 40, 70]], false], [22.5, 30, [], false]], want: ['P>[L2/L3]'], note: 'hỏi lái xe — đúng thiết kế' },
  { id: 'S25', name: 'Đặt nhầm L2, nhấc lại ngay (trong 15 s) dời sang L3', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 25, [], false], [25.5, 30, [], true], [30.5, 32, [P, 'L3'], false], [32.5, 40, [], false]], want: ['P>L3'] },
  { id: 'S26', gap: true, name: 'Đặt ở L2, 20 s sau quay lại đẩy sâu thêm (nhấc lên hạ xuống tại chỗ)', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 40, [], false], [40.5, 42, [P, 'L2'], false], [42.5, 46, [], true], [46.5, 48, [P, 'L2'], false], [48.5, 55, [], false]], want: ['P>L2'], note: 'thừa một lượt L2>L2 thì vô hại' },
  { id: 'S27', name: 'Tem đọc được lúc lấy, lúc đặt không thấy lại (lùi nhanh)', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21, ['L2'], false], [21.5, 30, [], false]], want: ['P>L2(chưa thấy lại tem)'] },
  { id: 'S28', name: 'Tem rách / màng co loá cả lúc lấy lẫn lúc đặt', segs: [[0, 2, ['L1'], false], [2.5, 20, [], true], [20.5, 22, ['L2'], false], [22.5, 30, [], false]], want: ['?>L2(chưa thấy lại tem)'] },
  { id: 'S29', name: 'Lấy từ thùng xe tải ở cửa nhập (không nhãn), cất lên kệ L2', segs: [[0, 2, [P, [Q, 30, 200]], false], [2.5, 20, [], true], [20.5, 22, [P, 'L2'], false], [22.5, 30, [], false]], want: ['P>L2'] },
  { id: 'S30', name: 'Đặt P lên chồng trên pallet R ở sàn (block stack), lùi ra thấy cả 2 tem', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, [R, 55, 0], 'L6'], false], [22.5, 30, [], false]], want: ['P>L6'] },
  { id: 'S31', name: 'Xe nâng chạy dọc kệ lướt qua 5 tem + 3 nhãn, không nhấc gì', segs: [[0, 1, [[A, 30], 'L1'], false], [1.5, 2.5, [[B, 30], 'L2'], false], [3, 4, [[R, 30], 'L3'], false], [4.5, 10, [], false]], want: [] },
  { id: 'S32', name: 'Nâng / hạ nhấp nhả dưới 1 s (xóc) lúc càng trống', segs: [[0, 2, [P, 'L1'], false], [2.5, 2.5, [], true], [3, 10, [], false]], want: [] },
  { id: 'S33', gap: true, name: 'Như S19 nhưng 20 s sau mới xúc Q (quá thời gian gộp)', segs: [[0, 2, ['L1'], false], [2.5, 20, [], true], [20.5, 21.5, ['L2'], false], [22, 24, [[Q, 50, 200]], false], [24.5, 40, [], false], [40.5, 42, [Q], false], [42.5, 55, [], true], [55.5, 57, [Q, 'L5'], false], [57.5, 65, [], false]], want: ['?>L2', 'Q>L5'] },
  { id: 'S34', gap: true, name: 'Đặt lên tầng 3: nhãn tầng 2 và tầng 3 thẳng hàng dọc, cùng cỡ', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 22, [P, ['K1-T3', 40, 0], ['K1-T2', 40, 0]], false], [22.5, 30, [], false]], want: ['P>K1-T3'], note: 'luật chỉ xét lệch ngang, không xét trên / dưới' },
  { id: 'S35', name: 'Đặt P xong, trong 5 s xúc luôn Q ngay cạnh (tem Q đọc được)', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21.5, [P, 'L2'], false], [22, 23, [Q, 'L2'], false], [23.5, 40, [], true], [40.5, 42, [Q, 'L5'], false], [42.5, 50, [], false]], want: ['P>L2', 'Q>L5'] },
  { id: 'S36', gap: true, name: '(Gemini 4.6) Đặt P, lùi ra thấy P, 3 s sau xúc ngay Q tem quay vào trong, đặt Q ở L5', segs: [[0, 2, [P, 'L1'], false], [2.5, 20, [], true], [20.5, 21.5, [P, 'L2'], false], [22, 23, [], false], [23.5, 40, [], true], [40.5, 42, ['L5'], false], [42.5, 50, [], false]], want: ['P>L2', '?>L5'] },
  { id: 'S37', gap: true, name: '(Gemini 2.5) Tem P to đã khuất 2 s, một tem nhỏ X ở xa lọt khung ngay trước lúc càng có hàng', segs: [[0, 5, [[P, 120], 'L1'], false], [5.5, 6, [], false], [6.5, 7, [[X, 20, 150]], false], [7.5, 25, [], true], [25.5, 27, [P, 'L2'], false], [27.5, 35, [], false]], want: ['P>L2'] },
  { id: 'S38', gap: true, name: '(Gemini 1.3) Tem pallet in lỗi ngày (tháng 13) — app coi là nhãn vị trí', segs: [[0, 2, ['301326_510000093_81_G_10_B', 'L1'], false], [2.5, 20, [], true], [20.5, 22, [['301326_510000093_81_G_10_B', 80], ['L2', 40]], false], [22.5, 30, [], false]], want: ['?>L2'] },
  { id: 'S39', gap: true, name: '(Gemini 7.3) Người mặc áo trơn đứng sát ống kính 3 s lúc càng trống, ngay sau khi thấy tem R', segs: [[0, 2, [[R, 60]], false], [2.5, 5.5, [], true], [6, 7, ['L4'], false], [7.5, 20, [], false]], want: [] },
]

describe('camera xe nâng — tình huống xe chạy quanh kho', () => {
  for (const c of SCN) {
    const run = () => { const s = newCamState(); play(s, c.segs); expect(live(s)).toEqual(c.want) }
    if (c.gap) it.fails(`${c.id} [LỖ ĐÃ BIẾT] ${c.name}`, run)
    else it(`${c.id} ${c.name}`, run)
  }
  it('đủ 39 ca, mã ca không trùng', () => { expect(SCN.length).toBe(39); expect(new Set(SCN.map(c => c.id)).size).toBe(39) })
})
