// Người này có giữ ĐỦ mọi kho chế biến đang hoạt động không (28/12, cửa sửa mục dùng chung của Sản xuất). Giao kho cha = giao luôn kho chế biến
// của nó (cùng luật `inScope`). Chưa có kho chế biến nào ⇒ không. Bản giao diện: `coversAllKitchens` ở frontend/src/config/settingScopes.ts,
// khoá khớp nhau ở backend/tests/unit/sharedSetting.test.ts.
export interface KitchenRow { id: string; parent_warehouse_id: string | null; is_active?: boolean | null }

export function coversAllKitchens(warehouses: KitchenRow[], warehouseIds: string[]): boolean {
  const kitchens = warehouses.filter(w => !!w.parent_warehouse_id && w.is_active !== false)
  return kitchens.length > 0 && kitchens.every(k => warehouseIds.includes(k.id) || warehouseIds.includes(k.parent_warehouse_id!))
}
