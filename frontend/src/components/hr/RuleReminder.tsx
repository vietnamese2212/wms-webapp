// Dòng nhắc quy định ở màn làm việc (hr_rules.md B8) — gắn MỘT chỗ trong Shell, chọn theo đường dẫn trang.
// Danh sách màn là khung cố định; quy định nào nhắc ở màn nào, câu nhắc ra sao là cấu hình trong trang Quy định.
import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { BellRing, X } from 'lucide-react'
import { useRuleReminders, useSelfFlags } from '@/api/staffKpi'
import { InfoTip } from '@/components/shared/InfoTip'

export const RULE_SCREENS: { value: string; label: string; path: string }[] = [
  { value: 'inbound', label: 'Nhập kho', path: '/wms/inbound' },
  { value: 'outbound', label: 'Xuất kho', path: '/wms/outbound' },
  { value: 'loosepicking', label: 'Nhặt lẻ', path: '/wms/loosepicking' },
  { value: 'fill', label: 'Fill hàng', path: '/wms/fill' },
  { value: 'directed', label: 'Việc cần làm', path: '/wms/directed' },
  { value: 'stocktake', label: 'Kiểm kho', path: '/wms/stocktake' },
  { value: 'forklift', label: 'Xe nâng', path: '/wms/forklift' },
  { value: 'packing', label: 'Sổ đóng gói', path: '/wms/packing' },
]
const screenOf = (pathname: string) => RULE_SCREENS.find(s => pathname === s.path || pathname.startsWith(`${s.path}/`))?.value ?? ''

export function RuleReminderBar() {
  const { pathname } = useLocation()
  const screen = screenOf(pathname)
  const flags = useSelfFlags()
  const { data = [] } = useRuleReminders(screen, flags.data?.kpi_enabled === true)
  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  if (!screen || !data.length || hidden[screen]) return null
  return (
    <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1 flex items-start gap-2 text-xs text-amber-900">
      <BellRing className="h-3.5 w-3.5 mt-0.5 shrink-0 text-amber-600" />
      <div className="flex-1 min-w-0 flex flex-wrap gap-x-3 gap-y-0.5">
        {data.map(r => <span key={r.id} className="inline-flex items-center gap-1">{r.reminder}<InfoTip tip={`${r.title}: ${r.body}`} /></span>)}
      </div>
      <button type="button" aria-label="Ẩn nhắc" className="h-6 w-6 -my-0.5 inline-flex items-center justify-center rounded hover:bg-amber-100" onClick={() => setHidden(h => ({ ...h, [screen]: true }))}><X className="h-3.5 w-3.5" /></button>
    </div>
  )
}
