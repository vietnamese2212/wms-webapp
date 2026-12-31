import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabaseClient } from '@/lib/supabase'
import { queryClient } from './queryClient'
import { apiClient } from './client'
import { stampCheckAction } from '@/utils/dispatchDelta'
import type { DeliverySlot, TmsOrder } from '@/types'

// Maps table name → query keys to invalidate (fallback refetch).
const TABLE_QUERY_MAP: Record<string, string[][]> = {
  inbound_receipts:    [['inbound-receipt'], ['inbound-orders'], ['inbound-orders-paged'], ['inbound-order']],   // đầu phiếu nhập chung (26/11)
  ProductionImport:    [['inbound-receipt'], ['inbound-orders'], ['inbound-orders-paged'], ['inbound-summary'], ['inbound-facets'], ['inbound-order'], ['inbound-report'], ['transfer-goods'], ['inbound-by-gdo'], ['tms-orders-transfer'], ['tms-material-summary'], ['dashboard'], ['control-tower'], ['inbound-return-trip'], ['inbound-return-by-order'], ['inbound-return-report'], ['inbound-return-npp'], ['recall-breakdown']],
  // Nhập hàng trả về (26/10): đầu phiếu / dòng khai / sổ nhận trả — form chọn chuyến gốc (đã trả bao nhiêu), màn chi tiết phiếu trả,
  // bước "Đã giao" của chuỗi tình trạng xe, trang thống kê Hàng trả về + đợt thu hồi
  inbound_return:      [['inbound-orders'], ['inbound-orders-paged'], ['inbound-order'], ['inbound-return-trips'], ['inbound-return-trip'], ['inbound-return-by-order'], ['trip-flow'], ['inbound-return-report'], ['recall-breakdown']],
  inbound_return_line: [['inbound-return-trip'], ['inbound-return-by-order']],
  inbound_return_scan: [['inbound-return-by-order'], ['inbound-return-report'], ['recall-breakdown']],
  recall_campaign:     [['recalls'], ['recall-breakdown'], ['inbound-return-report']],
  // inbound-orders (list): cột Thực nhập/Tiến độ/pallet gộp từ InventoryEntry — thiếu key này list đứng im tới 60s khi user khác quét/xóa pallet
  // slotting-plan(s): tiến độ kế hoạch sắp xếp suy từ location_id hiện tại — pallet được chuyển phải nhảy tick ngay
  InventoryEntry:      [['inbound-receipt'], ['inbound-order'], ['inbound-orders'], ['inbound-orders-paged'], ['inbound-summary'], ['inbound-facets'], ['inventory-entries'], ['inventory-summary'], ['inventory-facets'], ['locations-real'], ['plan-vs-actual'], ['inbound-report'], ['manual-item-stock'], ['item-inventory'], ['inventory-by-material'], ['transfer-goods'], ['inbound-by-gdo'], ['stocktake-entries'], ['stocktake-log'], ['tms-material-summary'], ['dashboard'], ['outbound-shortages'], ['slotting-plan'], ['slotting-plans'], ['fill-demand'], ['fill-tasks'], ['warehouse-map-occupancy'], ['prod-stock']],   // MES: danh sách mã / lô của form Cấp (chỉ tải khi form mở). Bàn của mẻ KHÔNG nghe bảng này — mỗi lần quét toàn app sẽ kéo 5 truy vấn / giây cho mỗi bàn đang mở; nút Cấp tự tải lại
  // Nhập upload (27/12): lô · dòng · pallet. Pallet vào / ra tồn kho cũng ghi vào bảng pallet của lô (trigger) nên không phải nghe InventoryEntry
  inbound_upload_batches: [['inbound-uploads'], ['inbound-upload']],
  inbound_upload_lines:   [['inbound-uploads'], ['inbound-upload']],
  inbound_upload_pallets: [['inbound-uploads'], ['inbound-upload'], ['inbound-upload-codes']],
  StocktakeLog:        [['stocktake-log'], ['move-log']],
  // warehouse-map: bản vẽ Sơ đồ kho đọc toạ độ/kệ/loại ô từ Location — người khác đặt ô là bản vẽ mình đổi theo
  Location:            [['locations-real'], ['sub-groups'], ['dashboard'], ['fill-demand'], ['fill-pick-face-locations'], ['warehouse-map'], ['outbound-docks']],
  warehouse_maps:      [['warehouse-map']],
  // Fill hàng: màn danh sách lệnh + chi tiết lệnh phải sáng ngay khi người khác quét/gán/hủy
  // (không F5); fill-demand vì dòng treo được trừ vào phần "thiếu" của mã đó.
  // directed-board (ST-45, 15/12): bảng Việc cần làm vẽ cả dòng FILL — quét Fill ở máy khác mà thiếu khoá này thì dòng đứng im
  FillTask:            [['fill-orders'], ['fill-order'], ['fill-demand'], ['fill-report'], ['work-inbox'], ['directed-board']],
  FillOrder:           [['fill-orders'], ['fill-order'], ['work-inbox']],
  // gdos/gdo: cột Tổng (QR)/(k QR) của Xuất tách theo Material.no_qr_tracking (join sống) —
  // đổi cờ QR của mã hàng phải refetch list Xuất, không thì số liệu đứng im tới khi reload.
  // materials-paged/summary: trang danh mục phân trang SERVER — key RIÊNG, không nằm dưới tiền tố
  // ['materials'] (TanStack khớp theo từng phần tử) nên thiếu 2 key này là trang đứng im sau khi sửa.
  Material:            [['prod-settings'], ['materials'], ['materials-paged'], ['materials-summary'], ['materials-pallet-carriers'], ['material-pack-hints'], ['gdos'], ['gdo']],
  Manufacturer:        [['manufacturers']],
  PalletLabelPrint:    [['pallet-prints'], ['pallet-prints-paged'], ['pallet-print-facets'], ['inbound-uploads'], ['inbound-upload']],
  PalletOperation:     [['pallet-ops-log'], ['pallet-ops-paged']],
  InventoryAdjustmentLog: [['adjustment-log'], ['prod-stock-variance'], ['prod-shift-report']],   // 25/11: sổ chênh lệch tồn + cột Điều chỉnh của sổ ca   // prefix khớp ['adjustment-log', entryId]
  // 25/11 (F1d rà soát MES): cờ luồng chặt / mục tiêu dashboard nằm trên Warehouse ⇒ tình trạng mẻ, sơ đồ bồn, dashboard đổi theo
  Warehouse:           [['prod-settings'], ['warehouses'], ['dispatch-plan-geo'], ['prod-batches'], ['prod-batch'], ['prod-tanks'], ['prod-cycle'], ['prod-dash']],
  // Danh mục Khách hàng nuôi quy định date tự động ⇒ đổi khách là màn Quy định date phải đổi theo (11/09)
  Customer:            [['customers'], ['customer-channels'], ['customer-seed-candidates'], ['date-rule-lines'], ['customer-geo-status'], ['dispatch-plan-geo']],
  // Mức theo (khách|kênh) × loại hàng — cùng bộ màn với Customer vì nó là phần "mức" của chính khách
  date_rule_master:    [['customers'], ['customer-channels'], ['date-rule-lines']],
  WarehouseZone:       [['warehouse-zones'], ['dashboard']],
  LookupValue:         [['lookup']],            // prefix khớp ['lookup','warehouse_type'] & ['lookup',type]
  ImportShift:         [['import-shifts']],
  QAStatus:            [['qa-statuses']],
  SystemSetting:       [['system-settings'], ['prod-settings'], ['warehouse-kpi'], ['warehouse-kpi-series'], ['kpi-targets'], ['kpi-meanings']],
  VehicleType:         [['tms-vehicle-types']],
  SlotTemplate:        [['tms-slot-templates'], ['tms-vehicle-types-by-warehouse']],   // by-warehouse derive từ SlotTemplate
  TransportCompany:    [['tms-transport-companies'], ['tms-vehicles']],                // vehicle embed ncc
  Vehicle:             [['tms-vehicles']],
  // transfer-goods/inbound-by-gdo/plan-vs-actual: BE cập nhật TmsOrder khi nhận chuyển kho (receiving_started_at, status DONE…) — user khác xem tiến độ nhận phải thấy ngay
  // trip-flow (18/10): CHUỖI TÌNH TRẠNG XE vẽ ở mọi màn cầm Số xe — đổi ở sổ nào cũng phải đổi chip ngay (đặt khung · vào/ra cổng · cân ·
  // bắt đầu/hoàn thành chuyến · tài xế xác nhận đã giao · rút xe)
  TmsOrder:            [['tms-orders-paged'], ['tms-orders-summary'], ['tms-orders-facets'], ['tms-orders-transfer'], ['transfer-goods'], ['inbound-by-gdo'], ['plan-vs-actual'], ['tms-material-summary'], ['work-inbox'], ['trip-flow']],
  // booking-sequence: STT chuẩn bị theo booking (list Xuất kho + board Chuẩn bị hàng) — đặt/hủy/đổi khung giờ là số tự nhảy
  TmsVehicleSlot:      [['tms-orders-paged'], ['tms-orders-summary'], ['tms-consolidatable'], ['gate-registrations'], ['gate-suggest'], ['booking-sequence'], ['trip-flow']],
  DeliverySlot:        [['tms-delivery-slots'], ['booking-sequence']],
  gate_registrations:  [['gate-registrations'], ['gate-tree'], ['gate-leaves'], ['control-tower'], ['trip-flow']],
  alert_events:        [['alerts-list']],
  user_notifications:  [['notify-feed']],   // chuông Header nhảy badge ngay khi được giao việc
  inbound_plan_lines:  [['inbound-plan-lines-by-order'], ['plan-vs-actual'], ['inbound-plan-lines'], ['inbound-report'], ['tms-material-summary'], ['outbound-shortages']],
  // fill-demand: "Cần" của tab Đề xuất fill = đơn nhặt lẻ theo NGÀY XUẤT — đơn phát sinh/đổi ngày
  // phải làm số nhảy ngay với người đang mở tab (user chốt 05/08), không chờ F5.
  GroupDeliveryOrder:  [['gdos'], ['gdos-paged'], ['outbound-summary'], ['outbound-facets'], ['gdo'], ['tms-orders-transfer'], ['loosepicking'], ['dashboard'], ['outbound-shortages'], ['control-tower'], ['tms-plan-goods'], ['fill-demand'], ['outbound-docks'], ['directed-board'], ['work-inbox'], ['directed-supervision'], ['trip-flow']],
  // list Xuất phân trang: tổng SummaryBand + phân bổ NPP tính từ DO/Item → đổi dòng hàng
  // phải refetch cả summary, không thì số đứng im cho tới lần poll sau.
  // Việc cần làm (1c): 3 vai nhìn 3 bảng khác nhau trên CÙNG kế hoạch — một người bấm '✓ Xong'
  // hay thủ kho quét thì hai màn còn lại phải đổi ngay, không chờ ai F5.
  // fill-demand: phần "thiếu" của Fill có TRỪ việc LOOSE_FEED đang treo (15/09) — kế hoạch được sắp
  // lại mà bảng này đứng im thì người mở trang Fill thấy số cũ và ra lệnh cho thứ đã có người lo.
  wms_tasks:           [['directed-board'], ['gdo'], ['gdos'], ['work-inbox'], ['directed-supervision'], ['fill-demand']],
  // 08/10 (user duyệt): tồn của một mã đang có việc treo vừa đổi (QA nhả · hàng mới nhập · chuyển chỗ) ⇒ trigger ghi hàng đợi sắp lại
  // ⇒ bảng Việc cần làm đang mở tải lại, và chính lượt tải đó xả hàng đợi / sắp lại (migration 20261008c — không bắn khi xả)
  wms_replan_queue:    [['directed-board']],
  OutboundDelivery:    [['gdo'], ['gdos-paged'], ['outbound-summary'], ['outbound-facets'], ['tms-plan-goods']],
  // `directed-board` từ 13/09: bảng Việc cần làm nay đọc cả YÊU CẦU DATE và TIẾN ĐỘ DÒNG HÀNG của
  // chuyến, nên dòng đơn đổi (chốt date, quét thêm) phải làm mới bảng — không chỉ khi wms_tasks đổi.
  OutboundItem:        [['gdo'], ['gdos-paged'], ['outbound-summary'], ['outbound-facets'], ['loosepicking'], ['item-inventory'], ['inventory-by-material'], ['dashboard'], ['outbound-shortages'], ['tms-plan-goods'], ['fill-demand'], ['date-rule-lines'], ['work-inbox'], ['directed-board']],
  OutboundScanEntry:   [['gdo'], ['gdos-paged'], ['outbound-summary'], ['loosepicking'], ['item-inventory'], ['inventory-by-material'], ['outbound-shortages'], ['control-tower']],
  reconcile_tasks:     [['reconcile-tasks'], ['reconcile-open-count'], ['work-inbox'], ['dispatch-decisions']],   // hàng chờ "Cần xử lý" đối chiếu SAP — engine ghi khi up VL06O/sửa DO SAP
  // Dữ liệu bên ngoài — cross-invalidate 2 CHIỀU: DO SAP hiện cột Số xe/Ngày xuất từ khvc; Kế hoạch xuất hiện "Trong DO SAP" từ raw.
  // Đổi 1 bảng → list bảng kia phải refetch (cột/filter chéo mới đúng), + facets của chính nó.
  // bàn điều vận (sync · Xem đơn · dấu tay · chi tiết OD · hàng chờ) KHÔNG tải thẳng nữa (06/10) — `scheduleDispatchInputsCheck` hỏi dấu đầu vào của kho
  erp_outbound_orders: [['do-sap'], ['do-sap-facets'], ['khvc'], ['gdos-paged'], ['gdo'], ['gdo-events']],   // VL06O/ZSD02 về → chuyến chờ tự kích hoạt (không cần F5)
  erp_so_lines:        [['so-lines'], ['so-lines-summary']],   // sổ SO (dòng ZSD02 chưa có OD) — tab "Chưa có OD"
  zsd02_upload_log:    [['zsd02-upload-log']],   // 24/10: sổ các lần nạp ZSD02 — hộp upload của người khác thấy lần nạp mới ngay
  vehicle_model:         [['vehicle-models']],                   // dòng xe CON mã SAP (23/09)
  warehouse_vehicle_model: [['vehicle-models']],                 // cấu hình riêng của KHO cho dòng xe (03/10) — cùng danh sách
  freight_tariff:        [['freight-tariffs']],                  // bảng cước
  freight_surcharge:     [['freight-surcharges']],               // phụ phí
  carrier_allocation:    [['freight-allocations']],              // ưu tiên ĐVVT theo khu vực
  carrier_share_target:  [['freight-allocations']],              // tỷ trọng ĐVVT
  // kế hoạch ghép chuyến nháp (24/09). ['dispatch-plan'] của ba bảng này KHÔNG tải lại thẳng nữa (06/10) — `scheduleDispatchStampCheck`
  // hỏi dấu phiên bản từng kế hoạch đang mở, khác dấu mới tải: tiếng vọng thao tác của chính mình / kế hoạch kho khác không tải 3,9 MB
  dispatch_plan:         [['dispatch-plans']],
  // 23/10: bản đã lưu khi Sửa (Lưu / Khôi phục hiện ở MỌI bàn đang mở kế hoạch đó) — hỏi dấu như ba bảng kế hoạch (RPC chụp / khôi phục
  // chạm `dispatch_plan.updated_at` nên dấu đổi)
  dispatch_plan_edit:    [],
  dispatch_trip:         [],
  // bàn ghép xe: hai người cùng kéo thả một kế hoạch thấy nhau. KHÔNG kéo theo dispatch-sync / dispatch-review (03/10, quota egress):
  // kéo thả không đổi dữ liệu SAP — hai cửa đó chỉ cần làm mới khi ZSD02 / Kế hoạch xuất / dấu hoãn đổi (erp_outbound_orders, khvc_lines…)
  dispatch_trip_od:      [],
  // Sổ dấu tay · mảng · phả hệ DO · Kế hoạch xuất là ĐẦU VÀO của bàn điều vận: người khác đánh dấu / Điều lại / lấy đơn sang mảng kia /
  // đơn vào KH xuất ⇒ bàn của KHO ĐÓ thấy ngay qua `scheduleDispatchInputsCheck` (06/10 — trước đó tải thẳng ở mọi kho). Đơn rời khung
  // chờ là ghi dispatch_trip_od (trigger) ⇒ chính kế hoạch đi đường hỏi dấu phiên bản, không cần ['dispatch-plan'] ở đây.
  dispatch_od_hold:      [],   // Hoãn / Không điều OD (27/09)
  dispatch_od_segment:   [['dispatch-plans']],   // lấy đơn sang mảng khác (03/10 tối)
  dispatch_od_outside:   [['zsd02-coverage']],   // dấu Ngoài app (03/10 tối) — đổi cả "ngày tạo cần phủ" của màn upload
  od_lineage:            [],   // phả hệ DO (thay · tách · gộp) — cờ họ hàng trên bàn
  outbound_events:     [['gdo-events'], ['trip-flow'], ['dispatch-history']],   // 19–20/10: lịch sử thao tác trong popup tình trạng xe + tab Lịch sử điều vận (gộp theo coalescedInvalidate)
  khvc_lines:          [['khvc'], ['khvc-facets'], ['do-sap'], ['trip-flow']],
  automation_wrap_passes: [['automation-wrap']],
  automation_fork_moves: [['automation-fork']],
  WeighTicket:         [['weigh-tickets'], ['weigh-ticket-warehouses'], ['control-tower'], ['trip-flow']],
  SlottingPlan:        [['slotting-plans'], ['slotting-plan'], ['work-inbox']],
  SlottingPlanLine:    [['slotting-plans'], ['slotting-plan']],
  forklift_vehicles:        [['forklifts'], ['forklift-board'], ['forklift-report']],
  forklift_checklist_items: [['forklift-items']],
  forklift_daily_logs:      [['forklift-board'], ['forklift-report'], ['forklift-log'], ['forklift-logs-matrix']],
  packing_logs:             [['packing-board'], ['packing-logs'], ['packing-run-board'], ['packing-runs'], ['packing-run']],
  packing_runs:             [['packing-run-board'], ['packing-runs'], ['packing-run'], ['prod-tanks']],
  // Sản xuất — MES gđ1 (14/11): mẻ · sổ tiêu hao (rút NVL trừ InventoryEntry — bảng đó tự bắn tín hiệu tồn) · bồn · tồn trong bồn · sổ bồn
  // 18/11 f: sơ đồ bồn vẽ mẻ sắp vào kèm BƯỚC đang tới ⇒ mọi sổ đổi bước (cấp NVL · phiếu · tem · quét đổ bồn) đều chạm prod-tanks;
  // báo cáo NVL theo chu kỳ (prod-cycle / prod-cycles) đọc cùng các sổ đó
  production_batch:         [['prod-batches'], ['prod-batch'], ['prod-tanks'], ['prod-genealogy'], ['prod-cycles'], ['prod-cycle'], ['prod-consumption-raw'], ['prod-dash'], ['prod-dash-detail']],
  batch_consumption:        [['prod-batches'], ['prod-batch'], ['prod-stock'], ['prod-genealogy'], ['pallet-ledger'], ['prod-shift-report'], ['prod-tanks'], ['prod-cycle'], ['prod-consumption-raw'], ['prod-dash'], ['prod-dash-detail']],
  // NVL hết hạn chờ QA duyệt (17/11) — trang mẻ (mục chờ duyệt) + form cấp ("Lấy ở đâu" nằm dưới prod-stock) đổi ngay khi QA bấm
  mes_expiry_approval:      [['prod-batch'], ['prod-stock'], ['prod-consumption-raw']],
  production_tank:          [['prod-tanks'], ['prod-tanks-for-run'], ['prod-tank-types']],
  // 29/11 loại bồn · quy trình bồn · mã BTP ⇄ quy trình · các bồn của mẻ
  production_tank_type:     [['prod-tank-types'], ['prod-tanks']],
  production_route:         [['prod-routes'], ['prod-btp-routes'], ['prod-tanks-for-run']],
  production_material_route: [['prod-btp-routes'], ['prod-routes']],
  production_batch_tank:    [['prod-batch'], ['prod-batches'], ['prod-tanks']],
  tank_lot:                 [['prod-tanks'], ['prod-batch'], ['prod-batches'], ['prod-tanks-for-run']],
  batch_requirement:        [['prod-batch'], ['prod-tanks'], ['prod-cycle'], ['prod-dash'], ['prod-dash-detail']],
  batch_process_log:        [['prod-batch'], ['prod-tanks'], ['prod-cycle'], ['prod-batches']],   // ghi đủ ô bắt buộc ⇒ bước của mẻ đổi (F1b 25/11)
  batch_pour_scan:          [['prod-batch'], ['prod-batches'], ['prod-tanks'], ['prod-cycle']],
  production_process_form:  [['prod-process-forms'], ['prod-batch'], ['prod-batches'], ['prod-tanks']],   // ô bắt buộc của mẫu đổi ⇒ cổng mẻ đổi (F1c 25/11)
  production_shift_report:  [['prod-shift-reports'], ['prod-shift-report']],
  production_shift_count:   [['prod-shift-report']],
  // 25/11 hàng chặn (NVL đã mất): chặn khi huỷ cấp · xoá / bỏ chặn — sổ ca (tồn sổ gồm chặn), kế hoạch điều chỉnh, sổ chênh lệch, chi tiết mẻ, sổ pallet
  inventory_block:          [['prod-stock-variance'], ['prod-shift-report'], ['prod-shift-adjust-plan'], ['prod-batch'], ['pallet-ledger']],
  inventory_block_event:    [['prod-stock-variance'], ['prod-shift-report'], ['prod-shift-adjust-plan'], ['prod-batch'], ['pallet-ledger']],
  production_recipe:        [['prod-recipes'], ['prod-recipe']],
  production_material_ratio: [['prod-ratios']],   // 28/12 cặp tỷ lệ nguyên liệu (Cài đặt MES → form lập mẻ)
  production_batch_stage_tank: [['prod-batch'], ['prod-batches'], ['prod-tank-targets']],
  tank_fill_void: [['prod-batch']],
  production_recipe_line:   [['prod-recipe']],
  tank_movement:            [['prod-tank-moves'], ['prod-batch'], ['prod-genealogy'], ['packing-run'], ['prod-cycles'], ['prod-cycle'], ['prod-dash'], ['prod-dash-detail']],
  warehouse_machines:       [['machines']],
  // `Employee` ĐÃ GỠ KHỎI BẢN ĐỒ (04/08): bảng nhân sự CỐ Ý không nằm trong publication realtime và
  // không có policy đọc cho `authenticated` — dữ liệu HR chỉ ra ngoài qua API đã cắt scope. Giữ dòng
  // map ở đây là lời hứa suông: sự kiện KHÔNG BAO GIỜ tới, người đọc code lại tưởng đã có realtime.
  // Muốn realtime cho nhân sự thì phải quyết định mở đọc bảng này trước (quyết định về dữ liệu, không
  // phải kỹ thuật). Bất biến "bảng khai realtime phải nhận được sự kiện" ở gói QA 00 gác luật này.
  JobTitle:             [['job-titles'], ['employee-records'], ['employee-records-paged']],
  Department:           [['departments'], ['job-titles']],
  UserWarehouseAccess:  [['employee-record'], ['employee-records'], ['employee-records-paged']],
  Skill:                [['hr-skills'], ['hr-emp-skills']],
  EmployeeSkill:        [['hr-emp-skills']],
  LeaveRequest:         [['hr-leaves'], ['hr-leaves-paged']],
  WorkAssignmentSheet:  [['hr-sheets'], ['hr-sheet']],
  WorkAssignmentDemand: [['hr-sheet']],
  WorkAssignment:       [['hr-sheet']],
  // KPI nhân viên + Quy định & ôn đầu ca (19/12) — khoá ở api/staffKpi.ts KPI_KEYS
  kpi_rulesets:         [['kpi-config'], ['kpi-month'], ['kpi-period'], ['kpi-me']],
  kpi_criteria_sets:    [['kpi-config'], ['kpi-month']],
  kpi_criteria_groups:  [['kpi-config'], ['kpi-month']],
  kpi_criteria:         [['kpi-config'], ['kpi-month']],
  kpi_criteria_set_titles: [['kpi-config'], ['kpi-month']],
  kpi_teams:            [['kpi-config'], ['kpi-month']],
  kpi_team_titles:      [['kpi-config'], ['kpi-month']],
  kpi_team_metrics:     [['kpi-config'], ['kpi-month']],
  kpi_team_results:     [['kpi-month'], ['kpi-me']],
  kpi_events:           [['kpi-events'], ['kpi-month'], ['kpi-period'], ['kpi-me']],
  kpi_bonus:            [['kpi-month'], ['kpi-me']],
  kpi_month_exclusions: [['kpi-month'], ['kpi-period']],
  kpi_months:           [['kpi-month'], ['kpi-period'], ['kpi-me']],
  kpi_month_scores:     [['kpi-period'], ['kpi-me']],
  hr_rules:             [['hr-rules'], ['hr-rules-mine'], ['hr-rule-acks'], ['kpi-config']],
  hr_rule_categories:   [['hr-rules']],
  hr_rule_questions:    [['hr-rules'], ['hr-quiz']],
  hr_rule_acks:         [['hr-rules'], ['hr-rules-mine'], ['hr-rule-acks']],
  hr_quiz_days:         [['hr-quiz'], ['hr-quiz-report'], ['hr-attendance-matrix']],
  WorkLayout:           [['hr-layouts'], ['hr-layout']],
  WorkLayoutSkill:      [['hr-layout']],
  WorkLayoutJobTitle:   [['hr-layout']],
  ShiftRestRule:        [['hr-shift-rules']],
  Attendance:           [['hr-attendance'], ['hr-attendance-matrix'], ['hr-att-report']],
  // Chấm sao chuyến + Chi phí kho (user chốt 31/08 "2 mục này cần realtime"): kho nhận chấm sao
  // → tab Dịch vụ + khối rating trên chuyến của người khác tự cập nhật; kế toán A chốt kỳ / sửa
  // dòng chi phí → màn của kế toán B sáng ngay (trước đây phải F5). Policy SELECT: migration
  // 20260831_realtime_costs_policy (thiếu policy = sự kiện chết CÂM).
  receipt_ratings:      [['service-level'], ['receipt-rating']],
  trace_investigations: [['trace-investigations']],
  warehouse_costs:      [['warehouse-costs']],
  warehouse_cost_locks: [['warehouse-costs']],
}

// Gói tin từ trigger DB `wms_notify_change` (migration 20260902b) — TỐI THIỂU có chủ đích: tên bảng +
// loại thao tác, và CHỈ 2 bảng kèm dữ liệu dòng mà FE thật sự dùng. KHÔNG BAO GIỜ có cột nghiệp vụ:
// kênh Broadcast này là thứ DUY NHẤT vai authenticated còn đọc được ở Supabase — từ 02/09 vé realtime
// không mở được bảng nào qua PostgREST nữa (trước đó 64 policy USING(true) để nuôi postgres_changes
// đã biến vé thành chìa khoá đọc trọn DB cho mọi tài khoản đăng nhập).
interface ChangeMsg {
  table: string
  op: 'INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE' | 'REVOKE'   // REVOKE: {table:'session'} — mật khẩu vừa đổi (kênh cá nhân, 19/11)
  row_id?: string                 // DeliverySlot · ProductionImport (trigger mức dòng)
  booked_count?: number | null    // DeliverySlot UPDATE — patch cache khung giờ tức thì, không chờ refetch
}

// Patch DeliverySlot cache trực tiếp — cập nhật booked_count trong slot list VÀ trong
// slot object embedded trong TmsOrder.vehicle_slots[].slot
function patchSlotCache(msg: ChangeMsg) {
  if (msg.op !== 'UPDATE' || !msg.row_id || typeof msg.booked_count !== 'number') return
  const id = msg.row_id, booked = msg.booked_count

  // 1. Patch tms-delivery-slots cache
  queryClient.setQueriesData<DeliverySlot[]>(
    { queryKey: ['tms-delivery-slots'] },
    (old) => {
      if (!Array.isArray(old)) return old
      return old.map(s => (s.id === id ? { ...s, booked_count: booked } : s))
    }
  )

  // 2. Patch slot embedded trong TmsOrder.vehicle_slots[].slot
  const patchOrder = (o: TmsOrder): TmsOrder => ({
    ...o,
    vehicle_slots: o.vehicle_slots.map(vs =>
      vs.slot_id === id && vs.slot
        ? { ...vs, slot: { ...vs.slot, booked_count: booked } }
        : vs
    ),
  })
  // Lưới Kế hoạch đã phân trang server → cache là { rows, total… }, không phải mảng
  queryClient.setQueriesData<{ rows: TmsOrder[] }>(
    { queryKey: ['tms-orders-paged'] },
    (old) => (old?.rows ? { ...old, rows: old.rows.map(patchOrder) } : old)
  )
}

// Hai kênh Broadcast RIÊNG TƯ (đòi vé role=authenticated — setRealtimeAuth phải chạy TRƯỚC connect):
//  • `wms-db-changes`: mọi bảng — tín hiệu chung cho cả app.
//  • `wms-user-<employee_id>`: riêng user_notifications của ĐÚNG người này — thông báo đích danh không
//    làm hàng trăm máy khác cùng refetch, và không lộ ai-được-báo cho ai.
const SHARED_TOPIC = 'wms-db-changes'
let channel: RealtimeChannel | null = null
let userChannel: RealtimeChannel | null = null
let userTopic = ''
// Đang tự đóng kênh (logout) — trạng thái CLOSED lúc đó KHÔNG phải đứt kết nối.
let closing = false
// Đã từng đứt realtime kể từ lần SUBSCRIBED gần nhất — để phân biệt "nối lần đầu"
// với "nối LẠI sau đứt" (chỉ trường hợp sau mới cần invalidate toàn bộ).
let hadRealtimeDisconnect = false

// Time-based cooldown to block late Realtime events that arrive after a mutation
// settles but before all backend DB writes have propagated. isMutating() drops to 0
// the moment the HTTP response lands, but Supabase Realtime events can arrive 100-800ms
// later — creating a window where intermediate state triggers a premature refetch.
// Mutations call suppressTmsOrdersRealtime() on start (5s) and again on settle (2.5s).
let suppressTmsOrdersUntil = 0

export function suppressTmsOrdersRealtime(ms: number): void {
  suppressTmsOrdersUntil = Date.now() + ms
}

// Lịch sử quét (['outbound-scan-log']) chạy bằng RPC nặng + phân trang → KHÔNG map thẳng vào
// TABLE_QUERY_MAP (mỗi lần quét toàn hệ thống sẽ refetch ngay → bão request). Thay vào đó: THROTTLE
// — gộp burst quét, refetch tối đa 1 lần / 3s. invalidateQueries chỉ refetch query ĐANG mở (trang
// ScanLog), còn lại chỉ đánh dấu stale → không tốn gì khi không ai xem.
let scanLogTimer: ReturnType<typeof setTimeout> | null = null
function scheduleScanLogRefresh(): void {
  if (scanLogTimer) return
  scanLogTimer = setTimeout(() => {
    scanLogTimer = null
    queryClient.invalidateQueries({ queryKey: ['outbound-scan-log'] })
    queryClient.invalidateQueries({ queryKey: ['outbound-scan-log-search'] })
  }, 3000)
}

// COALESCE refetch theo từng query-key: gộp BURST sự kiện realtime thành tối đa 1
// refetch / cửa sổ. Trước đây mỗi event gọi invalidateQueries thẳng → 1 thao tác
// hàng loạt (upload, reset) hoặc HÀNG TRĂM user book cùng lúc sinh ra hàng trăm
// event → mỗi client refetch list 'tms-orders' (~2MB) hàng trăm lần → trình duyệt
// cạn kết nối (ERR_INSUFFICIENT_RESOURCES), UI không settle, BE bị dội.
// Giải: lịch trailing-edge — event đầu hẹn refetch sau COALESCE_MS, mọi event trong
// cửa sổ bị gộp. Bảng cập-nhật-liên-tục → refetch đều ~1 lần/cửa sổ thay vì N lần.
// (booked_count slot vẫn cập nhật TỨC THÌ qua patchSlotCache, không chờ refetch.)
const COALESCE_MS = 1000
// KHOÁ CHUNG CỦA MỌI MÁY (ST-13, 14/12): số "Việc" trên thanh dưới gắn ở MỌI trang điện thoại và nhận tín hiệu từ 8 bảng nóng
// (quét, nhặt lẻ, chuyến, việc xe nâng…). Gộp 1 giây thì giờ cao điểm mỗi máy gọi lại Hộp việc ~mỗi giây: 300 máy ≈ 345 lượt
// gọi DB / giây (đo tại máy 14/12: ~1,15 lượt gọi DB / lần). Khoá ở đây gộp dài + LỆCH NGẪU NHIÊN theo máy ⇒ mỗi máy tối đa
// một lần / 10–30 giây, 300 máy rải đều ≈ 10–30 lượt / giây. Mở Hộp việc / quay lại tab vẫn tải ngay (refetchOnWindowFocus).
const SLOW_SHARED_KEYS: Record<string, { baseMs: number; jitterMs: number }> = {
  'work-inbox': { baseMs: 10_000, jitterMs: 20_000 },
}
const invalidateTimers = new Map<string, ReturnType<typeof setTimeout>>()
function coalescedInvalidate(key: string[]): void {
  const id = JSON.stringify(key)
  if (invalidateTimers.has(id)) return
  const slow = SLOW_SHARED_KEYS[key[0]]
  const delay = slow ? slow.baseMs + Math.floor(Math.random() * slow.jitterMs) : COALESCE_MS
  invalidateTimers.set(id, setTimeout(() => {
    invalidateTimers.delete(id)
    queryClient.invalidateQueries({ queryKey: key })
  }, delay))
}

// KẾ HOẠCH ĐIỀU VẬN (06/10): tín hiệu của dispatch_plan / dispatch_trip / dispatch_trip_od chỉ mang {table, op} — trước đây mỗi lần
// ghi (kể cả của chính người vừa kéo thả) làm MỌI bàn đang mở tải lại CẢ kế hoạch (709 xe = 3,9 MB). Nay gộp burst rồi hỏi DẤU PHIÊN
// BẢN của từng kế hoạch đang mở (1 request nhỏ): trùng dấu đang giữ thì thôi, khác mới tải lại. Chính người này còn đang ghi (thao tác
// chưa về) thì hoãn — phần thay đổi về tới sẽ mang dấu mới. Hỏi dấu hỏng ⇒ tải lại (an toàn hơn đứng im).
const DISPATCH_PLAN_TABLES = new Set(['dispatch_plan', 'dispatch_trip', 'dispatch_trip_od', 'dispatch_plan_edit'])
let dispatchCheckTimer: ReturnType<typeof setTimeout> | null = null
function scheduleDispatchStampCheck(delay = COALESCE_MS): void {
  if (dispatchCheckTimer) return
  dispatchCheckTimer = setTimeout(() => {
    dispatchCheckTimer = null
    if (queryClient.isMutating({ mutationKey: ['dispatch-write'] })) { scheduleDispatchStampCheck(); return }
    for (const q of queryClient.getQueryCache().findAll({ queryKey: ['dispatch-plan'], type: 'active' })) {
      const id = q.queryKey[1]
      const held = (q.state.data as { stamp?: string | null } | undefined)?.stamp
      if (typeof id !== 'string') continue
      // đang tải ⇒ hỏi lại sau khi về (07/10, C63 — làm mới lúc này bị gộp vào lượt tải có thể đọc giữa lúc server còn ghi)
      const act = stampCheckAction({ fetching: q.state.fetchStatus === 'fetching', held })
      if (act === 'wait') { scheduleDispatchStampCheck(); continue }
      if (act === 'reload') { void queryClient.invalidateQueries({ queryKey: q.queryKey }); continue }
      apiClient.get(`/tms/dispatch/plans/${id}/stamp`)
        .then(r => { if ((r.data?.data?.stamp ?? null) !== held) void queryClient.invalidateQueries({ queryKey: q.queryKey }) })
        .catch(() => { void queryClient.invalidateQueries({ queryKey: q.queryKey }) })
    }
  }, delay)
}

// ĐẦU VÀO CỦA BÀN ĐIỀU VẬN (06/10): ZSD02 · Kế hoạch xuất · sổ dấu tay · mảng · phả hệ DO — tín hiệu không mang kho, nên trước đây ghi ở
// kho NÀO cũng làm MỌI bàn đang mở tải lại sync · Xem đơn · dấu tay · chi tiết OD · hàng chờ. Đo 06/10 (log Vercel 10 phút, gói QA 61 ở
// kho QA61): một bàn Ba Vì 3.529 đơn đang mở tải lại review 36 · decisions 42 · marks 38 lần ⇒ PostgREST kín 10 khe, lập nháp ở kho kia
// quá 8 s ⇒ 503. Nay gộp burst rồi hỏi DẤU ĐẦU VÀO của từng kho đang xem (1 câu nhẹ, RPC dispatch_inputs_stamp): trùng dấu đã giữ thì
// thôi, khác mới tải các khoá nặng của ĐÚNG kho đó. Lần hỏi đầu chưa có dấu để so ⇒ tải (thà thừa một lần còn hơn bỏ sót).
const DISPATCH_INPUT_TABLES = new Set(['erp_outbound_orders', 'khvc_lines', 'dispatch_od_hold', 'dispatch_od_outside', 'dispatch_od_segment', 'od_lineage'])
const DISPATCH_INPUT_KEYS = ['dispatch-sync', 'dispatch-review', 'dispatch-marks', 'dispatch-od']   // theo id kế hoạch
const dispatchInputsHeld = new Map<string, string>()   // kho → dấu đầu vào lúc tải gần nhất
let dispatchInputsTimer: ReturnType<typeof setTimeout> | null = null
function scheduleDispatchInputsCheck(): void {
  if (dispatchInputsTimer) return
  dispatchInputsTimer = setTimeout(() => {
    dispatchInputsTimer = null
    const plansOf = new Map<string, string[]>()   // kho → kế hoạch đang mở của kho đó
    for (const q of queryClient.getQueryCache().findAll({ queryKey: ['dispatch-plan'], type: 'active' })) {
      const id = q.queryKey[1], wh = (q.state.data as { warehouse_id?: string } | undefined)?.warehouse_id
      if (typeof id === 'string' && wh) plansOf.set(wh, [...(plansOf.get(wh) ?? []), id])
    }
    for (const q of queryClient.getQueryCache().findAll({ queryKey: ['dispatch-decisions'], type: 'active' })) {
      const wh = q.queryKey[1]
      if (typeof wh === 'string' && wh && !plansOf.has(wh)) plansOf.set(wh, [])
    }
    for (const [wh, ids] of plansOf) {
      apiClient.get('/tms/dispatch/inputs-stamp', { params: { warehouse_id: wh } })
        .then(r => (r.data?.data?.stamp ?? null) as string | null, () => null)
        .then(s => {
          if (s && dispatchInputsHeld.get(wh) === s) return
          if (s) dispatchInputsHeld.set(wh, s)
          for (const id of ids) for (const k of DISPATCH_INPUT_KEYS) void queryClient.invalidateQueries({ queryKey: [k, id] })
          void queryClient.invalidateQueries({ queryKey: ['dispatch-decisions', wh] })
        })
    }
  }, COALESCE_MS)
}

// Đổi mật khẩu ⇒ trigger DB phát {table:'session', op:'REVOKE'} lên kênh CÁ NHÂN (migration 20261119d). Shell đăng ký việc cần
// làm (kiểm lại phiên) — đăng ký từ ngoài để file này không phải import authStore (authStore đã import file này ⇒ vòng).
let sessionRevokedHandler: (() => void) | null = null
export function setSessionRevokedHandler(fn: (() => void) | null): void { sessionRevokedHandler = fn }
function onChange(msg: ChangeMsg): void {
  if (!msg?.table) return
  if (msg.table === 'session') { if (msg.op === 'REVOKE') sessionRevokedHandler?.(); return }
  if (msg.table === 'DeliverySlot') patchSlotCache(msg)
  if (DISPATCH_PLAN_TABLES.has(msg.table)) scheduleDispatchStampCheck()
  if (DISPATCH_INPUT_TABLES.has(msg.table)) scheduleDispatchInputsCheck()

  // Lịch sử quét: refetch throttle khi có quét xuất/nhặt lẻ thay đổi
  if (msg.table === 'OutboundScanEntry') scheduleScanLogRefresh()

  // Khi ProductionImport thay đổi (kể cả SQL-level delete), xóa localStorage
  // list cache để tránh ghost record flash khi component mount lại.
  if (msg.table === 'ProductionImport') {
    try {
      Object.keys(localStorage)
        .filter(k => k.startsWith('wms:io:'))
        .forEach(k => localStorage.removeItem(k))
      if (msg.op === 'DELETE' && msg.row_id) localStorage.removeItem(`wms:io-detail:${msg.row_id}`)
    } catch {}
  }

  // Invalidate để eventual consistency (background refetch sau patch)
  const keys = TABLE_QUERY_MAP[msg.table]
  if (!keys) return

  // Trong window suppressTmsOrdersUntil (set bởi booking mutations), bỏ qua
  // invalidation tms-orders — tránh intermediate state từ sequential DB writes.
  // isMutating() bị loại khỏi check vì nó block cả gate mutations (same SPA).
  const suppress = Date.now() < suppressTmsOrdersUntil
  keys.forEach((k) => {
    if (suppress && (k[0] === 'tms-orders-paged' || k[0] === 'tms-orders-summary')) return
    coalescedInvalidate(k)
  })
}

// Kênh nào ĐANG SỐNG (đã SUBSCRIBED, chưa đứt). 10/12: bỏ hẳn hỏi định kỳ — dữ liệu mới đến qua realtime, F5, hoặc lượt invalidate toàn bộ khi kênh nối lại (28/11, đo hạn mức:
// chuông hỏi lại cảnh báo mỗi 2 phút ở MỌI tab đang mở, ~25 KB/lần ≈ 750 KB/giờ/tab + 30 lượt gọi Vercel/giờ, trong khi
// realtime đã báo ngay khi bảng đổi). Nhãn kênh: 'kênh chung' (bảng nghiệp vụ) · 'kênh cá nhân' (user_notifications).
export type RealtimeChannelLabel = 'kênh chung' | 'kênh cá nhân'
const liveChannels = new Set<RealtimeChannelLabel>()
export const isRealtimeLive = (label: RealtimeChannelLabel) => liveChannels.has(label)

function onStatus(label: RealtimeChannelLabel) {
  return (status: string, err?: Error) => {
    if (status === 'SUBSCRIBED') liveChannels.add(label)
    else liveChannels.delete(label)
    if (status === 'SUBSCRIBED') {
      // Nối LẠI sau khi đứt (không phải lần subscribe đầu): mọi event trong lúc đứt
      // đã mất vĩnh viễn → invalidate toàn bộ để list refetch, xóa dữ liệu stale.
      if (hadRealtimeDisconnect) {
        hadRealtimeDisconnect = false
        console.info(`[realtime] ${label} reconnected — invalidating all queries (missed events)`)
        queryClient.invalidateQueries()
      } else {
        console.info(`[realtime] ${label} connected`)
      }
    }
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || (status === 'CLOSED' && !closing)) {
      hadRealtimeDisconnect = true
      // "Unauthorized" ở đây = thiếu vé (chưa setRealtimeAuth / SUPABASE_JWT_SECRET chưa cấu hình)
      console.warn(`[realtime] ${label} disconnected, retrying:`, status, err?.message ?? '')
    }
  }
}

export function connectRealtimeEvents(employeeId?: string | null): void {
  if (!supabaseClient) return
  closing = false

  if (!channel) {
    channel = supabaseClient
      .channel(SHARED_TOPIC, { config: { private: true } })
      .on('broadcast', { event: 'db_change' }, ({ payload }) => onChange(payload as ChangeMsg))
      .subscribe(onStatus('kênh chung'))
  }

  // Kênh cá nhân đi theo NGƯỜI ĐANG ĐĂNG NHẬP: đổi tài khoản trong cùng tab SPA → đổi kênh.
  const topic = employeeId ? `wms-user-${employeeId}` : ''
  if (userChannel && userTopic !== topic) {
    supabaseClient.removeChannel(userChannel)
    userChannel = null
    userTopic = ''
  }
  if (topic && !userChannel) {
    userTopic = topic
    userChannel = supabaseClient
      .channel(topic, { config: { private: true } })
      .on('broadcast', { event: 'db_change' }, ({ payload }) => onChange(payload as ChangeMsg))
      .subscribe(onStatus('kênh cá nhân'))
  }
}

export function disconnectRealtimeEvents(): void {
  if (!supabaseClient) return
  closing = true
  liveChannels.clear()
  if (channel) { supabaseClient.removeChannel(channel); channel = null }
  if (userChannel) { supabaseClient.removeChannel(userChannel); userChannel = null; userTopic = '' }
}
