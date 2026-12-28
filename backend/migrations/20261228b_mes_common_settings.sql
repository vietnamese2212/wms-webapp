-- CÀI ĐẶT MES HAI TẦNG: CHUNG → TỪNG KHO CHẾ BIẾN (28/12/2026)
-- User: "Chung trước, rồi mới tới kho sau chứ — nếu muốn theo từng kho thì filter mà setting"; "Tỷ lệ có thể từ 1 ra 1 hoặc nhiều mã".
-- Cùng cách làm với Dòng xe (Cài đặt TMS) và Mục tiêu KPI: bản Chung áp mọi kho, kho nào khác thì khai riêng TỪNG Ô, ô không khai đi theo Chung.
--
-- A. VẬN HÀNH (7 cột trên "Warehouse")
--    • Bản Chung nằm ở SystemSetting khóa 'mes_common'. Cột trên "Warehouse" vẫn là giá trị ĐANG ÁP, nên mọi hàm MES đọc như cũ.
--    • "Warehouse".mes_own_keys = các ô kho đó khai riêng. Trigger mes_wh_inherit giữ đúng: ô không khai riêng luôn bằng bản Chung.
--    • Ghi thẳng một giá trị khác vào cột mà không nói gì ⇒ hiểu là khai riêng (không cửa ghi nào bị âm thầm bỏ qua).
-- B. CẶP TỶ LỆ: warehouse_id trống = chung mọi kho chế biến. Thứ tự thắng THEO TỪNG MÃ ĐÍCH:
--      kho + riêng mã BTP → kho + mọi mã → chung + riêng mã BTP → chung + mọi mã.
--    Lưu / xóa theo NHÓM (một mã gốc ra nhiều mã đích) trong một giao dịch.
BEGIN;

-- ─── A. VẬN HÀNH ────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public."Warehouse" ADD COLUMN IF NOT EXISTS mes_own_keys text[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN public."Warehouse".mes_own_keys IS 'Ô Cài đặt MES mà kho chế biến này khai riêng; ô không có trong danh sách đi theo bản Chung (SystemSetting mes_common)';

-- Bản Chung, luôn đủ 7 ô (thiếu ô nào lấy mặc định gốc của ô đó)
CREATE OR REPLACE FUNCTION public.mes_common_settings() RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  SELECT jsonb_build_object('production_qa_gate', 'WARN', 'mes_flow_gate', false, 'mes_norm_mode', 'FULL', 'mes_closed_hide_hours', 12,
           'mes_block_reverse_closed', false, 'mes_dev_target_pct', NULL, 'mes_pass_target_pct', NULL)
         || COALESCE((SELECT value FROM "SystemSetting" WHERE key = 'mes_common'), '{}'::jsonb)
$f$;

CREATE OR REPLACE FUNCTION public.mes_wh_inherit() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE
  c jsonb; n jsonb; o jsonb; k text; own text[]; fill jsonb := '{}'; declared boolean := false;
BEGIN
  IF NEW.parent_warehouse_id IS NULL THEN RETURN NEW; END IF;          -- chỉ kho chế biến (kho phụ) theo Cài đặt MES
  -- kho vừa thành kho chế biến: chờ lượt lưu bản Chung đang chạy xong, nếu không kho mới giữ bản Chung cũ
  IF TG_OP = 'INSERT' OR OLD.parent_warehouse_id IS NULL THEN PERFORM pg_advisory_xact_lock_shared(hashtext('mes_common')); END IF;
  c := mes_common_settings(); n := to_jsonb(NEW); own := COALESCE(NEW.mes_own_keys, '{}');
  IF TG_OP = 'UPDATE' THEN
    o := to_jsonb(OLD);
    declared := NEW.mes_own_keys IS DISTINCT FROM OLD.mes_own_keys;    -- câu ghi đã nói rõ ô nào riêng
  ELSE
    o := '{"production_qa_gate":"WARN","mes_flow_gate":false,"mes_norm_mode":"FULL","mes_closed_hide_hours":12,"mes_block_reverse_closed":false,"mes_dev_target_pct":null,"mes_pass_target_pct":null}';
  END IF;
  FOR k IN SELECT jsonb_object_keys(o) INTERSECT SELECT jsonb_object_keys(c) LOOP
    CONTINUE WHEN k = ANY (own);
    IF NOT declared AND n->k IS DISTINCT FROM o->k THEN own := own || k;   -- ghi thẳng một giá trị khác = khai riêng
    ELSE fill := fill || jsonb_build_object(k, c->k); END IF;
  END LOOP;
  NEW := jsonb_populate_record(NEW, fill || jsonb_build_object('mes_own_keys', to_jsonb(own)));
  RETURN NEW;
END $f$;

-- Lưu Cài đặt MES. p_wh trống = bản Chung (mọi ô không khai riêng của mọi kho đổi theo, cùng giao dịch); có = khai riêng cho kho đó.
--   p_set = ô ⇒ giá trị · p_common = các ô trả về theo Chung (chỉ với kho)
CREATE OR REPLACE FUNCTION public.mes_settings_save(p_wh text, p_set jsonb, p_common text[], p_who text) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE v_keys text[]; v_bad text;
BEGIN
  p_set := COALESCE(p_set, '{}'); p_common := COALESCE(p_common, '{}');
  SELECT string_agg(k, ', ') INTO v_bad FROM (SELECT jsonb_object_keys(p_set) UNION SELECT unnest(p_common)) x(k) WHERE NOT mes_common_settings() ? k;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'MESERR:BAD_INPUT|Ô cài đặt lạ: %', v_bad; END IF;
  IF p_wh IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('mes_common'));
    INSERT INTO "SystemSetting" (key, value, updated_by, updated_at) VALUES ('mes_common', mes_common_settings() || p_set, p_who, now())
      ON CONFLICT (key) DO UPDATE SET value = mes_common_settings() || p_set, updated_by = p_who, updated_at = now();
    UPDATE "Warehouse" SET mes_own_keys = mes_own_keys, updated_at = now() WHERE parent_warehouse_id IS NOT NULL;   -- trigger điền lại
    RETURN mes_common_settings();
  END IF;
  SELECT COALESCE(array_agg(k), '{}') INTO v_keys FROM jsonb_object_keys(p_set) k;
  UPDATE "Warehouse" w SET
      production_qa_gate       = CASE WHEN p_set ? 'production_qa_gate'       THEN p_set->>'production_qa_gate' ELSE w.production_qa_gate END,
      mes_flow_gate            = CASE WHEN p_set ? 'mes_flow_gate'            THEN (p_set->>'mes_flow_gate')::boolean ELSE w.mes_flow_gate END,
      mes_norm_mode            = CASE WHEN p_set ? 'mes_norm_mode'            THEN p_set->>'mes_norm_mode' ELSE w.mes_norm_mode END,
      mes_closed_hide_hours    = CASE WHEN p_set ? 'mes_closed_hide_hours'    THEN (p_set->>'mes_closed_hide_hours')::integer ELSE w.mes_closed_hide_hours END,
      mes_block_reverse_closed = CASE WHEN p_set ? 'mes_block_reverse_closed' THEN (p_set->>'mes_block_reverse_closed')::boolean ELSE w.mes_block_reverse_closed END,
      mes_dev_target_pct       = CASE WHEN p_set ? 'mes_dev_target_pct'       THEN (p_set->>'mes_dev_target_pct')::numeric ELSE w.mes_dev_target_pct END,
      mes_pass_target_pct      = CASE WHEN p_set ? 'mes_pass_target_pct'      THEN (p_set->>'mes_pass_target_pct')::numeric ELSE w.mes_pass_target_pct END,
      mes_own_keys = ARRAY(SELECT k FROM (SELECT unnest(w.mes_own_keys) UNION SELECT unnest(v_keys)) u(k) WHERE NOT k = ANY (p_common) ORDER BY k),
      updated_by = p_who, updated_at = now()
   WHERE w.id = p_wh AND w.parent_warehouse_id IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy kho chế biến'; END IF;
  RETURN '{}';
END $f$;

-- Dữ liệu đang có: KHÔNG kho nào đổi cách chạy. Đúng một kho chế biến đang hoạt động ⇒ bản Chung lấy theo kho đó; nhiều kho (hoặc chưa có) ⇒
-- bản Chung là mặc định gốc. Ô nào của kho khác bản Chung thì ghi là khai riêng.
INSERT INTO "SystemSetting" (key, value, updated_by, updated_at)
SELECT 'mes_common', mes_common_settings() || COALESCE((
         SELECT jsonb_build_object('production_qa_gate', w.production_qa_gate, 'mes_flow_gate', w.mes_flow_gate, 'mes_norm_mode', w.mes_norm_mode, 'mes_closed_hide_hours', w.mes_closed_hide_hours,
                  'mes_block_reverse_closed', w.mes_block_reverse_closed, 'mes_dev_target_pct', w.mes_dev_target_pct, 'mes_pass_target_pct', w.mes_pass_target_pct)
           FROM "Warehouse" w WHERE w.parent_warehouse_id IS NOT NULL AND w.is_active
            AND (SELECT count(*) FROM "Warehouse" x WHERE x.parent_warehouse_id IS NOT NULL AND x.is_active) = 1), '{}'::jsonb),
       'migration', now()
ON CONFLICT (key) DO NOTHING;
UPDATE "Warehouse" w SET mes_own_keys = ARRAY(SELECT c.key FROM jsonb_each(mes_common_settings()) c WHERE to_jsonb(w)->c.key IS DISTINCT FROM c.value ORDER BY 1)
 WHERE w.parent_warehouse_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_mes_wh_inherit ON public."Warehouse";
CREATE TRIGGER trg_mes_wh_inherit BEFORE INSERT OR UPDATE OF parent_warehouse_id, mes_own_keys, production_qa_gate, mes_flow_gate, mes_norm_mode, mes_closed_hide_hours,
  mes_block_reverse_closed, mes_dev_target_pct, mes_pass_target_pct ON public."Warehouse" FOR EACH ROW EXECUTE FUNCTION public.mes_wh_inherit();

-- ─── B. CẶP TỶ LỆ ───────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.production_material_ratio ALTER COLUMN warehouse_id DROP NOT NULL;
COMMENT ON COLUMN public.production_material_ratio.warehouse_id IS 'Trống = chung mọi kho chế biến; có = khai riêng kho đó, thắng bản chung theo từng mã đích';

-- Mã nằm trong VÒNG (A ra B, B ra A…). p_wh có = xét đúng kho đó; trống = vừa đổi bản chung ⇒ xét bản chung và mọi kho có khai riêng.
CREATE OR REPLACE FUNCTION public.mes_ratio_loop(p_wh text) RETURNS text
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  WITH RECURSIVE whs AS (
    SELECT p_wh AS wh UNION SELECT warehouse_id FROM production_material_ratio WHERE p_wh IS NULL AND warehouse_id IS NOT NULL
  ), r AS (
    SELECT w.wh, x.btp_id, x.source_id, x.target_id, (CASE WHEN x.warehouse_id IS NULL THEN 0 ELSE 2 END) + (CASE WHEN x.btp_id IS NULL THEN 0 ELSE 1 END) AS lvl
      FROM whs w JOIN production_material_ratio x ON x.warehouse_id IS NULL OR x.warehouse_id = w.wh
  ), scopes AS (
    SELECT wh, NULL::text AS btp FROM whs UNION SELECT wh, btp_id FROM r WHERE btp_id IS NOT NULL
  ), ranked AS (
    SELECT s.wh, s.btp, r.source_id, r.target_id, rank() OVER (PARTITION BY s.wh, s.btp, r.target_id ORDER BY r.lvl DESC) AS rk
      FROM scopes s JOIN r ON r.wh IS NOT DISTINCT FROM s.wh AND (r.btp_id IS NULL OR r.btp_id = s.btp)
  ), eff AS (
    SELECT wh, btp, source_id, target_id FROM ranked WHERE rk = 1 AND source_id IS DISTINCT FROM btp   -- mã BTP của mẻ lấy lượng mẻ, không lấy từ dòng nào
  ), walk AS (
    SELECT wh, btp, source_id AS start_id, target_id AS cur FROM eff
    UNION
    SELECT w.wh, w.btp, w.start_id, e.target_id FROM walk w JOIN eff e ON e.wh IS NOT DISTINCT FROM w.wh AND e.btp IS NOT DISTINCT FROM w.btp AND e.source_id = w.cur
  )
  SELECT string_agg(DISTINCT m.material_code, ', ') FROM walk w JOIN "Material" m ON m.id = w.start_id WHERE w.start_id = w.cur
$f$;

DROP FUNCTION IF EXISTS public.mes_material_ratio_save(jsonb);
DROP FUNCTION IF EXISTS public.mes_material_ratio_delete(text, text);

-- Lưu MỘT NHÓM: một mã gốc ra nhiều mã đích. ids trống = nhóm mới; có = sửa đúng nhóm đang mở trên form (thiếu / thừa dòng so với DB ⇒ người
-- khác vừa sửa, trả lỗi). Một khóa cho cả bảng: bản chung và bản kho cùng góp vào một bộ tỷ lệ nên phải xét vòng cùng nhau.
CREATE OR REPLACE FUNCTION public.mes_material_ratio_group_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE
  v_wh text := nullif(p->>'warehouse_id', ''); v_btp text := nullif(p->>'btp_id', ''); v_src text := p->>'source_id';
  v_sq numeric := (p->>'source_qty')::numeric;
  v_ids text[] := ARRAY(SELECT jsonb_array_elements_text(COALESCE(nullif(p->'ids', 'null'), '[]')));
  v_tgts text[]; v_n int; v_loop text; m record; o record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('mes_ratio'));
  SELECT array_agg(t->>'target_id'), count(*) INTO v_tgts, v_n FROM jsonb_array_elements(COALESCE(p->'targets', '[]')) t;
  IF v_n = 0 THEN RAISE EXCEPTION 'MESERR:BAD_INPUT|Chưa có mã đích nào'; END IF;
  IF v_sq IS NULL OR v_sq <= 0 OR EXISTS (SELECT 1 FROM jsonb_array_elements(p->'targets') t WHERE COALESCE((t->>'target_qty')::numeric, 0) <= 0) THEN
    RAISE EXCEPTION 'MESERR:QTY|Số lượng trong cặp tỷ lệ phải lớn hơn 0'; END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(v_tgts) x) <> v_n THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Có mã đích khai hai lần'; END IF;
  IF v_src = ANY (v_tgts) THEN RAISE EXCEPTION 'MESERR:SELF|Mã gốc và mã đích phải khác nhau'; END IF;
  IF v_btp = ANY (v_tgts) THEN RAISE EXCEPTION 'MESERR:SELF|Mã đích trùng mã bán thành phẩm của mẻ — mẻ không cấp chính nó'; END IF;
  IF (SELECT count(*) FROM "Material" WHERE id = ANY (v_tgts || v_src)) <> v_n + 1 THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Có mã hàng không còn trong danh mục'; END IF;
  IF v_btp IS NOT NULL THEN
    SELECT material_code, is_semi_finished INTO m FROM "Material" WHERE id = v_btp;
    IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mã bán thành phẩm'; END IF;
    IF m.is_semi_finished IS NOT TRUE THEN RAISE EXCEPTION 'MESERR:KIND|Mã % không phải bán thành phẩm — "Riêng một mã" chỉ khai cho mã bán thành phẩm', m.material_code; END IF;
  END IF;
  IF cardinality(v_ids) > 0 THEN
    SELECT btp_id, source_id INTO o FROM production_material_ratio WHERE id = v_ids[1] AND warehouse_id IS NOT DISTINCT FROM v_wh;
    IF NOT FOUND OR (SELECT count(*) FROM production_material_ratio WHERE id = ANY (v_ids)) <> cardinality(v_ids)
       OR EXISTS (SELECT 1 FROM production_material_ratio r WHERE r.warehouse_id IS NOT DISTINCT FROM v_wh AND (r.id = ANY (v_ids)) <> (r.btp_id IS NOT DISTINCT FROM o.btp_id AND r.source_id = o.source_id)) THEN
      RAISE EXCEPTION 'MESERR:CHANGED|Cặp tỷ lệ này vừa được người khác sửa hoặc xóa — đóng form, mở lại rồi sửa'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM production_material_ratio WHERE warehouse_id IS NOT DISTINCT FROM v_wh AND btp_id IS NOT DISTINCT FROM v_btp AND source_id = v_src AND NOT id = ANY (v_ids)) THEN
    RAISE EXCEPTION 'MESERR:DUPLICATE|Mã gốc này đã khai rồi — sửa dòng đang có để thêm mã đích'; END IF;

  DELETE FROM production_material_ratio WHERE id = ANY (v_ids) AND NOT target_id = ANY (v_tgts);
  UPDATE production_material_ratio r SET btp_id = v_btp, source_id = v_src, source_qty = v_sq, target_qty = (t->>'target_qty')::numeric, updated_by_name = p->>'actor_name', updated_at = now()
    FROM jsonb_array_elements(p->'targets') t WHERE r.id = ANY (v_ids) AND r.target_id = t->>'target_id';
  INSERT INTO production_material_ratio (id, warehouse_id, btp_id, source_id, target_id, source_qty, target_qty, updated_by_name, created_at, updated_at)
  SELECT gen_random_uuid()::text, v_wh, v_btp, v_src, t->>'target_id', v_sq, (t->>'target_qty')::numeric, p->>'actor_name', now(), now()
    FROM jsonb_array_elements(p->'targets') t
   WHERE NOT EXISTS (SELECT 1 FROM production_material_ratio r WHERE r.id = ANY (v_ids) AND r.target_id = t->>'target_id');
  IF (SELECT count(*) FROM production_material_ratio WHERE warehouse_id IS NOT DISTINCT FROM v_wh) > 500 THEN RAISE EXCEPTION 'MESERR:BAD_INPUT|Mỗi bản (chung hoặc một kho) khai tối đa 500 mã đích'; END IF;
  v_loop := mes_ratio_loop(v_wh);
  IF v_loop IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MISMATCH|Các cặp tỷ lệ tạo thành vòng (%): mã này tính ra mã kia rồi tính ngược lại. Tỷ lệ chỉ tính một chiều', v_loop; END IF;
  RETURN jsonb_build_object('count', v_n, 'ids', (SELECT jsonb_agg(id ORDER BY created_at, id) FROM production_material_ratio
    WHERE warehouse_id IS NOT DISTINCT FROM v_wh AND btp_id IS NOT DISTINCT FROM v_btp AND source_id = v_src));
END $f$;

-- Xóa cả nhóm mà dòng p_id thuộc về (mã gốc đó và mọi mã đích của nó). Bỏ dòng thắng làm dòng cấp dưới của mã đích áp trở lại ⇒ cũng xét vòng.
CREATE OR REPLACE FUNCTION public.mes_material_ratio_group_delete(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE v_wh text := nullif(p->>'warehouse_id', ''); v_loop text; v_n int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('mes_ratio'));
  DELETE FROM production_material_ratio r USING production_material_ratio o
   WHERE o.id = p->>'id' AND o.warehouse_id IS NOT DISTINCT FROM v_wh
     AND r.warehouse_id IS NOT DISTINCT FROM v_wh AND r.btp_id IS NOT DISTINCT FROM o.btp_id AND r.source_id = o.source_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Cặp tỷ lệ này đã được xóa'; END IF;
  v_loop := mes_ratio_loop(v_wh);
  IF v_loop IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MISMATCH|Xóa dòng riêng này thì tỷ lệ chung áp trở lại và tạo thành vòng (%) — sửa dòng chung trước', v_loop; END IF;
  RETURN jsonb_build_object('count', v_n);
END $f$;

REVOKE ALL ON FUNCTION public.mes_common_settings(), public.mes_wh_inherit(), public.mes_settings_save(text, jsonb, text[], text), public.mes_ratio_loop(text),
  public.mes_material_ratio_group_save(jsonb), public.mes_material_ratio_group_delete(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_common_settings(), public.mes_wh_inherit(), public.mes_settings_save(text, jsonb, text[], text), public.mes_ratio_loop(text),
  public.mes_material_ratio_group_save(jsonb), public.mes_material_ratio_group_delete(jsonb) TO service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
