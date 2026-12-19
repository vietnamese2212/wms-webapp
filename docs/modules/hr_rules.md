# Quy định & ôn đầu ca (`hr_rules`)

> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**
> Bảng tình huống B1–B10, C1–C12: https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc

**Trang:** Nhân sự → Quy định & ôn ca (`/hr/rules`, `pages/hr/HrRules.tsx`: Quy định · Báo cáo ôn) · thẻ Ôn đầu ca + Quy định trong Chấm công → Của tôi (`components/hr/SelfKpiPanel.tsx`) · dòng nhắc ở màn làm việc gắn một chỗ trong `Shell.tsx` (`components/hr/RuleReminder.tsx`, danh sách màn `RULE_SCREENS` là khung cố định) · dấu ✓ / ! trên ô bảng chấm công (ma trận).

**Quyền (BE `ALL_PERMISSIONS`):** manage (viết / sửa quy định + câu ôn) · report (ai đã xác nhận, báo cáo ôn). Đọc quy định của mình, xác nhận, ôn đầu ca chỉ cần đăng nhập.

## Giao thoa với
<!-- giao-thoa:start -->
- [`staff_kpi`](staff_kpi.md) — tiêu chí KPI gắn quy định; ghi lỗi ⇒ câu của quy định lên đầu buổi ôn (hai chiều)
- [`attendance`](attendance.md) — cột "Ôn quy định" trên bảng công (hai chiều)
- [`work_assignment`](work_assignment.md) — câu ôn chọn theo vị trí được phân công hôm đó (hai chiều)
<!-- giao-thoa:end -->

## Phạm vi một quy định

- Kho: `warehouse_ids` (rỗng = mọi kho đã bật module). Kho chưa bật `Warehouse.kpi_enabled` ⇒ nhân viên không thấy gì.
- Đối tượng: chức danh `job_title_ids` ∪ vị trí công việc `skill_ids` (cả hai rỗng = mọi người). Đọc / xác nhận / dòng nhắc: khớp chức danh hoặc một vị trí trong hồ sơ skill hoặc vị trí được phân công hôm nay.
- Người quản lý một kho chỉ viết quy định cho kho trong phạm vi, không viết quy định "mọi kho".

## Phiên bản

- Đổi cách làm: `bump_version` ⇒ phiên bản mới, mọi người xác nhận lại; xác nhận cũ giữ trong `hr_rule_acks`; câu ôn của quy định tới hạn ngay (C7).
- Sửa chính tả: giữ phiên bản.
- Gỡ quy định (`is_active=false`): hết câu ôn, không chọn được khi ghi lỗi mới; lỗi cũ gắn quy định vẫn tính.

## Ôn đầu ca (chỉ nhắc, không chặn)

- Chọn câu (`pickQuestions`): câu ưu tiên (vừa bị ghi lỗi theo quy định đó, trigger `kpi_event_quiz_priority`) → câu chưa hỏi, quy định mới trước → câu tới hạn. Số câu `quiz.per_shift` của bộ luật (3).
- Câu theo vị trí phân công hôm đó (`WorkAssignment.skill_id`); không có phân công thì theo chức danh.
- Sai ⇒ hỏi lại sau `wrong_retry_days` ngày lịch (bảng tình huống ghi "2 ngày làm việc" — đang dùng ngày lịch); đúng ⇒ giãn `spacing_days` (7, 30); câu ưu tiên hết ưu tiên khi đúng `priority_correct_needed` lần liên tiếp.
- Mở lại / máy thứ hai ⇒ cùng bộ câu (lưu ở `hr_quiz_days.question_ids`). Chỉ lần nộp đầu được tính (RPC `hr_quiz_submit` khoá dòng).
- Ca đêm qua 0 giờ: trước 6 giờ sáng, người có phân công hôm qua mà chưa có phân công hôm nay ⇒ tính cho ngày hôm qua.
- Không có câu nào ⇒ không tạo dòng ngày; bảng công để trống, không hiện "Chưa ôn" (C9).

## Bảng công

`GET /api/hr/attendance/matrix` trả thêm `quiz = { days, applicable }`. Ngày có công + người thuộc `applicable` + không có dòng ôn hoàn thành ⇒ "Chưa ôn". Lỗi đọc phần ôn không làm hỏng bảng công (ghi `recordBackgroundFailure`). Chưa kho nào bật module ⇒ chỉ tốn một lời gọi.
