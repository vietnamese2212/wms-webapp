// Auth
export type AppModule   = 'inbound' | 'outbound' | 'inventory' | 'reports' | 'admin'
export type Category    = 'TP' | 'NVL' | 'POSM' | 'BAO_BI'
export type ModulePermissions = Partial<Record<string, string[]>>

/** Superadmin đang giả lập vai trò (backend/src/services/roleSim.ts) */
export interface RoleSim {
  job_title_id:    string
  warehouse_scope: 'NATIONAL' | 'ASSIGNED'
  warehouse_ids:   string[]
  categories:      string[]
  ncc_id:          string | null
  plate:           string | null
  scope_label:     string
}

export interface User {
  id: string
  name: string
  email: string
  avatar?: string
  department?: string
  warehouse_id?: string
  warehouse_name?: string
  job_title_id?: string | null
  job_title_name?: string | null
  is_driver?: boolean          // chức danh TÀI XẾ (cờ JobTitle.is_driver — KHÔNG so tên)
  landing_page?: string | null // trang mở đầu theo chức danh (JobTitle.landing_page) — null = Tổng quan
  is_carrier_dept?: boolean    // phòng ban là ĐƠN VỊ VẬN TẢI (cờ Department.is_carrier)
  ncc_id?: string | null
  employee_code?: string | null
  // Permission system fields
  allowed_categories?: string[]
  warehouse_scope?:    'NATIONAL' | 'ASSIGNED'
  warehouse_ids?:      string[]
  allowed_modules?:    AppModule[]
  module_permissions?: ModulePermissions
  role_sim?:           RoleSim | null   // khác null = superadmin đang giả lập vai trò; mọi trường quyền / phạm vi ở trên là của vai đó
  is_superadmin?:      boolean   // từ cột Employee.is_superadmin qua /auth/login + /auth/me — isAdmin() đọc cờ này
}

// ─── Permission masterdata ────────────────────────────────────────────────────

export interface Department {
  id:              string
  name:            string
  code:            string
  allowed_modules: AppModule[]
  is_carrier?:     boolean       // phòng ban là ĐƠN VỊ VẬN TẢI (nhà xe) — cờ thay việc so tên
  is_active:       boolean
  created_at?:     string
  updated_at?:     string
  created_by?:     string | null
  updated_by?:     string | null
}

export interface JobTitle {
  id:                 string
  name:               string
  department_id:      string
  parent_id:          string | null
  in_chart?:          boolean
  is_driver?:         boolean      // chức danh TÀI XẾ — cờ thay việc so tên 'Lái xe'
  is_forklift_driver?: boolean     // chức danh LÁI XE NÂNG — cờ thay việc so tên chứa 'lái xe nâng'
  landing_page?:      string | null // trang mở đầu sau đăng nhập (null = Tổng quan)
  is_active:          boolean
  department?:        Pick<Department, 'id' | 'name' | 'code'>
  module_permissions?: ModulePermissions
  created_at?:        string
  updated_at?:        string
  created_by?:        string | null
  updated_by?:        string | null
}

export interface EmployeeRecord {
  id:                 string
  name:               string
  employee_code:      string
  email:              string | null
  phone:              string | null
  department_id:      string | null
  job_title_id:       string | null
  allowed_categories: string[]
  warehouse_scope:    'NATIONAL' | 'ASSIGNED'
  warehouse_id:       string | null
  is_active:          boolean
  ncc_id:             string | null
  is_driver:          boolean
  manager_id:         string | null
  created_at:         string
  updated_at?:        string
  created_by?:        string | null
  updated_by?:        string | null
  deleted_at?:        string | null
  locked_until?:      string | null   // đang bị khoá đăng nhập (gõ sai nhiều lần) tới thời điểm này — chỉ có ở list phân trang
  dept?:              Pick<Department, 'id' | 'name' | 'code'> | null
  job_title?:         Pick<JobTitle, 'id' | 'name'> | null
  warehouse_access?:  { warehouse_id: string; warehouse: { id: string; code: string; name: string } }[]
  manager?:           { id: string; name: string; employee_code: string } | null
}

// WMS
export interface Product {
  id: string
  sku: string
  name: string
  unit: string
  category: string
  minStock: number
  qrCode: string
}

export interface Location {
  id: string
  zone: string
  row: string
  shelf: string
  bin: string
  qrCode: string
  capacity: number
  currentPallets: number
}

export type StockStatus = 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK'

export interface InventoryItem {
  id: string
  product: Product
  location: Location
  quantity: number
  pallets: number
  batchNumber?: string
  expiryDate?: string
  updatedAt: string
  status: StockStatus
}

export type TransactionType = 'INBOUND' | 'OUTBOUND' | 'TRANSFER' | 'ADJUSTMENT' | 'CYCLE_COUNT'
export type TransactionStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'

export interface Transaction {
  id: string
  type: TransactionType
  product: Product
  location: Location
  quantity: number
  pallets: number
  userId: string
  userName: string
  note?: string
  status: TransactionStatus
  createdAt: string
  completedAt?: string
  referenceNo: string
}

// TMS
export type VehicleStatus = 'AVAILABLE' | 'IN_USE' | 'MAINTENANCE' | 'EXPIRED'
export type VehicleType = 'TRUCK' | 'VAN' | 'MOTORCYCLE' | 'CONTAINER'

export interface Driver {
  id: string
  name: string
  licenseNumber: string
  phone: string
  status: 'ACTIVE' | 'INACTIVE' | 'ON_LEAVE'
}

export interface Vehicle {
  id: string
  plateNumber: string
  type: VehicleType
  capacity: number
  driver?: Driver
  status: VehicleStatus
  nextInspectionDate: string
  brand: string
  model: string
  year: number
}


// HR
export type EmployeeStatus = 'ACTIVE' | 'INACTIVE' | 'ON_LEAVE'
export type ShiftType = 'MORNING' | 'AFTERNOON' | 'NIGHT' | 'FULL_DAY'

export interface Employee {
  id: string
  name: string
  employeeCode: string
  department: string
  phone: string
  email: string
  qrCode: string
  status: EmployeeStatus
  avatar?: string
  joinDate: string
}

export interface Shift {
  id: string
  name: string
  type: ShiftType
  startTime: string
  endTime: string
  daysOfWeek: number[]
  color: string
}

// Masterdata – Ca nhập & Tình trạng QA
export interface ImportShift {
  id:            string
  code:          string
  name:          string
  display_order: number
  is_active:     boolean
  start_time?:   string | null   // giờ bắt đầu "HH:MM" — app điền sẵn ca theo giờ hiện tại
}

export interface QAStatus {
  id:            string
  code:          string
  name:          string
  display_order: number
  is_active:     boolean
}

export interface WarehousePalletOverride {
  warehouse_id:       string
  cartons_per_pallet: number
}

export interface Material {
  id:                         string
  material_code:              string
  material_description:       string
  short_name:                 string | null
  custom_short_name:          string | null
  category:                   string | null
  product_type:               string | null
  unit:                       string | null
  weight_kg:                  number | null
  cartons_per_pallet:         number | null
  cartons_per_pallet_mn:      number | null
  units_per_carton:           number | null
  pallet_per_ea:              number | null
  shelf_life_days:            number | null
  storage_category:           string | null
  old_code:                   string | null
  batch_prefix:               string | null   // ĐV2 tem `;`: 2 ký tự tắt hàng để sinh mã lô (khớp kế toán); null với ĐV1
  carton_length_mm?:          number | null   // kích thước thùng carton (cm) — phục vụ sơ đồ xếp xe 3D
  carton_width_mm?:           number | null
  carton_height_mm?:          number | null
  max_stack_layers?:          number | null   // số lớp xếp tối đa 1 chân hàng (null = theo chiều cao xe)
  loose_stack_layers?:        number | null   // số lớp khi xếp XÁ (xe thùng rời) — null = như max_stack_layers
  // MES 30/11: mã DỊCH là mã con của mã BTP (dich_parent_id = mã BTP cha; một cha nhiều mã dịch, một mặc định) · mã BTP yêu cầu mẻ dịch ·
  // quy đổi 1 KG = ? lít (bồn tính lít)
  dich_parent_id?:            string | null
  dich_default?:              boolean
  dich_required?:             boolean
  liters_per_kg?:             number | null
  tank_hold_hours?:           number | null   // MES 14/11: hạn lưu bồn của mã BÁN THÀNH PHẨM (giờ) — null = không giới hạn
  stack_on_top?:              boolean         // hàng nhẹ — được xếp TRÊN mã hàng khác (ưu tiên lên nóc)
  base_unit?:                 string | null   // ĐV GỐC (lưu trữ/tính toán sau semantic flip): HOP/BT/KG/EA… — tùy biến
  entry_unit?:                string | null   // ĐV NHẬP LIỆU (chỉ hiển thị): CAR…; hệ số 1 Entry = N Base = units_per_carton
  // QUY CÁCH GỢI Ý của mã cân / đong (27/11 — đường 1 bao = 20 kg): chỉ để in '50 bao'; mã đơn vị đo không mang entry_unit
  pack_unit?:                 string | null
  pack_size?:                 number | null
  warehouse_pallet_overrides:     WarehousePalletOverride[] | null
  supplier_shelf_life_overrides?: SupplierShelfLifeOverride[] | null
  manufacturer_id:                string | null
  manufacturer?:              { id: string; code: string; name: string | null } | null
  notes:                      string | null
  no_qr_tracking:             boolean
  is_non_stock?:              boolean
  is_pallet_carrier?:         boolean   // mã là PALLET mang hàng (Loscam) — loại khỏi đếm Pallet chuyến xuất (tránh double)
  is_semi_finished?:          boolean   // BÁN THÀNH PHẨM (dịch trộn từ NVL, vào bồn) — Sản xuất chỉ nhận mã này (C117); base L/KG
  pallet_color?:              string | null   // màu vẽ pallet trên sơ đồ xếp xe 3D (#rrggbb) — chỉ nghĩa khi là pallet; null = mặc định
  is_active:                  boolean
  created_at?:                string
  updated_at?:                string | null
  created_by?:                string | null
  updated_by?:                string | null
}

// WMS – Inbound
export type InboundOrderStatus = 'OPEN' | 'COMPLETED'

export interface InboundOrder {
  id:              string
  import_code:     string | null
  warehouse_id:    string | null
  warehouse:       { id: string; code: string; name: string } | null
  location_id:     string | null
  location:        { id: string; location_code: string; sub_code: string; max_pallets: number } | null
  material_id:     string | null
  material:        { id: string; material_code: string; short_name: string | null; material_description: string; cartons_per_pallet: number | null; cartons_per_pallet_mn: number | null; warehouse_pallet_overrides?: WarehousePalletOverride[] | null; supplier_shelf_life_overrides?: SupplierShelfLifeOverride[] | null; base_unit?: string | null; entry_unit?: string | null; units_per_carton?: number | null; no_qr_tracking?: boolean | null; category?: string | null } | null
  planned_pallets: number | null
  shift_id:        string | null
  shift:           { id: string; code: string; name: string } | null
  status:          InboundOrderStatus
  import_date:     string | null
  notes:           string | null
  created_by_emp:  { id: string; name: string } | null
  updated_by_emp:  { id: string; name: string } | null
  imported_by_emp: { id: string; name: string } | null
  _count:              { inventory_entries: number }
  total_cartons?:      number
  cycles?:             string[]
  machine_codes?:      string[]
  location_used_slots?: number
  entries_by_location?: { loc: string; pallets: number; cartons: number }[]
  source_type?:         'FACTORY' | 'NCC' | 'TRANSFER' | 'RETURN'
  /** Nhập hàng trả về (26/10) — đầu phiếu trả của phiếu nhập RETURN */
  return_id?:           string | null
  from_gdo_id?:         string | null   // phiếu nhận CHUYỂN KHO: chuyến xuất nguồn (chuyến từ kho NPP = hàng NPP chuyển về)
  inbound_return?:      { id: string; return_code: string; gdo_id: string | null; group_code: string | null; ship_to_name: string | null; reason: string | null; qa_hold: boolean } | null
  ncc_id?:              string | null
  ncc?:                 { id: string; name: string } | null
  warehouse_type?:      string | null
  gate_registration_id?: string | null
  gate_registration?:   { id: string; registration_number: number; date: string; license_plate: string | null; company_name_raw: string | null; driver_name: string | null; status: string; direction: string } | null
  // 26/11 — nhóm "Nhập nhiều mã": các phiếu (mỗi mã một phiếu) của cùng một chứng từ
  receipt_group?:       string | null
  receipt?:             { id: string; receipt_code: string; doc_no: string | null; source_type: string } | null   // đầu phiếu nhập chung (26/11)
  over_plan?:           'ALLOW' | 'BLOCK' | null   // luật nhập vượt kế hoạch đang hiệu lực (26/11, chỉ trang phiếu)
  planned_cartons?:     number | null
  posm_entry_id?:       string | null
  transfer_production_date?: string | null
  // 26/11 — chi tiết phiếu: hàng không tem của phiếu lưu thủ công phải có NSX (tồn gộp theo NSX) — BE kết luận
  noqr_pool_by_date?: boolean
  created_at:      string
  updated_at:      string
  inventory_entries?: PalletEntry[]
}

export interface PalletEntry {
  id:              string
  pallet_code:     string
  location:        { id: string; location_code: string; sub_code: string }
  material:        { id: string; material_code: string; short_name: string | null }
  manufacturer:    { id: string; code: string; name: string | null } | null
  cycle:              string | null
  machine_code:       string | null
  pallet_sequence_no: number | null
  qa_status_id:       string | null
  qa_status:          { id: string; code: string; name: string } | null
  stack_layer:        number
  cartons_imported:   number
  production_date:    string | null
  status:             string
  created_by_emp:     { id: string; name: string } | null
  updated_by_emp:     { id: string; name: string } | null
  import_date:        string | null
  update_date:        string | null
  created_at:         string
  updated_at:         string
}


// KPI
export interface KPIMetric {
  label: string
  value: string | number
  unit?: string
  change?: number
  changeLabel?: string
  trend?: 'up' | 'down' | 'neutral'
  target?: number
  current?: number
}

// API
export interface ApiResponse<T> {
  success: boolean
  data: T
  meta?: {
    page: number
    total: number
    perPage: number
  }
}

export interface ApiError {
  success: false
  error: {
    code: string
    message: string
  }
}

// WMS – Inventory
export type InventoryStatus = 'IN_STOCK' | 'PARTIAL' | 'EXPORTED' | 'TRANSFERRED' | 'QUARANTINE' | 'CANCELLED' | 'LOOSE_PICKING'

export interface InventoryEntry {
  id:                 string
  pallet_code:        string
  location_id:        string
  warehouse_id:       string | null
  material_id:        string | null
  manufacturer_id:    string | null
  nmsx:               string | null
  cycle:              string | null
  machine_code:       string | null
  pallet_sequence_no: number | null
  qa_status_id:       string | null
  stack_layer:        number
  cartons_imported:   number
  cartons_remaining:  number | null
  cartons_reserved:   number | null
  production_date:    string | null
  parent_pallet_code: string | null
  origin:             string | null
  status:             InventoryStatus | string
  import_date:        string | null
  update_date:        string | null
  adjustment_qty:     number | null
  ncc_id:              string | null
  shelf_life_days:     number | null
  batch:               string | null   // tem V2 (`;` ĐV2): mã lô nguyên văn (khớp hệ thống kế toán qua import/API)
  expiry_date:         string | null   // tem V2: HSD tường minh → %Date dùng HSD thật
  stocktake_at:        string | null
  stocktake_flagged:   boolean | null
  stocktake_flag_note: string | null
  created_at:          string
  updated_at:          string
  // ⚠️ FK → Employee.id (KHÔNG phải tên). Hiển thị phải dùng created_by_emp/updated_by_emp,
  // in thẳng 2 cột này ra màn là ra uuid thô.
  created_by:          string | null
  updated_by:          string | null
  location:              { id: string; location_code: string; sub_code: string; sub_name: string | null; sub_type: string | null; warehouse?: { id: string; name: string; code: string } | null } | null
  material:              { id: string; material_code: string; short_name: string | null; shelf_life_days: number | null; supplier_shelf_life_overrides?: SupplierShelfLifeOverride[] | null; category: string | null; base_unit?: string | null; entry_unit?: string | null; units_per_carton?: number | null } | null
  manufacturer:          { id: string; code: string; name: string | null } | null
  ncc:                   { id: string; name: string } | null
  qa_status:             { id: string; code: string; name: string } | null
  created_by_emp:        { id: string; name: string } | null
  updated_by_emp:        { id: string; name: string } | null
  stocktake_by_emp:      { id: string; name: string } | null
}

// TMS – Delivery Slot & Booking
export interface DeliverySlot {
  id:              string
  template_id:     string | null
  warehouse_id:    string
  vehicle_type_id: string
  vehicle_type?:   { id: string; code: string; name: string } | null
  cargo_type:      string
  date:            string
  time_from:       string
  time_to:         string
  max_vehicles:    number
  booked_count:    number
  status:          'OPEN' | 'FULL' | 'CLOSED'
}

export type VehicleSlotStatus = 'PENDING' | 'BOOKED' | 'ARRIVED' | 'DONE' | 'CANCELLED'

export interface TmsVehicleSlot {
  id:            string
  order_id:      string
  slot_id:       string | null
  slot?:         Pick<DeliverySlot, 'id' | 'date' | 'time_from' | 'time_to' | 'cargo_type' | 'max_vehicles' | 'booked_count'> | null
  license_plate: string | null
  driver_name:   string | null
  driver_phone:  string | null
  status:        VehicleSlotStatus
  booked_by:     string | null
  consolidation_group_id:    string | null
  is_consolidation_primary:  boolean
  gate_export_status:        string | null
  gate_registered_at:        string | null
  gate_entry_at:             string | null
  gate_exit_at:              string | null
  // 18/10: tài xế / ĐVVT xác nhận ĐÃ GIAO (bước cuối chuỗi tình trạng xe) — null = chưa
  delivered_at?:             string | null
  delivered_by?:             string | null
  delivery_note?:            string | null
  created_at:    string
  updated_at:    string
  /** STT xe trong TOÀN phạm vi ngày+kho (server tính — không đổi khi lọc/lật trang) */
  stt?:          number | null
}

export interface TmsOrder {
  id:              string
  order_code:      string
  date:            string
  warehouse_id:    string
  warehouse?:      { id: string; code: string; name: string } | null
  ncc_id:          string | null
  ncc?:            Pick<TransportCompany, 'id' | 'code' | 'name'> | null
  npp_name:        string | null
  vehicle_type:    string | null
  direction:       'OUTBOUND' | 'INBOUND' | null
  warehouse_type:  string | null    // các loại hàng xe CHỞ (có thể ghép 'FG01+PM01') → quyền + lọc, giao ≥1
  booking_category?: string | null  // CỬA đặt lịch (giá trị ĐƠN, khai ở Kế hoạch xuất) → CHỈ dùng khớp khung giờ
  planned_boxes:   number | null
  planned_pallets: number | null
  planned_tons:    number | null
  gdo_refs:        string | null
  notes:           string | null
  priority:        boolean
  export_status:   string | null
  status:          string
  source_type?:    string | null
  // Kế hoạch VC tự sinh theo Kế hoạch xuất (03/08) — bị động: sửa ở nguồn, không sửa tay
  origin?:         string | null    // 'KHVC' = tự sinh theo Số xe của Kế hoạch xuất
  plan_dropped?:   boolean | null   // kế hoạch đã bỏ Số xe này → lệnh ngừng hiệu lực, khung giờ ĐÃ nhả
  plan_dropped_at?: string | null
  destination_warehouse_id?: string | null
  eta?:            string | null
  created_by:      string | null
  updated_by:      string | null
  created_at:      string
  updated_at:      string
  completed_at?:   string | null
  vehicle_slots:   TmsVehicleSlot[]
  /** STT dòng ảo của đơn CHƯA có xe nào (server tính cùng `TmsVehicleSlot.stt`) */
  stt_no_slot?:    number | null
}

// TMS – Foundation
export interface TmsVehicleType {
  id:         string
  code:       string
  name:       string
  is_active:  boolean
  box_length_mm?: number | null   // lòng thùng xe (mm) — cỡ TIÊU BIỂU của loại; cỡ THẬT khai ở từng biển số
  box_width_mm?:  number | null
  box_height_mm?: number | null
  // Xe chở hàng ĐÃ LÊN PALLET (26/08) — quyết định CÁCH VẼ sơ đồ xếp xe: bật = gom hàng lên pallet
  // rồi xếp pallet (sức chứa tính bằng chỗ pallet); tắt = xếp từng thùng như cũ.
  is_pallet_truck?: boolean | null
  // Điều vận (07/10): được ghép NHIỀU XE trên một thẻ — mặc định cho dòng xe con (con / kho đè được)
  allow_multi_vehicle?: boolean
  // Điều vận (08/10): xe tuyến liên tỉnh — đường vòng tối đa %; null = không ghép khác tỉnh; dòng xe con / kho đè được
  detour_pct?: number | string | null
  created_at?: string
  updated_at?: string
  created_by?: string | null
  updated_by?: string | null
}

export interface SlotTemplate {
  id:              string
  warehouse_id:    string
  vehicle_type_id: string
  vehicle_type?:   Pick<TmsVehicleType, 'id' | 'code' | 'name'>
  direction:       string | null
  cargo_type:      string
  day_of_week:     number   // 1=T2 … 6=T7
  time_from:       string
  time_to:         string
  max_vehicles:    number
  is_active:       boolean
  created_at?:     string
  updated_at?:     string
  created_by?:     string | null
  updated_by?:     string | null
}

export interface TransportCompany {
  id:            string
  code:          string
  name:          string
  type:          'ĐVVT' | 'NCC'
  alias_codes?:  string[] | null
  tender_required?: boolean        // ĐVVT cần phản hồi khi Điều vận chào chuyến (false = điều vận tự chốt, đổi tay)
  contact_name:  string | null
  contact_phone: string | null
  is_active:     boolean
  created_at?:   string
  updated_at?:   string
  created_by?:   string | null
  updated_by?:   string | null
}

export interface SupplierShelfLifeOverride {
  transport_company_id: string
  shelf_life_days:      number
}

export interface TmsVehicle {
  id:              string
  ncc_id:          string
  ncc?:            Pick<TransportCompany, 'id' | 'code' | 'name'>
  license_plate:   string
  vehicle_type_id: string
  vehicle_type?:   Pick<TmsVehicleType, 'id' | 'code' | 'name'> & { is_pallet_truck?: boolean | null }
  // Kích thước lòng thùng THẬT của CHIẾC xe này (26/08) — sơ đồ xếp xe tự điền khi chọn biển số.
  // Khai ở đây (không phải ở Loại xe) vì hai xe cùng loại vẫn có lòng thùng khác nhau.
  box_length_mm?:  number | null
  box_width_mm?:   number | null
  box_height_mm?:  number | null
  is_active:       boolean
  created_at?:     string
  updated_at?:     string
  created_by?:     string | null
  updated_by?:     string | null
}

// TMS — Gate Registration
export type GateStatus = 'REGISTERED' | 'CALLED' | 'IN' | 'COMPLETED'

export interface GateRegistration {
  id:                  string
  date:                string
  registration_number: number

  driver_name:         string | null
  phone:               string | null

  company_id:          string | null
  company_name_raw:    string | null

  vehicle_id:          string | null
  license_plate:       string | null

  direction:           'OUTBOUND' | 'INBOUND' | null
  warehouse_id:        string
  warehouse_type:      string | null
  vehicle_type:        string | null

  visit_group_id:      string | null  // gắn 2 chân của xe "kết hợp" (Nhập+Xuất cùng lượt)

  content:             string | null
  return_pallet:       boolean
  seal_number:         string | null
  notes:               string | null

  status:              GateStatus
  priority:            boolean

  registered_at:       string | null
  registered_by:       string | null
  called_at:           string | null
  called_by:           string | null
  entry_at:            string | null
  entry_by:            string | null
  exit_at:             string | null
  exit_by:             string | null

  load_capacity:       number | null

  tms_order_id:            string | null
  tms_vehicle_slot_id:     string | null
  tms_order_ids:           string | null  // comma-sep UUIDs, multi-order
  booking_order_code:      string | null  // comma-sep order codes
  booking_slot_from:       string | null
  booking_slot_to:         string | null
  booking_npp_names:       string | null  // comma-sep
  booking_gdo_refs:        string | null  // comma-sep
  booking_planned_boxes:   string | null  // comma-sep
  booking_planned_pallets: string | null  // comma-sep

  created_by:          string | null
  updated_by:          string | null
  created_at:          string
  updated_at:          string
}

export interface BookingSuggestion {
  tms_order_id:        string
  tms_vehicle_slot_id: string | null   // null = link theo kế hoạch (NCC chưa booking)
  order_code:          string   // comma-sep khi nhiều đơn/slot
  from_plan?:          boolean  // true = gợi ý từ KH nhập PENDING, không phải booking
  booking_slot_from:   string | null
  booking_slot_to:     string | null
  planned_boxes:       string | null   // comma-sep
  planned_pallets:     string | null   // comma-sep
  gdo_refs:            string | null   // comma-sep
  npp_names:           string | null   // comma-sep
  priority:            boolean
}

// WMS – Outbound
export type OutboundStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'PAUSED'

export interface OutboundScanEntry {
  id:                   string
  item_id:              string
  inventory_entry_id:   string | null
  pallet_code:          string
  cartons_scanned:      number
  is_loose_picking:     boolean
  loose_confirmed:      boolean
  loose_confirmed_at:   string | null
  scanned_by:           string | null
  scanned_by_emp?:      { id: string; name: string } | null
  scanned_at:           string
  pct_date:             number | null
  production_date:      string | null
  // LEGACY (dòng trước 14/08): MIN(NSX) trong kho lúc quét, chỉ đếm IN_STOCK/PARTIAL. KHÔNG ghi nữa.
  best_available_date:  string | null
  // Vết luân chuyển từ 14/08 — null ở dòng cũ hoặc khi thiếu NSX/HSD để kết luận
  rotation_principle?:       string | null
  rotation_violation?:       boolean | null
  rotation_best_date?:       string | null
  rotation_override_reason?: string | null
  carton_scans?:        { code: string; match: boolean; at?: string }[] | null  // mã THÙNG đính kèm (multiscan, truy vết)
}

export interface OutboundItem {
  id:                 string
  do_id:              string
  material_id:        string | null
  material_code_raw:  string | null
  material:           { id: string; material_code: string; short_name: string | null; custom_short_name: string | null; category?: string | null; cartons_per_pallet: number | null; warehouse_pallet_overrides?: WarehousePalletOverride[] | null; weight_kg: number | null; unit?: string | null; no_qr_tracking?: boolean; carton_length_mm?: number | null; carton_width_mm?: number | null; carton_height_mm?: number | null; max_stack_layers?: number | null; loose_stack_layers?: number | null; stack_on_top?: boolean; is_pallet_carrier?: boolean | null; pallet_color?: string | null; base_unit?: string | null; entry_unit?: string | null; units_per_carton?: number | null } | null
  cartons_ordered:    number
  od_refs?:           { od_number: string; od_item: string; qty_base?: number }[] | null   // liên kết dòng DO SAP (đơn upload) — rỗng = đơn tay
  boxes_display:      number
  weight:             number | null
  loose_picking:      number
  pallets_estimated:  number
  material_type:      string | null   // "Thành phẩm" | "POSM" | "Pallet Loscam"
  export_type:        string | null
  header_text:        string | null
  // Quy tắc lấy hàng theo date do THỦ KHO chốt (1c). NULL = chưa chốt ⇒ dòng KHÔNG sinh việc.
  date_rule?:         DateRule | null
  pinned_pallets?:    string[] | null
  batch_required:     string | null
  date_required:      number | null
  cs_responsible:     string | null
  cartons_scanned:    number
  status:             OutboundStatus
  scan_entries:       OutboundScanEntry[]
}

export interface OutboundDelivery {
  id:               string
  gdo_id:           string
  delivery_code:    string
  distributor_name: string | null
  status:           OutboundStatus
  items:            OutboundItem[]
  stop_seq?:        number | null   // 08/10 — thứ tự giao trên chuyến (từ điều vận); null = không có
}

export interface GDOItemBreakdown {
  material_code:    string
  material_name:    string | null
  distributor_name: string | null
  cartons:          number
  cartons_scanned:  number
  pallets:          number
}

export interface GDO {
  id:               string
  group_code:       string
  planned_date:     string
  delivery_date:    string
  warehouse_id:     string | null
  warehouse_type:   string | null
  warehouse?:       { id: string; code: string; name: string; inventory_mode?: string | null; work_mode?: string | null; require_weigh_on_start?: boolean; require_gate_on_start?: boolean } | null
  shipto_party?:     string | null
  transfer_status?:  string | null
  // 28/09 — kho nhận theo mối nối "khách trỏ kho" (BE tra, FE KHÔNG tự so mã/tên); gợi ý khi ship-to trông như kho WMS mà chưa trỏ
  dest_warehouse?:   { id: string; code: string; name: string; inventory_mode: string | null } | null
  unlinked_hint?:    { warehouse_id: string; warehouse_name: string; policy: 'WARN' | 'BLOCK' } | null
  dvvt:             string | null
  // Nguồn chuyến (02/08): 'SAP' = sinh từ VL06O+Kế hoạch xuất → phần KẾ HOẠCH khóa trên đơn,
  // sửa ở 2 tab nguồn; 'EXCEL'/'MANUAL'/'LEGACY' = sửa như cũ (kho không làm SAP)
  origin?:          string | null
  status:           OutboundStatus
  created_at:       string
  // List aggregates
  do_count?:        number
  distributor_names?: string[]
  delivery_codes?:  string[]
  export_type?:     string | null
  total_cartons?:      number
  total_cartons_noqr?: number
  total_loose?:     number
  total_pallets?:   number
  // BASE UNIT: tổng base thô + đơn vị khai báo (chỉ khi mọi mã CÙNG đơn vị) → hiện "thùng + base"
  total_cartons_base?: number
  total_noqr_base?:    number
  total_loose_base?:   number
  qty_unit?: { base_unit: string | null; entry_unit: string | null; units_per_carton: number | null; id?: string | null } | null
  // 27/11: tổng theo TỪNG đơn vị chính (thùng / kg / cái) — không cộng thùng với kg (qtyTotalsByUnit)
  qty_by_unit?: { unit: string; qty: number }[]
  qty_by_unit_noqr?: { unit: string; qty: number }[]
  item_breakdown?:  GDOItemBreakdown[]
  // Dòng xe CON (mã SAP) + tải + cước dự tính (đợt 1 TMS điều vận, 23/09) — enrich từ listGDOs / cột trên GDO
  vehicle_model_id?: string | null
  vehicle_model?: { id: string; sap_code: string; name: string; capacity_mode: string | null; max_pallets: number | null; max_tons: number | string | null; tariff_unit: string | null; underload_pct: number | null } | null
  load?: { pallets: number | null; tons: number | null; incomplete: number; basis: 'PALLET' | 'TON' | null; used: number | null; cap: number | null; pct: number | null; underload: boolean | null; underload_pct: number } | null
  freight_estimated?: number | string | null
  freight_tariff_id?: string | null
  freight_detail?: {
    computed_at: string; basis: 'PLAN' | 'ACTUAL'; unit: 'PER_PALLET' | 'PER_TRIP' | null
    total: number | null; base: number | null; billed_pallets: number | null
    surcharges: { kind: string; per: string; unit_amount: number; qty: number; total: number }[]
    ward: string | null; wards: string[]; stops: number; pallets: number | null; tons: number | null; incomplete: number
    reason: string | null
  } | null
  // Workflow fields
  assigned_at?:        string | null
  assigned_by?:        string | null
  started_at?:         string | null
  last_scanned_at?:    string | null
  scan_completed_at?:  string | null
  completed_at?:       string | null
  license_plate?:      string | null
  // Loại xe DỰ KIẾN theo kế hoạch vận chuyển (getGDO trả khi chuyến CHƯA gắn biển số) — sơ đồ
  // xếp xe dùng để biết vẽ XE PALLET hay xe thường lúc còn đang lên kế hoạch
  planned_vehicle_type?: string | null
  container_number?:   string | null
  exporter_name?:      string | null
  loader_name?:        string | null
  forklift_driver_id?:    string | null
  forklift_driver_names?: string | null
  forklift_driver?:       { id: string; name: string } | null
  // Liên kết chuyến xe ở Đăng ký cổng (1 chuyến = 1 lượt xe đã vào) — phục vụ báo cáo per-chuyến
  gate_registration_id?:  string | null
  gate_registration?:     { id: string; registration_number: number; date: string; license_plate: string | null; status: string; direction: string; entry_at?: string | null; exit_at?: string | null } | null
  // CỬA XUẤT chuyến đậu (09/09, Directed Work đợt 1a): chọn lúc Bắt đầu khi kho có cửa trên Sơ đồ kho; cửa có
  // số xe tối đa. Giữ lại sau Hoàn thành (báo cáo) — suất cửa tính theo status IN_PROGRESS/PAUSED.
  dock_location_id?:      string | null
  dock_assigned_at?:      string | null
  dock?:                  { id: string; location_code: string; row: string | null; kind: string; dock_capacity: number | null } | null
  // Ô tổng kế hoạch lấy hàng (Directed Work 1c) — null khi kho chạy Thủ công (không có việc nào)
  tasks_summary?:         { total: number; pending: number; done: number; to_lower: number; to_move: number; skipped: number } | null
  // Cảnh báo trả kèm response Bắt đầu: lập kế hoạch hỏng / còn dòng chưa chốt %Date
  plan_warning?:          string | null
  plan_unset_items?:      number
  forklift_driver_ids?:   string[] | null
  // Audit
  updated_at?:     string | null
  created_by?:     string | null
  updated_by?:     string | null
  // Detail
  delivery_orders?: OutboundDelivery[]
  // Xuất: Kho/Loại kho có bắt multiscan tem thùng sau khi quét pallet không (getGDO tính, Kho đè Loại kho)
  carton_scan_enabled?: boolean
  // Kho chọn "Bắt buộc quét đủ thùng" → BE chặn Hoàn thành chuyến khi pallet thiếu tem (15/07)
  carton_scan_require_full?: boolean
  /** 24/10 — câu cổng SAP (DO bị SAP bỏ / thay · việc Cần xử lý) khi chuyến chưa xong; null = không vướng. Chỉ GET chi tiết trả. */
  sap_issue?: string | null
  // Gate cân xe (01/08): duyệt bỏ qua cân + phiếu cân gắn chuyến + ước tính KL hàng (đối chiếu net cân)
  weigh_waived_at?:     string | null   // duyệt bỏ qua RULE 2 (cân)
  weigh_waived_by?:     string | null
  weigh_waive_reason?:  string | null
  gate_waived_at?:      string | null   // duyệt bỏ qua RULE 1 (đăng ký cổng) — biển số thành tùy chọn
  gate_waived_by?:      string | null
  gate_waive_reason?:   string | null
  weigh_tickets?: {
    id: string; ticket_no: string | null; weigh_date: string | null; license_plate: string | null
    tare_kg: number | null; gross_kg: number | null; net_kg: number | null
    is_complete: boolean; in_time: string | null; out_time: string | null
  }[]
  weight_estimate?: { gdo_id: string; kg_planned: number | null; kg_actual: number | null; items_total: number; items_missing: number } | null
  // CHUYẾN BẤT ĐỘNG (03/08) — hiện trên màn nhưng không thao tác được, chỉ xem + xem lịch sử:
  awaiting_sap?:  boolean | null   // còn DO chưa có dữ liệu VL06O (tự tắt khi VL06O về)
  awaiting_dos?:  string[] | null  // DO đang chờ (hiện trong cảnh báo)
  plan_dropped?:  boolean | null   // Kế hoạch xuất không còn Số xe này (tự bật lại khi kế hoạch có lại)
}

// Tình trạng một cửa xuất/nhập của kho (RPC warehouse_docks_status) — ô chọn cửa lúc Bắt đầu + lớp phủ Cửa trên Sơ đồ kho
export interface DockStatus {
  id: string; location_code: string; name: string; kind: 'DOCK_OUT' | 'DOCK_IN'
  capacity: number | null          // null = không giới hạn
  occupied: number                 // số XE đang chiếm (cùng biển = 1 xe)
  serve_categories: string[]       // Loại kho cửa phục vụ; RỖNG = mọi loại (10/09)
  // `vehicle_type` + `container_number` (10/09): sơ đồ 3D vẽ XE CONTAINER khác XE TẢI — loại xe không
  // nằm trên chuyến, RPC tra hộ (biển số → Vehicle → VehicleType, chưa gắn biển thì lấy ở lệnh VC).
  vehicles: { gdo_id: string; group_code: string; license_plate: string | null; status: string; dock_assigned_at: string | null; started_at: string | null; vehicle_type?: string | null; container_number?: string | null }[]
  grid_x: number | null; grid_y: number | null
}

// ─── VIỆC CẦN LÀM (Directed Work 1c, 10/09) ────────────────────────────────────────────────────
// Một DÒNG BẢNG = một NHÓM việc gom theo VỊ TRÍ (xe nâng không quét tem, họ đi theo ô) ở bảng
// Cần hạ / Cần đưa ra; ở bảng Sắp quét thì mỗi dòng là một pallet vì thủ kho quét theo tem.
export interface DirectedRow {
  group_key: string
  task_ids: string[]
  seq: number
  gdo_id: string
  group_code: string | null
  license_plate: string | null
  started_at: string | null
  delivery_date: string | null    // ngày chuyến — để tách việc hôm nay với chuyến cũ còn dở
  dock_name: string | null
  // FILL = dòng lệnh fill kho lẻ, KHÔNG phải `wms_tasks` (16/09 — user: "hạ hàng phải xem ở Cần hạ
  // rồi lại bật Fill hàng lên, mở nhiều chỗ quá"). Bổ sung hàng xuống ô nhặt là một LOẠI việc hạ
  // trong cùng hàng đợi, đúng cách Manhattan/SAP EWM làm; trang Fill hàng còn lại cho người ra lệnh.
  // Dòng FILL có `task_ids` rỗng + `can_confirm=false`: nó ghi tồn thật nên chỉ đóng bằng QUÉT TEM.
  kind: 'PICK' | 'LOOSE_FEED' | 'FILL'
  item_id?: string | null          // dòng hàng (14/09) — tab Sắp quét: lối "Trừ tồn nhặt lẻ" trỏ thẳng dòng hàng
  current_code: string | null      // VỊ TRÍ HIỆN TẠI của pallet — kể cả đang trên kệ (user chốt 10/09)
  from_code: string | null
  level_no: number | null
  to_code: string | null
  to_name: string | null
  drop_name: string | null
  dist_cells: number | null
  n_pallets: number
  // PALLET TƯƠNG ĐƯƠNG (14/09): lệnh = "lấy N pallet ở ô X"; tem ghim chỉ là gợi ý
  n_done?: number                  // đã quét mấy pallet trong nhóm (Sắp quét gom theo ô)
  n_equiv?: number                 // pallet trong ô cùng mã + cùng NSX với pallet ghim — lấy cái nào cũng được
  cell_ndates?: number             // ô có mấy NSX khác nhau của mã đó — > 1 thì phải nói rõ NSX
  qty_base: number
  // Pallet lấy MỘT PHẦN (12/09): thủ kho phải biết lấy bao nhiêu thùng — kèm đơn vị của mã để in qtyLabel
  is_partial: boolean
  units_per_carton: number | null
  entry_unit: string | null
  base_unit: string | null
  material_codes: (string | null)[]
  // CẶP id+mã dựng trong SQL (12/09) — nút "Tồn" cần material_id, mà hai mảng agg rời nhau không
  // bảo đảm cùng thứ tự nên ghép theo chỉ số sẽ tra nhầm mã ở ô chứa nhiều mã
  materials: { id: string; code: string | null }[]
  // Loại kho của (các) mã trong dòng — BE ghép ở TS (17/09) để lọc theo khu; mảng vì ô có thể nhiều mã
  categories?: string[]
  material_name: string | null
  pallet_codes: (string | null)[]
  needs_lower: boolean
  waiting_lower: boolean           // chưa hạ ⇒ xe chuyển thấy dòng mờ, chưa bấm được
  // Việc BỊ BỎ (12/09): thủ kho quét pallet khác / chuyến khác lấy trước — vẫn trả về để nói lý do,
  // không để việc biến mất không lời (xe hạ đã hạ pallet đó xuống rồi)
  skipped: boolean
  skip_reason: string | null
  // NHẬN việc chung (12/09) — khoá mềm 10 phút; claimed_by = Employee.id
  claim_active: boolean
  claimed_by: string | null
  claimed_by_name: string | null
  // GIỜ nhận (17/09, user: "phải biết được ai là người nhận, nhận lúc nào") — khoá mềm tự nhả sau
  // 10 phút, không nói ra thì việc rời tay người ta mà không ai hiểu vì sao
  claimed_at?: string | null
  // Người được GÁN làm xe chuyển của chuyến (gán lúc Bắt đầu) — chuỗi nối bằng dấu phẩy. Nền cho
  // switch Phạm vi "Của tôi / Tất cả" ở bảng Cần đưa ra: lọc tại chỗ, đếm được CẢ HAI phía.
  driver_ids?: string | null
  // Kho KHÔNG có xe hạ riêng: dòng chờ hạ ở bảng xe chuyển là MỘT việc "Hạ & đưa ra"
  combined_lower: boolean
  stage_done: boolean              // xong Ở CHẶNG NÀY ⇒ gạch ngang, vẫn ở lại bảng
  all_scanned: boolean
  last_at: string | null
  done_by_name: string | null
  can_confirm: boolean
  // ── Thông tin để TRẢ LỜI TẠI CHỖ (13/09) ─────────────────────────────────────────────────────
  // TỪNG pallet của nhóm + nguyên liệu thô để tính %Date bằng `computePctDate` (luật một nguồn —
  // KHÔNG tính trong SQL). Đo staging 13/09: 16/18 việc đang chờ có ô chứa NHIỀU pallet cùng mã
  // (nhiều nhất 13), 8/18 ca các pallet đó khác NSX ⇒ "lấy cái nào" là câu hỏi thật, không lý thuyết.
  pallets: DirectedPallet[]
  date_rules: DateRule[]          // yêu cầu date của (các) dòng đơn trong nhóm — thường đúng 1
  date_required: number | null    // mức % kế thừa từ VL06O khi chưa ai chốt tay
  // 08/10: pallet ghim (chưa làm) còn đạt mức date của dòng đơn không — BE đo bằng luật của cửa quét; false = đã tụt dưới mức
  // (việc treo lâu), thẻ phải tô ĐỎ chứ không theo thang %Date chung. null = dòng không đòi mức / không còn pallet chưa làm
  date_ok?: boolean | null
  customer_name: string | null    // NƠI NHẬN — người lấy hàng phải biết đang phục vụ ai
  do_codes: string | null
  cs_note: string | null          // ghi chú CS nguyên văn (máy không đọc, người đọc)
  // ── chỉ có ở dòng kind='FILL' ──
  fill_task_id?: string
  fill_order_id?: string
  fill_order_code?: string | null
  fill_required_date?: string | null   // NSX của lô phải hạ (lệnh fill chỉ định theo DATE, không ghim tem)
  // Lệnh fill giao cả ngày cho một người ⇒ dòng RIÊNG trong rổ chung; cửa quét 409 NOT_YOUR_TASK với
  // người khác (chỉ ai có `fill.assign` mới nhận lại được) nên bảng phải nói trước, đừng để bấm rồi mới biết
  fill_assignee_id?: string | null
  fill_assignee_name?: string | null
  fill_auto?: boolean                  // lệnh do hệ thống tự đặt theo nhu cầu trong ngày
}
// Một pallet trong nhóm việc. `mat_*` = shelflife của MÃ (và ngoại lệ theo NCC) — cặp với
// `production_date`/`expiry_date`/`shelf_life_days` của LÔ để `computePctDate` cho ra đúng con số
// mà trang Tồn kho đang hiện. Đo 13/09: 0/19.527 pallet tồn có shelflife riêng ⇒ đường đi thực tế
// là NSX + shelflife của mã.
export interface DirectedPallet {
  task_id: string
  code: string | null
  material_code: string | null
  qty_base: number
  is_partial: boolean
  level_no: number | null
  loc_code: string | null
  production_date: string | null
  expiry_date: string | null
  shelf_life_days: number | null
  ncc_id: string | null
  mat_shelf_days: number | null
  mat_overrides: { transport_company_id: string; shelf_life_days: number }[] | null
  done: boolean
  skipped: boolean
}
// Hồ sơ chuyến — tiến độ đếm theo DÒNG HÀNG, không cộng thùng cross-mã (luật base-unit)
export interface DirectedTrip {
  gdo_id: string
  group_code: string | null
  license_plate: string | null
  dock_name: string | null
  started_at: string | null
  delivery_date: string | null
  customers: string | null
  n_do: number
  lines_total: number
  lines_done: number
  lines_unset: number
  tasks_pending: number
  tasks_done: number
}
export interface DirectedBoard {
  rows: DirectedRow[]
  // `to_lower`/`to_move` ĐÃ gồm phần lệnh fill (đếm theo PALLET như mọi ô khác) để badge trên tab
  // đúng ở mọi chỗ đang đứng; `fill_pending` tách riêng cho ai cần biết phần nào là fill
  totals: { pending?: number; done?: number; skipped?: number; to_lower?: number; to_move?: number; trips?: number; fill_pending?: number }
  settings?: { separate_lowering_forklift?: boolean; cross_trip_pick_radius?: number }
  trips?: DirectedTrip[]
  auto_replanned?: number     // số chuyến vừa được máy sắp lại theo tồn mới ngay trước lần tải này (14/09)
  fill_rows?: number          // số dòng lệnh fill kho lẻ đang nằm chung bảng này (16/09)
  // Máy vừa tự đặt / thu hồi lệnh fill hàng nhặt lẻ ngay trước lần tải này (15/09)
  auto_fill?: { created: number; recalled: number; order_code: string | null }
  // Dòng đơn CHƯA CHỐT %Date ⇒ không có việc nào — phải nói ra, không im lặng
  // 14/09 mang thêm mã/quy cách/NPP để mở SetDateRuleSheet ngay tại trang ("Khai ngay")
  unset_items: {
    gdo_id: string; group_code: string | null; item_id: string; material_code: string | null; remaining: number
    note: string | null; delivery_date: string | null
    material_id?: string | null; material_name?: string | null; material_category?: string | null
    units_per_carton?: number | null; entry_unit?: string | null; base_unit?: string | null
    customer_name?: string | null
  }[]
}
// HỘP VIỆC theo người (đợt C, 12/09) — mọi nguồn việc (chuyến · fill · slotting · chuyển kho · date · DO SAP)
// về cùng một hình dạng, chia 3 vùng: Của tôi · Việc chung của kho · Đang chờ người khác
export interface WorkInboxRow {
  zone: 'MINE' | 'SHARED' | 'WAITING'
  source: string          // TRIP · CLAIM · FILL · LOWER · FILL_OPEN · SLOTTING · TRANSFER · DATE · RECONCILE · TRIP_WAIT · OTHER_CLAIM
  key: string
  warehouse_id: string
  wh_name: string | null
  title: string
  sub: string | null
  n: number
  link: string            // '' = chỉ xem (đang chờ người khác, mình không có quyền làm)
}
export interface WorkInbox {
  mine: WorkInboxRow[]; shared: WorkInboxRow[]; waiting: WorkInboxRow[]
  counts: { mine: number; shared: number; waiting: number }
  auto_replanned?: number     // số chuyến máy vừa sắp lại theo tồn mới ngay trong lượt tải này (08/10)
  auto_fill?: { created: number; recalled: number; order_code: string | null }   // máy vừa tự ra / thu hồi lệnh fill (08/10)
}
export interface DirectedSupervision {
  live: { gdo_id: string; group_code: string | null; license_plate: string | null; dock_name: string | null; started_at: string | null
          pending: number; waiting_lower: number; done: number; oldest_wait_min: number | null; claimers: string | null; drivers: string | null }[]
  by_person: { name: string; lowered: number; moved: number; done: number }[]
  by_day: { day: string; done: number; skipped_other: number; adherence_pct: number | null }[]
  lead_time: { lower_to_move_min: number | null; move_to_scan_min: number | null; sample: number }
  since: string
  days: number
}
// SPLIT = một dòng đơn nhiều mức date theo SỐ LƯỢNG ("250 thùng date 60, 30 thùng date 90")
// MIN_DAYS = "còn tối thiểu N ngày" (11/09). Với hàng hạn ngắn thì % không diễn đạt nổi: FG02 hạn
// 45–60 ngày nên "còn ≥ 35 ngày" ra 77,8 % trên mã này và 58,3 % trên mã kia.
export type SimpleRuleKind = 'FEFO' | 'MIN_PCT' | 'MIN_DAYS' | 'EXACT'
export type DateRuleKind = SimpleRuleKind | 'SPLIT'
export interface DateRulePart { qty_base: number; kind: SimpleRuleKind; value?: string | number | null }
export type DateRuleSource = 'MANUAL' | 'CUSTOMER' | 'CHANNEL' | 'SYSTEM'
export interface DateRule {
  kind: DateRuleKind
  value?: string | number | null
  parts?: DateRulePart[]
  set_by?: string | null; set_at?: string | null
  // AI ĐẶT quy tắc (11/09): người khai tay · máy áp theo Khách hàng/Kênh · hệ thống tự đặt.
  // Thiếu khoá = MANUAL (mọi dòng khai trước 11/09 đều do người khai).
  source?: DateRuleSource | null
  // Cờ "cần xem" — chỉ NHẮC, không chặn:
  //   NO_STOCK     = lúc máy áp, kho không còn pallet nào đạt mức này
  //   BELOW_MASTER = %Date của VL06O quy ra ngày còn thấp hơn mức khách đã khai
  review?: 'NO_STOCK' | 'BELOW_MASTER' | null
  // Vì sao HỆ THỐNG tự đặt (chỉ đi kèm source = 'SYSTEM'): mã không đo được date
  reason?: 'NO_SHELF_LIFE' | null
}

// 1 dòng lịch sử của chuyến (nút "Thông tin") — gộp nhật ký kế hoạch + thay đổi từ SAP
export interface OutboundEvent {
  id: string
  event_type: string
  source: 'PLAN' | 'SAP' | 'USER' | 'SYSTEM' | string
  actor: string | null
  do_number: string | null
  material_code: string | null
  old_value: string | null
  new_value: string | null
  detail: string
  created_at: string
}
