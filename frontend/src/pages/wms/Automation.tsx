// AUTOMATION (30/12) — nơi xem kết quả của các máy dùng camera, mỗi máy một tab. Thêm máy: thêm tab ở PAGE_TABS + một nhánh dưới đây.
import { useState } from 'react'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { PAGE_TABS } from '@/config/mobileSurface'
import AutomationFork from './AutomationFork'
import AutomationWrap from './AutomationWrap'

export default function Automation() {
  const [tab, setTab] = useState('wrap')
  const shown = useMobileTabs('/wms/automation', PAGE_TABS['/wms/automation'], tab, setTab)
  const tabs = (
    <div className="flex rounded-md border border-slate-200 p-0.5 shrink-0" data-testid="automation-tabs">
      {shown.map(t => (
        <button key={t.key} type="button" onClick={() => setTab(t.key)}
          className={`rounded px-2 py-1 text-xs whitespace-nowrap transition-colors ${tab === t.key ? 'bg-sky-100 text-sky-700 font-medium' : 'text-slate-500 hover:text-slate-700'}`}>
          {t.label}
        </button>
      ))}
    </div>
  )
  return tab === 'fork' ? <AutomationFork tabs={tabs} /> : <AutomationWrap tabs={tabs} />
}
