-- Báo cáo KPI toàn mạng: biểu đồ theo NGÀY gọi warehouse_kpi cho từng ngày (31 lần / tháng). Mỗi lần đọc hết
-- InventoryEntry (lọc ngày nhập khi KHÔNG chọn kho — chỉ mục sẵn có bắt đầu bằng warehouse_id nên không dùng được)
-- và hết OutboundScanEntry (tìm vài dòng vi phạm thứ tự xuất). Hai chỉ mục này chỉ đổi đường đọc, không đổi số.
CREATE INDEX IF NOT EXISTS idx_ie_importdate ON public."InventoryEntry" (import_date);
CREATE INDEX IF NOT EXISTS idx_ose_rotation_violation ON public."OutboundScanEntry" (scanned_at) WHERE rotation_violation IS NOT NULL;
