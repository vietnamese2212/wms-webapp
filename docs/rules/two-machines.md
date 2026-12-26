# Dev trên hai máy

Máy bàn là máy chính, laptop là máy phụ (thử camera, việc nhỏ khi đi xa). Hai bản sao riêng, gặp nhau ở nhánh `dev` trên GitHub, dùng chung DB staging và Vercel Preview.

## Dựng laptop (một lần)
1. Cài Git, Node 22 trở lên, Claude Code.
2. Trên máy bàn, đặt gói vào OneDrive công ty (thư mục không chia sẻ với ai): `node scripts/dev/laptop-bundle.mjs "$env:OneDriveCommercial\WAREHOUSE\CLAUDECODE"`. Gói có `.env` staging và trí nhớ của Claude, đã bỏ khoá production. Không gửi gói qua chat hay email.
3. Trên laptop:
   ```powershell
   git clone -b dev https://github.com/vietnamese2212/wms-webapp.git
   cd wms-webapp
   node scripts/dev/setup-machine.mjs --from "$env:OneDriveCommercial\WAREHOUSE\CLAUDECODE\WMS-laptop"
   ```
   Không có gói thì bỏ `--from`: vẫn sửa code, chạy test, đẩy lên `dev` được, chỉ không chạy được app tại chỗ.
4. Khai tên và email cho git nếu script nhắc. Xoá thư mục `WMS-laptop` khỏi OneDrive.

Đặt mã nguồn ở ổ máy, không đặt trong OneDrive: OneDrive đồng bộ từng file sẽ làm hỏng git và chậm máy. Chỉ gói `WMS-laptop` đi qua OneDrive.

## Nhịp làm việc
- **Mở phiên Claude:** máy tự lấy bản mới (`scripts/dev/sync-dev.mjs`, hook SessionStart). Chỉ tiến thẳng và chỉ khi không có file sửa dở; ca khác thì báo, không đụng code.
- **Phiên mở từ trước** không tự lấy: bảo Claude "lấy bản mới" (`git pull --rebase`).
- **Rời máy:** bảo Claude "cất việc" = commit, đẩy hết lên `dev`, ghi việc còn dở vào file kế hoạch trong `docs/plans/`. Chưa đẩy thì máy kia không thấy.

## Luật cho Claude
- Trước khi đẩy mà GitHub có bản mới: `git pull --rebase`, chạy lại test liên quan rồi đẩy. Không `--force`.
- Trùng dòng `// rebuild-token` trong `api/index.ts`: giữ một dòng, đặt giá trị mới.
- Migration: hai máy chung DB staging. Lấy bản mới trước khi viết migration; áp xong thì đẩy file ngay để máy kia không áp lại.
- Một việc lớn chỉ làm ở một máy. Hai máy cùng lúc thì chia theo module.
- Trí nhớ của Claude ở laptop là bản chép một lần, không chạy ngược về máy bàn. Ở laptop, quyết định của người dùng và việc còn dở ghi vào `docs/`, không ghi vào trí nhớ.
- Lên production, gói tải và DB tại máy (`.localdb`) chỉ làm ở máy bàn.
