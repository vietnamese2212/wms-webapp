// GIẢ LẬP VAI TRÒ (25/12/2026) — superadmin xem và bấm thử app bằng đúng quyền, kho, loại kho của một chức danh.
// Phiên giả lập là một token THƯỜNG của vai đó (is_superadmin = false) kèm dấu `sim`, nên mọi cửa kiểm quyền chạy y như với người thật.
// `sub` vẫn là tài khoản superadmin: dữ liệu ghi trong lúc giả lập là dữ liệu thật và đứng tên chính người đang thử.
// Chỉ superadmin (cột DB) bật được; không làm thành quyền cấp được, vì ai có nó là mượn được mọi quyền của người khác.
import type { Request } from 'express'
import { z } from 'zod'
import { db } from '../lib/supabase'
import { zText } from '../middlewares/validate'

export interface RoleSim {
  job_title_id:    string
  warehouse_scope: 'NATIONAL' | 'ASSIGNED'
  warehouse_ids:   string[]
  categories:      string[]          // trống = mọi loại kho
  ncc_id:          string | null     // chức danh thuộc phòng ban nhà xe
  plate:           string | null     // chức danh tài xế: xe đang lái (tài khoản tài xế thật lấy biển số làm mã nhân viên)
  scope_label:     string            // chữ trên thanh báo: "Kho Ba Vì · FG01"
}

export const zRoleSim = z.object({
  job_title_id:    zText(1, 80),
  warehouse_scope: z.enum(['NATIONAL', 'ASSIGNED']),
  warehouse_ids:   z.array(zText(1, 80)).max(200).default([]),
  categories:      z.array(zText(1, 80)).max(100).default([]),
  ncc_id:          zText(1, 80).nullish(),
  plate:           zText(1, 30).nullish(),
})

/** Chức danh của NGƯỜI GỌI: đang giả lập thì là chức danh giả lập, không thì đọc hồ sơ (token không mang chức danh).
 *  Mọi luật theo sơ đồ tổ chức (cấp dưới, duyệt nghỉ, sửa skill, quy định của tôi) hỏi qua đây. */
export async function callerJobTitleId(req: Request): Promise<string | null> {
  const u = req.user
  if (!u?.sub) return null
  if (u.sim) return u.sim.job_title_id
  const { data } = await db.from('Employee').select('job_title_id').eq('id', u.sub).maybeSingle()
  return data?.job_title_id ?? null
}

/** Áp vai giả lập lên hồ sơ superadmin trước khi phát phiên. */
export function applyRoleSim<T extends Record<string, unknown>>(emp: T, sim: RoleSim) {
  return {
    ...emp, is_superadmin: false, job_title_id: sim.job_title_id, warehouse_scope: sim.warehouse_scope,
    warehouse_id: sim.warehouse_ids[0] ?? null, allowed_categories: sim.categories, ncc_id: sim.ncc_id,
    ...(sim.plate ? { employee_code: sim.plate } : {}),
  }
}
