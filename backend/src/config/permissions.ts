export const ALL_PERMISSIONS: Record<string, string[]> = {
  inventory:    ['view', 'adjust', 'move_location', 'recode', 'qa_update', 'update_ncc', 'update_prod_date', 'export', 'import'],
  inbound:      ['view', 'create', 'edit', 'scan', 'edit_pallet', 'force_edit_pallet', 'delete_pallet', 'force_delete_pallet', 'cancel', 'complete', 'uncomplete', 'putaway_override', 'export', 'recall_manage', 'upload', 'upload_receive'],
  outbound:     ['view', 'prepare', 'create', 'quick_export', 'import', 'edit', 'assign', 'unassign', 'start', 'unstart', 'scan', 'complete', 'uncomplete', 'cancel', 'reconcile', 'weigh_waive', 'gate_waive', 'rotation_override', 'set_date', 'push_transfer'],
  scanlog:      ['view', 'export'],
  // Truy xuất lô (28/08): ghép tồn + xuất + khách hàng vào một màn — rộng hơn từng trang lẻ nên
  // là quyền riêng, không đi ké inventory.view/scanlog.view. Export tách theo luật 26/07.
  traceability: ['view', 'export', 'investigate'],
  loosepicking: ['view', 'scan', 'complete', 'recalc'],
  stocktake:    ['view', 'scan', 'complete', 'export'],
  locations:    ['view', 'create', 'edit', 'delete', 'import', 'export', 'print_label'],
  employees:    ['view'],
  user_admin:   ['view', 'create', 'edit', 'set_password', 'unlock', 'delete', 'manage_roles', 'audit_log'],
  wms_settings: ['view', 'manage_warehouse', 'manage_type', 'manage_unit', 'manage_zone', 'manage_shift', 'manage_qa', 'manage_machine', 'manage_system'],
  tms_plan:          ['view', 'create', 'edit', 'delete', 'add_vehicle', 'release', 'change_date', 'book', 'revoke', 'upload_outbound', 'upload_inbound', 'confirm_receipt', 'confirm_delivery', 'export'],
  tms_vehicle_types: ['view', 'create', 'edit', 'delete'],
  freight:           ['view', 'manage', 'export'],   // Cước vận chuyển: bảng cước · phụ phí · phân tuyến ĐVVT (20260923)
  dispatch:          ['view', 'plan', 'confirm', 'export', 'customer_vehicles'],   // Điều vận: kế hoạch ghép chuyến nháp → Xác nhận ghi Kế hoạch xuất (20260924)
  tms_slots:         ['view', 'create', 'edit', 'delete'],
  tms_companies:     ['view', 'create', 'edit', 'delete', 'import', 'export'],   // Đơn vị vận tải (30/12 tách khỏi NCC)
  suppliers:         ['view', 'create', 'edit', 'delete', 'import', 'export'],   // Nhà cung cấp: cùng bảng TransportCompany, type = 'NCC'
  tms_vehicles:      ['view', 'create', 'edit', 'delete'],
  gate_registration: ['view', 'create', 'edit', 'delete', 'call', 'entry', 'exit'],
  weigh_station: ['view', 'match'],
  automation:        ['view', 'export', 'apply'],   // Kết quả của các máy dùng camera (30/12); apply = ghi lượt camera xe nâng vào tồn (31/12), cửa ghi kiểm thêm quyền chuyển vị trí / quét nhập / tạo phiếu
  dashboard:         ['view', 'kpi_target', 'kpi_note'],   // Trang Tổng quan (19/08); kpi_target = đặt mục tiêu G/Y/R tab KPI (08/09); kpi_note = sửa diễn giải KPI trong nút ⓘ (09/09)
  control_tower:     ['view'],
  // Chi phí kho (27/08): TIỀN là dữ liệu nhạy cảm — tách hẳn khỏi `dashboard.view`, ai không có
  // `warehouse_cost.view` vẫn xem được tấn/công/tăng ca nhưng KHÔNG thấy ô nào có tiền.
  warehouse_cost:    ['view', 'edit', 'lock', 'manage_item'],
  alerts:            ['view', 'ack'],   // Trung tâm cảnh báo (06/08): view = xem + nhận push cảnh báo mới theo kho; ack riêng
  slotting:          ['view', 'plan', 'delete', 'complete', 'cancel', 'reopen', 'configure'],   // Tối ưu vị trí: mỗi nút 1 quyền (tách 05/08 — tạo / xóa / hoàn thành / hủy / mở lại / tab Cài đặt)
  warehouse_map:     ['view', 'edit'],   // Sơ đồ kho (08/09): view = xem bản vẽ + tồn theo ô + tìm pallet + đường đi; edit = dựng khung / đặt vị trí / cửa-bãi / kệ-sàn
  directed_work:     ['view', 'confirm', 'replan'],   // Việc cần làm (10/09): 3 bảng theo vai; confirm = nút "✓ Xong" của xe nâng; replan = sắp lại kế hoạch chuyến
  fill:              ['view', 'plan', 'cancel', 'change_dest', 'assign', 'execute'],   // Fill hàng: mỗi nút 1 quyền (tách 05/08 — ra lệnh / hủy dòng·lệnh / đổi vị trí đến / gán người / quét)
  forklift:          ['view', 'check', 'delete_check', 'manage_vehicle', 'manage_item'],   // Xe nâng: ghi-sửa check ≠ xóa bản ghi (tách 05/08) / danh mục xe / danh mục hạng mục
  packing:           ['view', 'record', 'open_run', 'edit', 'cancel', 'export'],   // Sổ đóng gói (11/08): open_run = mở/đóng TRANG SỔ (lệnh) ≠ record = quét pallet; export riêng theo luật 26/07
  production:        ['view', 'open_batch', 'consume', 'reverse', 'qa_release', 'manage_tank', 'tank_ops', 'export', 'configure', 'manage_recipe', 'view_recipe', 'shift_report', 'process_log', 'edit_requirement', 'approve_lead', 'approve_qa', 'print_label', 'pour', 'approve_expired', 'off_route', 'manage_dich', 'unfill', 'view_closed'],   // MES gđ1 (14/11): mẻ chế biến · rút NVL vào mẻ · huỷ dòng rút · QA lô BTP · danh mục bồn · nạp/chuyển/điều chỉnh/xả bồn
  inbound_plan:      ['view', 'edit'],   // create/delete/cancel ĐÃ BỎ (mồ côi — đi theo tms_plan.upload_inbound/edit)
  materials:         ['view', 'create', 'edit', 'import', 'export', 'delete'],
  customers:         ['view', 'edit', 'import', 'manage_channel', 'create_channel', 'locate', 'geocode'],   // Khách hàng / Nơi nhận + Kênh (20260911) · toạ độ (01/10: locate = chấm tay/GPS, geocode = máy định vị)
  pallet_print:      ['view', 'generate', 'reprint', 'history', 'audit'],
  pallet_ops:        ['view', 'merge', 'ungroup', 'split'],
  work_skill:        ['view', 'create', 'edit', 'delete', 'assign'],
  leave:             ['view', 'request', 'approve', 'delete', 'export'],
  work_assignment:   ['view', 'create', 'edit', 'publish', 'delete', 'manage_layout', 'manage_shift_rules'],
  attendance:        ['view', 'self_log', 'edit', 'report'],
  staff_kpi:         ['view', 'log', 'approve', 'score_bonus', 'team_result', 'close_month', 'reopen_month', 'configure', 'export'],   // KPI nhân viên (19/12): xem bảng điểm kho · ghi lỗi/khen · duyệt · chấm thưởng năng lực · nhập KPI nhóm · chốt / mở lại tháng · cấu hình luật-tiêu chí-nhóm · xuất Excel. "Điểm của tôi" chỉ cần đăng nhập
  hr_rules:          ['manage', 'report'],   // Quy định & ôn đầu ca (19/12): viết / sửa quy định + câu ôn · xem ai đã xác nhận, báo cáo ôn. Đọc quy định của mình + ôn chỉ cần đăng nhập
  external_do_sap:   ['view', 'create', 'edit', 'delete', 'export'],   // Dữ liệu bên ngoài → tab DO SAP (raw ERP/SAP)
  external_khvc:     ['view', 'create', 'edit', 'delete'],   // Dữ liệu bên ngoài → tab Kế hoạch xuất (raw KHVC/điều vận)
}

/** Quyền được TÌM MÃ HÀNG (`GET /masterdata/materials`) — ô chọn mã nằm trong form của nhiều module (lớp lỗi C115: route tra cứu của
 *  module khác không nhận quyền của module mới ⇒ chỉ superadmin chọn được mã). Thêm form mới có ô chọn mã ⇒ thêm quyền gác form đó vào đây.
 *  Sản xuất: Mở / Sửa mẻ (open_batch) · QA LẬP mẻ ở kho không định mức (approve_qa, 27/11) · sửa định mức / danh sách NVL của mẻ
 *  (edit_requirement) · Định mức (manage_recipe) · hạn lưu bồn ở Cài đặt MES (configure).
 *  In tem pallet: cả 4 tab tra mã (tạo tem, in lại, lịch sử, đối soát). Đặt lịch xe: bảng hàng của đơn nhập (xem / tạo / sửa / nạp
 *  kế hoạch nhập) — thiếu thì vai thật thấy ô chọn mã trống và số lượng không quy đổi thùng (rà Gemini 10/12, Nhập kho).
 *  Test: tests/unit/materialLookupPerms.test.ts */
export const MATERIAL_LOOKUP_PERMS: [string, string][] = [
  ['materials', 'view'], ['inbound', 'view'], ['inbound', 'create'], ['external_do_sap', 'create'],
  ['production', 'open_batch'], ['production', 'approve_qa'], ['production', 'edit_requirement'], ['production', 'manage_recipe'], ['production', 'configure'],
  ['pallet_print', 'generate'], ['pallet_print', 'reprint'], ['pallet_print', 'history'], ['pallet_print', 'audit'],
  ['tms_plan', 'view'], ['tms_plan', 'create'], ['tms_plan', 'edit'], ['tms_plan', 'upload_inbound'],
]
