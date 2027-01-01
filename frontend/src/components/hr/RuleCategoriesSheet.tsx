// Loại quy định + tỷ lệ câu trong một buổi ôn (23/12/2026). Không xoá loại (quy định cũ còn gắn), chỉ tắt.
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FormSheet } from '@/components/shared/FormSheet'
import { InfoTip } from '@/components/shared/InfoTip'
import { ScopeLead } from '@/components/shared/ScopeBadge'
import { useSharedEdit } from '@/hooks/useSharedEdit'
import { apiErrorMessage } from '@/utils/apiError'
import { useRuleMutations, type RuleCategory } from '@/api/staffKpi'

type Row = { id?: string; name: string; weight: string; min: string; is_active: boolean }
export function RuleCategoriesSheet({ categories, onClose }: { categories: RuleCategory[]; onClose: () => void }) {
  const { saveCategories } = useRuleMutations()
  const canEdit = useSharedEdit()('hr.ruleCategories')   // loại quy định áp cho mọi kho ⇒ phạm vi Toàn quốc mới sửa (28/12)
  const [rows, setRows] = useState<Row[]>(categories.map(c => ({ id: c.id, name: c.name, weight: String(c.weight), min: String(c.daily_min ?? 0), is_active: c.is_active })))
  const [err, setErr] = useState<string | null>(null)
  const up = (i: number, p: Partial<Row>) => setRows(s => s.map((r, k) => k === i ? { ...r, ...p } : r))
  const ok = rows.every(r => r.name.trim() && /^\d{1,2}$|^100$/.test(r.weight.trim()) && /^1?\d$|^20$/.test(r.min.trim()))
  const sum = rows.filter(r => r.is_active).reduce((a, r) => a + (Number(r.weight) || 0), 0)
  async function save() {
    setErr(null)
    try { await saveCategories.mutateAsync(rows.map(r => ({ ...(r.id ? { id: r.id } : {}), name: r.name.trim(), weight: Number(r.weight), daily_min: Number(r.min), is_active: r.is_active }))); onClose() }
    catch (e) { setErr(apiErrorMessage(e)) }
  }
  return (
    <FormSheet open onClose={onClose} size="sm" title="Loại quy định"
      footer={<><Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>{canEdit ? 'Hủy' : 'Đóng'}</Button>{canEdit && <Button className="h-11 sm:h-9 flex-1" disabled={!ok || saveCategories.isPending} onClick={save}>{saveCategories.isPending ? 'Đang lưu…' : 'Lưu'}</Button>}</>}>
      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 mb-2">{err}</div>}
      <div className="mb-2 flex"><ScopeLead of="hr.ruleCategories" /></div>
      <div className="grid grid-cols-[1fr_58px_64px_28px] sm:grid-cols-[1fr_60px_36px_72px_36px] gap-x-2 gap-y-1.5 items-center">
        <span className="text-xs text-slate-600">Tên loại</span>
        <span className="text-xs text-slate-600 flex items-center gap-1">Tỷ lệ<InfoTip tip="Tỷ lệ câu trong một buổi ôn. Ví dụ 2 : 2 : 1 với 5 câu là 2 câu, 2 câu, 1 câu. Số 0 là không giữ chỗ riêng." /></span><span className="hidden sm:block" /><span className="text-xs text-slate-600 flex items-center gap-1">Ít nhất<InfoTip tip="Số câu ít nhất của loại này trong mỗi buổi ôn, kể cả khi chưa tới hạn ôn lại. Ví dụ 2 là ngày nào cũng có 2 câu. Số 0 là chỉ chia theo tỷ lệ. Người không thuộc đối tượng của loại này thì không bị hỏi." /></span><span className="text-xs text-slate-600">Dùng</span>
        {rows.map((r, i) => [
          <Input key={`n${i}`} aria-label={`Tên loại ${i + 1}`} className="h-11 sm:h-9 min-w-0" disabled={!canEdit} value={r.name} maxLength={60} onChange={e => up(i, { name: e.target.value })} />,
          <Input key={`w${i}`} aria-label={`Tỷ lệ ${i + 1}`} inputMode="numeric" className="h-11 sm:h-9 text-right" disabled={!canEdit} value={r.weight} onChange={e => up(i, { weight: e.target.value })} />,
          <span key={`p${i}`} className="hidden sm:block text-xs text-slate-500 tabular-nums">{r.is_active && sum ? `${Math.round((Number(r.weight) || 0) / sum * 100)}%` : ''}</span>,
          <Input key={`m${i}`} aria-label={`Ít nhất mỗi buổi ${i + 1}`} inputMode="numeric" className="h-11 sm:h-9 text-right" disabled={!canEdit} value={r.min} onChange={e => up(i, { min: e.target.value })} />,
          <input key={`a${i}`} type="checkbox" aria-label={`Dùng loại ${i + 1}`} className="h-5 w-5" disabled={!canEdit} checked={r.is_active} onChange={e => up(i, { is_active: e.target.checked })} />,
        ])}
      </div>
      {canEdit && rows.length < 30 && <Button type="button" variant="outline" className="h-11 sm:h-9 mt-3" onClick={() => setRows(s => [...s, { name: '', weight: '1', min: '0', is_active: true }])}><Plus className="h-4 w-4 mr-1" />Thêm loại</Button>}
    </FormSheet>
  )
}
