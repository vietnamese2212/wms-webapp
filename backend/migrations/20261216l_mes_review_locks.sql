-- 16/12 — Gemini kiểm lại đợt Sản xuất (20261216k): 6 lỗi, cả 6 tái hiện được.
--
-- 1. Kết luận QA của mẻ: tổng hợp từ các bồn phải nằm SAU khoá mẻ — hai người chấm hai bồn cùng lúc, người sau ghi đè bằng ảnh chụp cũ (mất "Không đạt" 15/15 lượt).
-- 2. Ngừng dùng bồn: hai người ngừng hai bồn CUỐI của một chặng cùng lúc đều qua ⇒ mọi lượt đổi loại / ngừng bồn xếp hàng một.
-- 3. Bồn đang có trang Sổ đóng gói mở không ngừng / không đổi loại; quy trình đang dùng không được chỉ định toàn bồn đã ngừng.
-- 4. Trang chốt tay (không pallet nào): số thùng quy đổi lấy từ tổng đã chốt, không phải 0.
BEGIN;

CREATE OR REPLACE FUNCTION public.mes_batch_sync_qa(p_ids text[]) RETURNS void LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  -- khoá mẻ ở một câu RIÊNG rồi mới tổng hợp: câu sau mới thấy lô mà người vừa nhả khoá đã ghi. NO KEY: không vướng khoá ngoại của dòng sổ bồn đang ghi
  PERFORM 1 FROM production_batch WHERE id = ANY(p_ids) ORDER BY id FOR NO KEY UPDATE;
  UPDATE production_batch b SET qa_status = agg.st, updated_at = now()
    FROM (SELECT l.batch_id, CASE WHEN bool_or(l.qa_status = 'REJECTED') THEN 'REJECTED' WHEN bool_or(coalesce(l.qa_status, 'HOLD') = 'HOLD') THEN 'HOLD' ELSE 'RELEASED' END AS st
            FROM tank_lot l WHERE l.batch_id = ANY(p_ids) AND l.status = 'ACTIVE' AND l.qty_remaining > 0 GROUP BY l.batch_id) agg
   WHERE b.id = agg.batch_id AND coalesce(b.qa_status, 'HOLD') <> 'REJECTED' AND b.qa_status IS DISTINCT FROM agg.st;
END $function$;

CREATE OR REPLACE FUNCTION public.mes_tank_qa(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE t record; v_st text := p->>'qa_status'; v_note text := nullif(left(btrim(coalesce(p->>'note', '')), 500), ''); v_ids text[]; v_codes text;
BEGIN
  IF v_st NOT IN ('HOLD', 'RELEASED', 'REJECTED') THEN RAISE EXCEPTION 'MESERR:KIND|Kết luận QA không hợp lệ'; END IF;
  IF v_st = 'REJECTED' AND v_note IS NULL THEN RAISE EXCEPTION 'MESERR:REASON|Không đạt phải ghi lý do'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT array_agg(DISTINCT l.batch_id) INTO v_ids FROM tank_lot l WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'MESERR:TANK_EMPTY|Bồn % đang trống — chưa có gì để kết luận', t.code; END IF;
  -- 2/12 QUAY LẠI MỘT BƯỚC: đưa bồn đã có kết luận về "Chờ QA" = gỡ kết luận ⇒ bắt buộc lý do (ghi vào qa_note của mẻ)
  IF v_st = 'HOLD' AND v_note IS NULL AND EXISTS (SELECT 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0 AND qa_status <> 'HOLD') THEN
    RAISE EXCEPTION 'MESERR:REASON|Gỡ kết luận QA của bồn % phải ghi lý do', t.code;
  END IF;
  UPDATE tank_lot SET qa_status = v_st, updated_at = now() WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  -- MES-03 (15/12, rà Gemini nhóm 6 — user để Claude quyết): mẻ nạp NHIỀU bồn ⇒ kết luận của MẺ = kết luận XẤU NHẤT trong các bồn còn dịch
  -- của mẻ (Không đạt > Chờ QA > Đạt), không phải lần bấm cuối. Bản cũ: bồn 2 Không đạt rồi bồn 1 Đạt ⇒ mẻ hiện Đạt.
  -- Ghi chú QA của mẻ chỉ thay khi kết luận của mẻ đi theo lần bấm này (bấm Đạt bồn 1 không xoá lý do Không đạt của bồn 2).
  -- Bồn vẫn rót / chặn theo kết luận của CHÍNH bồn (tank_lot.qa_status) — không đổi.
  PERFORM 1 FROM production_batch WHERE id = ANY(v_ids) ORDER BY id FOR NO KEY UPDATE;   -- 16/12: như mes_batch_sync_qa — hai người chấm hai bồn của một mẻ cùng lúc
  UPDATE production_batch b
     SET qa_status = agg.st,
         qa_note = CASE WHEN agg.st = v_st THEN v_note ELSE b.qa_note END,
         qa_at = now(), qa_by = p->>'actor_id', qa_by_name = p->>'actor_name', updated_at = now()
    FROM (SELECT l.batch_id,
                 CASE WHEN bool_or(l.qa_status = 'REJECTED') THEN 'REJECTED'
                      WHEN bool_or(coalesce(l.qa_status, 'HOLD') = 'HOLD') THEN 'HOLD'
                      ELSE 'RELEASED' END AS st
            FROM tank_lot l
           WHERE l.batch_id = ANY(v_ids) AND l.status = 'ACTIVE' AND l.qty_remaining > 0
           GROUP BY l.batch_id) agg
   WHERE b.id = agg.batch_id;
  SELECT string_agg(batch_code, ', ' ORDER BY batch_code) INTO v_codes FROM production_batch WHERE id = ANY(v_ids);
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  RETURN jsonb_build_object('batches', cardinality(v_ids), 'batch_codes', v_codes, 'qa_status', v_st);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_tank_update(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  t      record;
  v_cur  numeric;
  v_code text;
  v_type boolean;
  v_off  boolean;
  v_use  record;
BEGIN
  -- đổi loại / ngừng bồn xếp hàng một (trước khoá bồn): phép "chặng còn bồn khác" đọc bồn KHÁC, khoá riêng bồn này không đủ
  IF p ? 'tank_type' OR p ? 'is_active' THEN PERFORM pg_advisory_xact_lock(hashtext('mes_tank_config')); END IF;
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
  v_type := p ? 'tank_type' AND p->>'tank_type' IS DISTINCT FROM t.tank_type;
  v_off  := t.is_active AND p ? 'is_active' AND NOT coalesce((p->>'is_active')::boolean, true);
  IF v_type THEN
    IF v_cur > 0 THEN RAISE EXCEPTION 'MESERR:TANK_NOT_EMPTY|Bồn đang có hàng — không đổi loại bồn được'; END IF;
    IF v_code IS NOT NULL THEN RAISE EXCEPTION 'MESERR:TANK_NOT_EMPTY|Bồn đã đặt cho mẻ % (chưa nạp) — không đổi loại bồn được; đổi bồn của mẻ trước', v_code; END IF;
  END IF;
  IF v_type OR v_off THEN
    SELECT machine_code INTO v_code FROM packing_runs WHERE tank_id = t.id AND status = 'OPEN' LIMIT 1;
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:RUN_OPEN|Bồn % đang có trang Sổ đóng gói mở (máy %) — đóng hoặc huỷ trang đó trước', t.code, v_code;
    END IF;
    -- quy trình đang dùng GHIM bồn này vào một ô: đổi loại ⇒ ô đó sai loại; ngừng dùng ⇒ chặn khi ô không còn bồn ghim nào khác đang dùng
    SELECT r.name AS route, n->>'name' AS node INTO v_use
      FROM production_route r, jsonb_array_elements(coalesce(r.graph->'nodes', '[]'::jsonb)) n
     WHERE r.is_active AND coalesce(n->'tank_ids', '[]'::jsonb) ? t.id
       AND (v_type OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(n->'tank_ids') x(tid) JOIN production_tank o ON o.id = x.tid WHERE o.id <> t.id AND o.is_active))
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'MESERR:TANK_IN_USE|Quy trình bồn "%" đang chỉ định bồn % cho chặng "%" — sửa quy trình ở Cài đặt MES trước', v_use.route, t.code, v_use.node;
    END IF;
    -- mẻ đang chạy còn PHẢI TỚI chặng đã chọn bồn này (chưa nạp, hoặc dịch đang ở chặng trước đó)
    SELECT b.batch_code, mes_route_node(b.route_graph, st.node_id)->>'name' AS node INTO v_use
      FROM production_batch_stage_tank st JOIN production_batch b ON b.id = st.batch_id
     WHERE st.tank_id = t.id AND b.status = 'OPEN'
       AND (b.first_filled_at IS NULL OR EXISTS (SELECT 1 FROM tank_lot l WHERE l.batch_id = b.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0
                                                  AND (l.node_id IS NULL OR mes_route_reaches(b.route_graph, l.node_id, st.node_id))))
       AND (v_type OR NOT EXISTS (SELECT 1 FROM production_batch_stage_tank o JOIN production_tank ot ON ot.id = o.tank_id
                                   WHERE o.batch_id = st.batch_id AND o.node_id = st.node_id AND o.tank_id <> t.id AND ot.is_active))
     ORDER BY b.created_at LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'MESERR:TANK_IN_USE|Mẻ % đang chọn bồn % cho chặng "%" — %', v_use.batch_code, t.code, v_use.node,
        CASE WHEN v_type THEN 'chưa đổi loại bồn được' ELSE 'thêm bồn khác cho chặng đó hoặc chờ mẻ đi qua rồi mới ngừng dùng' END;
    END IF;
  END IF;
  UPDATE production_tank SET
    name      = CASE WHEN p ? 'name' THEN nullif(btrim(coalesce(p->>'name', '')), '') ELSE name END,
    capacity  = CASE WHEN p ? 'capacity' THEN (p->>'capacity')::numeric ELSE capacity END,
    unit      = CASE WHEN p ? 'unit' THEN p->>'unit' ELSE unit END,
    tank_type = CASE WHEN v_type THEN p->>'tank_type' ELSE tank_type END,
    is_active = CASE WHEN p ? 'is_active' THEN (p->>'is_active')::boolean ELSE is_active END,
    note      = CASE WHEN p ? 'note' THEN nullif(btrim(coalesce(p->>'note', '')), '') ELSE note END,
    updated_at = now(), updated_by = p->>'actor_name'
  WHERE id = t.id;
  RETURN (SELECT to_jsonb(x) FROM production_tank x WHERE x.id = t.id);
END $function$;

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
  -- giữ các bồn được ghim: không ai đổi loại / ngừng bồn giữa lúc kiểm và lúc lưu (mes_tank_update khoá cùng dòng)
  PERFORM 1 FROM production_tank WHERE id IN (SELECT jsonb_array_elements_text(coalesce(x->'tank_ids', '[]'::jsonb)) FROM jsonb_array_elements(v_graph->'nodes') x) ORDER BY id FOR SHARE;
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
    -- quy trình đang dùng: ô có chỉ định bồn thì phải còn ít nhất một bồn đang dùng (chiều còn lại của luật ngừng bồn)
    IF jsonb_array_length(coalesce(n->'tank_ids', '[]'::jsonb)) > 0
       AND coalesce((p->>'is_active')::boolean, (SELECT r.is_active FROM production_route r WHERE r.id = v_id), true)
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(n->'tank_ids') x(tid) JOIN production_tank t ON t.id = x.tid AND t.is_active) THEN
      RAISE EXCEPTION 'MESERR:ROUTE_INVALID|Ô "%": mọi bồn chỉ định đều đã ngừng dùng — chọn bồn đang dùng hoặc bỏ chỉ định bồn', coalesce(n->>'name', n->>'id');
    END IF;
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

-- Trang CHỐT TAY (đã đóng, không pallet nào): màn hình in qty_total đã chốt ⇒ số thùng quy từ chính số đó. Trang nhiều mã chỉ quy được khi các mã cùng quy cách.
CREATE OR REPLACE FUNCTION public.packing_runs_agg(p_run_ids uuid[]) RETURNS TABLE(run_id uuid, pallet_count integer, pallet_open integer, qty_sum numeric, qty_conv numeric)
 LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT l.run_id, count(*)::int, (count(*) FILTER (WHERE l.status = 'OPEN'))::int, coalesce(sum(l.qty_cartons), 0),
         round(coalesce(sum(qty_entry_decimal(l.qty_cartons, m.entry_unit, m.units_per_carton)), 0), 3)
    FROM packing_logs l LEFT JOIN "Material" m ON m.material_code = l.material_code
   WHERE l.run_id = ANY(p_run_ids) AND l.status <> 'CANCELLED'
   GROUP BY l.run_id
  UNION ALL
  SELECT r.id, 0, 0, 0, u.conv
    FROM packing_runs r
    CROSS JOIN LATERAL (SELECT min(qty_entry_decimal(r.qty_total, m.entry_unit, m.units_per_carton)) AS conv
                          FROM "Material" m WHERE m.material_code = ANY(coalesce(nullif(r.material_codes, '{}'), ARRAY[r.material_code]))
                        HAVING count(DISTINCT (coalesce(m.entry_unit, ''), coalesce(m.units_per_carton, 0))) = 1) u
   WHERE r.id = ANY(p_run_ids) AND r.status = 'CLOSED' AND coalesce(r.qty_total, 0) <> 0
     AND NOT EXISTS (SELECT 1 FROM packing_logs l WHERE l.run_id = r.id AND l.status <> 'CANCELLED')
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
