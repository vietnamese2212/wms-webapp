---
name: verify-feature
description: Chạy trước khi báo "đã xong" cho bất kỳ tính năng/sửa lỗi nào. Quy trình kiểm chứng chuẩn của dự án: compile (tsc + build) + `cd backend && npm test` (vitest — bất biến helper thuần + mirror BE⇄FE, từ 11/09) → soi DB thật bằng Postgres MCP → realtime 4 case (tạo/sửa/xóa/làm lại) → UI flow thật bằng Playwright → tải đồng thời vài trăm nhân sự khi tính năng ghi vào bộ đếm / tồn / sức chứa dùng chung (chạy trên DB tại máy) → báo cáo trung thực kèm bằng chứng. Chống thói tuyên bố xong khi chưa chạy thử.
---

# Verify Feature — kiểm chứng trước khi báo xong

Hiện thực hóa mục "Nghiệm thu trước khi báo xong" của CLAUDE.md. **Không claim "xong" nếu chưa qua các cổng dưới.** Báo cáo trung thực: pass/fail kèm bằng chứng; nếu skip bước nào, nói rõ skip.

## Cổng 1 — Compile + test đơn vị (luôn luôn)
- Sửa frontend: `cd frontend && npx tsc --noEmit && npm run build`.
- Sửa backend: `cd backend && npx tsc --noEmit`. Nếu sửa `backend/src` → **bump rebuild-token** trong `api/index.ts` (Vercel mới rebuild function).
- **`cd backend && npm test`** (11/09 — vitest, 3 giây, không cần DB): test bất biến helper thuần + **mirror BE⇄FE** (`backend/tests/mirror`). Sửa helper nào có bản mirror (qtyUnits · shelfLife · qrParser/qr · plate/formatters · locationScan · passwordPolicy · vnNumber · warehouseGrid · palletCalc · categoryScope · rotation) thì sửa CẢ HAI rồi test này phải xanh. Thêm helper mirror mới → thêm `backend/tests/mirror/<tên>.mirror.test.ts` (ratchet `mirror_helper_without_test` gác).
- `node scripts/qa/09-static-gate.mjs` — ratchet: route write mới phải có `validate({…})`, file BE mới dùng `db` có kiểu, tên bảng phải có trong kiểu sinh (`npm run db:types` sau migration).
- Không pass → CHƯA xong, sửa ngay, không báo cáo.

## Cổng 2 — DB là nguồn sự thật (mọi tính năng đụng số liệu)
Dùng **Postgres MCP** (`mcp__postgres__query`, read-only) query trực tiếp bảng liên quan:
- Row tạo/sửa đúng giá trị? Có `id` (UUID) + `updated_at` chưa (DB không default → thiếu = lỗi 23502)?
- Xóa → row mất / số liệu hoàn lại đúng?
- Business date theo giờ VN (`YYYY-MM-DD`)? Timestamp UTC?

## Cổng 3 — Realtime 4 case (bắt buộc nếu có mutation số liệu)
Kiểm đủ: **1) Bắt đầu làm** (tạo mới → số liệu cập nhật ngay) · **2) Sửa** (giá trị mới phản ánh) · **3) Xóa** (hoàn lại đúng) · **4) Làm lại** (tích lũy đúng, không stale cache).
Đọc code xác nhận: `onSettled/onSuccess` của mutation `invalidateQueries` đủ MỌI query key liên quan; `TABLE_QUERY_MAP` trong `realtimeEvents.ts` có query key mới ở bảng DB tương ứng; optimistic update có rollback khi lỗi.

## Cổng 4 — UI flow thật (Playwright MCP)
- **Chạy ở đâu**: tự bật BE + FE tại máy (dùng cổng khác nếu 4000 / 5173 đang bận vì phiên khác), trỏ DB **staging**: ghi được, dọn sau. Preview chỉ dùng cho vài request nghiệm thu cuối (`QA_ALLOW_PREVIEW=1`). Không test trên production.
- **Đăng nhập bằng vai thật**: tạo tài khoản tạm gắn đúng chức danh của người sẽ dùng tính năng (mẫu tạo tài khoản vai trong `scripts/qa/08-perm-coverage.mjs` / `41-idor-scope.mjs`), dọn sau khi xong. Tài khoản superadmin từ `scripts/qa/ci-account.mjs provision` chỉ để dựng dữ liệu — superadmin bỏ qua mọi kiểm quyền nên luôn thấy màn hình chạy tốt. Mật khẩu đọc trong tiến trình, không in, không hardcode vào repo; mật khẩu cũ trong `frontend/.env` không còn dùng được, đừng dò.
- **Dữ liệu test**: gắn nhãn nhận diện (TAG) để dọn sạch; không đụng dữ liệu không do mình tạo.
- Thao tác đúng luồng vừa code (nút action, dialog, scan…) → `browser_snapshot`/`browser_take_screenshot` xác nhận hiển thị đúng.
- **Test cả desktop và mobile** (không chỉ 1 cỡ) — dùng `browser_resize` rồi chụp từng cỡ:
  - **Desktop browser**: `1280×800` (kiểm bố cục đầy đủ, pane phải/cột, hover).
  - **Mobile**: `390×844` (iPhone) **và** `360×800` (Android nhỏ — mốc tràn màn) — kiểm FilterBar gom thành nút "Lọc", bottom nav, dialog/sheet không vỡ, KHÔNG tràn ngang.
  - (Có pane/tablet-specific) thêm `768×1024`.
  - Đọc lại ảnh từng cỡ để xác nhận, không chỉ chụp.
- Kiểm phân quyền: nút write có bị ẩn đúng khi thiếu `can(perms,…)` không.

## Cổng 5 — TẢI ĐỒNG THỜI: vài trăm nhân sự cùng thao tác
> **Khi nào cần (chốt 11/09 — cổng nặng bắt buộc cho MỌI thứ thì bị bỏ qua âm thầm, tệ hơn không có):** tính năng ghi vào **bộ đếm / tổng / tồn / sức chứa / khung giờ DÙNG CHUNG** (InventoryEntry.cartons_*, booked_count, dock_capacity, OutboundItem.cartons_scanned, FillTask, wms_tasks…), hoặc thêm đường ghi có thể chạy song song trên cùng bản ghi. Còn lại (CRUD danh mục, cấu hình, báo cáo đọc, UI) → **ghi rõ "⊘ Cổng 5: không đụng bộ đếm dùng chung"** và bỏ qua có chủ đích; gói race 02/17/27/46/56 trong bậc `full` vẫn gác các bộ đếm đã biết.
> Với các tính năng trên, đặt app vào tình huống vài trăm người cùng làm việc (app thật chạy cao điểm hàng trăm nhân sự xuất / nhập / booking đồng thời) và chứng minh hai điều người dùng sợ nhất không xảy ra:
> **(1) App treo / đá user ra đăng nhập.** **(2) Dữ liệu chạy sai khi nhiều người cùng làm.**

Chạy trên DB tại máy (`scripts/localdb/`, xem `docs/rules/qa-and-release.md`), không chạy trên staging. Cách mô phỏng:
1. **Gọi API THẬT** (login bằng tài khoản tạm như Cổng 4 → `fetch` endpoint thật), KHÔNG chỉ ghi DB trực tiếp — để test đúng logic controller dưới đua. (SETUP/CLEANUP thì ghi DB trực tiếp cho nhanh.)
2. **Dữ liệu giả BÁM SÁT DB thật**: kho / loại kho (warehouse_type) / mã hàng theo loại kho / cpp / vị trí theo category… kéo từ DB thật (Postgres MCP) rồi dùng. Đơn phải GIỐNG THẬT (vd đơn thành phẩm = TP + Thùng + POSM). Gắn NHÃN nhận diện (vd pallet_code/group_code chứa `SIMWMS`) để **DỌN SẠCH sau**. KHÔNG đụng dữ liệu thật (chọn mã/khoá chưa có dữ liệu thật, hoàn tác mọi ghi).
3. **Hai kịch bản**: **RẢI** (nhiều mã/bản ghi khác nhau — nhiều người làm nhiều việc khác nhau) + **TRANH CHẤP** (nhiều người cùng 1 pallet/slot/item — bộc lộ race). Và chạy **nhiều module ĐỒNG THỜI** (xuất + nhập + booking) như hệ thống thật.
4. **Quy mô**: tổng vài nghìn thao tác, nhưng **giới hạn ~25–30 request in-flight cùng lúc** (pool/concurrency) — mô phỏng vài trăm user steady-state (PostgREST tại máy có 10 khe như staging).
5. **Kiểm (1) không treo/văng**: mở Playwright, **REFRESH GIỮA lúc tải nặng nhất** → phải KHÔNG bị đá ra `/login`; console **0 lỗi `ERR_INSUFFICIENT_RESOURCES`** (bão refetch); số liệu tự cập nhật (realtime) không cần refresh.
6. **Kiểm (2) không sai dữ liệu** — bất biến trên DB thật sau tải: tồn **không âm**, **không xuất quá** (imported−remaining = Σ scan entry), bộ đếm cache khớp Σ thật (vd `cartons_scanned`), slot **không overbooking**, `booked_count` không lệch. Còn lệch = CÓ BUG, sửa rồi test lại tới khi 0 lệch.
7. **DỌN SẠCH** + xác nhận 0 sót, không đụng dữ liệu thật.

**Bài học cốt tử:** optimistic-CAS / retry-on-conflict **PHẢI có jitter+backoff** (không thì thundering herd → nửa số request 409 oan). Capacity/counter dùng chung → đếm sống dưới row-lock (RPC) hoặc optimistic-CAS có jitter. Xem [[concurrency-hardening]] + [[tms-slot-booking-atomic]].

## Cổng 5b — CHỐNG HỒI QUY (regression) — sau khi sửa
Bắt lỗi cái ĐANG chạy bị vỡ bởi thay đổi mới (khác Cổng 1-5 vốn kiểm cái vừa làm). Chạy lại **bộ regression chuẩn** của dự án: `node scripts/qa/run-all.mjs` (57 gói, tag `QA-SUITE` tự dọn — memory `qa-regression-suite`), nay 3 bậc (11/09):
- **Sửa nhỏ trên dev** → `--tier fast` (~5': static + unit/mirror + độ phủ + invariant + smoke + params-fuzz + perm) — bắt hồi quy do chính thay đổi này. Sửa module nào thì chạy thêm gói QA của module đó.
- **Đêm** → `qa-nightly` (bậc full theo lịch) đang TẮT để giữ hạn mức Supabase; `--tier full` chạy tay chỉ khi user cho phép (CLAUDE.md: hỏi trước).
- **Trước khi merge `dev`→`main`** → **`--tier full` phải xanh** (luật gốc ở CLAUDE.md). Đỏ = có hồi quy → sửa tới khi xanh, **KHÔNG merge** dù đã nghiệm thu Preview.
- (Tùy chọn, luồng ổn định) lưu response chuẩn làm **golden**, chạy lại sau sửa → diff bắt hồi quy tinh vi.
- Regression là CỔNG LẶP LẠI (chạy y hệt mỗi mốc), không phải audit khám phá — đừng lẫn với `check-app`.

## Cổng 6 — Báo cáo trung thực
Liệt kê từng cổng: ✅ pass (bằng chứng: số liệu DB / screenshot) hoặc ❌ fail (output lỗi) hoặc ⊘ skip (lý do). Test fail thì NÓI fail kèm output, không che. Xong + verified mới nói "xong" dứt khoát.

## Checklist nhanh
- [ ] tsc --noEmit + build pass (FE và/hoặc BE)
- [ ] (BE thay đổi) bump rebuild-token
- [ ] Postgres MCP: row đúng, id+updated_at đủ
- [ ] Realtime 4 case + invalidateQueries + TABLE_QUERY_MAP
- [ ] Playwright: luồng UI thật, chụp CẢ desktop (1280) VÀ mobile (390 + 360) + phân quyền
- [ ] Tải đồng thời vài trăm user (chỉ khi ghi vào bộ đếm / tồn / sức chứa dùng chung; còn lại ghi "⊘ Cổng 5"): API thật + dữ liệu bám DB + rải & tranh chấp + đa-module đồng thời → (1) refresh giữa tải KHÔNG văng + console sạch · (2) bất biến số liệu 0 lệch · dọn sạch
- [ ] **Regression**: `node scripts/qa/run-all.mjs` xanh (FULL trước merge `dev`→`main`; `invariant`+`smoke` sau sửa nhỏ)
- [ ] Báo cáo pass/fail/skip kèm bằng chứng
