// MES — CẶP TỶ LỆ NGUYÊN LIỆU: phép tính của form mẻ "QA nhập số" (28/12). Khai ở Cài đặt MES → Cặp tỷ lệ; bảng production_material_ratio.
// User chốt 28/12, mỗi ý là một nhóm ca trong backend/tests/unit/mesRatio.test.ts:
//   1. CHUNG + RIÊNG — mã đích nào có dòng riêng thì mã đích đó bỏ hết dòng chung. "Riêng" có hai chiều: riêng kho và riêng mã BTP (bản chung mọi
//      kho thêm sau, cùng ngày): kho + mã BTP → kho + mọi mã → chung + mã BTP → chung + mọi mã. Hàm DB mes_ratio_loop xét vòng theo cùng thứ tự.
//   2. MỘT CHIỀU — sửa mã đích thì mã gốc đứng yên.
//   3. CỘNG TỪ NHIỀU MÃ — nhiều dòng cùng mã đích thì cộng các phần; mã gốc không có trong phiếu hoặc chưa có số thì phần đó bằng 0.
//   4. APP KHÔNG TỰ ĐIỀN — ô mã đích để trống, app chỉ GỢI Ý số; QA bấm gợi ý thì mới dùng, không bấm thì phải tự gõ (user chốt lại chiều 28/12,
//      thay luật "tự ra số" buổi sáng). Ô đang đúng số tỷ lệ (bấm, hoặc gõ đúng bằng) thì ĐI THEO tỷ lệ: đổi mã gốc là đổi theo. Ô gõ khác thì giữ, chỉ nhắc.
// Không tự thêm mã vào phiếu. Mã gốc là chính mã BTP của mẻ ⇒ lấy lượng mẻ. Mã đích lại là gốc của mã khác ⇒ tính tiếp từ số ĐANG Ở Ô.
import { parseVnNumber, vnNumberInput } from './vnNumber'

export interface RatioRule { /** trống = bản chung mọi kho */ warehouse_id?: string | null; btp_id: string | null; source_id: string; target_id: string; source_qty: number; target_qty: number; target_whole?: boolean }
/** Một dòng nguyên liệu của phiếu. `follow` = QA đã chọn số theo tỷ lệ cho ô này ⇒ đổi mã gốc là đổi theo. Không có cờ ⇒ app không động vào ô. */
export interface RatioLine { material_id: string; qty: string; follow?: boolean }

const level = (r: RatioRule) => (r.warehouse_id ? 2 : 0) + (r.btp_id ? 1 : 0)
/** Bộ cặp áp cho mẻ của một mã, THẮNG THEO TỪNG MÃ ĐÍCH: mỗi mã đích chỉ giữ các dòng ở cấp cao nhất đang có. `rules` = bản chung + phần khai riêng
 *  của ĐÚNG kho đó (API trả sẵn như vậy). */
export function rulesFor<R extends RatioRule>(rules: R[], btpId: string): R[] {
  const mine = rules.filter(r => !r.btp_id || r.btp_id === btpId)
  const top = new Map<string, number>()
  for (const r of mine) top.set(r.target_id, Math.max(top.get(r.target_id) ?? 0, level(r)))
  return mine.filter(r => level(r) === top.get(r.target_id))
}

/** Màn khai của MỘT KHO: dòng chung này không còn áp cho kho vì kho đã khai riêng mã đích đó (cho mọi mã, hoặc cho đúng mã BTP của dòng chung). */
export function overriddenAtWarehouse(rule: RatioRule, rules: RatioRule[]): boolean {
  return !rule.warehouse_id && rules.some(r => !!r.warehouse_id && r.target_id === rule.target_id && (!r.btp_id || r.btp_id === rule.btp_id))
}

/** Gom các dòng thành NHÓM một mã gốc ra nhiều mã đích (cùng bản, cùng phạm vi mã BTP), giữ thứ tự dòng máy chủ trả về */
export function ratioGroups<R extends RatioRule>(rules: R[]): R[][] {
  const out = new Map<string, R[]>()
  for (const r of rules) { const k = [r.warehouse_id ?? '', r.btp_id ?? '', r.source_id].join('|'); const g = out.get(k); if (g) g.push(r); else out.set(k, [r]) }
  return [...out.values()]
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
 * Tính số theo tỷ lệ của mọi mã đích (`calc`, để gợi ý) và đổi số ở các dòng đang đi theo tỷ lệ; dòng khác giữ nguyên, kể cả đang trống. Trả đúng mảng cũ khi không dòng nào đổi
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
    if (!out[i].follow) return
    const now = numOf(out[i].qty)
    const text = vnNumberInput(v)
    if (out[i].qty !== text && (v == null || now == null || Math.abs(now - v) > EPS)) { out[i] = { ...out[i], qty: text }; changed = true }
  }
  for (const r of eff) solve(r.target_id)
  return { lines: changed ? out : lines, calc }
}

/** Số đang ở ô có đúng bằng số theo tỷ lệ không ⇒ ô đi theo tỷ lệ. Ô trống, số khác, hoặc chưa có số tính để so (mã gốc chưa có số, cặp tỷ lệ chưa
 *  tải xong) ⇒ không: số người gõ không bao giờ bị ghi đè, ô trống không tự có số. */
export function followsRatio(qty: string, calc: number | null | undefined): boolean {
  const n = numOf(qty)
  return calc != null && n != null && Math.abs(n - calc) <= EPS
}
/** Ô đang trống hoặc khác số theo tỷ lệ ⇒ số để gợi ý (kèm nút "Số tỷ lệ"); null = không cần nhắc (số tỷ lệ làm tròn ra 0 cũng không nhắc: phiếu không nhận số 0). */
export function ratioHint(line: RatioLine, calc: number | null | undefined): number | null {
  return calc != null && calc > 0 && !followsRatio(line.qty, calc) ? calc : null
}

/** Các mã đang KHÁC số theo tỷ lệ (28/12, user lập phiếu B12310001B67: số lệch mà không chỗ nào nói). `now` null = ô đang trống. */
export function ratioDiffs<L extends RatioLine>(lines: L[], calc: Map<string, number | null>): { line: L; now: number | null; want: number }[] {
  return lines.flatMap(l => { const want = ratioHint(l, calc.get(l.material_id)); return want == null ? [] : [{ line: l, now: numOf(l.qty), want }] })
}

/** Mã đích của cặp tỷ lệ mà PHIẾU CHƯA CÓ, kèm số theo tỷ lệ. App không tự thêm mã vào phiếu, nên phải nói ra cho QA quyết. Chỉ tính từ mã gốc đang
 *  có số trong phiếu (hoặc lượng mẻ); mã thiếu này không suy tiếp ra mã thiếu khác. */
export function ratioMissing(lines: RatioLine[], rules: RatioRule[], btpId: string, planned: number | null): { target_id: string; want: number }[] {
  const have = new Set(lines.map(l => l.material_id))
  const held: RatioLine[] = lines.map(l => ({ material_id: l.material_id, qty: l.qty }))
  const targets = [...new Set(rulesFor(rules, btpId).map(r => r.target_id))].filter(t => t !== btpId && !have.has(t))
  return targets.flatMap(t => {
    const want = applyRatios([...held, { material_id: t, qty: '' }], rules, btpId, planned).calc.get(t)
    return want != null && want > 0 ? [{ target_id: t, want }] : []
  })
}

/** Phiếu ĐÃ LƯU của một mẻ (trang mẻ, chỉ để xem): số theo tỷ lệ của từng mã + mã nào lệch. Cùng phép tính với form, không đổi số nào. */
export function savedRatio<L extends { material_id: string }>(rows: L[], qtyOf: (r: L) => number | null, rules: RatioRule[], btpId: string, planned: number | null) {
  const lines = rows.map(r => ({ row: r, material_id: r.material_id, qty: vnNumberInput(qtyOf(r)) }))
  const { calc } = applyRatios(lines, rules, btpId, planned)
  return { calc, diffs: ratioDiffs(lines, calc), missing: ratioMissing(lines, rules, btpId, planned) }
}

/**
 * TRANG PHIẾU bấm "Số tỷ lệ" rồi xác nhận là GHI LUÔN (user 28/12 tối: "ok là sửa luôn k mở detail nữa"): tính cả phiếu sẽ gửi đi.
 * `only` = đúng một mã (kể cả mã đích phiếu chưa có ⇒ thêm vào); bỏ trống = mọi mã đang lệch. Mã đang đúng tỷ lệ mà tính từ mã vừa đổi thì đổi theo, như ở form.
 * Mã đã cấp nhiều hơn số theo tỷ lệ thì GIỮ (`kept`): máy chủ không nhận số cần thấp hơn phần đã cấp, gửi đi là hỏng cả lượt.
 */
export function takePlan<L extends { material_id: string }>(rows: L[], qtyOf: (r: L) => number, issuedOf: (r: L) => number, rules: RatioRule[], btpId: string, planned: number | null, only?: string) {
  const old = new Map(rows.map(r => [r.material_id, qtyOf(r)])), issued = new Map(rows.map(r => [r.material_id, issuedOf(r)]))
  const base = markSaved(rows.map((r): RatioLine => ({ material_id: r.material_id, qty: vnNumberInput(qtyOf(r)) })), rules, btpId, planned)
  if (only && !old.has(only)) base.push({ material_id: only, qty: '' })
  const picked = new Set(only ? [only] : ratioDiffs(base, applyRatios(base, rules, btpId, planned).calc).map(d => d.line.material_id))
  const kept = new Map<string, { material_id: string; issued: number; want: number }>()
  for (;;) {
    const { lines, calc } = applyRatios(base.map(l => ({ ...l, follow: !kept.has(l.material_id) && (l.follow || (picked.has(l.material_id))) })), rules, btpId, planned)
    const items = lines.flatMap(l => { const was = old.get(l.material_id), to = numOf(l.qty) ?? was; return to == null ? [] : [{ material_id: l.material_id, qty: was != null && Math.abs(to - was) <= EPS ? was : to }] })
    const changes = items.filter(i => old.get(i.material_id) !== i.qty).map(i => ({ material_id: i.material_id, from: old.get(i.material_id) ?? null, to: i.qty }))
    const low = changes.filter(c => c.to < (issued.get(c.material_id) ?? 0) - EPS)
    if (!low.length) return { items, changes, kept: [...kept.values()].map(k => ({ ...k, want: calc.get(k.material_id) ?? k.want })) }
    for (const c of low) kept.set(c.material_id, { material_id: c.material_id, issued: issued.get(c.material_id) ?? 0, want: c.to })
  }
}

/** Mọi thay đổi so với phiếu đang lưu đều là LẤY SỐ THEO TỶ LỆ (kể cả thêm mã đích còn thiếu) ⇒ form tự điền lý do sửa, QA khỏi gõ.
 *  Bỏ mã, hoặc có một dòng đổi sang số khác ⇒ false, lý do phải tự gõ. */
export function onlyTookRatio(before: RatioLine[], after: RatioLine[], calc: Map<string, number | null>): boolean {
  const old = new Map(before.map(l => [l.material_id, numOf(l.qty)])), now = new Set(after.map(l => l.material_id))
  if (before.some(l => !now.has(l.material_id))) return false
  const changed = after.filter(l => { const a = old.get(l.material_id), b = numOf(l.qty); return a == null || b == null || Math.abs(a - b) > EPS })
  return changed.length > 0 && changed.every(l => { const c = calc.get(l.material_id); return followsRatio(l.qty, c) })
}

/** Mở lại phiếu đã lưu: dòng nào đang bằng số tính ra thì coi là đi theo tỷ lệ, khác thì là số QA tự gõ. Không đổi số nào. */
export function markSaved<L extends RatioLine>(lines: L[], rules: RatioRule[], btpId: string, planned: number | null): L[] {
  const { calc } = applyRatios(lines.map(l => ({ ...l, follow: false })), rules, btpId, planned)
  return lines.map(l => (calc.has(l.material_id) ? { ...l, follow: followsRatio(l.qty, calc.get(l.material_id)) } : l))
}
