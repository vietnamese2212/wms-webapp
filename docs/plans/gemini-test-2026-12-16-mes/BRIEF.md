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

Chỉ một nhóm (hạn mức tuần còn khoảng 12 %), đọc commit `4eb45e90`. Mô tả từng mục: các dòng MES-03 … MES-S3 trong `docs/plans/APP_REVIEW_2026-12-10.md`; bảng luật: mục "LUẬT CHỐT DƯỚI KHOÁ" đầu `docs/modules/production.md`. Script đặt tên `scripts/qa/gemini/m1-<tên>.mjs`.

| Nhóm | Phạm vi, theo thứ tự ưu tiên | File chính |
|---|---|---|
| 1 | (a) Sổ bồn: huỷ nạp, huỷ chuyển, trả lượng rút, nạp thêm, kết luận QA của mẻ `mes_batch_sync_qa`, mức chặn QA `mes_tank_qa_gate`, thứ tự khoá bồn → mẻ · (b) Sổ đóng gói: `packing_run_update`, trigger dòng pallet, `packing_runs_agg`, đóng trang · (c) sửa bồn `mes_tank_update` + lưu quy trình · (d) bồn các chặng sau, hoán bồn trong một lệnh, mở mẻ / mở kèm mẻ dịch, chặn khi chưa có công thức · (e) tình trạng mẻ khi hết dịch, gia phả, quy trình theo mã, ô chọn bồn của trang sổ | migration `20261216k_mes_review_rails`, `productionController.ts`, `packingController.ts`, `productionRouteController.ts`, `StageTanksSheet.tsx`, `batchTankPlan.ts` |

Fixture mẫu (kho chế biến con, bồn, mã, quy trình hai nhánh, trang sổ, tài khoản theo loại kho): `scripts/qa/82-mes-review.mjs`. Mã bán thành phẩm phải có công thức mới mở được mẻ: `blankRecipe` trong `scripts/qa/lib.mjs`.

## Kết quả (Claude đối chiếu 16/12)

6 lỗi "Thật" đều đúng, đã sửa (migration `20261216l_mes_review_locks`). Ba script của Gemini vào gói 79. Hạn mức tuần còn 9 %, dưới mức dừng 10 %, làm mới 21/12.
