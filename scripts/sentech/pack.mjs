// Đóng gói cầu nối Sentech thành MỘT thư mục chép sang máy khác là chạy (kèm node.exe, không cần cài Node hay tải mã nguồn app).
// Máy đích vẫn phải cài Sentech SDK (driver USB3). Chạy: node scripts/sentech/pack.mjs <thư mục đặt gói>
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
if (!process.argv[2]) { console.error('Thiếu thư mục đặt gói: node scripts/sentech/pack.mjs <thư mục>'); process.exit(1) }
const out = path.join(path.resolve(process.argv[2]), 'Noi-camera-Sentech')
if (fs.existsSync(out)) { console.error(`Đã có ${out} — đổi chỗ khác hoặc xoá thư mục đó trước.`); process.exit(1) }

const Z = 'frontend/node_modules/zxing-wasm'
// Giữ nguyên đường dẫn tương đối của repo để bridge.mjs chạy y như ở đây, không có bản riêng cho gói.
for (const f of ['scripts/cognex/bridge-server.mjs', 'scripts/sentech/bridge.mjs', 'scripts/sentech/decode-worker.mjs', 'scripts/sentech/enhance.mjs',
  'scripts/sentech/wrap-station.mjs', 'scripts/sentech/wrap-logic.mjs', 'scripts/sentech/wrap-store.mjs', 'scripts/sentech/wrap-upload.mjs', 'scripts/sentech/fork-station.mjs', 'scripts/sentech/fork-logic.mjs', 'scripts/sentech/live-view.mjs', 'scripts/sentech/track.mjs', 'scripts/sentech/layers.mjs', 'scripts/sentech/jpeg.mjs', 'scripts/sentech/wrap-sample.mjs', 'scripts/sentech/sample-worker.mjs', 'scripts/sentech/SentechGrab.cs',
  `${Z}/package.json`, `${Z}/LICENSE`, `${Z}/dist/es`, `${Z}/dist/reader`]) {
  if (fs.existsSync(path.join(ROOT, f))) fs.cpSync(path.join(ROOT, f), path.join(out, f), { recursive: true })
  else if (!f.endsWith('LICENSE')) { console.error('Thiếu ' + f); process.exit(1) }
}
fs.copyFileSync(process.execPath, path.join(out, 'node.exe'))
fs.writeFileSync(path.join(out, 'noi-sentech.cmd'), ['@echo off', 'chcp 65001 >nul', 'title Cau noi Sentech', '"%~dp0node.exe" "%~dp0scripts\\sentech\\bridge.mjs"', 'pause', ''].join('\r\n'))
fs.writeFileSync(path.join(out, 'HUONG DAN.txt'), '\ufeff' + [
  'NỐI CAMERA SENTECH VỚI APP WMS', '',
  '1. Cài Sentech SDK cho Windows 64-bit (https://sentech.co.jp/en/software-download), chọn cài cả driver USB3 Vision. Khởi động lại máy.',
  '2. Cắm camera thẳng vào cổng USB 3.0 của máy, không qua bộ chia.',
  '3. Đóng phần mềm StViewer nếu đang mở. Bấm đúp file noi-sentech.cmd, để nguyên cửa sổ đen.',
  '4. Mở Chrome, vào app WMS, đăng nhập, vào màn "Quét loạt (test)", bấm nút Sentech.',
  '5. Chrome hỏi quyền truy cập thiết bị / mạng cục bộ thì bấm Cho phép.', '',
  'Tắt: đóng cửa sổ đen.', ''].join('\r\n'))
console.log(out)
