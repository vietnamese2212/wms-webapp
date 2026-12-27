// QUYỀN XEM CÔNG THỨC của MES (27/11 → 27/12): số lượng trong công thức, định mức, thực cấp theo từng mẻ. Máy chủ chặn bằng cùng hai quyền
// (routes/wms.ts SEE_FORMULA) — đây chỉ để không bày ra thứ bấm vào sẽ bị từ chối.
import { can, type ModulePermissions } from '@/config/permissions'

export const canSeeFormula = (perms: ModulePermissions | null | undefined) =>
  can(perms ?? null, 'production', 'view_recipe') || can(perms ?? null, 'production', 'manage_recipe')
