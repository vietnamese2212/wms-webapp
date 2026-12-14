# Đợt Gemini test toàn app — 14/12/2026 (bản giao việc)

Đọc `GEMINI.md` trước (luật chung, cách chạy, điều bị cấm). File này chỉ thêm bối cảnh và trần hạn mức của đợt này.

## Bối cảnh lúc chạy

- DB tại máy và backend cổng 4100 **đã chạy sẵn**. Kiểm bằng `curl -s http://localhost:4100/api/health` (phải ra `"db":"ok"`). Chỉ khi lỗi mới chạy `node scripts/localdb/backend.mjs` ở nền rồi kiểm lại; vẫn lỗi thì dừng nhóm và ghi lý do vào báo cáo.
- Không cần giao diện: test bằng API backend + đọc lại DB (`restAll`). Không mở trình duyệt.
- Trong DB có dữ liệu của các gói QA khác (tag `QA…`) và dữ liệu lớn giả lập: không sửa, không xoá. Chỉ dọn dữ liệu tag `GEM` của mình.

## Trần hạn mức của mỗi nhóm (hạn mức Gemini và Claude đều có giới hạn)

- **Không gọi công cụ `update_steps`** (lập danh sách bước): chạy nền nó bị từ chối và cả phiên dừng ngay, không có báo cáo (đã mất một lượt 14/12 vì vậy). Làm thẳng từng bước.
- Tối đa khoảng 40 phút.
- Thử tối đa **3 mã ⏳** của sổ rà soát + **1 nghi vấn mới** (nhóm 7, 8: tối đa 3 nghi vấn mới). Đủ thì dừng, ghi báo cáo, kể cả khi còn thời gian.
- Tối đa 4 script, mỗi script ngắn (dưới khoảng 150 dòng), mỗi script chạy tối đa 3 lần.
- Không chạy lại gói QA có sẵn trong `scripts/qa/` (Claude đã chạy đủ 64 gói hôm nay; chỉ đọc chúng làm mẫu). Không chạy gói tải 03 / 05 / 06, `api-probe`, `page-probe`, `npm test`, cổng tĩnh.
- Đọc code có chủ đích: `Select-String` / `grep -n` trước, rồi đọc đoạn quanh dòng tìm được (tối đa khoảng 120 dòng mỗi lần). **Tối đa 15 lần đọc file mỗi nhóm**; không đọc trọn file controller dài (lượt 14/12 đầu tiên đọc trọn 42 file ⇒ 255.000 token mà chưa test được gì).
- Ghi báo cáo **sớm**: tạo file báo cáo ngay khi có kết luận đầu tiên, cập nhật dần — hết thời gian giữa chừng vẫn còn kết quả.
- Báo cáo ngắn: mỗi phát hiện một dòng bảng, không chép đoạn code dài.

## Việc của mỗi nhóm

1. Mở `docs/plans/APP_REVIEW_2026-12-10.md` mục 3 (dùng `Select-String` lọc dòng có "⏳" và tên nhóm, không đọc cả file), lấy các mã **⏳ Chưa kiểm** thuộc nhóm. Chọn tối đa 3 mã, ưu tiên mức "Cao" và mã đụng số liệu tồn / tiền / quyền. Bỏ qua mã đã ✅.
2. Với mỗi mã:
   - Đọc code **hiện tại**. Nhiều chỗ đã đổi sau ngày 10/12.
   - Đọc luật đã chốt trong `docs/modules/<module>.md` và `CLAUDE.md`.
   - Viết script tái hiện trong `scripts/qa/gemini/g<số nhóm>-<tên ngắn>.mjs`, chạy bằng `node scripts/localdb/qa.mjs gemini/<tên>.mjs`.
   - Kết luận một trong ba: **Thật** (kèm số đo đọc lại từ DB), **Không phải lỗi** (kèm lý do: luật đã chốt, code đã khác…), **Chưa chứng minh**.
3. Còn trong trần thì tìm tối đa 1 nghi vấn **mới**, đặt mã `G<số nhóm>-01`, `-02`, … Tìm theo các lớp lỗi sau:
   - nhiều cửa cùng ghi một bảng mà khác luật (C20);
   - kiểm rồi mới ghi, không khoá: tái hiện bằng `Promise.all` 4–20 lời gọi;
   - trần 1.000 dòng hoặc cắt ngầm;
   - thiếu phạm vi kho / loại kho trên đường đọc hoặc đường ghi;
   - thiếu kiểm quyền.
4. Ghi báo cáo vào đúng file của nhóm (đường dẫn có trong lời gọi). Mẫu báo cáo ở cuối file này.
5. Dọn dữ liệu tag `GEM` trong `finally` của mỗi script. Cuối nhóm đếm lại số dòng còn sót, phải bằng 0.

### Mẫu báo cáo

```
# Nhóm <số> — <tên> · Gemini test 14/12/2026

| Mã | Module | Kết luận | Mức | Lỗi (một câu) | Script | Kết quả đo (DB đọc lại) | `file:dòng` | Đề xuất sửa |
|---|---|---|---|---|---|---|---|---|

Mã ⏳ của nhóm chưa thử (hết trần): …
Tổng lượt gọi DB / MB (runner in): …
Dòng tag GEM còn sót: 0
```

Mức chỉ ghi khi kết luận "Thật":
- **Nghiêm trọng**: sai số liệu tồn, tiền hoặc quyền, đã tái hiện;
- **Cao**, **Trung bình**, **Thấp** cho các trường hợp còn lại.

## Các nhóm

| Số | Nhóm | Module (xem `docs/modules/<key>.md`) | Tên nhóm trong sổ rà soát |
|---|---|---|---|
| 1 | Tồn kho · Kiểm kê · Dồn/Tách · Fill | inventory, stocktake, pallet_ops, fill, locations, slotting, warehouse_map, traceability | Tồn kho · Kiểm kê · Dồn/Tách · Fill |
| 2 | Xuất kho | outbound, loosepicking, directed_work, forklift | Xuất kho |
| 3 | SAP · Điều vận · Kế hoạch xuất | external_do_sap, dispatch, external_khvc | SAP · Điều vận · Kế hoạch xuất |
| 4 | Nhập kho | inbound, inbound_plan, materials, customers, pallet_print | Nhập kho |
| 5 | TMS · Cổng · Cước | tms_plan, tms_slots, tms_vehicles, tms_companies, tms_vehicle_types, gate_registration, weigh_station, freight | TMS · Cổng · Cước |
| 6 | Sản xuất (MES) · Sổ đóng gói | production, packing | Sản xuất (MES) · Sổ đóng gói |
| 7 | Nhân sự · Quyền · Bảo mật | employees, user_admin, work_skill, schedule, work_assignment, attendance, leave + phân quyền (`docs/rules/rbac.md`) | không có mã — chỉ tìm nghi vấn mới (tối đa 3) |
| 8 | Nền tảng · Báo cáo | dashboard, control_tower, alerts, warehouse_cost, wms_settings, scanlog, help, `services/dataArchive.ts` | không có mã — chỉ tìm nghi vấn mới (tối đa 3) |

### Gợi ý riêng cho nhóm 7 và 8

**Nhóm 7** (quyền):
- Tạo nhân viên thử mang tag `GEM`: chức danh có quyền hẹp, kho / loại kho hẹp. Mẫu: `scripts/qa/41-idor-scope.mjs`.
- Đăng nhập bằng tài khoản đó rồi thử:
  - đọc / ghi ngoài phạm vi;
  - route có hai id (id con không thuộc id cha);
  - sửa tài khoản superadmin (`blockIfTargetSuperadmin`);
  - cấp quyền vượt quyền mình (`escalationError`).

**Nhóm 8** (dữ liệu lớn: DB có 200.000 pallet, 14.600 chuyến):
- tổng / đếm bị cắt ở 1.000 dòng;
- phản hồi vượt 4,5 MB;
- màn báo cáo kéo hết dòng về để đếm;
- quyền đọc của dashboard / giám sát vận hành theo kho.
