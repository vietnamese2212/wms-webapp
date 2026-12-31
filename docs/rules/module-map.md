# Bản đồ module — bản đủ cột (chuyển từ CLAUDE.md 13/12/2026)

CLAUDE.md giữ bảng rút gọn (key · nhãn · file). Actions là bản sao của `ALL_PERMISSIONS` trong `backend/src/config/permissions.ts`; khi lệch, code thắng.

| Module key | Nhãn (bảng quyền) | Trang / Menu | Actions (theo `ALL_PERMISSIONS`) | Chi tiết |
|---|---|---|---|---|
| `inventory` | Tồn kho | Tồn kho (+ Sổ pallet) | view, adjust, move_location, recode, qa_update, update_ncc, update_prod_date, export, import | [docs/modules/inventory.md](docs/modules/inventory.md) |
| `inbound` | Nhập kho | Nhập kho (+ Hàng trả về) | view, create, edit, scan, edit_pallet, force_edit_pallet, delete_pallet, force_delete_pallet, cancel, complete, uncomplete, putaway_override, export, recall_manage, upload, upload_receive | [docs/modules/inbound.md](docs/modules/inbound.md) |
| `outbound` | Xuất kho | Xuất kho · Chốt %Date · Quy định date (4 rule Bắt đầu chuyến, dẫn xuất từ SAP) | view, prepare, create, quick_export, import, edit, assign, unassign, start, unstart, scan, complete, uncomplete, cancel, reconcile, weigh_waive, gate_waive, rotation_override, set_date, push_transfer | [docs/modules/outbound.md](docs/modules/outbound.md) |
| `scanlog` | Lịch sử quét | Lịch sử quét | view, export | [docs/modules/scanlog.md](docs/modules/scanlog.md) |
| `traceability` | Truy xuất lô | Truy xuất lô (menu Báo cáo) | view, export, investigate | [docs/modules/traceability.md](docs/modules/traceability.md) |
| `loosepicking` | Nhặt lẻ | Nhặt lẻ (+ Tối ưu tuyến) | view, scan, complete, recalc | [docs/modules/loosepicking.md](docs/modules/loosepicking.md) |
| `stocktake` | Kiểm kho | Kiểm kho (4 tab, Luân phiên ABC) | view, scan, complete, export | [docs/modules/stocktake.md](docs/modules/stocktake.md) |
| `locations` | Vị trí kho | Vị trí kho (+ tab Sơ đồ kho) | view, create, edit, delete, import, export, print_label | [docs/modules/locations.md](docs/modules/locations.md) |
| `materials` | Mã hàng | Mã hàng (+ Nhà sản xuất) | view, create, edit, import, export, delete | [docs/modules/materials.md](docs/modules/materials.md) |
| `customers` | Khách hàng | Khách hàng (menu Cấu hình) — kênh · mức date · toạ độ điểm giao | view, edit, import, manage_channel, create_channel, locate, geocode | [docs/modules/customers.md](docs/modules/customers.md) |
| `external_do_sap` | Dữ liệu bên ngoài → DO SAP | Dữ liệu bên ngoài → DO SAP · Chưa có OD (ZSD02 / VL06O) | view, create, edit, delete, export | [docs/modules/external_do_sap.md](docs/modules/external_do_sap.md) |
| `pallet_print` | In tem pallet | In tem pallet | view, generate, reprint, history, audit | [docs/modules/pallet_print.md](docs/modules/pallet_print.md) |
| `pallet_ops` | Dồn / Tách pallet | Dồn / Tách pallet | view, merge, ungroup, split | [docs/modules/pallet_ops.md](docs/modules/pallet_ops.md) |
| `wms_settings` | Cài đặt WMS | Cài đặt WMS (kho, loại kho, ĐK bảo quản, khu, ca, QA, máy, hệ thống) | view, manage_warehouse, manage_type, manage_unit, manage_zone, manage_shift, manage_qa, manage_machine, manage_system | [docs/modules/wms_settings.md](docs/modules/wms_settings.md) |
| `employees` | Sơ đồ tổ chức (xem) | Sơ đồ tổ chức | view | [docs/modules/employees.md](docs/modules/employees.md) |
| `user_admin` | Quản lý người dùng | Quản lý người dùng (+ Nhật ký) | view, create, edit, set_password, unlock, delete, manage_roles, audit_log | [docs/modules/user_admin.md](docs/modules/user_admin.md) |
| `work_skill` | Vị trí & Skill | trong Quản lý người dùng | view, create, edit, delete, assign | [docs/modules/work_skill.md](docs/modules/work_skill.md) |
| `schedule` | Lịch làm việc | Lịch làm việc | _(không có trong config)_ | [docs/modules/schedule.md](docs/modules/schedule.md) |
| `work_assignment` | Phân công lịch làm việc | Phân công (Layout · Quy tắc ca) | view, create, edit, publish, delete, manage_layout, manage_shift_rules | [docs/modules/work_assignment.md](docs/modules/work_assignment.md) |
| `attendance` | Chấm công | Chấm công | view, self_log, edit, report | [docs/modules/attendance.md](docs/modules/attendance.md) |
| `leave` | Nghỉ phép | Chấm công → tab Nghỉ phép | view, request, approve, delete, export | [docs/modules/leave.md](docs/modules/leave.md) |
| `tms_plan` | Vận chuyển: Đặt lịch & Chuyển kho | TMS Bookings (Đặt lịch · Chuyển kho) | view, create, edit, delete, add_vehicle, release, change_date, book, revoke, upload_outbound, upload_inbound, confirm_receipt, export | [docs/modules/tms_plan.md](docs/modules/tms_plan.md) |
| `tms_vehicle_types` | TMS — Loại xe | Cài đặt TMS — Loại xe + Mã dòng xe | view, create, edit, delete | [docs/modules/tms_vehicle_types.md](docs/modules/tms_vehicle_types.md) |
| `freight` | Cước vận chuyển | Cước vận chuyển (menu TMS) | view, manage, export | [docs/modules/freight.md](docs/modules/freight.md) |
| `dispatch` | Điều vận | Điều vận (menu TMS) | view, plan, confirm, export, customer_vehicles | [docs/modules/dispatch.md](docs/modules/dispatch.md) |
| `tms_slots` | TMS — Khung giờ | Cài đặt TMS — Khung giờ | view, create, edit, delete | [docs/modules/tms_slots.md](docs/modules/tms_slots.md) |
| `suppliers` | Nhà cung cấp | Nhà cung cấp (menu Cấu hình) | view, create, edit, delete, import, export | [docs/modules/suppliers.md](docs/modules/suppliers.md) |
| `tms_companies` | Đơn vị vận tải | Đơn vị vận tải (menu Cấu hình) | view, create, edit, delete, import, export | [docs/modules/tms_companies.md](docs/modules/tms_companies.md) |
| `tms_vehicles` | TMS — Xe | Cài đặt TMS — Xe | view, create, edit, delete | [docs/modules/tms_vehicles.md](docs/modules/tms_vehicles.md) |
| `gate_registration` | Đăng ký cổng | Đăng ký cổng | view, create, edit, delete, call, entry, exit | [docs/modules/gate_registration.md](docs/modules/gate_registration.md) |
| `automation` | Automation (kết quả máy dùng camera) | Automation (menu Kho WMS), tab Máy quấn · Xe nâng | view, export, apply | [docs/modules/automation.md](docs/modules/automation.md) |
| `weigh_station` | Phiếu cân (trạm cân) | Phiếu cân | view, match | [docs/modules/weigh_station.md](docs/modules/weigh_station.md) |
| `dashboard` | Dashboard (Tổng quan) | Tổng quan (+ tab KPI, Dịch vụ) | view, kpi_target, kpi_note | [docs/modules/dashboard.md](docs/modules/dashboard.md) |
| `warehouse_cost` | Chi phí kho | Chi phí kho | view, edit, lock, manage_item | [docs/modules/warehouse_cost.md](docs/modules/warehouse_cost.md) |
| `control_tower` | Giám sát vận hành | Giám sát vận hành | view | [docs/modules/control_tower.md](docs/modules/control_tower.md) |
| `alerts` | Cảnh báo vận hành | Thông báo + nút chuông | view, ack | [docs/modules/alerts.md](docs/modules/alerts.md) |
| `slotting` | Tối ưu vị trí (Slotting) | Tối ưu vị trí | view, plan, delete, complete, cancel, reopen, configure | [docs/modules/slotting.md](docs/modules/slotting.md) |
| `warehouse_map` | Sơ đồ kho | Sơ đồ kho (tab của Vị trí kho) | view, edit | [docs/modules/warehouse_map.md](docs/modules/warehouse_map.md) |
| `directed_work` | Việc cần làm | Việc cần làm (+ Hộp việc) | view, confirm, replan | [docs/modules/directed_work.md](docs/modules/directed_work.md) |
| `fill` | Fill hàng (nhặt lẻ) | Fill hàng | view, plan, cancel, change_dest, assign, execute | [docs/modules/fill.md](docs/modules/fill.md) |
| `forklift` | Xe nâng | Xe nâng (check list) | view, check, delete_check, manage_vehicle, manage_item | [docs/modules/forklift.md](docs/modules/forklift.md) |
| `packing` | Sổ đóng gói | Sổ đóng gói | view, record, open_run, edit, cancel, export | [docs/modules/packing.md](docs/modules/packing.md) |
| `inbound_plan` | Kế hoạch nhập chuyển kho | trong TMS Bookings (tab Kế hoạch) | view, edit | [docs/modules/inbound_plan.md](docs/modules/inbound_plan.md) |
| `external_khvc` | Dữ liệu bên ngoài → Kế hoạch xuất | Dữ liệu bên ngoài → Kế hoạch xuất | view, create, edit, delete | [docs/modules/external_khvc.md](docs/modules/external_khvc.md) |
| `production` | Sản xuất (Mẻ chế biến · Bồn) | Mẻ chế biến · Bồn · Báo cáo NVL · Định mức · Cài đặt MES (nhóm menu cấp 1 "Sản xuất (MES)") — MES gđ1 | view, open_batch, consume, reverse, qa_release, manage_tank, tank_ops, export, configure, manage_recipe, view_recipe, shift_report, process_log, edit_requirement, approve_lead, approve_qa, print_label, pour, approve_expired, off_route, manage_dich, unfill | [docs/modules/production.md](docs/modules/production.md) |
| `help` | Hỗ trợ | Hỗ trợ → Hướng dẫn sử dụng (bài đánh số theo thứ tự người mới cần học: Bắt đầu (ai cũng thấy) · Mã hàng · In tem · Nhập kho · Tồn kho · Dồn/Tách · Kiểm kê · MES · Truy xuất lô · Lịch sử quét — mỗi bài theo module của nó) | _(không có trong config — ai đăng nhập cũng vào; từng bài theo quyền xem module của bài)_ | [docs/modules/help.md](docs/modules/help.md) |
