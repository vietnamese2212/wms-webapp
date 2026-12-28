# Gemini kiểm lại: tỷ lệ nguyên liệu (phần hiện) + phạm vi cài đặt (bản giao việc hẹp)

Đọc `GEMINI.md` trước (luật chung, điều bị cấm). Người sửa cũng là người viết phép kiểm, nên việc của bạn là **nghi ngờ chính bản sửa**, không tìm lỗi mới khắp app.

## Trần hạn mức (hạn mức tuần còn rất ít)

- **Không gọi công cụ `update_steps`.** Không mở trình duyệt. Không chạy lại gói QA có sẵn.
- Tối đa 15 phút, 2 script (`scripts/qa/gemini/r1-<tên>.mjs`, chạy bằng `node scripts/localdb/qa.mjs gemini/<tên>.mjs`), mỗi script chạy tối đa 2 lần.
- Chỉ đọc các file nêu dưới đây và phần gọi trực tiếp tới chúng. Dữ liệu thử mang tag `GEM`, dọn trong `finally`.
- **Ghi file báo cáo sớm** (sau phần A) rồi bổ sung, để hết hạn mức giữa chừng vẫn còn kết quả.

## Các nhóm

| Nhóm | Phạm vi | Commit |
|---|---|---|
| 1 | A. tỷ lệ nguyên liệu · B. phạm vi cài đặt | b63d6078, 5f370fc5, 88599b4c, 2bff55be |

### A. Tỷ lệ nguyên liệu (`b63d6078`, `5f370fc5`, `88599b4c`)

1. `frontend/src/utils/mesRatio.ts`: `ratioText` / `ratioNum` có ra số sai hay chữ khó hiểu ở ca biên không (0,0005 · 1/3 · 1.000 → 900 · mã đích đếm theo cái, không có số lẻ)? Số hiện trên màn có khớp `applyRatios` tính ra không?
2. `backend/src/controllers/wms/productionRatioController.ts`: sửa / xóa cặp tỷ lệ nay kiểm loại hàng của dòng đang có. Còn cửa nào lách được không (đổi mã BTP lúc sửa, dòng chung không có BTP)?

### B. Phạm vi cài đặt (`2bff55be`)

1. `frontend/src/config/settingScopes.ts` có khoá nào khai **sai phạm vi** so với cửa ghi thật ở backend không? Đây là câu quan trọng nhất: nhãn sai còn tệ hơn không có nhãn. Đối chiếu từng khoá với controller ghi bảng đó.
2. `frontend/src/utils/settingsWarehouse.ts` và ba màn dùng nó (`ProductionSettings.tsx`, tab Khu vực trong `WMSSettings.tsx`, `Slotting.tsx`): có ca nào người dùng lưu nhầm kho, mất thứ đang sửa dở khi đổi kho, hoặc bị kẹt không chọn được kho không (0 kho, 1 kho, kho đang chọn vừa bị tắt, đổi kho ở thanh trên)?
3. `useWarehouseZones(..., { enabled })` ở `frontend/src/api/hooks.ts`: hai màn khác (Nhập kho, Vị trí) còn nhận đủ khu vực như trước không?

## Luật người dùng đã chốt (đừng báo là lỗi)

- Cặp riêng theo mã BTP thắng cặp chung theo TỪNG mã đích; tỷ lệ một chiều; ô sửa tay thì giữ số người gõ. Bảng đầy đủ: `docs/modules/production.md`, mục "CẶP TỶ LỆ NGUYÊN LIỆU" và "28/12 — Cài đặt MES".
- Người chỉ được giao một kho vẫn sửa được mục dùng chung: đã biết, đang chờ người dùng quyết.

## Báo cáo

Ghi vào file đã nêu trong lời gọi, dưới 60 dòng: bảng `| Mã | Commit | Kết luận | Mức | Vấn đề (một câu) | Script | Kết quả đo | file:dòng | Đề xuất sửa |` (mã `R1-01`…; kết luận **Thật** = đã tái hiện hoặc chỉ ra được dòng code chứng minh · **Chưa chứng minh** · **Không phải lỗi**), rồi "Đã đọc và thấy đúng", "Chưa kịp đọc", tổng lượt gọi DB, số dòng `GEM` còn sót. Không có lỗi thì nói thẳng là không có.
