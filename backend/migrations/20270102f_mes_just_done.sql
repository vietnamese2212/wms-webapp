-- ============================================================================
-- 02/01/2027 (ca mô phỏng MES 4 giờ tại máy) — C243: HAI NGƯỜI CÙNG GHI MỘT VIỆC THÀNH HAI LẦN
-- Hai màn cùng mở, cùng điền sẵn "còn phải nạp 700 L", hai người bấm cách nhau dưới vài giây ⇒ sổ ghi 1.400 L. Cùng khuôn: cấp NVL (quét tem /
-- không tem), rót, xả, chuyển bồn. Mã chống gửi lặp (retryGuard) chỉ nhận ra CÙNG một người bấm lại, không nhận ra người thứ hai.
-- Luật: NGƯỜI KHÁC vừa ghi ĐÚNG việc đó, ĐÚNG lượng đó trong 60 giây ⇒ MES_JUST_DONE; màn hình hỏi, bấm "Ghi thêm" thì gửi lại kèm again = true.
-- Kiểm SAU khi khoá dòng bồn / dòng tồn nên người đến sau luôn thấy lượt của người trước.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.mes_just_done(p jsonb, p_kind text, p_qty numeric, p_tank text, p_batch text, p_subject text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_who text; v_at timestamptz; v_me text := coalesce(p->>'actor_id', ''); v_from timestamptz := clock_timestamp() - interval '60 seconds';
BEGIN
  IF coalesce((p->>'again')::boolean, false) THEN RETURN; END IF;
  IF p_kind = 'CONSUME' THEN
    -- một lượt "không tem" có thể chia nhiều dòng tồn ⇒ gộp theo giao dịch (updated_at = now() của lượt đó)
    SELECT max(c.created_by_name), max(c.created_at) INTO v_who, v_at FROM batch_consumption c
     WHERE c.batch_id = p_batch AND c.created_at > v_from AND c.reversed_at IS NULL AND coalesce(c.created_by, '') <> v_me
       AND CASE WHEN p_tank IS NOT NULL THEN c.entry_id = p_tank ELSE c.source = 'LOT' AND mes_lot_subject(c.material_id, c.production_date, c.batch_lot) = p_subject END
     GROUP BY c.updated_at, c.created_by HAVING abs(sum(c.qty) - p_qty) < 0.0005 ORDER BY 2 DESC LIMIT 1;
  ELSE
    -- nạp: tính theo MẺ (mẻ nhiều bồn chia đều trong một lượt) · còn lại: theo bồn, lượt của máy rót (sổ đóng gói) không tính
    SELECT max(m.created_by_name), max(m.created_at) INTO v_who, v_at FROM tank_movement m
     WHERE m.kind = p_kind AND m.created_at > v_from AND coalesce(m.created_by, '') <> v_me AND m.packing_run_id IS NULL
       AND CASE WHEN p_kind = 'FILL' THEN m.batch_id = p_batch ELSE m.tank_id = p_tank END AND (p_subject IS NULL OR m.ref_tank_id = p_subject)
     GROUP BY m.created_at, m.created_by HAVING abs(abs(sum(m.qty)) - p_qty) < 0.0005 ORDER BY 2 DESC LIMIT 1;
  END IF;
  IF v_at IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:JUST_DONE|% vừa % % lúc % — ghi nữa là thành hai lần', coalesce(v_who, 'Người khác'),
      CASE p_kind WHEN 'FILL' THEN 'nạp' WHEN 'DRAW' THEN 'khai rót' WHEN 'DISCARD' THEN 'xả' WHEN 'CONSUME' THEN 'cấp' ELSE 'chuyển' END,
      replace(trim_scale(p_qty)::text, '.', ','), to_char(v_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI:SS');
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.mes_just_done(jsonb, text, numeric, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_just_done(jsonb, text, numeric, text, text, text) TO service_role;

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

CREATE OR REPLACE FUNCTION public.mes_tank_draw(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  t      record;
  v_qty  numeric := COALESCE(nullif(p->>'qty', '')::numeric, 0);
  v_fin  boolean := COALESCE((p->>'finish')::boolean, false);
  v_run  text;
  v_take jsonb := NULL;
  v_done jsonb := NULL;
BEGIN
  IF v_qty < 0 OR (v_qty = 0 AND NOT v_fin) THEN RAISE EXCEPTION 'MESERR:QTY|Nhập lượng đã rót (lớn hơn 0), hoặc chọn Rót xong'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  -- bồn đang có trang Sổ đóng gói MỞ ⇒ lượng rót khai lúc đóng trang sổ (hai cửa cùng trừ một bồn thì chỉ một cửa được mở)
  SELECT machine_code INTO v_run FROM packing_runs WHERE tank_id = t.id AND status = 'OPEN' LIMIT 1;
  IF v_run IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:RUN_OPEN|Bồn % đang có trang Sổ đóng gói mở (máy %) — khai lượng rót khi đóng trang sổ đó', t.code, v_run;
  END IF;
  IF v_qty > 0 THEN PERFORM mes_just_done(p, 'DRAW', v_qty, t.id, NULL); END IF;   -- C243
  IF v_qty > 0 THEN
    v_take := mes_tank_take(jsonb_build_object('tank_id', t.id, 'qty', v_qty, 'kind', 'DRAW', 'qa_gate', p->>'qa_gate',
                'reason', nullif(left(btrim(coalesce(p->>'reason', '')), 500), ''), 'machine_code', nullif(left(upper(btrim(coalesce(p->>'machine_code', ''))), 20), ''),
                'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  END IF;
  IF v_fin THEN
    v_done := mes_tank_finish(jsonb_build_object('tank_id', t.id, 'reason', p->>'reason', 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  END IF;
  RETURN jsonb_build_object('drawn', v_qty, 'warnings', COALESCE(v_take->'warnings', '[]'::jsonb), 'finish', v_done,
           'content', (SELECT COALESCE(sum(qty_remaining), 0) FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE'));
END $function$;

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

CREATE OR REPLACE FUNCTION public.mes_tank_take(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  t        record;
  l        record;
  v_qty    numeric := (p->>'qty')::numeric;
  v_kind   text := p->>'kind';
  v_gate   text;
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
  v_rejb   text[];
  v_nf     text[];
  v_mix    text[];
  v_wtext  text;
BEGIN
  IF v_kind NOT IN ('DRAW', 'DISCARD', 'ADJUST', 'TRANSFER_OUT') THEN RAISE EXCEPTION 'MESERR:KIND|Loại thao tác bồn không hợp lệ'; END IF;
  IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Lượng lấy ra phải lớn hơn 0'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  PERFORM 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' FOR UPDATE;
  SELECT COALESCE(sum(qty_remaining), 0), count(*) INTO v_total, v_n FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  IF v_kind = 'DISCARD' AND p ? 'again' THEN PERFORM mes_just_done(p, 'DISCARD', v_qty, t.id, NULL); END IF;   -- C243: cửa Xả bỏ của người (nơi gọi nội bộ không gửi again)
  IF v_qty > v_total THEN
    RAISE EXCEPTION 'MESERR:TANK_SHORT|Bồn % chỉ đang chứa % % (cần %) — khớp lại mức bồn bằng "Điều chỉnh" nếu đồng hồ báo khác', t.code, v_total, t.unit, v_qty;
  END IF;
  -- 22/12 (user chốt): mẻ bị QA LOẠI ⇒ dịch của mẻ ở MỌI bồn chỉ được xả bỏ. Khoá mẻ trước khi đọc (cùng thứ tự bồn → lô → mẻ với mes_tank_qa):
  -- QA loại ở bồn khác cùng lúc với lượt rút thì người đến sau thấy kết luận mới.
  IF v_kind IN ('DRAW', 'TRANSFER_OUT') THEN
    PERFORM 1 FROM production_batch WHERE id IN (SELECT batch_id FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0) ORDER BY id FOR NO KEY UPDATE;
    SELECT array_agg(DISTINCT b.batch_code) INTO v_rejb FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND b.qa_status = 'REJECTED' AND coalesce(l2.qa_status, 'HOLD') <> 'REJECTED';
    IF v_rejb IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:QA_REJECTED|Mẻ % đã bị QA loại — dịch của mẻ còn trong bồn % chỉ được xả bỏ. QA muốn dùng lại: xả các bồn không đạt rồi kết luận Đạt lại ở bồn này', array_to_string(v_rejb, ', '), t.code;
    END IF;
  END IF;
  IF v_kind = 'TRANSFER_OUT' THEN
    SELECT array_agg(DISTINCT b.batch_code) INTO v_rej FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND l2.qa_status = 'REJECTED';
    IF v_rej IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:QA_REJECTED|Bồn % đang chứa lô bị QA loại: % — chỉ được xả bỏ (hoặc QA đổi kết luận), không chuyển sang bồn khác', t.code, array_to_string(v_rej, ', ');
    END IF;
  END IF;
  IF v_kind = 'DRAW' THEN
    v_gate := mes_tank_qa_gate(t.id);   -- 16/12: trước đây nơi gọi đọc trước rồi gửi vào ⇒ bồn vừa nhận lô khác là rút theo mức cũ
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
  -- chuyển bồn: lô chưa tới bồn đích ⇒ để mes_tank_transfer gọi sau
  IF v_kind <> 'TRANSFER_OUT' THEN PERFORM mes_batch_sync_qa(ARRAY(SELECT x->>'batch_id' FROM jsonb_array_elements(v_parts) x)); END IF;
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  RETURN jsonb_build_object('parts', v_parts, 'warnings', to_jsonb(v_warn), 'content', v_total - v_given, 'unit', t.unit);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_consume_scan(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_wh   text := mes_open_batch_wh(p->>'batch_id');
  v_qty  numeric := (p->>'qty')::numeric;
  v_rot  jsonb := COALESCE(p->'rotation', '{}'::jsonb);
  e      record;
  v_appr mes_expiry_approval;
  v_new  numeric;
  v_id   text := gen_random_uuid()::text;
BEGIN
  PERFORM mes_consume_flow_gate(p->>'batch_id');   -- 25/11 N1: luật luồng chặt kiểm TRONG giao dịch, sau khoá mẻ (FOR SHARE)
  IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Số lượng rút phải lớn hơn 0'; END IF;
  SELECT * INTO e FROM "InventoryEntry" WHERE id = p->>'entry_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy dòng tồn'; END IF;
  PERFORM mes_just_done(p, 'CONSUME', v_qty, e.id, p->>'batch_id');   -- C243
  PERFORM mes_no_norm_code_check(p->>'batch_id', e.material_id);   -- 27/11 KHÔNG ĐỊNH MỨC: mã lạ (không có trong danh sách của mẻ) ⇒ chặn
  IF e.warehouse_id IS DISTINCT FROM v_wh THEN
    RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Tem % không nằm trong kho của mẻ — chuyển hàng sang kho chế biến trước', e.pallet_code;
  END IF;
  IF e.status NOT IN ('IN_STOCK', 'PARTIAL') THEN
    RAISE EXCEPTION 'MESERR:NOT_IN_STOCK|Tem % không còn là hàng trong kho (trạng thái %) — không rút vào mẻ được', e.pallet_code, e.status;
  END IF;
  IF qa_is_hold(e.qa_status_id) THEN
    RAISE EXCEPTION 'MESERR:QA_HOLD|Tem % đang bị QA giữ — không rút vào mẻ được', e.pallet_code;
  END IF;
  IF e.expiry_calc IS NOT NULL AND e.expiry_calc < mes_vn_today() THEN
    SELECT * INTO v_appr FROM mes_expiry_approval WHERE batch_id = p->>'batch_id' AND subject_key = 'E:' || e.id;
    IF v_appr.status IS NULL OR v_appr.status = 'PENDING' THEN
      RAISE EXCEPTION 'MESERR:EXPIRED|Tem % đã hết hạn (HSD %) — chỉ cấp vào mẻ khi QA duyệt', e.pallet_code, to_char(e.expiry_calc, 'DD-MM-YYYY');
    ELSIF v_appr.status = 'REJECTED' THEN
      RAISE EXCEPTION 'MESERR:EXPIRED_REJECTED|QA đã từ chối dùng tem % (hết hạn %) cho mẻ này', e.pallet_code, to_char(e.expiry_calc, 'DD-MM-YYYY');
    END IF;
  END IF;
  IF COALESCE(e.cartons_remaining, e.cartons_imported, 0) - COALESCE(e.cartons_reserved, 0) < v_qty THEN
    RAISE EXCEPTION 'MESERR:SHORT|Tem % chỉ còn % có thể rút', e.pallet_code,
      COALESCE(e.cartons_remaining, e.cartons_imported, 0) - COALESCE(e.cartons_reserved, 0);
  END IF;
  PERFORM mes_qa_qty_over_check(p->>'batch_id', e.material_id, v_qty);   -- 27/12: mẻ QA nhập số ⇒ không cấp vượt
  v_new := COALESCE(e.cartons_remaining, e.cartons_imported, 0) - v_qty;
  UPDATE "InventoryEntry" SET cartons_remaining = v_new, status = inventory_entry_status(e.status, v_new, COALESCE(e.cartons_imported, 0), e.cartons_reserved),
         updated_at = now() WHERE id = e.id;
  INSERT INTO batch_consumption (id, batch_id, entry_id, pallet_code, material_id, production_date, batch_lot, ncc_id,
         qty, source, created_by, created_by_name, created_at, updated_at,
         rotation_violation, rotation_principle, rotation_best_date, rotation_override_reason, expiry_approval_id)
  VALUES (v_id, p->>'batch_id', e.id, e.pallet_code, e.material_id, e.production_date::date, e.batch, e.ncc_id,
         v_qty, 'SCAN', p->>'actor_id', p->>'actor_name', clock_timestamp(), now(),
         CASE WHEN v_rot ? 'violation' THEN (v_rot->>'violation')::boolean END,
         NULLIF(v_rot->>'principle', ''), NULLIF(v_rot->>'best_date', ''), NULLIF(v_rot->>'override_reason', ''), v_appr.id);
  RETURN jsonb_build_object('rows', jsonb_build_array(jsonb_build_object('id', v_id, 'entry_id', e.id, 'pallet_code', e.pallet_code,
    'qty', v_qty, 'remaining', v_new, 'rotation_violation', (v_rot->>'violation')::boolean, 'expiry_approval_id', v_appr.id)));
END $function$;

CREATE OR REPLACE FUNCTION public.mes_consume_lot(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_wh    text := mes_open_batch_wh(p->>'batch_id');
  v_qty   numeric := (p->>'qty')::numeric;
  v_date  date := nullif(p->>'production_date', '')::date;
  v_lot   text := nullif(btrim(coalesce(p->>'batch_lot', '')), '');
  v_rot   jsonb := COALESCE(p->'rotation', '{}'::jsonb);
  v_appr  mes_expiry_approval;
  v_exp   date;
  v_left  numeric;
  v_avail numeric := 0;
  v_take  numeric;
  v_new   numeric;
  v_id    text;
  v_rows  jsonb := '[]'::jsonb;
  v_code  text;
  v_tem   numeric;
  e       record;
BEGIN
  PERFORM mes_consume_flow_gate(p->>'batch_id');   -- 25/11 N1: luật luồng chặt kiểm TRONG giao dịch, sau khoá mẻ (FOR SHARE)
  IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Số lượng rút phải lớn hơn 0'; END IF;
  v_left := v_qty;
  PERFORM mes_no_norm_code_check(p->>'batch_id', p->>'material_id');   -- 27/11 KHÔNG ĐỊNH MỨC: mã lạ ⇒ chặn
  PERFORM mes_qa_qty_over_check(p->>'batch_id', p->>'material_id', v_qty, false);   -- 27/12: mẻ QA nhập số ⇒ không cấp vượt
  SELECT upper(material_code) INTO v_code FROM "Material" WHERE id = p->>'material_id';
  -- HẾT HẠN: lô (hàng không tem cấp được) có dòng quá HSD ⇒ phải có QA duyệt lô này cho mẻ này
  SELECT min(expiry_calc) INTO v_exp FROM "InventoryEntry"
   WHERE warehouse_id = v_wh AND material_id = p->>'material_id' AND status IN ('IN_STOCK', 'PARTIAL')
     AND (production_date::date IS NOT DISTINCT FROM v_date)
     AND nullif(btrim(coalesce(batch, '')), '') IS NOT DISTINCT FROM v_lot
     AND NOT qa_is_hold(qa_status_id)
     AND COALESCE(cartons_remaining, cartons_imported, 0) - COALESCE(cartons_reserved, 0) > 0
     AND upper(pallet_code) = v_code;
  IF v_exp IS NOT NULL AND v_exp < mes_vn_today() THEN
    SELECT * INTO v_appr FROM mes_expiry_approval WHERE batch_id = p->>'batch_id' AND subject_key = mes_lot_subject(p->>'material_id', v_date, v_lot);
    IF v_appr.status IS NULL OR v_appr.status = 'PENDING' THEN
      RAISE EXCEPTION 'MESERR:EXPIRED|Lô % đã hết hạn (HSD %) — chỉ cấp vào mẻ khi QA duyệt', coalesce(v_lot, to_char(v_date, 'DD-MM-YYYY'), '—'), to_char(v_exp, 'DD-MM-YYYY');
    ELSIF v_appr.status = 'REJECTED' THEN
      RAISE EXCEPTION 'MESERR:EXPIRED_REJECTED|QA đã từ chối dùng lô % (hết hạn %) cho mẻ này', coalesce(v_lot, to_char(v_date, 'DD-MM-YYYY'), '—'), to_char(v_exp, 'DD-MM-YYYY');
    END IF;
  END IF;
  FOR e IN
    SELECT * FROM "InventoryEntry"
     WHERE warehouse_id = v_wh AND material_id = p->>'material_id'
       AND status IN ('IN_STOCK', 'PARTIAL')
       AND (production_date::date IS NOT DISTINCT FROM v_date)
       AND nullif(btrim(coalesce(batch, '')), '') IS NOT DISTINCT FROM v_lot   -- ĐÚNG lô đã chọn: lô không mã lô ≠ lô có mã lô cùng NSX
       AND NOT qa_is_hold(qa_status_id)
       AND COALESCE(cartons_remaining, cartons_imported, 0) - COALESCE(cartons_reserved, 0) > 0
       AND upper(pallet_code) = v_code   -- CHỈ hàng không có tem (tồn gộp, mã tem = mã hàng); hàng có tem QR phải quét
     ORDER BY expiry_calc NULLS LAST, created_at, id
     FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(v_left, COALESCE(e.cartons_remaining, e.cartons_imported, 0) - COALESCE(e.cartons_reserved, 0));
    v_new  := COALESCE(e.cartons_remaining, e.cartons_imported, 0) - v_take;
    UPDATE "InventoryEntry" SET cartons_remaining = v_new, status = inventory_entry_status(e.status, v_new, COALESCE(e.cartons_imported, 0), e.cartons_reserved),
           updated_at = now() WHERE id = e.id;
    v_id := gen_random_uuid()::text;
    INSERT INTO batch_consumption (id, batch_id, entry_id, pallet_code, material_id, production_date, batch_lot, ncc_id,
           qty, source, created_by, created_by_name, created_at, updated_at,
           rotation_violation, rotation_principle, rotation_best_date, rotation_override_reason, expiry_approval_id)
    VALUES (v_id, p->>'batch_id', e.id, e.pallet_code, e.material_id, e.production_date::date, e.batch, e.ncc_id,
           v_take, 'LOT', p->>'actor_id', p->>'actor_name', clock_timestamp(), now(),
           CASE WHEN v_rot ? 'violation' THEN (v_rot->>'violation')::boolean END,
           NULLIF(v_rot->>'principle', ''), NULLIF(v_rot->>'best_date', ''), NULLIF(v_rot->>'override_reason', ''), v_appr.id);
    v_rows := v_rows || jsonb_build_object('id', v_id, 'entry_id', e.id, 'pallet_code', e.pallet_code, 'qty', v_take, 'remaining', v_new,
                'rotation_violation', (v_rot->>'violation')::boolean, 'expiry_approval_id', v_appr.id);
    v_avail := v_avail + v_take;
    v_left  := v_left - v_take;
  END LOOP;
  IF v_left > 0 THEN
    SELECT COALESCE(sum(COALESCE(cartons_remaining, cartons_imported, 0) - COALESCE(cartons_reserved, 0)), 0) INTO v_tem FROM "InventoryEntry"
     WHERE warehouse_id = v_wh AND material_id = p->>'material_id' AND status IN ('IN_STOCK', 'PARTIAL')
       AND (production_date::date IS NOT DISTINCT FROM v_date) AND nullif(btrim(coalesce(batch, '')), '') IS NOT DISTINCT FROM v_lot
       AND NOT qa_is_hold(qa_status_id) AND upper(pallet_code) <> v_code
       AND COALESCE(cartons_remaining, cartons_imported, 0) - COALESCE(cartons_reserved, 0) > 0;
    IF v_tem > 0 THEN
      RAISE EXCEPTION 'MESERR:MUST_SCAN|Lô này còn % nằm trên pallet / bao CÓ TEM QR — quét tem để cấp (chỉ hàng không có tem mới chọn lô bằng tay)', v_tem;
    END IF;
    RAISE EXCEPTION 'MESERR:SHORT|Lô đã chọn chỉ còn % có thể rút (cần %)', v_avail, v_qty;   -- huỷ cả giao dịch
  END IF;
  PERFORM mes_just_done(p, 'CONSUME', v_qty, NULL, p->>'batch_id', mes_lot_subject(p->>'material_id', v_date, v_lot));   -- C243
  PERFORM mes_qa_qty_over_check(p->>'batch_id', p->>'material_id', 0);   -- chốt sau khi trừ tồn, có khoá dòng phiếu: hai người cấp cùng lúc không vượt
  RETURN jsonb_build_object('rows', v_rows);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_tank_transfer_undo(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  a        record;   -- bồn NGUỒN (dịch quay về)
  b        record;   -- bồn ĐÍCH (đang giữ dịch của lần chuyển)
  r        record;
  v_reason text := nullif(left(btrim(coalesce(p->>'reason', '')), 500), '');
  v_at     timestamptz;
  v_from   text;
  v_at2    timestamptz;
  v_ids    text[];
  v_qty    numeric := 0;
  v_cur    numeric;
  v_other  text;
  v_lots   jsonb;
  v_codes  text;
  kv       record;
BEGIN
  IF v_reason IS NULL OR length(v_reason) < 3 THEN RAISE EXCEPTION 'MESERR:REASON|Huỷ chuyển bồn phải ghi lý do'; END IF;
  SELECT created_at, ref_tank_id INTO v_at, v_from FROM tank_movement WHERE tank_id = p->>'tank_id' AND kind = 'TRANSFER_IN' ORDER BY created_at DESC LIMIT 1;
  IF v_at IS NULL OR v_from IS NULL THEN RAISE EXCEPTION 'MESERR:NO_TRANSFER|Bồn này chưa nhận lần chuyển nào để huỷ'; END IF;
  -- C243: màn gửi kèm lần chuyển người dùng ĐANG NHÌN; người khác vừa huỷ / vừa chuyển thêm ⇒ không gỡ nhầm lần chuyển khác
  IF nullif(p->>'seen_at', '') IS NOT NULL AND (p->>'seen_at')::timestamptz IS DISTINCT FROM v_at THEN
    RAISE EXCEPTION 'MESERR:NOT_LAST|Lần chuyển này vừa được người khác huỷ, hoặc bồn vừa có lần chuyển mới — xem lại bồn rồi làm tiếp';
  END IF;
  -- khoá hai bồn theo thứ tự id (như mes_tank_transfer) rồi đọc lại — người khác vừa chuyển tiếp thì thấy ngay
  PERFORM 1 FROM production_tank WHERE id IN (p->>'tank_id', v_from) ORDER BY id FOR NO KEY UPDATE;
  SELECT created_at INTO v_at2 FROM tank_movement WHERE tank_id = p->>'tank_id' AND kind = 'TRANSFER_IN' ORDER BY created_at DESC LIMIT 1;
  IF v_at2 IS DISTINCT FROM v_at THEN RAISE EXCEPTION 'MESERR:NOT_LAST|Bồn vừa có lần chuyển mới — tải lại rồi thử lại'; END IF;
  SELECT * INTO b FROM production_tank WHERE id = p->>'tank_id';
  SELECT * INTO a FROM production_tank WHERE id = v_from;
  SELECT array_agg(DISTINCT batch_id) INTO v_ids FROM tank_movement WHERE tank_id = b.id AND kind = 'TRANSFER_IN' AND created_at = v_at AND ref_tank_id = a.id;
  IF NOT a.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đã ngừng dùng — không trả dịch về được', a.code; END IF;
  SELECT machine_code INTO v_other FROM packing_runs WHERE tank_id = b.id AND status = 'OPEN' LIMIT 1;
  IF v_other IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:RUN_OPEN|Bồn % đang có trang Sổ đóng gói mở (máy %) — đóng hoặc huỷ trang đó rồi mới huỷ chuyển', b.code, v_other;
  END IF;
  -- CHỈ GỠ BƯỚC CUỐI: sau lần chuyển, bồn đích và các mẻ trong lần chuyển chưa có thao tác bồn nào khác
  IF EXISTS (SELECT 1 FROM tank_movement WHERE created_at > v_at AND (tank_id = b.id OR batch_id = ANY(v_ids))) THEN
    RAISE EXCEPTION 'MESERR:NOT_LAST|Sau lần chuyển % → % đã có thao tác khác (chuyển tiếp / rót / xả / điều chỉnh) — gỡ thao tác sau trước; dịch đã đi thật thì dùng Điều chỉnh mức', a.code, b.code;
  END IF;
  FOR r IN SELECT mv.qty, tl.status AS lst, tl.qty_remaining AS lrem, tl.qa_status AS lqa, tl.node_id, pb.route_graph, pb.batch_code
             FROM tank_movement mv JOIN tank_lot tl ON tl.id = mv.tank_lot_id JOIN production_batch pb ON pb.id = mv.batch_id
            WHERE mv.tank_id = b.id AND mv.kind = 'TRANSFER_IN' AND mv.created_at = v_at AND mv.ref_tank_id = a.id LOOP
    IF r.lst <> 'ACTIVE' OR r.lrem < r.qty THEN
      RAISE EXCEPTION 'MESERR:NOT_LAST|Dịch của lô % ở bồn % không còn đủ như lúc chuyển — không huỷ chuyển được', r.batch_code, b.code;
    END IF;
    -- chặng đích cần QA và QA đã kết luận ở đó ⇒ gỡ QA bồn trước (quay lại từng bước)
    IF r.route_graph IS NOT NULL AND coalesce((mes_route_node(r.route_graph, r.node_id)->>'qa')::boolean, false) AND r.lqa <> 'HOLD' THEN
      RAISE EXCEPTION 'MESERR:QA_DONE|QA đã kết luận ở bồn % cho lô % — gỡ QA bồn (về "Chờ QA") rồi mới huỷ chuyển', b.code, r.batch_code;
    END IF;
  END LOOP;
  -- bồn nguồn nay phải còn nhận lại được: không chứa mã khác, còn đủ chỗ
  FOR r IN SELECT mv.tank_lot_id, -mv.qty AS q, coalesce(tl.material_id, pb.material_id) AS mat
             FROM tank_movement mv JOIN tank_lot tl ON tl.id = mv.tank_lot_id JOIN production_batch pb ON pb.id = mv.batch_id
            WHERE mv.tank_id = a.id AND mv.kind = 'TRANSFER_OUT' AND mv.created_at = v_at AND mv.ref_tank_id = b.id LOOP
    SELECT m.material_code INTO v_other FROM tank_lot l2 JOIN production_batch ob ON ob.id = l2.batch_id
      JOIN "Material" m ON m.id = coalesce(l2.material_id, ob.material_id)
     WHERE l2.tank_id = a.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND coalesce(l2.material_id, ob.material_id) <> r.mat LIMIT 1;
    IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % nay đang chứa mã % — không trả dịch về được', a.code, v_other; END IF;
    SELECT x.batch_code INTO v_other FROM mes_tank_incoming(ARRAY[a.id]) x WHERE x.material_id <> r.mat LIMIT 1;
    IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đã đặt cho mẻ % (mã khác) — đổi bồn của mẻ đó rồi mới trả dịch về', a.code, v_other; END IF;
    v_qty := v_qty + r.q;
  END LOOP;
  IF v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:NO_TRANSFER|Không tìm thấy dòng chuyển đi tương ứng ở bồn %', a.code; END IF;
  SELECT COALESCE(sum(qty_remaining), 0) INTO v_cur FROM tank_lot WHERE tank_id = a.id AND status = 'ACTIVE';
  IF v_cur + v_qty > a.capacity THEN
    RAISE EXCEPTION 'MESERR:OVER_CAPACITY|Bồn % chỉ còn chỗ cho % % — không trả đủ % về được', a.code, a.capacity - v_cur, a.unit, v_qty;
  END IF;

  INSERT INTO tank_fill_void (id, kind, batch_id, tank_id, from_tank_id, qty, filled_at, filled_by_name, reason, voided_by, voided_by_name, created_at, updated_at)
  SELECT gen_random_uuid()::text, 'TRANSFER', mv.batch_id, b.id, a.id, mv.qty, mv.created_at, mv.created_by_name, v_reason, p->>'actor_id', p->>'actor_name', now(), now()
    FROM tank_movement mv WHERE mv.tank_id = b.id AND mv.kind = 'TRANSFER_IN' AND mv.created_at = v_at AND mv.ref_tank_id = a.id;
  -- bồn nguồn: trả lượng về đúng lô cũ (giữ lúc nạp, hạn lưu, chặng, kết luận QA của lô đó)
  UPDATE tank_lot tl SET qty_remaining = tl.qty_remaining + x.q, status = 'ACTIVE', emptied_at = NULL, updated_at = now()
    FROM (SELECT mv.tank_lot_id, sum(-mv.qty) AS q FROM tank_movement mv
           WHERE mv.tank_id = a.id AND mv.kind = 'TRANSFER_OUT' AND mv.created_at = v_at AND mv.ref_tank_id = b.id GROUP BY 1) x
   WHERE tl.id = x.tank_lot_id;
  SELECT jsonb_object_agg(x.tank_lot_id, x.q) INTO v_lots
    FROM (SELECT mv.tank_lot_id, sum(mv.qty) AS q FROM tank_movement mv
           WHERE mv.tank_id = b.id AND mv.kind = 'TRANSFER_IN' AND mv.created_at = v_at AND mv.ref_tank_id = a.id GROUP BY 1) x;
  DELETE FROM tank_movement WHERE created_at = v_at
     AND ((tank_id = b.id AND kind = 'TRANSFER_IN' AND ref_tank_id = a.id) OR (tank_id = a.id AND kind = 'TRANSFER_OUT' AND ref_tank_id = b.id));
  -- bồn đích: lô do chính lần chuyển này tạo ra thì xoá; lô đã có từ lần chuyển trước thì trừ lại
  FOR kv IN SELECT key, value::numeric AS q FROM jsonb_each_text(coalesce(v_lots, '{}'::jsonb)) LOOP
    IF EXISTS (SELECT 1 FROM tank_movement WHERE tank_lot_id = kv.key) THEN
      UPDATE tank_lot SET qty_in = GREATEST(qty_in - kv.q, 0), qty_remaining = GREATEST(qty_remaining - kv.q, 0),
             status = CASE WHEN qty_remaining - kv.q <= 0 THEN 'EMPTY' ELSE 'ACTIVE' END,
             emptied_at = CASE WHEN qty_remaining - kv.q <= 0 THEN now() ELSE emptied_at END, updated_at = now() WHERE id = kv.key;
    ELSE
      DELETE FROM tank_lot WHERE id = kv.key;
    END IF;
  END LOOP;
  PERFORM mes_batch_sync_qa(v_ids);
  UPDATE production_tank SET updated_at = now() WHERE id IN (a.id, b.id);
  SELECT string_agg(batch_code, ', ' ORDER BY batch_code) INTO v_codes FROM production_batch WHERE id = ANY(v_ids);
  RETURN jsonb_build_object('from_code', a.code, 'to_code', b.code, 'qty', v_qty, 'batch_codes', v_codes);
END $function$;
