# Script tái hiện lỗi của Gemini (test toàn app 14/12/2026)

Gemini viết các script này khi test từng nhóm module (brief: `docs/plans/gemini-test-2026-12-14/BRIEF.md`,
báo cáo: `docs/plans/gemini-test-2026-12-14/g<N>.md`).

**Đọc kết quả ngược với gói QA thường:** mỗi phép kiểm khẳng định *lỗi còn tái hiện*.
`PASS` nghĩa là lỗi vẫn còn; sau khi Claude sửa, các dòng "LỖI THẬT" phải thành `❌`.
Vì thế các script này KHÔNG nằm trong `run-all.mjs`. Lưới chống tái phát thật là test trong `backend/tests`
hoặc phép kiểm trong gói QA, ghi ở cột "Lưới" của `docs/qa/BUG_CLASSES.md`.

Chạy trên DB tại máy: `node scripts/localdb/qa.mjs gemini/<tên>.mjs` (backend tại máy cổng 4100 phải đang chạy).
Mỗi script tự tạo dữ liệu mang tag `GEM-…` và tự dọn.

**Ngoại lệ:** script nhóm 7 và nhóm 8 (`g7-*`, `g8-*`) Gemini viết theo kiểu khẳng định HÀNH VI ĐÚNG — đã nâng thành gói hồi quy
71–76 (bản trong `scripts/qa/` là bản chuẩn; bản ở đây giữ làm vết). Các nhóm còn lại đã có gói 66–70 viết lại theo chiều đúng.
