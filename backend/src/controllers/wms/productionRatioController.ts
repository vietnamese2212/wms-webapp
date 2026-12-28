// MES — CẶP TỶ LỆ NGUYÊN LIỆU (28/12/2026 — migration 20261228_mes_material_ratio + 20261228b_mes_common_settings).
// "Mã gốc 1000 ⇒ mã đích 900": khai ở Cài đặt MES → Cặp tỷ lệ, form của mẻ "QA nhập số" tự điền số mã đích theo số mã gốc QA gõ.
//   • Một mã gốc ra MỘT HOẶC NHIỀU mã đích; lưu / xóa theo nhóm đó (một dòng DB mỗi mã đích).
//   • Hai tầng CHUNG → KHO: warehouse_id trống = chung mọi kho chế biến (mục dùng chung của Sản xuất), có = khai riêng kho đó.
//   • btp_id trống = áp mọi mã bán thành phẩm; có = riêng mã đó. THẮNG THEO TỪNG MÃ ĐÍCH: kho + riêng mã → kho + mọi mã → chung + riêng mã →
//     chung + mọi mã (hàm DB mes_ratio_loop và frontend/src/utils/mesRatio.ts rulesFor cùng một luật).
//   • Cửa ghi chỉ kiểm phạm vi + loại hàng rồi gọi hàm DB: trùng cặp, vòng tỷ lệ, hai người khai cùng lúc xét trong một giao dịch có khóa.
//   • Phép tính nằm ở form (test backend/tests/unit/mesRatio.test.ts). Mẻ lưu số thật như QA gõ tay ⇒ luật "cấp dư chặn, cấp thiếu chưa nạp
//     bồn" không đổi, sửa cặp tỷ lệ không đụng mẻ đã lập.
// Quyền: đọc = Xem công thức / Khai định mức / QA duyệt phiếu (người lập mẻ); ghi = Khai định mức. Tỷ lệ cũng là công thức nên không đi chung
// GET /production/settings (ai xem MES cũng đọc được cửa đó).
import { Request, Response } from 'express'
import { db } from '../../lib/supabase'
import { z, zText } from '../../middlewares/validate'
import { ok, fail, failAny } from '../../utils/response'
import { resolveActorName } from '../../utils/actor'
import { categoryAllowed, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { baseAllowsDecimal } from '../../utils/qtyUnits'
import { canEditKitchenShared, SHARED_KITCHENS_MSG } from '../../middlewares/sharedSetting'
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
/** Được GHI bản này: bản của kho xét phạm vi kho; bản chung (wh trống) chỉ Toàn quốc hoặc người giữ đủ kho chế biến. Đã trả lỗi thì false. */
async function writeOk(req: Request, res: Response, wh: string | null): Promise<boolean> {
  if (wh) return whOk(req, res, wh)
  if (!(await canEditKitchenShared(req))) { fail(res, 403, 'SCOPE_LIMITED', SHARED_KITCHENS_MSG); return false }
  return true
}

/** Sửa / xóa: mã bán thành phẩm của các dòng RIÊNG đang có phải thuộc loại hàng được giao, cùng luật với cửa đọc. Đã trả lỗi thì false. */
async function rowsOk(req: Request, res: Response, ids: string[]): Promise<boolean> {
  const { data, error } = await db.from('production_material_ratio').select('btp:Material!production_material_ratio_btp_id_fkey(category)').in('id', ids).limit(MAX_TARGETS)
  if (error) { fail(res, error); return false }
  if ((data ?? []).some(r => r.btp && !categoryAllowed(req, (r.btp as unknown as { category: string | null }).category))) { fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG); return false }
  return true
}

// GET /wms/production/material-ratios — bản chung · ?warehouse_id= bản chung + phần kho đó khai riêng (mỗi bản ≤ 500 dòng, hàm DB chặn)
export const zRatioListQuery = z.object({ warehouse_id: zText(1, 64).optional() })
export async function listRatios(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as unknown as z.infer<typeof zRatioListQuery>
    if (warehouse_id && !(await whOk(req, res, warehouse_id))) return res
    const read = () => db.from('production_material_ratio').select(COLS).limit(500)
    const [shared, own] = await Promise.all([read().is('warehouse_id', null), warehouse_id ? read().eq('warehouse_id', warehouse_id) : null])
    const error = shared.error ?? own?.error
    if (error) return fail(res, error)
    const data = [...(shared.data ?? []), ...(own?.data ?? [])]
    const rows = data.map(r => {
      const btp = r.btp as unknown as Mat | null, source = r.source as unknown as Mat | null, target = r.target as unknown as Mat | null
      return { id: r.id, warehouse_id: r.warehouse_id, btp_id: r.btp_id, source_id: r.source_id, target_id: r.target_id, source_qty: Number(r.source_qty), target_qty: Number(r.target_qty),
        updated_by_name: r.updated_by_name, updated_at: r.updated_at, btp: matView(btp), source: matView(source), target: matView(target),
        /** mã đích đếm theo hộp / chai… ⇒ số tính ra làm tròn về số nguyên (cùng luật qtyIntegerError lúc lưu mẻ) */
        target_whole: !baseAllowsDecimal(target), cat: btp?.category ?? null }
    }).filter(r => !r.btp_id || categoryAllowed(req, r.cat))
    const code = (m: { material_code: string } | null) => m?.material_code ?? ''
    rows.sort((a, b) => Number(!!a.btp_id) - Number(!!b.btp_id) || code(a.btp).localeCompare(code(b.btp)) || code(a.source).localeCompare(code(b.source)) || code(a.target).localeCompare(code(b.target)))
    return ok(res, rows.map(({ cat: _cat, ...r }) => r))
  } catch (e) { return failAny(res, e) }
}

const MAX_TARGETS = 30
const zQty = z.number().positive('Số phải lớn hơn 0').max(10_000_000, 'Số tối đa 10.000.000')
const zIds = z.array(zText(1, 64)).min(1).max(MAX_TARGETS)
/** Một nhóm: mã gốc + số ⇒ các mã đích + số. warehouse_id trống = bản chung. */
export const zRatioSave = z.object({ warehouse_id: zText(1, 64).nullable().optional(), btp_id: zText(1, 64).nullable().optional(), source_id: zText(1, 64), source_qty: zQty,
  targets: z.array(z.object({ target_id: zText(1, 64), target_qty: zQty })).min(1, 'Chưa có mã đích nào').max(MAX_TARGETS, `Một mã gốc khai tối đa ${MAX_TARGETS} mã đích`) })
/** Sửa: kèm id các dòng của nhóm lúc mở form — người khác thêm / bớt mã đích trong lúc đó thì hàm DB trả 409 */
export const zRatioPut = zRatioSave.extend({ ids: zIds })
async function saveRatio(req: Request, res: Response, ids: string[]) {
  try {
    const b = req.body as z.infer<typeof zRatioSave>, wh = b.warehouse_id ?? null
    if (!(await writeOk(req, res, wh))) return res
    if (ids.length && !(await rowsOk(req, res, ids))) return res
    if (b.btp_id) {
      const { data: m, error } = await db.from('Material').select('id, category').eq('id', b.btp_id).maybeSingle()
      if (error) return fail(res, error)
      if (m && !categoryAllowed(req, m.category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    }
    const { data, error } = await db.rpc('mes_material_ratio_group_save', { p: { ids, warehouse_id: wh, btp_id: b.btp_id ?? null, source_id: b.source_id, source_qty: b.source_qty,
      targets: b.targets, actor_name: resolveActorName(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data, ids.length ? 200 : 201)
  } catch (e) { return failAny(res, e) }
}
// POST (nhóm mới) · PUT (sửa nhóm) /wms/production/material-ratios
export const createRatio = (req: Request, res: Response) => saveRatio(req, res, [])
export const putRatio = (req: Request, res: Response) => saveRatio(req, res, (req.body as z.infer<typeof zRatioPut>).ids)

// DELETE /wms/production/material-ratios/:id?warehouse_id= — xóa cả nhóm mà dòng đó thuộc về
export const zRatioParams = z.object({ id: zText(1, 64) })
export async function deleteRatio(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as unknown as z.infer<typeof zRatioListQuery>, wh = warehouse_id ?? null
    if (!(await writeOk(req, res, wh)) || !(await rowsOk(req, res, [req.params.id]))) return res
    const { data, error } = await db.rpc('mes_material_ratio_group_delete', { p: { id: req.params.id, warehouse_id: wh } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
