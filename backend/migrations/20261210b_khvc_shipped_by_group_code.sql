-- 10/12/2026 (rà Gemini SAP-01): bốn hàm quyết định "DO đã XUẤT trong app" nối Kế hoạch xuất với chuyến qua `khvc_lines.gdo_id` —
-- cột này KHÔNG cửa nào ghi (staging 0/168 dòng; dispatchController đã ghi chú và tự tra theo Số xe từ 03/10). Hệ quả:
--   · ods_shipped_in_app / zsd02_cover_gone: DO đã xuất (chuyến HOÀN THÀNH, SAP chưa post) bị coi là chưa xuất ⇒ SAP xoá DO cũ tạo DO mới
--     thì DO cũ bị xoá mềm thay vì GIỮ, không sinh cạnh AFTER_POST / cờ KIN_SHIPPED ⇒ phần đã đi nhảy vào tab Điều (nguy cơ xuất lần hai).
--   · zsd02_coverage: không bao giờ loại đơn đã xuất ⇒ "Bao phủ" đòi ngày tạo SO từ đầu lịch sử.
--   · khvc_one_export_day (trigger): dòng của chuyến ĐÃ HUỶ vẫn giữ chỗ ngày ⇒ chặn oan đưa DO sang ngày khác.
-- Sửa: nối theo Số xe `g.group_code = k.group_code` (GroupDeliveryOrder.group_code là UNIQUE). Không đổi gì khác trong thân hàm.
-- Gói QA 59 trước đây tự điền gdo_id khi seed nên không bắt được — nay seed như dữ liệu thật (không gdo_id).

BEGIN;

CREATE OR REPLACE FUNCTION public.ods_shipped_in_app(p_ods text[]) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(DISTINCT k.do_no), '{}')
    FROM public.khvc_lines k JOIN public."GroupDeliveryOrder" g ON g.group_code = k.group_code
   WHERE k.do_no = ANY (p_ods) AND k.sync_status IS DISTINCT FROM 'OBSOLETE' AND g.status = 'COMPLETED'
$$;

CREATE OR REPLACE FUNCTION public.zsd02_cover_gone(p_plants text[], p_from date, p_to date, p_file_sos text[]) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  WITH cand AS (
    SELECT e.id, e.od_number, e.od_item, e.so_number
      FROM public.erp_outbound_orders e
     WHERE e.plant = ANY (p_plants) AND e.sync_status = 'ACTIVE' AND e.od_number IS NOT NULL
       AND e.so_created_at BETWEEN p_from AND p_to
       AND NOT (e.so_number = ANY (p_file_sos))
  ), shipped AS (
    SELECT DISTINCT k.do_no FROM public.khvc_lines k JOIN public."GroupDeliveryOrder" g ON g.group_code = k.group_code
     WHERE k.do_no IN (SELECT od_number FROM cand) AND k.sync_status IS DISTINCT FROM 'OBSOLETE' AND g.status = 'COMPLETED'
  )
  SELECT jsonb_build_object(
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'od_number', c.od_number, 'od_item', c.od_item, 'so_number', c.so_number))
                         FROM cand c WHERE c.od_number NOT IN (SELECT do_no FROM shipped)), '[]'::jsonb),
    'kept_shipped', (SELECT count(DISTINCT c.od_number) FROM cand c WHERE c.od_number IN (SELECT do_no FROM shipped))
  )
$$;

CREATE OR REPLACE FUNCTION public.zsd02_coverage(p_plant text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  WITH od AS (
    SELECT e.od_number, min(e.so_created_at) AS soc, min(e.so_number) AS so_number, min(e.od_created_at) AS odc,
           bool_or(e.mat_doc IS NOT NULL OR coalesce(e.qty_issued_base, 0) > 0) AS sap_posted
      FROM public.erp_outbound_orders e
     WHERE e.plant = p_plant AND e.sync_status = 'ACTIVE' AND e.od_number IS NOT NULL
       AND e.flow IN ('SALE', 'STO', 'INTERNAL', 'PALLET')
       AND NOT EXISTS (SELECT 1 FROM public.khvc_lines k JOIN public."GroupDeliveryOrder" g ON g.group_code = k.group_code
                        WHERE k.do_no = e.od_number AND k.sync_status IS DISTINCT FROM 'OBSOLETE' AND g.status = 'COMPLETED')
       AND NOT EXISTS (SELECT 1 FROM public.dispatch_od_outside x JOIN public."Warehouse" w ON w.id = x.warehouse_id
                        WHERE x.od_number = e.od_number AND w.sap_plant = p_plant)
     GROUP BY e.od_number)
  SELECT jsonb_build_object(
    'pending_ods', (SELECT count(*) FROM od),
    'no_so_date', (SELECT count(*) FROM od WHERE soc IS NULL),
    'no_so_date_ods', (SELECT coalesce(jsonb_agg(x.od_number ORDER BY x.od_number), '[]'::jsonb) FROM (SELECT od_number FROM od WHERE soc IS NULL ORDER BY od_number LIMIT 20) x),
    'by_so_created', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', x.soc, 'ods', x.n) ORDER BY x.soc), '[]'::jsonb)
                        FROM (SELECT soc, count(*) AS n FROM od WHERE soc IS NOT NULL GROUP BY soc) x),
    'oldest', (SELECT jsonb_agg(jsonb_build_object('od_number', x.od_number, 'so_number', x.so_number, 'so_created', x.soc) ORDER BY x.soc, x.od_number)
                 FROM (SELECT * FROM od WHERE soc IS NOT NULL ORDER BY soc, od_number LIMIT 5) x),
    'sap_posted_ods', (SELECT count(*) FROM od WHERE sap_posted),
    'no_created_date', (SELECT count(*) FROM od WHERE odc IS NULL),
    'by_od_created', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', x.odc, 'ods', x.n) ORDER BY x.odc), '[]'::jsonb)
                        FROM (SELECT odc, count(*) AS n FROM od WHERE odc IS NOT NULL GROUP BY odc) x),
    'sap_max_od_created', (SELECT max(od_created_at) FROM public.erp_outbound_orders WHERE plant = p_plant AND sync_status = 'ACTIVE')
  )
$$;

CREATE OR REPLACE FUNCTION public.khvc_one_export_day() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  fam text[];
  hit record;
BEGIN
  IF NEW.sync_status = 'OBSOLETE' OR NEW.export_date IS NULL OR NEW.do_no IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.do_no = OLD.do_no AND NEW.export_date IS NOT DISTINCT FROM OLD.export_date
     AND OLD.sync_status IS DISTINCT FROM 'OBSOLETE' THEN RETURN NEW; END IF;
  fam := public.od_family(NEW.do_no);
  SELECT k.do_no, k.group_code, k.export_date INTO hit
    FROM public.khvc_lines k
    LEFT JOIN public."GroupDeliveryOrder" g ON g.group_code = k.group_code
   WHERE k.do_no = ANY (fam)
     AND k.id <> NEW.id
     AND k.sync_status IS DISTINCT FROM 'OBSOLETE'
     AND k.export_date IS NOT NULL
     AND k.export_date <> NEW.export_date
     AND (g.id IS NULL OR g.status <> 'CANCELLED')
   ORDER BY k.export_date
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'OD_ALREADY_PLANNED: DO % đã ở Kế hoạch xuất ngày % (xe %)% — một đơn chỉ đi một ngày; gỡ bên kia trước (có nhật ký) rồi mới đưa vào ngày này',
      hit.do_no, to_char(hit.export_date, 'DD/MM/YYYY'), hit.group_code,
      CASE WHEN hit.do_no <> NEW.do_no THEN format(' — cùng họ với DO %s', NEW.do_no) ELSE '' END
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
