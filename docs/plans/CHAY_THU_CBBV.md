# Chuẩn bị chạy thử kho Chế biến Ba Vì (CBBV)

Người dùng chốt 31/12/2026: chạy thật trên bản `dev` đang có (không mở DB riêng), vướng đâu sửa đó.

**Số liệu CBBV trên staging từ 31/12/2026 12:30 là của người dùng:** bộ kiểm không được xóa, sửa hay ghi vào kho này; chỉ dùng dữ liệu mang tag và tự dọn. Muốn thử nặng thì dùng DB tại máy.

## Đã xong
- Dọn số liệu thử của **riêng CBBV** (người dùng chốt, kho khác để nguyên): 256 dòng tồn, tem, phiếu nhập, file nhập, mẻ. Giữ 14 bồn, 4 vị trí, công thức, định mức, tuyến ống. Bản sao lưu trong DB: `bak_20261231_1230`; ghi trả bằng `node scripts/ops/reset-warehouse-data.mjs CBBV --restore bak_20261231_1230`. Chạy ổn vài tuần thì hỏi người dùng rồi xóa lược đồ này.
- Tắt khoá API `test-exploit-key` và tài khoản `SIMDAYBOT` (người dùng duyệt).
- Tải danh mục Mã hàng, NCC, ĐVVT theo đúng file mẫu, sửa rồi nhập lại (`docs/modules/materials.md`, `docs/modules/suppliers.md`).
- Xóa mã bán thành phẩm cũ để người dùng nạp bộ mới: đã xóa 410000062, 410000069 (kèm quy trình bồn; sao lưu `bak_btp_20261231_1257`). Còn 410000001, 410000072: chờ người dùng quyết vì đang nằm trong công thức "BTP SCA LOF Đồng Xanh Có Đường" (12 dòng) và 2 cặp tỷ lệ.

## Đang chờ người dùng
File mã hàng và NCC đã sửa · danh sách người xưởng chế biến kèm chức danh · ngày bắt đầu · tồn đầu kỳ · QA rà công thức và bồn.

## Thứ tự làm
Nhập lại NCC, mã hàng → tạo tài khoản, giao kho CBBV → QA rà công thức, bồn, định mức → nhập tồn đầu kỳ → chạy.
