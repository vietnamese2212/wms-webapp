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
| 1 | Sản xuất (MES): cặp tỷ lệ nguyên liệu | 71a863f7 |

## Luật người dùng đã chốt (đọc trước, đừng báo là lỗi)

Bảng đầy đủ: `docs/modules/production.md`, mục "CẶP TỶ LỆ NGUYÊN LIỆU".

- Cặp chung của kho và cặp riêng theo mã BTP; riêng thắng theo TỪNG mã đích.
- Một chiều: sửa mã đích không đổi mã gốc. Nhiều cặp cùng mã đích thì cộng các phần.
- Số QA đã sửa tay được giữ, form chỉ nhắc số theo tỷ lệ. Không tự thêm mã vào phiếu.
- Phép tính nằm ở trình duyệt (`frontend/src/utils/mesRatio.ts`); máy chủ không ép số của mẻ theo tỷ lệ, vì QA được chỉnh tự do theo phiếu.
- Sửa cặp tỷ lệ không đổi mẻ đã lập. Chỉ dùng ở kho *QA nhập số*.

## Chỗ nên nghi ngờ nhất

1. `applyRatios` / `isManualQty` / `markSaved`: chuỗi A → B → C, mã gốc xóa trống rồi gõ lại, số lẻ 3 chữ số, dấu phẩy và dấu chấm kiểu Việt Nam, tỷ lệ rất nhỏ hoặc rất lớn, đổi công thức hay đổi mã BTP giữa chừng, cặp tỷ lệ tải về muộn hơn lúc QA gõ. Có ca nào số QA gõ bị ghi đè không.
2. `mes_material_ratio_save` và `mes_ratio_loop`: vòng qua cặp chung lẫn cặp riêng, xóa dòng riêng làm lộ lại dòng chung thành vòng, sửa dòng của kho khác, hai người cùng ghi.
3. Quyền đọc: có cửa nào trả tỷ lệ cho người không có view_recipe / manage_recipe / approve_qa không, kể cả tín hiệu realtime và câu báo lỗi.
4. Form ở kho *Có số lượng* và *Chỉ danh sách mã*: có đổi hành vi so với trước commit không.
