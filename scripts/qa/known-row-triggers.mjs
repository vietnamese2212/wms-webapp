// Trigger FOR EACH ROW có ghi bảng (hoặc phát realtime) ĐÃ CÂN NHẮC — lớp C79. Dùng chung: gói QA 00 mục 14d (hỏi DB thật) và
// backend/tests/unit/rowTriggerWrites.test.ts (đọc migration, chạy ở pre-push). Thêm dòng ⇒ ghi lý do.
export const KNOWN_ROW_TRIGGERS = [
  'DeliverySlot :: trg_wms_notify',             // realtime từng dòng CÓ CHỦ Ý: payload mang booked_count của đúng khung giờ
  'InventoryEntry :: trg_wms_replan_enqueue',   // hàng đợi sắp lại (upsert một dòng/kho-ngày, rẻ) — chưa đo thành vấn đề
  'OutboundItem :: trg_outbound_qty_reduced',   // sổ "cắt kế hoạch" — chỉ nổ khi cartons_ordered GIẢM, không phải ghi lô
  'ProductionImport :: trg_wms_notify',         // realtime từng dòng có chủ ý (row_id)
  'dispatch_od_hold :: trg_dispatch_od_hold_leave_pools',
  'dispatch_od_outside :: trg_dispatch_od_outside_leave_pools',   // dấu tay: vài dòng một lần
  'user_notifications :: trg_wms_notify',       // realtime theo người nhận (topic riêng) — bắt buộc từng dòng
  // 28/11 (đợt test app — hai trigger mọc từ 19/11 và 25/11 mà không ai thấy vì qa-smoke chỉ chạy tay từ 27/10):
  'Employee :: trg_employee_password_changed',  // BEFORE … OF password: phải từng dòng mới đặt được NEW.password_changed_at; chỉ nổ khi ĐỔI mật khẩu
                                                // (một tài khoản một lần, không có cửa đổi mật khẩu theo lô) + tín hiệu đá phiên đi kênh riêng của người đó
  'tank_movement :: trg_mes_batch_first_fill',  // có WHEN (kind = FILL và có mẻ): mỗi lần nạp bồn là MỘT dòng do RPC ghi, chỉ đóng dấu first_filled_at lần đầu
  // 14/12 (test app tại máy — mọc từ 30/11, migration 20261130_mes_dich_child_liters):
  'Material :: trg_material_dich',              // BEFORE … OF dich_*: phải từng dòng mới đặt được NEW.dich_default; chỉ UPDATE các mã dịch ANH EM
                                                // khi đổi mặc định (vài dòng, có index dich_parent_id); ghi lô Mã hàng không đổi cột dich_* thì nhánh ghi không chạy
  // 27/12 (mốc đóng phiếu mẻ, migration 20261227c): Postgres chỉ cho HOÃN TỚI COMMIT với trigger từng dòng (CONSTRAINT TRIGGER), mà mốc đóng phải
  // xét sau khi cả lệnh ghi xong. Đều có WHEN: chỉ nổ khi tình trạng đổi thật; một lệnh chạm vài mẻ (các mẻ trong một bồn), không có cửa ghi lô.
  'production_batch :: trg_mes_close_batch',
  'batch_process_log :: trg_mes_close_log',
  'tank_lot :: trg_mes_close_lot',
  'Warehouse :: trg_mes_close_wh',              // tắt "Chặn theo từng bước" ở Cài đặt MES: một kho một lần
  'production_process_form :: trg_mes_close_form',
]
