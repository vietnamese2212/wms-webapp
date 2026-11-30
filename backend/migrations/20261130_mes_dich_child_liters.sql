-- MES — MÃ DỊCH LÀ MÃ CON CỦA MÃ BTP · MẺ DỊCH ĐỨNG RIÊNG · BỒN TÍNH LÍT · HẠN LƯU THEO MẺ (30/11 — user xem màn 29/11 rồi chốt lại).
--
-- User: "Tôi muốn mã Dịch sẽ là mã con của Mã BTP … có thể tồn tại nhiều mã dịch cho mã BTP đó, có thiết lập mặc định";
--       mẻ dịch "đứng riêng, nhưng có thể mở từ mẻ BTP nếu nó có — tránh nhầm lẫn";
--       mã yêu cầu mẻ dịch: "config sẵn trong mã, tới lúc tạo tự bật lên để người dùng ko quên, nếu k cần thì tắt đi (theo quyền sửa qa)";
--       "mã btp yêu cầu khai quy đổi 1 KG = bao nhiêu lít … quy đổi khi mở Mẻ (có thể sửa được khi mở mẻ) ⇒ chuyển toàn bộ bồn về Lít";
--       "mã dịch và mã btp có tỷ lệ riêng, config trong Mã hàng"; "Hạn lưu theo mở mẻ … chuyển bồn k tính lại"; "Ủ: gọi là đệm rồi mà".
--
-- Thay cho mô hình 29/11 (20261129_mes_tank_routes.sql):
--   • Material.companion_material_id (mã BTP trỏ tới MỘT mã dịch) ⇒ Material.dich_parent_id (mã dịch trỏ về mã BTP cha; một cha nhiều mã
--     dịch, một mã mặc định `dich_default`). Mã dịch vẫn mang cờ Bán thành phẩm (khai định mức, vào bồn). Trigger material_dich_guard gác.
--   • Mẻ dịch = dòng production_batch part 'DICH' với SỐ MẺ + MÃ LÔ RIÊNG (mã lô thêm "-D"); parent_batch_id chỉ là mối nối tuỳ chọn tới
--     mẻ BTP (mở từ mẻ BTP / chọn lúc mở). Không còn "tạo hai phiếu trong một giao dịch là bắt buộc".
--   • Material.dich_required ⇒ production_batch.dich_required: mã yêu cầu mẻ dịch — form Mở mẻ mở sẵn phần mẻ dịch; mẻ chưa có mẻ dịch
--     thì trang mẻ nhắc đỏ; người có quyền QA duyệt phiếu tắt được.
--   • Bồn nào cũng tính LÍT. Lượng kế hoạch + định mức NVL vẫn theo đơn vị của mã (KG); vào bồn = KG × production_batch.liters_per_kg
--     (lấy sẵn từ Material.liters_per_kg, sửa được tới khi nạp). Sổ bồn (nạp · chuyển · rút cho Sổ đóng gói) ghi lít. Một chỗ đổi: mes_to_liters.
--   • production_batch.hold_hours: hạn lưu của MẺ (lấy sẵn từ Material.tank_hold_hours, sửa được tới khi nạp); tính từ lúc nạp, chuyển bồn giữ nguyên.
--   • Bỏ loại bồn "Ủ" (dùng Đệm).

BEGIN;

-- ═══ 1. MÃ HÀNG ════════════════════════════════════════════════════════════════════════════════════════════════════
ALTER TABLE public."Material"
  ADD COLUMN IF NOT EXISTS dich_parent_id text REFERENCES public."Material"(id),
  ADD COLUMN IF NOT EXISTS dich_default   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dich_required  boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS liters_per_kg  numeric CHECK (liters_per_kg IS NULL OR (liters_per_kg > 0 AND liters_per_kg <= 100));
CREATE INDEX IF NOT EXISTS idx_material_dich_parent ON public."Material" (dich_parent_id) WHERE dich_parent_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_material_dich_default ON public."Material" (dich_parent_id) WHERE dich_default;

DO $m$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Material' AND column_name = 'companion_material_id') THEN
    -- mã dịch kèm theo (29/11) ⇒ mã con; một mã dịch từng kèm nhiều mã BTP thì về mã BTP có mã nhỏ nhất
    UPDATE public."Material" c SET dich_parent_id = x.pid, dich_default = true, updated_at = now()
      FROM (SELECT DISTINCT ON (m.companion_material_id) m.companion_material_id AS cid, m.id AS pid FROM public."Material" m
             WHERE m.companion_material_id IS NOT NULL ORDER BY m.companion_material_id, m.material_code) x
     WHERE c.id = x.cid AND c.dich_parent_id IS NULL;
    ALTER TABLE public."Material" DROP COLUMN companion_material_id;
  END IF;
END $m$;

CREATE OR REPLACE FUNCTION public.material_dich_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE p record;
BEGIN
  IF NEW.dich_parent_id IS NOT NULL THEN
    IF NEW.dich_parent_id = NEW.id THEN RAISE EXCEPTION 'DICH_PARENT: Mã dịch không thể là mã con của chính nó'; END IF;
    SELECT id, material_code, is_semi_finished, dich_parent_id INTO p FROM "Material" WHERE id = NEW.dich_parent_id;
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
END $f$;
DROP TRIGGER IF EXISTS trg_material_dich ON public."Material";
CREATE TRIGGER trg_material_dich BEFORE INSERT OR UPDATE OF dich_parent_id, dich_default, dich_required, is_semi_finished ON public."Material"
  FOR EACH ROW EXECUTE FUNCTION public.material_dich_guard();

-- ═══ 2. MẺ ═════════════════════════════════════════════════════════════════════════════════════════════════════════
ALTER TABLE public.production_batch
  ADD COLUMN IF NOT EXISTS liters_per_kg numeric CHECK (liters_per_kg IS NULL OR (liters_per_kg > 0 AND liters_per_kg <= 100)),
  ADD COLUMN IF NOT EXISTS hold_hours    integer CHECK (hold_hours IS NULL OR (hold_hours BETWEEN 1 AND 8760)),
  ADD COLUMN IF NOT EXISTS dich_required boolean NOT NULL DEFAULT false;
-- mẻ dịch đứng riêng: có thể không gắn mẻ BTP nào; chỉ mẻ dịch mới gắn
ALTER TABLE public.production_batch DROP CONSTRAINT IF EXISTS production_batch_part_parent_chk;
ALTER TABLE public.production_batch ADD CONSTRAINT production_batch_part_parent_chk CHECK (parent_batch_id IS NULL OR part = 'DICH');
-- mẻ đã có (dữ liệu thử): lượng trong bồn giữ nguyên con số ⇒ tỷ lệ 1
UPDATE public.production_batch b SET liters_per_kg = 1
  FROM public."Material" m WHERE m.id = b.material_id AND b.liters_per_kg IS NULL AND upper(coalesce(m.base_unit, '')) <> 'L';

-- ═══ 3. BỒN: tất cả tính LÍT · bỏ loại "Ủ" ════════════════════════════════════════════════════════════════════════════
ALTER TABLE public.production_tank DROP CONSTRAINT IF EXISTS production_tank_unit_check;
UPDATE public.production_tank SET unit = 'L', updated_at = now() WHERE unit <> 'L';
ALTER TABLE public.production_tank ADD CONSTRAINT production_tank_unit_check CHECK (unit = 'L');
ALTER TABLE public.production_tank ALTER COLUMN unit SET DEFAULT 'L';

UPDATE public.production_tank SET tank_type = 'DEM', updated_at = now() WHERE tank_type = 'U';
UPDATE public.production_route SET graph = replace(graph::text, '"type": "U"', '"type": "DEM"')::jsonb, updated_at = now() WHERE graph::text LIKE '%"type": "U"%';
UPDATE public.production_batch SET route_graph = replace(route_graph::text, '"type": "U"', '"type": "DEM"')::jsonb WHERE route_graph::text LIKE '%"type": "U"%';
DELETE FROM public.production_tank_type WHERE code = 'U';

-- ═══ 4. QUY ĐỔI RA LÍT — MỘT chỗ ═════════════════════════════════════════════════════════════════════════════════════
-- Mã tính L: giữ nguyên. Mã tính KG: × tỷ lệ (của mẻ). Chưa có tỷ lệ ⇒ báo, không tự coi là 1.
CREATE OR REPLACE FUNCTION public.mes_to_liters(p_material text, p_ratio numeric, p_qty numeric) RETURNS numeric
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $f$
DECLARE v_unit text; v_code text;
BEGIN
  IF p_qty IS NULL THEN RETURN NULL; END IF;
  SELECT upper(coalesce(base_unit, '')), material_code INTO v_unit, v_code FROM "Material" WHERE id = p_material;
  IF v_unit = 'L' THEN RETURN p_qty; END IF;
  IF v_unit <> 'KG' THEN RAISE EXCEPTION 'MESERR:UNIT|Mã % tính theo % — mã vào bồn phải có đơn vị gốc KG hoặc L', coalesce(v_code, '?'), coalesce(nullif(v_unit, ''), '(trống)'); END IF;
  IF p_ratio IS NULL OR p_ratio <= 0 THEN
    RAISE EXCEPTION 'MESERR:RATIO|Mã % chưa khai quy đổi 1 KG = bao nhiêu lít — khai ở Mã hàng, hoặc nhập ngay trên form mẻ', coalesce(v_code, '?');
  END IF;
  RETURN round(p_qty * p_ratio, 3);
END $f$;

-- số mẻ kế tiếp: mẻ BTP và mẻ dịch đánh số RIÊNG trong một chu kỳ
CREATE OR REPLACE FUNCTION public.mes_next_batch_no(p_wh text, p_cycle text, p_tank text, p_part text) RETURNS integer
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $f$
DECLARE v_no integer; v_part text := coalesce(nullif(p_part, ''), 'BASE'); v_sfx text := CASE WHEN coalesce(nullif(p_part, ''), 'BASE') = 'DICH' THEN '-D' ELSE '' END;
BEGIN
  SELECT COALESCE(max(batch_no), 0) + 1 INTO v_no FROM production_batch
   WHERE warehouse_id = p_wh AND cycle = p_cycle AND part = v_part AND status <> 'CANCELLED';
  -- mã lô ghép ra trùng mẻ đã huỷ trên CÙNG bồn ⇒ nhảy số (mã lô là duy nhất trong kho, kể cả mẻ huỷ)
  IF p_tank IS NOT NULL AND coalesce(mes_plant_letter(p_wh), '') <> '' AND p_cycle ~ '^[A-Z0-9]{1,6}$' THEN
    WHILE v_no < 9999 AND EXISTS (SELECT 1 FROM production_batch WHERE warehouse_id = p_wh AND batch_code = mes_batch_code(p_wh, p_cycle, v_no, p_tank) || v_sfx) LOOP
      v_no := v_no + 1;
    END LOOP;
  END IF;
  RETURN LEAST(v_no, 9999);
END $f$;
CREATE OR REPLACE FUNCTION public.mes_next_batch_no(p_wh text, p_cycle text, p_tank text) RETURNS integer
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$ SELECT public.mes_next_batch_no(p_wh, p_cycle, p_tank, 'BASE') $f$;
REVOKE ALL ON FUNCTION public.mes_to_liters(text, numeric, numeric), public.mes_next_batch_no(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_to_liters(text, numeric, numeric), public.mes_next_batch_no(text, text, text, text) TO service_role;

-- ═══ 5. GÁN QUY TRÌNH CHO MÃ BTP (không còn khai mã dịch ở đây — mã dịch khai ở Mã hàng) ══════════════════════════════════
-- p: { material_id, routes: [{route_id, is_default}], actor_name }
CREATE OR REPLACE FUNCTION public.mes_material_routes_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE
  m      record;
  v_rts  jsonb := coalesce(p->'routes', '[]'::jsonb);
  v_n    int;
  v_def  int;
  v_bad  text;
BEGIN
  IF jsonb_typeof(v_rts) <> 'array' THEN RAISE EXCEPTION 'MESERR:BAD_INPUT|routes phải là danh sách'; END IF;
  SELECT * INTO m FROM "Material" WHERE id = p->>'material_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mã hàng'; END IF;
  IF NOT coalesce(m.is_semi_finished, false) THEN RAISE EXCEPTION 'MESERR:KIND|Mã % chưa bật cờ Bán thành phẩm', m.material_code; END IF;
  IF m.dich_parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:KIND|Mã % là mã dịch — mẻ dịch đi theo nhánh Dịch trong quy trình của mã BTP cha, khai quy trình ở mã BTP', m.material_code;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE coalesce((x->>'is_default')::boolean, false)) INTO v_n, v_def FROM jsonb_array_elements(v_rts) x;
  IF v_n <> (SELECT count(DISTINCT x->>'route_id') FROM jsonb_array_elements(v_rts) x) THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Một quy trình bị chọn hai lần'; END IF;
  IF v_n > 0 AND v_def <> 1 THEN RAISE EXCEPTION 'MESERR:DEFAULT|Chọn đúng MỘT quy trình mặc định'; END IF;
  SELECT coalesce(r.name, x->>'route_id') INTO v_bad FROM jsonb_array_elements(v_rts) x LEFT JOIN production_route r ON r.id = x->>'route_id'
   WHERE r.id IS NULL OR NOT r.is_active LIMIT 1;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Quy trình "%" không còn dùng', v_bad; END IF;
  DELETE FROM production_material_route WHERE material_id = m.id;
  INSERT INTO production_material_route (material_id, route_id, is_default, created_at, updated_at)
  SELECT m.id, x->>'route_id', coalesce((x->>'is_default')::boolean, false), now(), now() FROM jsonb_array_elements(v_rts) x;
  RETURN jsonb_build_object('material_id', m.id, 'routes', v_n);
END $f$;

-- ═══ 6. MỞ MẺ (mẻ BTP / mẻ dịch) ═══════════════════════════════════════════════════════════════════════════════════════
-- p thêm: part 'BASE'|'DICH' · parent_batch_id (mẻ dịch gắn vào mẻ BTP — tuỳ chọn) · liters_per_kg · hold_hours · dich_required (false = QA tắt yêu cầu)
--         · dich { material_id?, tank_ids, planned_qty, batch_no?, recipe_id?, items?, extra_forms?, liters_per_kg?, hold_hours? } = mở KÈM mẻ dịch.
CREATE OR REPLACE FUNCTION public.mes_batch_create(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE
  v_wh     text := p->>'warehouse_id';
  v_mat    text := p->>'material_id';
  v_cycle  text := upper(btrim(coalesce(p->>'cycle', '')));
  v_no     integer := nullif(p->>'batch_no', '')::integer;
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
      SELECT c.batch_code INTO v_other FROM production_batch c WHERE c.parent_batch_id = pb.id AND c.status <> 'CANCELLED' LIMIT 1;
      IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:HAS_DICH|Mẻ % đã có mẻ dịch %', pb.batch_code, v_other; END IF;
      v_route := pb.route_id; v_rname := pb.route_name; v_graph := pb.route_graph;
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
  IF v_no IS NULL THEN v_no := mes_next_batch_no(v_wh, v_cycle, v_tanks[1], v_part); END IF;
  -- 29/11 user chọn: mẻ nhiều bồn ⇒ mã bồn trộn ĐẦU TIÊN; 30/11: mẻ dịch có số mẻ riêng, mã lô thêm "-D"
  v_code := mes_batch_code(v_wh, v_cycle, v_no, v_tanks[1]) || CASE WHEN v_part = 'DICH' THEN '-D' ELSE '' END;
  SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = v_wh AND batch_code = v_code;
  IF v_dup = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:CODE_USED|Mã lô % đã dùng cho một mẻ đã huỷ — chọn số mẻ khác', v_code; END IF;
  INSERT INTO production_batch (id, warehouse_id, batch_code, material_id, prod_date, machine_code, shift, cycle, batch_no, tank_id, planned_qty, note,
                                status, qa_status, opened_by, opened_by_name, no_norm, part, parent_batch_id, route_id, route_name, route_graph,
                                liters_per_kg, hold_hours, dich_required, created_at, updated_at)
  VALUES (v_id, v_wh, v_code, v_mat, (p->>'prod_date')::date, nullif(p->>'machine_code', ''), nullif(p->>'shift', ''), v_cycle, v_no, v_tanks[1],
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
      'prod_date', p->>'prod_date', 'machine_code', p->>'machine_code', 'shift', p->>'shift', 'cycle', v_cycle,
      'part', 'DICH', 'parent_batch_id', v_id, 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  END IF;
  RETURN (SELECT to_jsonb(b) - 'route_graph' FROM production_batch b WHERE b.id = v_id)
    || jsonb_build_object('requirement_count', coalesce((v_ap->>'count')::int, 0), 'dich_id', v_child->>'id', 'dich_code', v_child->>'batch_code');
END $function$;

-- ═══ 7. HÀM ĐANG CHẠY VÁ THEO MÔ HÌNH MỚI (thân hàm giữ nguyên, chỉ đổi các dòng nêu ở ghi chú) ═══════════════════════════════
-- bồn giữ chỗ: phần của mỗi bồn tính theo LÍT (lượng kế hoạch × tỷ lệ của mẻ)
CREATE OR REPLACE FUNCTION public.mes_tank_incoming(p_tank_ids text[])
 RETURNS TABLE(batch_id text, tank_id text, material_id text, material_code text, short_name text, batch_code text, cycle text, batch_no integer, planned_qty numeric, shift text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT ob.id, bt.tank_id, ob.material_id, m.material_code, m.short_name, ob.batch_code, ob.cycle, ob.batch_no,
         CASE WHEN ob.planned_qty IS NULL THEN NULL
              ELSE round(ob.planned_qty * CASE WHEN upper(coalesce(m.base_unit, '')) = 'L' THEN 1 ELSE coalesce(ob.liters_per_kg, 1) END / greatest((SELECT count(*) FROM production_batch_tank z WHERE z.batch_id = ob.id), 1), 3) END,
         ob.shift, ob.created_at
    FROM production_batch_tank bt
    JOIN production_batch ob ON ob.id = bt.batch_id
    LEFT JOIN "Material" m ON m.id = ob.material_id
   WHERE bt.tank_id = ANY(p_tank_ids) AND ob.status = 'OPEN' AND ob.first_filled_at IS NULL
   ORDER BY ob.created_at
$function$;

-- kiểm chỗ: bồn nào cũng tính lít — `p_planned` là LÍT (người gọi đã quy đổi); bỏ so đơn vị bồn với đơn vị mã
CREATE OR REPLACE FUNCTION public.mes_tank_room_check(p_tank text, p_wh text, p_material text, p_planned numeric, p_exclude text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE t record; v_other text; v_cur numeric; v_res numeric; v_free numeric;
BEGIN
  SELECT * INTO t FROM production_tank WHERE id = p_tank;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  IF t.warehouse_id <> p_wh THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Bồn % không thuộc kho của mẻ', t.code; END IF;
  IF NOT t.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', t.code; END IF;
  SELECT m.material_code INTO v_other FROM tank_lot l JOIN production_batch ob ON ob.id = l.batch_id
    JOIN "Material" m ON m.id = coalesce(l.material_id, ob.material_id)
   WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND coalesce(l.material_id, ob.material_id) <> p_material LIMIT 1;
  IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đang chứa mã % — chọn bồn khác', t.code, v_other; END IF;
  SELECT x.batch_code INTO v_other FROM mes_tank_incoming(ARRAY[t.id]) x
   WHERE x.material_id <> p_material AND x.batch_id IS DISTINCT FROM p_exclude LIMIT 1;
  IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đã đặt cho mẻ % (mã khác) — chọn bồn khác', t.code, v_other; END IF;
  SELECT COALESCE(sum(qty_remaining), 0) INTO v_cur FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE';
  SELECT COALESCE(sum(x.planned_qty), 0) INTO v_res FROM mes_tank_incoming(ARRAY[t.id]) x
   WHERE x.planned_qty IS NOT NULL AND x.batch_id IS DISTINCT FROM p_exclude;
  v_free := t.capacity - v_cur - v_res;
  IF p_planned IS NOT NULL AND p_planned > v_free THEN
    RAISE EXCEPTION 'MESERR:OVER_CAPACITY|Bồn % chỉ còn chỗ cho % % (sức chứa %, đang chứa %, mẻ khác đã đặt %) — phần của mẻ % không vừa',
      t.code, greatest(v_free, 0), t.unit, t.capacity, v_cur, v_res, p_planned;
  END IF;
  RETURN v_free;
END $function$;

-- đổi chu kỳ / số mẻ / bồn: mẻ dịch có số mẻ RIÊNG (mã lô thêm "-D"), không còn đi theo mẻ BTP
CREATE OR REPLACE FUNCTION public.mes_batch_identity(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b       record;
  v_cycle text; v_no integer; v_code text; v_dup text; v_relabel boolean := false;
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
  IF coalesce(cardinality(v_tanks), 0) = 0 OR v_tanks[1] IS NULL THEN RAISE EXCEPTION 'MESERR:TANK|Chọn bồn cho mẻ'; END IF;
  PERFORM 1 FROM production_tank WHERE id = ANY(v_old || v_tanks) ORDER BY id FOR UPDATE;
  IF v_tanks IS DISTINCT FROM v_old THEN
    PERFORM mes_batch_tanks_check(v_tanks, b.warehouse_id, b.material_id, mes_to_liters(b.material_id, b.liters_per_kg, b.planned_qty), b.id, b.route_graph, b.part, b.route_name);
  END IF;
  v_code := mes_batch_code(b.warehouse_id, v_cycle, v_no, v_tanks[1]) || CASE WHEN b.part = 'DICH' THEN '-D' ELSE '' END;
  IF v_code <> b.batch_code THEN
    SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = b.warehouse_id AND batch_code = v_code AND id <> b.id;
    IF v_dup IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:CODE_USED|Mã lô % đã có%', v_code, CASE WHEN v_dup = 'CANCELLED' THEN ' (mẻ đã huỷ) — chọn số mẻ khác' ELSE ' — chọn số mẻ khác' END;
    END IF;
    v_relabel := b.label_at IS NOT NULL;
  END IF;
  UPDATE production_batch SET cycle = v_cycle, batch_no = v_no, tank_id = v_tanks[1], batch_code = v_code,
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

-- sửa mẻ: thêm quy đổi lít · hạn lưu · yêu cầu mẻ dịch; mẻ dịch đứng riêng nên không còn chép ngày / ca từ mẻ BTP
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
  -- chu kỳ / số mẻ / bồn ⇒ mes_batch_identity (đọc lại mẻ ⇒ kiểm chỗ ở bồn MỚI theo kế hoạch / mã MỚI)
  v_id_chg := (p ? 'cycle' AND upper(btrim(coalesce(p->>'cycle', ''))) IS DISTINCT FROM b.cycle)
           OR (p ? 'batch_no' AND nullif(p->>'batch_no', '')::integer IS DISTINCT FROM b.batch_no)
           OR v_tank_chg;
  IF v_id_chg THEN
    v_ident := mes_batch_identity(jsonb_build_object('batch_id', b.id)
      || CASE WHEN p ? 'cycle' THEN jsonb_build_object('cycle', p->'cycle') ELSE '{}'::jsonb END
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

-- nạp bồn: `qty` là LÍT (tổng của mẻ, chia đều); hạn lưu lấy theo MẺ (mẻ cũ chưa có ⇒ theo mã)
CREATE OR REPLACE FUNCTION public.mes_tank_fill(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  t       record;
  b       record;
  v_qty   numeric := (p->>'qty')::numeric;
  v_hold  integer;
  v_cur   numeric;
  v_other text;
  v_lot   text;
  v_gate  jsonb;
  v_tanks text[];
  v_n     integer;
  v_i     integer := 0;
  v_share numeric;
  v_each  numeric;
  v_out   jsonb := '[]'::jsonb;
  tid     text;
BEGIN
  IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Lượng nạp phải lớn hơn 0'; END IF;
  v_tanks := mes_batch_tanks(p->>'batch_id');
  PERFORM 1 FROM production_tank WHERE id = ANY(v_tanks || ARRAY[p->>'tank_id']) ORDER BY id FOR UPDATE;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id';
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR NO KEY UPDATE;   -- 18/11 (c): chờ lượt cấp / huỷ cấp đang chạy (giữ FOR SHARE qua mes_open_batch_wh)
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:BATCH_CANCELLED|Mẻ đã huỷ'; END IF;
  IF b.qa_status = 'REJECTED' THEN RAISE EXCEPTION 'MESERR:QA_REJECTED|Lô % đã bị QA loại — không nạp vào bồn', b.batch_code; END IF;
  IF b.warehouse_id <> t.warehouse_id THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Bồn % không thuộc kho của mẻ', t.code; END IF;
  v_tanks := mes_batch_tanks(b.id);
  IF cardinality(v_tanks) > 0 AND NOT (t.id = ANY(v_tanks)) THEN
    RAISE EXCEPTION 'MESERR:WRONG_TANK|Mẻ % đặt bồn %, không phải bồn % — đổi bồn ở trang mẻ trước khi nạp', b.batch_code,
      (SELECT string_agg(x.code, ', ' ORDER BY bt.sort_order) FROM production_batch_tank bt JOIN production_tank x ON x.id = bt.tank_id WHERE bt.batch_id = b.id), t.code;
  END IF;
  IF cardinality(v_tanks) = 0 THEN v_tanks := ARRAY[t.id]; END IF;
  v_gate := mes_batch_gate(b.id);
  IF jsonb_array_length(v_gate->'fill_blockers') > 0 THEN
    RAISE EXCEPTION 'MESERR:NOT_READY|Chưa nạp bồn được: %', (SELECT string_agg(x, ' · ') FROM jsonb_array_elements_text(v_gate->'fill_blockers') x);
  END IF;
  SELECT coalesce(b.hold_hours, tank_hold_hours) INTO v_hold FROM "Material" WHERE id = b.material_id;
  v_n := cardinality(v_tanks);
  v_each := round(v_qty / v_n, 3);
  FOREACH tid IN ARRAY v_tanks LOOP
    v_i := v_i + 1;
    v_share := CASE WHEN v_i = 1 THEN v_qty - v_each * (v_n - 1) ELSE v_each END;
    IF v_share <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Lượng % quá nhỏ để chia cho % bồn', v_qty, v_n; END IF;
    SELECT * INTO t FROM production_tank WHERE id = tid;
    IF NOT t.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', t.code; END IF;
    SELECT m.material_code INTO v_other
      FROM tank_lot l JOIN production_batch ob ON ob.id = l.batch_id JOIN "Material" m ON m.id = coalesce(l.material_id, ob.material_id)
     WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND coalesce(l.material_id, ob.material_id) <> b.material_id LIMIT 1;
    IF v_other IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đang chứa mã % — không trộn mã bán thành phẩm khác vào cùng bồn', t.code, v_other;
    END IF;
    SELECT COALESCE(sum(qty_remaining), 0) INTO v_cur FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE';
    IF v_cur + v_share > t.capacity THEN
      RAISE EXCEPTION 'MESERR:OVER_CAPACITY|Bồn % chỉ còn chỗ cho % % (sức chứa %, đang chứa %) — phần chia cho bồn này là %', t.code, t.capacity - v_cur, t.unit, t.capacity, v_cur, v_share;
    END IF;
    SELECT id INTO v_lot FROM tank_lot WHERE tank_id = t.id AND batch_id = b.id AND status = 'ACTIVE' FOR UPDATE;
    IF v_lot IS NULL THEN
      v_lot := gen_random_uuid()::text;
      INSERT INTO tank_lot (id, tank_id, batch_id, qty_in, qty_remaining, filled_at, expires_at, status, node_id, material_id, qa_status, created_at, updated_at)
      VALUES (v_lot, t.id, b.id, v_share, v_share, now(), CASE WHEN v_hold IS NOT NULL THEN now() + make_interval(hours => v_hold) END, 'ACTIVE',
              CASE WHEN b.route_graph IS NOT NULL THEN mes_route_match(b.route_graph, NULL, b.part, t.id) END, b.material_id, 'HOLD', now(), now());
    ELSE
      UPDATE tank_lot SET qty_in = qty_in + v_share, qty_remaining = qty_remaining + v_share, updated_at = now() WHERE id = v_lot;
    END IF;
    INSERT INTO tank_movement (id, tank_id, tank_lot_id, batch_id, kind, qty, created_by, created_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, t.id, v_lot, b.id, 'FILL', v_share, p->>'actor_id', p->>'actor_name', now(), now());
    UPDATE production_tank SET updated_at = now() WHERE id = t.id;   -- tín hiệu realtime cho màn Bồn
    v_out := v_out || jsonb_build_object('tank_id', t.id, 'tank_code', t.code, 'qty', v_share, 'tank_lot_id', v_lot, 'content', v_cur + v_share, 'capacity', t.capacity);
  END LOOP;
  RETURN jsonb_build_object('tank_lot_id', v_out->0->>'tank_lot_id', 'content', (v_out->0->>'content')::numeric, 'capacity', (v_out->0->>'capacity')::numeric,
                            'tanks', v_out, 'qty', v_qty);
END $function$;

-- chuyển chặng: vào bồn HOÀ CHUNG thì lô của mẻ dịch mang mã BTP CHA của mã dịch (mẻ dịch đứng riêng, không cần gắn mẻ BTP)
CREATE OR REPLACE FUNCTION public.mes_tank_transfer(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  a         record;
  b         record;
  l         record;
  part      jsonb;
  pl        jsonb;
  n         jsonb;
  v_qty     numeric := (p->>'qty')::numeric;
  v_off     boolean := coalesce((p->>'off_route')::boolean, false);
  v_machine text := nullif(left(upper(btrim(coalesce(p->>'machine_code', ''))), 20), '');
  v_reason  text := nullif(left(btrim(coalesce(p->>'reason', '')), 500), '');
  v_plan    jsonb := '{}'::jsonb;
  v_isoff   boolean := false;
  v_need    text := NULL;
  v_node    text;
  v_newmat  text;
  v_newqa   text;
  v_cur     numeric;
  v_other   text;
  v_mat     text;
  v_nmat    integer;
  v_take    jsonb;
  v_lot     text;
BEGIN
  IF p->>'from_tank_id' = p->>'to_tank_id' THEN RAISE EXCEPTION 'MESERR:SAME_TANK|Chọn hai bồn khác nhau'; END IF;
  -- khoá hai bồn theo thứ tự id ⇒ hai lệnh chuyển ngược chiều không khoá chéo nhau
  PERFORM 1 FROM production_tank WHERE id IN (p->>'from_tank_id', p->>'to_tank_id') ORDER BY id FOR UPDATE;
  SELECT * INTO a FROM production_tank WHERE id = p->>'from_tank_id';
  SELECT * INTO b FROM production_tank WHERE id = p->>'to_tank_id';
  IF a.id IS NULL OR b.id IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  IF NOT b.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', b.code; END IF;
  IF a.warehouse_id <> b.warehouse_id THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Hai bồn phải cùng một kho'; END IF;
  IF a.unit <> b.unit THEN RAISE EXCEPTION 'MESERR:UNIT|Hai bồn khác đơn vị (% / %)', a.unit, b.unit; END IF;
  -- từng lô đang trong bồn nguồn: chặng đích · mã hiệu lực · kết luận QA mang theo
  FOR l IN SELECT tl.id, tl.node_id, tl.qa_status, coalesce(tl.material_id, pb.material_id) AS mat, pb.route_graph, pb.part, pb.parent_batch_id,
                  pb.material_id AS bmat, pb.batch_code
             FROM tank_lot tl JOIN production_batch pb ON pb.id = tl.batch_id
            WHERE tl.tank_id = a.id AND tl.status = 'ACTIVE' AND tl.qty_remaining > 0 LOOP
    v_newmat := l.mat; v_newqa := l.qa_status; v_node := NULL;
    IF l.route_graph IS NOT NULL THEN
      IF l.node_id IS NOT NULL THEN v_node := mes_route_match(l.route_graph, l.node_id, l.part, b.id); END IF;
      IF v_node IS NULL THEN
        IF NOT v_off THEN
          RAISE EXCEPTION 'MESERR:OFF_ROUTE|Bồn % không phải chặng kế tiếp của lô % (đang ở chặng "%") — chọn bồn đúng chặng', b.code, l.batch_code,
            coalesce(mes_route_node(l.route_graph, l.node_id)->>'name', 'ngoài quy trình');
        END IF;
        v_isoff := true;
        v_node := mes_route_any(l.route_graph, b.id);
      ELSE
        n := mes_route_node(l.route_graph, l.node_id);
        IF coalesce((n->>'qa')::boolean, false) AND l.qa_status <> 'RELEASED' AND NOT v_off THEN
          RAISE EXCEPTION 'MESERR:QA_STEP|Chặng "%" cần QA đạt mới chuyển tiếp — lô % %', coalesce(n->>'name', ''), l.batch_code,
            CASE WHEN l.qa_status = 'REJECTED' THEN 'bị QA loại' ELSE 'chưa có kết luận QA' END;
        END IF;
        v_need := coalesce(v_need, mes_route_machine(l.route_graph, l.node_id, v_node));
      END IF;
      n := mes_route_node(l.route_graph, v_node);
      IF n IS NOT NULL THEN
        IF n->>'branch' = 'MIX' THEN
          v_newmat := CASE WHEN l.part = 'DICH' THEN coalesce((SELECT dm.dich_parent_id FROM "Material" dm WHERE dm.id = l.bmat), l.bmat) ELSE l.bmat END;
        END IF;
        IF coalesce((n->>'qa')::boolean, false) THEN v_newqa := 'HOLD'; END IF;   -- chặng đích cần QA ⇒ tới nơi về "chờ QA"
      END IF;
    END IF;
    v_plan := v_plan || jsonb_build_object(l.id, jsonb_build_object('node', v_node, 'mat', v_newmat, 'qa', v_newqa));
  END LOOP;
  IF v_isoff AND v_reason IS NULL THEN RAISE EXCEPTION 'MESERR:REASON|Chuyển ngoài quy trình phải ghi lý do'; END IF;
  IF v_need IS NOT NULL AND v_machine IS NULL AND NOT v_isoff THEN
    RAISE EXCEPTION 'MESERR:MACHINE|Đường chuyển này đi qua máy % — chọn máy đã dùng', v_need;
  END IF;
  SELECT count(DISTINCT x.value->>'mat'), min(x.value->>'mat') INTO v_nmat, v_mat FROM jsonb_each(v_plan) x;
  IF v_nmat > 1 THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đang chứa hai mã khác nhau — không chuyển chung sang bồn % được', a.code, b.code; END IF;
  SELECT m.material_code INTO v_other FROM tank_lot l2 JOIN production_batch ob ON ob.id = l2.batch_id
    JOIN "Material" m ON m.id = coalesce(l2.material_id, ob.material_id)
   WHERE l2.tank_id = b.id AND l2.status = 'ACTIVE' AND coalesce(l2.material_id, ob.material_id) <> v_mat LIMIT 1;
  IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đang chứa mã % — không trộn mã khác', b.code, v_other; END IF;
  -- 25/11 (B6): bồn đích đã đặt cho mẻ CHƯA NẠP mang mã khác ⇒ chặn, như lúc mở mẻ
  SELECT x.batch_code INTO v_other FROM mes_tank_incoming(ARRAY[b.id]) x WHERE x.material_id <> v_mat LIMIT 1;
  IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đã đặt cho mẻ % (mã khác) — chọn bồn khác', b.code, v_other; END IF;
  SELECT COALESCE(sum(qty_remaining), 0) INTO v_cur FROM tank_lot WHERE tank_id = b.id AND status = 'ACTIVE';
  IF v_cur + v_qty > b.capacity THEN
    RAISE EXCEPTION 'MESERR:OVER_CAPACITY|Bồn % chỉ còn chỗ cho % %', b.code, b.capacity - v_cur, b.unit;
  END IF;
  v_take := mes_tank_take(jsonb_build_object('tank_id', a.id, 'qty', v_qty, 'kind', 'TRANSFER_OUT', 'ref_tank_id', b.id,
              'reason', v_reason, 'machine_code', v_machine, 'off_route', v_isoff, 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  FOR part IN SELECT * FROM jsonb_array_elements(v_take->'parts') LOOP
    pl := v_plan->(part->>'lot_id');
    SELECT id INTO v_lot FROM tank_lot WHERE tank_id = b.id AND batch_id = part->>'batch_id' AND status = 'ACTIVE' FOR UPDATE;
    IF v_lot IS NULL THEN
      v_lot := gen_random_uuid()::text;
      INSERT INTO tank_lot (id, tank_id, batch_id, qty_in, qty_remaining, filled_at, expires_at, status, node_id, material_id, qa_status, created_at, updated_at)
      VALUES (v_lot, b.id, part->>'batch_id', (part->>'qty')::numeric, (part->>'qty')::numeric,
              (part->>'filled_at')::timestamptz, nullif(part->>'expires_at', '')::timestamptz, 'ACTIVE',
              pl->>'node', pl->>'mat', coalesce(pl->>'qa', 'HOLD'), now(), now());
    ELSE
      UPDATE tank_lot SET qty_in = qty_in + (part->>'qty')::numeric, qty_remaining = qty_remaining + (part->>'qty')::numeric,
             -- trộn với phần cũ hơn ⇒ hạn lưu theo phần CŨ NHẤT (đi kèm sớm nhất)
             filled_at = LEAST(filled_at, (part->>'filled_at')::timestamptz),
             expires_at = CASE WHEN expires_at IS NULL THEN nullif(part->>'expires_at', '')::timestamptz
                               WHEN nullif(part->>'expires_at', '') IS NULL THEN expires_at
                               ELSE LEAST(expires_at, (part->>'expires_at')::timestamptz) END,
             node_id = coalesce(pl->>'node', node_id), material_id = coalesce(pl->>'mat', material_id),
             -- phần mới chưa đạt đổ vào phần đã đạt ⇒ cả lô về mức thấp hơn (loại > chờ > đạt)
             qa_status = CASE WHEN qa_status = 'REJECTED' OR pl->>'qa' = 'REJECTED' THEN 'REJECTED'
                              WHEN qa_status = 'HOLD' OR coalesce(pl->>'qa', 'HOLD') = 'HOLD' THEN 'HOLD' ELSE 'RELEASED' END,
             updated_at = now() WHERE id = v_lot;
    END IF;
    INSERT INTO tank_movement (id, tank_id, tank_lot_id, batch_id, kind, qty, ref_tank_id, reason, machine_code, off_route, created_by, created_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, b.id, v_lot, part->>'batch_id', 'TRANSFER_IN', (part->>'qty')::numeric, a.id,
            v_reason, v_machine, v_isoff, p->>'actor_id', p->>'actor_name', now(), now());
  END LOOP;
  UPDATE production_tank SET updated_at = now() WHERE id = b.id;
  RETURN jsonb_build_object('parts', v_take->'parts', 'off_route', v_isoff, 'machine_code', v_machine);
END $function$;

-- huỷ mẻ BTP: mẻ dịch đang gắn được GỠ ra đứng riêng (không còn bắt huỷ mẻ dịch trước)
CREATE OR REPLACE FUNCTION public.mes_batch_cancel(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b        record;
  l        record;
  v_lines  jsonb := COALESCE(p->'lines', '[]'::jsonb);
  v_live   text[];
  v_given  text[];
  v_res    jsonb;
  v_ret    int := 0;
  v_kept   int := 0;
  v_blk    numeric := 0;
  v_reason text := left(btrim(coalesce(p->>'reason', '')), 500);
BEGIN
  IF jsonb_typeof(v_lines) <> 'array' THEN RAISE EXCEPTION 'MESERR:BAD_INPUT|lines phải là danh sách'; END IF;
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_STATUS|Mẻ đang ở trạng thái %', b.status; END IF;
  IF EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id) THEN
    RAISE EXCEPTION 'MESERR:BATCH_HAS_TANK|Mẻ đã nạp bồn — không huỷ được; phần trong bồn xả bỏ ở trang Bồn';
  END IF;
  SELECT COALESCE(array_agg(id ORDER BY id), '{}') INTO v_live FROM batch_consumption WHERE batch_id = b.id AND reversed_at IS NULL;
  SELECT COALESCE(array_agg(x->>'consumption_id' ORDER BY x->>'consumption_id'), '{}') INTO v_given FROM jsonb_array_elements(v_lines) x;
  IF v_live IS DISTINCT FROM v_given THEN
    RAISE EXCEPTION 'MESERR:LINES_CHANGED|Nguyên liệu đã cấp của mẻ vừa thay đổi (có người cấp / huỷ cấp) — tải lại rồi huỷ mẻ';
  END IF;
  IF cardinality(v_live) > 0 AND length(v_reason) = 0 THEN RAISE EXCEPTION 'MESERR:REASON|Nhập lý do huỷ mẻ'; END IF;
  FOR l IN SELECT x->>'consumption_id' AS cid, NULLIF(x->>'qty_block', '')::numeric AS blk FROM jsonb_array_elements(v_lines) x LOOP
    v_res := mes_consume_reverse_line(l.cid, 'Huỷ mẻ ' || b.batch_code || ': ' || v_reason, l.blk, true, 'BATCH_CANCEL',
                                      p->>'actor_id', p->>'actor_name');
    IF (v_res->>'kept')::boolean THEN v_kept := v_kept + 1;
    ELSE v_ret := v_ret + 1; v_blk := v_blk + COALESCE((v_res->>'blocked')::numeric, 0); END IF;
  END LOOP;
  UPDATE production_batch SET status = 'CANCELLED', cancel_reason = NULLIF(v_reason, ''), cancelled_at = clock_timestamp(),
         cancelled_by = p->>'actor_id', cancelled_by_name = p->>'actor_name', updated_at = now()
   WHERE id = b.id;
  UPDATE production_batch SET parent_batch_id = NULL, updated_at = now() WHERE parent_batch_id = b.id AND status <> 'CANCELLED';
  RETURN jsonb_build_object('id', b.id, 'status', 'CANCELLED', 'reversed', v_ret, 'kept', v_kept, 'blocked', v_blk);
END $function$;

-- lưu quy trình: bỏ ràng buộc "sơ đồ có nhánh Dịch ⇔ mã có mã dịch kèm theo" (mã dịch nay là mã con, mẻ dịch mở riêng)
CREATE OR REPLACE FUNCTION public.mes_route_save(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id    text := nullif(p->>'id', '');
  v_name  text := btrim(coalesce(p->>'name', ''));
  v_graph jsonb := p->'graph';
  v_bad   text;
  n       jsonb;
BEGIN
  IF v_name = '' THEN RAISE EXCEPTION 'MESERR:NAME|Đặt tên cho quy trình'; END IF;
  IF jsonb_typeof(v_graph->'nodes') <> 'array' OR jsonb_typeof(v_graph->'edges') <> 'array' THEN RAISE EXCEPTION 'MESERR:BAD_INPUT|Sơ đồ không hợp lệ'; END IF;
  -- loại bồn phải còn trong danh mục; bồn ghim phải đúng loại của ô
  FOR n IN SELECT * FROM jsonb_array_elements(v_graph->'nodes') LOOP
    CONTINUE WHEN n->>'kind' = 'fill';
    IF NOT EXISTS (SELECT 1 FROM production_tank_type tt WHERE tt.code = n->>'type') THEN
      RAISE EXCEPTION 'MESERR:ROUTE_INVALID|Ô "%" dùng loại bồn không còn trong danh mục', coalesce(n->>'name', n->>'id');
    END IF;
    SELECT t.code INTO v_bad FROM jsonb_array_elements_text(coalesce(n->'tank_ids', '[]'::jsonb)) x(tid)
      LEFT JOIN production_tank t ON t.id = x.tid
     WHERE t.id IS NULL OR t.tank_type IS DISTINCT FROM n->>'type' LIMIT 1;
    IF FOUND THEN RAISE EXCEPTION 'MESERR:ROUTE_INVALID|Ô "%": bồn % không thuộc loại bồn của ô', coalesce(n->>'name', n->>'id'), coalesce(v_bad, '(đã xoá)'); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM production_route r WHERE lower(btrim(r.name)) = lower(v_name) AND r.id IS DISTINCT FROM v_id) THEN
    RAISE EXCEPTION 'MESERR:DUPLICATE|Đã có quy trình tên "%"', v_name;
  END IF;
  IF v_id IS NOT NULL THEN
    PERFORM 1 FROM production_route WHERE id = v_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy quy trình'; END IF;
    IF p ? 'is_active' AND NOT coalesce((p->>'is_active')::boolean, true) AND EXISTS (SELECT 1 FROM production_material_route WHERE route_id = v_id) THEN
      RAISE EXCEPTION 'MESERR:ROUTE_IN_USE|Quy trình đang gán cho mã bán thành phẩm — gỡ khỏi các mã rồi mới ngừng dùng';
    END IF;
    UPDATE production_route SET name = v_name, graph = v_graph, note = nullif(btrim(coalesce(p->>'note', '')), ''),
           is_active = CASE WHEN p ? 'is_active' THEN (p->>'is_active')::boolean ELSE is_active END,
           updated_by_name = p->>'actor_name', updated_at = now()
     WHERE id = v_id;
  ELSE
    v_id := gen_random_uuid()::text;
    INSERT INTO production_route (id, name, graph, note, is_active, updated_by_name, created_at, updated_at)
    VALUES (v_id, v_name, v_graph, nullif(btrim(coalesce(p->>'note', '')), ''), true, p->>'actor_name', now(), now());
  END IF;
  RETURN (SELECT to_jsonb(r) FROM production_route r WHERE r.id = v_id);
END $function$;

-- danh sách mẻ: kèm tỷ lệ lít của mẻ + mã lô mẻ BTP mà mẻ dịch gắn vào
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
             'machine_code', b.machine_code, 'shift', b.shift, 'cycle', b.cycle, 'batch_no', b.batch_no, 'tank_id', b.tank_id, 'tank_code', tk.code,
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
