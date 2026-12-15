-- ST-C02 (rà Gemini 10/12, làm 15/12): chỉ mục RIÊNG cho dòng KIỂM KÊ của StocktakeLog.
--
-- Phần nghiệp vụ của đề xuất ("chuyển vị trí ≠ kiểm kê") đã xong từ 10/12 (cột `is_count`, migration 20261210). Phần còn lại là
-- tốc độ: `cycle_count_info` (Luân phiên ABC) tính "lần kiểm gần nhất" = MAX(counted_at) GROUP BY mã trên các dòng `is_count`,
-- nhưng chỉ mục (warehouse_id, material_id, counted_at) không mang `is_count` ⇒ phải đọc cả dòng chuyển vị trí (đa số sổ) để lọc.
-- Đo DB tại máy, kho thử 2 triệu dòng (5 % là dòng kiểm): 511 ms quét cả bảng (nóng; lạnh 33 s) → 11 ms quét chỉ mục thuần,
-- chỉ mục mới 1 MB (chỉ mục đủ hiện có 23 MB). Không cần bảng tóm tắt riêng (đề xuất phương án 2) — thêm bảng là thêm một sổ
-- phải giữ khớp ở mọi cửa ghi.
--
-- Production: bảng lớn thì tạo bằng CREATE INDEX CONCURRENTLY ngoài giao dịch (xem SCHEMA_REVIEW.md mục (r)).

BEGIN;
CREATE INDEX IF NOT EXISTS idx_stocktakelog_count_wh_mat
  ON public."StocktakeLog" (warehouse_id, material_id, counted_at DESC)
  WHERE is_count;
COMMIT;
