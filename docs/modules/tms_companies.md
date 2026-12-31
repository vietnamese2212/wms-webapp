# Đơn vị vận tải (`tms_companies`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Đơn vị vận tải (`/masterdata/carriers`, menu Cấu hình). Trước 30/12/2026 là tab chung với NCC trong Cài đặt TMS; luật một bảng hai quyền: [suppliers.md](suppliers.md).

**Quyền (BE `ALL_PERMISSIONS`):** view · create · edit · delete · import · export

## Giao thoa với
<!-- giao-thoa:start -->
- [`dispatch`](dispatch.md) — Điều vận (được nhắc tới từ đó)
- [`external_do_sap`](external_do_sap.md) — Dữ liệu bên ngoài → DO SAP (được nhắc tới từ đó)
- [`freight`](freight.md) — Cước vận chuyển (hai chiều)
- [`suppliers`](suppliers.md) — Nhà cung cấp (cùng bảng, cùng màn, khác loại)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Danh mục nhà xe: mã, mã phụ SAP, liên hệ, công tắc "Chờ phản hồi khi chào chuyến". Xe của họ khai ở Cài đặt TMS → Xe. Tạm dừng / xóa kéo theo xe và tài khoản lái xe.

## Actions

view, create, edit, delete, import, export. Nhập / Xuất Excel: xem bảng ở [suppliers](suppliers.md); đổi Trạng thái qua file bị chặn vì kéo theo xe và tài khoản lái xe.

## Số điện thoại liên hệ (user duyệt 22/12/2026)
Danh mục nhà xe là nguồn của mọi ô chọn nên ai đăng nhập cũng đọc được danh sách, nhưng `contact_phone` chỉ trả cho người có quyền view / create / edit ở module này và cho tài khoản nhà xe. Lưới: gói 87.
