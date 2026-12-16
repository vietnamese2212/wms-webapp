/** Phiếu cân chiều NHẬP (nguyên văn phần mềm cân: 'Cân Nhập' / 'Cân Xuất'). Chiều trống = không kết luận. Dùng chung: máy tự ghép phiếu
 *  (weighTicketController) và cổng cân lúc Bắt đầu / Xuất luôn (checkWeighGate) — phiếu nhập không phải của chuyến xuất. */
export function isInboundWeigh(direction: string | null | undefined): boolean {
  return /nhập|nhap/i.test((direction ?? '').normalize('NFC'))
}
