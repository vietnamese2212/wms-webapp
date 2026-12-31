# Chuẩn bị chạy thử kho Chế biến Ba Vì (CBBV)

Người dùng chốt 31/12/2026: chạy thật trên bản `dev` đang có (không mở DB riêng), vướng đâu sửa đó. Tới ngày đó **chưa có gì là thật trong app**, kể cả dữ liệu CBBV từ 24/12.

**Sau khi dọn xong, số liệu CBBV trên staging là của người dùng:** bộ kiểm không được xóa, sửa hay ghi vào kho này; chỉ dùng dữ liệu mang tag và tự dọn. Muốn thử nặng thì dùng DB tại máy.

## Đã xong
- Tải danh mục Mã hàng, NCC, ĐVVT theo đúng file mẫu, sửa rồi nhập lại (`docs/modules/materials.md`, `docs/modules/suppliers.md`).
- `scripts/ops/reset-trial-data.mjs`: xem trước, sao lưu + xóa trong một giao dịch, ghi trả. Phần sao lưu / xóa / ghi trả đã diễn tập trên một Postgres trống có khoá ngoại vòng tròn, cột tính và trigger; **chưa chạy trên staging**.

## Đang chờ người dùng
1. Gật đầu danh sách xóa (chạy không tham số để xem số mới nhất), rồi mới `--apply`.
2. Bốn phần script đang giữ: phiếu cân, chi phí kho, nhật ký xe nâng, KPI + bộ quy định.
3. Khoá API `test-exploit-key` (mọi quyền, đang bật) và tài khoản `SIMDAYBOT` (superadmin, đang bật): tắt hay để.
4. File mã hàng và NCC đã sửa · danh sách người xưởng chế biến kèm chức danh · ngày bắt đầu · tồn đầu kỳ · QA rà công thức và bồn.

## Thứ tự làm
Dọn → nhập lại NCC, mã hàng → tạo tài khoản, giao kho CBBV → QA rà công thức, bồn, định mức → nhập tồn đầu kỳ → chạy.
