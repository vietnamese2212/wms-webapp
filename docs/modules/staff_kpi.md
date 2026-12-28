# KPI nhân viên (`staff_kpi`)

> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**
> Bảng tình huống user duyệt (18–19/12/2026): https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc · đề xuất KPI 2027: https://claude.ai/artifact/T2h4JTGjjSVxt2qjcSDCVV

**Trang:** Nhân sự → KPI nhân viên (`/hr/kpi`, `pages/hr/StaffKpi.tsx`: Bảng điểm · Sổ sự việc · Xếp hạng · Cấu hình — `components/hr/KpiConfigTab.tsx`) · điểm của tôi: thẻ "KPI tháng" trong Chấm công → Của tôi (`components/hr/SelfKpiPanel.tsx`). Hành động theo từng người (chấm thưởng, không tính tháng) nằm trong tấm chi tiết khi bấm vào dòng.

**Quyền (BE `ALL_PERMISSIONS`):** view · log · approve · score_bonus · team_result · close_month · reopen_month · configure · export. Bộ luật và bộ tiêu chí áp cho mọi kho nên `configure` còn đòi phạm vi Toàn quốc (28/12); công tắc kho và KPI nhóm thì không. "Điểm của tôi" và gửi giải trình chỉ cần đăng nhập (chỉ dữ liệu của chính mình).

## Giao thoa với
<!-- giao-thoa:start -->
- [`hr_rules`](hr_rules.md) — tiêu chí KPI gắn quy định; ghi lỗi ⇒ câu ôn của quy định đó lên đầu buổi ôn (hai chiều)
- [`attendance`](attendance.md) — cùng phần Nhân sự; bảng công hiện cột "Ôn quy định" của module hr_rules (hai chiều)
<!-- giao-thoa:end -->

## Khung cố định trong code, số liệu là cấu hình

User chốt 19/12: "config dễ dàng khi KPI thay đổi, chỉ hard code cái khung". Khung nằm ở `backend/src/utils/staffKpi.ts` (hàm thuần, test `tests/unit/staffKpi.test.ts`). Mọi con số nằm trong DB:

| Cấu hình | Bảng | Ví dụ 2026 / 2027 |
|---|---|---|
| Bộ luật theo tháng hiệu lực | `kpi_rulesets.params` (zod `zKpiParams`) | mức NN 10 / PB 20 / HB 50 / HC 100 %; thưởng; trừ kỳ; mốc xếp loại; tăng mức cố ý / tái phạm; ôn đầu ca |
| Bộ tiêu chí theo chức danh | `kpi_criteria_sets` → `kpi_criteria_groups` (trọng số) → `kpi_criteria` (mức mặc định, quy định gắn kèm) | một chức danh thuộc đúng một bộ |
| KPI nhóm | `kpi_teams` (theo kho) · `kpi_team_titles` · `kpi_team_metrics` (≤ / < / ≥ / >, ngưỡng) | móp méo ≤ 150 thùng |
| Bật module | `Warehouse.kpi_enabled` | tắt = nhân viên kho đó không thấy gì |

Bộ luật áp cho tháng = bộ có `effective_from` lớn nhất ≤ tháng (`rulesetFor`). Tháng đã chốt giữ bản chụp, sửa bộ luật không đổi số tháng cũ.

## Luật tính điểm (khung)

- Điểm tháng = 100 − điểm KPI nhóm (nếu thuộc nhóm) chia theo trọng số nhóm tiêu chí; mỗi lỗi trừ `pct` % phần của nhóm đó; được âm. Thuộc nhóm KPI: đạt ⇒ cộng đủ điểm nhóm, chưa nhập ⇒ tạm coi đạt + cờ `pending`.
- Chỉ sự việc **đã duyệt** được tính. Mức có `needs_approval` (HB, HC) do người không có quyền `approve` ghi ⇒ chờ duyệt; người có quyền duyệt ghi ⇒ có hiệu lực ngay.
- Khen cộng `commend.points`, tối đa `max_per_month`. Thưởng năng lực theo `bonus` (2026: 0,5 phẳng khi không lỗi + nhóm đạt + không khen; 2027: 1 điểm / tiêu chí có ví dụ, tối đa 5, cộng cả khi có khen).
- Ôn quy định: `quiz.score` bật thì cộng điểm khi đạt cả mốc chuyên cần và độ thuộc; mặc định chỉ hiện số. Luật: [`hr_rules`](hr_rules.md) mục "Đánh giá kết quả ôn".
- Quý / năm: trung bình các tháng **đã chốt** − trừ theo lần (2027: HB 8, HC 16 mỗi lần) hoặc theo bậc (2026), + bù khen (mỗi khen bù tối đa một HB). Xếp loại theo mốc `rating`; xếp loại chính thức theo `official_period` (mặc định năm).
- Xếp hạng chỉ so trong cùng bộ tiêu chí (lái xe nâng với lái xe nâng); bằng điểm thì xét thưởng rồi số lỗi.
- Gợi ý mức: mức mặc định của tiêu chí + `escalation.intentional` nếu cố ý + `escalation.repeat` nếu tái phạm cùng tiêu chí trong `window_days` (không tính lỗi bị huỷ). Chọn mức khác gợi ý phải ghi lý do.
- Đổi chức danh / kho giữa tháng: cả tháng chấm theo chức danh và kho ở cuối tháng.

## Chốt tháng (RPC `kpi_close_month`)

- Chặn khi còn sự việc chờ duyệt (`KPI_PENDING_EVENTS`) hoặc nhóm chưa nhập KPI (`KPI_TEAM_RESULT_MISSING`). Người chưa chấm thưởng năng lực: API hỏi xác nhận (`KPI_UNSCORED_BONUS`), xác nhận thì tính 0.
- Trigger `kpi_guard_closed_month` chặn mọi ghi vào sự việc / thưởng / KPI nhóm / loại trừ của tháng đã chốt. Mở lại cần `reopen_month` + lý do, lưu ở `kpi_months.reopen_log`.

## Số liệu 2026

Nạp bằng `scripts/kpi/import-2026.ts` (chạy thử mặc định, `--apply` mới ghi). Nội dung tiêu chí và tên nhân viên trong file Excel gốc **không** đưa vào repo: script đọc file tại máy và ghi thẳng vào DB. Bản chụp tháng tính bằng chính khung tính điểm của app; tháng 9 có một dòng khen trong file ghi cho hai người, app theo sổ sự việc (user chốt 18/12), nên điểm tháng đó của một người khác file. Thử trên DB tại máy 19/12: 11 tháng, 35/40 người khớp nhân viên của kho (5 người không có trong app), điểm tháng khớp file trừ đúng ô đã chốt đổi, điểm + xếp loại năm khớp 34/35 (người còn lại do chính ô đó).
