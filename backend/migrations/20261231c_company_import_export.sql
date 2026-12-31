-- 31/12/2026 — Nhập / Xuất Excel ở danh mục Nhà cung cấp và Đơn vị vận tải (chuẩn bị số liệu cho kho chế biến).
-- Quyền mới `import` và `export` của `suppliers` / `tms_companies`. Cấp cho chức danh đang có CẢ thêm lẫn sửa ở đúng danh mục đó. Áp lại vô hại.
BEGIN;
DO $$
DECLARE m text; a text;
BEGIN
  FOREACH m IN ARRAY ARRAY['suppliers', 'tms_companies'] LOOP
    FOREACH a IN ARRAY ARRAY['import', 'export'] LOOP
      UPDATE public."JobTitle"
         SET module_permissions = jsonb_set(module_permissions, ARRAY[m], (module_permissions->m) || to_jsonb(a)), updated_at = now()
       WHERE jsonb_typeof(module_permissions->m) = 'array' AND module_permissions->m ?& ARRAY['create', 'edit'] AND NOT module_permissions->m ? a;
    END LOOP;
  END LOOP;
  -- Mã hàng: trước nay có `import` mà chưa có `export`
  UPDATE public."JobTitle"
     SET module_permissions = jsonb_set(module_permissions, '{materials}', (module_permissions->'materials') || '"export"'), updated_at = now()
   WHERE jsonb_typeof(module_permissions->'materials') = 'array' AND module_permissions->'materials' ? 'import' AND NOT module_permissions->'materials' ? 'export';
END $$;
COMMIT;
