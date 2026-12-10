-- 10/12/2026 — Rà Gemini SAP-04: sổ phiên bản dòng ZSD02 (erp_od_versions) ghi bản GIẢ mỗi lần cờ `in_khvc` lật.
-- `in_khvc` do trigger của khvc_lines tự giữ (đơn đang có dòng Kế hoạch xuất), không phải SAP sửa dòng. Trigger
-- chụp phiên bản lại so cả cột này ⇒ mỗi lần lập / huỷ Kế hoạch xuất ghi một "phiên bản" không đổi gì.
-- Đo staging 10/12: 778 / 1.042 cặp phiên bản liên tiếp chỉ khác `in_khvc`. Lịch sử DO đọc 200 bản mới nhất nên
-- bản thật bị đẩy ra ngoài. Sửa: bỏ `in_khvc` khỏi phép so (giữ nguyên trong old_row để tra cứu).
-- Không xoá các bản giả đã có (dữ liệu cũ; dataArchive dọn theo hạn giữ).
BEGIN;
CREATE OR REPLACE FUNCTION public.erp_od_version_capture_stmt()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO public.erp_od_versions (id, erp_id, od_number, od_item, so_number, changed_at, new_status, old_row, updated_at)
  SELECT gen_random_uuid(), o.id, o.od_number, o.od_item, o.so_number, now(), n.sync_status, to_jsonb(o) - 'raw', now()
    FROM oldtab o JOIN newtab n ON n.id = o.id
   WHERE (to_jsonb(o) - 'raw' - 'updated_at' - 'last_synced_at' - 'manual_edited_at' - 'created_at' - 'in_khvc')
         IS DISTINCT FROM (to_jsonb(n) - 'raw' - 'updated_at' - 'last_synced_at' - 'manual_edited_at' - 'created_at' - 'in_khvc');
  RETURN NULL;
END $function$;
COMMIT;
