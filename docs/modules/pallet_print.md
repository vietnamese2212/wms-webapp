# In tem pallet (`pallet_print`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** In tem pallet

**Quyền (BE `ALL_PERMISSIONS`):** view · generate · reprint · history · audit

## Giao thoa với
<!-- giao-thoa:start -->
- [`production`](production.md) — Sản xuất (tem pallet CỦA MẺ in bằng cùng khổ tem + `PALLET_PRINT_CSS` + `QRImg` của `components/shared/palletLabel.tsx` — đổi khổ / CSS in ở đây thì xem lại `BatchFlow.tsx`; QR của tem mẻ có tiền tố `MEB;`, không đi qua `parseInboundQR`)
- [`inbound`](inbound.md) — Nhập kho (lô Nhập upload in bằng cùng khuôn tem, cùng hộp xem trước, cùng Lịch sử in; số tem của lô được tính khi sinh tem mới)
- [`pallet_ops`](pallet_ops.md) — Dồn / Tách pallet (tem con dùng cùng khuôn `PalletLabel`)
- [`help`](help.md) — Hỗ trợ (bài hướng dẫn `frontend/src/help/guides/inTem.ts` + ảnh `public/guide/in-tem/` — đổi giao diện / tên nút thì chụp lại ảnh + sửa chữ bài)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

In tem pallet

- **Hàng NCC** (cờ "Hàng NCC" của Loại kho tại kho giữ pallet, vd RM01): tem in ô lớn **Lot · NCC (tên NCC) · Số pallet** thay "Chu kỳ · Máy" (user 18/11 "Lot/ NCC"); ô nhập khi sinh tem cũng ghi "Lot". Nhãn lấy ở `temSegLabels` (`utils/cargoCategory.ts`), dữ liệu vẫn ở cột `cycle` / đoạn 4 của QR. Cùng luật cho tem in lại sau Dồn / Tách (`components/shared/palletLabel.tsx`).
- **Vùng in** (`.pl-print-area`) luôn vẽ qua `components/shared/PrintArea.tsx` — portal vào `<body>`, giấu ngoài màn bằng `position:fixed`; hộp in mở khi ảnh QR đã vẽ xong (`printWhenReady`, thay canh giờ 150 ms). Ratchet `print_area_outside_portal` (C120).

**Ghi Lịch sử in (19/11, C127):** mọi cửa in tem pallet đi qua `hooks/usePalletPrintLog` — ghi sổ TRƯỚC khi mở hộp in; hộp in đóng ⇒ hỏi "Tem đã in ra giấy chưa?", "Chưa in" gỡ đúng lần ghi (`DELETE /wms/pallet-prints/batch/:batchId`, chỉ lần in của chính mình, ≤ 30 phút, quyền generate / reprint); ghi / gỡ lỗi ⇒ băng đỏ. POST trả thêm `batch_id`.

**Đợt sửa 16/12** (test `backend/tests/unit/palletPrint.test.ts`):
- `PalletLabelPrint.qty` là `numeric` (migration `20261216pa`) — In lại ghi số tồn thập phân của pallet lẻ.
- Tra sổ in theo TẬP mã pallet (In lại: cảnh báo "đã in"; Truy cứu: số lần in) đi `POST /wms/pallet-prints/lookup { qr_codes }` (≤ 1.000 mã / lần, cùng quyền với GET; FE `usePalletPrintsByCodes`). Không đưa danh sách mã lên query string: mã tem `;` dài ⇒ URL quá trần. Backend chia `.in()` bằng `chunkForIn`.
- GET sổ in kiểm `date_from` / `date_to` là ngày có thật (`zPrintListQuery`).
- Dựng QR / mã lô khi sinh tem: MỘT nguồn `frontend/src/utils/palletLabelCode.ts` (`clean` bỏ `_ ; khoảng trắng`; ô Máy tem V2 = 1 chữ cái qua `v2MachineChar`). Ô SL/pallet là `QtyInput` (thùng + hộp), giá trị vẫn là số gốc.
- Truy vấn tồn kho của tab In lại / Truy cứu chỉ chạy khi đang ở tab đó.
- **Số lượng in trên tem (user chốt 16/12)** = thùng kèm số lẻ, có đơn vị (`temQtyText`, cả hai mẫu tem); dữ liệu và sổ in vẫn là số gốc. Không tra được đơn vị của mã ⇒ in số trần.
- **Ô chọn mã khi sinh tem (user chốt 16/12)** bỏ bán thành phẩm và mã phi hàng hoá (`goods_only=1`); In lại / Lịch sử / Truy cứu không lọc, tem cũ vẫn tra được.

**Xem trước khi in, chọn tem (27/12, user: "view trước khi in, có thể lựa chọn in lại tem nào, hoặc in lại toàn bộ"):**
- Một hộp `components/wms/PalletPrintPreview.tsx` cho lô Nhập upload và In lại từ Lịch sử in: tờ A4 đúng như khi in, tích từng tem / từng mã / tất cả / chưa in. Bản vẽ tờ A4 ở `components/shared/PalletSheetPreview.tsx`, tab Sinh tem mới và In lại từ tồn kho dùng chung.
- Một khuôn tem duy nhất (`components/shared/palletLabel.tsx`), trước đây Dồn / Tách có bản riêng.
- Sinh tem mới tra thêm tem của lô Nhập upload chưa nhập kho (`GET /wms/pallet-prints/upload-codes?prefix=`) để không sinh trùng.

## Actions

view, **mỗi tab 1 quyền (02/07)**: generate=tab Sinh tem mới, reprint=tab In lại từ tồn kho + nút In lại trong Lịch sử, history=tab Lịch sử in, audit=tab Truy cứu

- **16/12:** "Ký tự mã lô" của Loại kho chỉ nhận chữ cái A–Z (form Cài đặt WMS + máy chủ), cùng luật ô Máy của tem chấm phẩy.
