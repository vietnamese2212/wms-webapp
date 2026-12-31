# Bàn giao: thử camera Sentech trên laptop

Dành cho phiên Claude mở trên máy đang cắm camera (máy đó không có trí nhớ và `.env` của máy bàn). Đọc kèm mục "Camera Sentech USB3 Vision" trong `.claude/skills/qr-scan-flow/SKILL.md`.

## Mục tiêu của người dùng
- Điểm đau: nhân viên đem hàng đi mà không chuyển vị trí. Cần camera trên xe nâng.
- Ứng dụng thứ hai: camera ở cửa xuất hàng, biết tem nào được đưa ra ngoài.
- Yêu cầu: thấy khoảng nửa pallet, tầm 1,5–2 m, pallet chạy 5–10 km/h, có cả kho mát và kho thường.
- 31/12 người dùng cho phép camera xe nâng ghi vào tồn: tab **Ghi vị trí** ở `/wms/multi-scan`, luật ở `docs/plans/FORK_STATION_PLAN.md`. Các tab khác vẫn chỉ xem.

## Đã có
- Camera STC-MBS500U3V, ống 8 mm, khẩu độ f/2.8, vòng nét đã chỉnh cho khoảng 1,2–2,4 m.
- Máy bàn (Ryzen 7 7800X3D): giải 14–22 hình/giây, tem giấy thật đọc được tới khoảng 6 km/h (ước tính).
- App bản trên mạng gọi được cầu nối ở `localhost:8363` sau khi Chrome cho quyền mạng cục bộ (kiểm 25/12).

- 29/12 laptop (i7-1355U): SDK + driver đã cài, cầu nối lấy được hình. Hình trên màn Quét loạt nhẹ đi (cỡ nửa) vì bản cũ chỉ 2 hình/giây. Camera thật: hình nhẹ 12–14 hình/giây, giải 12,6 lần/giây với 6 luồng (mặc định mới); xin hình nhẹ không làm chậm giải mã (7,1 so với 7,4 khi còn 4 luồng). Hình nét, tại văn phòng khuếch đại chạm trần 10,9.

## Chưa kiểm
- Tem thật trên laptop, từ đứng yên tới 10 km/h.

## Chạy trên laptop
1. Cài Sentech SDK (x64) v2 kèm driver USB3 Vision, khởi động lại, cắm camera vào cổng USB 3.0.
2. Dựng máy theo `docs/rules/two-machines.md` (cầu nối cần thư viện của `frontend`).
3. `node scripts/sentech/bridge.mjs` ở thư mục gốc. Nếu gói `noi-sentech.cmd` đang mở thì đóng trước (cùng cổng 8363).
4. Người dùng mở app bản trên mạng → Quét loạt (test) → Sentech → Cho phép.

## Cách xem kết quả
- `GET http://localhost:8363/state`: trạng thái, số hình đã giải (`shots`), số lần đọc (`codeSeq`), phơi, khuếch đại. Đọc hai lần cách nhau vài giây để ra số lần/giây.
- `GET /codes?after=<seq>`: mã đọc được kèm giờ và 4 góc. `GET /frame?after=0`: một hình BMP để tự xem nét, sáng.
- `NO_DEVICE`: kiểm dây, cổng USB, StViewer đang mở. Số luồng giải: biến `SENTECH_WORKERS`.

## Sửa ở đâu
- Đọc tem, sáng, tốc độ: `scripts/sentech/`. Sửa xong chạy lại cầu nối là có tác dụng ngay, không cần đẩy lên mạng.
- Màn hình, khung đỏ, tiếng tít, mức phơi app gửi: `frontend/src/utils/cognexCam.ts`, `frontend/src/pages/wms/MultiScanTest.tsx`. Đẩy `dev` rồi chờ bản trên mạng dựng lại.
- Ảnh chụp thử có người hoặc phòng riêng thì xoá sau khi xem, không commit.
