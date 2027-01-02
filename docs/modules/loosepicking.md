# Nhặt lẻ (`loosepicking`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Nhặt lẻ (+ Tối ưu tuyến)

**Quyền (BE `ALL_PERMISSIONS`):** view · scan · complete · recalc

## Giao thoa với
<!-- giao-thoa:start -->
- [`directed_work`](directed_work.md) — Việc cần làm (hai chiều)
- [`dispatch`](dispatch.md) — Điều vận (được nhắc tới từ đó)
- [`fill`](fill.md) — Fill hàng (nhặt lẻ) (hai chiều)
- [`inventory`](inventory.md) — Tồn kho (hai chiều)
- [`outbound`](outbound.md) — Xuất kho (được nhắc tới từ đó)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Nhặt lẻ. **"TỐI ƯU TUYẾN" (tên cũ "Theo vị trí", user đổi 15/09 — tên phải nói việc màn làm: sắp THỨ TỰ ĐI ngắn nhất, không phải chỉ CHỖ; user chốt 14/09, hai vòng: "mở 1 nút và hiện lên con đường đi lấy, quét được luôn ở đó" → rồi chỉnh "giao diện dạng TABLE, mỗi vị trí × mã hàng là 1 dòng, tối ưu từ trên xuống, có nút quét QR như trang chi tiết Nhặt lẻ, link với Nhặt lẻ/Xuất để có gì đổi là cập nhật"):** nút chính trên trang chuyến Nhặt lẻ mở `components/wms/LooseRouteSheet.tsx` toàn màn hình = **BẢNG lộ trình** (`ResizableTable`, sticky cột Vị trí): thứ tự = BFS từ cửa của chuyến (`GET /wms/directed/loose-route`), dòng cùng ô đứng liền nhau và ô in MỘT lần (`↳ cùng ô`, `×n`), dòng KẾ TIẾP tô sky + chip "kế tiếp", cột Còn lấy · Đã/cần (thùng + lẻ) · %Date pallet gợi ý · Tồn ở ô (⚠ hổ phách khi ô không đủ); **quãng đường nằm ở DÒNG PHỤ trong chính cột Vị trí, KHÔNG tách cột riêng** và **cột Thao tác chỉ ghim mép phải từ `sm`** — đo 14/09 ở 360 px: cột Quãng chen giữa đẩy Mã hàng khỏi tầm nhìn, và hai cột ghim hai đầu ăn 272/360 px nên cột phải ĐÈ lên Mã hàng (nút "Quét QR" to ở header vẫn là đường quét luôn thấy); **dòng đã lấy đủ GẠCH NGANG, tụt cuối, vẫn ở lại** (luật Việc cần làm) kèm ô đã lấy; SummaryBand Điểm ghé · Mã còn lấy · Còn/Đã lấy (quy đổi thùng per mã, trộn đơn vị ⇒ "SL quy đổi"). Quét = **CÙNG `GdoScanSheet` mode `loose`** của nút "Quét QR" trang chuyến (nút header + nút Quét từng dòng; hàng không tem → "Lưu SL" sang trang mã hàng `?scan=1`; bóp cò súng ngay trên bảng cũng mở màn quét chế độ súng) — KHÔNG viết luồng quét thứ hai. **Bản đầu cùng ngày dựng thẻ-điểm-hiện-tại + quét nhúng (`GdoScanPanel`) đã BỎ** theo ý user — đừng dựng lại. Bám realtime nhờ khoá `['gdo','loose-route',id]` nằm dưới `['gdo']` (mutation quét + `TABLE_QUERY_MAP` đều invalidate). Link "Tối ưu tuyến ›" ở tab Sắp quét của Việc cần làm mở `?route=1` (áp MỘT lần mỗi đường dẫn). BE `loose-route` trả per mã `remaining_base/effective_base/scanned_base` (cùng công thức `itemLooseProgress`; dòng lấy đủ phần lẻ chuyển sang `done[]` kèm ô của pallet đã quét, dù pallet chẵn chưa quét) · `material_name` · `units`; per điểm `dist_from_prev_cells`; gốc `cell_m`. ⚠️ **Nhánh `unlocated[]` (mã chưa có tồn để chỉ chỗ) PHẢI mang `units` + `material_id` y như nhánh chính** — thiếu quy cách thì FE coi là mã không entry: dòng 60 hộp in "60 thùng" và ô tổng cộng BASE THÔ (đo 14/09: 203,8 thay vì 146,3 "SL quy đổi"), đúng lớp lỗi base-unit; gói 57 [25e] gác. Thêm nhánh trả về mới ở endpoint này → hỏi "nhánh này có đủ quy cách để in số lượng không?"; `orderByNearest` nhận `legsOut` (BE+FE mirror, phép kiểm đi lại từng chặng). Gói 57 [25d1–25d2]. **15/09 — bảng nói luôn "cần fill xuống kho lẻ"**: ô lấy ưu tiên VỊ TRÍ NHẶT LẺ giữ đúng lô; chưa có ⇒ dòng phụ "⚠ nên fill xuống ô lẻ" + băng đầu bảng "n mã … — Fill hàng ›" (đỏ nếu kho tích bắt buộc, khi đó dòng không còn điểm ghé và ghi "phải fill xuống kho lẻ (từ ô X)"). Luật + hai mức ở hàng `directed_work` / `services/loosePickFace.ts`. **16/09 — "nên fill" ≠ "chưa ai lo"**: mã đã có dòng `FillTask` PENDING cùng ngày thì lộ trình trả `fill_order_code`/`fill_pending_base` và màn ghi **"⏳ đã có lệnh fill … chờ hạ"** + băng riêng "Xem lệnh ›" (mở thẳng lệnh đó), KHÔNG giục ra lệnh lần nữa — vì Fill hàng đã trừ phần đang treo khỏi "thiếu" nên bấm "Fill hàng ›" sang tab Đề xuất là gặp trang im lặng về chính mã đó (lớp C24 lặp; gói 57 [25i2][25i3])

## 15/12 — rà Gemini ST-31 / ST-36
- Số đã nhặt / còn phải nhặt của dòng lẻ tính qua `looseProgress` ở mọi màn (xem `directed_work.md`).
- **Kiểm quét cùng luật với cửa quét:** kho bắt nhặt lẻ ở ô nhặt lẻ mà pallet không nằm ở ô nhặt lẻ ⇒ kiểm quét báo vi phạm kèm câu hướng dẫn fill (`pick_face_msg`, hiện ở `RotationGate`), không còn "kiểm OK rồi quét bị chặn".
- **Lộ trình nhặt lẻ** (`getLooseRoute`): bỏ dòng đã huỷ; dòng chưa chốt %Date hiện "chưa chốt %Date" thay vì đòi fill; lệnh fill khớp theo luật của dòng (`palletMeetsDateRule`) và tính cả việc hạ hàng đang chờ của chính dòng ("xe nâng đang hạ xuống ô lẻ"); dòng không có ô dùng số đã quét / còn phải nhặt do máy chủ tính.

## 15/12 — rà Gemini ST-45
- Ô số lượng đọc bằng `parseVnNumber` (mã KG / L giữ phần lẻ, "1.000" là nghìn); so hai lần bóp cò súng quét qua `normalizeQR` (tem ";" và "_" là một tem); nút "Check nhặt lẻ (N)" in theo `qtyLabel` (thùng + lẻ). Ratchet `parseint_qty_state` + `wedge_compare_without_normalize` ở cổng tĩnh gác cả Xuất kho / quét GDO.

## 15/12 — rà Gemini ST-N01
- Nút "Tính lại nhặt lẻ" chỉ ghi cột `loose_picking` qua RPC `outbound_items_set_loose` (điều kiện: số vẫn như lúc đọc, chuyến còn chưa bắt đầu, không dưới số đã soạn). Không upsert nguyên dòng đơn — upsert đè %Date / ghi chú người khác vừa sửa. Dòng bị bỏ qua vì vừa có người sửa: kết quả trả `skipped_concurrent`, màn báo bấm lại. Test `looseRecalcNoOverwrite`, gói 33 [8d].

## Actions

view (mở Theo vị trí), scan (nút quét trong đó; thiếu quyền ⇒ chỉ xem bảng), complete (create/start/cancel ĐÃ BỎ 27/06 — nhặt lẻ tạo/bắt đầu/hủy đều qua Outbound, không route riêng)

## Soạn chỉ giữ hàng, trừ tồn khi chuyến đã Bắt đầu (user chốt 22/12/2026)
- Quét / nhập tay ở Nhặt lẻ chỉ GIỮ hàng (`cartons_reserved`). "Check nhặt lẻ" ở chuyến xuất mới trừ tồn.
- Máy chủ từ chối Check nhặt lẻ khi chuyến chưa Bắt đầu (409 `TRIP_NOT_STARTED`); màn hình vốn đã ẩn nút. Lưới: gói 12.

## Chuyến còn phải nhặt lên đầu (02/01/2027, `20270102d`)

Trong cùng ngày, chuyến còn dòng chưa nhặt đủ đứng trước chuyến đã xong. Máy chủ (`loose_picking_page`) và màn hình cùng một thứ tự.
