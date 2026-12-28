// PHẠM VI CỦA MỌI MỤC CÀI ĐẶT (28/12 — user: "phải làm rõ cái nào là chung, cái nào là riêng… trong app có nhiều module như vậy ở các phần
// setting, đồng bộ 1 cách làm"). Khai MỘT chỗ; màn hình chỉ gọi <ScopeBadge of="…"> nên cùng một ý luôn cùng chữ, cùng màu, cùng chỗ đứng.
//   shared    = sửa một lần là đổi cho mọi kho.
//   warehouse = mỗi kho một bản; kho khác không đổi theo. Chưa chọn kho thì màn PHẢI bắt chọn (utils/settingsWarehouse), không tự lấy kho đầu.
// `table` = bảng giữ dữ liệu. backend/tests/unit/settingScopes.test.ts so từng dòng với kiểu sinh từ DB (có cột warehouse_id hay không) nên khai
// sai phạm vi là đỏ ngay. Thêm tab / nhóm cài đặt mới: thêm một dòng ở đây rồi gắn nhãn ở đầu thanh công cụ của tab.
export type SettingScope = 'shared' | 'warehouse'
export interface ScopeDef { scope: SettingScope; table: string }

export const SETTING_SCOPES = {
  // Cài đặt WMS — khóa = 'wms.' + khóa tab
  'wms.warehouses':     { scope: 'warehouse', table: 'Warehouse' },
  'wms.types':          { scope: 'shared',    table: 'LookupValue' },              // tên loại kho, luật ràng buộc mã hàng
  'wms.typeConfig':     { scope: 'warehouse', table: 'warehouse_type_configs' },   // thứ tự, chiến thuật của loại đó tại một kho
  'wms.storage':        { scope: 'shared',    table: 'LookupValue' },
  'wms.return_reasons': { scope: 'shared',    table: 'LookupValue' },
  'wms.units':          { scope: 'shared',    table: 'LookupValue' },
  'wms.zones':          { scope: 'warehouse', table: 'WarehouseZone' },
  'wms.shifts':         { scope: 'shared',    table: 'ImportShift' },
  'wms.qa':             { scope: 'shared',    table: 'QAStatus' },
  'wms.machines':       { scope: 'warehouse', table: 'warehouse_machines' },
  'wms.system':         { scope: 'shared',    table: 'SystemSetting' },
  // Cài đặt MES — khóa = 'mes.' + khóa tab
  'mes.general':        { scope: 'warehouse', table: 'Warehouse' },
  'mes.hold':           { scope: 'shared',    table: 'Material' },                 // hạn lưu bồn theo mã, nằm trong tab Vận hành
  'mes.forms':          { scope: 'shared',    table: 'production_process_form' },
  'mes.routes':         { scope: 'shared',    table: 'production_route' },
  'mes.btp':            { scope: 'shared',    table: 'production_material_route' },
  'mes.ratio':          { scope: 'warehouse', table: 'production_material_ratio' },
  'mes.recipes':        { scope: 'shared',    table: 'production_recipe' },
  // Cài đặt TMS — khóa = 'tms.' + khóa tab
  'tms.vehicle-types':  { scope: 'shared',    table: 'VehicleType' },
  'tms.vehicle-models': { scope: 'shared',    table: 'vehicle_model' },
  'tms.modelWarehouse': { scope: 'warehouse', table: 'warehouse_vehicle_model' },
  'tms.slot-templates': { scope: 'warehouse', table: 'SlotTemplate' },
  'tms.companies':      { scope: 'shared',    table: 'TransportCompany' },
  'tms.vehicles':       { scope: 'shared',    table: 'Vehicle' },
  // Cước vận chuyển — khóa = 'freight.' + khóa tab
  'freight.tariffs':    { scope: 'warehouse', table: 'freight_tariff' },
  'freight.surcharges': { scope: 'warehouse', table: 'freight_surcharge' },
  'freight.allocation': { scope: 'warehouse', table: 'carrier_allocation' },
  // Nhân sự
  'hr.kpiEnabled':      { scope: 'warehouse', table: 'Warehouse' },
  'hr.kpiRulesets':     { scope: 'shared',    table: 'kpi_rulesets' },
  'hr.kpiCriteria':     { scope: 'shared',    table: 'kpi_criteria_sets' },
  'hr.kpiTeams':        { scope: 'warehouse', table: 'kpi_teams' },
  'hr.ruleCategories':  { scope: 'shared',    table: 'hr_rule_categories' },
  'hr.layouts':         { scope: 'warehouse', table: 'WorkLayout' },
  'hr.shiftRest':       { scope: 'shared',    table: 'ShiftRestRule' },
  // Các màn khác có phần cài đặt
  'slotting.config':    { scope: 'warehouse', table: 'WarehouseZone' },
  'alerts.thresholds':  { scope: 'shared',    table: 'SystemSetting' },
  'kpi.targets':        { scope: 'shared',    table: 'SystemSetting' },
  'kpi.targetsWh':      { scope: 'warehouse', table: 'SystemSetting' },            // một khóa, chia theo kho bên trong (by_warehouse)
  'kpi.meanings':       { scope: 'shared',    table: 'SystemSetting' },
  'forklift.item':      { scope: 'shared',    table: 'forklift_checklist_items' }, // hạng mục để trống kho = áp mọi kho
  'cost.items':         { scope: 'shared',    table: 'LookupValue' },
  'customers.channels': { scope: 'shared',    table: 'date_rule_master' },
} as const satisfies Record<string, ScopeDef>

export type ScopeKey = keyof typeof SETTING_SCOPES
