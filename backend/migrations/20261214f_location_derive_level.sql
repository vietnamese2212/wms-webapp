-- ST-17 (14/12, rà Gemini): Tầng (`level_no`) và cờ Kệ (`is_rack`) của ô chứa hàng chỉ được suy từ mã
-- MỘT LẦN lúc backfill 08/09 (20260908_warehouse_map.sql). Ô tạo sau đó qua form "Thêm vị trí", qua tải
-- Excel, hay đổi Tầng ở form Sửa đều giữ level_no = NULL và is_rack = false. Hệ quả: Việc cần làm không
-- bật "cần xe nâng hạ" cho ô kệ cao (needs_lower = level_no >= ngưỡng tầng của kho; NULL ⇒ false), việc
-- hạ xuống ô nhặt lẻ bỏ qua ô kệ (needs_lower = is_rack), Sơ đồ kho vẽ ô kệ thành ô sàn.
--
-- Sửa: trigger BEFORE INSERT / UPDATE OF shelf trên "Location" dùng ĐÚNG luật của backfill cũ — mọi cửa
-- ghi (form, Excel, đổi mã, gói QA ghi REST) cùng một luật, không phải vá từng controller.
--   shelf 'T3' / '3' / 'T03' → level 3, is_rack true    (kệ có tầng)
--   shelf ''                 → level 1, is_rack false   (ô sàn / ô đặt tên)
--   shelf chữ khác           → level NULL, is_rack false
-- INSERT có level_no khai sẵn thì giữ nguyên (người gọi đã biết). is_rack lúc INSERT = khai sẵn HOẶC suy
-- ra (cờ Kệ sửa tay ở Sơ đồ kho không bị đè). UPDATE chỉ suy lại khi shelf ĐỔI (đổi mã ô).
-- Backfill: chỉ các ô STORAGE đang level_no NULL mà mã suy được (staging 14/12: 6 ô).
BEGIN;

CREATE OR REPLACE FUNCTION public.location_derive_level()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_shelf text := coalesce(NEW.shelf, '');
  v_num   boolean := v_shelf ~ '^[Tt]?0*[0-9]{1,2}$';
  v_lvl   int;
BEGIN
  IF NEW.kind IS DISTINCT FROM 'STORAGE' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.shelf IS NOT DISTINCT FROM OLD.shelf THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND NEW.level_no IS NOT NULL THEN RETURN NEW; END IF;
  v_lvl := CASE
             WHEN v_shelf = '' THEN 1
             WHEN v_num THEN least(50, coalesce(nullif(regexp_replace(v_shelf, '^[Tt]?0*', ''), ''), '0')::int)
             ELSE NULL
           END;
  NEW.level_no := v_lvl;
  IF TG_OP = 'INSERT' THEN NEW.is_rack := coalesce(NEW.is_rack, false) OR v_num;
  ELSE NEW.is_rack := v_num; END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.location_derive_level() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_location_derive_level ON public."Location";
CREATE TRIGGER trg_location_derive_level
  BEFORE INSERT OR UPDATE OF shelf ON public."Location"
  FOR EACH ROW EXECUTE FUNCTION public.location_derive_level();

UPDATE public."Location"
   SET level_no = CASE
                    WHEN coalesce(shelf, '') = '' THEN 1
                    ELSE least(50, coalesce(nullif(regexp_replace(shelf, '^[Tt]?0*', ''), ''), '0')::int)
                  END,
       is_rack  = is_rack OR (coalesce(shelf, '') ~ '^[Tt]?0*[0-9]{1,2}$')
 WHERE kind = 'STORAGE' AND level_no IS NULL
   AND (coalesce(shelf, '') = '' OR shelf ~ '^[Tt]?0*[0-9]{1,2}$');

COMMIT;
NOTIFY pgrst, 'reload schema';
