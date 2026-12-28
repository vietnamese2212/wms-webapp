// Nối bảng "nguyên liệu + số lượng" (MatLinesEditor) với CẶP TỶ LỆ (28/12) — một chỗ cho ba nơi QA gõ số: lập mẻ BTP, mẻ dịch mở kèm, và
// "Sửa số lượng NVL" của mẻ đã lập. Phép tính ở utils/mesRatio (hàm thuần, có test); hook này chỉ giữ cờ "đã sửa tay" khi QA gõ ô đích.
// Số tính ra KHÔNG ghi ngược vào state: `lines` là bản đã tính, dùng nó để hiện VÀ để gửi.
import { useMemo } from 'react'
import type { RatioRow } from '@/api/productionHooks'
import { applyRatios, isManualQty, ratioMissing } from '@/utils/mesRatio'
import type { MatLine } from './MatLinesEditor'
import { missingNotes } from './RatioNotice'

export function useRatioLines(raw: MatLine[], setRaw: (l: MatLine[]) => void, rules: RatioRow[], btpId: string, planned: number | null) {
  const { lines, calc } = useMemo(() => applyRatios(raw, rules, btpId, planned), [raw, rules, btpId, planned])
  /** mã đích của cặp mà phiếu chưa có — form nhắc kèm nút Thêm */
  const missing = useMemo(() => missingNotes(ratioMissing(lines, rules, btpId, planned), rules), [lines, rules, btpId, planned])
  const onChange = (next: MatLine[]) => setRaw(next.map(n => {
    const p = lines.find(x => x.material_id === n.material_id)
    return p && p.qty !== n.qty ? { ...n, manual: isManualQty(n.qty, calc.get(n.material_id)) } : n
  }))
  return { lines, calc, missing, onChange }
}
