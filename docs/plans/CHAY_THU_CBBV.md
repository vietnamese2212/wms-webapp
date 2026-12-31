# Chuẩn bị chạy thử kho Chế biến Ba Vì (CBBV)

Người dùng chốt 31/12/2026: chạy thật trên bản `dev` đang có (không mở DB riêng), vướng đâu sửa đó.

**Số liệu CBBV trên staging từ 31/12/2026 12:30 là của người dùng:** bộ kiểm không được xóa, sửa hay ghi vào kho này; chỉ dùng dữ liệu mang tag và tự dọn. Muốn thử nặng thì dùng DB tại máy.

## Đã xong
- Dọn số liệu thử của **riêng CBBV** (người dùng chốt, kho khác để nguyên): 256 dòng tồn, tem, phiếu nhập, file nhập, mẻ. Giữ 14 bồn, 4 vị trí, công thức, định mức, tuyến ống. Bản sao lưu trong DB: `bak_20261231_1230`; ghi trả bằng `node scripts/ops/reset-warehouse-data.mjs CBBV --restore bak_20261231_1230`. Chạy ổn vài tuần thì hỏi người dùng rồi xóa lược đồ này.
- Tắt khoá API `test-exploit-key` và tài khoản `SIMDAYBOT` (người dùng duyệt).
- Tải danh mục Mã hàng, NCC, ĐVVT theo đúng file mẫu, sửa rồi nhập lại (`docs/modules/materials.md`, `docs/modules/suppliers.md`).
- Mã bán thành phẩm: đã xóa 410000062, 410000069 (sao lưu `bak_btp_20261231_1257`). Giữ 410000001, 410000072 vì có trong SAP và có công thức; đã bỏ Loại hàng PK01 của hai mã này. BTP để trống Loại hàng (user chốt).
- Ghép `master data.xlsx` (SAP + tp + nvl) thành file nạp `Du lieu mau/ma_hang_nap_len_app.xlsx` (2.131 mã, bước kiểm của app 0 lỗi) và `ma_hang_con_thieu.xlsx` (50 nguyên liệu, bao bì mới còn thiếu số). Nguyên liệu, bao bì ưu tiên sheet `nvl bb`, rồi `nvl`. Tên gọi tắt vào Tên rút gọn; Pallet/EA là theo chân pallet; POSM giữ nguyên (user), chỉ sửa Thùng/Pallet của 5 mã bị đọc sai gấp 100 lần.
- User chốt cho file này: 10 mã đang dùng thiếu số thì để trống; 29 BTP chưa có quy đổi lít **tạm khai 1 KG = 0,9 L**, QA khai lại sau (danh sách ở sheet "BTP tạm 0,9"); 74 mã mới dùng số suy từ mã cùng cỡ (sheet "Số gợi ý đã dùng"); thành phẩm không có trong SAP không đưa vào file (22 mã đang có trong app giữ nguyên).
- Thêm đơn vị tính `M` (Mét, là đơn vị đo) vào danh mục trên staging.
- Mã hàng: người dùng đã nạp file chiều 31/12, đối chiếu 2.131 mã khớp hết, app có 3.053 mã; bản trước khi nạp ở `Du lieu mau/sao luu/` trên laptop.
- Nhà cung cấp: đã nạp thẳng theo sheet `ncc` (user giao): thêm 6 mã, đổi tên 10009223 thành IFF, còn lại đã khớp; app giữ tên gọi tắt. Mã nhà máy, kho nội bộ 1102, 1203, 2101 và dòng "Không rõ" không đưa vào danh mục.

## Đang chờ người dùng
File mã hàng và NCC đã sửa · danh sách người xưởng chế biến kèm chức danh · ngày bắt đầu · tồn đầu kỳ · QA rà công thức và bồn.

## Thứ tự làm
Nhập lại NCC, mã hàng → tạo tài khoản, giao kho CBBV → QA rà công thức, bồn, định mức → nhập tồn đầu kỳ → chạy.
