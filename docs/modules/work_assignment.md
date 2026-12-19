# Phân công lịch làm việc (`work_assignment`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Phân công (Layout · Quy tắc ca)

**Quyền (BE `ALL_PERMISSIONS`):** view · create · edit · publish · delete · manage_layout · manage_shift_rules

## Giao thoa với
<!-- giao-thoa:start -->
- [`schedule`](schedule.md) — Lịch làm việc (hai chiều)
- [`hr_rules`](hr_rules.md) — câu ôn đầu ca chọn theo vị trí được phân công hôm đó (hai chiều)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Phân công

## Actions

view, create, edit, publish, delete, **manage_layout**=tab Layout, **manage_shift_rules**=tab Quy tắc ca (3 tab = 3 quyền: Phân công/view · Layout/manage_layout · Quy tắc ca/manage_shift_rules)

## Luật xếp người (16/12)

- Mọi cửa ghi phiếu khoá phiếu và kiểm "chưa phát hành" trong cùng giao dịch (`hr_sheet_*`), kể cả xoá phiếu. Ai sửa phiếu trong lúc máy xếp thì lượt xếp đó bỏ (409).
- Xếp tự động: bỏ qua người đã có việc ở phiếu khác cùng ngày (layout khác, kho khác) — trả `busy_elsewhere`; luật nghỉ giữa ca nhìn cả hôm trước lẫn hôm sau; người được xếp tay rồi mới có đơn nghỉ duyệt thì thành Nghỉ phép.
- Xếp tay: chỉ vị trí thuộc layout, không xếp người có đơn nghỉ đã duyệt. Một người nhiều vị trí trong một phiếu vẫn được.
- "Lưu" ở phiếu một ngày cập nhật số người của layout mẫu khi có quyền Layout; vị trí hôm đó để 0 không bị gỡ khỏi layout.
