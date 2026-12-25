// GIẢ LẬP VAI TRÒ (25/12/2026) — superadmin dùng app bằng đúng quyền, kho, loại kho của một chức danh để thử. Luật ở backend/src/services/roleSim.ts.
// Đang giả lập thì `is_superadmin` = false ở cả token lẫn hồ sơ, nên menu, nút và máy chủ cư xử y như với người thật; thanh vàng là chỗ duy nhất để đổi vai và thoát.
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { useQuery } from '@tanstack/react-query'
import type { AxiosError } from 'axios'
import { UserCog } from 'lucide-react'
import { apiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { WarehouseMultiSelect } from '@/components/shared/WarehouseMultiSelect'
import { InfoTip } from '@/components/shared/InfoTip'
import { useAuthStore } from '@/stores/authStore'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import type { RoleSim } from '@/types'

interface Options {
  job_titles: { id: string; name: string; is_driver: boolean; department: string | null; is_carrier: boolean }[]
  warehouses: { id: string; code: string; name: string }[]
  categories: { value: string; label: string }[]
  carriers:   { id: string; name: string }[]
}
export const useRoleSimDialog = create<{ open: boolean; setOpen: (open: boolean) => void }>()(set => ({ open: false, setOpen: open => set({ open }) }))

const errText = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Chưa thực hiện được. Kiểm tra mạng rồi thử lại.'
const simKey = (s?: RoleSim | null) => (s ? JSON.stringify([s.job_title_id, s.scope_label, s.warehouse_ids]) : '')

function RoleSimForm({ onClose }: { onClose: () => void }) {
  const cur = useAuthStore(s => s.user?.role_sim)
  const { data, error, isLoading } = useQuery({
    queryKey: ['role-sim-options'], staleTime: 60_000,
    queryFn: () => apiClient.get('/auth/role-sim/options').then(r => r.data.data as Options),
  })
  const [jt, setJt] = useState(cur?.job_title_id ?? '')
  const [scope, setScope] = useState<'NATIONAL' | 'ASSIGNED'>(cur?.warehouse_scope ?? 'ASSIGNED')
  const [whs, setWhs] = useState<string[]>(() => cur?.warehouse_ids ?? [useGlobalScopeStore.getState().warehouseId].filter(Boolean))
  const [cats, setCats] = useState<string[]>(cur?.categories ?? [])
  const [ncc, setNcc] = useState(cur?.ncc_id ?? '')
  const [plate, setPlate] = useState(cur?.plate ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const title = data?.job_titles.find(j => j.id === jt)
  const carrier = title?.is_carrier === true
  const national = !carrier && scope === 'NATIONAL'
  const missing = !title ? 'Chọn chức danh' : carrier && !ncc ? 'Chọn công ty vận tải' : !carrier && !national && !whs.length ? 'Chọn ít nhất 1 kho' : ''

  async function submit() {
    setBusy(true); setErr('')
    try {
      const r = await apiClient.post('/auth/role-sim', {
        job_title_id: jt, warehouse_scope: carrier ? 'ASSIGNED' : scope, warehouse_ids: national ? [] : whs, categories: national ? [] : cats,
        ncc_id: carrier ? ncc : null, plate: title?.is_driver && plate.trim() ? plate.trim() : null,
      })
      await useAuthStore.getState().switchRole(r.data.data)
    } catch (e) { setErr(errText(e)); setBusy(false) }
  }

  return (
    <FormSheet open onClose={onClose} title="Giả lập vai trò" data-testid="role-sim-form"
      footer={<>
        <Button variant="outline" className="h-11 sm:h-9" disabled={busy} onClick={onClose}>Hủy</Button>
        <Button className="h-11 sm:h-9" disabled={busy || !!missing} title={missing || undefined} onClick={() => void submit()}>{busy ? 'Đang chuyển…' : 'Bắt đầu'}</Button>
      </>}>
      <div className="space-y-4">
        {(err || error) && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{err || errText(error)}</div>}
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">Thao tác khi giả lập ghi dữ liệu thật, đứng tên bạn.</p>
        <div className="space-y-1">
          <Label className="text-xs">Chức danh <span className="text-red-500">*</span></Label>
          <SingleSelect value={jt} onChange={setJt} disabled={isLoading} placeholder={isLoading ? 'Đang tải…' : 'Chọn chức danh'} searchPlaceholder="Tìm chức danh…"
            options={(data?.job_titles ?? []).map(j => ({ value: j.id, label: j.name, sub: j.department ?? undefined }))} />
        </div>
        {carrier && (
          <div className="space-y-1">
            <Label className="text-xs">Công ty vận tải <span className="text-red-500">*</span></Label>
            <SingleSelect value={ncc} onChange={setNcc} placeholder="Chọn công ty" searchPlaceholder="Tìm công ty…" options={(data?.carriers ?? []).map(c => ({ value: c.id, label: c.name }))} />
          </div>
        )}
        {title?.is_driver && (
          <div className="space-y-1">
            <Label className="text-xs" htmlFor="role-sim-plate">Biển số xe đang lái</Label>
            <Input id="role-sim-plate" value={plate} onChange={e => setPlate(e.target.value)} placeholder="29C12345" className="h-11 sm:h-9" />
          </div>
        )}
        {!carrier && (
          <div className="space-y-1">
            <Label className="text-xs">Phạm vi kho</Label>
            <div className="flex rounded-lg border overflow-hidden" role="group" aria-label="Phạm vi kho">
              {([['ASSIGNED', 'Kho được giao'], ['NATIONAL', 'Toàn quốc']] as const).map(([v, l]) => (
                <button key={v} type="button" aria-pressed={scope === v} onClick={() => setScope(v)}
                  className={`flex-1 h-11 sm:h-9 text-xs font-medium ${scope === v ? 'bg-primary text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{l}</button>
              ))}
            </div>
          </div>
        )}
        {!national && (
          <div className="space-y-1">
            <Label className="text-xs">Kho {!carrier && <span className="text-red-500">*</span>}</Label>
            <WarehouseMultiSelect warehouses={data?.warehouses ?? []} selected={whs} onChange={setWhs} />
          </div>
        )}
        {!national && (
          <div className="space-y-1">
            <Label className="text-xs">Loại kho</Label>
            <WarehouseMultiSelect warehouses={(data?.categories ?? []).map(c => ({ id: c.value, code: c.value, name: c.label }))} selected={cats} onChange={setCats}
              placeholder="Tất cả loại kho" unitLabel="loại kho" searchPlaceholder="Tìm loại kho…" />
          </div>
        )}
      </div>
    </FormSheet>
  )
}

/** Thanh báo dưới Header + form chọn vai. Đặt một lần trong Shell. */
export function RoleSimBar() {
  const user = useAuthStore(s => s.user)
  const { open, setOpen } = useRoleSimDialog()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const sim = user?.role_sim

  // Phiên dùng chung mọi tab cùng trình duyệt: tab khác vừa đổi / thoát vai thì tab này tải lại, không để màn của vai cũ gọi bằng quyền mới
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== 'wms-auth' || !e.newValue) return
      try {
        const next = (JSON.parse(e.newValue) as { state?: { user?: { id?: string; role_sim?: RoleSim | null } | null } }).state?.user
        const now = useAuthStore.getState().user
        if (next?.id && next.id === now?.id && simKey(next.role_sim) !== simKey(now?.role_sim)) window.location.reload()
      } catch { /* nội dung lạ: bỏ qua */ }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  async function stop() {
    setBusy(true); setErr('')
    try { await useAuthStore.getState().switchRole((await apiClient.post('/auth/role-sim/stop', {})).data.data) }
    catch (e) { setErr(errText(e)); setBusy(false) }
  }
  return (
    <>
      {sim && (
        <div data-testid="role-sim-bar" className="shrink-0 border-b border-amber-300 bg-amber-100 text-amber-900">
          <div className="flex items-center gap-2 px-3 py-1">
            <UserCog className="h-4 w-4 shrink-0" />
            <p className="min-w-0 flex-1 truncate text-xs" title={`${user?.job_title_name} · ${sim.scope_label}`}>
              <span className="hidden sm:inline">Đang giả lập: </span><b>{user?.job_title_name}</b> · {sim.scope_label}
            </p>
            <InfoTip tip="Bạn đang thấy app đúng như chức danh này. Dữ liệu ghi lúc này là thật và đứng tên bạn. Phần cá nhân (chấm công, điểm KPI, việc giao đích danh) vẫn là của tài khoản bạn." />
            <button type="button" disabled={busy} onClick={() => setOpen(true)} className="h-9 sm:h-7 shrink-0 rounded-md border border-amber-400 bg-white px-2.5 text-xs font-medium hover:bg-amber-50 disabled:opacity-60">Đổi vai</button>
            <button type="button" disabled={busy} onClick={() => void stop()} className="h-9 sm:h-7 shrink-0 rounded-md bg-amber-700 px-2.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-60">{busy ? 'Đang thoát…' : 'Thoát'}</button>
          </div>
          {err && <p className="px-3 pb-1 text-xs text-red-700">{err}</p>}
        </div>
      )}
      {open && <RoleSimForm onClose={() => setOpen(false)} />}
    </>
  )
}
