import { pasteCell, type PasteKind } from './excelPaste'

/**
 * SỬA ĐƠN NHẬP ở Đặt lịch xe: từ các dòng kế hoạch đang có của lệnh + bảng hàng người dùng vừa sửa ⇒ việc cần ghi.
 *
 * Ghép theo MÃ HÀNG, không theo id dòng trên form: backend cũng ghép theo mã (mỗi lệnh một dòng kế hoạch còn hiệu lực cho
 * một mã — `bulkCreateForOrder` gặp mã đã có dòng thì GHI ĐÈ số của dòng đó), còn id dòng trên form có thể đã cũ khi người
 * dùng đổi mã ngay trên dòng ấy. Ghép theo id thì hai lỗi mất dữ liệu (rà Gemini 10/12, Nhập kho): đổi mã trên dòng cũ bị
 * bỏ qua; thay hết hàng của lệnh thì dòng mới bị gộp vào dòng sắp xoá rồi mất theo.
 *
 * Thứ tự chạy: THÊM → SỬA → XOÁ. Xoá dòng cuối cùng của lệnh làm backend xoá luôn cả lệnh (dọn lệnh nhập nhầm), nên thêm
 * trước thì lệnh không bao giờ rơi về 0 dòng giữa chừng. Test: backend/tests/unit/planEditOps.test.ts
 */
export interface PlanEditExisting { id: string; material_id: string | null; status?: string | null; created_at?: string | null }
export interface PlanEditRow { material_id: string; boxes: number; pallets: number | null }
export interface PlanEditOps { adds: PlanEditRow[]; updates: (PlanEditRow & { id: string })[]; deletes: string[] }

export function planEditOps(existing: PlanEditExisting[], rows: PlanEditRow[]): PlanEditOps {
  const want = new Map<string, PlanEditRow>()
  for (const r of rows) {
    if (!r.material_id || !(r.boxes > 0)) continue
    const prev = want.get(r.material_id)
    if (!prev) { want.set(r.material_id, { ...r }); continue }
    prev.boxes += r.boxes
    if (r.pallets != null) prev.pallets = (prev.pallets ?? 0) + r.pallets
  }
  // Mã có nhiều dòng (dữ liệu cũ) ⇒ sửa dòng CŨ NHẤT, giống backend chọn dòng để ghi đè
  const active = existing.filter(l => l.status !== 'CANCELLED')
    .sort((a, b) => String(a.created_at ?? '') < String(b.created_at ?? '') ? -1 : 1)
  const used = new Set<string>()
  const adds: PlanEditRow[] = []
  const updates: (PlanEditRow & { id: string })[] = []
  for (const w of want.values()) {
    const hit = active.find(l => l.material_id === w.material_id && !used.has(l.id))
    if (hit) { used.add(hit.id); updates.push({ ...w, id: hit.id }) } else adds.push(w)
  }
  return { adds, updates, deletes: active.filter(l => !used.has(l.id)).map(l => l.id) }
}

/** Ô số lượng dán từ Excel: đọc kiểu Việt Nam (`12,5` / `1.234`), giữ phần thập phân (mã cân kg). Âm / rác ⇒ ô trống. */
export function pastedQty(val: string, kind?: PasteKind): string {
  return String(pasteCell(val, kind).n ?? '')
}
