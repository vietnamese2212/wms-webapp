# WMS Supply Chain Webapp

> File này chỉ ghi **luật đang hiệu lực**, ngắn, kèm lý do. Chi tiết, số đo và lịch sử nằm ở:
> `docs/rules/*.md` (luật chung) · `docs/modules/<key>.md` (từng module) · `docs/qa/BUG_CLASSES.md` (sổ lớp lỗi) · skill trong `.claude/skills/`.
> Bản đầy đủ trước ngày 16/11/2026 (có ngày chốt và lịch sử từng luật): `docs/rules/claude-md-full-2026-11-16.md` — tra khi cần biết vì sao một luật ra đời.
>
> Giữ file này dưới khoảng 200 dòng và 25 KB (tài liệu Claude Code: file dài làm Claude làm theo kém đi). Luật viết giọng thường, không dùng chữ nhấn mạnh kiểu BẮT BUỘC; luật không được phép sai thì làm thành lưới máy. Bài học mới ghi vào `docs/` hoặc sổ lớp lỗi. Chỉ thêm vào đây khi luật cần cho hầu hết mọi việc; khi thêm thì viết trạng thái hiện tại và xoá luật cũ nó thay, không ghi ngày và lịch sử.

## Cách làm việc

- Trao đổi bằng tiếng Việt, gọi người dùng là "bạn".
- Người dùng làm việc một mình trên nhánh `dev`, Vercel Preview và DB staging. Báo cáo không nhắc `main`, production hay merge, trừ khi người dùng chủ động hỏi. Việc cần nhớ cho lúc lên production ghi vào `SCHEMA_REVIEW.md`.
- **Bạn là người bảo trì lâu dài của codebase này.** Khi một thay đổi sắp chép lại logic đã có ở chỗ khác, hãy gom về một helper dùng chung thay vì chép thêm bản thứ hai; lớp lỗi lặp nhiều nhất của app là "hai cửa cùng một sổ mà khác luật". Ngoài việc đó, giữ thay đổi trong phạm vi yêu cầu: không đổi hành vi, không đổi giao diện, không dọn code không liên quan. Mọi thay đổi ngoài yêu cầu phải được nêu trong báo cáo cuối.
- **Làm hết việc được giao.** Lỗi thường gặp (lỗi lệnh, hết giờ chờ, file bị khoá, Preview chưa lên bản mới) thì tự chẩn đoán và đi tiếp. Lựa chọn nhỏ về kỹ thuật thì chọn phương án hợp lý, ghi vào báo cáo, không dừng hỏi.
- **Các bước làm luôn, không cần hỏi:**
  - sửa code, viết test, viết migration, cập nhật docs và skill;
  - chạy `npm test`, cổng tĩnh, `tsc`, build;
  - commit và `git push origin dev`;
  - đọc DB staging; áp migration lên staging;
  - chạy gói QA của module vừa sửa và các lượt Playwright chỉ đọc, khi ước lượng dưới khoảng 20 MB tải về;
  - cấp và dọn tài khoản CI bằng `scripts/qa/ci-account.mjs`.
- **Hỏi trước khi làm, vì khó hoàn tác hoặc tốn hạn mức chung:**
  - mọi thao tác trên `main` hoặc DB production;
  - gói tải `03-scale`, `05-rush`, `06-readload` và `run-all --tier full` (staging là máy nhỏ, cạn Disk IO là dừng nhiều giờ);
  - lượt test ước lượng trên 20 MB tải về;
  - xoá dữ liệu không do bộ kiểm tạo ra;
  - đổi một luật nghiệp vụ mà người dùng đã chốt.
- **Câu hỏi về một luật không phải lệnh đổi luật.** Khi người dùng hỏi "sao lại thế này", hãy giải thích luật, lý do và các phương án, rồi chờ quyết định.
- **Tính năng có nhiều luật nghiệp vụ** (điều vận, nhập trả, đặt lịch…): trước khi code, nêu các ca khó và hỏi người dùng một lượt, rồi viết thành bảng "tình huống → kết quả mong muốn". Bảng đó trở thành test. Lý do: nhiều luật của app đã phải làm lại vì chỉ lộ ra khi người dùng nhìn thấy màn hình.
- **Nghiệm thu trước khi báo xong** (skill `verify-feature`):
  - đăng nhập bằng một chức danh thật của người sẽ dùng tính năng, không dùng superadmin, và đi hết luồng. Superadmin bỏ qua mọi kiểm quyền nên luôn thấy màn hình chạy tốt;
  - tự hỏi "người mới mở màn này có tìm thấy lối vào không";
  - chụp màn ở 1280 và 390 và tự xem ảnh.
- **Báo cáo:** giữa lượt chỉ viết một dòng trạng thái. Mọi tổng kết gom vào một tin cuối. Viết cho người không xem các bước làm: câu ngắn, từ thường, kết luận trước, nói rõ phần chưa làm và phần cần người dùng quyết.
- Dev trên hai máy (máy bàn chính, laptop phụ), gặp nhau ở `dev`; đẩy bị từ chối thì `git pull --rebase`, không `--force`. Luật: `docs/rules/two-machines.md`.
- Nhiều phiên Claude có thể cùng làm trên thư mục này. Trước khi sửa file đang nóng, xem `git status` và `git log -2`. Nếu cổng pre-push đỏ vì code dở của phiên khác thì chờ, không dùng `--no-verify`.

## Môi trường

- Remote `https://github.com/vietnamese2212/wms-webapp.git`. Nhánh `dev` → Vercel Preview + Supabase staging `bxxryrmpfabvjitqbdnw`. Nhánh `main` → production + DB `svicyfquresxaigfxsdb`.
- `backend/.env`: `DATABASE_URL` chỉ đọc (staging) · `DIRECT_URL` ghi được (staging) · `LOF_DATABASE_URL` là production. `.mcp.json` không được commit; MCP postgres khai `node scripts/mcp/postgres-mcp.mjs` (đọc `DATABASE_URL` từ `backend/.env`, mật khẩu qua `PGPASSWORD`) — không ghi chuỗi kết nối có mật khẩu vào `.mcp.json` / `~/.claude.json`. Cổng tĩnh `secret_literal_in_repo` gác file trong repo.
- Mật khẩu và token không đi qua tham số lệnh gọi công cụ. Script tự đọc trong tiến trình (mẫu `scripts/qa/ci-account.mjs`).
- `Template upload.xlsx` ở thư mục gốc là dữ liệu gốc của người dùng: chỉ đọc, không sửa, không `git add`. Luôn `git add` từng file cụ thể. Không add `docs/presentation/` và `ui-ux/`.
- Sửa `backend/src` thì tăng `// rebuild-token` trong `api/index.ts`, nếu không Vercel không build lại hàm.
- **Hạn mức Supabase:** staging dùng chung cho mọi lượt test. Trước lượt test chạm DB, ước lượng số MB tải về; sau lượt, báo số đo. Ngân sách cả ngày khoảng 165 MB. Lượt kiểm đêm (`qa-nightly`) đang tắt và `qa-smoke` chỉ chạy tay cho tới khi người dùng bật lại.
- Chạy tại máy: `cd backend && npm run dev` (cổng 4000) · `cd frontend && npm run dev` (cổng 5173).
- **Test tải, nhiều luồng, dữ liệu lớn chạy trên DB tại máy** (`scripts/localdb/`, `QA_LOCALDB=1`): Postgres + PostgREST + cổng giả Supabase, backend có chốt 4,5 MB / 60 giây như Vercel, không lời gọi nào ra Supabase / Vercel. Thiếu realtime và Storage: hai phần này nghiệm thu nhẹ trên staging. Cách dựng và chạy: `docs/rules/qa-and-release.md`.
- **Test chạy vào app tại máy, không vào Vercel Preview.** Vercel gói Hobby tính CPU hàm theo tháng; hết là cả nhóm dự án bị tạm dừng (đã hai lần: 27/11, 10/12). Người dùng chỉ thao tác vài lần mỗi ngày, nên tải chính là các gói QA và Playwright. Bộ QA mặc định bắn `localhost` (`scripts/qa/target-guard.mjs`); bắn vào Preview phải đặt `QA_ALLOW_PREVIEW=1`, chỉ dùng cho lượt nghiệm thu cuối vài request. App tại máy vẫn đọc ghi DB staging, nên hạn mức Supabase vẫn tính như trên.

## Kiểm thử và chống lỗi lặp

- Tầng rẻ nhất chạy trước: `cd backend && npm test` (vài giây, không cần DB) → `node scripts/qa/09-static-gate.mjs` → `tsc`. Cổng `.githooks/pre-push` chạy đủ các bước này.
- **Mỗi bản sửa lỗi kèm một lưới máy** ở tầng rẻ nhất bắt được: kiểu TypeScript → test trong `backend/tests` → luật ở cổng tĩnh → phép kiểm trong gói QA. Luật viết bằng chữ không tự thi hành. Phép kiểm mới phải đỏ trên bản lỗi rồi mới tin.
- Mỗi lỗi ghi vào `docs/qa/BUG_CLASSES.md`: **LẶP** (lớp đã có: sửa lưới của lớp đó) hoặc **MỚI** (thêm dòng và lưới).
- Bớt, sửa, tắt phép kiểm hoặc nâng mốc baseline thì commit phải có dòng `Doi-phep-kiem: <lý do>`, nếu không pre-push và CI chặn.
- Đổi một luật thì rà cả phép kiểm đang đọc luật đó. Phép kiểm khoá hành vi cũ sẽ đỏ oan mỗi lượt.
- Giao diện: `scripts/qa/ui-mobile-sweep.mjs` (mọi trang và form ở 1280 / 390 / 360) và `scripts/qa/ui-layout-sync.mjs` (bố cục máy tính giống nhau ở mọi cỡ màn từ 1280).
- Chi tiết, các bậc `fast` / `full`, quy trình lên production: `docs/rules/qa-and-release.md`.

## Luật code

Mỗi dòng là một luật đã từng gây lỗi thật. Chi tiết và số đo: `docs/rules/scale-and-data.md`, `docs/rules/backend.md`.

**Quy mô** — thiết kế cho vài nghìn người dùng và bảng nghiệp vụ hàng triệu dòng:
- PostgREST cắt âm thầm ở khoảng 1.000 dòng mỗi phản hồi. List dùng `fetchAllRowsParallel` hoặc phân trang server. Cần một tập hay một tổng thì hỏi DB bằng RPC, không kéo dòng về đếm.
- `.in('col', ids)` nằm trên URL: chia lô 300 id, kể cả lệnh ghi. Danh sách id lớn thì truyền cho RPC qua body. Lọc theo kho dùng cột `warehouse_id`, không liệt kê vị trí.
- Số request tới PostgREST là tài nguyên hiếm (khoảng 10 khe). RPC phân trang trả dòng, không trả id. Các ô tổng của một màn gom vào một lời gọi. Tổng hợp nặng phải cache, không nằm trong đường request.
- Phản hồi qua Vercel tối đa 4,5 MB: trang nào dữ liệu tăng theo thời gian thì phân trang server. Upload Excel đi qua `excelUploadBody` + middleware `excelFromStorage`.
- Danh mục lớn (mã hàng, vị trí, biển số) không nạp cả vào trình duyệt: ô chọn tìm trên server, giá trị đã chọn luôn có nhãn.
- Bảng không phân trang mà dài theo dữ liệu thì vẽ thân bảng qua `WindowedRows`.
- Ghi hàng loạt theo lô khoảng 500 dòng, không ghi tuần tự từng dòng (quá 60 giây của Vercel). Chuẩn đầy đủ: skill `upload-download-standard`.
- Sổ nhật ký lớn lên theo năm phải đăng ký hạn giữ ở `services/dataArchive.ts`. Chuỗi truy xuất lô (pallet, nhập, quét, đơn xuất, kiểm kê) không lưu trữ ra ngoài.

**Ghi dữ liệu và realtime** (skill `mutation-realtime`):
- Mọi INSERT có `id: randomUUID()` và `updated_at`. DB không có giá trị mặc định, thiếu là lỗi 23502.
- Bộ đếm, tồn, sức chứa dùng chung phải cập nhật nguyên tử: RPC có khoá dòng, hoặc ghi có điều kiện "giá trị vẫn như lúc đọc" kèm thử lại có giãn cách ngẫu nhiên. Luôn hình dung vài trăm người cùng thao tác.
- Cửa ghi chạm từ hai sổ trở lên phải nằm trong một giao dịch (RPC), hoặc trả lỗi để màn hình hỏi thử lại.
- Số liệu cập nhật realtime: `invalidateQueries` đủ khoá, thêm bảng vào `TABLE_QUERY_MAP`. Realtime chạy bằng broadcast từ trigger DB. Không tạo policy cho vai `authenticated` hay `anon`; hai vai này có 0 quyền trên bảng và gói QA 00 gác điều đó.
- Đổi schema: file `backend/migrations/YYYYMMDD_<mô tả>.sql` → áp staging → `npm run db:types` → cập nhật `SCHEMA_REVIEW.md`.

**Số lượng — đơn vị gốc (base unit):**
- Mọi lưu trữ, phép tính và trường số lượng qua API là số theo đơn vị gốc của mã hàng. Thùng chỉ là lớp hiển thị: "N thùng + M hộp".
- Mọi quy đổi đi qua `utils/qtyUnits.ts` (hai bản BE và FE phải ra cùng kết quả). Không tự chia, nhân hệ số ở chỗ khác.
- Mã có đơn vị thùng thì số gốc phải nguyên (`qtyIntegerError`). Đơn vị đếm (hộp, chai…) + thùng ⇒ entry unit thật; đơn vị đo (kg, lít…) + bao ⇒ bao chỉ là quy cách gợi ý ở `pack_unit` / `pack_size`. Đơn vị nào là đơn vị đo là cấu hình (Cài đặt WMS → Đơn vị tính), không liệt kê trong code. Tổng nhiều mã khác đơn vị cộng theo từng đơn vị (`qtyTotalsByUnit`). Chi tiết: `docs/modules/materials.md`.
- Sau khi sửa, kiểm số hiển thị trên màn thật.

**Helper tập trung** — sửa luật ở một chỗ, không viết lại rải rác:
- Biển số: `normalizePlate` (BE) và `normalizeLicensePlate` (FE), dạng `^[A-Z0-9]+$`, chuẩn hoá ở backend. Hai cột `WeighTicket.license_plate` và `erp_outbound_orders.license_plate` giữ nguyên văn nguồn ngoài.
- Tem QR pallet (hai định dạng `_` và `;` cùng tồn tại): `parseInboundQR` và `normalizeQR` (BE), `utils/qr.ts` (FE). Mọi điểm quét gọi `normalizeQR`. Chi tiết: `docs/rules/multi-tenant-qr.md`.
- %Date: `computePctDate` trong `shelfLife.ts`. Luật chặn theo date: `palletMeetsDateRule` / `dateRuleBelowError`, dùng ở mọi cửa chỉ đường và mọi cửa trừ tồn.
- Ngày giờ (múi giờ Việt Nam): đọc mốc từ DB qua `utcMs()`, so với ngày Việt Nam qua `vnDayOf()`, hiển thị qua `utils/formatters.ts`. "Hôm nay" là hàm, không phải hằng số. `InventoryEntry.import_date` là ngày hàng thật sự vào kho; thao tác nội bộ kế thừa ngày này.
- Đổi vị trí pallet: gọi `logPalletMoves`. Dòng xe của một kho: đọc qua `services/vehicleModelScope.ts`. Chuỗi tình trạng xe: `services/tripFlow.ts`.

**Backend:**
- Gọi `fail(res, error)` với cả đối tượng lỗi để lỗi Postgres do đầu vào thành 400/409/404, không thành 500. Sửa hoặc xoá theo id phải kiểm số dòng bị tác động.
- Route ghi mới có `validate({…})`. Router mới đi qua `catchAsyncErrors`. File BE mới dùng client `db` có kiểu.
- Đường đọc cắt phạm vi kho giống đường ghi. Route có hai id phải kiểm id con thuộc id cha.
- Việc nền ghi lỗi qua `recordBackgroundFailure` để phân biệt quá tải với hỏng thật.
- Không dùng `as any` trong code mới. Code cũ chỉ dọn khi đụng tới file đó.

**Đa đơn vị:** một codebase, mỗi đơn vị một DB và một bản triển khai. Khác biệt xử lý bằng cờ trong `SystemSetting` (khai ở `KNOWN_SETTINGS`), mặc định là hành vi cũ. Không viết `if (tenant === …)`.

## Giao diện

- **Nguồn sự thật duy nhất về UI/UX:** skill **`wms-ui-standard`** (`.claude/skills/wms-ui-standard/SKILL.md`). Skill `ui-ux-standard` ở cấp người dùng là chuẩn cho các app khác; ở WMS, `wms-ui-standard` thắng. Nạp trước khi tạo, sửa hoặc rà bất kỳ trang/form/component nào (luồng phần cứng quét mã xem thêm skill `qr-scan-flow`).
- **Tóm tắt cốt lõi (Hiến pháp UI v2):** 1 họ font `Inter` · Light Mode duy nhất · 1 CTA chính `bg-primary` (`blue-600`) · `StatusBadge` (`COMPLETED = blue`) · control form đồng cao `h-11 sm:h-9` · dùng component chung (`FormSheet`, `ActionCluster`, `FloatingActionBar`, `ResizableTable`, `ListPager`, `SummaryBand`, `TableEmptyRow`, `InfoTip`, `SingleSelect`, `FactGrid`, `CollapseSection`, `PinnedTabsBar`, `ConfirmDialog`).
- **Đối chiếu & kiểm chứng:** màn mới so cạnh màn chuẩn cùng loại (`Inbound.tsx` cho list, `ProductionBatchDetail.tsx` cho detail 70:30, `WMSSettings.tsx` cho cấu hình); kiểm điện thoại 360 px (không tràn, không đè) và máy tính ≥ 1280 (đồng nhất bố cục).
- **Trạng thái & phạm vi:** filter list lưu `useWmsFilterStore` (slice có Kho/Loại kho nối `sweepGlobalScope`), tab mới khai `PAGE_TABS` + `useMobileTabs`, lỗi API hiện băng đỏ inline và khoá nút khi đang gửi.

## Phân quyền

Chi tiết: skill `add-permission`, `docs/rules/rbac.md`.

- Quyền nằm trên chức danh (`JobTitle.module_permissions`). Superadmin là cột `Employee.is_superadmin`. Vai trò đọc theo cờ danh mục, không so tên tiếng Việt.
- Mỗi nút hoặc route ghi có quyền riêng, khai đủ bốn nơi: `MODULES` (FE), `ALL_PERMISSIONS` (BE), `can()` ở nút, `requirePerm` ở route. Xuất dữ liệu ra file cần quyền `export` riêng.
- **Module hoặc quyền mới phải kèm migration cấp cho các chức danh sẽ dùng.** Nếu không, chỉ superadmin thấy tính năng.
- Phạm vi dữ liệu: người dùng chỉ thấy và ghi được dữ liệu của kho và loại kho được giao. FE dùng `useScopedWarehouses` / `useScopedWhTypes`; BE dùng `utils/categoryScope.ts`. Một bản ghi mang nhiều loại kho thì "giao ít nhất một loại là thấy".
- Lối tắt tới trang khác kiểm quyền qua `useCanSeePath()`.
- Chỉ superadmin được sửa hồ sơ, đặt mật khẩu, xoá hoặc đổi kho của tài khoản superadmin (`blockIfTargetSuperadmin`), và người không phải superadmin không được cấp cho chức danh quyền vượt quyền của chính mình (`escalationError`). Lý do: một tài khoản quản lý thường không được tự leo lên quyền cao nhất. Chi tiết: `docs/rules/rbac.md`.

## Giao thoa giữa các module

Sửa module nào thì đọc `docs/modules/<key>.md` của nó và các file trong mục "Giao thoa với" của file đó. Các dòng chảy chính:

- **SAP → xe:** ZSD02/VL06O (`external_do_sap`) → Điều vận (`dispatch`) → Kế hoạch xuất (`external_khvc`) → chuyến Xuất kho (`outbound`) và lệnh vận chuyển (`tms_plan`) → khung giờ, cổng, cân → cước (`freight`). Xuất kho là kết quả dẫn xuất: muốn sửa thì sửa ở nguồn. Với kho dùng bàn ghép xe, bàn là cửa ghi duy nhất của Kế hoạch xuất. Luật ghép xe nằm trong một hàm `manualRuleBlocks`. "Đã xuất" chỉ tính theo chuyến hoàn thành trong app, không theo cờ SAP. Ngày giao trong ZSD02 không quyết định gì.
- **Tồn kho** là đích ghi của nhập, xuất, nhặt lẻ, kiểm kê, dồn/tách, slotting, fill: mọi cửa ghi theo đơn vị gốc và nguyên tử.
- **Hạ hàng xuống ô nhặt lẻ:** Fill ⇄ Việc cần làm ⇄ Nhặt lẻ. Phép trừ "đã có người lo" đếm cả hai nguồn.
- **Sản xuất (MES, `production`):** kho chế biến là kho phụ nội bộ; nguyên liệu → mẻ → bồn → Sổ đóng gói → pallet thành phẩm. Rút nguyên liệu vào mẻ và "xuất tiêu hao" là hai cửa trừ cùng một sổ (cùng luật QA, FEFO); máy rót và "Xác nhận rót" là hai cửa trừ cùng một bồn (`mes_tank_take`). Điều kiện của mẻ chỉ tính ở `mes_batch_gate`; kg ↔ lít chỉ đổi ở `mes_to_liters`. Chu kỳ, số mẻ, mã lô chỉ duy nhất trong một tháng SX, nên cửa tìm mẻ phải kèm `prod_period`. Luật đầy đủ (sổ bồn, quy trình bồn, mẻ dịch): `docs/modules/production.md`.
- **Hàng trả về:** phiếu nhập `source_type='RETURN'`; chi tiết ở `docs/modules/inbound.md`.
- **Khách hàng** nuôi %Date (kho), kho đích chuyển kho (`Customer.warehouse_id`) và luật dòng xe (điều vận). **Loại kho** quyết định phạm vi quyền và điều kiện bảo quản.
- Mẫu lỗi hay gặp nhất: hai cửa cùng ghi hoặc đọc một sổ mà khác luật (form ↔ upload ↔ API ↔ máy tự làm). Đổi luật ở một cửa thì rà mọi cửa của bảng đó.

## Bản đồ module

`node scripts/docs/check-modules.mjs` kiểm bảng này với `docs/modules/`. Actions của từng module: `ALL_PERMISSIONS` trong `backend/src/config/permissions.ts`; trang / menu: file module, hoặc bảng đủ cột ở `docs/rules/module-map.md`. Thêm module: thêm dòng ở đây, thêm file module, nối "Giao thoa với" hai phía.

| Module key | Nhãn (bảng quyền) | Chi tiết |
|---|---|---|
| `inventory` | Tồn kho | [docs/modules/inventory.md](docs/modules/inventory.md) |
| `inbound` | Nhập kho | [docs/modules/inbound.md](docs/modules/inbound.md) |
| `outbound` | Xuất kho | [docs/modules/outbound.md](docs/modules/outbound.md) |
| `scanlog` | Lịch sử quét | [docs/modules/scanlog.md](docs/modules/scanlog.md) |
| `traceability` | Truy xuất lô | [docs/modules/traceability.md](docs/modules/traceability.md) |
| `loosepicking` | Nhặt lẻ | [docs/modules/loosepicking.md](docs/modules/loosepicking.md) |
| `stocktake` | Kiểm kho | [docs/modules/stocktake.md](docs/modules/stocktake.md) |
| `locations` | Vị trí kho | [docs/modules/locations.md](docs/modules/locations.md) |
| `materials` | Mã hàng | [docs/modules/materials.md](docs/modules/materials.md) |
| `customers` | Khách hàng | [docs/modules/customers.md](docs/modules/customers.md) |
| `external_do_sap` | Dữ liệu bên ngoài → DO SAP | [docs/modules/external_do_sap.md](docs/modules/external_do_sap.md) |
| `pallet_print` | In tem pallet | [docs/modules/pallet_print.md](docs/modules/pallet_print.md) |
| `pallet_ops` | Dồn / Tách pallet | [docs/modules/pallet_ops.md](docs/modules/pallet_ops.md) |
| `wms_settings` | Cài đặt WMS | [docs/modules/wms_settings.md](docs/modules/wms_settings.md) |
| `employees` | Sơ đồ tổ chức (xem) | [docs/modules/employees.md](docs/modules/employees.md) |
| `user_admin` | Quản lý người dùng | [docs/modules/user_admin.md](docs/modules/user_admin.md) |
| `work_skill` | Vị trí & Skill | [docs/modules/work_skill.md](docs/modules/work_skill.md) |
| `schedule` | Lịch làm việc | [docs/modules/schedule.md](docs/modules/schedule.md) |
| `work_assignment` | Phân công lịch làm việc | [docs/modules/work_assignment.md](docs/modules/work_assignment.md) |
| `attendance` | Chấm công | [docs/modules/attendance.md](docs/modules/attendance.md) |
| `leave` | Nghỉ phép | [docs/modules/leave.md](docs/modules/leave.md) |
| `staff_kpi` | KPI nhân viên | [docs/modules/staff_kpi.md](docs/modules/staff_kpi.md) |
| `hr_rules` | Quy định & ôn đầu ca | [docs/modules/hr_rules.md](docs/modules/hr_rules.md) |
| `tms_plan` | Vận chuyển: Đặt lịch & Chuyển kho | [docs/modules/tms_plan.md](docs/modules/tms_plan.md) |
| `tms_vehicle_types` | TMS — Loại xe | [docs/modules/tms_vehicle_types.md](docs/modules/tms_vehicle_types.md) |
| `freight` | Cước vận chuyển | [docs/modules/freight.md](docs/modules/freight.md) |
| `dispatch` | Điều vận | [docs/modules/dispatch.md](docs/modules/dispatch.md) |
| `tms_slots` | TMS — Khung giờ | [docs/modules/tms_slots.md](docs/modules/tms_slots.md) |
| `suppliers` | Nhà cung cấp | [docs/modules/suppliers.md](docs/modules/suppliers.md) |
| `tms_companies` | Đơn vị vận tải | [docs/modules/tms_companies.md](docs/modules/tms_companies.md) |
| `tms_vehicles` | TMS — Xe | [docs/modules/tms_vehicles.md](docs/modules/tms_vehicles.md) |
| `gate_registration` | Đăng ký cổng | [docs/modules/gate_registration.md](docs/modules/gate_registration.md) |
| `weigh_station` | Phiếu cân (trạm cân) | [docs/modules/weigh_station.md](docs/modules/weigh_station.md) |
| `dashboard` | Dashboard (Tổng quan) | [docs/modules/dashboard.md](docs/modules/dashboard.md) |
| `warehouse_cost` | Chi phí kho | [docs/modules/warehouse_cost.md](docs/modules/warehouse_cost.md) |
| `control_tower` | Giám sát vận hành | [docs/modules/control_tower.md](docs/modules/control_tower.md) |
| `alerts` | Cảnh báo vận hành | [docs/modules/alerts.md](docs/modules/alerts.md) |
| `slotting` | Tối ưu vị trí (Slotting) | [docs/modules/slotting.md](docs/modules/slotting.md) |
| `warehouse_map` | Sơ đồ kho | [docs/modules/warehouse_map.md](docs/modules/warehouse_map.md) |
| `directed_work` | Việc cần làm | [docs/modules/directed_work.md](docs/modules/directed_work.md) |
| `fill` | Fill hàng (nhặt lẻ) | [docs/modules/fill.md](docs/modules/fill.md) |
| `forklift` | Xe nâng | [docs/modules/forklift.md](docs/modules/forklift.md) |
| `packing` | Sổ đóng gói | [docs/modules/packing.md](docs/modules/packing.md) |
| `automation` | Automation (kết quả máy dùng camera) | [docs/modules/automation.md](docs/modules/automation.md) |
| `inbound_plan` | Kế hoạch nhập chuyển kho | [docs/modules/inbound_plan.md](docs/modules/inbound_plan.md) |
| `external_khvc` | Dữ liệu bên ngoài → Kế hoạch xuất | [docs/modules/external_khvc.md](docs/modules/external_khvc.md) |
| `production` | Sản xuất (Mẻ chế biến · Bồn) | [docs/modules/production.md](docs/modules/production.md) |
| `help` | Hỗ trợ | [docs/modules/help.md](docs/modules/help.md) |

## Skill

Skill chứa chuẩn chi tiết của từng loại việc. Nạp skill khi việc khớp, thay vì làm theo trí nhớ. Một việc có thể cần nhiều skill.

| Việc | Skill |
|---|---|
| Việc lớn: module mới, đổi schema, yêu cầu còn mơ hồ | `brainstorm-plan` |
| Rà một module | `review-module` |
| Kiểm app, tìm lỗi | `check-app` |
| UI/UX: list, bảng, trang chi tiết, form, cài đặt, mobile | `wms-ui-standard` |
| Quét QR | `qr-scan-flow` |
| Upload, export | `upload-download-standard` |
| Nút hoặc route ghi | `add-permission` |
| INSERT/UPDATE, đổi schema | `mutation-realtime` |
| Trước khi báo xong | `verify-feature` |
| Lỗi chưa rõ nguyên nhân | `debug-systematic` |
| Route có id, bảng/RPC mới, đăng nhập, thư viện mới | `security-hardening` |

## Tech stack

- Frontend: React 18, TypeScript, Vite, Tailwind v3, shadcn/ui, React Router v6, TanStack Query. Quét mã bằng `BarcodeDetector`, dự phòng `zxing-wasm`.
- Backend: Node, Express, TypeScript, `@supabase/supabase-js` (service role), chạy serverless qua `api/index.ts`. Đăng nhập bằng JWT.
- Định dạng API: `{ "success": true, "data": {} }` hoặc `{ "success": false, "error": { "code": "…", "message": "…" } }`.
