-- Sổ in tem pallet: cột số lượng chuyển từ số nguyên sang số thập phân (16/12).
--
-- Vì sao: "In lại từ tồn kho" ghi vào sổ số lượng đang có trên pallet (`InventoryEntry.cartons_imported`), cột này là số
-- thập phân — pallet lẻ (mã cân / đong, pallet đã tách) có số như 12,5. Cột `PalletLabelPrint.qty` lại là integer
-- (20260613_pallet_label_print_log.sql) ⇒ Postgres từ chối cả lệnh ghi (22P02) ⇒ tem vẫn in ra giấy nhưng KHÔNG có dòng nào
-- trong Lịch sử in / Truy cứu, cảnh báo "đã in trước đó" không bao giờ hiện cho pallet đó.
-- Đổi kiểu không làm mất số cũ (mọi số nguyên là numeric hợp lệ). Không view nào phụ thuộc cột; hai RPC đọc cột
-- (pallet_prints_page / pallet_prints_facets) trả jsonb nên không phải sửa. Sổ đóng gói đọc số này vào
-- `packing_logs.qty_cartons` (numeric) — cùng kiểu.

BEGIN;

ALTER TABLE "PalletLabelPrint" ALTER COLUMN qty TYPE numeric USING qty::numeric;

COMMIT;

NOTIFY pgrst, 'reload schema';
