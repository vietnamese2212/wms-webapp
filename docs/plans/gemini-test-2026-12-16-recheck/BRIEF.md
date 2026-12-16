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

| Nhóm | Phạm vi | Commit |
|---|---|---|
| 1 | Nhập kho, Mã hàng, In tem, kế hoạch nhập ở Đặt lịch xe | d474c9fd 72b2aa34 |
| 2 | Xuất kho; Việc cần làm cắt loại kho; chuỗi tình trạng xe | 7cfdc370 0f0d62ba |
| 3 | Tồn kho nửa đầu: tồn kho, Fill, tối ưu vị trí, sơ đồ kho, truy xuất, dồn / tách | f7728f89 60298fe6 94b85bd5 632a81ea 81f58dd2 |
| 4 | Tồn kho nửa sau: Fill, vị trí, kiểm kê, nhặt lẻ, chuyển cả nhóm pallet, upload tồn | 3375fccc 00945c12 10bf2aae 848028c6 33622e41 48d983a3 5e17e93f 7e87e01f |

## Kết quả (Claude đối chiếu 16/12)

18 lỗi "Thật" đều đúng, đã sửa. R3-05 (chưa chứng minh) đọc code thấy đúng, đã sửa kèm test. R4-04 không sửa: nhóm đã dồn là một pallet thật, cả nhóm đi theo đầu nhóm là luật đã chốt 15/12.
