-- ============================================================================
-- 02/01/2027 (ca mô phỏng MES 4 giờ tại máy) — C244: BỒN KẸT, không rót được mà cũng không chuyển đi được
-- Cùng một bồn, với mẻ này là chặng CUỐI (chờ rót), với mẻ kia là chặng GIỮA (còn phải sang bồn khác). Đổ chung ⇒ rót bị chặn vì lô chặng giữa,
-- chuyển tiếp bị chặn vì lô chặng cuối không có chặng kế. Trong 10 phút đầu ca có 3 bồn kẹt gần 10.000 L.
-- Luật: đổ vào (nạp / chuyển) bồn đang chứa lô khác mà một bên ở chặng cuối, bên kia chưa ⇒ chặn STAGE_CLASH. Chuyển "ngoài quy trình" kèm lý do
-- vẫn được (lối thoát khi có sự cố). Hai bên cùng chưa cuối mà khác bồn kế ⇒ vẫn chỉ báo sớm như cũ; lúc gắn bồn nay báo sớm cả ca này.
-- Chạy SAU 20270102f_mes_just_done.sql.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.mes_tank_stage_clash(p_tank text, p_batch text, p_graph jsonb, p_node text)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT format('Bồn %s đang chứa lô %s %s, còn lô %s %s — đổ chung thì bồn không rót được mà cũng không chuyển tiếp được. %s bồn %s trước, hoặc dùng bồn khác',
           t.code, o.batch_code, CASE WHEN o.fin THEN 'chờ rót' ELSE format('còn phải chuyển tiếp (chặng "%s")', o.step) END,
           me.batch_code, CASE WHEN o.fin THEN format('còn phải chuyển tiếp (chặng "%s")', mes_route_node(p_graph, p_node)->>'name') ELSE 'tới đây là chờ rót' END,
           CASE WHEN o.fin THEN 'Rót hết' ELSE 'Chuyển hết' END, t.code)
    FROM production_tank t JOIN production_batch me ON me.id = p_batch
    CROSS JOIN LATERAL (
      SELECT ob.batch_code, mes_route_final(ob.route_graph, l.node_id) AS fin, mes_route_node(ob.route_graph, l.node_id)->>'name' AS step
        FROM tank_lot l JOIN production_batch ob ON ob.id = l.batch_id
       WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0 AND l.batch_id <> p_batch
         AND ob.route_graph IS NOT NULL AND l.node_id IS NOT NULL
         AND mes_route_final(ob.route_graph, l.node_id) <> mes_route_final(p_graph, p_node)
       ORDER BY l.created_at LIMIT 1) o
   WHERE t.id = p_tank AND p_graph IS NOT NULL AND p_node IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.mes_tank_stage_clash(text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_tank_stage_clash(text, text, jsonb, text) TO service_role;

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
  PERFORM 1 FROM production_tank WHERE id IN (p->>'from_tank_id', p->>'to_tank_id') ORDER BY id FOR NO KEY UPDATE;
  SELECT * INTO a FROM production_tank WHERE id = p->>'from_tank_id';
  SELECT * INTO b FROM production_tank WHERE id = p->>'to_tank_id';
  IF a.id IS NULL OR b.id IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  IF NOT b.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', b.code; END IF;
  IF a.warehouse_id <> b.warehouse_id THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Hai bồn phải cùng một kho'; END IF;
  IF a.unit <> b.unit THEN RAISE EXCEPTION 'MESERR:UNIT|Hai bồn khác đơn vị (% / %)', a.unit, b.unit; END IF;
  PERFORM mes_just_done(p, 'TRANSFER_OUT', v_qty, a.id, NULL, b.id);   -- C243
  -- từng lô đang trong bồn nguồn: chặng đích · mã hiệu lực · kết luận QA mang theo
  FOR l IN SELECT tl.id, tl.batch_id, tl.node_id, tl.qa_status, coalesce(tl.material_id, pb.material_id) AS mat, pb.route_graph, pb.part, pb.parent_batch_id,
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
        -- 1/12 (user chốt "chặn hẳn"): mẻ đã khai bồn các chặng sau ⇒ chỉ chuyển tới bồn ĐÃ CHỌN cho đúng chặng đó. Lối thoát khi bồn đã chọn hỏng:
        -- người có quyền "Ngoài quy trình" chuyển kèm lý do (ghi off_route). Mẻ chưa khai bồn nào (mở trước 1/12 / kho không in tem) giữ luật cũ.
        IF EXISTS (SELECT 1 FROM production_batch_stage_tank st WHERE st.batch_id = l.batch_id)
           AND NOT EXISTS (SELECT 1 FROM production_batch_stage_tank st WHERE st.batch_id = l.batch_id AND st.node_id = v_node AND st.tank_id = b.id) THEN
          IF NOT v_off THEN
            RAISE EXCEPTION 'MESERR:NOT_PLANNED|Bồn % không nằm trong các bồn đã chọn cho chặng "%" của mẻ % — chuyển tới bồn đã chọn trên mẻ', b.code,
              coalesce(mes_route_node(l.route_graph, v_node)->>'name', ''), l.batch_code;
          END IF;
          v_isoff := true;
        END IF;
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
    -- C244: không đổ chung lô chờ rót với lô còn phải chuyển tiếp
    IF NOT v_off THEN
      v_other := mes_tank_stage_clash(b.id, l.batch_id, l.route_graph, v_node);
      IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:STAGE_CLASH|%', v_other; END IF;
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
  PERFORM mes_batch_sync_qa(ARRAY(SELECT x->>'batch_id' FROM jsonb_array_elements(v_take->'parts') x));
  UPDATE production_tank SET updated_at = now() WHERE id = b.id;
  RETURN jsonb_build_object('parts', v_take->'parts', 'off_route', v_isoff, 'machine_code', v_machine);
END $function$;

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
  PERFORM 1 FROM production_tank WHERE id = ANY(v_tanks || ARRAY[p->>'tank_id']) ORDER BY id FOR NO KEY UPDATE;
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
  PERFORM mes_just_done(p, 'FILL', v_qty, NULL, b.id);   -- C243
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
    IF b.route_graph IS NOT NULL THEN   -- C244
      v_other := mes_tank_stage_clash(t.id, b.id, b.route_graph, mes_route_match(b.route_graph, NULL, b.part, t.id));
      IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:STAGE_CLASH|%', v_other; END IF;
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
      -- dịch nạp thêm chưa ai kiểm ⇒ lô đã Đạt quay về Chờ QA (cùng luật với chuyển bồn: phần chưa đạt đổ vào phần đã đạt)
      UPDATE tank_lot SET qty_in = qty_in + v_share, qty_remaining = qty_remaining + v_share, updated_at = now(),
             qa_status = CASE WHEN qa_status = 'RELEASED' THEN 'HOLD' ELSE qa_status END WHERE id = v_lot;
    END IF;
    INSERT INTO tank_movement (id, tank_id, tank_lot_id, batch_id, kind, qty, created_by, created_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, t.id, v_lot, b.id, 'FILL', v_share, p->>'actor_id', p->>'actor_name', now(), now());
    UPDATE production_tank SET updated_at = now() WHERE id = t.id;   -- tín hiệu realtime cho màn Bồn
    v_out := v_out || jsonb_build_object('tank_id', t.id, 'tank_code', t.code, 'qty', v_share, 'tank_lot_id', v_lot, 'content', v_cur + v_share, 'capacity', t.capacity);
  END LOOP;
  PERFORM mes_batch_sync_qa(ARRAY[b.id]);
  RETURN jsonb_build_object('tank_lot_id', v_out->0->>'tank_lot_id', 'content', (v_out->0->>'content')::numeric, 'capacity', (v_out->0->>'capacity')::numeric,
                            'tanks', v_out, 'qty', v_qty);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_tank_targets(p_tank text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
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
           'on_route', x.routed = x.matched, 'step', x.step, 'machine', x.machine, 'clash', x.clash) ORDER BY (x.routed = x.matched) DESC, d.code), '[]'::jsonb)
    INTO v_out
    FROM production_tank d
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE pb.route_graph IS NOT NULL) AS routed,
             count(*) FILTER (WHERE pb.route_graph IS NOT NULL AND m.node IS NOT NULL) AS matched,
             max(mes_route_node(pb.route_graph, m.node)->>'name') AS step,
             max(mes_route_machine(pb.route_graph, l.node_id, m.node)) AS machine,
             max(mes_tank_stage_clash(d.id, pb.id, pb.route_graph, m.node)) AS clash   -- C244
        FROM tank_lot l JOIN production_batch pb ON pb.id = l.batch_id
        CROSS JOIN LATERAL (SELECT CASE WHEN pb.route_graph IS NOT NULL AND l.node_id IS NOT NULL
                                        THEN mes_route_match(pb.route_graph, l.node_id, pb.part, d.id) END AS node) m
       WHERE l.tank_id = a.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0) x
   WHERE d.warehouse_id = a.warehouse_id AND d.id <> a.id AND d.is_active AND d.unit = a.unit;
  RETURN jsonb_build_object('source', v_src, 'targets', v_out);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_batch_next_tank_conflicts(p_batch text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH me AS (SELECT * FROM production_batch WHERE id = p_batch AND status = 'OPEN' AND route_graph IS NOT NULL),
  mine AS (   -- mọi bồn mẻ này đi qua: chặng đầu (đặt lúc mở mẻ) + các chặng sau
    SELECT bt.tank_id, mes_route_match(me.route_graph, NULL, me.part, bt.tank_id) AS node_id FROM me JOIN production_batch_tank bt ON bt.batch_id = me.id
    UNION SELECT st.tank_id, st.node_id FROM me JOIN production_batch_stage_tank st ON st.batch_id = me.id
  ),
  others AS (
    SELECT o.id, o.batch_code, o.route_graph, x.tank_id, x.node_id
      FROM me JOIN production_batch o ON o.warehouse_id = me.warehouse_id AND o.status = 'OPEN' AND o.id <> me.id AND o.route_graph IS NOT NULL
           -- mẻ BTP ⇄ mẻ dịch của nó hoà chung theo luật riêng (mes_mix_tank_conflict)
           AND o.id IS DISTINCT FROM me.parent_batch_id AND o.parent_batch_id IS DISTINCT FROM me.id
      CROSS JOIN LATERAL (
        SELECT bt.tank_id, mes_route_match(o.route_graph, NULL, o.part, bt.tank_id) AS node_id FROM production_batch_tank bt WHERE bt.batch_id = o.id
        UNION SELECT st.tank_id, st.node_id FROM production_batch_stage_tank st WHERE st.batch_id = o.id) x
     WHERE x.tank_id IN (SELECT tank_id FROM mine)
       -- mẻ kia đã đi qua và rời hẳn bồn này thì không còn gặp nhau
       AND (EXISTS (SELECT 1 FROM tank_lot l WHERE l.batch_id = o.id AND l.tank_id = x.tank_id AND l.status = 'ACTIVE' AND l.qty_remaining > 0)
            OR NOT EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = o.id AND mv.tank_id = x.tank_id))
  ),
  pair AS (
    SELECT m.tank_id, o.batch_code,
           m.node_id IS NOT NULL AND mes_route_final(me.route_graph, m.node_id) AS a_fin, o.node_id IS NOT NULL AND mes_route_final(o.route_graph, o.node_id) AS b_fin,
           m.node_id IS NOT NULL AND o.node_id IS NOT NULL AS known,
           ARRAY(SELECT DISTINCT st.tank_id FROM production_batch_stage_tank st, jsonb_array_elements(coalesce(me.route_graph->'edges', '[]'::jsonb)) e
                  WHERE st.batch_id = me.id AND e->>'from' = m.node_id AND e->>'to' = st.node_id) AS a,
           ARRAY(SELECT DISTINCT st.tank_id FROM production_batch_stage_tank st, jsonb_array_elements(coalesce(o.route_graph->'edges', '[]'::jsonb)) e
                  WHERE st.batch_id = o.id AND e->>'from' = o.node_id AND e->>'to' = st.node_id) AS b
      FROM me CROSS JOIN mine m JOIN others o ON o.tank_id = m.tank_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('tank', t.code, 'batch', p.batch_code,
           'mine_final', p.a_fin, 'theirs_final', p.b_fin,
           'mine',   (SELECT coalesce(jsonb_agg(c.code ORDER BY c.code), '[]'::jsonb) FROM production_tank c WHERE c.id = ANY (p.a)),
           'theirs', (SELECT coalesce(jsonb_agg(c.code ORDER BY c.code), '[]'::jsonb) FROM production_tank c WHERE c.id = ANY (p.b))) ORDER BY t.code, p.batch_code), '[]'::jsonb)
    FROM pair p JOIN production_tank t ON t.id = p.tank_id
   WHERE (cardinality(p.a) > 0 AND cardinality(p.b) > 0 AND NOT p.a && p.b)
      OR (p.known AND p.a_fin <> p.b_fin)   -- C244: một bên rót ở bồn này, bên kia còn phải chuyển tiếp
$function$;
