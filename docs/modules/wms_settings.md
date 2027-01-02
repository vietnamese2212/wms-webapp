# Cài đặt WMS (`wms_settings`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Cài đặt WMS (kho, loại kho, ĐK bảo quản, khu, ca, QA, máy, hệ thống)

**Quyền (BE `ALL_PERMISSIONS`):** view · manage_warehouse · manage_type · manage_unit · manage_zone · manage_shift · manage_qa · manage_machine · manage_system

## Giao thoa với
<!-- giao-thoa:start -->
- [`alerts`](alerts.md) — Cảnh báo vận hành (được nhắc tới từ đó)
- [`customers`](customers.md) — Khách hàng (được nhắc tới từ đó)
- [`directed_work`](directed_work.md) — Việc cần làm (được nhắc tới từ đó)
- [`dispatch`](dispatch.md) — Điều vận (hai chiều)
- [`external_do_sap`](external_do_sap.md) — Dữ liệu bên ngoài → DO SAP (được nhắc tới từ đó)
- [`fill`](fill.md) — Fill hàng (nhặt lẻ) (được nhắc tới từ đó)
- [`materials`](materials.md) — Mã hàng (cờ "Đơn vị đo" của tab Đơn vị tính quyết định bao / thùng của mã là thùng thật hay chỉ gợi ý; đổi cờ ⇒ DB chuyển các mã — 28/11)
- [`outbound`](outbound.md) — Xuất kho (hai chiều)
- [`packing`](packing.md) — Sổ đóng gói (file này nhắc tới)
- [`tms_plan`](tms_plan.md) — Vận chuyển: Đặt lịch & Chuyển kho (file này nhắc tới)
- [`tms_vehicle_types`](tms_vehicle_types.md) — TMS — Loại xe (hai chiều)
- [`production`](production.md) — Sản xuất (kho chế biến = kho phụ; công tắc production_qa_gate từ 14/11 tối do trang Cài đặt MES ghi — form Kho / Loại kho ở đây KHÔNG còn ô này và cửa type-configs không được đè cột đó)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Cài đặt WMS (kho, loại kho, **ĐK bảo quản**, khu vực, ca nhập, QA, **Máy**, **Hệ thống**)

## Actions

view, manage_warehouse, **manage_type**=tab Loại kho **+ tab "ĐK bảo quản"** (24/09 — danh mục `LookupValue type='storage_condition'`, user chốt 4 mức *Lạnh âm · 2–8 °C · 15–25 °C · Thường*, `meta` = {label, temp_min, temp_max, badge_color}; dùng CHUNG cho HÀNG và XE: Loại kho khai `meta.storage_condition` ở form Loại kho ⇒ mã hàng thừa kế theo loại, dòng xe khai `vehicle_model.storage_conditions` ở Cài đặt TMS ⇒ engine điều vận khớp hai bên. **Để trống ở bên nào = bên đó KHÔNG ràng buộc** (mặc định = hành vi cũ; cố ý KHÔNG seed cho 5 Loại kho — đoán hộ "FG02 là hàng lạnh" rồi ghi vào master là lớp lỗi đã cấm). Xoá một mức đang được Loại kho / dòng xe dùng → 409 nêu nơi dùng. ⚠️ `sanitizeMeta` của `lookupController` **whitelist khoá meta theo TỪNG type** — thêm danh mục mới có meta mà quên khai khoá thì giá trị bị vứt ÂM THẦM, không lỗi không cảnh báo, đúng lớp C36), manage_zone, manage_shift, manage_qa, **manage_machine**=tab Máy (danh mục máy THEO KHO, bảng `warehouse_machines` — user 13/08: kho có setup máy thì Sổ đóng gói mở/sửa trang 422 `MACHINE_INVALID` nếu máy ngoài danh mục + form thành dropdown; In tem Sinh tem V1 dropdown máy theo kho NMSX; kho chưa setup → điền tự do; GET /masterdata/machines hở đọc user đăng nhập), **manage_system**=tab Hệ thống (cờ `label_format` định dạng tem in — multi-tenant; từ 13/08 thêm THAM SỐ VẬN HÀNH: `cycle_count` chu kỳ kiểm ABC + `retention_days` ảnh/feed/log + `inbound_edit_window_days` + `packing_max_materials_per_run` — default+validator MỘT nguồn `utils/settings.ts`, consumer đọc getter cache 30s, QA gói 23 round-trip; **14/08 thêm `standard_work_hours`** (giờ công chuẩn 1 ngày công, mặc định 8, nhận nửa giờ — BE `getStandardWorkHours` và FE `useStandardWorkHours` phải đọc CÙNG cờ, đừng nhân 8 tại chỗ) **+ `vn_holidays`** (lịch nghỉ lễ khai theo NĂM — năm khai thì bảng công dùng đúng danh sách khai, năm không khai vẫn tự tính lịch âm như cũ; UI = mỗi ngày 1 dòng có Ô CHỌN NGÀY + nút "Nạp lịch tự tính", KHÔNG gõ văn bản tự do) **+ `org_profile`** (nhận diện & tham số RIÊNG đơn vị: email kỹ thuật Web Push · ánh xạ mã nhà máy cũ→mới · cỡ thùng giả định sơ đồ xếp xe — gỡ hằng số của LOF nằm rải trong code, **mặc định = đúng giá trị đang chạy**; CORS domain đọc ENV `CORS_ORIGINS`; đổi email là ghi luôn `push_config.subject`, không để thành ô ma) **+ `dashboard_cache_seconds`** (21/08 — TUỔI tối đa của số liệu trang chủ, mặc định **300s = 5 phút**, 0 = tắt cache; số liệu Dashboard là tổng hợp TOÀN CÔNG TY nên dưới tải ghi đồng thời đo p50 **28,3s** max **36,0s** kèm 500 — đã loại trừ query (ấm 64ms, index giả định không nhanh hơn), nút thắt là XẾP HÀNG pool PostgREST ⇒ cách duy nhất có tác dụng là đừng chạy tổng hợp nặng trong mọi request; cache đặt Ở DB không phải RAM lambda vì tải cao Vercel bung thêm instance = đúng lúc cache RAM vô dụng nhất) **+ `receipt_rating`** (28/08 — `{ mode: 'off' | 'optional' | 'required' }`, mặc định `optional`: kho NHẬN chấm sao chuyến giao; `required` chặn ở bước HOÀN THÀNH phiếu nhận (không phải bước xác nhận — lúc xác nhận chưa mở hàng ra xem, chấm lúc đó là chấm mò), chỉ áp phiếu `source_type='TRANSFER'`. **FE (02/09, user chốt "hoàn thành đơn thì phải đánh sao luôn"): tab Chuyển kho gác MỌI đường hoàn thành phiếu nhận bằng `withRating()` — chưa chấm thì bấm Hoàn thành / "Nhận & hoàn thành" là MỞ NGAY ô chấm sao, lưu xong mới chạy hoàn thành; `optional` có nút "Bỏ qua, hoàn thành", `required` không; đã chấm hoặc chuyến không thuộc diện (`can_rate=false`) thì chạy thẳng. Đừng quay lại kiểu nút "Đánh giá" đứng riêng — ai nhớ mới bấm thì không ai bấm. **AI ĐƯỢC CHẤM — user chốt 28/08 "NPP xác nhận sao thôi":** CHỈ kho NHẬN (403 `RATER_NOT_RECEIVER` nếu scope user không chứa kho nhận; superadmin/NATIONAL vẫn được để sửa khi chấm nhầm). Kho nhận KHÔNG tích nhận (`TmsOrder.delivery_mode='SELF'` — tài xế tự bấm hoàn thành) và chuyến giao khách ngoài ⇒ **KHÔNG chấm** (422 `NOT_RATABLE`) vì không ai mở hàng ra xem trong app; đo staging 28/08 có **30 chuyến SELF** mà bản đầu cho chấm hết. FE ẩn/hiện nút theo cờ `can_rate` do BE trả (MỘT nguồn, đừng suy luận lại). Báo cáo dùng mẫu số `ratable_trips` = chuyến THUỘC DIỆN CHẤM, không phải mọi chuyến — lấy mọi chuyến làm mẫu số là vu oan kho lười chấm (kỳ 07→08: 3.129 chuyến nhưng chỉ 1 chuyến chấm được))) 

## 15/12 — Đổi tên / xoá Loại kho (rà Gemini ST-37)
- `rename_warehouse_type` đổi thêm `Location.serve_categories` (cửa xuất nhận loại nào), `reconcile_tasks.warehouse_type` (chuỗi ghép) và `SlottingPlan.categories`. Thêm cột mang Loại kho mà quên thêm vào hàm thì test `warehouseTypeRenameCoverage` đỏ ở `npm test` (đọc schema `database.ts`, không chờ có dữ liệu).
- Kiểm "loại đang được dùng" trước khi xoá (`warehouseTypeUsage`) thêm: cửa xuất / điểm đầu dãy, quy định date, lệnh fill, việc đối chiếu SAP.

## 15/12 — Khu vực: kiểm kiểu trường (rà Gemini ST-44)

- `POST /wms/zones` và `PUT /wms/zones/:id` có `validate` (`.passthrough()`): tên khu là số, cờ hoạt động không phải true/false trả 400 (trước 500). Sức chứa và loại kho vẫn do controller kiểm.

## 15/12 — Khu vực: tắt khu, lan xuống ô, cache (rà Gemini ST-46)

- TẮT khu còn pallet còn hàng (đếm qua ô của khu) ⇒ 409 `ZONE_NOT_EMPTY`, cùng luật "tắt ô đang dùng" của Vị trí. Khu tắt biến khỏi Tối ưu vị trí và khỏi khu đích của luật cất hàng ABC.
- Đổi Loại kho / Tên khu lan xuống các ô của khu TRƯỚC khi ghi khu; lỗi lan trả về cho màn (bấm Lưu lại là chạy lại đủ). Tên khu kéo theo `Location.sub_name` của ô đang mang tên cũ hoặc chưa có tên — ô đặt tên riêng giữ nguyên.
- XOÁ khu (ST-C04, 15/12): chỉ đếm ô ĐANG DÙNG — xoá vị trí là xoá mềm, trước đây ô đã xoá vẫn được đếm nên khu không bao giờ xoá được. Ô của khu (kể cả ô đã tắt) còn pallet có tồn ⇒ 409 `ZONE_NOT_EMPTY`, dùng chung helper `zoneLivePallets` với cửa tắt khu. Gói 49 [52][54b].
- Tạo / sửa / xoá khu gọi `invalidatePutawayZones` (cache khu đích 5 phút). File mới nào ghi `WarehouseZone` cũng phải gọi — test `zoneCacheInvalidate` gác. Gói 49 [51b][51c][51d].

## Thời gian lưu dữ liệu + bảo trì dữ liệu lớn theo năm (20/10)

User hỏi 20/10 "ghi vài dòng mà tốn nhiều dữ liệu là không ổn — còn những thông tin khác lưu bao lâu?" ⇒ đo cả DB staging: **502 MB, chạm
trần 500 MB gói Free** (vượt là project chỉ đọc). Chia ra: dữ liệu thật 84 · chỉ mục 215 · chỗ trống do ghi-rồi-xoá 115 (ZSD02 94 MB cho 3 MB
dữ liệu; bảng quét / dòng xuất 12 MB chỉ mục cho 0,1 MB — dư âm gói tải) · bảng sao lưu cũ 34 · Supabase tự dùng ~50. Đã `VACUUM (FULL)` 19 bảng
phình + xoá bảng sao lưu (`20261020e`) ⇒ 327 MB; nén `InventoryEntry` (10 s, 147 → 60 MB — 24 chỉ mục phình do update, 101 → 38 MB)
⇒ **241 MB**. Đo sau khi nén: pallet ~1,1 KB (`InventoryEntry`) + ~1 KB (`ProductionImport`). Bảng phình lại theo các lượt QA trên staging —
nén lại khi DB gần trần (VACUUM FULL các bảng có dữ liệu thật < 35 % dung lượng).

**Hạn giữ hiện có:** ảnh (`photos`) · chuông (`feed`) · log lỗi (`error_logs`) xoá hẳn · lịch sử đăng nhập 90 ngày (cứng trong RPC `auth_throttle`) ·
cache Tổng quan 2 ngày · tin realtime Supabase tự xoá. **Bốn cờ lưu trữ (0 = giữ mãi, MẶC ĐỊNH — hành vi cũ):** `ledger` sổ vết điều vận (180–3650) ·
`logs` nhật ký quản trị + cảnh báo đã đóng (180–3650) · `sap_lines` dòng ZSD02 / VL06O (365–3650) · `sap_raw` bản chép nguyên dòng SAP (7–365 —
76 % byte của dòng; quá hạn chỉ giữ cột đã tách + `created_by`, panel chi tiết dòng SAP báo "đã quá hạn giữ bản chép"). Staging đặt 20/10:
365 · 365 · 730 · 30. Mọi thứ khác (pallet · nhập · quét · đơn xuất · chuyến · kiểm kê · điều chỉnh · in tem · sổ đóng gói · chấm công…) **GIỮ MÃI** —
KHÔNG đưa chuỗi truy xuất lô vào lưu trữ: Truy xuất lô / Sổ pallet chỉ tra trong DB, hạn dùng dài nhất đo 20/10 = 2.160 ngày.

**Bộ bảo trì `services/dataArchive.ts`:** `POST /wms/maintenance/archive {force?, tasks?}` (`wms_settings.manage_system` | `dispatch.confirm`) — Header
`DataArchiveTick` gọi 30 s sau khi app hiện, ≤ 1 lần/giờ mỗi trình duyệt; máy chủ giãn 30 phút (`recent`) + ổ khoá có token (`busy`, RPC
`data_archive_take/release`); mỗi lượt ngân sách 30 s: `purge_sap_raw` theo lô 2.000 rồi từng bảng lấy tháng cũ nhất quá hạn, MỖI PHẦN ≤ 20.000
dòng đọc keyset (`archive_fetch`) → CSV.gz `ledger-archive/<bảng>/<YYYY-MM>[.pN].csv.gz` (không ghi đè) → `archive_delete` xoá đúng khoảng khoá
(nhiều hơn số đã ghi ⇒ ném, huỷ). Bảng được phép + điều kiện ở RPC `archive_spec` (danh sách trắng) — thêm sổ mới: thêm ở đó + `ARCHIVE_SPECS`.
`GET /wms/maintenance/archives` (`manage_system`) = tệp từng sổ + vé tải 1 giờ + lượt gần nhất (khối "Đã lưu trữ ra tệp" ở tab Hệ thống).
Đo: sổ vết 544 B/dòng trong DB → 54 B trong tệp (nhỏ hơn 10 lần). Gói 23 khối **[archive]** (gieo 05/2014 ở 4 sổ + dòng OD 60 / 5 ngày; ổ khoá
busy; recent) · gói 61 **[4d3]**.

## 28/11 — Đơn vị tính: cờ "Đơn vị đo" (Cách tính Đo / Đếm)
User 28/11: "Cho tự cấu hình đơn vị đo đi. Bởi ko thể phụ thuộc vào hard code đc nhé". Tab Đơn vị tính: cột **Cách tính** (Đo / Đếm, đơn vị vai trò Entry ghi —) + ⓘ; form sửa có công tắc **Đơn vị đo (cân / đong / đo)** lưu ở `LookupValue.meta.measure` (quyền `manage_unit`). Đổi cờ của đơn vị đã có ⇒ form chạy thử `GET /wms/lookup-unit/:id/measure-impact` và báo mã nào sẽ chuyển (thùng thật ⇄ quy cách gợi ý) hoặc mã nào chặn; lưu thì DB chuyển ngay trong cùng giao dịch. Luật đầy đủ + chốt chặn: [`materials.md`](materials.md) mục "Mã cân / đong có quy cách GỢI Ý". Không phải cờ 2 tầng Kho + Loại kho: đơn vị tính là danh mục chung của mã hàng (mã hàng dùng chung mọi kho).

## 26/11 — Cờ "Nhập vượt kế hoạch" (2 tầng)
`inbound_over_plan` ở `Warehouse` + `warehouse_type_configs` (text, CHECK ALLOW / BLOCK; null = như cũ ở tầng Kho, = theo kho ở tầng Loại), trong `WH_TYPE_CFG_COLS`, ghép tầng ở `resolveInboundOverPlan`, validate chung ở `applyPutawayBody`. Ô ở nhóm NHẬP "Nhập vượt kế hoạch" của `InboundStrategyFields` (mọi kho). Quyền: manage_warehouse / manage_type. Luật áp: inbound.md 26/11 (tối). Chế biến Ba Vì đặt ALLOW (user chốt).

## 26/11 — Cờ "Hàng không tem theo NSX" (2 tầng)
`noqr_date_tracking` ở `Warehouse` (NOT NULL default false) + `warehouse_type_configs` (null = theo kho), nằm trong `WH_TYPE_CFG_COLS`, ghép tầng ở `resolveNoQrDateTracking`. Ô ở nhóm NHẬP "Hàng không tem" của `InboundStrategyFields` — chỉ hiện khi kho QR (prop `invMode`). Quyền: như mọi cờ chiến thuật (manage_warehouse / manage_type). Luật áp: inbound.md 26/11.

## Form Kho 28/09 — ship-to nhận, kho nhận chưa trỏ, điểm giao không giới hạn

Ô "Mã ship-to phụ" (gõ tay) ⇒ **"Ship-to nhận vào kho này"**: `MultiSelectFilter` tìm khách trên server (`useCustomers search`), nhãn mã đã chọn ghim vào options; giá trị ban đầu = `shiptos` (list API `/masterdata/warehouses` trả từ `Customer.warehouse_id`); lưu vẫn gửi `shipto_codes` (danh sách mã) nhưng BE chỉ đồng bộ vào Customer, **không ghi cột `Warehouse.shipto_codes`** nữa (cột chết, DROP đợt sau). Khu XUẤT thêm nhóm **"Kho nhận (chuyển kho)"** → `unlinked_shipto_policy` Không / Nhắc / Chặn hoàn thành (mặc định Không = hành vi cũ; khuyên bật Nhắc ở kho xuất thật). "Điểm giao tối đa một chuyến" cho phép **trống = không giới hạn** (1–50; DB CHECK đổi theo). Tạo kho ⇒ khách đã có cùng mã tự trỏ kho.

**02/10 — Ghim kho trên bản đồ (điều vận trên bản đồ, đợt 2):** form Kho có ô "Vị trí kho trên bản đồ" (`GeoPicker`: chấm/kéo ghim, GPS điện thoại, nút Lưu vị trí RIÊNG — cửa `PATCH /masterdata/warehouses/:id/location`, quyền `manage_warehouse`, không nới `updateWarehouse`). Kho chưa ghim ⇒ Điều vận không đo được km (tab Bản đồ báo vàng). Cột `Warehouse.geo_*` (migration `20261002`). Chi tiết: [dispatch.md](dispatch.md) mục 02/10.
**02/10 — Công tắc "Gộp xe Non tải khác tỉnh — đường vòng tối đa (%)"** (`Warehouse.dispatch_detour_pct`, nhóm XUẤT — Điều vận; trống = tắt): máy ghép mới được gộp hai xe khác tỉnh khi đường vòng không quá N %. Chi tiết luật + điều kiện (cần ghim kho/khách): [dispatch.md](dispatch.md) mục 02/10. **08/10: ĐÃ RỜI form Kho** (user: "config TMS ở kho là không phù hợp, bởi nó là của TMS") — nay khai theo dòng xe ở Cài đặt TMS (loại xe cha → dòng xe con → kho), xem [dispatch.md](dispatch.md) mục 08/10.

## 28/12 — Nhãn phạm vi ở mọi tab
- **Riêng từng kho:** Kho · Loại kho (thứ tự, chiến thuật; tên loại là danh mục chung) · Khu vực · Máy. **Dùng chung mọi kho:** ĐK bảo quản · Lý do trả hàng · Đơn vị tính · Ca nhập · QA · Hệ thống.
- Khu vực và Loại kho: chưa chọn kho thì bắt chọn, không tải, không có nút Thêm (trước đó Khu vực tự lấy kho đầu danh sách). Luật và component: skill `wms-ui-standard` mục 5.3.
- Tab dùng chung chỉ người phạm vi Toàn quốc sửa được, người khác mở xem. Form Loại kho: nửa trái (tên, luật chung) khoá, nửa phải của kho mình vẫn lưu được. Bảng ai sửa được gì: [rbac.md](../rules/rbac.md) mục 28/12.

**31/12 — Ô "Camera công nghiệp" ở form Kho** (`Warehouse.camera_model`, trống = chưa dùng): kho có khai mới hiện trong ô "Ghi vào kho" của trạm camera xe nâng. Danh sách model ở `backend/src/utils/cameraModels.ts`, khớp `LINKED_CAMS` của FE và CHECK ở DB (`cameraModels.mirror.test.ts`); thêm model thì sửa cả ba. Chi tiết: [automation](automation.md).

## 01/01/2027 — Ca nhập có "Giờ bắt đầu"
Ô tùy chọn HH:MM, dùng chung mọi kho. Khai cho ít nhất hai ca thì Mở ca, Lập mẻ và Nhập kho điền sẵn ca đang chạy; chưa khai thì người dùng tự chọn.

## Lưu cấu hình kho: nói rõ bao lâu thì có hiệu lực (02/01/2027)

Mỗi máy chủ giữ bản đọc sẵn của cấu hình tối đa 30 giây, nên lưu xong người khác có thể còn thấy luật cũ trong khoảng đó. Thông báo lưu ở tab Hệ thống, Kho và Loại kho ghi "Áp dụng cho mọi máy trong vòng 30 giây."
