# Gemini kiểm lại các bản sửa của Claude (bản giao việc)

Đọc `GEMINI.md` trước (luật chung, cách chạy, điều bị cấm). Quy trình người dùng chốt 16/12/2026: Claude sửa và tự kiểm, xong mỗi phần thì Gemini kiểm lại. Người sửa cũng là người viết phép kiểm, nên việc của bạn là **nghi ngờ chính bản sửa**, không phải tìm lỗi mới khắp app.

## Việc phải làm

1. Đọc đúng các commit của nhóm (bảng cuối file): `git show <hash> -- backend/src backend/migrations frontend/src`. Đọc thêm code quanh chỗ sửa ở bản hiện tại.
2. Với mỗi bản sửa, hỏi bốn câu:
   - **Sót cửa:** còn route, RPC, form, upload hay việc nền nào ghi / đọc cùng bảng mà chưa có luật mới?
   - **Sửa sai:** luật mới có đúng ở ca biên không (số 0, rỗng, null, số âm, hai kho trùng mã, nhiều loại kho ghép `FG01+PM01`, hai người bấm cùng lúc, đọc lỗi giữa chừng)?
   - **Hỏng chỗ khác:** người dùng trước đây làm được việc gì hợp lệ mà nay bị chặn, hoặc số nào đổi ngoài ý muốn?
   - **Phép kiểm có thật không:** test đi kèm có thể xanh mà lỗi vẫn còn không (chỉ soi chữ trong code, DB giả bỏ qua ràng buộc)?
3. Nghi vấn nào cũng phải **tái hiện trên DB tại máy**: script `scripts/qa/gemini/r<nhóm>-<tên>.mjs`, chạy `node scripts/localdb/qa.mjs gemini/<tên>.mjs`, đọc lại DB bằng `restAll` làm chuẩn. Không tái hiện được thì ghi "Chưa chứng minh".
4. Đọc `docs/modules/<module>.md` trước khi gọi là lỗi: nhiều hành vi là luật người dùng đã chốt.

## Trần hạn mức

- **Không gọi công cụ `update_steps`** (chạy nền bị từ chối, phiên dừng ngay, mất báo cáo).
- Tối đa khoảng 30 phút, 4 script, mỗi script chạy tối đa 3 lần. Ưu tiên bản sửa chạm tồn kho, tiền, quyền, xoá dữ liệu.
- Backend cổng 4100 và DB tại máy đã chạy sẵn: kiểm `curl -s http://localhost:4100/api/health`. Không mở trình duyệt.
- Dữ liệu thử mang tag `GEM`, dọn trong `finally`, cuối nhóm còn 0 dòng. Không chạy lại gói QA có sẵn.

## Báo cáo

Ghi vào file đã nêu trong lời gọi:

```
# Kiểm lại nhóm <tên> · Gemini <ngày>

| Mã | Commit | Kết luận | Mức | Vấn đề (một câu) | Script | Kết quả đo (DB đọc lại) | `file:dòng` | Đề xuất sửa |
|---|---|---|---|---|---|---|---|---|

Bản sửa đã đọc và thấy đúng: … (liệt kê ngắn)
Bản sửa chưa kịp đọc: …
Tổng lượt gọi DB / MB: … · Dòng tag GEM còn sót: 0
```

Mã đặt `R<nhóm>-01`, `-02`… Kết luận: **Thật** (đã tái hiện) · **Chưa chứng minh** · **Không phải lỗi**. Không có lỗi thì nói thẳng là không có.

## Các nhóm

Cả hai nhóm đọc commit `25f7b5b3`, mỗi nhóm một phần. Mô tả từng mục: các dòng TMS-09 … TMS-Q3 trong `docs/plans/APP_REVIEW_2026-12-10.md`. Script đặt tên `scripts/qa/gemini/t<nhóm>-<tên>.mjs`.

| Nhóm | Phạm vi | File chính |
|---|---|---|
| 1 | Cổng xe (trạng thái, phạm vi loại kho, xếp lại booking, trạng thái xuất của lệnh) · lệnh vận chuyển (tạo, mã tự sinh, sửa, huỷ, xoá, dòng xe, trả / thu hồi khung) · Báo cáo nhập · chuỗi tình trạng xe | `gateRegistrationController.ts`, `orderController.ts`, `vehicleSlotController.ts`, `tripFlow*.ts`, migration `20261216i` |
| 2 | Khung giờ (thêm, sửa lẻ, lưu cụm, xoá, áp lại ngày tương lai, sinh lịch, quyền) · cước (nạp bảng cước, tính lại, tỷ trọng ĐVVT) · xoá dòng xe / loại xe | `slotTemplateController.ts`, `slotController.ts`, `freightController.ts`, `freightEstimate.ts`, `vehicleModelController.ts`, `vehicleTypeController.ts`, migration `20261216i` |

Fixture mẫu (kho riêng, loại xe, ĐVVT, tài khoản theo quyền): `scripts/qa/81-tms-review.mjs`; nạp bảng cước: `scripts/qa/60-freight.mjs`.

## Kết quả (Claude đối chiếu 16/12)

14 lỗi "Thật" đều đúng, đã sửa (migration `20261216j`). Bốn lỗi đua ghi được chặn bằng rào ở DB thay vì chỉ ở controller. Sửa [4] của nhóm 2 lộ thêm một lỗi: đổi loại hàng của khung phải áp cụm cũ và mới trong cùng một lượt.
