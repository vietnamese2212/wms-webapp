-- MES 1/12 — THÁNG SẢN XUẤT của mẻ (user chốt 1/12: "mỗi tháng sẽ reset về chu kỳ cũ" · "tháng dương lịch ngày SX, nhưng có thể tự gõ —
-- thêm thông tin tháng năm SX để chọn" · "chấp nhận mã lô trùng giữa các tháng, không thêm tháng vào mã lô vì SAP là như thế" ·
-- số mẻ dịch GIỮ đếm riêng).
--   • production_batch.prod_period 'YYYY-MM': lấy sẵn theo tháng của ngày sản xuất, người mở mẻ chọn lại được.
--   • Chu kỳ · số mẻ · mã lô chỉ còn DUY NHẤT TRONG MỘT THÁNG SX (trước: duy nhất mãi mãi trong kho) ⇒ tháng sau dùng lại chu kỳ cũ,
--     số mẻ về 1, mã lô lặp lại được. Mã lô KHÔNG mang tháng.
--   • Số mẻ kế tiếp, kiểm trùng mã lô, cặp mẻ BTP ⇄ dịch "cùng chu kỳ + số mẻ", báo cáo theo chu kỳ, dữ liệu thô: đều tính trong tháng SX.
-- Thân các hàm = bản đang chạy + thay thế có đếm (sinh bằng scratchpad/period/gen.cjs từ pg_get_functiondef).
BEGIN;

ALTER TABLE public.production_batch ADD COLUMN IF NOT EXISTS prod_period text;
UPDATE public.production_batch SET prod_period = to_char(prod_date, 'YYYY-MM') WHERE prod_period IS NULL;

-- tháng SX hợp lệ: vắng ⇒ tháng của ngày sản xuất (vắng nữa ⇒ tháng hiện tại giờ VN)
CREATE OR REPLACE FUNCTION public.mes_period(p_period text, p_date date) RETURNS text
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $f$
DECLARE v text := nullif(btrim(coalesce(p_period, '')), '');
BEGIN
  IF v IS NULL THEN v := to_char(coalesce(p_date, mes_vn_today()), 'YYYY-MM'); END IF;
  IF v !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'MESERR:PERIOD|Tháng sản xuất không hợp lệ — chọn lại tháng / năm'; END IF;
  RETURN v;
END $f$;
REVOKE ALL ON FUNCTION public.mes_period(text, date) FROM PUBLIC, anon, authenticated;

-- cửa ghi nào quên tháng SX (script, hàm cũ) ⇒ lấy theo ngày sản xuất, không để dòng thiếu tháng
CREATE OR REPLACE FUNCTION public.production_batch_period_default() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
BEGIN
  IF NEW.prod_period IS NULL THEN NEW.prod_period := to_char(NEW.prod_date, 'YYYY-MM'); END IF;
  RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION public.production_batch_period_default() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_production_batch_period ON public.production_batch;
CREATE TRIGGER trg_production_batch_period BEFORE INSERT ON public.production_batch
  FOR EACH ROW EXECUTE FUNCTION public.production_batch_period_default();

ALTER TABLE public.production_batch ALTER COLUMN prod_period SET NOT NULL;
ALTER TABLE public.production_batch DROP CONSTRAINT IF EXISTS production_batch_prod_period_check;
ALTER TABLE public.production_batch ADD CONSTRAINT production_batch_prod_period_check CHECK (prod_period ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$');

-- DUY NHẤT TRONG THÁNG SX (mã lô kể cả mẻ đã huỷ — như cũ; chu kỳ + số mẻ + loại mẻ chỉ tính mẻ chưa huỷ)
ALTER TABLE public.production_batch DROP CONSTRAINT IF EXISTS production_batch_warehouse_id_batch_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS production_batch_period_code_uq ON public.production_batch (warehouse_id, prod_period, batch_code);
DROP INDEX IF EXISTS public.production_batch_cycle_no_uq;
CREATE UNIQUE INDEX production_batch_cycle_no_uq ON public.production_batch (warehouse_id, prod_period, cycle, batch_no, part)
  WHERE status <> 'CANCELLED' AND batch_no IS NOT NULL;
DROP INDEX IF EXISTS public.idx_prod_batch_wh_cycle;
CREATE INDEX idx_prod_batch_wh_cycle ON public.production_batch (warehouse_id, prod_period, cycle, created_at);
-- quét tem tại bồn tìm mẻ đang mở theo mã lô (mã lô nay lặp lại giữa các tháng)
CREATE INDEX IF NOT EXISTS idx_prod_batch_wh_code ON public.production_batch (warehouse_id, batch_code);

DROP FUNCTION IF EXISTS public.mes_next_batch_no(text, text, text);
DROP FUNCTION IF EXISTS public.mes_next_batch_no(text, text, text, text);
DROP FUNCTION IF EXISTS public.mes_cycle_report(text, text);

CREATE OR REPLACE FUNCTION public.mes_next_batch_no(p_wh text, p_cycle text, p_tank text, p_part text, p_period text)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE v_no integer; v_part text := coalesce(nullif(p_part, ''), 'BASE'); v_sfx text := CASE WHEN coalesce(nullif(p_part, ''), 'BASE') = 'DICH' THEN '-D' ELSE '' END;
  v_period text := mes_period(p_period, NULL);
BEGIN
  SELECT COALESCE(max(batch_no), 0) + 1 INTO v_no FROM production_batch
   WHERE warehouse_id = p_wh AND prod_period = v_period AND cycle = p_cycle AND part = v_part AND status <> 'CANCELLED';
  -- mã lô ghép ra trùng mẻ đã huỷ trên CÙNG bồn ⇒ nhảy số (mã lô là duy nhất trong kho + THÁNG SX, kể cả mẻ huỷ)
  IF p_tank IS NOT NULL AND coalesce(mes_plant_letter(p_wh), '') <> '' AND p_cycle ~ '^[A-Z0-9]{1,6}$' THEN
    WHILE v_no < 9999 AND EXISTS (SELECT 1 FROM production_batch WHERE warehouse_id = p_wh AND prod_period = v_period AND batch_code = mes_batch_code(p_wh, p_cycle, v_no, p_tank) || v_sfx) LOOP
      v_no := v_no + 1;
    END LOOP;
  END IF;
  RETURN LEAST(v_no, 9999);
END $function$;
REVOKE ALL ON FUNCTION public.mes_next_batch_no(text, text, text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.mes_batch_create(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_wh     text := p->>'warehouse_id';
  v_mat    text := p->>'material_id';
  v_cycle  text := upper(btrim(coalesce(p->>'cycle', '')));
  v_no     integer := nullif(p->>'batch_no', '')::integer;
  v_period text := mes_period(p->>'prod_period', nullif(p->>'prod_date', '')::date);   -- 1/12: tháng SX — chu kỳ / số mẻ / mã lô duy nhất trong tháng
  v_part   text := coalesce(nullif(p->>'part', ''), 'BASE');
  v_parent text := nullif(p->>'parent_batch_id', '');
  v_tanks  text[] := CASE WHEN jsonb_typeof(p->'tank_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p->'tank_ids'))
                          WHEN nullif(p->>'tank_id', '') IS NOT NULL THEN ARRAY[p->>'tank_id'] ELSE '{}'::text[] END;
  v_plan   numeric := nullif(p->>'planned_qty', '')::numeric;
  v_code   text;
  v_id     text := gen_random_uuid()::text;
  v_dup    text;
  v_ap     jsonb;
  v_nn     boolean;
  v_route  text := nullif(p->>'route_id', '');
  v_rname  text;
  v_graph  jsonb;
  v_child  jsonb := NULL;
  v_ratio  numeric;
  v_hold   integer;
  v_req    boolean := false;
  v_ndich  integer := 0;
  v_dmat   text;
  v_btp    text;
  v_other  text;
  m        record;
  pb       record;
BEGIN
  IF v_part NOT IN ('BASE', 'DICH') THEN RAISE EXCEPTION 'MESERR:KIND|Loại mẻ không hợp lệ'; END IF;
  SELECT id, material_code, base_unit, dich_parent_id, dich_required, liters_per_kg, tank_hold_hours INTO m FROM "Material" WHERE id = v_mat;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mã bán thành phẩm'; END IF;
  IF v_part = 'DICH' AND m.dich_parent_id IS NULL THEN RAISE EXCEPTION 'MESERR:KIND|Mã % không phải mã dịch — chọn "Mẻ BTP" cho mã này', m.material_code; END IF;
  IF v_part = 'BASE' AND m.dich_parent_id IS NOT NULL THEN RAISE EXCEPTION 'MESERR:KIND|Mã % là mã dịch — chọn "Mẻ dịch" khi mở mẻ', m.material_code; END IF;
  -- 27/11 KHÔNG ĐỊNH MỨC: chế độ của KHO lúc lập ⇒ chép vào mẻ (đổi công tắc về sau không đổi mẻ đã lập)
  SELECT coalesce(w.mes_no_norm, false) INTO v_nn FROM "Warehouse" w WHERE w.id = v_wh;
  v_nn := coalesce(v_nn, false);
  IF v_nn AND v_plan IS NULL THEN
    RAISE EXCEPTION 'MESERR:QTY|Nhập lượng % (theo phiếu chế biến)', CASE WHEN v_part = 'DICH' THEN 'mẻ dịch' ELSE 'mẻ' END;
  END IF;
  -- 30/11 quy đổi KG → lít + hạn lưu: lấy sẵn theo MÃ, người mở sửa được
  v_ratio := coalesce(nullif(p->>'liters_per_kg', '')::numeric, m.liters_per_kg);
  IF upper(coalesce(m.base_unit, '')) = 'L' THEN v_ratio := NULL; END IF;
  IF v_ratio IS NOT NULL AND (v_ratio <= 0 OR v_ratio > 100) THEN RAISE EXCEPTION 'MESERR:RATIO|Quy đổi 1 KG ra lít phải lớn hơn 0 và không quá 100'; END IF;
  PERFORM mes_to_liters(v_mat, v_ratio, 1);
  v_hold := coalesce(nullif(p->>'hold_hours', '')::integer, m.tank_hold_hours);
  IF v_hold IS NOT NULL AND (v_hold < 1 OR v_hold > 8760) THEN RAISE EXCEPTION 'MESERR:QTY|Hạn lưu từ 1 đến 8.760 giờ'; END IF;

  IF v_part = 'DICH' THEN
    v_btp := m.dich_parent_id;
    IF v_parent IS NOT NULL THEN
      -- mẻ dịch mở TỪ một mẻ BTP: đi theo bản quy trình mẻ BTP đã giữ
      SELECT * INTO pb FROM production_batch WHERE id = v_parent FOR UPDATE;
      IF NOT FOUND OR pb.part <> 'BASE' THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ BTP để gắn mẻ dịch'; END IF;
      IF pb.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:BATCH_CANCELLED|Mẻ BTP % đã huỷ — không gắn mẻ dịch vào được', pb.batch_code; END IF;
      IF pb.warehouse_id <> v_wh THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Mẻ BTP % thuộc kho khác', pb.batch_code; END IF;
      IF pb.material_id <> v_btp THEN RAISE EXCEPTION 'MESERR:DICH|Mã dịch % không thuộc mã BTP của mẻ %', m.material_code, pb.batch_code; END IF;
      -- 30/11 c (user chốt): một mẻ BTP gắn được NHIỀU mẻ dịch (bỏ chặn MES_HAS_DICH)
      v_route := pb.route_id; v_rname := pb.route_name; v_graph := pb.route_graph;
      -- không khai tháng SX ⇒ mẻ dịch đi theo tháng SX của mẻ BTP nó gắn vào
      IF nullif(btrim(coalesce(p->>'prod_period', '')), '') IS NULL THEN v_period := pb.prod_period; END IF;
      IF v_graph IS NOT NULL AND NOT mes_route_has_dich(v_graph) THEN
        RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình "%" của mẻ % không có nhánh Dịch — mở mẻ dịch riêng (không gắn mẻ này)', v_rname, pb.batch_code;
      END IF;
    ELSE
      -- mẻ dịch mở RIÊNG: theo quy trình có nhánh Dịch của mã BTP cha (mặc định trước)
      IF v_route IS NULL THEN
        SELECT mr.route_id INTO v_route FROM production_material_route mr JOIN production_route r ON r.id = mr.route_id
         WHERE mr.material_id = v_btp AND mes_route_has_dich(r.graph) ORDER BY mr.is_default DESC, mr.created_at LIMIT 1;
        IF v_route IS NULL AND EXISTS (SELECT 1 FROM production_material_route mr WHERE mr.material_id = v_btp) THEN
          RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Mã BTP của mã dịch % chưa có quy trình nào vẽ nhánh Dịch — thêm nhánh Dịch ở Cài đặt MES → Quy trình bồn', m.material_code;
        END IF;
      ELSIF NOT EXISTS (SELECT 1 FROM production_material_route mr WHERE mr.material_id = v_btp AND mr.route_id = v_route) THEN
        RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình đã chọn không thuộc mã BTP của mã dịch này';
      END IF;
      IF v_route IS NOT NULL THEN
        SELECT r.name, r.graph INTO v_rname, v_graph FROM production_route r WHERE r.id = v_route;
        IF v_graph IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy quy trình bồn'; END IF;
        IF NOT mes_route_has_dich(v_graph) THEN RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình "%" không có nhánh Dịch — chọn quy trình khác cho mẻ dịch', v_rname; END IF;
      END IF;
    END IF;
  ELSE
    IF v_route IS NULL THEN
      SELECT mr.route_id INTO v_route FROM production_material_route mr WHERE mr.material_id = v_mat ORDER BY mr.is_default DESC, mr.created_at LIMIT 1;
    ELSIF NOT EXISTS (SELECT 1 FROM production_material_route mr WHERE mr.material_id = v_mat AND mr.route_id = v_route) THEN
      RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình đã chọn không thuộc mã bán thành phẩm này';
    END IF;
    IF v_route IS NOT NULL THEN
      SELECT r.name, r.graph INTO v_rname, v_graph FROM production_route r WHERE r.id = v_route;
      IF v_graph IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy quy trình bồn'; END IF;
    END IF;
    SELECT count(*) INTO v_ndich FROM "Material" c WHERE c.dich_parent_id = v_mat AND c.is_active IS NOT FALSE;
    -- mã yêu cầu mẻ dịch ⇒ mẻ mang yêu cầu; `dich_required: false` = người có quyền QA tắt (controller kiểm quyền)
    v_req := coalesce(m.dich_required, false) AND v_ndich > 0 AND coalesce((p->>'dich_required')::boolean, true);
  END IF;
  PERFORM 1 FROM production_tank WHERE id = ANY(v_tanks) ORDER BY id FOR UPDATE;
  PERFORM mes_batch_tanks_check(v_tanks, v_wh, v_mat, mes_to_liters(v_mat, v_ratio, v_plan), NULL, v_graph, v_part, v_rname);
  IF v_no IS NULL THEN v_no := mes_next_batch_no(v_wh, v_cycle, v_tanks[1], v_part, v_period); END IF;
  -- 29/11 user chọn: mẻ nhiều bồn ⇒ mã bồn trộn ĐẦU TIÊN; 30/11: mẻ dịch có số mẻ riêng, mã lô thêm "-D"
  v_code := mes_batch_code(v_wh, v_cycle, v_no, v_tanks[1]) || CASE WHEN v_part = 'DICH' THEN '-D' ELSE '' END;
  SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = v_wh AND prod_period = v_period AND batch_code = v_code;
  IF v_dup = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:CODE_USED|Mã lô % đã dùng cho một mẻ đã huỷ — chọn số mẻ khác', v_code; END IF;
  INSERT INTO production_batch (id, warehouse_id, batch_code, material_id, prod_date, machine_code, shift, prod_period, cycle, batch_no, tank_id, planned_qty, note,
                                status, qa_status, opened_by, opened_by_name, no_norm, part, parent_batch_id, route_id, route_name, route_graph,
                                liters_per_kg, hold_hours, dich_required, created_at, updated_at)
  VALUES (v_id, v_wh, v_code, v_mat, (p->>'prod_date')::date, nullif(p->>'machine_code', ''), nullif(p->>'shift', ''), v_period, v_cycle, v_no, v_tanks[1],
          v_plan, nullif(p->>'note', ''), 'OPEN', 'HOLD', p->>'actor_id', p->>'actor_name', v_nn, v_part, v_parent, v_route, v_rname, v_graph,
          v_ratio, v_hold, v_req, now(), now());
  INSERT INTO production_batch_tank (batch_id, tank_id, sort_order, created_at, updated_at)
  SELECT v_id, x.t, x.o::int, now(), now() FROM unnest(v_tanks) WITH ORDINALITY x(t, o);
  -- bàn làm việc: chép ĐỊNH MỨC (công thức chọn hoặc mặc định) — lỗi ⇒ không tạo mẻ
  v_ap := mes_batch_apply_recipe(jsonb_build_object('batch_id', v_id, 'recipe_id', nullif(p->>'recipe_id', ''), 'actor_name', p->>'actor_name'));
  -- 27/11 KHÔNG ĐỊNH MỨC: danh sách gửi kèm THAY danh sách của công thức (không số lượng)
  IF v_nn AND jsonb_typeof(p->'items') = 'array' THEN
    IF (SELECT count(*) <> count(DISTINCT x->>'material_id') FROM jsonb_array_elements(p->'items') x) THEN
      RAISE EXCEPTION 'MESERR:DUPLICATE|Một nguyên liệu bị khai hai lần';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p->'items') x WHERE x->>'material_id' = v_mat) THEN
      RAISE EXCEPTION 'MESERR:SELF|Danh sách không được chứa chính mã bán thành phẩm của mẻ';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p->'items') x WHERE NOT EXISTS (SELECT 1 FROM "Material" mm WHERE mm.id = x->>'material_id')) THEN
      RAISE EXCEPTION 'MESERR:NOT_FOUND|Có nguyên liệu không còn trong danh mục';
    END IF;
    DELETE FROM batch_requirement WHERE batch_id = v_id;
    INSERT INTO batch_requirement (id, batch_id, material_id, qty_required, qty_standard, tol_pct, sort_order, updated_at, updated_by)
    SELECT gen_random_uuid()::text, v_id, x.e->>'material_id', NULL, NULL, NULL, x.o::int, now(), p->>'actor_name'
      FROM jsonb_array_elements(p->'items') WITH ORDINALITY x(e, o);
    v_ap := v_ap || jsonb_build_object('count', jsonb_array_length(p->'items'));
  END IF;
  IF v_nn AND NOT EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = v_id AND removed_at IS NULL) THEN
    RAISE EXCEPTION 'MESERR:EMPTY_SHEET|Danh sách NVL của % đang trống — thêm các mã có trên phiếu chế biến', CASE WHEN v_part = 'DICH' THEN 'mẻ dịch' ELSE 'mẻ' END;
  END IF;
  PERFORM mes_batch_set_forms(jsonb_build_object('batch_id', v_id)
    || CASE WHEN jsonb_typeof(p->'extra_forms') = 'array' THEN jsonb_build_object('forms', p->'extra_forms') ELSE '{}'::jsonb END);
  UPDATE production_tank SET updated_at = now() WHERE id = ANY(v_tanks);   -- sơ đồ bồn thấy ngay phần "đã đặt"
  -- MỞ KÈM MẺ DỊCH (30/11): cùng giao dịch, mẻ dịch có số mẻ riêng và gắn vào mẻ BTP này
  IF v_part = 'BASE' AND jsonb_typeof(p->'dich') = 'object' THEN
    IF v_ndich = 0 THEN RAISE EXCEPTION 'MESERR:DICH|Mã % không có mã dịch — bỏ phần mẻ dịch', m.material_code; END IF;
    v_dmat := nullif(p->'dich'->>'material_id', '');
    IF v_dmat IS NULL THEN
      IF v_ndich > 1 THEN RAISE EXCEPTION 'MESERR:DICH|Mã % có % mã dịch — chọn mã dịch cho mẻ dịch', m.material_code, v_ndich; END IF;
      SELECT c.id INTO v_dmat FROM "Material" c WHERE c.dich_parent_id = v_mat AND c.is_active IS NOT FALSE LIMIT 1;
    END IF;
    v_child := mes_batch_create(((p->'dich') - 'part' - 'parent_batch_id') || jsonb_build_object('warehouse_id', v_wh, 'material_id', v_dmat,
      'prod_date', p->>'prod_date', 'machine_code', p->>'machine_code', 'shift', p->>'shift', 'cycle', v_cycle, 'prod_period', v_period,
      'part', 'DICH', 'parent_batch_id', v_id, 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  END IF;
  RETURN (SELECT to_jsonb(b) - 'route_graph' FROM production_batch b WHERE b.id = v_id)
    || jsonb_build_object('requirement_count', coalesce((v_ap->>'count')::int, 0), 'dich_id', v_child->>'id', 'dich_code', v_child->>'batch_code');
END $function$;

CREATE OR REPLACE FUNCTION public.mes_batch_identity(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b       record;
  v_cycle text; v_no integer; v_code text; v_dup text; v_relabel boolean := false; v_period text;
  v_old   text[];
  v_tanks text[];
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_STATUS|Mẻ không còn mở — không đổi được chu kỳ / số mẻ / bồn'; END IF;
  IF EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id) THEN
    RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã nạp bồn — mã lô giữ nguyên; muốn đưa sang bồn khác thì dùng "Chuyển bồn" ở trang Bồn';
  END IF;
  v_old   := mes_batch_tanks(b.id);
  v_tanks := CASE WHEN jsonb_typeof(p->'tank_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p->'tank_ids'))
                  WHEN p ? 'tank_id' THEN ARRAY[p->>'tank_id'] ELSE v_old END;
  v_cycle := CASE WHEN p ? 'cycle' THEN upper(btrim(coalesce(p->>'cycle', ''))) ELSE b.cycle END;
  v_no    := CASE WHEN p ? 'batch_no' THEN nullif(p->>'batch_no', '')::integer ELSE b.batch_no END;
  v_period := CASE WHEN p ? 'prod_period' THEN mes_period(p->>'prod_period', b.prod_date) ELSE b.prod_period END;
  IF coalesce(cardinality(v_tanks), 0) = 0 OR v_tanks[1] IS NULL THEN RAISE EXCEPTION 'MESERR:TANK|Chọn bồn cho mẻ'; END IF;
  PERFORM 1 FROM production_tank WHERE id = ANY(v_old || v_tanks) ORDER BY id FOR UPDATE;
  IF v_tanks IS DISTINCT FROM v_old THEN
    PERFORM mes_batch_tanks_check(v_tanks, b.warehouse_id, b.material_id, mes_to_liters(b.material_id, b.liters_per_kg, b.planned_qty), b.id, b.route_graph, b.part, b.route_name);
  END IF;
  v_code := mes_batch_code(b.warehouse_id, v_cycle, v_no, v_tanks[1]) || CASE WHEN b.part = 'DICH' THEN '-D' ELSE '' END;
  IF v_code <> b.batch_code OR v_period <> b.prod_period THEN
    SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = b.warehouse_id AND prod_period = v_period AND batch_code = v_code AND id <> b.id;
    IF v_dup IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:CODE_USED|Tháng % đã có mã lô %', substr(v_period, 6, 2) || '/' || substr(v_period, 1, 4), v_code ||
        CASE WHEN v_dup = 'CANCELLED' THEN ' (mẻ đã huỷ) — chọn số mẻ khác' ELSE ' — chọn số mẻ khác' END;
    END IF;
    v_relabel := b.label_at IS NOT NULL AND v_code <> b.batch_code;   -- chỉ đổi tháng SX thì mã lô giữ nguyên ⇒ tem còn dùng được
  END IF;
  UPDATE production_batch SET prod_period = v_period, cycle = v_cycle, batch_no = v_no, tank_id = v_tanks[1], batch_code = v_code,
         label_ver = CASE WHEN v_code <> b.batch_code AND b.label_ver > 0 THEN b.label_ver + 1 ELSE b.label_ver END,
         label_at = CASE WHEN v_code <> b.batch_code THEN NULL ELSE b.label_at END,
         updated_at = now()
   WHERE id = b.id;
  IF v_tanks IS DISTINCT FROM v_old THEN
    DELETE FROM production_batch_tank WHERE batch_id = b.id;
    INSERT INTO production_batch_tank (batch_id, tank_id, sort_order, created_at, updated_at)
    SELECT b.id, x.t, x.o::int, now(), now() FROM unnest(v_tanks) WITH ORDINALITY x(t, o);
    -- tem đã quét ở bồn không còn thuộc mẻ ⇒ bỏ lượt quét đó (pallet quét lại ở bồn mới)
    DELETE FROM batch_pour_scan WHERE batch_id = b.id AND NOT (tank_id = ANY(v_tanks));
  END IF;
  UPDATE production_tank SET updated_at = now() WHERE id = ANY(v_old || v_tanks);
  RETURN jsonb_build_object('batch_code', v_code, 'old_code', b.batch_code, 'relabel', v_relabel);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_batch_update(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b          record;
  v_old      text[];
  v_new      text[];
  v_mat      text;
  v_plan     numeric;
  v_mat_chg  boolean;
  v_plan_chg boolean;
  v_tank_chg boolean;
  v_id_chg   boolean;
  v_ident    jsonb := '{}'::jsonb;
  v_ratio    numeric;
  v_hold     integer;
  v_ratio_chg boolean;
  v_hold_chg  boolean;
BEGIN
  PERFORM 1 FROM production_batch WHERE id = p->>'batch_id';
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  v_old := mes_batch_tanks(p->>'batch_id');
  v_new := CASE WHEN jsonb_typeof(p->'tank_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p->'tank_ids'))
                WHEN p ? 'tank_id' THEN ARRAY[p->>'tank_id'] ELSE v_old END;
  -- khoá BỒN rồi mới tới MẺ — cùng thứ tự với mes_tank_fill / mes_batch_create ⇒ không khoá chéo
  PERFORM 1 FROM production_tank WHERE id = ANY(v_old || v_new) ORDER BY id FOR UPDATE;
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF mes_batch_tanks(b.id) IS DISTINCT FROM v_old THEN RAISE EXCEPTION 'MESERR:BUSY|Mẻ vừa được người khác đổi bồn — tải lại rồi sửa'; END IF;
  IF b.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:BATCH_CANCELLED|Mẻ đã huỷ — không sửa được'; END IF;
  v_mat  := CASE WHEN p ? 'material_id' THEN p->>'material_id' ELSE b.material_id END;
  v_plan := CASE WHEN p ? 'planned_qty' THEN nullif(p->>'planned_qty', '')::numeric ELSE b.planned_qty END;
  v_mat_chg  := v_mat IS DISTINCT FROM b.material_id;
  v_plan_chg := v_plan IS DISTINCT FROM b.planned_qty;
  v_tank_chg := v_new IS DISTINCT FROM v_old;
  IF v_mat_chg AND EXISTS (SELECT 1 FROM "Material" x WHERE x.id = v_mat AND (x.dich_parent_id IS NOT NULL) <> (b.part = 'DICH')) THEN
    RAISE EXCEPTION 'MESERR:KIND|Mẻ BTP chỉ nhận mã BTP, mẻ dịch chỉ nhận mã dịch — huỷ mẻ rồi mở đúng loại mẻ';
  END IF;
  -- 30/11 quy đổi KG → lít + hạn lưu của MẺ (lấy sẵn theo mã lúc mở, sửa được tới khi nạp bồn)
  v_ratio := CASE WHEN p ? 'liters_per_kg' THEN nullif(p->>'liters_per_kg', '')::numeric
                  WHEN v_mat_chg THEN (SELECT liters_per_kg FROM "Material" WHERE id = v_mat) ELSE b.liters_per_kg END;
  v_hold  := CASE WHEN p ? 'hold_hours' THEN nullif(p->>'hold_hours', '')::integer ELSE b.hold_hours END;
  IF v_ratio IS NOT NULL AND (v_ratio <= 0 OR v_ratio > 100) THEN RAISE EXCEPTION 'MESERR:RATIO|Quy đổi 1 KG ra lít phải lớn hơn 0 và không quá 100'; END IF;
  IF v_hold IS NOT NULL AND (v_hold < 1 OR v_hold > 8760) THEN RAISE EXCEPTION 'MESERR:QTY|Hạn lưu từ 1 đến 8.760 giờ'; END IF;
  v_ratio_chg := v_ratio IS DISTINCT FROM b.liters_per_kg;
  v_hold_chg  := v_hold IS DISTINCT FROM b.hold_hours;
  IF (v_ratio_chg OR v_hold_chg) AND NOT v_mat_chg AND EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN
    RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã nạp bồn — không đổi quy đổi lít / hạn lưu được nữa (lượng trong bồn và hạn đã tính theo số lúc nạp)';
  END IF;
  PERFORM mes_to_liters(v_mat, v_ratio, 1);   -- mã tính KG mà chưa có tỷ lệ ⇒ báo ngay
  IF (v_mat_chg OR v_plan_chg) AND b.qa_ok_at IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:APPROVED|QA đã duyệt phiếu của mẻ — bỏ duyệt rồi mới sửa được';
  END IF;
  IF v_mat_chg AND (EXISTS (SELECT 1 FROM batch_consumption WHERE batch_id = b.id AND reversed_at IS NULL)
                    OR EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id)) THEN
    RAISE EXCEPTION 'MESERR:BATCH_LOCKED|Mẻ đã có NVL rút vào hoặc đã nạp bồn — không đổi được mã bán thành phẩm (chuỗi truy xuất đã ghi theo mã cũ)';
  END IF;
  -- 29/11: mẻ theo quy trình bồn / có phiếu Dịch ⇒ mã gắn với quy trình lúc mở, không đổi mã (huỷ mẻ, mở mẻ mới)
  IF v_mat_chg AND (b.part = 'DICH' OR b.route_graph IS NOT NULL
                    OR EXISTS (SELECT 1 FROM production_batch c WHERE c.parent_batch_id = b.id AND c.status <> 'CANCELLED')) THEN
    RAISE EXCEPTION 'MESERR:BATCH_LOCKED|Mẻ đã gắn quy trình bồn của mã lúc mở — không đổi được mã; huỷ mẻ rồi mở mẻ mới cho mã khác';
  END IF;
  UPDATE production_batch SET
    material_id  = v_mat,
    planned_qty  = v_plan,
    liters_per_kg = v_ratio,
    hold_hours   = v_hold,
    dich_required = CASE WHEN p ? 'dich_required' AND b.part = 'BASE' THEN coalesce((p->>'dich_required')::boolean, false) ELSE dich_required END,
    prod_date    = CASE WHEN p ? 'prod_date' THEN (p->>'prod_date')::date ELSE prod_date END,
    machine_code = CASE WHEN p ? 'machine_code' THEN nullif(upper(btrim(coalesce(p->>'machine_code', ''))), '') ELSE machine_code END,
    shift        = CASE WHEN p ? 'shift' THEN nullif(btrim(coalesce(p->>'shift', '')), '') ELSE shift END,
    note         = CASE WHEN p ? 'note' THEN nullif(btrim(coalesce(p->>'note', '')), '') ELSE note END,
    updated_at   = now()
  WHERE id = b.id;
  -- chu kỳ / số mẻ / bồn / tháng SX ⇒ mes_batch_identity (đọc lại mẻ ⇒ kiểm chỗ ở bồn MỚI theo kế hoạch / mã MỚI)
  v_id_chg := (p ? 'cycle' AND upper(btrim(coalesce(p->>'cycle', ''))) IS DISTINCT FROM b.cycle)
           OR (p ? 'batch_no' AND nullif(p->>'batch_no', '')::integer IS DISTINCT FROM b.batch_no)
           OR (p ? 'prod_period' AND mes_period(p->>'prod_period', b.prod_date) IS DISTINCT FROM b.prod_period)
           OR v_tank_chg;
  IF v_id_chg THEN
    v_ident := mes_batch_identity(jsonb_build_object('batch_id', b.id)
      || CASE WHEN p ? 'cycle' THEN jsonb_build_object('cycle', p->'cycle') ELSE '{}'::jsonb END
      || CASE WHEN p ? 'prod_period' THEN jsonb_build_object('prod_period', p->'prod_period') ELSE '{}'::jsonb END
      || CASE WHEN p ? 'batch_no' THEN jsonb_build_object('batch_no', p->'batch_no') ELSE '{}'::jsonb END
      || CASE WHEN v_tank_chg THEN jsonb_build_object('tank_ids', to_jsonb(v_new)) ELSE '{}'::jsonb END);
  END IF;
  -- kế hoạch / mã đổi mà bồn giữ nguyên ⇒ phần chia đều vẫn phải vừa từng bồn (mẻ chưa nạp)
  IF (v_mat_chg OR v_plan_chg OR v_ratio_chg) AND NOT v_tank_chg AND cardinality(v_old) > 0
     AND NOT EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN
    PERFORM mes_batch_tanks_check(v_old, b.warehouse_id, v_mat, mes_to_liters(v_mat, v_ratio, v_plan), b.id, NULL, b.part, b.route_name);
  END IF;
  -- bàn làm việc theo kịp mẻ (C114): đổi mã ⇒ chép định mức mã mới; đổi kế hoạch ⇒ nhân theo tỷ lệ
  IF v_mat_chg OR v_plan_chg THEN
    PERFORM mes_batch_requirements_refresh(jsonb_build_object('batch_id', b.id, 'reset', v_mat_chg, 'old_planned', b.planned_qty, 'actor_name', p->>'actor_name'));
  END IF;
  -- phiếu bổ sung: gửi kèm ⇒ đặt đúng danh sách; đổi mã mà không gửi ⇒ mặc định theo mã mới (phiếu đã ghi giữ nguyên)
  IF jsonb_typeof(p->'extra_forms') = 'array' THEN
    PERFORM mes_batch_set_forms(jsonb_build_object('batch_id', b.id, 'forms', p->'extra_forms'));
  ELSIF v_mat_chg THEN
    PERFORM mes_batch_set_forms(jsonb_build_object('batch_id', b.id));
  END IF;
  RETURN (SELECT to_jsonb(x) - 'route_graph' FROM production_batch x WHERE x.id = b.id) || jsonb_build_object('relabel', coalesce((v_ident->>'relabel')::boolean, false));
END $function$;

CREATE OR REPLACE FUNCTION public.mes_batch_set_stage_tanks(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b record; s jsonb; nd record; t record; v_tid text; v_seen text[] := '{}'; v_first text[]; v_warn jsonb; v_miss text[]; v_ord int;
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_STATUS|Mẻ không còn mở — không sửa bồn được'; END IF;
  IF b.route_graph IS NULL THEN RAISE EXCEPTION 'MESERR:NO_ROUTE|Mẻ này không có quy trình bồn — không có chặng sau để chọn bồn'; END IF;
  IF EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id) THEN
    RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã đổ vào bồn — không sửa bồn các chặng sau được nữa';
  END IF;
  IF jsonb_typeof(p->'stages') <> 'array' THEN RAISE EXCEPTION 'MESERR:INPUT|Thiếu danh sách chặng'; END IF;
  v_first := mes_batch_tanks(b.id);
  -- kiểm TRƯỚC khi ghi: sai một chỗ thì không ghi gì
  FOR s IN SELECT * FROM jsonb_array_elements(p->'stages') LOOP
    SELECT * INTO nd FROM mes_batch_stage_nodes(b.route_graph, b.part) x WHERE x.node_id = s->>'node_id';
    IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:STAGE|Chặng không thuộc quy trình của mẻ (hoặc là chặng đầu — sửa bồn chặng đầu ở form Sửa mẻ)'; END IF;
    IF jsonb_typeof(s->'tank_ids') <> 'array' THEN RAISE EXCEPTION 'MESERR:INPUT|Thiếu danh sách bồn của chặng "%"', nd.name; END IF;
    FOR v_tid IN SELECT jsonb_array_elements_text(s->'tank_ids') LOOP
      SELECT * INTO t FROM production_tank WHERE id = v_tid;
      IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
      IF t.warehouse_id <> b.warehouse_id THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Bồn % thuộc kho khác', t.code; END IF;
      IF NOT t.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', t.code; END IF;
      IF t.tank_type IS DISTINCT FROM nd.type OR (jsonb_array_length(nd.pinned) > 0 AND NOT nd.pinned ? t.id) THEN
        RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Bồn % không thuộc chặng "%" của quy trình', t.code, nd.name;
      END IF;
      -- user chốt: trong CÙNG một mẻ một bồn không chọn hai lần (hai chặng, lặp, hoặc trùng bồn chặng đầu) ⇒ chặn
      IF v_tid = ANY(v_first) THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Bồn % đang là bồn chặng đầu của mẻ — không chọn lại cho chặng "%"', t.code, nd.name; END IF;
      IF v_tid = ANY(v_seen) THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Bồn % bị chọn hai lần trong mẻ này', t.code; END IF;
      v_seen := v_seen || v_tid;
    END LOOP;
  END LOOP;
  DELETE FROM production_batch_stage_tank WHERE batch_id = b.id;
  FOR s IN SELECT * FROM jsonb_array_elements(p->'stages') LOOP
    v_ord := 0;
    FOR v_tid IN SELECT jsonb_array_elements_text(s->'tank_ids') LOOP
      v_ord := v_ord + 1;
      INSERT INTO production_batch_stage_tank (batch_id, node_id, tank_id, sort_order, updated_by_name, created_at, updated_at)
      VALUES (b.id, s->>'node_id', v_tid, v_ord, p->>'actor_name', now(), now());
    END LOOP;
  END LOOP;
  v_miss := mes_batch_stage_missing(b.id);
  -- đã in tem ⇒ không được để chặng nào trống (bước in tem đòi chọn xong)
  IF b.label_at IS NOT NULL AND cardinality(v_miss) > 0 THEN
    RAISE EXCEPTION 'MESERR:STAGE_TANKS|Mẻ đã in tem — mỗi chặng phải còn ít nhất một bồn (đang thiếu: %)', array_to_string(v_miss, ', ');
  END IF;
  UPDATE production_batch SET updated_at = now() WHERE id = b.id;   -- trang mẻ + sơ đồ bồn thấy ngay
  -- mẻ KHÁC (khác chu kỳ / khác số mẻ) đang mở cũng chọn bồn này ⇒ chỉ BÁO (không giữ chỗ); cặp mẻ BTP ⇄ mẻ dịch của nhau thì không báo (hoà chung)
  SELECT coalesce(jsonb_agg(jsonb_build_object('tank', pt.code, 'batch', ob.batch_code) ORDER BY pt.code, ob.batch_code), '[]'::jsonb) INTO v_warn
    FROM production_batch_stage_tank st
    JOIN production_batch_stage_tank o ON o.tank_id = st.tank_id AND o.batch_id <> st.batch_id
    JOIN production_batch ob ON ob.id = o.batch_id AND ob.status = 'OPEN'
    JOIN production_tank pt ON pt.id = st.tank_id
   WHERE st.batch_id = b.id AND ob.id IS DISTINCT FROM b.parent_batch_id AND ob.parent_batch_id IS DISTINCT FROM b.id
     AND NOT (ob.cycle IS NOT DISTINCT FROM b.cycle AND ob.batch_no IS NOT DISTINCT FROM b.batch_no AND ob.prod_period = b.prod_period AND ob.warehouse_id = b.warehouse_id);
  RETURN jsonb_build_object('batch_id', b.id, 'missing', to_jsonb(v_miss), 'warnings', v_warn);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_cycle_list(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_wh   text := p->>'warehouse_id';
  v_q    text := nullif(btrim(coalesce(p->>'search', '')), '');
  v_days int  := least(greatest(coalesce((p->>'days')::int, 400), 1), 5000);
  v_like text;
  v_out  jsonb;
BEGIN
  v_like := '%' || like_esc(coalesce(v_q, '')) || '%';
  WITH cy AS (
    SELECT b.prod_period, b.cycle, max(b.created_at) AS last_at
      FROM production_batch b
     WHERE b.warehouse_id = v_wh AND b.cycle IS NOT NULL
       AND (v_q IS NULL OR b.cycle ILIKE v_like)
     GROUP BY b.prod_period, b.cycle
    HAVING v_q IS NOT NULL OR max(b.prod_date) >= mes_vn_today() - v_days
     ORDER BY max(b.created_at) DESC
     LIMIT 200
  ), agg AS (
    SELECT cy.prod_period, cy.cycle, cy.last_at,
           count(*) FILTER (WHERE b.status <> 'CANCELLED') AS batches,
           count(*) FILTER (WHERE b.status = 'CANCELLED') AS cancelled,
           count(*) FILTER (WHERE b.status <> 'CANCELLED'
                              AND EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL')) AS filled,
           min(b.created_at) AS first_at, min(b.prod_date) AS date_from, max(b.prod_date) AS date_to,
           COALESCE(jsonb_agg(DISTINCT b.shift) FILTER (WHERE b.shift IS NOT NULL AND b.status <> 'CANCELLED'), '[]'::jsonb) AS shifts,
           COALESCE(jsonb_agg(DISTINCT m.material_code) FILTER (WHERE b.status <> 'CANCELLED'), '[]'::jsonb) AS btp
      FROM cy
      JOIN production_batch b ON b.warehouse_id = v_wh AND b.prod_period = cy.prod_period AND b.cycle = cy.cycle
      JOIN "Material" m ON m.id = b.material_id
     GROUP BY cy.prod_period, cy.cycle, cy.last_at
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'prod_period', a.prod_period, 'cycle', a.cycle, 'batches', a.batches, 'cancelled', a.cancelled, 'filled', a.filled,
           'first_at', a.first_at, 'last_at', a.last_at, 'date_from', a.date_from, 'date_to', a.date_to,
           'shifts', a.shifts, 'btp', a.btp) ORDER BY a.last_at DESC), '[]'::jsonb)
    INTO v_out FROM agg a;
  RETURN v_out;
END $function$;

CREATE OR REPLACE FUNCTION public.mes_cycle_report(p_wh text, p_cycle text, p_period text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_gate    boolean;
  v_batches jsonb;
  v_rows    jsonb;
  v_people  jsonb;
  v_period  text := nullif(btrim(coalesce(p_period, '')), '');
BEGIN
  IF v_period IS NULL THEN SELECT max(prod_period) INTO v_period FROM production_batch WHERE warehouse_id = p_wh AND cycle = p_cycle; END IF;
  SELECT coalesce(mes_flow_gate, false) INTO v_gate FROM "Warehouse" WHERE id = p_wh;

  -- MẺ — tình trạng tính bằng CÙNG hàm với danh sách mẻ; bước đang tới chỉ hỏi hàm cổng cho mẻ đang làm
  WITH bs AS (SELECT b.* FROM production_batch b WHERE b.warehouse_id = p_wh AND b.cycle = p_cycle AND prod_period = v_period),
  fx AS (SELECT mv.batch_id, sum(mv.qty) AS qty, min(mv.created_at) AS first_at,
                (array_agg(mv.created_by_name ORDER BY mv.created_at))[1] AS by_name
           FROM tank_movement mv JOIN bs ON bs.id = mv.batch_id WHERE mv.kind = 'FILL' GROUP BY mv.batch_id),
  -- lần cấp: còn hiệu lực (n) · sai thứ tự luân chuyển (bad) · hàng hết hạn QA duyệt (exp) · đã huỷ (rev — cấp nhầm phải huỷ)
  cx AS (SELECT c.batch_id,
                min(c.created_at) FILTER (WHERE c.reversed_at IS NULL) AS first_at, max(c.created_at) FILTER (WHERE c.reversed_at IS NULL) AS last_at,
                count(*) FILTER (WHERE c.reversed_at IS NULL) AS n,
                count(*) FILTER (WHERE c.reversed_at IS NULL AND COALESCE(c.rotation_violation, false)) AS bad,
                count(*) FILTER (WHERE c.reversed_at IS NULL AND c.expiry_approval_id IS NOT NULL) AS exp,
                count(*) FILTER (WHERE c.reversed_at IS NOT NULL) AS rev
           FROM batch_consumption c JOIN bs ON bs.id = c.batch_id GROUP BY c.batch_id),
  st AS (SELECT b.id, mes_batch_stage(b.status, b.qa_status, b.lead_ok_at, b.qa_ok_at, fx.batch_id IS NOT NULL, COALESCE(cx.n, 0) > 0, v_gate,
                                   CASE WHEN v_gate AND b.qa_status = 'RELEASED' THEN mes_log_pending(b.id) ELSE false END, b.no_norm) AS stage
           FROM bs b LEFT JOIN fx ON fx.batch_id = b.id LEFT JOIN cx ON cx.batch_id = b.id)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', b.id, 'batch_code', b.batch_code, 'batch_no', b.batch_no, 'shift', b.shift, 'prod_date', b.prod_date,
           'material_id', b.material_id, 'material_code', m.material_code, 'material_name', m.short_name, 'base_unit', m.base_unit,
           'tank_id', b.tank_id, 'tank_code', tk.code, 'planned_qty', b.planned_qty, 'status', b.status, 'qa_status', b.qa_status, 'no_norm', b.no_norm,
           'stage', st.stage, 'step', CASE WHEN st.stage = 'working' THEN mes_batch_gate(b.id)->>'step' END,
           'created_at', b.created_at, 'opened_by_name', b.opened_by_name,
           'lead_ok_at', b.lead_ok_at, 'lead_ok_by_name', b.lead_ok_by_name, 'qa_ok_at', b.qa_ok_at, 'qa_ok_by_name', b.qa_ok_by_name,
           'label_at', b.label_at, 'label_by_name', b.label_by_name, 'label_count', b.label_count,
           'rm_first_at', cx.first_at, 'rm_last_at', cx.last_at, 'rm_lines', COALESCE(cx.n, 0),
           'rm_bad', COALESCE(cx.bad, 0), 'rm_exp', COALESCE(cx.exp, 0), 'rm_rev', COALESCE(cx.rev, 0),
           'filled_qty', COALESCE(fx.qty, 0), 'filled_at', fx.first_at, 'filled_by_name', fx.by_name,
           'tank_qa_at', CASE WHEN b.qa_status IN ('RELEASED', 'REJECTED') THEN b.qa_at END,
           'tank_qa_by_name', CASE WHEN b.qa_status IN ('RELEASED', 'REJECTED') THEN b.qa_by_name END
         ) ORDER BY b.created_at, b.batch_no), '[]'::jsonb)
    INTO v_batches
    FROM bs b
    JOIN st ON st.id = b.id
    JOIN "Material" m ON m.id = b.material_id
    LEFT JOIN production_tank tk ON tk.id = b.tank_id
    LEFT JOIN fx ON fx.batch_id = b.id
    LEFT JOIN cx ON cx.batch_id = b.id;

  -- NVL × MẺ (21/11 — user: "người ta quan tâm định mức và sự chênh lệch của từng ca, từng mẻ"; chốt so với ĐỊNH MỨC GỐC theo công thức,
  -- tách phần trưởng ca sửa phiếu): std = định mức gốc (qty_standard; null = dòng thêm tay vào phiếu) · req = phiếu của mẻ đang hiệu lực
  -- (null = dòng đã bỏ khỏi phiếu, hoặc mã cấp ngoài phiếu) · rm = dòng đã bỏ (vẫn có mặt: định mức gốc của nó vẫn tính) · why = lý do sửa ·
  -- iss = lần cấp chưa huỷ. Trước 21/11 dòng đã bỏ không có mặt và "định mức" là phiếu đã sửa ⇒ sửa phiếu bằng đúng số cấp thì lệch 0.
  WITH bs AS (SELECT id, no_norm FROM production_batch WHERE warehouse_id = p_wh AND cycle = p_cycle AND prod_period = v_period AND status <> 'CANCELLED'),
  req AS (SELECT r.batch_id, r.material_id, CASE WHEN r.removed_at IS NULL THEN r.qty_required END AS qty_required, r.qty_standard,
                 r.removed_at IS NOT NULL AS rm, r.change_reason, r.tol_pct, r.sort_order
            FROM batch_requirement r JOIN bs ON bs.id = r.batch_id),
  iss AS (SELECT c.batch_id, c.material_id, sum(c.qty) AS qty, count(*) AS n
            FROM batch_consumption c JOIN bs ON bs.id = c.batch_id WHERE c.reversed_at IS NULL GROUP BY c.batch_id, c.material_id),
  cell AS (SELECT COALESCE(req.batch_id, iss.batch_id) AS batch_id, COALESCE(req.material_id, iss.material_id) AS material_id,
                  req.qty_required AS req, req.qty_standard AS std, COALESCE(req.rm, false) AS rm, req.change_reason AS why,
                  req.tol_pct AS tol, req.sort_order, COALESCE(iss.qty, 0) AS iss, COALESCE(iss.n, 0) AS n
             FROM req FULL JOIN iss ON iss.batch_id = req.batch_id AND iss.material_id = req.material_id),
  mat AS (SELECT m.id, m.material_code, m.short_name, m.base_unit, m.entry_unit, m.units_per_carton,
                 min(cell.sort_order) AS sort_order,
                 jsonb_object_agg(cell.batch_id, jsonb_build_object('req', cell.req, 'std', cell.std, 'rm', cell.rm, 'why', cell.why, 'tol', cell.tol, 'iss', cell.iss, 'n', cell.n)
                   || CASE WHEN bs.no_norm THEN '{"nn": true}'::jsonb ELSE '{}'::jsonb END) AS cells   -- 27/11 KHÔNG ĐỊNH MỨC: ô của mẻ không định mức — chỉ thực cấp
            FROM cell JOIN "Material" m ON m.id = cell.material_id JOIN bs ON bs.id = cell.batch_id
           GROUP BY m.id, m.material_code, m.short_name, m.base_unit, m.entry_unit, m.units_per_carton)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'material_id', mat.id, 'material_code', mat.material_code, 'material_name', mat.short_name,
           'base_unit', mat.base_unit, 'entry_unit', mat.entry_unit, 'units_per_carton', mat.units_per_carton, 'cells', mat.cells
         ) ORDER BY mat.sort_order NULLS LAST, mat.material_code), '[]'::jsonb)
    INTO v_rows FROM mat;

  -- NHÂN SỰ — mỗi việc một sự kiện có người · mẻ · lúc; đếm theo người (tên). Dòng cấp đã huỷ đếm riêng (rm_rev) — không vào "lần cấp".
  WITH bs AS (SELECT * FROM production_batch WHERE warehouse_id = p_wh AND cycle = p_cycle AND prod_period = v_period),
  ev AS (
    SELECT b.opened_by_name AS who, 'open'::text AS k, b.id AS batch_id, b.shift, b.created_at AS at, false AS bad, false AS exp, false AS rev
      FROM bs b WHERE b.opened_by_name IS NOT NULL
    UNION ALL SELECT b.lead_ok_by_name, 'lead', b.id, b.shift, b.lead_ok_at, false, false, false FROM bs b WHERE b.lead_ok_at IS NOT NULL AND b.lead_ok_by_name IS NOT NULL
    UNION ALL SELECT b.qa_ok_by_name, 'qaok', b.id, b.shift, b.qa_ok_at, false, false, false FROM bs b WHERE b.qa_ok_at IS NOT NULL AND b.qa_ok_by_name IS NOT NULL
    UNION ALL SELECT b.label_by_name, 'label', b.id, b.shift, b.label_at, false, false, false FROM bs b WHERE b.label_at IS NOT NULL AND b.label_by_name IS NOT NULL
    UNION ALL SELECT c.created_by_name, 'rm', c.batch_id, b.shift, c.created_at, COALESCE(c.rotation_violation, false), c.expiry_approval_id IS NOT NULL, c.reversed_at IS NOT NULL
      FROM batch_consumption c JOIN bs b ON b.id = c.batch_id WHERE c.created_by_name IS NOT NULL
    UNION ALL SELECT s.scanned_by_name, 'pour', s.batch_id, b.shift, s.created_at, false, false, false
      FROM batch_pour_scan s JOIN bs b ON b.id = s.batch_id WHERE s.scanned_by_name IS NOT NULL
    UNION ALL SELECT mv.created_by_name, 'fill', mv.batch_id, b.shift, mv.created_at, false, false, false
      FROM tank_movement mv JOIN bs b ON b.id = mv.batch_id WHERE mv.kind = 'FILL' AND mv.created_by_name IS NOT NULL
    UNION ALL SELECT b.qa_by_name, 'tankqa', b.id, b.shift, b.qa_at, false, false, false
      FROM bs b WHERE b.qa_status IN ('RELEASED', 'REJECTED') AND b.qa_at IS NOT NULL AND b.qa_by_name IS NOT NULL
    UNION ALL SELECT st.value->>'by', 'log', l.batch_id, b.shift, (st.value->>'at')::timestamptz, false, false, false
      FROM batch_process_log l JOIN bs b ON b.id = l.batch_id CROSS JOIN LATERAL jsonb_each(COALESCE(l.stamps, '{}'::jsonb)) st
     WHERE jsonb_typeof(st.value) = 'object' AND st.value->>'by' IS NOT NULL AND st.value->>'at' IS NOT NULL
    UNION ALL SELECT l.confirmed_by_name, 'logok', l.batch_id, b.shift, l.confirmed_at, false, false, false
      FROM batch_process_log l JOIN bs b ON b.id = l.batch_id WHERE l.confirmed_at IS NOT NULL AND l.confirmed_by_name IS NOT NULL
  ), pp AS (
    SELECT btrim(ev.who) AS name,
           count(*) FILTER (WHERE k = 'open') AS open, count(*) FILTER (WHERE k = 'lead') AS lead, count(*) FILTER (WHERE k = 'qaok') AS qaok,
           count(*) FILTER (WHERE k = 'label') AS label,
           count(*) FILTER (WHERE k = 'rm' AND NOT rev) AS rm, count(*) FILTER (WHERE k = 'rm' AND rev) AS rm_rev,
           count(*) FILTER (WHERE k = 'rm' AND NOT rev AND bad) AS rm_bad, count(*) FILTER (WHERE k = 'rm' AND NOT rev AND exp) AS rm_exp,
           count(DISTINCT batch_id) FILTER (WHERE k = 'rm' AND NOT rev) AS rm_batches,
           count(*) FILTER (WHERE k = 'pour') AS pour, count(*) FILTER (WHERE k = 'fill') AS fill, count(*) FILTER (WHERE k = 'tankqa') AS tankqa,
           count(*) FILTER (WHERE k = 'log') AS log, count(*) FILTER (WHERE k = 'logok') AS logok,
           count(DISTINCT batch_id) AS batches,
           COALESCE(jsonb_agg(DISTINCT ev.shift) FILTER (WHERE ev.shift IS NOT NULL), '[]'::jsonb) AS shifts,
           min(at) AS first_at, max(at) AS last_at
      FROM ev WHERE btrim(ev.who) <> '' GROUP BY btrim(ev.who)
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(pp) ORDER BY pp.first_at, pp.name), '[]'::jsonb) INTO v_people FROM pp;

  RETURN jsonb_build_object('warehouse_id', p_wh, 'cycle', p_cycle, 'prod_period', v_period, 'batches', v_batches, 'rows', v_rows, 'people', v_people);
END $function$;
REVOKE ALL ON FUNCTION public.mes_cycle_report(text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.mes_consumption_raw(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_wh    text := nullif(p->>'warehouse_id', '');
  v_part  text := coalesce(nullif(p->>'part', ''), 'events');
  v_page_mode boolean := coalesce(p->>'mode', 'page') = 'page';
  v_from  date := nullif(p->>'date_from', '')::date;
  v_to    date := nullif(p->>'date_to', '')::date;
  v_cycle text := nullif(btrim(coalesce(p->>'cycle', '')), '');
  v_period text := nullif(btrim(coalesce(p->>'prod_period', '')), '');
  v_q     text := nullif(btrim(coalesce(p->>'search', '')), '');
  v_event text := nullif(p->>'event', '');
  v_flag  text := nullif(p->>'flag', '');
  v_desc  boolean := coalesce(p->>'sort', 'desc') = 'desc';
  v_size  int := least(greatest(coalesce((p->>'page_size')::int, 100), 1), 2000);
  v_page  int := greatest(coalesce((p->>'page')::int, 1), 1);
  v_t0    timestamptz;
  v_t1    timestamptz;
  v_like  text;
  v_out   jsonb;
BEGIN
  IF v_wh IS NULL THEN RAISE EXCEPTION 'MESERR:WAREHOUSE|Chọn kho chế biến'; END IF;
  IF (v_from IS NULL) <> (v_to IS NULL) THEN RAISE EXCEPTION 'MESERR:DATE_RANGE|Chọn đủ Từ ngày và Đến ngày'; END IF;
  IF v_cycle IS NULL AND v_from IS NULL THEN RAISE EXCEPTION 'MESERR:DATE_RANGE|Chọn khoảng ngày (hoặc một chu kỳ)'; END IF;
  IF v_from IS NOT NULL AND (v_to < v_from OR v_to - v_from > 366) THEN
    RAISE EXCEPTION 'MESERR:DATE_RANGE|Khoảng ngày không hợp lệ — Đến ngày phải sau Từ ngày, tối đa 367 ngày';
  END IF;
  IF v_part NOT IN ('events', 'req', 'fill') THEN RAISE EXCEPTION 'MESERR:KIND|Phần dữ liệu không hợp lệ'; END IF;
  -- ngày theo giờ Việt Nam: [00:00 Từ ngày, 00:00 ngày sau Đến ngày)
  IF v_from IS NOT NULL THEN
    v_t0 := v_from::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
    v_t1 := (v_to + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
  END IF;
  v_like := '%' || like_esc(coalesce(v_q, '')) || '%';

  IF v_part = 'events' THEN
    WITH ev AS MATERIALIZED (
      SELECT c.id, 'ISSUE'::text AS ev, c.created_at AS at
        FROM batch_consumption c JOIN production_batch b ON b.id = c.batch_id
       WHERE b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND (v_t0 IS NULL OR (c.created_at >= v_t0 AND c.created_at < v_t1))
         AND (v_event IS NULL OR v_event = 'ISSUE')
      UNION ALL
      SELECT c.id, 'REVERSAL'::text, c.reversed_at
        FROM batch_consumption c JOIN production_batch b ON b.id = c.batch_id
       WHERE c.reversed_at IS NOT NULL AND b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND (v_t0 IS NULL OR (c.reversed_at >= v_t0 AND c.reversed_at < v_t1))
         AND (v_event IS NULL OR v_event = 'REVERSAL')
    ), f AS MATERIALIZED (
      SELECT ev.id, ev.ev, ev.at, c.qty, c.batch_id, c.material_id, m.base_unit AS unit,
             COALESCE(c.rotation_violation, false) AS rot, c.expiry_approval_id IS NOT NULL AS xp
        FROM ev
        JOIN batch_consumption c ON c.id = ev.id
        JOIN production_batch b ON b.id = c.batch_id
        JOIN "Material" m ON m.id = c.material_id
       WHERE (v_q IS NULL OR b.batch_code ILIKE v_like OR m.material_code ILIKE v_like OR m.short_name ILIKE v_like
              OR c.pallet_code ILIKE v_like OR c.batch_lot ILIKE v_like)
         AND (v_flag IS NULL
              OR (v_flag = 'rotation' AND COALESCE(c.rotation_violation, false))
              OR (v_flag = 'expiry'   AND c.expiry_approval_id IS NOT NULL)
              OR (v_flag = 'reversed' AND c.reversed_at IS NOT NULL))
    ), pg AS (
      SELECT f.* FROM f
       ORDER BY CASE WHEN v_desc THEN f.at END DESC, CASE WHEN NOT v_desc THEN f.at END ASC, f.id, f.ev
       LIMIT v_size OFFSET (v_page - 1) * v_size
    )
    SELECT jsonb_build_object(
      'rows', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'line_id', c.id, 'event', pg.ev, 'at', pg.at, 'qty', c.qty,
            'signed_qty', CASE WHEN pg.ev = 'REVERSAL' THEN -c.qty ELSE c.qty END,
            'by_name', CASE WHEN pg.ev = 'REVERSAL' THEN c.reversed_by_name ELSE c.created_by_name END,
            'by_code', CASE WHEN pg.ev = 'REVERSAL' THEN er.employee_code ELSE ei.employee_code END,
            'wh_code', w.code, 'wh_name', w.name, 'factory_code', pw.code, 'factory_name', pw.name,
            'sap_plant', COALESCE(w.sap_plant, pw.sap_plant),
            'sap_sloc', NULLIF(array_to_string(CASE WHEN cardinality(w.sap_storage_locations) > 0 THEN w.sap_storage_locations
                                                     ELSE pw.sap_storage_locations END, ','), ''),
            'nmsx', COALESCE(w.nmsx_code, pw.nmsx_code),
            'batch_id', b.id, 'batch_code', b.batch_code, 'cycle', b.cycle, 'prod_period', b.prod_period, 'batch_no', b.batch_no, 'shift', b.shift,
            'prod_date', b.prod_date, 'batch_status', b.status, 'batch_qa', b.qa_status, 'tank_code', tk.code, 'machine_code', b.machine_code,
            'btp_code', bm.material_code, 'btp_name', bm.short_name, 'btp_unit', bm.base_unit)
          || jsonb_build_object(
            'mat_code', m.material_code, 'mat_name', m.short_name, 'mat_desc', m.material_description, 'mat_category', m.category,
            'unit', m.base_unit, 'entry_unit', m.entry_unit, 'units_per_carton', m.units_per_carton,
            'source', c.source, 'pallet_code', c.pallet_code, 'batch_lot', c.batch_lot, 'production_date', c.production_date,
            'expiry_date', COALESCE(ie.expiry_date, ie.expiry_calc, xa.expiry_date),
            -- import_date là timestamp không múi giờ, ghi theo mốc UTC ⇒ đổi về NGÀY Việt Nam
            'import_date', ((ie.import_date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
            'ncc_code', n.code, 'ncc_name', n.name, 'manufacturer', mf.name,
            'rotation_violation', COALESCE(c.rotation_violation, false), 'rotation_principle', c.rotation_principle,
            'rotation_best_date', c.rotation_best_date, 'rotation_reason', c.rotation_override_reason,
            'exp_approved', c.expiry_approval_id IS NOT NULL, 'exp_by', xa.decided_by_name, 'exp_at', xa.decided_at, 'exp_note', xa.note,
            'issued_at', c.created_at, 'issued_by', c.created_by_name,
            'reversed_at', c.reversed_at, 'reversed_by', c.reversed_by_name, 'reverse_reason', c.reverse_reason)
          ORDER BY CASE WHEN v_desc THEN pg.at END DESC, CASE WHEN NOT v_desc THEN pg.at END ASC, pg.id, pg.ev)
          FROM pg
          JOIN batch_consumption c ON c.id = pg.id
          JOIN production_batch b ON b.id = c.batch_id
          JOIN "Material" m ON m.id = c.material_id
          JOIN "Material" bm ON bm.id = b.material_id
          JOIN "Warehouse" w ON w.id = b.warehouse_id
          LEFT JOIN "Warehouse" pw ON pw.id = w.parent_warehouse_id
          LEFT JOIN production_tank tk ON tk.id = b.tank_id
          LEFT JOIN "InventoryEntry" ie ON ie.id = c.entry_id
          LEFT JOIN "TransportCompany" n ON n.id = c.ncc_id               -- NCC dùng chung bảng ĐVVT / NCC (mã = mã NCC của SAP)
          LEFT JOIN "Manufacturer" mf ON mf.id = COALESCE(ie.manufacturer_id, m.manufacturer_id)
          LEFT JOIN mes_expiry_approval xa ON xa.id = c.expiry_approval_id
          LEFT JOIN "Employee" ei ON ei.id = c.created_by
          LEFT JOIN "Employee" er ON er.id = c.reversed_by), '[]'::jsonb),
      'total', CASE WHEN v_page_mode THEN (SELECT count(*) FROM f) END,
      'summary', CASE WHEN v_page_mode THEN (
        SELECT jsonb_build_object(
          'events', count(*), 'issues', count(*) FILTER (WHERE f.ev = 'ISSUE'), 'reversals', count(*) FILTER (WHERE f.ev = 'REVERSAL'),
          'batches', count(DISTINCT f.batch_id), 'materials', count(DISTINCT f.material_id),
          'rotation', count(*) FILTER (WHERE f.ev = 'ISSUE' AND f.rot), 'expiry', count(*) FILTER (WHERE f.ev = 'ISSUE' AND f.xp),
          'by_unit', (SELECT COALESCE(jsonb_agg(jsonb_build_object('unit', u.unit, 'issued', u.iss, 'reversed', u.rev, 'net', u.iss - u.rev) ORDER BY u.unit), '[]'::jsonb)
                        FROM (SELECT COALESCE(f2.unit, '') AS unit,
                                     COALESCE(sum(f2.qty) FILTER (WHERE f2.ev = 'ISSUE'), 0) AS iss,
                                     COALESCE(sum(f2.qty) FILTER (WHERE f2.ev = 'REVERSAL'), 0) AS rev
                                FROM f f2 GROUP BY COALESCE(f2.unit, '')) u))
          FROM f) END)
    INTO v_out;

  ELSIF v_part = 'req' THEN
    WITH bs AS MATERIALIZED (
      SELECT b.id FROM production_batch b
       WHERE b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period))) AND (v_from IS NULL OR b.prod_date BETWEEN v_from AND v_to)
      UNION
      SELECT c.batch_id FROM batch_consumption c JOIN production_batch b ON b.id = c.batch_id
       WHERE v_t0 IS NOT NULL AND b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND c.created_at >= v_t0 AND c.created_at < v_t1
      UNION
      SELECT c.batch_id FROM batch_consumption c JOIN production_batch b ON b.id = c.batch_id
       WHERE v_t0 IS NOT NULL AND b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND c.reversed_at >= v_t0 AND c.reversed_at < v_t1
    ), rq AS (
      -- 21/11: cả dòng ĐÃ BỎ khỏi phiếu (định mức gốc của nó vẫn tính khi so với định mức) — req chỉ cộng dòng còn hiệu lực
      SELECT r.batch_id, r.material_id, sum(r.qty_required) FILTER (WHERE r.removed_at IS NULL) AS req, sum(r.qty_standard) AS std,
             bool_and(r.removed_at IS NOT NULL) AS rm, max(r.change_reason) AS why, max(r.tol_pct) AS tol, min(r.sort_order) AS so
        FROM batch_requirement r JOIN bs ON bs.id = r.batch_id
       GROUP BY r.batch_id, r.material_id
    ), cs AS (
      SELECT c.batch_id, c.material_id,
             COALESCE(sum(c.qty) FILTER (WHERE c.reversed_at IS NULL), 0) AS iss, count(*) FILTER (WHERE c.reversed_at IS NULL) AS n,
             count(*) FILTER (WHERE c.reversed_at IS NOT NULL) AS n_rev, COALESCE(sum(c.qty) FILTER (WHERE c.reversed_at IS NOT NULL), 0) AS rev_qty,
             count(*) FILTER (WHERE c.reversed_at IS NULL AND COALESCE(c.rotation_violation, false)) AS n_rot,
             min(c.created_at) FILTER (WHERE c.reversed_at IS NULL) AS first_at, max(c.created_at) FILTER (WHERE c.reversed_at IS NULL) AS last_at
        FROM batch_consumption c JOIN bs ON bs.id = c.batch_id GROUP BY c.batch_id, c.material_id
    ), j AS (
      SELECT COALESCE(rq.batch_id, cs.batch_id) AS batch_id, COALESCE(rq.material_id, cs.material_id) AS material_id,
             rq.req, rq.std, COALESCE(rq.rm, false) AS rm, rq.why, rq.tol, rq.so, COALESCE(cs.iss, 0) AS iss, COALESCE(cs.n, 0) AS n, COALESCE(cs.n_rev, 0) AS n_rev,
             COALESCE(cs.rev_qty, 0) AS rev_qty, COALESCE(cs.n_rot, 0) AS n_rot, cs.first_at, cs.last_at
        FROM rq FULL JOIN cs ON cs.batch_id = rq.batch_id AND cs.material_id = rq.material_id
    ), k AS (
      SELECT j.*, b.prod_date, b.batch_no, b.batch_code, m.material_code
        FROM j JOIN production_batch b ON b.id = j.batch_id JOIN "Material" m ON m.id = j.material_id
       ORDER BY b.prod_date, b.batch_no NULLS LAST, b.batch_code, j.so NULLS LAST, m.material_code
       LIMIT v_size OFFSET (v_page - 1) * v_size
    )
    SELECT jsonb_build_object('rows', COALESCE(jsonb_agg(
             jsonb_build_object(
               'batch_id', b.id, 'batch_code', b.batch_code, 'cycle', b.cycle, 'prod_period', b.prod_period, 'batch_no', b.batch_no, 'shift', b.shift, 'prod_date', b.prod_date,
               'batch_status', b.status, 'batch_qa', b.qa_status, 'tank_code', tk.code,
               'btp_code', bm.material_code, 'btp_name', bm.short_name, 'planned_qty', b.planned_qty, 'btp_unit', bm.base_unit,
               'wh_code', w.code, 'sap_plant', COALESCE(w.sap_plant, pw.sap_plant),
               'sap_sloc', NULLIF(array_to_string(CASE WHEN cardinality(w.sap_storage_locations) > 0 THEN w.sap_storage_locations
                                                        ELSE pw.sap_storage_locations END, ','), ''))
             || jsonb_build_object(
               'mat_code', m.material_code, 'mat_name', m.short_name, 'mat_desc', m.material_description, 'unit', m.base_unit,
               'in_sheet', k.req IS NOT NULL, 'removed', k.rm, 'change_reason', k.why, 'req', k.req, 'std', k.std, 'tol_pct', k.tol, 'iss', k.iss,
               'diff', CASE WHEN k.req IS NULL THEN NULL ELSE k.iss - k.req END,
               'diff_std', CASE WHEN k.std IS NULL THEN NULL ELSE k.iss - k.std END,
               'lines', k.n, 'reversed_lines', k.n_rev, 'reversed_qty', k.rev_qty, 'rotation_lines', k.n_rot,
               'first_at', k.first_at, 'last_at', k.last_at)
             ORDER BY k.prod_date, k.batch_no NULLS LAST, k.batch_code, k.so NULLS LAST, k.material_code), '[]'::jsonb))
      INTO v_out
      FROM k
      JOIN production_batch b ON b.id = k.batch_id
      JOIN "Material" m ON m.id = k.material_id
      JOIN "Material" bm ON bm.id = b.material_id
      JOIN "Warehouse" w ON w.id = b.warehouse_id
      LEFT JOIN "Warehouse" pw ON pw.id = w.parent_warehouse_id
      LEFT JOIN production_tank tk ON tk.id = b.tank_id;

  ELSE   -- 'fill'
    WITH fm AS (
      SELECT mv.id, mv.created_at FROM tank_movement mv JOIN production_batch b ON b.id = mv.batch_id
       WHERE mv.kind = 'FILL' AND b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND (v_t0 IS NULL OR (mv.created_at >= v_t0 AND mv.created_at < v_t1))
       ORDER BY mv.created_at, mv.id
       LIMIT v_size OFFSET (v_page - 1) * v_size
    )
    SELECT jsonb_build_object('rows', COALESCE(jsonb_agg(jsonb_build_object(
             'move_id', mv.id, 'at', mv.created_at, 'qty', mv.qty, 'by_name', mv.created_by_name, 'warning', mv.warning,
             'tank_code', tk.code, 'batch_id', b.id, 'batch_code', b.batch_code, 'cycle', b.cycle, 'prod_period', b.prod_period, 'batch_no', b.batch_no, 'shift', b.shift,
             'prod_date', b.prod_date, 'batch_status', b.status, 'batch_qa', b.qa_status,
             'btp_code', bm.material_code, 'btp_name', bm.short_name, 'btp_desc', bm.material_description, 'unit', bm.base_unit,
             'planned_qty', b.planned_qty, 'wh_code', w.code, 'sap_plant', COALESCE(w.sap_plant, pw.sap_plant),
             'sap_sloc', NULLIF(array_to_string(CASE WHEN cardinality(w.sap_storage_locations) > 0 THEN w.sap_storage_locations
                                                      ELSE pw.sap_storage_locations END, ','), ''))
             ORDER BY fm.created_at, fm.id), '[]'::jsonb))
      INTO v_out
      FROM fm
      JOIN tank_movement mv ON mv.id = fm.id
      JOIN production_batch b ON b.id = mv.batch_id
      JOIN "Material" bm ON bm.id = b.material_id
      JOIN "Warehouse" w ON w.id = b.warehouse_id
      LEFT JOIN "Warehouse" pw ON pw.id = w.parent_warehouse_id
      LEFT JOIN production_tank tk ON tk.id = mv.tank_id;
  END IF;
  RETURN v_out;
END $function$;

CREATE OR REPLACE FUNCTION public.mes_batch_page(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_wh    text[] := ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'wh_ids', '[]'::jsonb)));
  v_stage text := nullif(p->>'stage', '');
  v_from  date := nullif(p->>'date_from', '')::date;
  v_to    date := nullif(p->>'date_to', '')::date;
  v_q     text := nullif(btrim(coalesce(p->>'search', '')), '');
  v_size  int  := least(greatest(coalesce((p->>'page_size')::int, 100), 1), 1000);
  v_page  int  := greatest(coalesce((p->>'page')::int, 1), 1);
  v_like  text;
  v_rows  jsonb;
  v_sum   jsonb;
BEGIN
  v_like := '%' || like_esc(coalesce(v_q, '')) || '%';
  WITH f AS (
    SELECT b.id, b.prod_date, b.batch_code,
           mes_batch_stage(b.status, b.qa_status, b.lead_ok_at, b.qa_ok_at,
             EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL'),
             EXISTS (SELECT 1 FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL),
             COALESCE(w.mes_flow_gate, false),
             -- 26/11: phiếu chưa đóng ⇒ "Chờ đóng phiếu" (chỉ tính cho mẻ QA bồn đạt ở kho chặn theo bước)
             CASE WHEN COALESCE(w.mes_flow_gate, false) AND b.qa_status = 'RELEASED' THEN mes_log_pending(b.id) ELSE false END, b.no_norm) AS stage
      FROM production_batch b
      JOIN "Warehouse" w ON w.id = b.warehouse_id
     WHERE b.warehouse_id = ANY(v_wh)
       AND (v_from IS NULL OR b.prod_date >= v_from) AND (v_to IS NULL OR b.prod_date <= v_to)
       AND (v_q IS NULL OR b.batch_code ILIKE v_like
            OR EXISTS (SELECT 1 FROM "Material" m WHERE m.id = b.material_id AND (m.material_code ILIKE v_like OR m.short_name ILIKE v_like)))
  ), pg AS (
    SELECT f.id, f.stage, f.prod_date, f.batch_code FROM f
     WHERE v_stage IS NULL OR f.stage = v_stage
     ORDER BY f.prod_date DESC, f.batch_code DESC
     OFFSET (v_page - 1) * v_size LIMIT v_size
  )
  SELECT
    (SELECT jsonb_build_object(
       'total',     count(*) FILTER (WHERE v_stage IS NULL OR stage = v_stage),
       'new',       count(*) FILTER (WHERE stage = 'new'),
       'wait_lead', count(*) FILTER (WHERE stage = 'wait_lead'),
       'wait_qa',   count(*) FILTER (WHERE stage = 'wait_qa'),
       'working',   count(*) FILTER (WHERE stage = 'working'),
       'filled',    count(*) FILTER (WHERE stage = 'filled'),
       'closing',   count(*) FILTER (WHERE stage = 'closing'),
       'released',  count(*) FILTER (WHERE stage = 'released'),
       'rejected',  count(*) FILTER (WHERE stage = 'rejected'),
       'cancelled', count(*) FILTER (WHERE stage = 'cancelled')) FROM f),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'id', b.id, 'warehouse_id', b.warehouse_id, 'warehouse_name', w.name, 'batch_code', b.batch_code,
             'material_id', b.material_id, 'material_code', m.material_code, 'material_name', m.short_name, 'base_unit', m.base_unit,
             'machine_code', b.machine_code, 'shift', b.shift, 'prod_period', b.prod_period, 'cycle', b.cycle, 'batch_no', b.batch_no, 'tank_id', b.tank_id, 'tank_code', tk.code,
             'part', b.part, 'parent_batch_id', b.parent_batch_id, 'route_name', b.route_name, 'liters_per_kg', b.liters_per_kg,
             'parent_code', (SELECT pb.batch_code FROM production_batch pb WHERE pb.id = b.parent_batch_id),
             'tank_codes', (SELECT COALESCE(jsonb_agg(t2.code ORDER BY bt.sort_order), '[]'::jsonb) FROM production_batch_tank bt JOIN production_tank t2 ON t2.id = bt.tank_id WHERE bt.batch_id = b.id),
             'lead_ok_at', b.lead_ok_at, 'qa_ok_at', b.qa_ok_at, 'stage', pg.stage, 'no_norm', b.no_norm,
             -- bước đang tới của mẻ đang làm — chỉ dòng của TRANG đang xem, chỉ mẻ đang làm (vài mẻ) mới gọi hàm cổng
             'step', CASE WHEN pg.stage = 'working' THEN mes_batch_gate(b.id)->>'step' END,
             'prod_date', b.prod_date, 'planned_qty', b.planned_qty,
             'status', b.status, 'qa_status', b.qa_status, 'qa_at', b.qa_at, 'qa_by_name', b.qa_by_name,
             'note', b.note, 'opened_by_name', b.opened_by_name, 'created_at', b.created_at,
             'rm_lines', (SELECT count(*) FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL),
             'rm_materials', (SELECT count(DISTINCT c.material_id) FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL),
             'filled', (SELECT COALESCE(sum(mv.qty), 0) FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL'),
             'in_tank', (SELECT COALESCE(sum(l.qty_remaining), 0) FROM tank_lot l WHERE l.batch_id = b.id AND l.status = 'ACTIVE')
           ) ORDER BY pg.prod_date DESC, pg.batch_code DESC), '[]'::jsonb)
       FROM pg
       JOIN production_batch b ON b.id = pg.id
       JOIN "Warehouse" w ON w.id = b.warehouse_id
       JOIN "Material" m ON m.id = b.material_id
       LEFT JOIN production_tank tk ON tk.id = b.tank_id)
  INTO v_sum, v_rows;
  RETURN jsonb_build_object('rows', v_rows, 'summary', v_sum, 'page', v_page, 'page_size', v_size);
END $function$;

COMMIT;
