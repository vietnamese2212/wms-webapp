# Automation (`automation`)

> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".** Máy ở hiện trường (camera, cầu nối, cách đọc tem): `docs/plans/WRAP_STATION_PLAN.md`.

**Trang:** Automation (`/wms/automation`, menu Kho WMS). Mỗi máy dùng camera một tab. Đang có: **Máy quấn**.

**Quyền (BE `ALL_PERMISSIONS`):** view · export

## Giao thoa với
<!-- giao-thoa:start -->
- [`packing`](packing.md) — Sổ đóng gói (cùng những pallet đó, do người ghi; hai sổ chưa tự nối nhau)
- [`inbound`](inbound.md) — Nhập kho (cùng tem pallet; module này không tạo phiếu, không ghi tồn)
- [`materials`](materials.md) — Mã hàng (quy cách thùng / pallet dùng để tính số hàng)
<!-- giao-thoa:end -->

## Mục đích

Người dùng 30/12: "xem được các chu kỳ ra được bao nhiêu hàng mà không cần phải đi đếm nữa". Máy chỉ ghi nhận điều camera thấy; người xem kết luận. Không ghi tồn kho, không chặn nhập kho.

## Tab Máy quấn

| Cách xem | Mỗi dòng | Dùng để |
|---|---|---|
| Theo chu kỳ | kho · NSX · mã hàng · chu kỳ; bấm dòng mở ra từng máy | biết chu kỳ ra bao nhiêu pallet, bao nhiêu hàng, nhảy số nào |
| Từng pallet | một lượt quấn, tem đã tách thành cột | dò lại; bấm số pallet ở "Theo chu kỳ" là vào đúng chu kỳ đó, bấm thẻ xanh để quay lại |

**Cách đếm** (hàm `automation_wrap_report`):

| Tình huống | Kết quả |
|---|---|
| Một tem trên pallet | tính 1 pallet cho chu kỳ của tem |
| Pallet quấn lại, tem đã qua máy | dòng "Trùng mã", số pallet không tăng (đếm số tem khác nhau) |
| Pallet dính thêm tem khác, máy biết tem nào là của pallet | chỉ tính tem của pallet, tem kia hiện ở cột "Tem khác trên pallet" |
| Nhiều tem, máy không biết tem nào đúng | không tính vào pallet, đếm vào "Chưa rõ tem"; dòng chỉ hiện phần mà mọi tem đều giống nhau |
| Không đọc được tem | đếm vào "Không có mã", không thuộc chu kỳ nào |
| Camera tắt, mất hình | dòng "Không theo dõi" |
| Số pallet thiếu giữa số nhỏ nhất và lớn nhất đã thấy của một máy | "Nhảy số". Có thể chưa quấn, quấn ở máy khác, hoặc camera sót |

- **Số hàng = số pallet × quy cách pallet ở Mã hàng**, theo đơn vị gốc. Camera chưa đếm thùng nên pallet lẻ vẫn tính như pallet đủ. Mã chưa khai quy cách thì ghi "chưa có quy cách", không coi là 0.
- Bộ lọc ngày là ngày pallet qua máy quấn, không phải NSX. Chu kỳ kéo qua hai ngày mà lọc một ngày thì chỉ thấy phần của ngày đó.

## Đường dữ liệu

Máy cắm camera ghi sổ trên đĩa trước (`WMS-may-quan/so`), rồi `scripts/sentech/wrap-upload.mjs` gửi lên `POST /api/integration/v1/automation/wrap` khoảng 10 giây một lần khi có dòng mới. Mất mạng thì để đó gửi sau. Ảnh không gửi, chỉ nằm ở máy cắm camera.

- Máy nào gửi thì có file `gui-len-app.json` trong thư mục `WMS-may-quan`: `url` (https), `key`, `station_code`, `warehouse_id`. Khoá tạo ở trang Kết nối API, quyền `automation:write`. Không có file thì không gửi.
- Mỗi trạm một mã riêng. Trùng mã ở kho khác bị từ chối 409 `STATION_CODE_CONFLICT`.
- Dòng đã ghi thì không sửa; gửi lại vô hại (khoá `station_code` + `source_key`). "Xóa dữ liệu" ở tab thử chỉ xóa sổ trên máy, app vẫn giữ dòng cũ.
- Bảng `automation_wrap_passes` nằm trong nhóm nhật ký có hạn giữ (`services/dataArchive.ts`).

## Thêm máy dùng camera khác

Bảng + cổng nhận riêng, thêm tab ở `PAGE_TABS['/wms/automation']` và một nhánh trong `pages/wms/Automation.tsx`. Không nhét kết quả máy khác vào bảng máy quấn.

## Lưới

`backend/tests/mirror/wrapTem.mirror.test.ts` · `backend/tests/unit/wrapUpload.test.ts` · `scripts/qa/96-automation-wrap.mjs` (đếm lại bằng bản tính riêng trên 190 lượt ngẫu nhiên).
