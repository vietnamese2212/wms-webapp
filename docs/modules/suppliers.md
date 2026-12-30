# Nhà cung cấp (`suppliers`)

> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Nhà cung cấp (`/masterdata/suppliers`, menu Cấu hình)

**Quyền (BE `ALL_PERMISSIONS`):** view · create · edit · delete

## Giao thoa với
<!-- giao-thoa:start -->
- [`tms_companies`](tms_companies.md) — Đơn vị vận tải (cùng bảng, cùng màn, khác loại)
- [`inbound`](inbound.md) — Nhập kho (ô chọn NCC, khớp mã khi nạp file)
- [`materials`](materials.md) — Mã hàng (hạn dùng riêng theo NCC)
<!-- giao-thoa:end -->

## Một bảng, hai danh mục (user 30/12/2026)

Người dùng: "tách mã ĐVVT và mã NCC ra đứng module riêng trong cấu hình, tương tự Mã hàng, Khách hàng". Trước đó là một tab chung trong Cài đặt TMS.

- Dữ liệu vẫn ở `TransportCompany`, cột `type` = `NCC` / `ĐVVT`. Không tách bảng: mã của hai loại không được trùng nhau, và phiếu nhập, tồn, lệnh vận chuyển, cước đều trỏ khoá ngoại vào đây.
- Hai trang dùng chung một màn `pages/masterdata/CompanyCatalog.tsx`; sửa một chỗ là đổi cả hai.
- Quyền xét theo **loại của dòng** ở máy chủ (`companyModule` trong `transportCompanyController.ts`), không chỉ ẩn nút.

| Tình huống | Kết quả |
|---|---|
| Thêm / sửa / xóa dòng thuộc danh mục mình không có quyền | 403 |
| Đổi dòng khai nhầm sang danh mục kia (ô "Thuộc danh mục" trong form Sửa) | cần quyền sửa ở cả hai |
| Xem SĐT liên hệ | chỉ ở danh mục mình có quyền; người khác thấy trống |
| Đọc danh sách để chọn (nhập kho, tồn, cổng…) | ai đăng nhập cũng đọc được, như trước |

Migration `20261230b_suppliers_module.sql` chép quyền danh mục chung cũ sang `suppliers` nên không ai mất quyền. Lưới: gói QA 97.
