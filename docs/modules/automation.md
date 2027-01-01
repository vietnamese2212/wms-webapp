# Automation (`automation`)

> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".** Máy ở hiện trường (camera, cầu nối, cách đọc tem): `docs/plans/WRAP_STATION_PLAN.md` (máy quấn), `docs/plans/FORK_STATION_PLAN.md` (xe nâng).

**Trang:** Automation (`/wms/automation`, menu Kho WMS). Mỗi máy dùng camera một tab. Đang có: **Máy quấn** (chỉ ghi nhận) và **Xe nâng** (ghi vào tồn).

**Quyền (BE `ALL_PERMISSIONS`):** view · export · apply (ghi lượt camera xe nâng vào tồn; cửa được gọi vẫn kiểm thêm quyền của nó: `inbound.scan`, `inbound.create`, `inventory.move_location`)

## Giao thoa với
<!-- giao-thoa:start -->
- [`packing`](packing.md) — Sổ đóng gói (cùng những pallet đó, do người ghi; hai sổ chưa tự nối nhau)
- [`inbound`](inbound.md) — Nhập kho (tab Xe nâng nhập pallet qua `scanQR`, tự mở phiếu qua `createOrder`; tab Máy quấn không ghi gì)
- [`inventory`](inventory.md) — Tồn kho (tab Xe nâng chuyển vị trí qua `movePalletsChecked`, có `logPalletMoves`)
- [`materials`](materials.md) — Mã hàng (quy cách thùng / pallet dùng để tính số hàng)
<!-- giao-thoa:end -->

## Mục đích

Người dùng 30/12: "xem được các chu kỳ ra được bao nhiêu hàng mà không cần phải đi đếm nữa". Máy quấn chỉ ghi nhận điều camera thấy; người xem kết luận. Không ghi tồn kho, không chặn nhập kho.

Tab Xe nâng (31/12): lái xe hay quên quét vị trí, nên camera trên giá càng làm thay bước quét.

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

## Tab Xe nâng

- Mỗi dòng là một lượt: camera thấy pallet nào ở ô nào, app đang ghi ở đâu, kết luận gì. Kết luận tính trong `automation_fork_report`; màn hình và cửa ghi (`POST /wms/automation/fork/:id/apply`) cùng đọc hàm này nên không lệch luật.
- Cửa ghi không tự đụng tồn: gọi lại `scanQR`, `createOrder`, `movePalletsChecked` (qua `utils/resFacade.callInside`). Đổi luật nhập hoặc chuyển vị trí thì tab này đổi theo.
- Chỉ một bên được ghi một lượt (giành chỗ bằng `claimed_at`). Phiếu của camera giành chỗ trong `automation_fork_orders` (kho + mã + ngày) nên nhiều xe cùng lúc vẫn ra một phiếu.
- `auto: true` là máy tự ghi: chỉ nhận lượt đặt pallet, chắc, chưa bị từ chối, trong 30 phút. Luật này kiểm ở máy chủ, không tin trình duyệt.
- Bảng tình huống và luật chọn phiếu: `docs/plans/FORK_STATION_PLAN.md`.

## Đường dữ liệu

Máy cắm camera ghi sổ trên đĩa trước (`WMS-may-quan/so`), rồi `scripts/sentech/wrap-upload.mjs` gửi lên `POST /api/integration/v1/automation/wrap` khoảng 10 giây một lần khi có dòng mới. Mất mạng thì để đó gửi sau. Ảnh không gửi, chỉ nằm ở máy cắm camera.

- Máy nào gửi thì có file `gui-len-app.json` trong thư mục `WMS-may-quan`: `url` (https), `key`, `station_code`, `warehouse_id`. Khoá tạo ở trang Kết nối API, quyền `automation:write`. Không có file thì không gửi.
- Mỗi trạm một mã riêng. Máy quấn: trùng mã ở kho khác bị từ chối 409 `STATION_CODE_CONFLICT`. Xe nâng: một máy làm được nhiều kho nên không chặn.
- Dòng đã ghi thì không sửa; gửi lại vô hại (khoá `station_code` + `source_key`). "Xóa dữ liệu" ở tab thử chỉ xóa sổ trên máy, app vẫn giữ dòng cũ.
- Xe nâng ghi vào kho người chạy chọn ở tab Ghi vị trí, trong số kho mình được giao có khai `Warehouse.camera_model` = `sentech` (form Kho). Bảng tình huống: `docs/plans/FORK_STATION_PLAN.md`, mục "Ghi vào kho nào". Lái xe vào bằng nút Mở camera ở tab Xe nâng, vì menu Quét loạt chỉ superadmin thấy.
- Xe nâng đi cùng cách: sổ ở `WMS-xe-nang`, cổng `POST /api/integration/v1/automation/fork`, gửi ngay khi có lượt mới. Thêm `GET …/automation/locations` để máy biết mã nào là nhãn vị trí.
- Bảng `automation_wrap_passes` và `automation_fork_moves` nằm trong nhóm nhật ký có hạn giữ (`services/dataArchive.ts`).

## Thêm máy dùng camera khác

Bảng + cổng nhận riêng, thêm tab ở `PAGE_TABS['/wms/automation']` và một nhánh trong `pages/wms/Automation.tsx`. Không nhét kết quả máy khác vào bảng máy quấn.

## Lưới

`backend/tests/mirror/wrapTem.mirror.test.ts` · `backend/tests/unit/wrapUpload.test.ts` · `scripts/qa/96-automation-wrap.mjs` (đếm lại bằng bản tính riêng trên 190 lượt ngẫu nhiên) · `backend/tests/unit/forkStation.test.ts` (46 tình huống xe chạy quanh kho) · `scripts/qa/98-automation-fork.mjs` (nhập, chuyển, chọn phiếu, nhiều xe cùng lúc, quyền).

## Trạm xe nâng và trang Automation (01/01/2027)
Automation nhớ tab dùng lần trước (`localStorage.automation_tab`). Luật thử lại, 12 giờ gần nhất, lượt chở ngắn: `docs/plans/FORK_STATION_PLAN.md`. Lưới: `scripts/qa/ui-fork-station.mjs` (khoảng 30 giây, tại máy, không cần camera) · test `forkAuto`, `forkStation`, `wrapUpload`.
