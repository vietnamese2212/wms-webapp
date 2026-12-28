// CẶP TỶ LỆ NGUYÊN LIỆU (28/12) — bảng "tình huống → kết quả" user chốt, mỗi dòng một ca. Hàm thuần của form lập mẻ "QA nhập số".
import { describe, it, expect } from 'vitest'
import { applyRatios, isManualQty, markSaved, onlyTookRatio, overriddenAtWarehouse, ratioDiffs, ratioGroups, ratioHint, ratioMissing, ratioText, rulesFor, savedRatio, type RatioRule, type RatioLine } from '../../../frontend/src/utils/mesRatio'

const NEN = '410000001', GAY = '210000281', KHAC = '210000300', CUOI = '210000400', BTP = '410000072'
const R = (source_id: string, target_id: string, source_qty: number, target_qty: number, btp_id: string | null = null, target_whole = false): RatioRule =>
  ({ btp_id, source_id, target_id, source_qty, target_qty, target_whole })
const L = (material_id: string, qty = '', manual?: boolean): RatioLine => ({ material_id, qty, ...(manual === undefined ? {} : { manual }) })
const q = (ls: RatioLine[], id: string) => ls.find(l => l.material_id === id)?.qty
const RULE = [R(NEN, GAY, 1000, 900)]

describe('số mã đích ra theo mã gốc', () => {
  it('gõ sữa nền 1000 ⇒ sữa bột gầy 900; gõ 2000 ⇒ 1800', () => {
    expect(q(applyRatios([L(NEN, '1000'), L(GAY)], RULE, BTP, 8000).lines, GAY)).toBe('900')
    expect(q(applyRatios([L(NEN, '2000'), L(GAY, '900')], RULE, BTP, 8000).lines, GAY)).toBe('1800')
  })
  it('là TỶ LỆ, không phải cặp số cố định: khai 1 → 0,9 · 100 → 90 · 1.000 → 900 ra cùng số ở mọi lượng, và hiện cùng một chữ', () => {
    for (const [a, b] of [[1, 0.9], [100, 90], [1000, 900]]) {
      for (const [go, ra] of [['500', '450'], ['1000', '900'], ['2000', '1800'], ['2350', '2115']])
        expect(q(applyRatios([L(NEN, go), L(GAY)], [R(NEN, GAY, a, b)], BTP, null).lines, GAY)).toBe(ra)
      expect(ratioText(a, b)).toBe('0,9')
    }
  })
  it('chữ tỷ lệ: số nhỏ không bị làm tròn mất, số lớn giữ dấu nghìn', () => {
    expect(ratioText(1, 0.0005)).toBe('0,0005')
    expect(ratioText(1000, 1.25)).toBe('0,00125')
    expect(ratioText(3, 1)).toBe('0,333333')
    expect(ratioText(1, 1.125)).toBe('1,125')
    expect(ratioText(2, 3000)).toBe('1.500')
  })
  it('thứ tự dòng trong phiếu không ảnh hưởng', () =>
    expect(q(applyRatios([L(GAY), L(NEN, '1000')], RULE, BTP, null).lines, GAY)).toBe('900'))
  it('số lẻ: giữ 3 số lẻ, ô điền dạng phẩy đọc lại đúng số', () => {
    expect(q(applyRatios([L(NEN, '333,333'), L(GAY)], RULE, BTP, null).lines, GAY)).toBe('300')
    expect(q(applyRatios([L(NEN, '1'), L(GAY)], [R(NEN, GAY, 3, 1)], BTP, null).lines, GAY)).toBe('0,333')
    expect(q(applyRatios([L(NEN, '1.234'), L(GAY)], RULE, BTP, null).lines, GAY)).toBe('1110,6')   // 1.234 = một nghìn hai trăm ba tư
  })
  it('mã đích đếm theo hộp / chai ⇒ làm tròn về số nguyên', () =>
    expect(q(applyRatios([L(NEN, '1001'), L(GAY)], [R(NEN, GAY, 1000, 900, null, true)], BTP, null).lines, GAY)).toBe('901'))
  it('mã gốc chưa có số ⇒ ô đích trống, không ra 0', () => {
    const r = applyRatios([L(NEN), L(GAY)], RULE, BTP, 8000)
    expect(q(r.lines, GAY)).toBe(''); expect(r.calc.get(GAY)).toBeNull()
  })
  it('xóa số mã gốc ⇒ ô đích đang đi theo tỷ lệ cũng trống lại', () =>
    expect(q(applyRatios([L(NEN, ''), L(GAY, '900')], RULE, BTP, null).lines, GAY)).toBe(''))
  it('phiếu không có mã đích ⇒ không tự thêm mã', () => {
    const lines = [L(NEN, '1000'), L(KHAC, '5')]
    const r = applyRatios(lines, RULE, BTP, null)
    expect(r.lines).toBe(lines); expect(r.calc.size).toBe(0)
  })
  it('lập mẻ cho chính mã sữa nền ⇒ lấy lượng mẻ làm số gốc', () =>
    expect(q(applyRatios([L(GAY)], RULE, NEN, 1000).lines, GAY)).toBe('900'))
  it('mã khác thì KHÔNG lấy lượng mẻ thay cho mã gốc không có trong phiếu', () =>
    expect(q(applyRatios([L(GAY)], RULE, BTP, 1000).lines, GAY)).toBe(''))
})

describe('một chiều', () => {
  it('sửa mã đích ⇒ mã gốc đứng yên', () => {
    const r = applyRatios([L(NEN, '1000'), L(GAY, '880', true)], RULE, BTP, null)
    expect(q(r.lines, NEN)).toBe('1000'); expect(q(r.lines, GAY)).toBe('880')
  })
})

describe('cộng từ nhiều mã', () => {
  const two = [R(NEN, GAY, 1, 0.9), R(KHAC, GAY, 1, 0.5)]
  it('0,9 × 1000 + 0,5 × 200 = 1000', () => expect(q(applyRatios([L(NEN, '1000'), L(KHAC, '200'), L(GAY)], two, BTP, null).lines, GAY)).toBe('1000'))
  it('một mã chưa có số hoặc không có trong phiếu ⇒ phần đó bằng 0', () => {
    expect(q(applyRatios([L(NEN, '1000'), L(KHAC, ''), L(GAY)], two, BTP, null).lines, GAY)).toBe('900')
    expect(q(applyRatios([L(NEN, '1000'), L(GAY)], two, BTP, null).lines, GAY)).toBe('900')
  })
  it('mã đích lại là gốc của mã khác ⇒ tính tiếp từ số đang ở ô (kể cả số đã sửa tay)', () => {
    const chain = [R(GAY, CUOI, 10, 1), R(NEN, GAY, 1000, 900)]
    expect(q(applyRatios([L(CUOI), L(GAY), L(NEN, '1000')], chain, BTP, null).lines, CUOI)).toBe('90')
    expect(q(applyRatios([L(CUOI), L(GAY, '880', true), L(NEN, '1000')], chain, BTP, null).lines, CUOI)).toBe('88')
  })
  it('dữ liệu lọt vòng thì vẫn dừng, không treo form', () => {
    const r = applyRatios([L(NEN, '1000'), L(GAY)], [R(NEN, GAY, 1, 1), R(GAY, NEN, 1, 2)], BTP, null)
    expect(r.lines).toHaveLength(2)
  })
})

describe('chung + riêng', () => {
  const rules = [R(NEN, GAY, 1000, 900), R(KHAC, GAY, 1, 1), R(NEN, CUOI, 1000, 10), R(NEN, GAY, 1000, 850, BTP)]
  it('mã có dòng riêng cho mã đích ⇒ bỏ HẾT dòng chung của mã đích đó, mã đích khác vẫn theo chung', () => {
    const r = applyRatios([L(NEN, '1000'), L(KHAC, '100'), L(GAY), L(CUOI)], rules, BTP, null).lines
    expect(q(r, GAY)).toBe('850'); expect(q(r, CUOI)).toBe('10')
  })
  it('mã khác vẫn theo dòng chung', () => {
    const r = applyRatios([L(NEN, '1000'), L(KHAC, '100'), L(GAY)], rules, '410000099', null).lines
    expect(q(r, GAY)).toBe('1000')
    expect(rulesFor(rules, '410000099').every(x => x.btp_id == null)).toBe(true)
  })
})

describe('Chung mọi kho → riêng kho (28/12, user: "Chung trước, rồi mới tới kho")', () => {
  const W = (r: RatioRule): RatioRule => ({ ...r, warehouse_id: 'k1' })
  const out = (rules: RatioRule[]) => q(applyRatios([L(NEN, '1000'), L(GAY), L(CUOI)], rules, BTP, null).lines, GAY)
  const chung = R(NEN, GAY, 1000, 900), chungBtp = R(NEN, GAY, 1000, 850, BTP), kho = W(R(NEN, GAY, 1000, 800)), khoBtp = W(R(NEN, GAY, 1000, 750, BTP))
  it('thứ tự thắng: kho + mã BTP → kho → chung + mã BTP → chung', () => {
    expect(out([chung])).toBe('900')
    expect(out([chung, chungBtp])).toBe('850')
    expect(out([chung, chungBtp, kho])).toBe('800')
    expect(out([khoBtp, kho, chung, chungBtp])).toBe('750')
  })
  it('kho khai riêng một mã đích ⇒ chỉ mã đó tách khỏi bản chung, mã đích khác vẫn theo chung', () => {
    const r = applyRatios([L(NEN, '1000'), L(GAY), L(CUOI)], [chung, R(NEN, CUOI, 1000, 10), kho], BTP, null).lines
    expect(q(r, GAY)).toBe('800'); expect(q(r, CUOI)).toBe('10')
  })
  it('màn của kho gạch mờ đúng dòng chung bị thay: khai riêng cho mọi mã thay cả hai, khai riêng cho một mã BTP chỉ thay dòng của mã đó', () => {
    expect([chung, chungBtp].map(r => overriddenAtWarehouse(r, [chung, chungBtp, kho]))).toEqual([true, true])
    expect([chung, chungBtp].map(r => overriddenAtWarehouse(r, [chung, chungBtp, khoBtp]))).toEqual([false, true])
    expect(overriddenAtWarehouse(kho, [chung, kho, khoBtp])).toBe(false)
  })
})

describe('một mã gốc ra NHIỀU mã đích (28/12, user: "tỷ lệ có thể từ 1 ra 1 hoặc nhiều mã")', () => {
  it('gõ một số ⇒ mọi mã đích cùng ra; đổi mã gốc ⇒ cùng đổi', () => {
    const three = [R(NEN, GAY, 1, 0.9), R(NEN, KHAC, 1, 0.05), R(NEN, CUOI, 1, 0.012)]
    const at = (n: string) => applyRatios([L(NEN, n), L(GAY), L(KHAC), L(CUOI)], three, BTP, null).lines.slice(1).map(l => l.qty)
    expect(at('1000')).toEqual(['900', '50', '12']); expect(at('2000')).toEqual(['1800', '100', '24'])
  })
  it('sửa tay một mã đích ⇒ các mã đích khác vẫn đi theo tỷ lệ', () => {
    const r = applyRatios([L(NEN, '2000'), L(GAY, '880', true), L(KHAC)], [R(NEN, GAY, 1, 0.9), R(NEN, KHAC, 1, 0.05)], BTP, null).lines
    expect(r.map(l => l.qty)).toEqual(['2000', '880', '100'])
  })
  it('màn khai gom theo mã gốc, tách riêng theo mã BTP và theo bản chung / riêng kho', () => {
    const rows = [R(NEN, GAY, 1, 0.9), R(NEN, KHAC, 1, 0.05), R(KHAC, GAY, 1, 1), R(NEN, GAY, 1, 0.8, BTP), { ...R(NEN, GAY, 1, 0.7), warehouse_id: 'k1' }]
    expect(ratioGroups(rows).map(g => g.map(r => r.target_id))).toEqual([[GAY, KHAC], [GAY], [GAY], [GAY]])
  })
})

describe('đã sửa tay thì giữ, chỉ nhắc', () => {
  it('sửa 880 rồi đổi mã gốc 2000 ⇒ vẫn 880, nhắc 1800', () => {
    const r = applyRatios([L(NEN, '2000'), L(GAY, '880', true)], RULE, BTP, null)
    expect(q(r.lines, GAY)).toBe('880')
    expect(ratioHint(r.lines[1], r.calc.get(GAY))).toBe(1800)
  })
  it('đang đi theo tỷ lệ ⇒ không nhắc', () => {
    const r = applyRatios([L(NEN, '1000'), L(GAY)], RULE, BTP, null)
    expect(ratioHint(r.lines[1], r.calc.get(GAY))).toBeNull()
  })
  it('gõ đúng bằng số theo tỷ lệ ⇒ lại đi theo tỷ lệ; khác hoặc xóa trống ⇒ sửa tay', () => {
    expect(isManualQty('900', 900)).toBe(false); expect(isManualQty('900,0', 900)).toBe(false)
    expect(isManualQty('880', 900)).toBe(true); expect(isManualQty('', 900)).toBe(true)
  })
  it('gõ ô đích trước, khi chưa có số để so (hoặc cặp tỷ lệ chưa tải xong) ⇒ số người gõ không bị ghi đè', () => {
    expect(isManualQty('880', null)).toBe(true); expect(isManualQty('880', undefined)).toBe(true); expect(isManualQty('', null)).toBe(false)
  })
  it('gõ dở "900,0" không bị ép về "900" (còn gõ tiếp được 900,05)', () => {
    const lines = [L(NEN, '1000'), L(GAY, '900,0', false)]
    expect(applyRatios(lines, RULE, BTP, null).lines).toBe(lines)
  })
})

describe('mở lại phiếu đã lưu', () => {
  it('không đổi số nào: bằng số tính ⇒ theo tỷ lệ, khác ⇒ sửa tay (mẻ cũ giữ nguyên khi cặp tỷ lệ đổi)', () => {
    const same = markSaved([L(NEN, '1000'), L(GAY, '900')], RULE, BTP, null)
    expect(same.map(l => l.qty)).toEqual(['1000', '900']); expect(same[1].manual).toBe(false)
    const old = markSaved([L(NEN, '1000'), L(GAY, '900')], [R(NEN, GAY, 1000, 950)], BTP, null)
    expect(old[1]).toMatchObject({ qty: '900', manual: true })
    expect(q(applyRatios(old, [R(NEN, GAY, 1000, 950)], BTP, null).lines, GAY)).toBe('900')
  })
  it('dòng đang theo tỷ lệ: đổi mã gốc trên phiếu cũ ⇒ tự ra số mới', () => {
    const saved = markSaved([L(NEN, '1000'), L(GAY, '900')], RULE, BTP, null)
    expect(q(applyRatios([{ ...saved[0], qty: '1200' }, saved[1]], RULE, BTP, null).lines, GAY)).toBe('1080')
  })
  it('mã không có tỷ lệ ⇒ để nguyên, không gắn cờ', () => expect(markSaved([L(KHAC, '5')], RULE, BTP, null)[0].manual).toBeUndefined())
})

describe('cảnh báo khác tỷ lệ — phiếu B12310001B67 (28/12, user: "ko thấy phần theo tỷ lệ đâu hoặc cảnh báo ở đâu")', () => {
  const WHEY = '210000343', TUOI = '210000260'
  const HAI = [R(NEN, TUOI, 1, 1.2), R(NEN, WHEY, 1, 0.95)]
  const rows = [{ material_id: NEN, required: 1458 }, { material_id: WHEY, required: 1233 }, { material_id: KHAC, required: 7 }]
  const saved = (rs = rows, rules = HAI, btp = BTP, planned: number | null = 2500) => savedRatio(rs, r => r.required, rules, btp, planned)
  it('sữa nền 1.458, whey 1.233 mà cặp là 1 → 0,95 ⇒ báo whey đang 1.233, theo tỷ lệ 1.385,1; mã không có cặp không bị nhắc', () => {
    const r = saved()
    expect(r.diffs.map(d => [d.line.material_id, d.now, d.want])).toEqual([[WHEY, 1233, 1385.1]])
    expect(r.calc.has(KHAC)).toBe(false)
  })
  it('mã đích của cặp mà phiếu không có ⇒ nói ra kèm số theo tỷ lệ, không tự thêm', () =>
    expect(saved().missing).toEqual([{ target_id: TUOI, want: 1749.6 }]))
  it('đúng tỷ lệ ⇒ không báo gì; không có cặp nào ⇒ không báo gì', () => {
    expect(saved([rows[0], { material_id: WHEY, required: 1385.1 }]).diffs).toEqual([])
    const none = saved(rows, []); expect(none.diffs).toEqual([]); expect(none.missing).toEqual([]); expect(none.calc.size).toBe(0)
  })
  it('phiếu không có mã gốc ⇒ không nhắc mã đích; mã gốc chưa có số ⇒ chưa nhắc', () => {
    expect(saved([rows[1], rows[2]]).missing).toEqual([]); expect(saved([rows[1], rows[2]]).diffs).toEqual([])
    expect(ratioMissing([L(NEN)], HAI, BTP, 2500)).toEqual([])
  })
  it('mẻ của chính mã gốc ⇒ tính theo lượng mẻ; mã BTP của mẻ không bao giờ bị nhắc "chưa có trong phiếu"', () => {
    expect(ratioMissing([L(KHAC, '5')], HAI, NEN, 1000).map(m => [m.target_id, m.want])).toEqual([[TUOI, 1200], [WHEY, 950]])
    expect(ratioMissing([L(NEN, '10')], [R(NEN, BTP, 1, 2)], BTP, 1000)).toEqual([])
  })
  it('mã thiếu không suy tiếp ra mã thiếu khác', () =>
    expect(ratioMissing([L(NEN, '100')], [R(NEN, GAY, 1, 0.9), R(GAY, CUOI, 1, 2)], BTP, null).map(m => m.target_id)).toEqual([GAY]))
  it('form: ô đích xóa trống ⇒ báo "đang trống"', () => {
    const { lines, calc } = applyRatios([L(NEN, '1000'), L(GAY, '', true)], RULE, BTP, null)
    expect(ratioDiffs(lines, calc).map(d => [d.line.material_id, d.now, d.want])).toEqual([[GAY, null, 900]])
  })
  it('riêng thắng chung: cảnh báo so với bản riêng của kho', () => {
    const r = saved(rows, [...HAI, { ...R(NEN, WHEY, 1, 0.8), warehouse_id: 'K1' }])
    expect(r.diffs.map(d => d.want)).toEqual([1166.4])
  })
})

describe('nút "Số tỷ lệ" (28/12, user: "nếu số đã nhập, thì thêm nút Số tỷ lệ, bấm vào có thể thay thế")', () => {
  const WHEY = '210000343', TUOI = '210000260', HAI = [R(NEN, TUOI, 1, 1.2), R(NEN, WHEY, 1, 0.95)]
  const saved = [L(NEN, '1458'), L(WHEY, '1233'), L(KHAC, '7')]
  // trang phiếu bấm nút ⇒ form mở, bỏ cờ sửa tay của đúng mã đó rồi tính (RequirementSheet)
  const open = (id: string) => { const m = markSaved(saved, HAI, BTP, 2500); return applyRatios(m.some(l => l.material_id === id) ? m.map(l => (l.material_id === id ? { ...l, manual: false } : l)) : [...m, L(id)], HAI, BTP, 2500) }
  const by = (after: RatioLine[]) => onlyTookRatio(saved, after, applyRatios(after.map(l => ({ ...l, manual: true })), HAI, BTP, 2500).calc)
  it('bấm ở mã đang 1.233 ⇒ ra 1385,1, mã khác giữ nguyên; bấm Thêm ở mã còn thiếu ⇒ dòng mới có sẵn 1749,6', () => {
    const a = open(WHEY).lines; expect(q(a, WHEY)).toBe('1385,1'); expect([q(a, NEN), q(a, KHAC)]).toEqual(['1458', '7'])
    const b = open(TUOI).lines; expect(q(b, TUOI)).toBe('1749,6'); expect(q(b, WHEY)).toBe('1233')
  })
  it('chỉ đổi theo tỷ lệ (thay số, thêm mã đích) ⇒ lý do tự điền được', () => { expect(by(open(WHEY).lines)).toBe(true); expect(by(open(TUOI).lines)).toBe(true) })
  it('chưa đổi gì · sửa thêm mã khác · số gõ tay khác tỷ lệ · bỏ mã ⇒ lý do phải tự gõ', () => {
    const took = open(WHEY).lines
    expect(by(saved)).toBe(false); expect(by(took.map(l => (l.material_id === KHAC ? { ...l, qty: '8' } : l)))).toBe(false)
    expect(by([saved[0], L(WHEY, '1300'), saved[2]])).toBe(false); expect(by(took.filter(l => l.material_id !== KHAC))).toBe(false)
  })
})
