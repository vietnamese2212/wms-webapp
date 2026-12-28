/**
 * KHO ĐANG CÀI ĐẶT của một màn khai riêng từng kho (28/12). Kho đã chọn (còn trong danh sách) thì lấy; danh sách chỉ có MỘT kho thì lấy luôn;
 * còn lại trả '' để màn hiện <PickWarehouse> bắt chọn. KHÔNG lấy kho đầu danh sách: người dùng để Kho = "Tất cả" sẽ sửa nhầm kho mà không biết.
 */
export function settingsWarehouse(list: readonly { id: string }[], chosen: string | null | undefined): string {
  if (chosen && list.some(w => w.id === chosen)) return chosen
  return list.length === 1 ? list[0].id : ''
}

/**
 * MÀN HAI TẦNG "CHUNG → KHO" (28/12 — user: "Chung trước, rồi mới tới kho… muốn theo từng kho thì filter mà setting"): '' = bản CHUNG.
 * Chưa chọn gì ⇒ mở ở bản Chung. Riêng người KHÔNG sửa được bản Chung mà chỉ giữ một kho thì vào thẳng kho đó, vì bản Chung với họ chỉ để xem.
 */
export function settingsLevel(list: readonly { id: string }[], chosen: string | null, canEditShared: boolean): string {
  if (chosen !== null) return list.some(w => w.id === chosen) ? chosen : ''
  return !canEditShared && list.length === 1 ? list[0].id : ''
}

/**
 * Kho ở THANH TRÊN vừa đổi thì màn hai tầng mở bản nào: kho chế biến, hoặc nhà máy có đúng một kho chế biến ⇒ bản của kho đó; còn lại ⇒ bản Chung ('').
 * null = giữ nguyên: người chỉ được giao một kho thì thanh trên TỰ chọn kho đó lúc vừa đăng nhập, không phải họ bấm đổi kho.
 */
export function levelFromTopBar(list: readonly { id: string; parent_warehouse_id?: string | null }[], topWh: string, topChoices: number): string | null {
  if (topChoices <= 1) return null
  if (list.some(k => k.id === topWh)) return topWh
  const under = list.filter(k => !!topWh && k.parent_warehouse_id === topWh)
  return under.length === 1 ? under[0].id : ''
}
