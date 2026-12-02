// MÔ PHỎNG camera xe nâng — luồng NHẬP (2/12). CHỈ ĐỌC: không có lệnh ghi nào trong file này.
// Trang thử (Quét loạt → tab Camera xe nâng) gửi các cặp "pallet X đặt ở vị trí Y" camera suy ra; ở đây đọc tồn · phiếu nhập đang mở · vị trí
// rồi trả lời "sổ đang ghi gì · app SẼ làm gì" bằng hàm thuần utils/forkliftCamSim.ts. Phạm vi kho của người xem cắt như mọi cửa đọc khác.
import { Request, Response } from 'express'
import { db } from '../../lib/supabase'
import { z, zText } from '../../middlewares/validate'
import { ok, fail, failAny } from '../../utils/response'
import { parseInboundQR } from '../../utils/qrParser'
import { normalizeLocScan } from '../../utils/locationScan'
import { PICKABLE_STATUSES } from '../../utils/rotation'
import { inboundCamVerdict, type CamSimFacts, type CamSimLoc } from '../../utils/forkliftCamSim'

export const zCamSimulate = z.object({
  items: z.array(z.object({ pallet_code: zText(1, 200).nullable().optional(), location_code: zText(1, 120).nullable().optional() })).min(1).max(20),
})

const scopeWhIds = (req: Request): string[] | null => (req.user?.warehouse_scope === 'NATIONAL' ? null : (req.user?.warehouse_ids ?? []))

// POST /wms/forklift-cam/simulate-inbound
export async function simulateInbound(req: Request, res: Response) {
  try {
    const { items } = req.body as z.infer<typeof zCamSimulate>
    const scope = scopeWhIds(req)
    const inScope = (wh: string | null | undefined) => scope === null || (!!wh && scope.includes(wh))
    const out = []
    for (const it of items) {
      const pallet = it.pallet_code?.trim() || null
      const locCode = it.location_code ? normalizeLocScan(it.location_code) : null
      const parsed = pallet ? parseInboundQR(pallet) : null

      const [locRes, stockRes, matRes] = await Promise.all([
        locCode ? db.from('Location').select('id, location_code, warehouse_id, is_active, categories, max_pallets, is_pick_face, warehouse:Warehouse(name)').eq('location_code', locCode).limit(20) : Promise.resolve({ data: [], error: null }),
        parsed?.is_valid ? db.from('InventoryEntry').select('id, warehouse_id, location:Location!location_id(location_code), warehouse:Warehouse(name)').eq('pallet_code', parsed.pallet_code).in('status', [...PICKABLE_STATUSES]).limit(20) : Promise.resolve({ data: [], error: null }),
        parsed?.is_valid && parsed.material_code ? db.from('Material').select('id, material_code, category').eq('material_code', parsed.material_code).limit(1) : Promise.resolve({ data: [], error: null }),
      ])
      if (locRes.error) return fail(res, locRes.error)
      if (stockRes.error) return fail(res, stockRes.error)
      if (matRes.error) return fail(res, matRes.error)

      type LocRow = { id: string; location_code: string; warehouse_id: string | null; is_active: boolean; categories: string[] | null; max_pallets: number | null; is_pick_face: boolean | null; warehouse: { name: string | null } | null }
      const locRows = ((locRes.data ?? []) as unknown as LocRow[]).filter(l => inScope(l.warehouse_id))
      const locs: CamSimLoc[] = []
      for (const l of locRows) {
        const { count, error } = await db.from('InventoryEntry').select('id', { count: 'exact', head: true }).eq('location_id', l.id).in('status', [...PICKABLE_STATUSES])
        if (error) return fail(res, error)
        locs.push({ code: l.location_code, warehouse_id: l.warehouse_id ?? '', warehouse_name: l.warehouse?.name ?? null, is_active: l.is_active, categories: l.categories, max_pallets: l.max_pallets, used: count ?? 0, is_pick_face: !!l.is_pick_face })
      }
      type StockRow = { warehouse_id: string | null; location: { location_code: string | null } | null; warehouse: { name: string | null } | null }
      const stock = ((stockRes.data ?? []) as unknown as StockRow[]).filter(s => inScope(s.warehouse_id))
        .map(s => ({ location_code: s.location?.location_code ?? null, warehouse_id: s.warehouse_id, warehouse_name: s.warehouse?.name ?? null }))
      const mat = (matRes.data ?? [])[0] ?? null

      let openOrders: CamSimFacts['open_orders'] = []
      if (mat && locs.length === 1 && stock.length === 0) {
        const { data, error } = await db.from('ProductionImport').select('import_code, location:Location!location_id(location_code)')
          .eq('status', 'OPEN').eq('material_id', mat.id).eq('warehouse_id', locs[0].warehouse_id).order('created_at', { ascending: false }).limit(10)
        if (error) return fail(res, error)
        openOrders = ((data ?? []) as unknown as { import_code: string | null; location: { location_code: string | null } | null }[])
          .map(o => ({ import_code: o.import_code ?? '(chưa có số)', location_code: o.location?.location_code ?? null }))
      }
      const facts: CamSimFacts = {
        pallet, tem_valid: !!parsed?.is_valid, tem_error: parsed && !parsed.is_valid ? parsed.error ?? null : null,
        material_code: parsed?.material_code || null, material_found: !!mat, material_category: mat?.category ?? null,
        loc_code: locCode, locs, stock, open_orders: openOrders,
      }
      out.push({ pallet_code: pallet, location_code: locCode, ...inboundCamVerdict(facts) })
    }
    return ok(res, { items: out })
  } catch (e) { return failAny(res, e) }
}
