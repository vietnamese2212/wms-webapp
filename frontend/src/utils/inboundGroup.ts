// Luật THUẦN gom phiếu nhập thành nhóm "Sửa nhóm" — tách khỏi trang Nhập kho để test được.

type NccGroupRow = { source_type?: string | null; ncc_id?: string | null }

/**
 * Phiếu `o` có thuộc nhóm "Sửa nhóm NCC" của phiếu `order` không — dành cho phiếu NCC CŨ chưa có phiếu chung (`receipt_group`),
 * gom theo lượt xe vào cổng. Một lượt xe chở hàng NHIỀU NCC (xe ghép) là nhiều nhóm, mỗi NCC một nhóm (cửa tạo phiếu cũng chặn
 * theo cặp lượt xe + NCC) ⇒ phải cùng NCC. Bản cũ chỉ lọc "nguồn NCC" nên sửa nhóm NCC A kéo cả dòng của NCC B vào form: sửa /
 * huỷ nhầm dòng của NCC B, mã thêm mới mang NCC của dòng đầu. Cách gom HIỂN THỊ trên danh sách (theo lượt xe) không đổi.
 */
export function sameLegacyNccGroup(o: NccGroupRow, order: NccGroupRow): boolean {
  return o.source_type === 'NCC' && (o.ncc_id ?? null) === (order.ncc_id ?? null)
}
