-- 03/01/2027 — Form Chuyển bồn báo ngay lúc CHỌN khi bồn đích đang chứa (hoặc đã đặt cho) mã khác; trước đây bấm Xác nhận mới biết.
-- Không đổi luật "một bồn một mã": câu chặn tách ra một hàm, cửa ghi (mes_tank_transfer) và form (mes_tank_targets) cùng gọi.
CREATE OR REPLACE FUNCTION public.mes_lot_mat_at(p_graph jsonb, p_node text, p_part text, p_batch_mat text, p_cur text)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE WHEN p_graph IS NULL OR p_node IS NULL OR mes_route_node(p_graph, p_node)->>'branch' IS DISTINCT FROM 'MIX' THEN p_cur
              WHEN p_part = 'DICH' THEN coalesce((SELECT dm.dich_parent_id FROM "Material" dm WHERE dm.id = p_batch_mat), p_batch_mat)
              ELSE p_batch_mat END
$$;
CREATE OR REPLACE FUNCTION public.mes_tank_mix_clash(p_tank text, p_mat text)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(
    (SELECT format('Bồn %s đang chứa mã %s — không trộn mã khác', t.code, m.material_code)
       FROM tank_lot l JOIN production_batch b ON b.id = l.batch_id JOIN "Material" m ON m.id = coalesce(l.material_id, b.material_id)
      WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND coalesce(l.material_id, b.material_id) <> p_mat LIMIT 1),
    (SELECT format('Bồn %s đã đặt cho mẻ %s (mã khác) — chọn bồn khác', t.code, x.batch_code)
       FROM mes_tank_incoming(ARRAY[t.id]) x WHERE x.material_id <> p_mat LIMIT 1))
    FROM production_tank t WHERE t.id = p_tank
$$;
REVOKE ALL ON FUNCTION public.mes_lot_mat_at(jsonb, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mes_tank_mix_clash(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_lot_mat_at(jsonb, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.mes_tank_mix_clash(text, text) TO service_role;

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
          v_newmat := mes_lot_mat_at(l.route_graph, v_node, l.part, l.bmat, l.mat);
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
  -- một bồn một mã (kể cả bồn đã đặt cho mẻ chưa nạp mang mã khác): cùng hàm với form chọn bồn đích
  v_other := mes_tank_mix_clash(b.id, v_mat);
  IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|%', v_other; END IF;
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
           'on_route', x.routed = x.matched, 'step', x.step, 'machine', x.machine, 'clash', x.clash,
           'holds', (SELECT hm.material_code FROM tank_lot z JOIN production_batch zb ON zb.id = z.batch_id JOIN "Material" hm ON hm.id = coalesce(z.material_id, zb.material_id)
                      WHERE z.tank_id = d.id AND z.status = 'ACTIVE' AND z.qty_remaining > 0 ORDER BY z.created_at LIMIT 1),
           'mix', x.mix) ORDER BY (x.routed = x.matched) DESC, d.code), '[]'::jsonb)
    INTO v_out
    FROM production_tank d
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE pb.route_graph IS NOT NULL) AS routed,
             count(*) FILTER (WHERE pb.route_graph IS NOT NULL AND m.node IS NOT NULL) AS matched,
             max(mes_route_node(pb.route_graph, m.node)->>'name') AS step,
             max(mes_route_machine(pb.route_graph, l.node_id, m.node)) AS machine,
             max(mes_tank_stage_clash(d.id, pb.id, pb.route_graph, m.node)) AS clash,   -- C244
             -- mã của lô KHI TỚI bồn đích (bồn hoà chung: dịch mang mã BTP); ngoài quy trình thì theo ô bất kỳ khớp bồn, như lúc ghi
             max(mes_tank_mix_clash(d.id, mes_lot_mat_at(pb.route_graph, coalesce(m.node, mes_route_any(pb.route_graph, d.id)), pb.part, pb.material_id, coalesce(l.material_id, pb.material_id)))) AS mix
        FROM tank_lot l JOIN production_batch pb ON pb.id = l.batch_id
        CROSS JOIN LATERAL (SELECT CASE WHEN pb.route_graph IS NOT NULL AND l.node_id IS NOT NULL
                                        THEN mes_route_match(pb.route_graph, l.node_id, pb.part, d.id) END AS node) m
       WHERE l.tank_id = a.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0) x
   WHERE d.warehouse_id = a.warehouse_id AND d.id <> a.id AND d.is_active AND d.unit = a.unit;
  RETURN jsonb_build_object('source', v_src, 'targets', v_out);
END $function$;

NOTIFY pgrst, 'reload schema';
