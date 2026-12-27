// Dòng LỊCH SỬ IN TEM (PalletLabelPrint) — một chỗ dựng cho hai cửa: In tem pallet (logPrints) và Nhập upload (in tem của lô, 27/12).
// Mỗi tem = 1 dòng; cùng một lệnh in = cùng batch_id (gỡ lần in "chưa ra giấy" theo batch_id).
import { randomUUID } from 'crypto'
import type { Request } from 'express'

export type PrintMode = 'GENERATE' | 'REPRINT'
export type PrintLabel = {
  qr_code: string
  material_code?: string | null
  material_id?: string | null
  category?: string | null
  cycle?: string | null
  machine?: string | null
  seq?: string | null
  nmsx?: string | null
  qty?: number | null
  warehouse_id?: string | null
}

export function palletPrintRows(req: Request, labels: readonly PrintLabel[], mode: PrintMode | ((l: PrintLabel) => PrintMode)) {
  const batchId = randomUUID()
  const now = new Date().toISOString()
  const rows = labels
    .filter(l => l && typeof l.qr_code === 'string' && l.qr_code.trim())
    .map(l => ({
      id:              randomUUID(),
      batch_id:        batchId,
      qr_code:         l.qr_code.trim(),
      material_code:   l.material_code ?? null,
      material_id:     l.material_id ?? null,
      category:        l.category ?? null,
      cycle:           l.cycle ?? null,
      machine:         l.machine ?? null,
      seq:             l.seq ?? null,
      nmsx:            l.nmsx ?? null,
      qty:             l.qty ?? null,
      mode:            typeof mode === 'function' ? mode(l) : mode,
      printed_by:      req.user?.sub ?? null,
      printed_by_name: req.user?.name ?? null,
      warehouse_id:    l.warehouse_id ?? null,
      created_at:      now,
      updated_at:      now,
    }))
  return { batchId, rows }
}
