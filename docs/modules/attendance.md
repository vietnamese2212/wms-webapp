# Chấm công (`attendance`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Chấm công

**Quyền (BE `ALL_PERMISSIONS`):** view · self_log · edit · report

## Giao thoa với
<!-- giao-thoa:start -->
- [`leave`](leave.md) — Nghỉ phép (hai chiều)
- [`hr_rules`](hr_rules.md) — cột "Ôn quy định" trên bảng công (hai chiều)
- [`staff_kpi`](staff_kpi.md) — KPI nhân viên cùng phần Nhân sự (hai chiều)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Chấm công

## Actions

view, self_log, edit, **report**=xem báo cáo **+ nút Xuất Excel bảng công** (không để `self_log`/`view` xuất được)

## Luật bảng công (16/12)

- Người tự chấm (không có quyền Sửa công): ngày có đơn nghỉ đã duyệt không chấm được; chọn "Nghỉ phép" phải có đơn. Máy chủ chặn, không chỉ màn hình.
- Kho của dòng công: kho khai nếu còn được giao → kho của phiếu phân công ngày đó → kho chính cũ nếu còn được giao → kho được giao sớm nhất (trigger `attendance_default_warehouse`). Năng suất kho đếm người theo cột này.
- Bảng công hiện cả người đã nghỉ việc / tạm dừng nếu họ có công trong khoảng lọc (nhãn "đã nghỉ", không tính thiếu công).
- Một công = đủ giờ công chuẩn (Cài đặt WMS → Hệ thống); mọi con số trên trang dùng cùng giờ chuẩn.
