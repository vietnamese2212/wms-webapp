# Vị trí & Skill (`work_skill`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** trong Quản lý người dùng

**Quyền (BE `ALL_PERMISSIONS`):** view · create · edit · delete · assign

## Giao thoa với
<!-- giao-thoa:start -->
- [`user_admin`](user_admin.md) — Quản lý người dùng (hai chiều)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

trong Quản lý người dùng (gán skill)

## Actions

view, manage, assign

## Vị trí dùng chung nhiều kho (user chốt 22/12/2026)
- Sửa / ẩn / xoá một vị trí: chỉ người phụ trách đủ các kho đang dùng nó (403 kèm tên kho). Đang dùng = có trong layout của kho, hoặc gán cho người chỉ làm ở kho ngoài phạm vi.
- Hàm `skillOutsideScope`. Lưới: gói 83 [25b].
