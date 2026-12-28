// Nối bảng "nguyên liệu + số lượng" (MatLinesEditor) với CẶP TỶ LỆ (28/12) — một chỗ cho ba nơi QA gõ số: lập mẻ BTP, mẻ dịch mở kèm, và
// "Sửa số lượng NVL" của mẻ đã lập. Phép tính ở utils/mesRatio (hàm thuần, có test); hook này chỉ giữ cờ "đã sửa tay" khi QA gõ ô đích.
// Số tính ra KHÔNG ghi ngược vào state: `lines` là bản đã tính, dùng nó để hiện VÀ để gửi.
import { useMemo } from 'react'
import { applyRatios, isManualQty, type RatioRule } from '@/utils/mesRatio'
import type { MatLine } from './MatLinesEditor'

export function useRatioLines(raw: MatLine[], setRaw: (l: MatLine[]) => void, rules: RatioRule[], btpId: string, planned: number | null) {
  const { lines, calc } = useMemo(() => applyRatios(raw, rules, btpId, planned), [raw, rules, btpId, planned])
  const onChange = (next: MatLine[]) => setRaw(next.map(n => {
    const p = lines.find(x => x.material_id === n.material_id)
    return p && p.qty !== n.qty ? { ...n, manual: isManualQty(n.qty, calc.get(n.material_id)) } : n
  }))
  return { lines, calc, onChange }
}
