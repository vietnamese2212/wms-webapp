// MES — CẶP TỶ LỆ NGUYÊN LIỆU (28/12/2026 — migration 20261228_mes_material_ratio).
// "Mã gốc 1000 ⇒ mã đích 900": khai ở Cài đặt MES → Cặp tỷ lệ, form của mẻ "QA nhập số" tự điền số mã đích theo số mã gốc QA gõ.
//   • btp_id trống = áp mọi mã bán thành phẩm của kho; có = riêng mã đó, RIÊNG THẮNG THEO MÃ ĐÍCH.
//   • Cửa ghi chỉ kiểm phạm vi + loại hàng rồi gọi hàm DB: trùng cặp, vòng tỷ lệ, hai người khai cùng lúc xét trong một giao dịch có khóa.
//   • Phép tính nằm ở form (frontend/src/utils/mesRatio.ts, test backend/tests/unit/mesRatio.test.ts). Mẻ lưu số thật như QA gõ tay ⇒ luật
//     "cấp dư chặn, cấp thiếu chưa nạp bồn" không đổi, sửa cặp tỷ lệ không đụng mẻ đã lập.
// Quyền: đọc = Xem công thức / Khai định mức / QA duyệt phiếu (người lập mẻ); ghi = Khai định mức. Tỷ lệ cũng là công thức nên không đi chung
// GET /production/settings (ai xem MES cũng đọc được cửa đó).
import { Request, Response } from 'express'
import { db } from '../../lib/supabase'
import { z, zText } from '../../middlewares/validate'
import { ok, fail, failAny } from '../../utils/response'
import { resolveActorName } from '../../utils/actor'
import { categoryAllowed, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { baseAllowsDecimal } from '../../utils/qtyUnits'
import { inScope, productionWhError, mesFail, SCOPE_MSG } from './productionController'

const MAT = 'id, material_code, short_name, base_unit, entry_unit, units_per_carton, category'
const COLS = `id, warehouse_id, btp_id, source_id, target_id, source_qty, target_qty, updated_by_name, updated_at,
  btp:Material!production_material_ratio_btp_id_fkey(${MAT}), source:Material!production_material_ratio_source_id_fkey(${MAT}), target:Material!production_material_ratio_target_id_fkey(${MAT})`
type Mat = { id: string; material_code: string; short_name: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null; category: string | null }
const matView = (m: Mat | null) => (m ? { id: m.id, material_code: m.material_code, short_name: m.short_name, base_unit: m.base_unit } : null)

/** Kho hợp lệ + trong phạm vi; đã trả lỗi thì false */
async function whOk(req: Request, res: Response, wh: string): Promise<boolean> {
  if (!(await inScope(req, wh))) { fail(res, 403, 'FORBIDDEN', SCOPE_MSG); return false }
  const e = await productionWhError(wh)
  if (e) { fail(res, 422, 'NOT_PRODUCTION_WAREHOUSE', e); return false }
  return true
}

/** Sửa / xóa: dòng RIÊNG đang có phải thuộc loại hàng được giao, cùng luật với cửa đọc. Dòng không còn thì để hàm DB trả 404. Đã trả lỗi thì false. */
async function rowOk(req: Request, res: Response, id: string, wh: string): Promise<boolean> {
  const { data, error } = await db.from('production_material_ratio').select('btp_id, btp:Material!production_material_ratio_btp_id_fkey(category)').eq('id', id).eq('warehouse_id', wh).maybeSingle()
  if (error) { fail(res, error); return false }
  if (data?.btp_id && !categoryAllowed(req, (data.btp as unknown as { category: string | null } | null)?.category)) { fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG); return false }
  return true
}

// GET /wms/production/material-ratios?warehouse_id= — mọi cặp của kho (≤ 500, hàm DB chặn) · chung trước, rồi theo mã đích
export const zRatioListQuery = z.object({ warehouse_id: zText(1, 64) })
export async function listRatios(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as unknown as z.infer<typeof zRatioListQuery>
    if (!(await whOk(req, res, warehouse_id))) return res
    const { data, error } = await db.from('production_material_ratio').select(COLS).eq('warehouse_id', warehouse_id).limit(500)   // hàm DB không cho kho nào quá 500 cặp
    if (error) return fail(res, error)
    const rows = (data ?? []).map(r => {
      const btp = r.btp as unknown as Mat | null, source = r.source as unknown as Mat | null, target = r.target as unknown as Mat | null
      return { id: r.id, btp_id: r.btp_id, source_id: r.source_id, target_id: r.target_id, source_qty: Number(r.source_qty), target_qty: Number(r.target_qty),
        updated_by_name: r.updated_by_name, updated_at: r.updated_at, btp: matView(btp), source: matView(source), target: matView(target),
        /** mã đích đếm theo hộp / chai… ⇒ số tính ra làm tròn về số nguyên (cùng luật qtyIntegerError lúc lưu mẻ) */
        target_whole: !baseAllowsDecimal(target), cat: btp?.category ?? null }
    }).filter(r => !r.btp_id || categoryAllowed(req, r.cat))
    const code = (m: { material_code: string } | null) => m?.material_code ?? ''
    rows.sort((a, b) => Number(!!a.btp_id) - Number(!!b.btp_id) || code(a.btp).localeCompare(code(b.btp)) || code(a.target).localeCompare(code(b.target)) || code(a.source).localeCompare(code(b.source)))
    return ok(res, rows.map(({ cat: _cat, ...r }) => r))
  } catch (e) { return failAny(res, e) }
}

const zQty = z.number().positive('Số phải lớn hơn 0').max(10_000_000, 'Số tối đa 10.000.000')
export const zRatioSave = z.object({ warehouse_id: zText(1, 64), btp_id: zText(1, 64).nullable().optional(), source_id: zText(1, 64), target_id: zText(1, 64), source_qty: zQty, target_qty: zQty })
export const zRatioParams = z.object({ id: zText(1, 64) })
async function saveRatio(req: Request, res: Response, id: string | null) {
  try {
    const b = req.body as z.infer<typeof zRatioSave>
    if (!(await whOk(req, res, b.warehouse_id))) return res
    if (id && !(await rowOk(req, res, id, b.warehouse_id))) return res
    if (b.btp_id) {
      const { data: m, error } = await db.from('Material').select('id, category').eq('id', b.btp_id).maybeSingle()
      if (error) return fail(res, error)
      if (m && !categoryAllowed(req, m.category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    }
    const { data, error } = await db.rpc('mes_material_ratio_save', { p: { id, warehouse_id: b.warehouse_id, btp_id: b.btp_id ?? null, source_id: b.source_id, target_id: b.target_id,
      source_qty: b.source_qty, target_qty: b.target_qty, actor_name: resolveActorName(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data, id ? 200 : 201)
  } catch (e) { return failAny(res, e) }
}
// POST /wms/production/material-ratios · PUT /wms/production/material-ratios/:id
export const createRatio = (req: Request, res: Response) => saveRatio(req, res, null)
export const putRatio = (req: Request, res: Response) => saveRatio(req, res, req.params.id)

// DELETE /wms/production/material-ratios/:id?warehouse_id=
export async function deleteRatio(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as unknown as z.infer<typeof zRatioListQuery>
    if (!(await whOk(req, res, warehouse_id))) return res
    if (!(await rowOk(req, res, req.params.id, warehouse_id))) return res
    const { data, error } = await db.rpc('mes_material_ratio_delete', { p_id: req.params.id, p_wh: warehouse_id })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
