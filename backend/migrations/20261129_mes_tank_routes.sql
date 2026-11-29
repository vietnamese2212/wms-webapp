-- MES — LOẠI BỒN · QUY TRÌNH BỒN THEO MÃ BTP · MẺ NHIỀU BỒN · PHIẾU BASE / DỊCH (29/11 — user chốt qua ảnh viết tay + bảng 19 tình huống).
--
-- User: "Bồn ko chỉ đơn giản là kê khai, nó sẽ có loại bồn — và mỗi mã bán thành phẩm sẽ có quy trình sử dụng bồn khác nhau";
--       "Mã dịch là mã kèm theo của BTP nếu BTP đó có dịch … 1 lần chế biến, QA sẽ nhận được tối đa 2 phiếu chế biến cho 1 mẻ";
--       "1 Mẻ chế biến sẽ được phép khai nhiều bồn, và số lượng đưa vào các bồn hãy tính là chia đều";
--       "tạo ra các quy trình giữa các bồn theo hướng kéo thả … đặt tên … 1 mã có thể có nhiều quy trình, thiết lập quy trình nào là mặc định".
-- Ba câu user chọn: mã lô mẻ nhiều bồn = mã bồn trộn Base ĐẦU TIÊN · hai phiếu DUYỆT RIÊNG · bồn hoà chung thiếu một nhánh mà rót = CẢNH BÁO.
--
-- Mô hình:
--   • production_tank_type — danh mục loại bồn (tự thêm); production_tank.tank_type.
--   • production_route — sơ đồ có tên; graph = { nodes: [{id, kind 'tank'|'fill', name, type, branch 'BASE'|'DICH'|'MIX', tank_ids[], qa, x, y}],
--     edges: [{from, to, machine}] }. Máy (UHT) nằm TRÊN mũi tên. Kiểm sơ đồ + tính nhánh ở backend (utils/tankRoute.ts, có test).
--   • production_material_route — mã BTP ⇄ quy trình, một mặc định. Material.companion_material_id = mã DỊCH kèm theo.
--   • MỘT PHIẾU = MỘT dòng production_batch (part BASE / DICH). Phiếu Dịch trỏ parent_batch_id về phiếu Base, cùng chu kỳ + số mẻ, mã lô
--     = mã lô Base + "-D" ⇒ duyệt · cấp NVL · tem · check đổ bồn · nạp của TỪNG phiếu dùng lại nguyên các hàm đang có.
--   • production_batch_tank — các bồn mẻ khai (production_batch.tank_id = bồn ĐẦU TIÊN, nuôi mã lô và các báo cáo cũ).
--   • tank_lot.node_id (lô đang ở chặng nào) · material_id (mã hiệu lực — vào chặng hoà chung thì Dịch mang mã BTP) · qa_status (QA theo bồn).
--   • Mẻ giữ BẢN SƠ ĐỒ lúc mở (production_batch.route_graph). Mẻ không quy trình (mã chưa khai) chạy như trước.

BEGIN;

-- ═══ 1. BẢNG ════════════════════════════════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.production_tank_type (
  code            text PRIMARY KEY CHECK (code ~ '^[A-Z0-9][A-Z0-9_]{0,19}$'),
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  sort_order      integer NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.production_tank_type ENABLE ROW LEVEL SECURITY;
INSERT INTO public.production_tank_type (code, name, sort_order) VALUES
  ('TRON', 'Trộn', 10), ('DEM', 'Đệm', 20), ('U', 'Ủ', 30), ('LENMEN', 'Lên men', 40), ('SAULM', 'Sau lên men', 50), ('ASEP', 'Asep', 60)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.production_tank ADD COLUMN IF NOT EXISTS tank_type text REFERENCES public.production_tank_type(code);

CREATE TABLE IF NOT EXISTS public.production_route (
  id              text PRIMARY KEY,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  graph           jsonb NOT NULL,
  note            text CHECK (note IS NULL OR length(note) <= 500),
  is_active       boolean NOT NULL DEFAULT true,
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_production_route_name ON public.production_route (lower(btrim(name)));
ALTER TABLE public.production_route ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.production_material_route (
  material_id text NOT NULL REFERENCES public."Material"(id) ON DELETE CASCADE,
  route_id    text NOT NULL REFERENCES public.production_route(id),
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (material_id, route_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_material_route_default ON public.production_material_route (material_id) WHERE is_default;
CREATE INDEX IF NOT EXISTS idx_material_route_route ON public.production_material_route (route_id);
ALTER TABLE public.production_material_route ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."Material" ADD COLUMN IF NOT EXISTS companion_material_id text REFERENCES public."Material"(id);

ALTER TABLE public.production_batch
  ADD COLUMN IF NOT EXISTS part            text NOT NULL DEFAULT 'BASE' CHECK (part IN ('BASE', 'DICH')),
  ADD COLUMN IF NOT EXISTS parent_batch_id text REFERENCES public.production_batch(id),
  ADD COLUMN IF NOT EXISTS route_id        text REFERENCES public.production_route(id),
  ADD COLUMN IF NOT EXISTS route_name      text,
  ADD COLUMN IF NOT EXISTS route_graph     jsonb;
DO $c$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'production_batch_part_parent_chk') THEN
    ALTER TABLE public.production_batch ADD CONSTRAINT production_batch_part_parent_chk CHECK ((part = 'DICH') = (parent_batch_id IS NOT NULL));
  END IF;
END $c$;
CREATE INDEX IF NOT EXISTS idx_prod_batch_parent ON public.production_batch (parent_batch_id) WHERE parent_batch_id IS NOT NULL;
-- số mẻ của chu kỳ: phiếu Base và phiếu Dịch dùng CHUNG số mẻ ⇒ khoá duy nhất thêm `part`
DROP INDEX IF EXISTS public.production_batch_cycle_no_uq;
CREATE UNIQUE INDEX production_batch_cycle_no_uq ON public.production_batch (warehouse_id, cycle, batch_no, part)
  WHERE ((status <> 'CANCELLED'::text) AND (batch_no IS NOT NULL));

CREATE TABLE IF NOT EXISTS public.production_batch_tank (
  batch_id   text NOT NULL REFERENCES public.production_batch(id) ON DELETE CASCADE,
  tank_id    text NOT NULL REFERENCES public.production_tank(id),
  sort_order integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, tank_id)
);
CREATE INDEX IF NOT EXISTS idx_prod_batch_tank_tank ON public.production_batch_tank (tank_id);
ALTER TABLE public.production_batch_tank ENABLE ROW LEVEL SECURITY;
INSERT INTO public.production_batch_tank (batch_id, tank_id, sort_order)
SELECT b.id, b.tank_id, 1 FROM public.production_batch b WHERE b.tank_id IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE public.tank_lot
  ADD COLUMN IF NOT EXISTS node_id     text,
  ADD COLUMN IF NOT EXISTS material_id text REFERENCES public."Material"(id),
  ADD COLUMN IF NOT EXISTS qa_status   text NOT NULL DEFAULT 'HOLD' CHECK (qa_status IN ('HOLD', 'RELEASED', 'REJECTED'));
UPDATE public.tank_lot l SET material_id = b.material_id, qa_status = b.qa_status
  FROM public.production_batch b WHERE b.id = l.batch_id AND l.material_id IS NULL;

ALTER TABLE public.tank_movement
  ADD COLUMN IF NOT EXISTS machine_code text CHECK (machine_code IS NULL OR length(machine_code) <= 20),
  ADD COLUMN IF NOT EXISTS off_route    boolean NOT NULL DEFAULT false;

DO $rt$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['production_tank_type', 'production_route', 'production_material_route', 'production_batch_tank'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_wms_notify' AND tgrelid = ('public.' || t)::regclass) THEN
      EXECUTE format('CREATE TRIGGER trg_wms_notify AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.wms_notify_change()', t);
    END IF;
  END LOOP;
END $rt$;

-- ═══ 2. HÀM ĐỌC SƠ ĐỒ (một chỗ cho luật "bồn này có đúng chặng không") ══════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.mes_route_node(p_graph jsonb, p_node text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $f$
  SELECT n FROM jsonb_array_elements(coalesce(p_graph->'nodes', '[]'::jsonb)) n WHERE n->>'id' = p_node LIMIT 1
$f$;

-- Chặng mà bồn `p_tank` khớp: p_from NULL ⇒ CHẶNG ĐẦU của nhánh p_part (ô không có mũi tên vào); có p_from ⇒ ô ngay SAU p_from.
-- Khớp = đúng loại bồn VÀ (ô không ghim bồn nào HOẶC bồn nằm trong danh sách ghim). Ô có ghim được ưu tiên.
CREATE OR REPLACE FUNCTION public.mes_route_match(p_graph jsonb, p_from text, p_part text, p_tank text) RETURNS text
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  SELECT n->>'id'
    FROM production_tank t, jsonb_array_elements(coalesce(p_graph->'nodes', '[]'::jsonb)) n
   WHERE t.id = p_tank AND coalesce(n->>'kind', 'tank') = 'tank' AND n->>'type' = t.tank_type
     AND (jsonb_array_length(coalesce(n->'tank_ids', '[]'::jsonb)) = 0 OR (n->'tank_ids') ? t.id)
     AND CASE WHEN p_from IS NULL
              THEN n->>'branch' = p_part
                   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_graph->'edges', '[]'::jsonb)) e WHERE e->>'to' = n->>'id')
              ELSE EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_graph->'edges', '[]'::jsonb)) e WHERE e->>'from' = p_from AND e->>'to' = n->>'id') END
   ORDER BY (jsonb_array_length(coalesce(n->'tank_ids', '[]'::jsonb)) = 0), n->>'id'
   LIMIT 1
$f$;

-- Chuyển NGOÀI quy trình: lô đáp xuống ô nào của sơ đồ khớp bồn đích (không xét mũi tên); không ô nào khớp ⇒ NULL.
CREATE OR REPLACE FUNCTION public.mes_route_any(p_graph jsonb, p_tank text) RETURNS text
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  SELECT n->>'id'
    FROM production_tank t, jsonb_array_elements(coalesce(p_graph->'nodes', '[]'::jsonb)) n
   WHERE t.id = p_tank AND coalesce(n->>'kind', 'tank') = 'tank' AND n->>'type' = t.tank_type
     AND (jsonb_array_length(coalesce(n->'tank_ids', '[]'::jsonb)) = 0 OR (n->'tank_ids') ? t.id)
   ORDER BY (jsonb_array_length(coalesce(n->'tank_ids', '[]'::jsonb)) = 0), n->>'id'
   LIMIT 1
$f$;

CREATE OR REPLACE FUNCTION public.mes_route_machine(p_graph jsonb, p_from text, p_to text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $f$
  SELECT nullif(btrim(coalesce(e->>'machine', '')), '') FROM jsonb_array_elements(coalesce(p_graph->'edges', '[]'::jsonb)) e
   WHERE e->>'from' = p_from AND e->>'to' = p_to LIMIT 1
$f$;

-- Chặng CUỐI = ô có mũi tên tới ô "Rót".
CREATE OR REPLACE FUNCTION public.mes_route_final(p_graph jsonb, p_node text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $f$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(coalesce(p_graph->'edges', '[]'::jsonb)) e
      JOIN jsonb_array_elements(coalesce(p_graph->'nodes', '[]'::jsonb)) n ON n->>'id' = e->>'to'
     WHERE e->>'from' = p_node AND n->>'kind' = 'fill')
$f$;

CREATE OR REPLACE FUNCTION public.mes_route_has_dich(p_graph jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $f$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_graph->'nodes', '[]'::jsonb)) n WHERE n->>'branch' = 'DICH')
$f$;

CREATE OR REPLACE FUNCTION public.mes_batch_tanks(p_batch text) RETURNS text[]
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  SELECT coalesce(array_agg(bt.tank_id ORDER BY bt.sort_order, bt.tank_id), '{}'::text[]) FROM production_batch_tank bt WHERE bt.batch_id = p_batch
$f$;

-- ═══ 3. CÀI ĐẶT: lưu quy trình · gán quy trình cho mã BTP ═══════════════════════════════════════════════════════════════
-- p: { id?, name, graph (đã kiểm + tính nhánh ở backend), note, is_active, actor_name }
CREATE OR REPLACE FUNCTION public.mes_route_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE
  v_id    text := nullif(p->>'id', '');
  v_name  text := btrim(coalesce(p->>'name', ''));
  v_graph jsonb := p->'graph';
  v_dich  boolean := mes_route_has_dich(p->'graph');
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
    -- mã đang gán: sơ đồ có nhánh Dịch ⇔ mã có mã dịch kèm theo
    SELECT m.material_code INTO v_bad FROM production_material_route mr JOIN "Material" m ON m.id = mr.material_id
     WHERE mr.route_id = v_id AND (m.companion_material_id IS NOT NULL) <> v_dich LIMIT 1;
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:ROUTE_IN_USE|Quy trình đang gán cho mã % — mã này % mã dịch kèm theo nên sơ đồ % nhánh Dịch', v_bad,
        CASE WHEN v_dich THEN 'không có' ELSE 'có' END, CASE WHEN v_dich THEN 'không được có' ELSE 'phải có' END;
    END IF;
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
END $f$;

-- p: { material_id, companion_material_id (null = không có dịch), routes: [{route_id, is_default}], actor_name }
CREATE OR REPLACE FUNCTION public.mes_material_routes_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE
  m      record;
  c      record;
  v_comp text := nullif(p->>'companion_material_id', '');
  v_rts  jsonb := coalesce(p->'routes', '[]'::jsonb);
  v_n    int;
  v_def  int;
  v_bad  text;
BEGIN
  IF jsonb_typeof(v_rts) <> 'array' THEN RAISE EXCEPTION 'MESERR:BAD_INPUT|routes phải là danh sách'; END IF;
  SELECT * INTO m FROM "Material" WHERE id = p->>'material_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mã hàng'; END IF;
  IF NOT coalesce(m.is_semi_finished, false) THEN RAISE EXCEPTION 'MESERR:KIND|Mã % chưa bật cờ Bán thành phẩm', m.material_code; END IF;
  IF v_comp IS NOT NULL THEN
    IF v_comp = m.id THEN RAISE EXCEPTION 'MESERR:SELF|Mã dịch kèm theo không thể là chính mã này'; END IF;
    SELECT * INTO c FROM "Material" WHERE id = v_comp;
    IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mã dịch'; END IF;
    IF NOT coalesce(c.is_semi_finished, false) THEN RAISE EXCEPTION 'MESERR:KIND|Mã dịch % chưa bật cờ Bán thành phẩm (bật ở Mã hàng để khai được định mức)', c.material_code; END IF;
    IF upper(coalesce(c.base_unit, '')) <> upper(coalesce(m.base_unit, '')) THEN
      RAISE EXCEPTION 'MESERR:UNIT|Mã dịch % tính theo %, mã % tính theo % — hai mã hoà chung một bồn nên phải cùng đơn vị', c.material_code,
        coalesce(c.base_unit, '(trống)'), m.material_code, coalesce(m.base_unit, '(trống)');
    END IF;
    IF c.companion_material_id IS NOT NULL THEN RAISE EXCEPTION 'MESERR:KIND|Mã % đang có mã dịch riêng — không dùng làm mã dịch của mã khác được', c.material_code; END IF;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE coalesce((x->>'is_default')::boolean, false)) INTO v_n, v_def FROM jsonb_array_elements(v_rts) x;
  IF v_n <> (SELECT count(DISTINCT x->>'route_id') FROM jsonb_array_elements(v_rts) x) THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Một quy trình bị chọn hai lần'; END IF;
  IF v_n > 0 AND v_def <> 1 THEN RAISE EXCEPTION 'MESERR:DEFAULT|Chọn đúng MỘT quy trình mặc định'; END IF;
  SELECT coalesce(r.name, x->>'route_id') INTO v_bad FROM jsonb_array_elements(v_rts) x LEFT JOIN production_route r ON r.id = x->>'route_id'
   WHERE r.id IS NULL OR NOT r.is_active LIMIT 1;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Quy trình "%" không còn dùng', v_bad; END IF;
  SELECT r.name INTO v_bad FROM jsonb_array_elements(v_rts) x JOIN production_route r ON r.id = x->>'route_id'
   WHERE mes_route_has_dich(r.graph) <> (v_comp IS NOT NULL) LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình "%" % nhánh Dịch, còn mã % % mã dịch kèm theo — chọn quy trình khác hoặc khai lại mã dịch', v_bad,
      CASE WHEN v_comp IS NULL THEN 'có' ELSE 'không có' END, m.material_code, CASE WHEN v_comp IS NULL THEN 'không có' ELSE 'có' END;
  END IF;
  UPDATE "Material" SET companion_material_id = v_comp, updated_at = now() WHERE id = m.id AND companion_material_id IS DISTINCT FROM v_comp;
  DELETE FROM production_material_route WHERE material_id = m.id;
  INSERT INTO production_material_route (material_id, route_id, is_default, created_at, updated_at)
  SELECT m.id, x->>'route_id', coalesce((x->>'is_default')::boolean, false), now(), now() FROM jsonb_array_elements(v_rts) x;
  RETURN jsonb_build_object('material_id', m.id, 'companion_material_id', v_comp, 'routes', v_n);
END $f$;

-- ═══ 4. BỒN GIỮ CHỖ + KIỂM CHỖ ════════════════════════════════════════════════════════════════════════════════════════
-- Mẻ khai NHIỀU bồn: mỗi bồn giữ phần CHIA ĐỀU của lượng kế hoạch.
CREATE OR REPLACE FUNCTION public.mes_tank_incoming(p_tank_ids text[])
 RETURNS TABLE(batch_id text, tank_id text, material_id text, material_code text, short_name text, batch_code text, cycle text, batch_no integer, planned_qty numeric, shift text, created_at timestamp with time zone)
 LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  SELECT ob.id, bt.tank_id, ob.material_id, m.material_code, m.short_name, ob.batch_code, ob.cycle, ob.batch_no,
         CASE WHEN ob.planned_qty IS NULL THEN NULL
              ELSE round(ob.planned_qty / greatest((SELECT count(*) FROM production_batch_tank z WHERE z.batch_id = ob.id), 1), 3) END,
         ob.shift, ob.created_at
    FROM production_batch_tank bt
    JOIN production_batch ob ON ob.id = bt.batch_id
    LEFT JOIN "Material" m ON m.id = ob.material_id
   WHERE bt.tank_id = ANY(p_tank_ids) AND ob.status = 'OPEN' AND ob.first_filled_at IS NULL
   ORDER BY ob.created_at
$function$;

CREATE OR REPLACE FUNCTION public.mes_tank_room_check(p_tank text, p_wh text, p_material text, p_planned numeric, p_exclude text)
 RETURNS numeric LANGUAGE plpgsql STABLE SET search_path TO 'public'
AS $function$
DECLARE t record; v_unit text; v_other text; v_cur numeric; v_res numeric; v_free numeric;
BEGIN
  SELECT * INTO t FROM production_tank WHERE id = p_tank;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  IF t.warehouse_id <> p_wh THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Bồn % không thuộc kho của mẻ', t.code; END IF;
  IF NOT t.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', t.code; END IF;
  SELECT upper(coalesce(base_unit, '')) INTO v_unit FROM "Material" WHERE id = p_material;
  IF v_unit <> t.unit THEN
    RAISE EXCEPTION 'MESERR:UNIT|Bồn % tính theo %, mã bán thành phẩm tính theo % — chọn bồn khác', t.code, t.unit, coalesce(nullif(v_unit, ''), '(trống)');
  END IF;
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

-- Kiểm MỘT danh sách bồn cho một phiếu: khác nhau, ≤ 12, đủ chỗ cho phần chia đều, đúng CHẶNG ĐẦU của nhánh (khi mẻ có quy trình).
CREATE OR REPLACE FUNCTION public.mes_batch_tanks_check(p_tanks text[], p_wh text, p_material text, p_planned numeric, p_exclude text, p_graph jsonb, p_part text, p_route_name text)
 RETURNS void LANGUAGE plpgsql STABLE SET search_path TO 'public'
AS $function$
DECLARE t text; v_n int := coalesce(cardinality(p_tanks), 0); v_share numeric;
BEGIN
  IF v_n = 0 OR p_tanks[1] IS NULL THEN RAISE EXCEPTION 'MESERR:TANK|Chọn bồn cho mẻ'; END IF;
  IF v_n > 12 THEN RAISE EXCEPTION 'MESERR:TANK|Một phiếu khai tối đa 12 bồn'; END IF;
  IF v_n <> (SELECT count(DISTINCT x) FROM unnest(p_tanks) x) THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Một bồn bị chọn hai lần'; END IF;
  v_share := CASE WHEN p_planned IS NULL THEN NULL ELSE round(p_planned / v_n, 3) END;
  FOREACH t IN ARRAY p_tanks LOOP
    PERFORM mes_tank_room_check(t, p_wh, p_material, v_share, p_exclude);
    IF p_graph IS NOT NULL AND mes_route_match(p_graph, NULL, p_part, t) IS NULL THEN
      RAISE EXCEPTION 'MESERR:ROUTE_TANK|Bồn % không thuộc chặng đầu của nhánh % trong quy trình "%" — chọn bồn đúng loại', (SELECT code FROM production_tank WHERE id = t),
        CASE WHEN p_part = 'DICH' THEN 'Dịch' ELSE 'Base' END, coalesce(p_route_name, '');
    END IF;
  END LOOP;
END $function$;

-- ═══ 5. MỞ MẺ ══════════════════════════════════════════════════════════════════════════════════════════════════════════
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
  v_comp   text;
  v_child  jsonb := NULL;
  pb       record;
BEGIN
  IF v_part NOT IN ('BASE', 'DICH') THEN RAISE EXCEPTION 'MESERR:KIND|Loại phiếu không hợp lệ'; END IF;
  -- 27/11 KHÔNG ĐỊNH MỨC: chế độ của KHO lúc lập ⇒ chép vào mẻ (đổi công tắc về sau không đổi mẻ đã lập)
  SELECT coalesce(w.mes_no_norm, false) INTO v_nn FROM "Warehouse" w WHERE w.id = v_wh;
  v_nn := coalesce(v_nn, false);
  IF v_nn AND v_plan IS NULL THEN
    RAISE EXCEPTION 'MESERR:QTY|Nhập lượng % (theo phiếu chế biến)', CASE WHEN v_part = 'DICH' THEN 'phiếu Dịch' ELSE 'mẻ' END;
  END IF;
  IF v_part = 'DICH' THEN
    -- phiếu Dịch đi theo phiếu Base: cùng chu kỳ + số mẻ + quy trình; mã lô = mã lô Base + "-D"
    SELECT * INTO pb FROM production_batch WHERE id = v_parent FOR UPDATE;
    IF NOT FOUND OR pb.part <> 'BASE' THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy phiếu Base của mẻ'; END IF;
    v_cycle := pb.cycle; v_no := pb.batch_no; v_route := pb.route_id; v_rname := pb.route_name; v_graph := pb.route_graph;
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
  END IF;
  PERFORM 1 FROM production_tank WHERE id = ANY(v_tanks) ORDER BY id FOR UPDATE;
  PERFORM mes_batch_tanks_check(v_tanks, v_wh, v_mat, v_plan, NULL, v_graph, v_part, v_rname);
  IF v_part = 'DICH' THEN
    v_code := pb.batch_code || '-D';
  ELSE
    IF v_no IS NULL THEN v_no := mes_next_batch_no(v_wh, v_cycle, v_tanks[1]); END IF;
    v_code := mes_batch_code(v_wh, v_cycle, v_no, v_tanks[1]);   -- 29/11 user chọn: mẻ nhiều bồn ⇒ mã bồn trộn Base ĐẦU TIÊN
  END IF;
  SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = v_wh AND batch_code = v_code;
  IF v_dup = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:CODE_USED|Mã lô % đã dùng cho một mẻ đã huỷ — chọn số mẻ khác', v_code; END IF;
  INSERT INTO production_batch (id, warehouse_id, batch_code, material_id, prod_date, machine_code, shift, cycle, batch_no, tank_id, planned_qty, note,
                                status, qa_status, opened_by, opened_by_name, no_norm, part, parent_batch_id, route_id, route_name, route_graph, created_at, updated_at)
  VALUES (v_id, v_wh, v_code, v_mat, (p->>'prod_date')::date, nullif(p->>'machine_code', ''), nullif(p->>'shift', ''), v_cycle, v_no, v_tanks[1],
          v_plan, nullif(p->>'note', ''), 'OPEN', 'HOLD', p->>'actor_id', p->>'actor_name', v_nn, v_part, v_parent, v_route, v_rname, v_graph, now(), now());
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
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p->'items') x WHERE NOT EXISTS (SELECT 1 FROM "Material" m WHERE m.id = x->>'material_id')) THEN
      RAISE EXCEPTION 'MESERR:NOT_FOUND|Có nguyên liệu không còn trong danh mục';
    END IF;
    DELETE FROM batch_requirement WHERE batch_id = v_id;
    INSERT INTO batch_requirement (id, batch_id, material_id, qty_required, qty_standard, tol_pct, sort_order, updated_at, updated_by)
    SELECT gen_random_uuid()::text, v_id, x.e->>'material_id', NULL, NULL, NULL, x.o::int, now(), p->>'actor_name'
      FROM jsonb_array_elements(p->'items') WITH ORDINALITY x(e, o);
    v_ap := v_ap || jsonb_build_object('count', jsonb_array_length(p->'items'));
  END IF;
  IF v_nn AND NOT EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = v_id AND removed_at IS NULL) THEN
    RAISE EXCEPTION 'MESERR:EMPTY_SHEET|Danh sách NVL của % đang trống — thêm các mã có trên phiếu chế biến', CASE WHEN v_part = 'DICH' THEN 'phiếu Dịch' ELSE 'mẻ' END;
  END IF;
  PERFORM mes_batch_set_forms(jsonb_build_object('batch_id', v_id)
    || CASE WHEN jsonb_typeof(p->'extra_forms') = 'array' THEN jsonb_build_object('forms', p->'extra_forms') ELSE '{}'::jsonb END);
  UPDATE production_tank SET updated_at = now() WHERE id = ANY(v_tanks);   -- sơ đồ bồn thấy ngay phần "đã đặt"
  -- PHIẾU DỊCH (29/11): quy trình có nhánh Dịch ⇒ mẻ có phiếu thứ hai theo công thức của MÃ DỊCH kèm theo, cùng giao dịch
  IF v_part = 'BASE' AND mes_route_has_dich(v_graph) THEN
    SELECT companion_material_id INTO v_comp FROM "Material" WHERE id = v_mat;
    IF v_comp IS NULL THEN RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình "%" có nhánh Dịch nhưng mã này chưa khai mã dịch kèm theo', v_rname; END IF;
    IF p->'dich' IS NULL OR jsonb_typeof(p->'dich') <> 'object' THEN RAISE EXCEPTION 'MESERR:DICH|Mã này có dịch — khai phiếu Dịch (bồn trộn dịch và lượng dịch) cùng lúc mở mẻ'; END IF;
    v_child := mes_batch_create((p->'dich') || jsonb_build_object('warehouse_id', v_wh, 'material_id', v_comp, 'prod_date', p->>'prod_date',
      'machine_code', p->>'machine_code', 'shift', p->>'shift', 'part', 'DICH', 'parent_batch_id', v_id,
      'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  ELSIF v_part = 'BASE' AND jsonb_typeof(p->'dich') = 'object' THEN
    RAISE EXCEPTION 'MESERR:DICH|Quy trình của mẻ không có nhánh Dịch — bỏ phần phiếu Dịch';
  END IF;
  RETURN (SELECT to_jsonb(b) - 'route_graph' FROM production_batch b WHERE b.id = v_id)
    || jsonb_build_object('requirement_count', coalesce((v_ap->>'count')::int, 0), 'dich_id', v_child->>'id');
END $function$;

-- ═══ 6. ĐỔI CHU KỲ / SỐ MẺ / BỒN ══════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.mes_batch_identity(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE
  b       record;
  c       record;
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
  IF b.part = 'DICH' AND (v_cycle IS DISTINCT FROM b.cycle OR v_no IS DISTINCT FROM b.batch_no) THEN
    RAISE EXCEPTION 'MESERR:DICH|Chu kỳ / số mẻ của phiếu Dịch đi theo phiếu Base — sửa ở phiếu Base';
  END IF;
  IF coalesce(cardinality(v_tanks), 0) = 0 OR v_tanks[1] IS NULL THEN RAISE EXCEPTION 'MESERR:TANK|Chọn bồn cho mẻ'; END IF;
  PERFORM 1 FROM production_tank WHERE id = ANY(v_old || v_tanks) ORDER BY id FOR UPDATE;
  IF v_tanks IS DISTINCT FROM v_old THEN
    PERFORM mes_batch_tanks_check(v_tanks, b.warehouse_id, b.material_id, b.planned_qty, b.id, b.route_graph, b.part, b.route_name);
  END IF;
  IF b.part = 'DICH' THEN
    SELECT pb.batch_code || '-D' INTO v_code FROM production_batch pb WHERE pb.id = b.parent_batch_id;
  ELSE
    v_code := mes_batch_code(b.warehouse_id, v_cycle, v_no, v_tanks[1]);
  END IF;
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
  -- phiếu Dịch mang mã lô của phiếu Base ⇒ đổi theo (tem của phiếu Dịch mất hiệu lực như tem của Base)
  IF b.part = 'BASE' AND v_code <> b.batch_code THEN
    FOR c IN SELECT * FROM production_batch WHERE parent_batch_id = b.id AND status <> 'CANCELLED' FOR UPDATE LOOP
      IF EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = c.id) THEN
        RAISE EXCEPTION 'MESERR:FILLED|Phiếu Dịch của mẻ đã nạp bồn — mã lô giữ nguyên, không đổi được chu kỳ / số mẻ / bồn đầu của phiếu Base';
      END IF;
      v_relabel := v_relabel OR c.label_at IS NOT NULL;
      UPDATE production_batch SET cycle = v_cycle, batch_no = v_no, batch_code = v_code || '-D',
             label_ver = CASE WHEN label_ver > 0 THEN label_ver + 1 ELSE label_ver END, label_at = NULL, updated_at = now()
       WHERE id = c.id;
    END LOOP;
  END IF;
  UPDATE production_tank SET updated_at = now() WHERE id = ANY(v_old || v_tanks);
  RETURN jsonb_build_object('batch_code', v_code, 'old_code', b.batch_code, 'relabel', v_relabel);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_batch_update(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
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
  IF (v_mat_chg OR v_plan_chg) AND NOT v_tank_chg AND cardinality(v_old) > 0
     AND NOT EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN
    PERFORM mes_batch_tanks_check(v_old, b.warehouse_id, v_mat, v_plan, b.id, NULL, b.part, b.route_name);
  END IF;
  -- prod_date / ca của phiếu Dịch đi theo phiếu Base (một mẻ, một ngày, một ca)
  IF b.part = 'BASE' AND (p ? 'prod_date' OR p ? 'shift' OR p ? 'machine_code') THEN
    UPDATE production_batch c SET prod_date = x.prod_date, shift = x.shift, machine_code = x.machine_code, updated_at = now()
      FROM production_batch x WHERE x.id = b.id AND c.parent_batch_id = b.id AND c.status <> 'CANCELLED';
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

-- ═══ 7. CHECK ĐỔ BỒN · NẠP (chia đều) ═════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.mes_pour_scan(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE b record; v_i integer := (p->>'pallet_no')::integer; v_n integer := (p->>'pallet_total')::integer; v_ver integer := (p->>'label_ver')::integer; v_cnt integer;
        v_tanks text[];
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_STATUS|Mẻ % không còn mở', b.batch_code; END IF;
  v_tanks := mes_batch_tanks(b.id);
  -- 29/11: mẻ khai nhiều bồn ⇒ tem của phiếu quét được ở BẤT KỲ bồn nào phiếu đã khai; bồn khác (kể cả bồn của phiếu kia) = sai bồn
  IF NOT (coalesce(p->>'tank_id', '') = ANY(v_tanks)) THEN
    RAISE EXCEPTION 'MESERR:WRONG_TANK|SAI BỒN: mẻ % phải đổ vào bồn %, bạn đang đứng ở bồn %', b.batch_code,
      coalesce((SELECT string_agg(t.code, ', ' ORDER BY bt.sort_order) FROM production_batch_tank bt JOIN production_tank t ON t.id = bt.tank_id WHERE bt.batch_id = b.id), '(chưa chọn)'),
      coalesce((SELECT code FROM production_tank WHERE id = p->>'tank_id'), '?');
  END IF;
  IF upper(coalesce(p->>'label_code', '')) <> b.batch_code THEN
    RAISE EXCEPTION 'MESERR:WRONG_LABEL|SAI MẺ: tem của mẻ %, không phải mẻ %', coalesce(p->>'label_code', '?'), b.batch_code;
  END IF;
  IF b.label_at IS NULL OR v_ver IS DISTINCT FROM b.label_ver OR v_n IS DISTINCT FROM b.label_count OR v_i IS NULL OR v_i < 1 OR v_i > b.label_count THEN
    RAISE EXCEPTION 'MESERR:LABEL_VOID|Tem này đã mất hiệu lực (mẻ đã in lại bộ tem mới) — dùng bộ tem mới nhất';
  END IF;
  BEGIN
    INSERT INTO batch_pour_scan (id, batch_id, label_ver, pallet_no, tank_id, scanned_by, scanned_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, b.id, b.label_ver, v_i, p->>'tank_id', p->>'actor_id', p->>'actor_name', now(), now());
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'MESERR:ALREADY|Pallet %/% đã quét rồi', v_i, b.label_count;
  END;
  UPDATE production_batch SET updated_at = now() WHERE id = b.id;   -- trang mẻ thấy ngay số tem đã quét
  SELECT count(*) INTO v_cnt FROM batch_pour_scan WHERE batch_id = b.id AND label_ver = b.label_ver AND tank_id = ANY(v_tanks);
  RETURN jsonb_build_object('pallet_no', v_i, 'scanned', v_cnt, 'total', b.label_count);
END $function$;

-- Nạp: `qty` là TỔNG của phiếu; mẻ khai n bồn ⇒ mỗi bồn qty / n (3 số lẻ), phần lẻ do làm tròn dồn vào bồn ĐẦU. Một giao dịch.
CREATE OR REPLACE FUNCTION public.mes_tank_fill(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE
  t       record;
  b       record;
  v_qty   numeric := (p->>'qty')::numeric;
  v_unit  text;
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
  SELECT upper(coalesce(base_unit, '')), tank_hold_hours INTO v_unit, v_hold FROM "Material" WHERE id = b.material_id;
  v_n := cardinality(v_tanks);
  v_each := round(v_qty / v_n, 3);
  FOREACH tid IN ARRAY v_tanks LOOP
    v_i := v_i + 1;
    v_share := CASE WHEN v_i = 1 THEN v_qty - v_each * (v_n - 1) ELSE v_each END;
    IF v_share <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Lượng % quá nhỏ để chia cho % bồn', v_qty, v_n; END IF;
    SELECT * INTO t FROM production_tank WHERE id = tid;
    IF NOT t.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', t.code; END IF;
    IF v_unit <> t.unit THEN
      RAISE EXCEPTION 'MESERR:UNIT|Bồn % tính theo %, mã bán thành phẩm tính theo % — không nạp được', t.code, t.unit, coalesce(nullif(v_unit, ''), '(trống)');
    END IF;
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

-- ═══ 8. LẤY RA KHỎI BỒN · CHUYỂN CHẶNG · QA BỒN ════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.mes_tank_take(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE
  t        record;
  l        record;
  v_qty    numeric := (p->>'qty')::numeric;
  v_kind   text := p->>'kind';
  v_gate   text := coalesce(p->>'qa_gate', 'WARN');
  v_total  numeric;
  v_n      integer;
  v_i      integer := 0;
  v_given  numeric := 0;
  v_share  numeric;
  v_parts  jsonb := '[]'::jsonb;
  v_warn   text[] := ARRAY[]::text[];
  v_hold   text[];
  v_exp    text[];
  v_rej    text[];
  v_nf     text[];
  v_mix    text[];
  v_wtext  text;
BEGIN
  IF v_kind NOT IN ('DRAW', 'DISCARD', 'ADJUST', 'TRANSFER_OUT') THEN RAISE EXCEPTION 'MESERR:KIND|Loại thao tác bồn không hợp lệ'; END IF;
  IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Lượng lấy ra phải lớn hơn 0'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  PERFORM 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' FOR UPDATE;
  SELECT COALESCE(sum(qty_remaining), 0), count(*) INTO v_total, v_n FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  IF v_qty > v_total THEN
    RAISE EXCEPTION 'MESERR:TANK_SHORT|Bồn % chỉ đang chứa % % (cần %) — khớp lại mức bồn bằng "Điều chỉnh" nếu đồng hồ báo khác', t.code, v_total, t.unit, v_qty;
  END IF;
  IF v_kind = 'DRAW' THEN
    -- 29/11 QUY TRÌNH BỒN: máy rót chỉ rút từ bồn ở CHẶNG CUỐI (ô nối tới "Rót"). Lô của mẻ không quy trình: như trước.
    SELECT array_agg(DISTINCT b.batch_code) INTO v_nf FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND b.route_graph IS NOT NULL
       AND NOT (l2.node_id IS NOT NULL AND mes_route_final(b.route_graph, l2.node_id));
    IF v_nf IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:NOT_FINAL|Bồn % chưa ở chặng cuối của quy trình (lô %) — chuyển dịch tới bồn chặng cuối rồi mới rót', t.code, array_to_string(v_nf, ', ');
    END IF;
    -- Lô QA LOẠI: không bao giờ rót ra thành phẩm, bất kể công tắc (công tắc chỉ nói về lô CHỜ QA). 29/11: kết luận QA theo lô TRONG BỒN.
    SELECT array_agg(DISTINCT b.batch_code) INTO v_rej FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND l2.qa_status = 'REJECTED';
    IF v_rej IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:QA_REJECTED|Bồn % đang chứa lô bị QA loại: % — xả bỏ ở màn Bồn (hoặc QA đổi kết luận) rồi mới rút cho đóng gói', t.code, array_to_string(v_rej, ', ');
    END IF;
    SELECT array_agg(DISTINCT b.batch_code) INTO v_hold FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND l2.qa_status = 'HOLD';
    IF v_hold IS NOT NULL AND v_gate = 'BLOCK' THEN
      RAISE EXCEPTION 'MESERR:QA_BLOCK|Bồn % có lô chưa được QA thả: % — kho đặt CHẶN rút', t.code, array_to_string(v_hold, ', ');
    END IF;
    IF v_hold IS NOT NULL AND v_gate = 'WARN' THEN v_warn := v_warn || ('Lô chưa QA thả: ' || array_to_string(v_hold, ', ')); END IF;
    SELECT array_agg(DISTINCT b.batch_code) INTO v_exp FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND l2.expires_at IS NOT NULL AND l2.expires_at < now();
    IF v_exp IS NOT NULL THEN v_warn := v_warn || ('Lô quá hạn lưu bồn: ' || array_to_string(v_exp, ', ')); END IF;
    -- 29/11 (user chọn CẢNH BÁO): bồn hoà chung của quy trình có nhánh Dịch mà mới có một nhánh
    SELECT array_agg(DISTINCT b.part) INTO v_mix FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND b.route_graph IS NOT NULL
       AND mes_route_has_dich(b.route_graph) AND mes_route_node(b.route_graph, l2.node_id)->>'branch' = 'MIX';
    IF v_mix IS NOT NULL AND cardinality(v_mix) = 1 THEN
      v_warn := v_warn || CASE WHEN v_mix[1] = 'BASE' THEN 'Bồn hoà chung mới có Base, chưa có Dịch' ELSE 'Bồn hoà chung mới có Dịch, chưa có Base' END;
    END IF;
  END IF;
  v_wtext := nullif(array_to_string(v_warn, ' · '), '');
  FOR l IN SELECT * FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0 ORDER BY qty_remaining, filled_at, id LOOP
    v_i := v_i + 1;
    -- lô cuối (lượng còn lớn nhất) nhận phần dư làm tròn ⇒ Σ đúng bằng lượng lấy, không lô nào âm
    v_share := CASE WHEN v_i = v_n THEN v_qty - v_given ELSE round(v_qty * l.qty_remaining / v_total, 3) END;
    v_share := LEAST(v_share, l.qty_remaining);
    CONTINUE WHEN v_share <= 0;
    v_given := v_given + v_share;
    UPDATE tank_lot SET qty_remaining = qty_remaining - v_share,
           status = CASE WHEN qty_remaining - v_share <= 0 THEN 'EMPTY' ELSE 'ACTIVE' END,
           emptied_at = CASE WHEN qty_remaining - v_share <= 0 THEN now() ELSE emptied_at END,
           updated_at = now() WHERE id = l.id;
    INSERT INTO tank_movement (id, tank_id, tank_lot_id, batch_id, kind, qty, packing_run_id, ref_tank_id, reason, warning, machine_code, off_route,
           created_by, created_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, t.id, l.id, l.batch_id, v_kind, -v_share, nullif(p->>'packing_run_id', '')::uuid,
           nullif(p->>'ref_tank_id', ''), nullif(left(btrim(coalesce(p->>'reason', '')), 500), ''), v_wtext,
           nullif(left(p->>'machine_code', 20), ''), coalesce((p->>'off_route')::boolean, false),
           p->>'actor_id', p->>'actor_name', now(), now());
    v_parts := v_parts || jsonb_build_object('lot_id', l.id, 'batch_id', l.batch_id, 'qty', v_share, 'filled_at', l.filled_at, 'expires_at', l.expires_at);
  END LOOP;
  -- lưới cuối: số lẻ quá 3 chữ số làm phần chia không khớp ⇒ huỷ cả lệnh, không lấy thiếu âm thầm
  IF abs(v_given - v_qty) > 0.0005 THEN
    RAISE EXCEPTION 'MESERR:QTY|Lượng % không chia được cho các mẻ trong bồn — nhập tối đa 3 số lẻ', v_qty;
  END IF;
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  RETURN jsonb_build_object('parts', v_parts, 'warnings', to_jsonb(v_warn), 'content', v_total - v_given, 'unit', t.unit);
END $function$;

-- Chuyển bồn. Lô của mẻ CÓ quy trình: bồn đích phải là chặng KẾ TIẾP (mes_route_match); chặng nguồn có ô "cần QA" thì lô phải QA đạt;
-- mũi tên có máy (UHT) thì phải khai máy. Sai đường ⇒ chặn, trừ khi p.off_route = true (controller đã kiểm quyền) + lý do.
-- Vào chặng HOÀ CHUNG (branch MIX): lô Dịch mang mã BTP của phiếu Base ⇒ luật "một bồn một mã" giữ nguyên ở mọi bồn.
CREATE OR REPLACE FUNCTION public.mes_tank_transfer(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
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
          v_newmat := CASE WHEN l.part = 'DICH' THEN (SELECT pb2.material_id FROM production_batch pb2 WHERE pb2.id = l.parent_batch_id) ELSE l.bmat END;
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

-- Bồn đích hợp lệ của MỘT bồn nguồn (form Chuyển bồn): mỗi bồn cùng kho + cùng đơn vị kèm "đúng chặng kế không", tên chặng, máy trên đường đi.
CREATE OR REPLACE FUNCTION public.mes_tank_targets(p_tank text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $f$
DECLARE a record; v_out jsonb; v_src jsonb;
BEGIN
  SELECT * INTO a FROM production_tank WHERE id = p_tank;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT jsonb_build_object(
           'routed', count(*) FILTER (WHERE pb.route_graph IS NOT NULL),
           'lots', count(*),
           'steps', coalesce(jsonb_agg(DISTINCT mes_route_node(pb.route_graph, l.node_id)->>'name') FILTER (WHERE pb.route_graph IS NOT NULL AND l.node_id IS NOT NULL), '[]'::jsonb),
           'route_names', coalesce(jsonb_agg(DISTINCT pb.route_name) FILTER (WHERE pb.route_name IS NOT NULL), '[]'::jsonb),
           'final', coalesce(bool_and(pb.route_graph IS NULL OR (l.node_id IS NOT NULL AND mes_route_final(pb.route_graph, l.node_id))), false),
           'qa_wait', coalesce(jsonb_agg(DISTINCT pb.batch_code) FILTER (WHERE pb.route_graph IS NOT NULL AND l.qa_status <> 'RELEASED'
                        AND coalesce((mes_route_node(pb.route_graph, l.node_id)->>'qa')::boolean, false)), '[]'::jsonb))
    INTO v_src
    FROM tank_lot l JOIN production_batch pb ON pb.id = l.batch_id
   WHERE l.tank_id = a.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', d.id, 'code', d.code, 'name', d.name, 'tank_type', d.tank_type, 'capacity', d.capacity, 'unit', d.unit,
           'content', (SELECT coalesce(sum(qty_remaining), 0) FROM tank_lot z WHERE z.tank_id = d.id AND z.status = 'ACTIVE'),
           'on_route', x.routed = x.matched, 'step', x.step, 'machine', x.machine) ORDER BY (x.routed = x.matched) DESC, d.code), '[]'::jsonb)
    INTO v_out
    FROM production_tank d
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE pb.route_graph IS NOT NULL) AS routed,
             count(*) FILTER (WHERE pb.route_graph IS NOT NULL AND m.node IS NOT NULL) AS matched,
             max(mes_route_node(pb.route_graph, m.node)->>'name') AS step,
             max(mes_route_machine(pb.route_graph, l.node_id, m.node)) AS machine
        FROM tank_lot l JOIN production_batch pb ON pb.id = l.batch_id
        CROSS JOIN LATERAL (SELECT CASE WHEN pb.route_graph IS NOT NULL AND l.node_id IS NOT NULL
                                        THEN mes_route_match(pb.route_graph, l.node_id, pb.part, d.id) END AS node) m
       WHERE l.tank_id = a.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0) x
   WHERE d.warehouse_id = a.warehouse_id AND d.id <> a.id AND d.is_active AND d.unit = a.unit;
  RETURN jsonb_build_object('source', v_src, 'targets', v_out);
END $f$;

-- QA ở BỒN: kết luận gắn với LƯỢNG DỊCH TRONG BỒN ĐÓ (tank_lot.qa_status). production_batch.qa_status = kết luận gần nhất của mẻ
-- (nuôi tình trạng mẻ và các báo cáo đang đọc cột này).
CREATE OR REPLACE FUNCTION public.mes_tank_qa(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE t record; v_st text := p->>'qa_status'; v_note text := nullif(left(btrim(coalesce(p->>'note', '')), 500), ''); v_ids text[]; v_codes text;
BEGIN
  IF v_st NOT IN ('HOLD', 'RELEASED', 'REJECTED') THEN RAISE EXCEPTION 'MESERR:KIND|Kết luận QA không hợp lệ'; END IF;
  IF v_st = 'REJECTED' AND v_note IS NULL THEN RAISE EXCEPTION 'MESERR:REASON|Không đạt phải ghi lý do'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT array_agg(DISTINCT l.batch_id) INTO v_ids FROM tank_lot l WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'MESERR:TANK_EMPTY|Bồn % đang trống — chưa có gì để kết luận', t.code; END IF;
  UPDATE tank_lot SET qa_status = v_st, updated_at = now() WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  UPDATE production_batch SET qa_status = v_st, qa_note = v_note, qa_at = now(), qa_by = p->>'actor_id', qa_by_name = p->>'actor_name', updated_at = now()
   WHERE id = ANY(v_ids);
  SELECT string_agg(batch_code, ', ' ORDER BY batch_code) INTO v_codes FROM production_batch WHERE id = ANY(v_ids);
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  RETURN jsonb_build_object('batches', cardinality(v_ids), 'batch_codes', v_codes, 'qa_status', v_st);
END $function$;

-- ═══ 9. QUYỀN MỚI production.off_route "Chuyển ngoài quy trình" — cấp cho chức danh đang quản lý danh mục bồn (manage_tank) ═════
UPDATE "JobTitle"
   SET module_permissions = jsonb_set(module_permissions, '{production}', (module_permissions->'production') || '["off_route"]'::jsonb),
       updated_at = now()
 WHERE jsonb_typeof(module_permissions->'production') = 'array'
   AND (module_permissions->'production') ? 'manage_tank'
   AND NOT ((module_permissions->'production') ? 'off_route');

REVOKE ALL ON FUNCTION public.mes_route_node(jsonb, text), public.mes_route_match(jsonb, text, text, text), public.mes_route_any(jsonb, text),
  public.mes_route_machine(jsonb, text, text), public.mes_route_final(jsonb, text), public.mes_route_has_dich(jsonb), public.mes_batch_tanks(text),
  public.mes_route_save(jsonb), public.mes_material_routes_save(jsonb), public.mes_batch_tanks_check(text[], text, text, numeric, text, jsonb, text, text),
  public.mes_tank_targets(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_route_node(jsonb, text), public.mes_route_match(jsonb, text, text, text), public.mes_route_any(jsonb, text),
  public.mes_route_machine(jsonb, text, text), public.mes_route_final(jsonb, text), public.mes_route_has_dich(jsonb), public.mes_batch_tanks(text),
  public.mes_route_save(jsonb), public.mes_material_routes_save(jsonb), public.mes_batch_tanks_check(text[], text, text, numeric, text, jsonb, text, text),
  public.mes_tank_targets(text) TO service_role;

-- ═══ 10. HÀM CŨ VÁ THEO MÔ HÌNH MỚI (thân hàm giữ nguyên, chỉ đổi các dòng ghi chú 29/11) ════════════════════════════════════
-- cổng của mẻ: tem đã quét tính ở MỌI bồn mẻ khai (29/11)
CREATE OR REPLACE FUNCTION public.mes_batch_gate(p_batch_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  b record; v_gate boolean; v_short jsonb; v_missing jsonb; v_scanned int; v_need_log boolean;
  v_block text[] := '{}';
  v_filled boolean; v_stage text; v_has_req boolean; v_step text; v_open text; v_pending boolean;
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p_batch_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(mes_flow_gate, false) INTO v_gate FROM "Warehouse" WHERE id = b.warehouse_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('material_code', m.material_code, 'name', m.short_name, 'required', r.qty_required, 'issued', x.issued)
                            ORDER BY r.sort_order), '[]'::jsonb) INTO v_short
    FROM batch_requirement r
    JOIN "Material" m ON m.id = r.material_id
    CROSS JOIN LATERAL (SELECT COALESCE(sum(c.qty), 0) AS issued FROM batch_consumption c
                         WHERE c.batch_id = r.batch_id AND c.material_id = r.material_id AND c.reversed_at IS NULL) x
   WHERE r.batch_id = b.id AND r.removed_at IS NULL
     AND (x.issued <= 0 OR x.issued < r.qty_required * (1 - COALESCE(r.tol_pct, 0) / 100) - 0.0005);

  -- ô bắt buộc còn trống (phiếu đã mở) — 26/11: điều kiện ĐÓNG phiếu, không còn chặn nạp bồn
  SELECT COALESCE(jsonb_agg(jsonb_build_object('form', l.form, 'title', COALESCE(f.short, l.form), 'key', fld->>'key', 'label', fld->>'label')), '[]'::jsonb)
    INTO v_missing
    FROM batch_process_log l
    LEFT JOIN production_process_form f ON f.code = l.form
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(l.blocks, f.blocks, '[]'::jsonb)) blk
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN blk->>'type' = 'fields' THEN blk->'fields' ELSE '[]'::jsonb END) fld
   WHERE l.batch_id = b.id AND (fld->>'required') = 'true' AND COALESCE(btrim(l.data->>(fld->>'key')), '') = '';
  v_need_log := EXISTS (
    SELECT 1 FROM production_process_form f, jsonb_array_elements(f.blocks) blk, jsonb_array_elements(CASE WHEN blk->>'type' = 'fields' THEN blk->'fields' ELSE '[]'::jsonb END) fld
     WHERE f.is_active AND (NOT f.optional OR f.code = ANY(b.extra_forms)) AND (fld->>'required') = 'true'
       AND NOT EXISTS (SELECT 1 FROM batch_process_log l WHERE l.batch_id = b.id AND l.form = f.code));
  v_open := mes_log_unopened(b.id);
  v_pending := mes_log_pending(b.id);

  SELECT count(*) INTO v_scanned FROM batch_pour_scan s WHERE s.batch_id = b.id AND s.label_ver = b.label_ver AND s.tank_id = ANY(mes_batch_tanks(b.id));   -- 29/11: mẻ nhiều bồn

  IF NOT b.no_norm THEN   -- 27/11 KHÔNG ĐỊNH MỨC: mẻ do QA lập — không có hai bước duyệt
    IF b.lead_ok_at IS NULL THEN v_block := v_block || 'Trưởng ca chưa duyệt phiếu'::text; END IF;
    IF b.qa_ok_at IS NULL THEN v_block := v_block || 'QA chưa duyệt phiếu'::text; END IF;
  END IF;
  IF jsonb_array_length(v_short) > 0 THEN
    v_block := v_block || format(CASE WHEN b.no_norm THEN '%s mã trong danh sách chưa cấp (%s)' ELSE '%s nguyên liệu cấp chưa đủ (%s)' END, jsonb_array_length(v_short),
      (SELECT string_agg(x->>'material_code', ', ') FROM (SELECT x FROM jsonb_array_elements(v_short) x LIMIT 5) s));
  END IF;
  IF b.label_at IS NULL OR b.label_count IS NULL THEN v_block := v_block || 'Chưa in tem pallet của mẻ'::text;
  ELSIF v_scanned < b.label_count THEN v_block := v_block || format('Mới quét %s/%s tem pallet tại bồn', v_scanned, b.label_count); END IF;

  v_filled := EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL');
  v_stage := mes_batch_stage(b.status, b.qa_status, b.lead_ok_at, b.qa_ok_at, v_filled,
               EXISTS (SELECT 1 FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL), v_gate, v_pending, b.no_norm);
  v_has_req := EXISTS (SELECT 1 FROM batch_requirement r WHERE r.batch_id = b.id AND r.removed_at IS NULL);
  -- BƯỚC ĐANG TỚI — bước đầu tiên chưa xong, đúng thứ tự dải bước của trang mẻ (26/11: Mở phiếu trước Cấp NVL, Đóng phiếu sau QA bồn).
  -- Kho không chặn theo bước: hai bước duyệt không giữ chân khi mẻ đã làm; không có bước Đóng phiếu (tình trạng không có 'closing').
  v_step := CASE
    WHEN v_stage IN ('cancelled', 'released') THEN NULL
    WHEN v_stage = 'closing' THEN 'close'
    WHEN v_stage IN ('filled', 'rejected') THEN 'tankqa'
    WHEN v_stage IN ('new', 'wait_lead') AND NOT b.no_norm THEN 'lead'
    WHEN v_stage = 'wait_qa' THEN 'qa'
    WHEN v_open IS NOT NULL THEN 'log'
    WHEN NOT v_has_req OR jsonb_array_length(v_short) > 0 THEN 'rm'
    WHEN b.label_at IS NULL OR COALESCE(b.label_count, 0) = 0 THEN 'label'
    WHEN v_scanned < b.label_count THEN 'pour'
    ELSE 'fill'
  END;

  RETURN jsonb_build_object(
    'flow_gate', v_gate, 'lead_ok', b.lead_ok_at IS NOT NULL, 'qa_ok', b.qa_ok_at IS NOT NULL,
    'can_consume', (NOT v_gate) OR ((b.no_norm OR (b.lead_ok_at IS NOT NULL AND b.qa_ok_at IS NOT NULL)) AND v_open IS NULL),
    'label_count', b.label_count, 'label_valid', b.label_at IS NOT NULL, 'label_ver', b.label_ver, 'scanned', v_scanned,
    'short', v_short, 'missing', v_missing, 'need_log', v_need_log, 'has_req', v_has_req,
    'need_open', v_open IS NOT NULL, 'open_forms', v_open, 'log_pending', v_pending,
    'fill_blockers', CASE WHEN v_gate THEN to_jsonb(v_block) ELSE '[]'::jsonb END,
    'stage', v_stage, 'step', v_step, 'no_norm', b.no_norm);
END $function$;

-- sửa bồn: "đã đặt cho mẻ chưa nạp" đọc theo bảng bồn của mẻ (29/11)
CREATE OR REPLACE FUNCTION public.mes_tank_update(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  t      record;
  v_cur  numeric;
  v_code text;
BEGIN
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT COALESCE(sum(qty_remaining), 0) INTO v_cur FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE';
  SELECT ob.batch_code INTO v_code FROM production_batch ob
   WHERE EXISTS (SELECT 1 FROM production_batch_tank bt WHERE bt.batch_id = ob.id AND bt.tank_id = t.id) AND ob.status = 'OPEN' AND ob.first_filled_at IS NULL
   ORDER BY ob.created_at LIMIT 1;
  IF p ? 'unit' AND p->>'unit' IS DISTINCT FROM t.unit THEN
    IF v_cur > 0 THEN RAISE EXCEPTION 'MESERR:TANK_NOT_EMPTY|Bồn đang có hàng — không đổi đơn vị được'; END IF;
    IF v_code IS NOT NULL THEN RAISE EXCEPTION 'MESERR:TANK_NOT_EMPTY|Bồn đã đặt cho mẻ % (chưa nạp) — không đổi đơn vị được; đổi bồn của mẻ trước', v_code; END IF;
  END IF;
  IF p ? 'capacity' AND (p->>'capacity')::numeric < v_cur THEN
    RAISE EXCEPTION 'MESERR:TANK_NOT_EMPTY|Bồn đang chứa % % — sức chứa không được nhỏ hơn', v_cur, t.unit;
  END IF;
  IF p ? 'is_active' AND NOT coalesce((p->>'is_active')::boolean, true) THEN
    IF v_cur > 0 THEN RAISE EXCEPTION 'MESERR:TANK_NOT_EMPTY|Bồn đang có hàng — rút / chuyển / xả hết trước khi ngừng dùng'; END IF;
    IF v_code IS NOT NULL THEN RAISE EXCEPTION 'MESERR:TANK_NOT_EMPTY|Bồn đã đặt cho mẻ % (chưa nạp) — đổi bồn của mẻ trước khi ngừng dùng', v_code; END IF;
  END IF;
  UPDATE production_tank SET
    name      = CASE WHEN p ? 'name' THEN nullif(btrim(coalesce(p->>'name', '')), '') ELSE name END,
    capacity  = CASE WHEN p ? 'capacity' THEN (p->>'capacity')::numeric ELSE capacity END,
    unit      = CASE WHEN p ? 'unit' THEN p->>'unit' ELSE unit END,
    is_active = CASE WHEN p ? 'is_active' THEN (p->>'is_active')::boolean ELSE is_active END,
    note      = CASE WHEN p ? 'note' THEN nullif(btrim(coalesce(p->>'note', '')), '') ELSE note END,
    updated_at = now(), updated_by = p->>'actor_name'
  WHERE id = t.id;
  RETURN (SELECT to_jsonb(x) FROM production_tank x WHERE x.id = t.id);
END $function$;

-- sửa lượng rút: so MÃ HIỆU LỰC của lô trong bồn (bồn hoà chung chứa lô Base + lô Dịch cùng mang mã BTP) (29/11)
CREATE OR REPLACE FUNCTION public.mes_run_redraw(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  r        record;
  t        record;
  d        record;
  v_new    numeric := (p->>'tank_qty')::numeric;
  v_reason text := left(btrim(coalesce(p->>'reason', '')), 500);
  v_cur    numeric;
  v_delta  numeric;
  v_ret    numeric;
  v_n      integer;
  v_i      integer := 0;
  v_given  numeric := 0;
  v_share  numeric;
  v_lot    text;
  v_content numeric;
  v_mat    text;
  v_other  text;
  v_take   jsonb := NULL;
BEGIN
  IF v_reason = '' THEN RAISE EXCEPTION 'MESERR:REASON|Nhập lý do sửa lượng rút'; END IF;
  IF v_new IS NULL OR v_new < 0 THEN RAISE EXCEPTION 'MESERR:QTY|Lượng rút phải là số không âm'; END IF;
  SELECT * INTO r FROM packing_runs WHERE id = (p->>'run_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy trang sổ'; END IF;
  IF r.status <> 'CLOSED' THEN RAISE EXCEPTION 'MESERR:RUN_NOT_CLOSED|Chỉ sửa lượng rút của trang sổ ĐÃ ĐÓNG — trang đang mở thì khai khi bấm Giờ kết thúc'; END IF;
  IF r.tank_id IS NULL THEN RAISE EXCEPTION 'MESERR:NO_TANK|Trang sổ chưa gắn bồn — gắn bồn (Sửa trang sổ) rồi mới khai lượng rút'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = r.tank_id FOR UPDATE;
  PERFORM 1 FROM tank_lot WHERE tank_id = t.id FOR UPDATE;
  SELECT COALESCE(-sum(qty), 0) INTO v_cur FROM tank_movement WHERE packing_run_id = r.id AND kind = 'DRAW';
  v_delta := v_new - v_cur;
  IF v_delta = 0 THEN RETURN jsonb_build_object('drawn', v_cur, 'delta', 0, 'warnings', '[]'::jsonb); END IF;

  -- 25/11 (X4): trang đã rút mã X mà bồn nay đang chứa mã khác ⇒ chặn CẢ rút thêm lẫn trả về (trước chỉ chặn trả về)
  IF v_cur > 0 THEN
    SELECT coalesce(tl.material_id, ob.material_id) INTO v_mat FROM tank_movement mv JOIN production_batch ob ON ob.id = mv.batch_id
      LEFT JOIN tank_lot tl ON tl.id = mv.tank_lot_id
     WHERE mv.packing_run_id = r.id AND mv.kind = 'DRAW' LIMIT 1;
    SELECT m.material_code INTO v_other FROM tank_lot l JOIN production_batch ob ON ob.id = l.batch_id JOIN "Material" m ON m.id = coalesce(l.material_id, ob.material_id)
     WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0 AND coalesce(l.material_id, ob.material_id) <> v_mat LIMIT 1;
    IF v_other IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % nay đang chứa mã % — không sửa lượng rút của trang này được (trang đã rút mã khác)', t.code, v_other;
    END IF;
  END IF;

  IF v_delta > 0 THEN
    v_take := mes_tank_take(jsonb_build_object('tank_id', t.id, 'qty', v_delta, 'kind', 'DRAW', 'packing_run_id', r.id,
                'qa_gate', p->>'qa_gate', 'reason', v_reason, 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
    UPDATE packing_runs SET updated_at = now() WHERE id = r.id;
    RETURN jsonb_build_object('drawn', v_new, 'delta', v_delta, 'warnings', coalesce(v_take->'warnings', '[]'::jsonb));
  END IF;

  -- GIẢM: trả phần chênh về bồn
  v_ret := -v_delta;
  SELECT COALESCE(sum(qty_remaining), 0) INTO v_content FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE';
  IF v_content + v_ret > t.capacity THEN
    RAISE EXCEPTION 'MESERR:OVER_CAPACITY|Bồn % chỉ còn chỗ cho % % — không trả lại được % %', t.code, t.capacity - v_content, t.unit, v_ret, t.unit;
  END IF;
  SELECT count(*) INTO v_n FROM (SELECT batch_id FROM tank_movement WHERE packing_run_id = r.id AND kind = 'DRAW'
                                  GROUP BY batch_id HAVING sum(qty) < 0) x;
  FOR d IN SELECT batch_id, -sum(qty) AS net FROM tank_movement WHERE packing_run_id = r.id AND kind = 'DRAW'
            GROUP BY batch_id HAVING sum(qty) < 0 ORDER BY -sum(qty), batch_id LOOP
    v_i := v_i + 1;
    -- mẻ rút nhiều nhất nhận phần dư làm tròn; không mẻ nào bị trả quá lượng trang đã rút của nó
    v_share := CASE WHEN v_i = v_n THEN v_ret - v_given ELSE round(v_ret * d.net / v_cur, 3) END;
    v_share := LEAST(v_share, d.net);
    CONTINUE WHEN v_share <= 0;
    v_given := v_given + v_share;
    SELECT id INTO v_lot FROM tank_lot WHERE tank_id = t.id AND batch_id = d.batch_id AND status = 'ACTIVE';
    IF v_lot IS NULL THEN   -- lô đã cạn ⇒ mở lại đúng lô gần nhất của mẻ trong bồn (giữ lúc nạp + hạn lưu gốc)
      SELECT id INTO v_lot FROM tank_lot WHERE tank_id = t.id AND batch_id = d.batch_id ORDER BY filled_at DESC, id LIMIT 1;
      IF v_lot IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy lô của mẻ trong bồn %', t.code; END IF;
      UPDATE tank_lot SET status = 'ACTIVE', emptied_at = NULL, qty_remaining = qty_remaining + v_share, updated_at = now() WHERE id = v_lot;
    ELSE
      UPDATE tank_lot SET qty_remaining = qty_remaining + v_share, updated_at = now() WHERE id = v_lot;
    END IF;
    INSERT INTO tank_movement (id, tank_id, tank_lot_id, batch_id, kind, qty, packing_run_id, reason, created_by, created_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, t.id, v_lot, d.batch_id, 'DRAW', v_share, r.id, v_reason, p->>'actor_id', p->>'actor_name', now(), now());
  END LOOP;
  IF abs(v_given - v_ret) > 0.0005 THEN
    RAISE EXCEPTION 'MESERR:QTY|Lượng % không chia được cho các mẻ của trang — nhập tối đa 3 số lẻ', v_new;
  END IF;
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  UPDATE packing_runs SET updated_at = now() WHERE id = r.id;
  RETURN jsonb_build_object('drawn', v_new, 'delta', v_delta, 'warnings', '[]'::jsonb);
END $function$;

-- huỷ mẻ: phiếu Base còn phiếu Dịch đang mở ⇒ huỷ phiếu Dịch trước (29/11)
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
  IF b.part = 'BASE' AND EXISTS (SELECT 1 FROM production_batch c WHERE c.parent_batch_id = b.id AND c.status <> 'CANCELLED') THEN
    RAISE EXCEPTION 'MESERR:HAS_DICH|Mẻ còn phiếu Dịch đang mở — huỷ phiếu Dịch trước rồi mới huỷ phiếu Base';
  END IF;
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
  RETURN jsonb_build_object('id', b.id, 'status', 'CANCELLED', 'reversed', v_ret, 'kept', v_kept, 'blocked', v_blk);
END $function$;

-- truy xuất: tra một phiếu ra CẢ mẻ (Base + Dịch) + đường đi qua các bồn (máy UHT, giờ) (29/11)
CREATE OR REPLACE FUNCTION public.mes_genealogy(p_kind text, p_value text, p_wh_ids text[] DEFAULT NULL::text[], p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_val  text := btrim(coalesce(p_value, ''));
  v_lim  int  := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_ids  text[];
  v_out  jsonb;
BEGIN
  IF v_val = '' THEN RETURN jsonb_build_object('batches', '[]'::jsonb); END IF;
  IF p_kind = 'BATCH' THEN
    SELECT array_agg(id) INTO v_ids FROM production_batch WHERE upper(batch_code) = upper(v_val);
  ELSIF p_kind = 'RM_PALLET' THEN
    SELECT array_agg(DISTINCT batch_id) INTO v_ids FROM batch_consumption WHERE pallet_code = v_val AND reversed_at IS NULL;
  ELSIF p_kind = 'FG_PALLET' THEN
    -- lượng rút THUẦN của (trang, mẻ) > 0 mới nối — sửa lượng rút về 0 thì mẻ đó rời khỏi gia phả của trang
    SELECT array_agg(DISTINCT d.batch_id) INTO v_ids
      FROM (SELECT mv.batch_id FROM packing_logs pl JOIN tank_movement mv ON mv.packing_run_id = pl.run_id AND mv.kind = 'DRAW'
             WHERE pl.pallet_code = v_val AND pl.status <> 'CANCELLED'
             GROUP BY mv.packing_run_id, mv.batch_id HAVING sum(mv.qty) < 0) d;
  ELSE
    RAISE EXCEPTION 'MESERR:KIND|Cách tra không hợp lệ';
  END IF;
  -- 29/11: một mẻ có thể gồm phiếu Base + phiếu Dịch ⇒ tra ra phiếu nào cũng trả cả hai
  SELECT array_agg(DISTINCT s.i) INTO v_ids FROM (
    SELECT unnest(coalesce(v_ids, '{}'::text[])) AS i
    UNION SELECT c.id FROM production_batch c WHERE c.parent_batch_id = ANY(coalesce(v_ids, '{}'::text[]))
    UNION SELECT c.parent_batch_id FROM production_batch c WHERE c.id = ANY(coalesce(v_ids, '{}'::text[])) AND c.parent_batch_id IS NOT NULL) s;
  SELECT COALESCE(jsonb_agg(x ORDER BY x->>'prod_date' DESC, x->>'batch_code'), '[]'::jsonb) INTO v_out FROM (
    SELECT jsonb_build_object(
      'id', b.id, 'batch_code', b.batch_code, 'warehouse_id', b.warehouse_id, 'warehouse_name', w.name,
      'prod_date', b.prod_date, 'machine_code', b.machine_code, 'shift', b.shift, 'status', b.status, 'qa_status', b.qa_status,
      'material_code', m.material_code, 'material_name', m.short_name, 'base_unit', m.base_unit,
      'part', b.part, 'parent_batch_id', b.parent_batch_id, 'route_name', b.route_name,
      'tank_path', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', q.kind, 'tank_code', q.tank_code, 'from_tank_code', q.from_code, 'step', q.step,
                 'qty', q.qty, 'machine_code', q.machine_code, 'off_route', q.off_route, 'at', q.at) ORDER BY q.at), '[]'::jsonb)
          FROM (SELECT mv.kind, tk.code AS tank_code, fk.code AS from_code, mes_route_node(b.route_graph, tl.node_id)->>'name' AS step,
                       sum(mv.qty) AS qty, max(mv.machine_code) AS machine_code, bool_or(mv.off_route) AS off_route, min(mv.created_at) AS at
                  FROM tank_movement mv JOIN production_tank tk ON tk.id = mv.tank_id
                  LEFT JOIN production_tank fk ON fk.id = mv.ref_tank_id
                  LEFT JOIN tank_lot tl ON tl.id = mv.tank_lot_id
                 WHERE mv.batch_id = b.id AND mv.kind IN ('FILL', 'TRANSFER_IN')
                 GROUP BY mv.kind, tk.code, fk.code, tl.node_id, date_trunc('second', mv.created_at)) q),
      'materials', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'pallet_code', c.pallet_code, 'material_code', cm.material_code, 'material_name', cm.short_name,
                 'base_unit', cm.base_unit, 'production_date', c.production_date, 'batch_lot', c.batch_lot,
                 'ncc_name', n.name, 'qty', c.qty, 'source', c.source, 'at', c.created_at)
               ORDER BY cm.material_code, c.created_at), '[]'::jsonb)
          FROM batch_consumption c
          JOIN "Material" cm ON cm.id = c.material_id
          LEFT JOIN "TransportCompany" n ON n.id = c.ncc_id   -- NCC dùng chung bảng ĐVVT / NCC
         WHERE c.batch_id = b.id AND c.reversed_at IS NULL),
      'runs', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'run_id', r.id, 'run_date', r.run_date, 'machine_code', r.machine_code, 'material_codes', r.material_codes,
                 'warehouse_id', r.warehouse_id, 'tank_code', tk.code, 'qty', d.qty,
                 'pallets', (SELECT COALESCE(jsonb_agg(pl.pallet_code ORDER BY pl.open_scan_at), '[]'::jsonb)
                               FROM packing_logs pl WHERE pl.run_id = r.id AND pl.status <> 'CANCELLED'))
               ORDER BY r.run_date, r.start_at), '[]'::jsonb)
          FROM (SELECT mv.packing_run_id, mv.tank_id, -sum(mv.qty) AS qty FROM tank_movement mv
                 WHERE mv.batch_id = b.id AND mv.kind = 'DRAW' AND mv.packing_run_id IS NOT NULL
                 GROUP BY mv.packing_run_id, mv.tank_id HAVING sum(mv.qty) < 0) d
          JOIN packing_runs r ON r.id = d.packing_run_id AND r.status <> 'CANCELLED'   -- 25/11: trang đã hủy không thuộc gia phả
          LEFT JOIN production_tank tk ON tk.id = d.tank_id)
    ) AS x
    FROM production_batch b
    JOIN "Warehouse" w ON w.id = b.warehouse_id
    JOIN "Material" m ON m.id = b.material_id
   WHERE b.id = ANY(coalesce(v_ids, ARRAY[]::text[]))
     AND (p_wh_ids IS NULL OR b.warehouse_id = ANY(p_wh_ids))
   LIMIT v_lim
  ) s;
  RETURN jsonb_build_object('batches', v_out);
END $function$;

-- danh sách mẻ: phiếu Base / Dịch + mọi bồn mẻ khai (29/11)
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
             'part', b.part, 'parent_batch_id', b.parent_batch_id, 'route_name', b.route_name,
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
