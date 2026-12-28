// Phạm vi của người đang đăng nhập có cho sửa mục cài đặt DÙNG CHUNG không (28/12). Dùng: `const sharedOk = useSharedEdit()` rồi
// `can(perms, …) && sharedOk('wms.units')`. Chỉ xét phạm vi, quyền vẫn xét riêng bằng can(). Luật từng mục ở config/settingScopes (`edit`).
import { useCallback } from 'react'
import { useAuthStore } from '@/stores/authStore'
import { isAdmin } from '@/config/permissions'
import { useWarehouses } from '@/api/hooks'
import { coversAllKitchens, scopeAllowsEdit, type ScopeKey } from '@/config/settingScopes'

export function useSharedEdit(): (of: ScopeKey) => boolean {
  const user = useAuthStore(s => s.user)
  const national = isAdmin(user) || user?.warehouse_scope === 'NATIONAL'
  const { data } = useWarehouses(true)
  const ids = user?.warehouse_ids?.length ? user.warehouse_ids : user?.warehouse_id ? [user.warehouse_id] : []
  const kitchens = national || coversAllKitchens((data ?? []) as { id: string; parent_warehouse_id?: string | null }[], ids)
  return useCallback((of: ScopeKey) => scopeAllowsEdit(of, national, kitchens), [national, kitchens])
}
