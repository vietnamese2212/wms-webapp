-- 22/12 — năm luật user chốt sau đêm đóng vai vận hành + các lỗi nhỏ còn mở
-- 1. mes_tank_take: mẻ bị QA loại thì dịch của mẻ ở mọi bồn chỉ được xả bỏ (không rút, không chuyển).
-- 2. leave_update: đơn nghỉ đã bị từ chối không sửa được nữa.
-- 3. inbound_return_log: sổ nhận hàng trả chia phần THỪA dưới khoá (hai người nhận hàng lẻ của một tem cùng lúc trước đây cùng thấy còn chỗ).
-- 4. Mã hàng / mã vị trí / tem còn sống chỉ khác chữ hoa thường không thành hai bản ghi.
BEGIN;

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
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  PERFORM 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' FOR UPDATE;
  SELECT COALESCE(sum(qty_remaining), 0), count(*) INTO v_total, v_n FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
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

CREATE OR REPLACE FUNCTION public.leave_update(p_id text, p_patch jsonb, p_may_approve boolean, p_actor text) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE l "LeaveRequest"%ROWTYPE; v_from date; v_to date; v_type text; v_reset boolean;
BEGIN
  SELECT * INTO l FROM "LeaveRequest" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF l.status = 'REJECTED' THEN RETURN jsonb_build_object('error', 'REJECTED'); END IF;   -- 22/12: đơn đã bị từ chối là việc đã xong, muốn nghỉ thì nộp đơn mới
  v_from := coalesce((p_patch->>'date_from')::date, l.date_from);
  v_to   := coalesce((p_patch->>'date_to')::date, l.date_to);
  v_type := coalesce(p_patch->>'leave_type', l.leave_type);
  IF v_to < v_from THEN RETURN jsonb_build_object('error', 'RANGE'); END IF;
  v_reset := l.status = 'APPROVED' AND (v_from, v_to, v_type) IS DISTINCT FROM (l.date_from, l.date_to, l.leave_type);
  IF v_reset AND NOT p_may_approve THEN RETURN jsonb_build_object('error', 'APPROVED'); END IF;
  UPDATE "LeaveRequest" SET date_from = v_from, date_to = v_to, leave_type = v_type,
         reason = CASE WHEN p_patch ? 'reason' THEN nullif(p_patch->>'reason', '') ELSE reason END,
         status = CASE WHEN v_reset THEN 'PENDING' ELSE status END,
         approved_by = CASE WHEN v_reset THEN NULL ELSE approved_by END, approved_at = CASE WHEN v_reset THEN NULL ELSE approved_at END,
         updated_at = now(), updated_by = p_actor
   WHERE id = p_id;
  IF v_reset THEN PERFORM leave_clear_attendance(l.id, l.employee_id, l.date_from, l.date_to); END IF;
  RETURN jsonb_build_object('ok', true);
END $function$;

CREATE OR REPLACE FUNCTION public.inbound_return_log(p jsonb) RETURNS numeric LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_qty numeric := (p->>'qty_base')::numeric; v_got numeric; v_in numeric;
BEGIN
  -- một chuyến × một tem gốc: từng lượt một. Câu đếm chạy SAU khoá nên thấy dòng người trước vừa ghi
  PERFORM pg_advisory_xact_lock(hashtextextended('ret:' || (p->>'gdo_id') || ':' || (p->>'source_pallet_code'), 0));
  SELECT coalesce(sum(s.qty_base), 0) INTO v_got FROM inbound_return_scan s JOIN inbound_return r ON r.id = s.return_id
   WHERE r.gdo_id = p->>'gdo_id' AND s.source_pallet_code = p->>'source_pallet_code' AND NOT s.surplus;
  v_in := least(v_qty, greatest(0, (p->>'shipped')::numeric - v_got));
  INSERT INTO inbound_return_scan (id, return_id, import_order_id, entry_id, source_pallet_code, merged, qty_base, surplus, created_by, created_at, updated_at)
  SELECT gen_random_uuid()::text, p->>'return_id', p->>'import_order_id', p->>'entry_id', p->>'source_pallet_code', coalesce((p->>'merged')::boolean, false), x.q, x.s, p->>'actor', now(), now()
    FROM (VALUES (v_in, false), (v_qty - v_in, true)) x(q, s) WHERE x.q > 0;
  RETURN v_qty - v_in;
END $function$;
REVOKE ALL ON FUNCTION public.inbound_return_log(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbound_return_log(jsonb) TO service_role;

CREATE UNIQUE INDEX IF NOT EXISTS uq_material_code_ci ON public."Material" (upper(material_code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_location_code_ci ON public."Location" (upper(location_code));
-- cùng điều kiện với uq_inventory_active_wh_pallet (giữ nguyên index đó: đường tra tem khớp đúng chữ dùng nó)
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_active_wh_pallet_ci ON public."InventoryEntry"
  (warehouse_id, upper(pallet_code), COALESCE(production_date, '1900-01-01 00:00:00'::timestamp without time zone)) NULLS NOT DISTINCT
  WHERE status = ANY (ARRAY['IN_STOCK'::text, 'PARTIAL'::text, 'QUARANTINE'::text, 'LOOSE_PICKING'::text]);

NOTIFY pgrst, 'reload schema';

COMMIT;
