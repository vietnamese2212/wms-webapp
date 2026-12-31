import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

interface OutboundFilters {
  search: string
  dateFrom: string
  dateTo: string
  filterTypes: string[]
  filterDvvts: string[]
  filterNpps: string[]
  filterMaterials: string[]
  warehouseId: string
  filterWarehouseTypes: string[]
  filterStatuses: string[]
  page: number        // phân trang server (28/07) — mọi filter đổi phải reset page: 1
  pageSize: number
}
interface OutboundPrepareFilters {
  date: string
  warehouseId: string
}
interface InboundFilters {
  search: string
  dateFrom: string
  dateTo: string
  filterShiftIds: string[]
  filterSourceTypes: string[]
  warehouseId: string
  materialCategory: string
  filterMaterials: string[]
  filterCycles: string[]
  filterMachines: string[]
  importerSearch: string
  page: number        // phân trang server (27/07) — mọi filter đổi phải reset page: 1
  pageSize: number
}
interface InventoryFilters {
  search: string
  warehouseIds: string[]
  materialCategories: string[]
  filterLocations: string[]
  filterMaterialIds: string[]
  qaStatusIds: string[]
  status: string
  page: number
  pageSize: number
  manufacturerId: string
  filterCycles: string[]
  filterMachines: string[]
  filterNmsx: string[]
  nccIds: string[]
  datePctRanges: string[]
  importDateFrom: string   // lọc theo NGÀY NHẬP KHO (import_date), khác Ngày SX
  importDateTo: string
}
interface LoosePickingFilters {
  warehouseId: string
  dateFrom: string
  dateTo: string
  search: string
  filterDvvts: string[]
  filterNpps: string[]
  filterWarehouseTypes: string[]
  filterTypes: string[]
  page: number
  pageSize: number
}
export interface ScanLogFilters {
  from_date: string
  to_date: string
  warehouses: string[]
  material_category: string
  group_code: string
  distributor: string
  delivery_code: string
  pallet_code: string
  materials: string[]
  machines: string[]
  cycles: string[]
  scanner_name: string
  nmsx: string[]
  rotation: string   // '' = tất cả · 'BAD' = chỉ lượt lấy SAI thứ tự luân chuyển · 'OK' = chỉ đúng
  search: string   // SEARCH TỔNG (bypass Kho/Loại kho) — QR pallet/thùng, NPP, tên/mã hàng…
}
export interface ControlTowerFilters {
  warehouse_ids: string[]     // kho đang giám sát (rỗng = mọi kho trong scope)
  categories: string[]        // Loại kho (rỗng = mọi loại trong scope)
  material_codes: string[]    // soi đích danh mã hàng (2 khối hàng-theo-mã)
}
export interface WeighTicketFilters {
  from_date: string
  to_date: string
  direction: string     // '' | 'Cân Xuất' | 'Cân Nhập'
  match_state: string   // '' | 'matched' | 'unmatched' | 'pending'
  warehouse_ids: string[]  // kho của trạm cân (nhiều kho tích hợp sau này)
  search: string
}
export type FlagMode = '' | 'yes' | 'no'
interface LocationsFilters {
  search: string
  warehouseId: string
  catFilter: string
  zoneFilter: string[]      // Khu vực kho (sub_code) — đổi Kho thì reset (khu thuộc kho)
  statusFilter: string[]
  // Hai cờ vị trí, mỗi cờ 3 trạng thái: '' = không lọc · 'yes' = có cờ · 'no' = chưa có cờ.
  // (Đổi tên khỏi flagFilter/pickFaceFilter cũ kiểu boolean — tên mới để giá trị đã nhớ của
  // phiên cũ không bị đọc nhầm thành 'yes'/'no'.)
  flagMode: FlagMode        // requires_stocktake — cần check hàng ngày
  pickFaceMode: FlagMode    // is_pick_face — vị trí nhặt lẻ
  noInMode: FlagMode        // slot_no_in — không đưa hàng vào (kho tạm/ngoài đường)
  noOutMode: FlagMode       // slot_no_out — không lấy hàng đi (hàng kẹt)
  page: number
  pageSize: number
  // Tab trang Vị trí kho (21/09, user: "Sơ đồ kho là một tab của Vị trí thì hợp lý hơn"): 'list' danh mục · 'map' bản vẽ
  tab: 'list' | 'map'
}
export type StocktakeView = 'problem' | 'flagged' | 'unchecked' | 'checked' | 'all'
interface StocktakeFilters {
  warehouseId: string
  category: string
  locationId: string
  requiresOnly: boolean
}
interface StocktakeSummaryFilters {
  warehouseId: string
  category: string
  locationIds: string[]
  requiresOnly: boolean
  view: StocktakeView
  page: number
  pageSize: number
}
interface StocktakeHistoryFilters {
  warehouseId: string
  category: string
  locationIds: string[]
  requiresOnly: boolean   // "Chỉ vị trí cần check" — giới hạn vào vị trí đã gắn cờ
  dateFrom: string   // Ngày kiểm (mặc định 7 ngày gần nhất)
  dateTo: string
  search: string
  page: number
  pageSize: number
}
// Tab Lịch sử của màn Chuyển vị trí quét QR (20/08)
interface MoveLogFilters {
  warehouseId: string
  category: string
  dateFrom: string   // Ngày chuyển (mặc định 7 ngày gần nhất)
  dateTo: string
  search: string
  page: number
  pageSize: number
}
interface GateRegistrationFilters {
  fDate: string
  fDateTo: string
  fWarehouse: string
  fWarehouseType: string
  fVehicleTypes: string[]
  fCompany: string
  fDirection: string
  fStatus: string
}
interface MaterialsFilters {
  search: string
  catFilter: string[]
  statusFilter: string[]
  qrFilter: string[]
  dqFilter: string[]   // chất lượng dữ liệu: 'incomplete' (thiếu thông tin) | 'dup' (trùng tên)
  dimsFilter: string[]  // kích thước thùng: 'has_dims' | 'no_dims' (sơ đồ xếp xe cần D×R×C)
  flagsFilter: string[] // cờ đặc biệt: 'non_stock' | 'pallet_carrier' | 'stack_on_top'
  ratioFilter?: string[] // quy đổi "1 KG = ? L" của bán thành phẩm: 'none' | '0.9' …
  page: number
  pageSize: number
}
// Khách hàng / Nơi nhận (11/09) — danh mục nuôi %Date tự động
interface CustomersFilters {
  search: string
  channel: string[]
  hasChannel: '' | '1' | '0'
  warehouseId: string
  active: '' | '1' | '0'
  // Đã khai mức quy định date chưa (đợt 2) — chỗ để tìm ra ai còn sót
  hasRule: '' | '1' | '0'
  tab: 'list' | 'channels'
  page: number
  pageSize: number
}
// Nhà cung cấp · Đơn vị vận tải (30/12) — hai trang, cùng bộ lọc
interface CompanyFilters { search: string; active: '' | '1' | '0'; page: number; pageSize: number }
interface InboundReportFilters {
  dateFrom: string
  dateTo: string
  warehouseId: string
  selCategories: string[]
}
interface AssignmentFilters {
  search: string
  warehouseId: string
  layoutId: string
  dateFrom: string
}
interface TmsBookingsFilters {
  search: string
  dateFrom: string
  dateTo: string
  warehouseId: string
  loaiKho: string[]
  loaiXe: string[]
  huong: string[]
  dvvt: string[]
  khungGio: string[]
  tab: 'main' | 'transfer'
  page: number
  pageSize: number
}
interface TmsTransferFilters {
  search: string
  dateFrom: string
  dateTo: string
  khoXuat: string[]
  khoNhan: string[]
}
interface UserAdminFilters {
  search: string
  warehouseId: string
  deptId: string
  jtId: string
  status: 'active' | 'hidden' | 'all'
  jtDept: string          // tab Chức danh: lọc theo phòng ban
  page: number
  pageSize: number
  // tab Nhật ký quản trị (03/09)
  auditAction: string; auditSearch: string; auditFrom: string; auditTo: string; auditPage: number; auditPageSize: number
}
interface AttendanceTeamFilters {
  view: 'matrix' | 'raw'
  warehouseId: string
  deptId: string
  jt: string
  q: string
  status: 'all' | 'done' | 'missing'
  from: string
  to: string
  page: number
  pageSize: number
}
interface AttendanceMyFilters {
  from: string
}
interface LeaveFilters {
  warehouseId: string
  deptId: string
  jt: string
  status: string
  from: string
  to: string
  page: number
  pageSize: number
}
interface SlottingFilters {
  warehouseId: string
  categories: string[]
  days: number                    // cửa sổ phân tích ABC: 30/60/90 ngày (dùng ở mức Hard)
  level: 'EASY' | 'NORMAL' | 'HARD'      // mức độ slotting (filter — user chốt không cài trên kho)
  principle: 'FIFO' | 'FEFO' | 'LIFO'    // nguyên tắc xuất → hướng dồn theo date
  palletKind: 'FULL' | 'PARTIAL' | 'ALL' // FULL = chỉ hàng chẵn (pallet nguyên — user 18/07: "hầu hết chỉ dồn hàng chẵn")
  tab: 'analysis' | 'plans' | 'config'
}
// Sơ đồ kho (08/09): bản vẽ theo MỘT kho; lớp phủ = cách tô màu ô; khu = làm nổi các khu đang chọn
interface WarehouseMapFilters {
  warehouseId: string
  zones: string[]
  overlay: 'stock' | 'path' | 'none'
}
// Việc cần làm (Directed Work 1c, 10/09) — 3 bảng theo vai. `mine` = chỉ việc của chuyến mình được
// giao lái xe nâng chuyển; `hideDone` = ẩn dòng đã xong (mặc định HIỆN — user chốt "phòng bị quên").
interface DateRuleFilters {
  from: string; to: string
  warehouseId: string
  state: '' | 'SET' | 'UNSET'
  search: string
  // NGUỒN quy tắc (11/09): MANUAL | CUSTOMER | CHANNEL | SYSTEM | SAP | UNSET | REVIEW
  source: string[]
  // LOẠI HÀNG của mã (đợt 2) — trục thứ hai của mức, khác Loại kho mà CHUYẾN chở
  matCategory: string[]
  // KIỂU quy định: MIN_PCT | MIN_DAYS | FEFO | EXACT | SPLIT
  kind: string[]
  // KÊNH của khách (20/10) — '__NO_CHANNEL__' = chưa có khách / chưa phân kênh
  channel: string[]
  page: number; pageSize: number
}

interface DirectedWorkFilters {
  warehouseId: string
  tab: 'INBOX' | 'LOWER' | 'MOVE' | 'SCAN'   // INBOX = hộp việc theo người (đợt C, 12/09) — mặc định cho người mới
  gdoId: string
  mine: boolean
  // Phạm vi của bảng "Cần hạ" (17/09, user: "tại sao k tạo switch việc chung, việc riêng"): rổ việc
  // hạ là CHUNG toàn kho, nhưng trong đó có hai loại việc riêng — việc ai đó đã bấm "Nhận" (giữ mềm
  // 10 phút) và dòng lệnh fill đã giao tên (giữ cả ngày). Bảng "Cần đưa ra" có bộ lọc riêng (`mine`,
  // lọc ở BE theo người được gán lúc Bắt đầu chuyến) nên KHÔNG dùng chung field này.
  scope: 'all' | 'mine' | 'free'
  cats: string[]            // lọc Loại kho của mã trong dòng việc (17/09) — chọn NHIỀU loại
  hideDone: boolean
}
interface DashboardFilters {
  warehouseId: string   // '' = tất cả kho trong scope
  // Khoảng ngày của tab NĂNG SUẤT (27/08) — '' = để component lấy mặc định THÁNG NÀY.
  // Không lưu sẵn ngày cụ thể: app mở qua tháng mới mà nhớ tháng cũ thì user tưởng mất số liệu.
  prodFrom: string
  prodTo: string
  // Khoảng ngày của tab DỊCH VỤ (28/08) — để RIÊNG với tab Năng suất: hai tab hỏi hai câu khác
  // nhau, dùng chung một khoảng thì đổi bên này lại đổi luôn bên kia mà người dùng không ngờ.
  svcFrom: string
  svcTo: string
  // Tab KPI (08/09): khoảng ngày riêng + CHU KỲ biểu đồ ('day'|'week'|'month'|'year') + chế độ so kỳ
  // ('' | 'prev' | 'yoy') + nhóm KPI đang xem bảng theo kho. from/to luôn là ngày YYYY-MM-DD; ô chọn
  // tuần/tháng/năm chỉ là cách nhập, được quy về ngày đầu/cuối kỳ.
  kpiFrom: string
  kpiTo: string
  kpiGrain: string
  kpiCompare: string
  kpiGroup: string
  kpiFocus: string          // KPI đang soi ở biểu đồ Xu hướng + So sánh kho của tab KPI
}
// Fill hàng phục vụ nhặt lẻ: đề xuất theo NGÀY XUẤT của kho, lệnh fill, kết quả theo người
interface FillFilters {
  warehouseId: string
  date: string                                   // ngày xuất đang xem (tab Đề xuất)
  tab: 'demand' | 'tasks' | 'report'
  search: string
  status: string[]                               // lọc trạng thái lệnh (tab Lệnh fill)
  mine: boolean                                  // chỉ việc được giao cho tôi
  onlyShort: boolean                             // tab Đề xuất: chỉ mã đang THIẾU
  cats: string[]                                 // tab Đề xuất: lọc Loại kho của mã
  reportFrom: string
  reportTo: string
  // tab Lệnh fill: khoảng NGÀY XUẤT của lệnh (lệnh = sổ của một ngày nên đây là bộ lọc chính; rỗng = mọi ngày)
  ordersFrom: string
  ordersTo: string
  page: number
  pageSize: number
}
interface StocktakeCycleFilters {
  search: string
  warehouseId: string    // bắt buộc chọn kho mới tải (như Slotting)
  cats: string[]         // Loại kho
  abc: string[]          // hạng A/B/C — [] = tất cả
  dueOnly: boolean       // chỉ mã đến hạn/quá hạn (mặc định bật)
}
interface AlertFilters {
  tab: 'personal' | 'general' | 'thresholds'   // Cá nhân (mọi user) | Thông báo chung (alerts.view) | Cài đặt ngưỡng (manage_system)
  search: string
  warehouseId: string    // '' = mọi kho trong scope
  rules: string[]        // loại cảnh báo (EXPIRY/GATE_DWELL/…) — [] = tất cả
  severity: string[]     // CRITICAL/WARNING — [] = cả hai
  status: string         // open (mặc định) | acked | resolved | all
}
interface ProductionFilters {   // trang Mẻ chế biến (MES 14/11) — kho cha ⇒ gồm các kho phụ trực thuộc (BE)
  search: string
  warehouseId: string    // '' = mọi kho trong scope
  dateFrom: string
  dateTo: string
  stage: string          // '' | tình trạng mẻ (18/11 — mes_batch_stage: wait_lead · wait_qa · working · filled · released · rejected · cancelled · new)
  page: number
  pageSize: number
}
interface ProductionTanksFilters {   // trang Bồn (MES 14/11)
  warehouseId: string
  showInactive: boolean
  /** 17/11: 'map' = sơ đồ bồn 2D (mặc định) · 'table' = bảng */
  view: 'map' | 'table'
}
interface ProductionReportFilters {   // trang Báo cáo NVL: Tổng quan (22/11, mặc định) · Theo chu kỳ (18/11 f) · Dữ liệu thô (18/11 g) · Đếm tồn theo ca
  /** tab cấp trang — tên mới "rtab" (trước là "tab") để ai đã nhớ tab cũ cũng mở vào Tổng quan một lần */
  rtab: 'dash' | 'cycle' | 'raw' | 'shift' | 'variance'
  /** 1/12: tháng SX của chu kỳ đang xem ('' = tháng mới nhất có chu kỳ đó) — chu kỳ lặp lại mỗi tháng */
  cyclePeriod: string
  /** tab Chênh lệch tồn (25/11): khoảng ngày ('' = đầu tháng → hôm nay) · khung xem theo mã / hàng đang chặn / từng tác động */
  varFrom: string
  varTo: string
  varView: 'mat' | 'blocks' | 'events'
  /** Tổng quan: kỳ xem THEO LỊCH (23/11) quanh mốc dAnchor — 1 ngày · 7 ngày (tuần T2→CN) · 1 tháng · 3 tháng (tháng trước · chọn · sau) ·
   *  1 năm (12 tháng) · 3 năm (năm trước · chọn · sau) · tự chọn (dFrom / dTo). Giá trị cũ '7d' (22/11) đọc thành '1w'. */
  dRange: '1d' | '1w' | '1m' | '3m' | '1y' | '3y' | 'custom'
  /** mốc (YYYY-MM-DD; '' = hôm nay) */
  dAnchor: string
  dFrom: string
  dTo: string
  warehouseId: string    // kho chế biến ('' = kho mặc định trong phạm vi)
  cycle: string          // '' = chu kỳ mới nhất
  /** Tổng quan (21/11 — dashboard lệch định mức theo ca · mẻ, mặc định) · NVL × ca (▸ từng mẻ) · Ca · Mẻ · Nhân sự.
   *  Tên mới "cview" (trước là "view") để ai đã nhớ cách xem cũ cũng mở vào Tổng quan một lần. */
  cview: 'dash' | 'nvl' | 'batch' | 'people'
  /** tab Dữ liệu thô (tiêu hao NVL cho SAP): khoảng ngày của phát sinh ('' = 7 ngày gần nhất) · chu kỳ · tìm · loại phát sinh · cờ · trang */
  rawFrom: string
  rawTo: string
  rawCycle: string
  rawSearch: string
  rawEvent: '' | 'ISSUE' | 'REVERSAL'
  rawFlag: '' | 'rotation' | 'expiry' | 'reversed'
  rawPage: number
  rawPageSize: number
}
interface AutomationForkFilters {   // Automation › tab Xe nâng (31/12)
  view: 'todo' | 'all'
  search: string
  dateFrom: string
  dateTo: string         // '' = tới nay
  verdicts: string[]
  stations: string[]
  warehouseId: string
  page: number
  pageSize: number
}
interface AutomationWrapFilters {   // Automation › tab Máy quấn (30/12)
  view: 'cycles' | 'passes'
  search: string
  dateFrom: string       // ngày pallet qua máy quấn
  dateTo: string         // '' = tới nay
  nsxFrom: string
  nsxTo: string
  materials: string[]
  cycles: string[]
  machines: string[]
  results: string[]      // chỉ dùng ở "Từng pallet"
  warehouseId: string
  /** Bấm số pallet của một chu kỳ ⇒ "Từng pallet" chỉ còn chu kỳ đó; bộ lọc đang đặt giữ nguyên để quay lại */
  drill: { warehouse_id: string; nsx: string; mat: string; cyc: string } | null
  page: number
  pageSize: number
}
interface InboundUploadsFilters {   // Nhập kho › tab Nhập upload (27/12); `tab` là tab đang đứng của cả trang Nhập kho
  tab: 'list' | 'upload'
  search: string
  dateFrom: string       // theo ngày hàng vào kho của lô
  dateTo: string         // '' = tới nay
  statuses: string[]
  prints: string[]       // trạng thái in tem: NONE · PARTIAL · DONE
  warehouseId: string    // kho nhận
  sourceId: string       // kho xuất
  category: string
  nccIds: string[]
  page: number
  pageSize: number
}
interface InboundReturnsFilters {   // trang Hàng trả về (26/10)
  search: string
  warehouseId: string    // '' = mọi kho trong scope
  dateFrom: string
  dateTo: string
  kind: string           // '' | RT | NPP
  reason: string         // '' | mã lý do | __NONE__ (chưa gắn)
  recallId: string       // '' = mọi đợt
  page: number
  pageSize: number
}
interface PackingFilters {
  tab: 'board' | 'runs' | 'log'   // Board (trang sổ đang mở) | Trang sổ (tra cứu theo trang) | Sổ pallet
  search: string
  warehouseId: string    // '' = mọi kho trong scope (nhiều nhà máy cùng SX — tách sổ theo kho)
  machine: string        // '' = mọi máy
  cycle: string          // '' = mọi chu kỳ (tab Trang sổ — user 13/08)
  status: string         // '' = tất cả | OPEN | CLOSED | CANCELLED
  dateFrom: string
  dateTo: string
  page: number
  pageSize: number
  runStatus: string      // filter trạng thái riêng của tab Trang sổ (khỏi giằng với tab Sổ pallet)
  runPage: number
  received: string       // '' = tất cả | YES = kho đã nhận | NO = SX tạo mà kho CHƯA nhận (đối chiếu 13/08)
}
interface ForkliftFilters {
  tab: 'board' | 'report' | 'matrix' | 'summary' | 'detail' | 'settings'
  date: string          // ngày xem board check list (mặc định hôm nay)
  warehouseId: string   // '' = mọi kho trong scope (dùng chung các tab)
  from: string          // khoảng ngày báo cáo/ma trận/chi tiết (tối đa 92 ngày — BE chặn)
  to: string
  matrixFk: string      // xe đang soi ở tab Ma trận ('' = tự chọn xe đầu)
  vehicleId: string     // filter Xe ở tab Tổng hợp/Chi tiết ('' = tất cả xe)
}
interface DoSapFilters {
  search: string
  dateFrom: string   // Ngày nạp (created_at) — mặc định RỖNG (bắt buộc chọn mới tải)
  dateTo: string
  source: string
  plant: string
  shipto: string
  material: string
  od: string
  inPlan: string     // '' tất cả | '1' trong kế hoạch | '0' ngoài kế hoạch
  used: string       // '' tất cả | '1' còn trong chuyến Xuất | '0' không (tìm DO có KH nhưng chuyến đã xóa)
  flow: string[]     // ZSD02 (22/09): phân loại dòng SALE/STO/INTERNAL/RETURN/DISCOUNT/PALLET/UNKNOWN
  dispatch: string   // '' | 'ASSIGNED' | 'UNASSIGNED' — trạng thái điều phối xe theo SAP
  deliveryFrom: string   // khoảng Ngày giao (delivery_date) — độc lập với Ngày nạp
  deliveryTo: string
  createdFrom: string    // khoảng Ngày tạo OD (od_created_at, cột ZSD02 "Thời gian tạo OD" — user 03/10: "ngày tạo là dữ liệu tôi cần filter")
  createdTo: string
  soCreatedFrom: string  // khoảng Ngày tạo SO (so_created_at, "Thời gian tạo SO") — user 03/10: "tôi nói filter của nó cơ mà"
  soCreatedTo: string
  page: number
  pageSize: number
}
// Sổ SO — tab "Chưa có OD" (dòng ZSD02 chưa có OD), lọc theo Ngày giao
// Cài đặt TMS → tab Mã dòng xe (23/09): dòng xe con mang mã SAP
interface VehicleModelFilters {
  search: string
  parents: string[]      // id VehicleType; '__none__' = chưa gán cha
  status: string         // '' | 'active' | 'inactive'
  capMode: string        // '' | 'PALLET' | 'TON'
  whId: string           // 03/10: '' = bản CHUNG (master data) · id kho = cấu hình riêng của kho đó (theo bối cảnh Kho ở Header)
}
// Cước vận chuyển (23/09): bộ lọc dùng chung 3 tab — kho xuất · ĐVVT · dòng xe · tìm phường
interface FreightFilters {
  tab: 'tariffs' | 'surcharges' | 'allocation'
  warehouseId: string
  companyId: string
  modelId: string
  search: string
  page: number
  pageSize: number
}
// Điều vận (24/09): kho × ngày giao đang lập; kế hoạch đang mở
interface DispatchFilters {
  warehouseId: string
  planDate: string       // '' → trang mặc định NGÀY MAI (điều vận xếp xe cho hôm sau)
  editDay: string        // ngày đang ở CHẾ ĐỘ SỬA kế hoạch đã xác nhận (16/10 tối) — nhớ qua điều hướng: đi upload ZSD02 rồi quay lại vẫn đang sửa, OD mới tự nạp
  planId: string         // kế hoạch đang mở ('' = bản nháp mới nhất của kho×ngày)
  // Việc của NGƯỜI ở bước này là soát bản máy ghép rồi xác nhận ⇒ lọc theo VẤN ĐỀ, không lọc theo
  // thuộc tính. '' = tất cả · 'todo' = mọi xe cần người quyết · còn lại là từng loại vấn đề.
  issue: string
  todoFirst: boolean     // xe cần xử lý xếp LÊN ĐẦU (mặc định bật — làm từ trên xuống, hết việc là sạch đầu bảng)
  // 'review' bảng Xem đơn (27/09 tối, thay tab 'ods') · 'board' bàn ghép xe kéo thả · 'list' bảng soát xe
  tab: string
  // tab trạng thái của bảng Xem đơn: 'GO' Điều · 'DAY' Không điều ngày này · 'NEVER' Không điều · 'DONE' Đã điều
  reviewTab: string
  // MẢNG đang làm (03/10 tối): 'SALES' Bán hàng (mặc định) · 'TRANSFER' Trung chuyển — mỗi mảng một kế hoạch riêng cùng kho × ngày; nhớ theo người
  segment: string
  boardGroup: string     // khung chờ gom theo 'lot' (lô máy định xếp mà không tạo xe — 15/10) | 'ward' (phường) | 'region' (vùng) | 'customer' (khách)
  boardSort: string      // thẻ xe sắp theo 'region' (vùng → phường → khách) | 'todo' (cần xử lý trước) | 'load' (tải thấp trước) | 'freight' (cước cao trước) | 'seq' — sắp lại SAU MỖI LẦN THẢ (user 25/09)
  boardTripGroup: string // thẻ xe NHÓM theo 'region' (vùng — mặc định 30/09: xe cùng khách phải đứng cạnh nhau, nhóm theo loại xe tách chúng ra) | 'vtype' (dòng xe cha)
  // Bàn làm việc rộng rãi (user 25/09 tối): nhóm xe theo dòng xe CHA đóng mặc định · khung chờ thu gọn được
  // (cờ `kpiOpen` — dải chỉ số giấu sau nút — bỏ 14/10: user muốn dải luôn hiện, nay nằm ở hàng đầu trang)
  boardOpen: string[]    // khoá nhóm dòng xe CHA đang MỞ trên bàn ghép xe
  poolHidden: boolean
  // 06/10 (user: "ghép đơn dạng thẻ hơi khó nhìn — table kéo thả, đồng bộ từ trên xuống"): 'table' bảng cây xe → đơn (mặc định) · 'cards' thẻ cũ
  boardView: string
  boardPoolW: number     // độ rộng khung chờ ở dạng bảng (px, kéo vách ngăn) — 0 = mặc định
  boardOdsHidden: boolean // dạng bảng: chỉ hiện dòng XE (đơn trên xe thu lại), mở từng xe bằng mũi tên
  search: string         // tìm OD / khách / phường / Số xe trên bàn ghép xe + tab Dữ liệu OD
  createdFrom: string    // bảng Xem đơn: khoảng Ngày tạo OD (ZSD02 "Thời gian tạo OD") — lọc tại chỗ trên dữ liệu đã nạp
  createdTo: string
  soCreatedFrom: string  // bảng Xem đơn: khoảng Ngày tạo SO (ZSD02 "Thời gian tạo SO")
  soCreatedTo: string
  // bảng Xem đơn (04/10, giả lập hai ngày: muốn dời "một nửa" sang ngày sau phải tick tay vì không lọc được theo ngày giao / kênh / vùng)
  deliveryFrom: string
  deliveryTo: string
  channels: string[]     // kênh khách (Customer.channel)
  regions: string[]      // vùng (tên vùng như cột Vùng in)
  // tab LỊCH SỬ (20/10): sổ vết điều vận của kho — lọc theo ngày kế hoạch · khoảng ngày thao tác · loại việc · tìm; phân trang server
  histPlanDate: string
  histFrom: string
  histTo: string
  histTypes: string[]
  histQ: string
  histPage: number
  histPageSize: number
}
interface SoLinesFilters {
  search: string
  dateFrom: string   // Ngày giao (delivery_date); mặc định RỖNG → trang nhắc chọn
  dateTo: string
  plant: string
  status: string[]   // OPEN | HAS_OD | CANCELLED — mặc định ['OPEN']
  flow: string[]
  page: number
  pageSize: number
}
interface KhvcFilters {
  search: string
  dateFrom: string   // Ngày nạp (created_at) — mặc định RỖNG (bắt buộc chọn mới tải)
  dateTo: string
  exportFrom: string // Ngày xuất (export_date — ngày xe chạy), độc lập với Ngày nạp
  exportTo: string
  warehouse: string  // warehouse_code
  vehType: string
  source: string
  syncStatus: string
  group: string      // group_code (Số xe) — text
  doNo: string       // DO — text
  inDoSap: string    // '' tất cả | '1' trong DO SAP | '0' ngoài DO SAP
  gdoIssue: string   // '' tất cả | 'missing' không còn chuyến bên Xuất | 'date_mismatch' lệch ngày xuất
  page: number
  pageSize: number
}
interface ReconcileFilters {
  search: string
  status: string     // OPEN (mặc định) | RESOLVED
  dateFrom: string
  dateTo: string
  page: number
  pageSize: number
}
/** Chi phí kho — sổ kê khai theo KỲ THÁNG (period rỗng = tháng này, không ghim tháng cứng). */
interface WarehouseCostFilters {
  view: 'voucher' | 'line'   // Phiếu (kho × kỳ) | Dòng chi phí (xem 1 khoản mục qua nhiều tháng)
  periodFrom: string   // 'YYYY-MM'; '' = tháng hiện tại
  periodTo: string     // '' = bằng periodFrom (một kỳ)
  warehouseId: string  // '' tất cả | '__shared__' chi phí chung | id kho
  items: string[]
  search: string
  page: number
  pageSize: number
}
/** Truy xuất lô — 2 khoảng ngày TÁCH BẠCH: ngày SX (truy từ lô) ≠ ngày giao (truy từ khách). */
interface TraceInvFilters {           // tab Hồ sơ truy vết (điều tra theo thùng)
  from: string; to: string; search: string; page: number
}
// FILTER CHUẨN (01/09): mỗi tiêu chí 1 chip, điền ô nào lọc ô đó — dir chọn chiều xuôi/ngược
interface LotTraceFilters {
  dir: 'fwd' | 'rev'
  pallet: string; material: string; batch: string
  cycle: string; machine: string; nmsx: string
  npp: string; trip: string; plate: string
  prodFrom: string; prodTo: string
  shipFrom: string; shipTo: string
}
// export để trang đọc `{ ...LOT_TRACE_DEFAULT, ...stored }` — state cũ đã persist (shape kind/value)
// thiếu field mới, thiếu default là .trim() nổ
export const LOT_TRACE_DEFAULT: LotTraceFilters = {
  dir: 'fwd', pallet: '', material: '', batch: '', cycle: '', machine: '', nmsx: '',
  npp: '', trip: '', plate: '', prodFrom: '', prodTo: '', shipFrom: '', shipTo: '',
}
interface WmsFilterState {
  lotTrace:          LotTraceFilters
  traceInv:          TraceInvFilters
  warehouseCost:     WarehouseCostFilters
  dashboard:         DashboardFilters
  assignment:        AssignmentFilters
  outbound:          OutboundFilters
  outboundPrepare:   OutboundPrepareFilters
  inbound:           InboundFilters
  inventory:         InventoryFilters
  loosePicking:      LoosePickingFilters
  scanLog:           ScanLogFilters
  weighTickets:      WeighTicketFilters
  controlTower:      ControlTowerFilters
  alerts:            AlertFilters
  stocktakeCycle:    StocktakeCycleFilters
  slotting:          SlottingFilters
  warehouseMap:      WarehouseMapFilters
  dateRules:         DateRuleFilters
  directedWork:      DirectedWorkFilters
  fill:              FillFilters
  forklift:          ForkliftFilters
  packing:           PackingFilters
  inboundReturns:    InboundReturnsFilters
  inboundUploads:    InboundUploadsFilters
  automationWrap:    AutomationWrapFilters
  automationFork:    AutomationForkFilters
  production:        ProductionFilters
  productionTanks:   ProductionTanksFilters
  productionReport:  ProductionReportFilters
  stocktake:         StocktakeFilters
  stocktakeSummary:  StocktakeSummaryFilters
  stocktakeHistory:  StocktakeHistoryFilters
  moveLog:           MoveLogFilters
  locations:         LocationsFilters
  gateRegistration:  GateRegistrationFilters
  materials:         MaterialsFilters
  customers:         CustomersFilters
  suppliers:         CompanyFilters
  carriers:          CompanyFilters
  inboundReport:     InboundReportFilters
  tmsBookings:       TmsBookingsFilters
  tmsTransfer:       TmsTransferFilters
  userAdmin:         UserAdminFilters
  attendanceTeam:    AttendanceTeamFilters
  attendanceMy:      AttendanceMyFilters
  leave:             LeaveFilters
  doSap:             DoSapFilters
  soLines:           SoLinesFilters
  freight:           FreightFilters
  setFreight:           (f: Partial<FreightFilters>)           => void
  dispatch:          DispatchFilters
  setDispatch:          (f: Partial<DispatchFilters>)          => void
  vehicleModels:     VehicleModelFilters
  setVehicleModels:     (f: Partial<VehicleModelFilters>)      => void
  khvc:              KhvcFilters
  reconcile:         ReconcileFilters
  setDoSap:             (f: Partial<DoSapFilters>)             => void
  setSoLines:           (f: Partial<SoLinesFilters>)           => void
  setKhvc:              (f: Partial<KhvcFilters>)              => void
  setReconcile:         (f: Partial<ReconcileFilters>)         => void
  setDashboard:         (f: Partial<DashboardFilters>)         => void
  setWarehouseCost:     (f: Partial<WarehouseCostFilters>)     => void
  setLotTrace:          (f: Partial<LotTraceFilters>)          => void
  setTraceInv:          (f: Partial<TraceInvFilters>)          => void
  setUserAdmin:         (f: Partial<UserAdminFilters>)         => void
  setAttendanceTeam:    (f: Partial<AttendanceTeamFilters>)    => void
  setAttendanceMy:      (f: Partial<AttendanceMyFilters>)      => void
  setLeave:             (f: Partial<LeaveFilters>)             => void
  setOutbound:          (f: Partial<OutboundFilters>)          => void
  setOutboundPrepare:   (f: Partial<OutboundPrepareFilters>)   => void
  setInbound:           (f: Partial<InboundFilters>)           => void
  setInventory:         (f: Partial<InventoryFilters>)         => void
  setLoosePicking:      (f: Partial<LoosePickingFilters>)      => void
  setScanLog:           (f: Partial<ScanLogFilters>)          => void
  setWeighTickets:      (f: Partial<WeighTicketFilters>)      => void
  setControlTower:      (f: Partial<ControlTowerFilters>)     => void
  setAlerts:            (f: Partial<AlertFilters>)             => void
  setStocktakeCycle:    (f: Partial<StocktakeCycleFilters>)    => void
  setSlotting:          (f: Partial<SlottingFilters>)          => void
  setWarehouseMap:      (f: Partial<WarehouseMapFilters>)      => void
  setDateRules:         (f: Partial<DateRuleFilters>)          => void
  setDirectedWork:      (f: Partial<DirectedWorkFilters>)      => void
  setFill:              (f: Partial<FillFilters>)              => void
  setForklift:          (f: Partial<ForkliftFilters>)          => void
  setPacking:           (f: Partial<PackingFilters>)           => void
  setInboundReturns:    (f: Partial<InboundReturnsFilters>)    => void
  setInboundUploads:    (f: Partial<InboundUploadsFilters>)    => void
  setAutomationFork:    (f: Partial<AutomationForkFilters>)    => void
  setAutomationWrap:    (f: Partial<AutomationWrapFilters>)    => void
  setProduction:        (f: Partial<ProductionFilters>)        => void
  setProductionTanks:   (f: Partial<ProductionTanksFilters>)   => void
  setProductionReport:  (f: Partial<ProductionReportFilters>)  => void
  setStocktake:         (f: Partial<StocktakeFilters>)         => void
  setStocktakeSummary:  (f: Partial<StocktakeSummaryFilters>)  => void
  setStocktakeHistory:  (f: Partial<StocktakeHistoryFilters>)  => void
  setMoveLog:           (f: Partial<MoveLogFilters>)           => void
  setLocations:         (f: Partial<LocationsFilters>)         => void
  setGateRegistration:  (f: Partial<GateRegistrationFilters>)  => void
  setMaterials:         (f: Partial<MaterialsFilters>)         => void
  setCustomers:         (f: Partial<CustomersFilters>)         => void
  setSuppliers:         (f: Partial<CompanyFilters>)           => void
  setCarriers:          (f: Partial<CompanyFilters>)           => void
  setInboundReport:     (f: Partial<InboundReportFilters>)     => void
  setAssignment:        (f: Partial<AssignmentFilters>)        => void
  setTmsBookings:       (f: Partial<TmsBookingsFilters>)       => void
  setTmsTransfer:       (f: Partial<TmsTransferFilters>)       => void
  reset:                ()                                     => void
}

const INBOUND_DEFAULT: InboundFilters = {
  search: '', dateFrom: today(), dateTo: today(), filterShiftIds: [], filterSourceTypes: [],
  warehouseId: '', materialCategory: '',
  filterMaterials: [], filterCycles: [], filterMachines: [], importerSearch: '',
  page: 1, pageSize: 500,
}

// Giá trị mặc định cho TẤT CẢ filter — gói trong hàm để reset() lấy được `today()` mới
// và để scopedPersist reset về default khi đổi user (tránh user kế thừa filter người trước).
function initialFilters() {
  return {
    dashboard: { warehouseId: '', prodFrom: '', prodTo: '', svcFrom: '', svcTo: '', kpiFrom: '', kpiTo: '', kpiGrain: '', kpiCompare: '', kpiGroup: '', kpiFocus: '' },
    warehouseCost: { view: 'voucher' as const, periodFrom: '', periodTo: '', warehouseId: '', items: [], search: '', page: 1, pageSize: 50 },
    lotTrace: { ...LOT_TRACE_DEFAULT },
    traceInv: { from: '', to: '', search: '', page: 1 },
    assignment: { search: '', warehouseId: '', layoutId: '', dateFrom: today().slice(0, 8) + '01' },
    outbound: {
      search: '', dateFrom: today(), dateTo: today(),
      filterTypes: [], filterDvvts: [], filterNpps: [], filterMaterials: [],
      warehouseId: '', filterWarehouseTypes: [], filterStatuses: [],
      page: 1, pageSize: 200,
    },
    outboundPrepare: { date: today(), warehouseId: '' },
    inbound:   { ...INBOUND_DEFAULT },
    inventory: {
      search: '', warehouseIds: [], materialCategories: [],
      filterLocations: [], filterMaterialIds: [],
      qaStatusIds: [], status: '', page: 1, pageSize: 50, manufacturerId: '',
      filterCycles: [], filterMachines: [], filterNmsx: [], nccIds: [], datePctRanges: [],
      importDateFrom: '', importDateTo: '',
    },
    loosePicking: {
      warehouseId: '', dateFrom: today(), dateTo: today(), search: '',
      filterDvvts: [], filterNpps: [], filterWarehouseTypes: [], filterTypes: [], page: 1, pageSize: 100,
    },
    scanLog: {
      from_date: today(), to_date: today(),
      warehouses: [], material_category: '',
      group_code: '', distributor: '', delivery_code: '',
      pallet_code: '', materials: [], machines: [], cycles: [], scanner_name: '', nmsx: [],
      rotation: '', search: '',
    },
    weighTickets: { from_date: today(), to_date: today(), direction: '', match_state: '', warehouse_ids: [], search: '' },
    controlTower: { warehouse_ids: [], categories: [], material_codes: [] },
    slotting:     { warehouseId: '', categories: [], days: 30, level: 'NORMAL' as const, principle: 'FEFO' as const, palletKind: 'FULL' as const, tab: 'analysis' as const },
    warehouseMap: { warehouseId: '', zones: [] as string[], overlay: 'stock' as const },
    dateRules:    { from: today(), to: today(), warehouseId: '', state: '' as const, search: '', source: [] as string[],
                    matCategory: [] as string[], kind: [] as string[], channel: [] as string[], page: 1, pageSize: 200 },
    directedWork: { warehouseId: '', tab: 'INBOX' as const, gdoId: '', mine: true, scope: 'all' as const,
                    cats: [] as string[], hideDone: false },
    fill:         { warehouseId: '', date: today(), tab: 'demand' as const, search: '', status: ['PENDING'], mine: false,
                    onlyShort: true, cats: [] as string[], reportFrom: today(), reportTo: today(),
                    ordersFrom: '', ordersTo: '', page: 1, pageSize: 100 },
    forklift:     { tab: 'board' as const, date: today(), warehouseId: '', from: daysAgo(7), to: today(), matrixFk: '', vehicleId: '' },
    // dateTo trống = tới nay (cùng lý do với production bên dưới)
    automationFork: { view: 'todo' as const, search: '', dateFrom: daysAgo(6), dateTo: '', verdicts: [], stations: [], warehouseId: '', page: 1, pageSize: 100 },
    automationWrap: { view: 'cycles' as const, search: '', dateFrom: daysAgo(6), dateTo: '', nsxFrom: '', nsxTo: '', materials: [], cycles: [], machines: [], results: [], warehouseId: '', drill: null, page: 1, pageSize: 100 },
    inboundUploads: { tab: 'list' as const, search: '', dateFrom: daysAgo(30), dateTo: '', statuses: [], prints: [], warehouseId: '', sourceId: '', category: '', nccIds: [], page: 1, pageSize: 50 },
    inboundReturns: { search: '', warehouseId: '', dateFrom: daysAgo(30), dateTo: today(), kind: '', reason: '', recallId: '', page: 1, pageSize: 100 },
    // dateTo trống = tới hôm nay (và sau) — bộ lọc được nhớ qua ngày, mặc định today() thành 'hôm qua' ở lần mở sau, mẻ hôm nay biến mất khỏi danh sách
    production: { search: '', warehouseId: '', dateFrom: daysAgo(14), dateTo: '', stage: '', page: 1, pageSize: 100 },
    productionTanks: { warehouseId: '', showInactive: false, view: 'map' as const },
    productionReport: { rtab: 'dash' as const, dRange: '1m' as const, dAnchor: '', dFrom: '', dTo: '', warehouseId: '', cycle: '', cyclePeriod: '', cview: 'dash' as const, rawFrom: '', rawTo: '', rawCycle: '', rawSearch: '', rawEvent: '' as const, rawFlag: '' as const, rawPage: 1, rawPageSize: 200, varFrom: '', varTo: '', varView: 'mat' as const },
    packing:      { tab: 'board' as const, search: '', warehouseId: '', machine: '', cycle: '', status: '', dateFrom: daysAgo(7), dateTo: today(), page: 1, pageSize: 200, runStatus: '', runPage: 1, received: '' },
    alerts:       { tab: 'general' as const, search: '', warehouseId: '', rules: [], severity: [], status: 'open' },
    stocktakeCycle: { search: '', warehouseId: '', cats: [], abc: [], dueOnly: true },
    stocktake:        { warehouseId: '', category: '', locationId: '', requiresOnly: false },
    stocktakeSummary: { warehouseId: '', category: '', locationIds: [], requiresOnly: true, view: 'checked' as StocktakeView, page: 1, pageSize: 200 },
    stocktakeHistory: { warehouseId: '', category: '', locationIds: [], requiresOnly: false, dateFrom: daysAgo(7), dateTo: today(), search: '', page: 1, pageSize: 200 },
    moveLog:          { warehouseId: '', category: '', dateFrom: daysAgo(7), dateTo: today(), search: '', page: 1, pageSize: 100 },
    locations:        { search: '', warehouseId: '', catFilter: '', zoneFilter: [], statusFilter: [], flagMode: '' as FlagMode, pickFaceMode: '' as FlagMode, noInMode: '' as FlagMode, noOutMode: '' as FlagMode, page: 1, pageSize: 200, tab: 'list' as const },
    gateRegistration: {
      fDate: today(), fDateTo: '', fWarehouse: '', fWarehouseType: '',
      fVehicleTypes: [], fCompany: '', fDirection: '', fStatus: '',
    },
    materials:  { search: '', catFilter: [], statusFilter: ['active'], qrFilter: [], dqFilter: [], dimsFilter: [], flagsFilter: [], page: 1, pageSize: 200 },
    customers:  { search: '', channel: [], hasChannel: '' as const, warehouseId: '', active: '1' as const,
                  hasRule: '' as const, tab: 'list' as const, page: 1, pageSize: 200 },
    suppliers:  { search: '', active: '' as const, page: 1, pageSize: 200 },
    carriers:   { search: '', active: '' as const, page: 1, pageSize: 200 },
    inboundReport: {
      dateFrom: (() => { const d = new Date(); d.setDate(d.getDate() - 30); return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }) })(),
      dateTo: today(), warehouseId: '', selCategories: [],
    },
    tmsBookings: { search: '', dateFrom: today(), dateTo: today(), warehouseId: '', loaiKho: [], loaiXe: [], huong: [], dvvt: [], khungGio: [], tab: 'main' as const, page: 1, pageSize: 200 },
    tmsTransfer: { search: '', dateFrom: '', dateTo: '', khoXuat: [], khoNhan: [] },
    userAdmin: { search: '', warehouseId: '__all__', deptId: '__all__', jtId: '__all__', status: 'active' as const, jtDept: '__all__', page: 1, pageSize: 100,
      auditAction: '', auditSearch: '', auditFrom: '', auditTo: '', auditPage: 1, auditPageSize: 50 },
    attendanceTeam: { page: 1, pageSize: 100, view: 'matrix' as const, warehouseId: '', deptId: '', jt: '', q: '', status: 'all' as const, from: today().slice(0, 8) + '01', to: today() },
    attendanceMy: { from: today().slice(0, 8) + '01' },
    // Nghỉ phép mặc định = TỪ ĐẦU NĂM đến hôm nay. Trước đây để TRỐNG = kéo TOÀN BỘ lịch sử đơn
    // nghỉ mỗi lần mở trang; vài trăm nhân sự × vài năm là vượt trần 10.000 dòng → trang chết hẳn
    // (400 "thu hẹp khoảng ngày") chứ không chỉ chậm. Cần xem năm cũ thì tự nới khoảng ngày.
    leave: { warehouseId: '', deptId: '', jt: '', status: '', from: today().slice(0, 4) + '-01-01', to: '', page: 1, pageSize: 100 },   // không chặn 'đến ngày': đơn nghỉ luôn xin cho ngày tới
    doSap: { search: '', dateFrom: '', dateTo: '', source: '', plant: '', shipto: '', material: '', od: '', inPlan: '', used: '', flow: [], dispatch: '', deliveryFrom: '', deliveryTo: '', createdFrom: '', createdTo: '', soCreatedFrom: '', soCreatedTo: '', page: 1, pageSize: 50 },
    soLines: { search: '', dateFrom: '', dateTo: '', plant: '', status: ['OPEN'], flow: [], page: 1, pageSize: 50 },
    freight: { tab: 'tariffs' as const, warehouseId: '', companyId: '', modelId: '', search: '', page: 1, pageSize: 100 },
    dispatch: { warehouseId: '', planDate: '', editDay: '', planId: '', issue: '', todoFirst: true, tab: 'review', reviewTab: 'GO', segment: 'SALES', boardGroup: 'ward', boardSort: 'region', boardTripGroup: 'region', search: '', boardOpen: [], poolHidden: false, boardView: 'table', boardPoolW: 0, boardOdsHidden: false, createdFrom: '', createdTo: '', soCreatedFrom: '', soCreatedTo: '', deliveryFrom: '', deliveryTo: '', channels: [], regions: [], histPlanDate: '', histFrom: '', histTo: '', histTypes: [], histQ: '', histPage: 1, histPageSize: 100 },
    vehicleModels: { search: '', parents: [], status: '', capMode: '', whId: '' },
    khvc: { search: '', dateFrom: '', dateTo: '', exportFrom: '', exportTo: '', warehouse: '', vehType: '', source: '', syncStatus: '', group: '', doNo: '', inDoSap: '', gdoIssue: '', page: 1, pageSize: 50 },
    reconcile: { search: '', status: 'OPEN', dateFrom: '', dateTo: '', page: 1, pageSize: 50 },
  }
}

export const useWmsFilterStore = create<WmsFilterState>()(
  persist(
    (set) => ({
      ...initialFilters(),
      setDashboard:        (f) => set(s => ({ dashboard:        { ...s.dashboard,        ...f } })),
      setWarehouseCost:    (f) => set(s => ({ warehouseCost:    { ...s.warehouseCost,    ...f } })),
      setLotTrace:         (f) => set(s => ({ lotTrace:         { ...LOT_TRACE_DEFAULT, ...s.lotTrace, ...f } })),
      setTraceInv:         (f) => set(s => ({ traceInv:         { ...s.traceInv,         ...f } })),
      setOutbound:         (f) => set(s => ({ outbound:         { ...s.outbound,         ...f } })),
      setOutboundPrepare:  (f) => set(s => ({ outboundPrepare:  { ...s.outboundPrepare,  ...f } })),
      setInbound:          (f) => set(s => ({ inbound:          { ...INBOUND_DEFAULT, ...s.inbound, ...f } })),
      setInventory:        (f) => set(s => ({ inventory:        { ...s.inventory,        ...f } })),
      setLoosePicking:     (f) => set(s => ({ loosePicking:     { ...s.loosePicking,     ...f } })),
      setScanLog:          (f) => set(s => ({ scanLog:          { ...s.scanLog,          ...f } })),
      setWeighTickets:     (f) => set(s => ({ weighTickets:     { ...s.weighTickets,     ...f } })),
      setControlTower:     (f) => set(s => ({ controlTower:     { ...s.controlTower,     ...f } })),
      setSlotting:         (f) => set(s => ({ slotting:         { ...s.slotting,         ...f } })),
      setWarehouseMap:     (f) => set(s => ({ warehouseMap:     { ...s.warehouseMap,     ...f } })),
      setDateRules:        (f) => set(s => ({ dateRules:        { ...s.dateRules,        ...f } })),
      setDirectedWork:     (f) => set(s => ({ directedWork:     { ...s.directedWork,     ...f } })),
      setFill:             (f) => set(s => ({ fill:             { ...s.fill,             ...f } })),
      setForklift:         (f) => set(s => ({ forklift:         { ...s.forklift,         ...f } })),
      setPacking:          (f) => set(s => ({ packing:          { ...s.packing,          ...f } })),
      setAutomationFork:   (f) => set(s => ({ automationFork:   { ...s.automationFork,   ...f } })),
      setAutomationWrap:   (f) => set(s => ({ automationWrap:   { ...s.automationWrap,   ...f } })),
      setInboundUploads:   (f) => set(s => ({ inboundUploads:   { ...s.inboundUploads,   ...f } })),
      setInboundReturns:   (f) => set(s => ({ inboundReturns:   { ...s.inboundReturns,   ...f } })),
      setProduction:       (f) => set(s => ({ production:       { ...s.production,       ...f } })),
      setProductionTanks:  (f) => set(s => ({ productionTanks:  { ...s.productionTanks,  ...f } })),
      setProductionReport: (f) => set(s => ({ productionReport: { ...s.productionReport, ...f } })),
      setAlerts:           (f) => set(s => ({ alerts:           { ...s.alerts,           ...f } })),
      setStocktakeCycle:   (f) => set(s => ({ stocktakeCycle:   { ...s.stocktakeCycle,   ...f } })),
      setStocktake:        (f) => set(s => ({ stocktake:        { ...s.stocktake,        ...f } })),
      setStocktakeSummary: (f) => set(s => ({ stocktakeSummary: { ...s.stocktakeSummary, ...f } })),
      setStocktakeHistory: (f) => set(s => ({ stocktakeHistory: { ...s.stocktakeHistory, ...f } })),
      setMoveLog:          (f) => set(s => ({ moveLog:          { ...s.moveLog,          ...f } })),
      setLocations:        (f) => set(s => ({ locations:        { ...s.locations,        ...f } })),
      setGateRegistration: (f) => set(s => ({ gateRegistration: { ...s.gateRegistration, ...f } })),
      setMaterials:        (f) => set(s => ({ materials:        { ...s.materials,        ...f } })),
      setCustomers:        (f) => set(s => ({ customers:        { ...s.customers,        ...f } })),
      setSuppliers:        (f) => set(s => ({ suppliers:        { ...s.suppliers,        ...f } })),
      setCarriers:         (f) => set(s => ({ carriers:         { ...s.carriers,         ...f } })),
      setInboundReport:    (f) => set(s => ({ inboundReport:    { ...s.inboundReport,    ...f } })),
      setAssignment:       (f) => set(s => ({ assignment:       { ...s.assignment,       ...f } })),
      setTmsBookings:      (f) => set(s => ({ tmsBookings:      { ...s.tmsBookings,      ...f } })),
      setTmsTransfer:      (f) => set(s => ({ tmsTransfer:      { ...s.tmsTransfer,      ...f } })),
      setUserAdmin:        (f) => set(s => ({ userAdmin:        { ...s.userAdmin,        ...f } })),
      setAttendanceTeam:   (f) => set(s => ({ attendanceTeam:   { ...s.attendanceTeam,   ...f } })),
      setAttendanceMy:     (f) => set(s => ({ attendanceMy:     { ...s.attendanceMy,     ...f } })),
      setLeave:            (f) => set(s => ({ leave:            { ...s.leave,            ...f } })),
      // `...DOSAP_DEFAULT` trước: bản lưu localStorage từ trước 22/09 thiếu flow/dispatch/deliveryFrom → spread rồi
      // đọc `.flow.length` là TRẮNG TRANG (cùng bẫy `merge` của Fill 16/09)
      setDoSap:            (f) => set(s => ({ doSap:            { ...initialFilters().doSap, ...s.doSap, ...f } })),
      setSoLines:          (f) => set(s => ({ soLines:          { ...initialFilters().soLines, ...s.soLines, ...f } })),
      setFreight:          (f) => set(s => ({ freight:          { ...initialFilters().freight, ...s.freight, ...f } })),
      setDispatch:         (f) => set(s => ({ dispatch:         { ...initialFilters().dispatch, ...s.dispatch, ...f } })),
      setVehicleModels:    (f) => set(s => ({ vehicleModels:    { ...initialFilters().vehicleModels, ...s.vehicleModels, ...f } })),
      setKhvc:             (f) => set(s => ({ khvc:             { ...s.khvc,             ...f } })),
      setReconcile:        (f) => set(s => ({ reconcile:        { ...s.reconcile,        ...f } })),
      reset:               ()  => set(() => initialFilters()),
    }),
    {
      name: 'wms-filters-v10',
      // localStorage (đổi 21/09 từ sessionStorage): PWA trên điện thoại bị hệ điều hành đóng ngầm khi
      // chuyển app là mất TRỌN sessionStorage — thủ kho mở lại app thì chuyến đang quét, kho đang chọn,
      // ngày đang lọc về hết mặc định. Key vẫn gắn user.id qua scopedPersist nên không dính sang người khác.
      storage: createJSONStorage(() => localStorage),
      // Deep-merge TỪNG slice qua default: dữ liệu persist shape CŨ (thiếu field mới, vd locationIds)
      // sẽ được lấp bằng default → tránh crash khi đọc field chưa có (màn trắng). Setter giữ từ current.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Record<string, unknown>
        const defaults = initialFilters() as Record<string, unknown>
        const merged: Record<string, unknown> = { ...current }
        for (const key of Object.keys(defaults)) {
          const def = defaults[key]
          const pv  = p[key]
          merged[key] =
            def && typeof def === 'object' && !Array.isArray(def) &&
            pv  && typeof pv  === 'object' && !Array.isArray(pv)
              ? { ...(def as object), ...(pv as object) }
              : (pv !== undefined ? pv : def)
        }
        // Lệnh fill: MẶC ĐỊNH khi mở lại là "chưa làm" (user chốt 16/09: "lệnh đã kết thúc không nằm trong filter
        // mặc định"). Bỏ tick hết trong phiên vẫn xem được tất cả, nhưng trạng thái rỗng KHÔNG được nhớ sang lần mở sau.
        const fill = merged.fill as { status?: string[] } | undefined
        if (fill && (!Array.isArray(fill.status) || fill.status.length === 0)) fill.status = ['PENDING']
        // Mẻ chế biến (16/11): mốc 'đến ngày' đã qua (nhớ từ hôm trước) ⇒ bỏ mốc — danh sách mẻ luôn thấy mẻ mới mở hôm nay
        const prod = merged.production as { dateTo?: string } | undefined
        if (prod?.dateTo && prod.dateTo < today()) prod.dateTo = ''
        // Nghỉ phép (16/12): cùng lý do — đơn vừa gửi là cho ngày mai, mốc 'đến ngày' cũ giấu luôn đơn đó khỏi danh sách của người gửi và người duyệt
        const leave = merged.leave as { to?: string } | undefined
        if (leave?.to && leave.to <= today()) leave.to = ''
        return merged as unknown as WmsFilterState
      },
    }
  )
)
