// Form Mở mẻ (MES): MỘT danh sách "còn thiếu gì thì chưa mở được mẻ". Nút lưu khoá theo đúng danh sách này và form in nguyên
// danh sách ra — trước 30/11 nút chỉ mờ đi, người dùng không biết thiếu gì (user: "các cảnh báo chưa đủ").
// Luật công thức (user chốt 30/11): mã chưa có công thức đang dùng ⇒ KHÔNG mở mẻ (cả mẻ BTP lẫn mẻ dịch, cả kho không định mức).
// 27/12 kho "QA nhập số": công thức chỉ cho danh sách mã, QA gõ số từng mã — còn mã chưa có số thì chưa lập được.
// Hàm thuần — test ở backend/tests/unit/batchOpenBlockers.test.ts.

export interface PartFacts {
  /** đã chọn mã */
  hasMaterial: boolean
  plannedBad: boolean
  /** mã tính KG mà chưa có quy đổi lít hợp lệ */
  ratioBad: boolean
  holdBad: boolean
  tankCount: number
  /** kho không có bồn nào đúng chặng đầu */
  noTankOption: boolean
  /** nhãn bồn không đủ chỗ (nếu có) */
  tightTank?: string | null
  recipesLoading: boolean
  recipeCount: number
  /** kho có định mức mà công thức chỉ có danh sách mã */
  recipeNoQty: boolean
  /** kho mà QA lập mẻ: số mã trong danh sách đối chiếu */
  codesCount: number
  /** kho "QA nhập số" (27/12): số mã chưa nhập số lượng hợp lệ — vắng / 0 = đủ */
  qtyMissing?: number
}

export interface BatchOpenFacts extends PartFacts {
  editing: boolean
  /** QA lập mẻ theo danh sách mã (kho "Chỉ danh sách mã" hoặc "QA nhập số") */
  qaMade: boolean
  hasWarehouse: boolean
  hasDate: boolean
  /** 1/12: tháng SX đúng dạng (vắng = không xét — nơi gọi cũ) */
  periodOk?: boolean
  hasShift: boolean
  cycleOk: boolean
  batchNoOk: boolean
  /** tên chặng đầu của quy trình (để nói rõ cần bồn chặng nào) */
  firstStep?: string | null
  /** mẻ dịch mở riêng mà mã BTP cha chưa có quy trình vẽ nhánh Dịch */
  noDichBranch: boolean
  /** phần "Mở kèm mẻ dịch" đang bật */
  dich?: (PartFacts & { firstStep?: string | null; routeHasDich: boolean }) | null
}

const recipeBlocker = (p: PartFacts, qaMade: boolean, what: string): string | null => {
  if (!p.hasMaterial) return null
  if (p.recipesLoading) return `Đang tải công thức của ${what}…`
  if (!p.recipeCount) return `${what[0].toUpperCase()}${what.slice(1)} chưa có công thức đang dùng — khai ở Sản xuất (MES) → Định mức${qaMade ? ' (công thức chỉ cần danh sách mã)' : ''}`
  if (p.recipeNoQty) return `Công thức của ${what} chưa có số lượng — điền ở Sản xuất (MES) → Định mức`
  return null
}

const partBlockers = (p: PartFacts, qaMade: boolean, o: { qty: string; tank: string; what: string; firstStep?: string | null; recipe: boolean }): string[] => {
  const out: string[] = []
  if (o.recipe) { const r = recipeBlocker(p, qaMade, o.what); if (r) out.push(r) }
  if (p.plannedBad) out.push(`Nhập ${o.qty} (số lớn hơn 0)`)
  if (p.ratioBad) out.push(`Nhập quy đổi 1 KG = ? L của ${o.what}`)
  if (p.holdBad) out.push('Hạn lưu là số giờ nguyên từ 1 đến 8.760')
  if (!p.tankCount) out.push(p.noTankOption ? `Kho chưa có ${o.tank} đúng loại${o.firstStep ? ` của chặng "${o.firstStep}"` : ''} — khai ở trang Bồn` : `Chọn ${o.tank}${o.firstStep ? ` cho chặng "${o.firstStep}"` : ''}`)
  if (p.tightTank) out.push(`Bồn ${p.tightTank} không đủ chỗ — giảm lượng, thêm bồn hoặc đổi bồn`)
  if (qaMade && o.recipe && p.hasMaterial && !p.codesCount) out.push(`Thêm danh sách nguyên liệu của ${o.what}`)
  if (o.recipe && p.hasMaterial && p.qtyMissing) out.push(`Nhập số lượng cho ${p.qtyMissing} nguyên liệu của ${o.what}`)
  return out
}

export function batchOpenBlockers(f: BatchOpenFacts): string[] {
  const out: string[] = []
  if (!f.hasWarehouse) out.push('Chọn kho chế biến')
  if (!f.hasMaterial) out.push('Chọn mã')
  if (f.noDichBranch) out.push('Mã BTP cha chưa có quy trình nào vẽ nhánh Dịch — thêm ở Cài đặt MES → Quy trình bồn')
  if (!f.hasShift) out.push('Chọn ca')
  if (!f.cycleOk) out.push('Nhập chu kỳ (tối đa 6 ký tự)')
  if (!f.batchNoOk) out.push('Nhập số mẻ')
  if (!f.hasDate) out.push('Chọn ngày sản xuất')
  if (f.periodOk === false) out.push('Chọn tháng sản xuất')
  // sửa mẻ: công thức / danh sách mã đã chép vào mẻ lúc mở ⇒ không xét lại
  out.push(...partBlockers(f, f.qaMade, { qty: 'lượng của mẻ', tank: 'bồn', what: 'mã này', firstStep: f.firstStep, recipe: !f.editing }))
  if (f.dich) {
    if (!f.dich.hasMaterial) out.push('Chọn mã dịch cho mẻ dịch')
    if (!f.dich.routeHasDich) out.push('Quy trình đang chọn không có nhánh Dịch — đổi quy trình hoặc bỏ "Mở kèm mẻ dịch"')
    out.push(...partBlockers(f.dich, f.qaMade, { qty: 'lượng dịch', tank: 'bồn của mẻ dịch', what: 'mã dịch', firstStep: f.dich.firstStep, recipe: true }))
  }
  return out
}
