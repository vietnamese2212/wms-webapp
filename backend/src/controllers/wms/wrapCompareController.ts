// ĐỐI CHIẾU MÁY QUẤN ↔ SỔ ĐÓNG GÓI ↔ NHẬP KHO (29/12). Sổ máy quấn nằm trên máy cắm camera, KHÔNG lên database: màn hình gửi các mã máy đã đọc,
// ở đây chỉ ĐỌC hai sổ rồi trả lại, không ghi gì. Cách kết luận từng mã: frontend/src/utils/wrapCompare.ts.
import { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../../utils/pagination'
import { normalizeQR } from '../../utils/qrParser'
import { utcMs } from '../../utils/dates'

const MAX_SPAN = 2 * 86400_000
export const zWrapCompare = z.object({
  codes: z.array(z.string().min(1).max(200)).max(3000),
  warehouse_id: z.string().max(60).optional(),
  from: z.string().datetime(), to: z.string().datetime(),
}).refine(b => utcMs(b.to) > utcMs(b.from) && utcMs(b.to) - utcMs(b.from) <= MAX_SPAN, { message: 'Khoảng ngày đối chiếu tối đa 2 ngày' })

interface Hit { code: string; packing_at: string | null; packing_open: boolean; inbound_at: string | null }
interface PackRow { pallet_code: string; open_scan_at: string; status: string }
interface EntryRow { pallet_code: string; created_at: string }

/**
 * POST /wms/wrap-compare { codes, warehouse_id?, from, to }
 * Trả mỗi mã một dòng: giờ ghi sổ đóng gói, giờ nhập kho lần đầu. Gồm các mã gửi lên (tìm mọi ngày) và, khi có kho,
 * các pallet sản xuất mà hai sổ ghi trong khoảng [from, to) — để biết pallet nào sổ có mà máy quấn không thấy.
 */
export async function wrapCompare(req: Request, res: Response) {
  const { warehouse_id: wh, from, to, ...body } = req.body as z.infer<typeof zWrapCompare>
  const codes = [...new Set(body.codes.map(normalizeQR))].filter(Boolean)
  const scope = req.user?.warehouse_scope === 'NATIONAL' ? null : req.user?.warehouse_ids ?? []
  if (wh && scope && !scope.includes(wh)) return fail(res, 403, 'FORBIDDEN', 'Kho này ngoài phạm vi được giao')

  const packing = () => { const q = db.from('packing_logs').select('pallet_code, open_scan_at, status').neq('status', 'CANCELLED').order('id'); return scope ? q.or(`warehouse_id.is.null,warehouse_id.in.(${scope.map(s => `"${s}"`).join(',')})`) : q }
  const entries = () => { const q = db.from('InventoryEntry').select('pallet_code, created_at').order('id'); return scope ? q.in('warehouse_id', scope.slice(0, 300)) : q }
  // Chiều "sổ có mà máy không thấy": chỉ hàng sản xuất (FACTORY). Hàng NCC, chuyển kho, tồn nạp tay không qua máy quấn.
  const made = () => { const q = db.from('InventoryEntry').select('pallet_code, created_at, order:ProductionImport!inner(source_type)').eq('order.source_type', 'FACTORY').order('id'); return scope ? q.in('warehouse_id', scope.slice(0, 300)) : q }

  const [p1, e1, p2, e2] = await Promise.all([
    fetchAllByIdChunks(codes, c => packing().in('pallet_code', c)) as Promise<PackRow[]>,
    fetchAllByIdChunks(codes, c => entries().in('pallet_code', c)) as Promise<EntryRow[]>,
    (wh ? fetchAllRowsParallel(() => packing().eq('warehouse_id', wh).gte('open_scan_at', from).lt('open_scan_at', to)) : Promise.resolve([])) as Promise<PackRow[]>,
    (wh ? fetchAllRowsParallel(() => made().eq('warehouse_id', wh).gte('created_at', from).lt('created_at', to)) : Promise.resolve([])) as Promise<EntryRow[]>,
  ])
  // Pallet chỉ hiện ở một chiều "trong khoảng" thì tra nốt sổ kia ở mọi ngày: đóng gói đêm nay, nhập kho sáng mai vẫn là đã nhập.
  const asked = new Set(codes), late = (rows: { pallet_code: string }[]) => [...new Set(rows.map(r => r.pallet_code))].filter(c => !asked.has(c))
  const [p3, e3] = await Promise.all([
    fetchAllByIdChunks(late(e2), c => packing().in('pallet_code', c)) as Promise<PackRow[]>,
    fetchAllByIdChunks(late(p2), c => entries().in('pallet_code', c)) as Promise<EntryRow[]>,
  ])

  const hits = new Map<string, Hit>(), of = (code: string) => { let h = hits.get(code); if (!h) hits.set(code, h = { code, packing_at: null, packing_open: false, inbound_at: null }); return h }
  codes.forEach(of)
  const early = (a: string | null, b: string) => a === null || utcMs(b) < utcMs(a)
  for (const r of [...p1, ...p2, ...p3]) { const h = of(r.pallet_code); if (early(h.packing_at, r.open_scan_at)) { h.packing_at = new Date(utcMs(r.open_scan_at)).toISOString(); h.packing_open = r.status === 'OPEN' } }
  for (const r of [...e1, ...e2, ...e3]) { const h = of(r.pallet_code); if (early(h.inbound_at, r.created_at)) h.inbound_at = new Date(utcMs(r.created_at)).toISOString() }
  return ok(res, { rows: [...hits.values()] })
}
