-- 16/12 (rà Mã hàng): trigger mã dịch khoá dòng mã BTP cha khi soát.
--
-- material_dich_guard (20261130) đọc mã cha (phải là Bán thành phẩm, không phải mã dịch) bằng SELECT thường. Hai việc cùng lúc
-- lọt qua nhau: người A gắn mã dịch vào mã cha P trong khi người B bỏ cờ Bán thành phẩm của P (nhánh kiểm "P còn mã dịch con"
-- của B chưa thấy dòng A chưa ghi xong) ⇒ cả hai cùng ghi, mã dịch treo dưới một mã không còn là BTP. Hai mã dịch đầu tiên gắn
-- cùng lúc vào một mã cha cũng cùng tự nhận "mặc định". Nay SELECT mã cha ... FOR UPDATE: lượt nào tới sau phải chờ lượt trước
-- xong rồi đọc bản mới. Phần còn lại giữ nguyên bản đang chạy.

BEGIN;
CREATE OR REPLACE FUNCTION public.material_dich_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE p record;
BEGIN
  IF NEW.dich_parent_id IS NOT NULL THEN
    IF NEW.dich_parent_id = NEW.id THEN RAISE EXCEPTION 'DICH_PARENT: Mã dịch không thể là mã con của chính nó'; END IF;
    SELECT id, material_code, is_semi_finished, dich_parent_id INTO p FROM "Material" WHERE id = NEW.dich_parent_id FOR UPDATE;
    IF NOT FOUND OR NOT coalesce(p.is_semi_finished, false) THEN RAISE EXCEPTION 'DICH_PARENT: Mã cha của mã dịch phải là mã bán thành phẩm'; END IF;
    IF p.dich_parent_id IS NOT NULL THEN RAISE EXCEPTION 'DICH_PARENT: Mã % là mã dịch — không làm mã cha của mã dịch khác được', p.material_code; END IF;
    IF EXISTS (SELECT 1 FROM "Material" c WHERE c.dich_parent_id = NEW.id) THEN
      RAISE EXCEPTION 'DICH_PARENT: Mã % đang có mã dịch con — không chuyển thành mã dịch được', NEW.material_code;
    END IF;
    IF NOT coalesce(NEW.is_semi_finished, false) THEN
      RAISE EXCEPTION 'DICH_KIND: Mã dịch % phải giữ cờ Bán thành phẩm (để khai định mức và vào bồn) — gỡ khỏi mã BTP cha trước khi bỏ cờ', NEW.material_code;
    END IF;
    NEW.dich_required := false;
    -- mã dịch ĐẦU TIÊN của một mã BTP tự là mặc định; đặt mặc định mới ⇒ mã đang mặc định nhường
    IF (TG_OP = 'INSERT' OR OLD.dich_parent_id IS DISTINCT FROM NEW.dich_parent_id)
       AND NOT EXISTS (SELECT 1 FROM "Material" s WHERE s.dich_parent_id = NEW.dich_parent_id AND s.id <> NEW.id AND s.dich_default) THEN
      NEW.dich_default := true;
    END IF;
    IF NEW.dich_default AND (TG_OP = 'INSERT' OR NOT OLD.dich_default OR OLD.dich_parent_id IS DISTINCT FROM NEW.dich_parent_id) THEN
      UPDATE "Material" SET dich_default = false, updated_at = now() WHERE dich_parent_id = NEW.dich_parent_id AND id <> NEW.id AND dich_default;
    END IF;
  ELSE
    NEW.dich_default := false;
    IF NOT coalesce(NEW.is_semi_finished, false) THEN
      NEW.dich_required := false;
      IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM "Material" c WHERE c.dich_parent_id = NEW.id) THEN
        RAISE EXCEPTION 'DICH_PARENT: Mã % đang có mã dịch con — gỡ các mã dịch trước khi bỏ cờ Bán thành phẩm', NEW.material_code;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $function$;

-- Hàm trigger — không mở cho vai đăng nhập / ẩn danh.
REVOKE ALL ON FUNCTION public.material_dich_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.material_dich_guard() TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
