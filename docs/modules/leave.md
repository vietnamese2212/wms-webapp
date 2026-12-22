# Nghỉ phép (`leave`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Chấm công → tab Nghỉ phép

**Quyền (BE `ALL_PERMISSIONS`):** view · request · approve · delete · export

## Giao thoa với
<!-- giao-thoa:start -->
- [`attendance`](attendance.md) — Chấm công (hai chiều)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Chấm công (tab Nghỉ phép)

## Actions

view, request, approve, delete, **export**=Xuất Excel đơn nghỉ (có LÝ DO — dữ liệu cá nhân)

## Luật đơn nghỉ (16/12)

- Một người không có hai đơn chồng ngày (trừ đơn Từ chối): trigger `leave_no_overlap`, áp cả khi duyệt lại đơn cũ. Một đơn tối đa 366 ngày.
- Duyệt / từ chối / sửa / xoá đi qua `leave_decide` · `leave_update` · `leave_delete`: trạng thái đơn và bảng công cùng một giao dịch. Màn gửi `expect` (trạng thái đang nhìn) ⇒ hai quản lý bấm ngược nhau thì người sau nhận 409.
- Duyệt đè lên ngày đã chấm công: bản cũ giữ ở `Attendance.replaced`, gỡ duyệt thì trả lại. Người đang có trong phiếu phân công: phản hồi trả `scheduled` để màn nhắc xếp lại.
- Đơn ĐÃ DUYỆT: đổi ngày hoặc đổi loại nghỉ chỉ người duyệt làm được, và đơn về Chờ duyệt. Lý do thì sửa tự do.
- "Chờ tôi duyệt" = đơn Chờ duyệt của cấp dưới chung kho, phân trang máy chủ. Lọc Kho theo kho được giao của người nghỉ.

## Lý do nghỉ là chuyện riêng (user chốt 22/12/2026)
- Đồng nghiệp thấy ai nghỉ ngày nào; KHÔNG thấy lý do và loại nghỉ (loại "Nghỉ ốm" cũng lộ lý do). Đọc được: chính người nghỉ, người có quyền Duyệt nghỉ, cấp trên cùng kho, superadmin.
- Che ở máy chủ bằng một hàm `hidePrivateLeave` cho mọi cửa đọc danh sách (bảng, Excel, ô "ai đang nghỉ").
- Đơn đã bị từ chối không sửa được nữa (409), phải tạo đơn mới. Lưới: gói 83 [6b] [6c].
