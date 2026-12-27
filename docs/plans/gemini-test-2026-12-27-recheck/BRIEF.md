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
| 1 | Sản xuất (MES): Định mức "QA nhập số" + bảo mật phiếu mẻ; trigger nối tem Nhập upload | ada9daa5 |

## Luật người dùng đã chốt (đọc trước, đừng báo là lỗi)

Bảng đầy đủ: `docs/modules/production.md`, hai mục "QA NHẬP SỐ LÚC LẬP MẺ" và "BẢO MẬT PHIẾU MẺ".

- QA lập mẻ và gõ số luôn; số đó là số PHẢI CẤP: cấp dư chặn ngay (409 `MES_OVER`), cấp thiếu không nạp bồn được, kể cả kho tắt "Chặn theo từng bước".
- Kho "Có số lượng" giữ nguyên: cấp vượt chỉ tô đỏ, không chặn.
- Ai thấy gì theo ba mốc (đang chạy · vừa đóng · quá số giờ khai ở kho): một hàm `backend/src/utils/batchSecrecy.ts`. Báo cáo NVL khoá hẳn 403 với người không có view_recipe / manage_recipe.
- Đã biết và chấp nhận: tổng theo mã của ca suy được tỷ lệ khi ca chỉ làm một loại BTP; sổ pallet suy được từ tồn còn lại; quyền `configure` đủ để đổi số giờ ẩn.

## Chỗ nên nghi ngờ nhất

1. Còn API nào trả mã nguyên liệu / số lượng của MỘT mẻ cho người không có quyền: mọi route `/wms/production/*`, sổ pallet, truy xuất lô, lịch sử quét, tồn kho, thông báo, cảnh báo, nhật ký quản trị, file xuất, câu báo lỗi, kết quả trả về của chính lệnh ghi (cấp, gỡ cấp, sửa).
2. Cấp vượt số QA nhập khi nhiều người quét cùng lúc, nhiều dòng cùng mã, gỡ cấp rồi cấp lại, số rất nhỏ (0,001 KG), sửa giảm số trong lúc đang cấp.
3. Mốc đóng `closed_at` có đúng ở mọi đường: hủy mẻ, QA loại rồi xử lý lại, mở lại phiếu, đổi cờ bắt phiếu theo dõi ở kho, đổi mẫu phiếu.
4. Khoá chéo giữa các cửa bồn sau khi đổi sang `FOR NO KEY UPDATE`: có hai lượt nào cùng qua được chỗ trước đây phải xếp hàng không.
