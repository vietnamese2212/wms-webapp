// Hai tab của trang Nhập kho (27/12): "Phiếu nhập" (danh sách như cũ) · "Nhập upload" (lô nạp từ Excel). Người không có quyền upload thấy trang như trước.
import { useMemo } from 'react'
import { useAuthStore } from '@/stores/authStore'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { PAGE_TABS } from '@/config/mobileSurface'
import { can, type ModulePermissions } from '@/config/permissions'

export function useInboundTabs() {
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const tab = useWmsFilterStore(s => s.inboundUploads.tab)
  const setF = useWmsFilterStore(s => s.setInboundUploads)
  const canUpload = can(perms, 'inbound', 'upload') || can(perms, 'inbound', 'upload_receive')
  const allowed = useMemo(() => PAGE_TABS['/wms/inbound'].filter(t => t.key !== 'upload' || canUpload), [canUpload])
  const pick = (k: string) => setF({ tab: k === 'upload' ? 'upload' : 'list' })
  const shown = useMobileTabs('/wms/inbound', allowed, tab, pick)
  const node = shown.length < 2 ? null : (
    <div className="flex w-full sm:w-auto rounded-md border border-slate-200 p-0.5 shrink-0" data-testid="inbound-tabs">
      {shown.map(t => (
        <button key={t.key} type="button" onClick={() => pick(t.key)}
          className={`flex-1 sm:flex-none rounded px-2 py-1 text-xs whitespace-nowrap transition-colors ${tab === t.key ? 'bg-sky-100 text-sky-700 font-medium' : 'text-slate-500 hover:text-slate-700'}`}>
          {t.label}
        </button>
      ))}
    </div>
  )
  return { tab: tab === 'upload' && canUpload ? 'upload' as const : 'list' as const, node }
}
