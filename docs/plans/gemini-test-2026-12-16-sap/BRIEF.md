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

Cả hai nhóm đọc commit `e3a51255`, mỗi nhóm một phần. Mô tả từng mục: các dòng SAP-06 … SAP-N4 trong `docs/plans/APP_REVIEW_2026-12-10.md`. Script đặt tên `scripts/qa/gemini/s<nhóm>-<tên>.mjs`.

| Nhóm | Phạm vi | File chính |
|---|---|---|
| 1 | Điều vận: đổi số / gỡ DO của xe đã chốt, SAP tách DO, xe đang mở khoá, đổi ĐVVT (một giao dịch), Thử lại dội xuống, /sync tự chữa, thuê kế hoạch | `dispatchController.ts`, `services/odLineage.ts`, `services/dispatchPool.ts`, migration `20261216g` |
| 2 | Khách hàng hàng loạt, mức date, ghim bản đồ; DO SAP (lọc, sửa tay, ô lọc); SAP thêm dòng vào DO đã lên chuyến (ZSD02 · VL06O · thêm tay · Áp SAP) | `customerController.ts`, `customerGeoController.ts`, `erpOrderController.ts`, `outboundReconcile.ts` (reportAddedLines), `outboundController.ts` (chainSapLineChanges), `reconcileController.ts`, migration `20261216h` |

Fixture điều vận (kho QA61WH, dòng xe, ĐVVT, bảng cước) mẫu ở `scripts/qa/61-dispatch.mjs` khối `[18g]`–`[18o]`; fixture SAP + khách mẫu ở `scripts/qa/80-sap-customers.mjs`.

## Kết quả (Claude đối chiếu 16/12)

9 lỗi "Thật" đều đúng. 8 lỗi sửa trong mã. R2-04: bộ lọc là mức RIÊNG của khách, ô tổng là "chưa có mức nào" (khách lẫn kênh) — hai khái niệm khác nhau dùng chung một nhãn ⇒ sửa nhãn màn hình, không đổi luật lọc. R1-03 sửa rộng hơn đề xuất: dòng Kế hoạch xuất của chính kế hoạch chỉ được bỏ qua khi đơn ĐÃ RỜI xe đó trên bàn (`letGoRows`), không phải mọi Số xe của kế hoạch — nếu làm theo đề xuất thì DO con lọt vào khung chờ khi DO gốc còn trên xe đã chốt (gói 61 [18g2]).
