// MODULE AUTOMATION › tab Máy quấn (30/12). Máy cắm camera đẩy từng lượt quấn lên qua cổng tích hợp; màn hình đọc lại theo chu kỳ hoặc theo pallet.
// Chỉ GHI NHẬN: không đụng tồn kho, phiếu nhập, sổ đóng gói. Cách đếm: migration 20261230_automation_wrap.sql.
import { randomUUID } from 'crypto'
import { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { vnDayOf, isDay } from '../../utils/dates'
import { parseListParam } from '../../utils/httpQuery'
import { fetchAllByIdChunks } from '../../utils/pagination'
import { hasEntry, qtyFromEntryBase, qtyTotalsByUnit, qtyTotalsText, type MatUnits } from '../../utils/qtyUnits'
import { effCartonsPerPallet } from '../../utils/palletCalc'
import { wrapResultOf, wrapTemsOf, type WrapTem } from '../../utils/wrapTem'
import type { Json } from '../../types/database'

const zMs = z.number().int().min(Date.UTC(2026, 0, 1)).max(Date.UTC(2100, 0, 1))
const zKey = z.string().trim().min(1).max(60)
const zPass = z.object({
  type: z.literal('pass'), id: zKey, start: zMs, end: zMs, spin: z.number().min(0).max(86400_000).default(0),
  codes: z.array(z.object({ text: z.string().trim().min(1).max(200), reads: z.number().int().min(0).max(1e6).default(0) })).max(20),
  main: z.string().max(200).nullish(), again: z.record(z.string(), zMs).nullish(), photos: z.number().int().min(0).max(200).default(0), cut: z.boolean().optional(),
})
const zGap = z.object({ type: z.literal('gap'), id: zKey, start: zMs, end: zMs, why: z.string().max(200).default('') })
export const zWrapIngest = z.object({
  station_code: z.string().trim().min(1).max(20).transform(s => s.toUpperCase()), warehouse_id: z.string().trim().min(1).max(60),
  rows: z.array(z.discriminatedUnion('type', [zPass, zGap]).refine(r => r.end >= r.start, 'Giờ ra trước giờ vào')).max(200),
})

/** POST /api/integration/v1/automation/wrap — máy cắm camera gửi lô lượt quấn. Dòng đã có thì bỏ qua, nên gửi lại vô hại. */
export async function ingestWrapPasses(req: Request, res: Response) {
  const { station_code, warehouse_id, rows } = req.body as z.infer<typeof zWrapIngest>
  const [{ data: wh, error: whErr }, { data: other, error: otErr }] = await Promise.all([
    db.from('Warehouse').select('id').eq('id', warehouse_id).maybeSingle(),
    // Hai trạm trùng mã ở hai kho thì dòng của trạm sau bị coi là "đã có" và mất âm thầm ⇒ chặn ngay (cùng luật trạm cân)
    db.from('automation_wrap_passes').select('id').eq('station_code', station_code).neq('warehouse_id', warehouse_id).limit(1).maybeSingle(),
  ])
  if (whErr ?? otErr) return fail(res, (whErr ?? otErr)!)
  if (!wh) return fail(res, 400, 'VALIDATION_ERROR', `Kho không tồn tại: ${warehouse_id}`)
  if (other) return fail(res, 409, 'STATION_CODE_CONFLICT', `Mã trạm ${station_code} đang dùng cho kho khác — đặt mã riêng cho trạm này`)
  if (!rows.length) return ok(res, { saved: 0, received: 0 })

  const now = new Date().toISOString(), iso = (ms: number) => new Date(ms).toISOString()
  const base = (r: { id: string; start: number; end: number }) => ({ id: randomUUID(), station_code, warehouse_id, source_key: r.id, day: vnDayOf(iso(r.start))!, start_at: iso(r.start), end_at: iso(r.end), updated_at: now })
  const { data, error } = await db.from('automation_wrap_passes').upsert(rows.map(r => r.type === 'gap'
    ? { ...base(r), result: 'gap', codes: [], spin_ms: null, n_photos: null, note: r.why || null }
    : { ...base(r), result: wrapResultOf(r), codes: wrapTemsOf(r) as unknown as Json, spin_ms: Math.round(r.spin), n_photos: r.photos, note: r.cut ? 'Mất hình giữa chừng' : null },
  ), { onConflict: 'station_code,source_key', ignoreDuplicates: true }).select('id')
  if (error) return fail(res, error)
  return ok(res, { saved: data?.length ?? 0, received: rows.length })
}

interface Machine { mc: string; pallets: number; unsure: number; lo: number | null; hi: number | null; missing: number; miss: number[] | null; first_at: string; last_at: string }
interface CycleRow { warehouse_id: string; nsx: string; mat: string; cyc: string; pallets: number; unsure: number; missing: number; first_at: string; last_at: string; machines: Machine[] }
interface PassRow { id: string; warehouse_id: string; codes: WrapTem[] }
interface Report { total: number; rows: (CycleRow | PassRow)[]; cycles: number; pallets: number; missing: number; by_mat: { warehouse_id: string; mat: string; pallets: number }[]; turns: number; none: number; unsure: number; blind_ms: number; facets: unknown }
type Mat = MatUnits & Parameters<typeof effCartonsPerPallet>[0] & { material_code: string; short_name: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null }

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
/** GET /wms/automation/wrap (automation.view) · /wms/automation/wrap/export (automation.export) — cùng dữ liệu, cửa xuất cho trang lớn hơn. */
async function report(req: Request, res: Response, maxLimit: number) {
  const q = req.query, days = ['from', 'to', 'nsx_from', 'nsx_to'].map(k => str(q[k]))
  if (days.some(d => d && !isDay(d))) return fail(res, 400, 'VALIDATION_ERROR', 'Ngày lọc không hợp lệ')
  const view = q.view === 'passes' ? 'passes' : 'cycles', list = (k: string) => parseListParam(q[k])            // null (không gửi) = không lọc · [] = lọc rỗng
  const page = Math.max(1, Number.parseInt(String(q.page ?? 1), 10) || 1), limit = Math.min(maxLimit, Math.max(1, Number.parseInt(String(q.limit ?? 100), 10) || 100))
  const { data, error } = await db.rpc('automation_wrap_report', {
    p_view: view, p_wh_scope: (req.user?.warehouse_scope === 'NATIONAL' ? null : req.user?.warehouse_ids ?? []) as string[], p_warehouse_ids: list('warehouse_ids') as string[],
    p_from: days[0] as string, p_to: days[1] as string, p_nsx_from: days[2] as string, p_nsx_to: days[3] as string,
    p_materials: list('materials') as string[], p_cycles: list('cycles') as string[], p_machines: list('machines') as string[], p_results: list('results') as string[],
    p_search: str(q.search) as string, p_offset: (page - 1) * limit, p_limit: limit,
  })
  if (error) return fail(res, error)
  const r = data as unknown as Report, isPass = view === 'passes'
  const codes = [...new Set([...r.by_mat.map(b => b.mat), ...r.rows.flatMap(x => (isPass ? (x as PassRow).codes.flatMap(c => c.mat ?? []) : (x as CycleRow).mat))])]
  const whIds = [...new Set(r.rows.map(x => x.warehouse_id))]
  const [mats, whs] = await Promise.all([
    fetchAllByIdChunks(codes, c => db.from('Material').select('material_code, short_name, base_unit, entry_unit, units_per_carton, pack_unit, pack_size, cartons_per_pallet, warehouse_pallet_overrides').in('material_code', c).order('id')) as Promise<unknown> as Promise<Mat[]>,
    fetchAllByIdChunks(whIds, c => db.from('Warehouse').select('id, name').in('id', c).order('id')) as Promise<{ id: string; name: string }[]>,
  ])
  const mat = new Map(mats.map(m => [m.material_code, m])), wh = new Map(whs.map(w => [w.id, w.name]))
  // Số hàng = số pallet × quy cách khai ở danh mục (đơn vị gốc). Mã chưa khai quy cách thì để trống, không coi là 0.
  const qtyOf = (code: string, w: string, pallets: number) => { const m = mat.get(code), n = effCartonsPerPallet(m, w); return n > 0 ? pallets * (hasEntry(m) ? qtyFromEntryBase(n, 0, m) : n) : null }
  const lines = r.by_mat.flatMap(b => { const qty = qtyOf(b.mat, b.warehouse_id, b.pallets); return qty === null ? [] : [{ qty, mat: mat.get(b.mat) }] })
  const unitOf = (c: string) => { const m = mat.get(c); return m ? { material_code: m.material_code, short_name: m.short_name, base_unit: m.base_unit, entry_unit: m.entry_unit, units_per_carton: m.units_per_carton, pack_unit: m.pack_unit, pack_size: m.pack_size } : null }
  return ok(res, {
    ...r, by_mat: undefined, page, limit,
    qty_text: qtyTotalsText(qtyTotalsByUnit(lines)), no_spec: r.by_mat.filter(b => b.pallets > 0 && qtyOf(b.mat, b.warehouse_id, 1) === null).map(b => b.mat),
    rows: r.rows.map(x => ({ ...x, warehouse_name: wh.get(x.warehouse_id) ?? null, ...(isPass ? {} : { qty: qtyOf((x as CycleRow).mat, x.warehouse_id, (x as CycleRow).pallets), per_pallet: qtyOf((x as CycleRow).mat, x.warehouse_id, 1) }) })),
    materials: Object.fromEntries(codes.map(c => [c, unitOf(c)])),
  })
}
export const listWrap = (req: Request, res: Response) => report(req, res, 500)
export const exportWrap = (req: Request, res: Response) => report(req, res, 1000)
