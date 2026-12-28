/**
 * KHO ĐANG CÀI ĐẶT của một màn khai riêng từng kho (28/12). Kho đã chọn (còn trong danh sách) thì lấy; danh sách chỉ có MỘT kho thì lấy luôn;
 * còn lại trả '' để màn hiện <PickWarehouse> bắt chọn. KHÔNG lấy kho đầu danh sách: người dùng để Kho = "Tất cả" sẽ sửa nhầm kho mà không biết.
 */
export function settingsWarehouse(list: readonly { id: string }[], chosen: string | null | undefined): string {
  if (chosen && list.some(w => w.id === chosen)) return chosen
  return list.length === 1 ? list[0].id : ''
}
