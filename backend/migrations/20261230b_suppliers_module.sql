-- 30/12/2026 — Tách Nhà cung cấp và Đơn vị vận tải thành hai danh mục riêng trong menu Cấu hình (user).
-- KHÔNG đổi bảng: vẫn TransportCompany, phân biệt bằng cột type ('NCC' / 'ĐVVT'), vì mã của hai loại không được trùng nhau và mọi sổ
-- (nhập, tồn, lệnh vận chuyển, cước) đang trỏ khoá ngoại vào đây.
-- Quyền: `tms_companies` từ nay chỉ là Đơn vị vận tải; `suppliers` là Nhà cung cấp. Ai đang có gì ở danh mục chung thì giữ đúng như vậy ở
-- cả hai, không ai mất quyền; quản trị tự bớt sau ở Chức danh. Chức danh đã có key `suppliers` thì không đè (áp lại vô hại).
-- PRODUCTION: áp TRƯỚC khi deploy code mới, nếu không mọi người mất quyền sửa NCC tới lúc áp.
BEGIN;
UPDATE public."JobTitle"
   SET module_permissions = jsonb_set(module_permissions, '{suppliers}', module_permissions->'tms_companies', true), updated_at = now()
 WHERE jsonb_typeof(module_permissions->'tms_companies') = 'array' AND module_permissions->'suppliers' IS NULL;
COMMIT;
