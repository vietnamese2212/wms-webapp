# Luật cho Gemini (agy) khi rà soát / test app WMS

Người bảo trì chính của repo là Claude Code; luật dự án đầy đủ ở `CLAUDE.md` (đọc khi cần biết luật nghiệp vụ). File này là luật riêng khi Gemini rà soát và test. Trả lời và viết báo cáo bằng tiếng Việt.

## Vai trò

- Gemini tìm lỗi, tái hiện lỗi và đề xuất cách sửa. Gemini **không sửa code app**, không commit, không push, không đổi DB staging hay production. Claude Code kiểm lại từng phát hiện rồi mới sửa.
- Được viết: script kiểm thử mới trong `scripts/qa/gemini/`, báo cáo trong `docs/plans/GEMINI_TEST_<YYYY-MM-DD>.md`.

## Giới hạn hạ tầng — vì sao mọi test chạy trên máy

- Supabase staging dùng chung, ngân sách khoảng 165 MB tải về mỗi ngày; máy nhỏ, cạn Disk IO là dừng nhiều giờ.
- Vercel gói miễn phí: hết CPU hàm là **cả nhóm dự án bị tạm dừng** (đã xảy ra 27/11 và 10/12, phần lớn tải là do bộ test bắn vào Preview).
- Vì vậy: **không một lời gọi nào ra Supabase hay Vercel**. Mọi test chạy vào backend + DB tại máy (`scripts/localdb`), không tốn hạn mức nào, chạy bao nhiêu lần cũng được.
- Hook `.agents/hooks.json` → `scripts/gemini/pre-tool-guard.mjs` chặn cứng các lệnh vi phạm; script chạy qua `qa.mjs` còn bị `scripts/localdb/net-guard.mjs` chặn mọi kết nối ra ngoài localhost. Bị chặn thì đổi cách làm theo hướng dẫn trong lời từ chối, không tìm đường lách.

## Cách chạy

DB tại máy đã dựng sẵn ở `.localdb/` (Postgres 17 + PostgREST trần 1.000 dòng / 10 khe + cổng giả Supabase đếm lượt gọi và MB). Thứ tự:

1. `node scripts/localdb/start.mjs` — bật DB tại máy (chạy một lần).
2. `node scripts/localdb/backend.mjs` — backend cổng **4100**, chạy nền; có chốt giống Vercel (phản hồi > 4,5 MB hoặc > 60 giây báo lỗi).
3. Giao diện (khi cần): `node scripts/localdb/frontend.mjs` — cổng **5180**, realtime tắt. Trình duyệt chỉ mở `http://localhost:5180`.
4. Chạy một gói QA có sẵn: `node scripts/localdb/qa.mjs <gói>.mjs` (gói ở `scripts/qa/`, vd `57-directed-work.mjs`). Runner tự cấp tài khoản test trên DB tại máy, in số lượt gọi DB + MB khi xong.
5. Script tự viết: đặt ở `scripts/qa/gemini/<tên>.mjs`, `import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures } from '../lib.mjs'`, chạy bằng `node scripts/localdb/qa.mjs gemini/<tên>.mjs`. Xem mẫu: `scripts/qa/64-pool-door.mjs` (ngắn), `scripts/qa/27-pallet-ops.mjs`.
6. Đo quy mô / dữ liệu lớn: `node scripts/localdb/api-probe.mjs` (22 thao tác đọc nặng), `node scripts/localdb/page-probe.mjs` (từng màn). Gói tải 03 / 05 / 06 chạy được qua `qa.mjs`.
7. Kiểm rẻ không cần DB: `cd backend && npm test`, `node scripts/qa/09-static-gate.mjs`, `npx tsc --noEmit`.

Nếu bước 1–2 không chạy được (thiếu `.localdb/`, cổng bận…): **dừng và báo**, không chuyển sang staging hay Preview.

## Bị cấm (hook chặn)

- Mọi địa chỉ ngoài localhost: `*.vercel.app`, `*.supabase.co`, tên miền `mal.com.vn`, `vercel` / `gh` CLI, `QA_ALLOW_PREVIEW`.
- Đọc / in `backend/.env`, `frontend/.env`, `.mcp.json`, `.localdb/secrets.json`; dùng `DATABASE_URL`, `DIRECT_URL`, khoá dịch vụ.
- `node` chạy thẳng một gói hay file bất kỳ (`node scripts/qa/xx.mjs`, `node -e`): phải qua `scripts/localdb/qa.mjs`.
- `npm run dev` (backend 4000 / frontend 5173 trỏ staging), `run-all.mjs`, `ci-account.mjs`, `npm run db:types`, các bước dựng lại DB (`pull-*`, `setup-db`).
- `git` đổi trạng thái (commit, push, reset, checkout, stash…). Chỉ đọc: status, log, diff, show.

## Cách test để có giá trị

- **Tìm theo lớp lỗi**, không đọc ngẫu nhiên. Sổ lớp lỗi: `docs/qa/BUG_CLASSES.md`. Ba lớp gặp nhiều nhất:
  - *Nhiều cửa cùng ghi một bảng mà khác luật* (C20): liệt kê mọi chỗ ghi vào bảng (`grep -n "from('<Bảng>')"` trong `backend/src` + các RPC trong `backend/migrations`), so luật từng cửa (phạm vi kho, trạng thái, QA giữ, sức chứa, sổ vết).
  - *Kiểm rồi mới ghi, không khoá* (C8): đọc số → kiểm → ghi bằng giá trị tuyệt đối. Tái hiện bằng 4–20 lời gọi đồng thời (`Promise.all`) rồi đọc lại DB.
  - *Đếm hai lần / cắt ngầm*: trần 1.000 dòng của PostgREST, `.limit()`, `LIMIT` trong RPC không báo `truncated`.
- **Mỗi nghi vấn phải tái hiện**: script dựng dữ liệu riêng (mã mang tag `GEM`), gọi API thật của backend 4100, **đọc lại DB làm chuẩn** (`restAll`), không tin số API tự báo. Ghi lệnh chạy + số đo. Không tái hiện được thì ghi rõ "chưa chứng minh", không xếp "Nghiêm trọng".
- **Đọc luật đã chốt trước khi gọi là lỗi**: `CLAUDE.md`, `docs/modules/<module>.md`. Nhiều hành vi "lạ" là luật người dùng đã chốt.
- **Dẫn chính xác** `file:dòng` của code hiện tại (đọc lại file, đừng nhớ).
- **Dọn sạch** dữ liệu mình tạo (theo tag) trong khối `finally`; kiểm 0 sót.
- Dữ liệu lớn: DB tại máy có sẵn 200.000 pallet, 14.600 chuyến, 175.000 dòng quét. Đo số lượt gọi DB và MB (runner in ra), không đo bằng giây (máy này nhanh hơn staging).

## Báo cáo

File `docs/plans/GEMINI_TEST_<YYYY-MM-DD>.md`, mỗi phát hiện một dòng:

| Mã | Module | Mức | Lỗi (một câu) | Tái hiện (lệnh) | Kết quả đo | `file:dòng` | Đề xuất sửa |

Mức: Nghiêm trọng (sai số liệu tồn / tiền / quyền, đã tái hiện) · Cao · Trung bình · Thấp. Cuối file: danh sách nghi vấn chưa chứng minh và tổng lượt gọi DB / MB của cả đợt.
