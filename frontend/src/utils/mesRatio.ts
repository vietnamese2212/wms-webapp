// MES — CẶP TỶ LỆ NGUYÊN LIỆU: phép tính của form mẻ "QA nhập số" (28/12). Khai ở Cài đặt MES → Cặp tỷ lệ; bảng production_material_ratio.
// User chốt 28/12, mỗi ý là một nhóm ca trong backend/tests/unit/mesRatio.test.ts:
//   1. CHUNG + RIÊNG — mã BTP có dòng riêng cho mã đích nào thì mã đích đó bỏ hết dòng chung.
//   2. MỘT CHIỀU — sửa mã đích thì mã gốc đứng yên.
//   3. CỘNG TỪ NHIỀU MÃ — nhiều dòng cùng mã đích thì cộng các phần; mã gốc không có trong phiếu hoặc chưa có số thì phần đó bằng 0.
//   4. ĐÃ SỬA TAY THÌ GIỮ — ô đích QA gõ khác số tính là "sửa tay": đổi mã gốc không ghi đè, form nhắc số theo tỷ lệ để lấy lại.
// Không tự thêm mã vào phiếu. Mã gốc là chính mã BTP của mẻ ⇒ lấy lượng mẻ. Mã đích lại là gốc của mã khác ⇒ tính tiếp từ số ĐANG Ở Ô.
import { parseVnNumber, vnNumberInput } from './vnNumber'

export interface RatioRule { btp_id: string | null; source_id: string; target_id: string; source_qty: number; target_qty: number; target_whole?: boolean }
/** Một dòng nguyên liệu của phiếu. `manual` = QA đã sửa tay ô này, tỷ lệ không ghi đè nữa. */
export interface RatioLine { material_id: string; qty: string; manual?: boolean }

/** Bộ cặp áp cho mẻ của một mã: dòng riêng của mã + dòng chung của các mã đích mà mã không khai riêng. */
export function rulesFor<R extends RatioRule>(rules: R[], btpId: string): R[] {
  const own = rules.filter(r => r.btp_id === btpId)
  const over = new Set(own.map(r => r.target_id))
  return [...own, ...rules.filter(r => r.btp_id == null && !over.has(r.target_id))]
}

/**
 * TỶ LỆ để HIỆN ở màn khai: 1 đơn vị mã gốc ra bao nhiêu mã đích ("0,9"). Khai 1 → 0,9 · 100 → 90 · 1.000 → 900 đều ra một chữ (user 28/12
 * nhìn "1.000 → 900" tưởng là cặp số cố định). Tỷ lệ nhỏ giữ 6 chữ số có nghĩa, không làm tròn 3 số lẻ (1 → 0,0005 không thành 0,001).
 */
export function ratioText(sourceQty: number, targetQty: number): string { return ratioNum(targetQty / sourceQty) }
/** Số ở màn khai tỷ lệ, cùng cách viết với `ratioText`. */
export const ratioNum = (n: number): string => n.toLocaleString('vi-VN', Math.abs(n) < 1 ? { maximumSignificantDigits: 6 } : { maximumFractionDigits: 6 })

const EPS = 0.0005
const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000
const numOf = (s: string): number | null => { const n = s.trim() ? parseVnNumber(s) : null; return n != null && n > 0 ? n : null }

export interface RatioResult<L> { lines: L[]; /** mã đích ⇒ số theo tỷ lệ (null = chưa mã gốc nào có số). Chỉ gồm mã đích đang có trong phiếu. */ calc: Map<string, number | null> }

/**
 * Tính lại các dòng: dòng đích chưa sửa tay nhận số theo tỷ lệ, dòng đã sửa tay giữ nguyên. Trả đúng mảng cũ khi không dòng nào đổi
 * (React không vẽ lại vô ích, useEffect không lặp).
 */
export function applyRatios<L extends RatioLine>(lines: L[], rules: RatioRule[], btpId: string, planned: number | null): RatioResult<L> {
  const eff = rulesFor(rules, btpId)
  const at = new Map(lines.map((l, i) => [l.material_id, i]))
  const out = [...lines]
  const calc = new Map<string, number | null>()
  const doing = new Set<string>()   // hàm DB đã chặn vòng lúc khai; giữ chốt ở đây để form không treo nếu dữ liệu lọt vòng
  let changed = false
  const solve = (target: string) => {
    if (calc.has(target) || doing.has(target)) return
    const i = at.get(target)
    const mine = i == null ? [] : eff.filter(r => r.target_id === target)
    if (i == null || !mine.length) return
    doing.add(target)
    let sum = 0, any = false
    for (const r of mine) {
      let src: number | null
      if (r.source_id === btpId) src = planned != null && planned > 0 ? planned : null
      else { solve(r.source_id); const j = at.get(r.source_id); src = j == null ? null : numOf(out[j].qty) }
      if (src != null) { sum += src * r.target_qty / r.source_qty; any = true }
    }
    doing.delete(target)
    const v = any ? (mine.some(r => r.target_whole) ? Math.round(sum) : r3(sum)) : null
    calc.set(target, v)
    if (out[i].manual) return
    const now = numOf(out[i].qty)
    const text = vnNumberInput(v)
    if (out[i].qty !== text && (v == null || now == null || Math.abs(now - v) > EPS)) { out[i] = { ...out[i], qty: text }; changed = true }
  }
  for (const r of eff) solve(r.target_id)
  return { lines: changed ? out : lines, calc }
}

/** QA vừa gõ ô số của một dòng: bằng đúng số theo tỷ lệ ⇒ vẫn đi theo tỷ lệ; khác (kể cả xóa trống) ⇒ sửa tay. Chưa có số tính để so (mã gốc
 *  chưa có số, hoặc cặp tỷ lệ chưa tải xong) mà đã gõ ⇒ sửa tay: số người gõ không bao giờ bị ghi đè. */
export function isManualQty(qty: string, calc: number | null | undefined): boolean {
  if (calc == null) return qty.trim() !== ''
  const n = numOf(qty)
  return n == null || Math.abs(n - calc) > EPS
}
/** Ô đang khác số theo tỷ lệ ⇒ số cần nhắc (kèm nút lấy lại); null = không cần nhắc. */
export function ratioHint(line: RatioLine, calc: number | null | undefined): number | null {
  return calc != null && isManualQty(line.qty, calc) ? calc : null
}

/** Mở lại phiếu đã lưu: dòng nào đang bằng số tính ra thì coi là đi theo tỷ lệ, khác thì là số QA đã sửa. Không đổi số nào. */
export function markSaved<L extends RatioLine>(lines: L[], rules: RatioRule[], btpId: string, planned: number | null): L[] {
  const { calc } = applyRatios(lines.map(l => ({ ...l, manual: true })), rules, btpId, planned)
  return lines.map(l => (calc.has(l.material_id) ? { ...l, manual: isManualQty(l.qty, calc.get(l.material_id)) } : l))
}
