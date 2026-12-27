-- 27/12/2026 (d) — Nối tem của lô Nhập upload với tồn: chạy MỘT lần cho cả câu ghi, không từng dòng.
-- Bản 20261227a là trigger FOR EACH ROW: nhập kho cả lô N pallet trong một câu INSERT ⇒ N câu UPDATE + N tín hiệu realtime (lớp C79;
-- gói QA 00 mục 14d đỏ). Luật nối giữ nguyên: cùng mã tem (không phân hoa thường) · cùng kho với lô · tem chưa nối.
BEGIN;
DROP TRIGGER IF EXISTS trg_inbound_upload_link ON public."InventoryEntry";
CREATE OR REPLACE FUNCTION public.inbound_upload_link_entry() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_ids text[]; v_entries text[];
BEGIN
  -- tìm TRƯỚC rồi mới UPDATE: UPDATE 0 dòng vẫn phát tín hiệu realtime của bảng ⇒ mọi lượt nhập của cả app sẽ phát tín hiệu thừa
  SELECT array_agg(p.id), array_agg(n.id) INTO v_ids, v_entries
    FROM ins n
    JOIN inbound_upload_pallets p ON upper(p.qr_code) = upper(n.pallet_code) AND p.entry_id IS NULL
    JOIN inbound_upload_batches b ON b.id = p.batch_id AND b.warehouse_id = n.warehouse_id
   WHERE n.pallet_code IS NOT NULL;
  IF v_ids IS NOT NULL THEN
    UPDATE inbound_upload_pallets p
       SET entry_id = x.entry_id, received_at = now(), cancelled_at = NULL, cancelled_by = NULL, updated_at = now()
      FROM unnest(v_ids, v_entries) AS x(id, entry_id)
     WHERE p.id = x.id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_inbound_upload_link AFTER INSERT ON public."InventoryEntry"
  REFERENCING NEW TABLE AS ins FOR EACH STATEMENT EXECUTE FUNCTION public.inbound_upload_link_entry();
COMMIT;
