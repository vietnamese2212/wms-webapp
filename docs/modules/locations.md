# Vị trí kho (`locations`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Vị trí kho (+ tab Sơ đồ kho)

**Quyền (BE `ALL_PERMISSIONS`):** view · create · edit · delete · import · export · print_label

## Giao thoa với
<!-- giao-thoa:start -->
- [`dispatch`](dispatch.md) — Điều vận (được nhắc tới từ đó)
- [`fill`](fill.md) — Fill hàng (nhặt lẻ) (được nhắc tới từ đó)
- [`warehouse_map`](warehouse_map.md) — Sơ đồ kho (hai chiều)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Vị trí kho

**Upload Excel (20/11):** vị trí ĐÃ CÓ ⇒ chỉ ô có giá trị được cập nhật, ô trống (Sức chứa, Số mã tối đa, Kiểu) GIỮ giá trị đang lưu — mặc định Sức chứa = 1 chỉ cho vị trí mới (`utils/locationUpload.ts`, C128). File mẫu: sheet dữ liệu chỉ có 2 dòng tên cột, ví dụ ở sheet Hướng dẫn (`downloadTemplate`, C125).

## 15/12 — rà Gemini ST-39
- Đổi Khu / Dãy của ô đã đặt trên Sơ đồ kho: chân kệ mới (Khu, Dãy) đã đặt ⇒ ô theo đúng toạ độ của nó; chưa đặt ⇒ ô gỡ khỏi bản vẽ (về danh sách "Chưa đặt"). Trước đây giữ toạ độ cũ nên hai chân kệ chồng một ô.
- Luật "ô đang dùng" (`services/locationInUse`, chung cho xoá / tắt / đổi mã) đếm thêm lệnh fill còn chờ hạ tới / từ ô (`LOCATION_HAS_FILL`) và dòng kế hoạch Tối ưu vị trí đang chạy (`LOCATION_IN_PLAN`).
- Hai người đổi về cùng một mã cùng lúc ⇒ 409 (trước đây 500).

## 15/12 — chỉnh luật đổi Khu / Dãy (đợt ST-45)
- Đổi Khu / Dãy của ô đã đặt trên Sơ đồ kho: chân kệ mới đã đặt ⇒ theo toạ độ của nó; chưa đặt mà Dãy cũ còn ô khác trên bản vẽ ⇒ gỡ khỏi bản vẽ; ô là CẢ chân kệ cũ ⇒ giữ toạ độ (đổi tên kệ gõ nhầm — luật user chốt 14/09). Thay câu "chưa đặt ⇒ gỡ" ở mục ST-39 phía trên. Gói 57 [26a] · gói 54 [10b][10c].

## 15/12 — quét tem vị trí (rà Gemini ST-46)
- `GET /masterdata/locations/resolve` chấm luật cất hàng có cả trần số mã (`max_materials`) như cửa Lưu. `PutawayLoc.max_materials` là trường BẮT BUỘC: dựng `PutawayLoc` bằng tay mà quên cột là tsc đỏ; muốn bỏ luật này thì ghi rõ `max_materials: null`.
- Quét tem CỬA / điểm đầu dãy (kind ≠ STORAGE) ⇒ 422 `LOCATION_NOT_STORAGE` "là cửa / điểm đầu dãy — không phải ô chứa hàng". Mọi màn gọi cửa này đều quét ô để CẤT hàng. Cửa ghi cất hàng chưa tự kiểm loại ô (lối vào trên giao diện đã đóng ở đây). Gói 31 [9b][9c].

## Actions

view, create, **edit** (14/09, user "thêm rồi không sửa được khá nhiều — không hợp lý": ô **TRỐNG** đổi được Khu / Dãy / Tầng — `PUT` nhận `sub_code/row/shelf`, mã ghép lại theo tiền tố kho, GIỮ id nên toạ độ Sơ đồ kho + cờ + lịch sử còn nguyên, form nhắc in lại tem; ô có hàng ⇒ 409 `LOCATION_NOT_EMPTY`, còn việc treo trỏ vào ⇒ 409 `LOCATION_HAS_TASKS`, form NÓI lý do thay vì ẩn ô; **Kho không bao giờ đổi** — pallet thuộc kho; gói 57 [26a–26e]), delete, **import**=Upload Excel tạo vị trí hàng loạt (dựng kho mới; Loại hàng + Tên khu lấy từ `WarehouseZone`, khu chưa khai → chặn cả file), **export**=Xuất Excel danh sách, **ĐK bảo quản riêng của ô** (26/09, `Location.storage_condition`, NULL = theo Loại kho; cột + ô form + hàng loạt, gate `edit`; thông tin WMS — **điều vận KHÔNG đọc** từ 27/09, xe chọn theo Loại kho của mã hàng), **print_label**=In tem QR vị trí dán lên kệ (in theo BỘ LỌC đang áp, 8 tem/A4, `components/wms/locationLabel.tsx`) 
