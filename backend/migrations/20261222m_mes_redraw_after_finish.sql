-- 22/12/2026 — "Sửa lượng rút bồn" (mes_run_redraw) sau khi trang đã đóng kèm "Rót xong".
-- Lỗi (vận hành thử 22/12): trang rút 700 L + "Rót xong" (phần còn lại ghi DISCARD, bồn về trống, mẻ Xong); sửa giảm lượng
-- rút về 600 ⇒ hàm mở lại lô đã cạn và đổ 100 L vào bồn ⇒ bồn "có dịch" mà thật ra đã xả trống, mẻ quay lại đang chạy.
-- Luật (production.md: "Rót xong mà bồn còn dư ⇒ phần dư ghi xả bỏ"; xả bỏ không gỡ được): lô của mẻ đã bị XẢ cạn
-- (dòng sổ cuối của lô là DISCARD — "Rót xong" hoặc "Xả bỏ") thì phần trang khai rút bớt chính là phần đã theo đường xả
-- ⇒ ghi thêm cặp dòng DRAW (+, trang trả lại) và DISCARD (−, cùng lô, kèm lý do) — lô giữ cạn, bồn giữ trống, mẻ giữ tình trạng.
-- Lô cạn vì rút / chuyển (không phải xả) thì giữ luật cũ: mở lại lô, trả dịch về bồn.
-- Chặn trộn mã / sức chứa / mẻ đặt trước chỉ xét phần thật sự đổ lại vào bồn (phần đi xả không chạm bồn).
BEGIN;

CREATE OR REPLACE FUNCTION public.mes_run_redraw(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  r        record;
  t        record;
  d        record;
  x        jsonb;
  v_new    numeric := (p->>'tank_qty')::numeric;
  v_reason text := left(btrim(coalesce(p->>'reason', '')), 500);
  v_cur    numeric;
  v_delta  numeric;
  v_ret    numeric;
  v_n      integer;
  v_i      integer := 0;
  v_given  numeric := 0;
  v_back   numeric := 0;   -- phần đổ lại vào bồn (lô còn sống / cạn vì rút)
  v_disc   numeric := 0;   -- phần cộng vào xả bỏ (lô đã bị xả cạn)
  v_share  numeric;
  v_lot    text;
  v_lotst  text;
  v_last   text;
  v_plan   jsonb := '[]'::jsonb;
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

  IF v_cur > 0 THEN
    SELECT coalesce(tl.material_id, ob.material_id) INTO v_mat FROM tank_movement mv JOIN production_batch ob ON ob.id = mv.batch_id
      LEFT JOIN tank_lot tl ON tl.id = mv.tank_lot_id
     WHERE mv.packing_run_id = r.id AND mv.kind = 'DRAW' LIMIT 1;
  END IF;

  IF v_delta > 0 THEN
    -- G6-01 / X4: rút thêm từ bồn đang chứa mã khác ⇒ chặn
    IF v_cur > 0 THEN
      SELECT m.material_code INTO v_other FROM tank_lot l JOIN production_batch ob ON ob.id = l.batch_id JOIN "Material" m ON m.id = coalesce(l.material_id, ob.material_id)
       WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0 AND coalesce(l.material_id, ob.material_id) <> v_mat LIMIT 1;
      IF v_other IS NOT NULL THEN
        RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % nay đang chứa mã % — không sửa lượng rút của trang này được (trang đã rút mã khác)', t.code, v_other;
      END IF;
    END IF;
    v_take := mes_tank_take(jsonb_build_object('tank_id', t.id, 'qty', v_delta, 'kind', 'DRAW', 'packing_run_id', r.id,
                'qa_gate', p->>'qa_gate', 'reason', v_reason, 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
    UPDATE packing_runs SET updated_at = now() WHERE id = r.id;
    RETURN jsonb_build_object('drawn', v_new, 'delta', v_delta, 'warnings', coalesce(v_take->'warnings', '[]'::jsonb));
  END IF;

  -- GIẢM: chia phần chênh cho các mẻ theo tỷ lệ lượng thuần trang đã rút, rồi xét từng mẻ: về bồn hay cộng vào xả bỏ
  v_ret := -v_delta;
  SELECT count(*) INTO v_n FROM (SELECT batch_id FROM tank_movement WHERE packing_run_id = r.id AND kind = 'DRAW'
                                  GROUP BY batch_id HAVING sum(qty) < 0) s;
  FOR d IN SELECT batch_id, -sum(qty) AS net FROM tank_movement WHERE packing_run_id = r.id AND kind = 'DRAW'
            GROUP BY batch_id HAVING sum(qty) < 0 ORDER BY -sum(qty), batch_id LOOP
    v_i := v_i + 1;
    -- mẻ rút nhiều nhất nhận phần dư làm tròn; không mẻ nào bị trả quá lượng trang đã rút của nó
    v_share := CASE WHEN v_i = v_n THEN v_ret - v_given ELSE round(v_ret * d.net / v_cur, 3) END;
    v_share := LEAST(v_share, d.net);
    CONTINUE WHEN v_share <= 0;
    v_given := v_given + v_share;
    v_lot := NULL; v_lotst := 'ACTIVE'; v_last := NULL;
    SELECT id INTO v_lot FROM tank_lot WHERE tank_id = t.id AND batch_id = d.batch_id AND status = 'ACTIVE';
    IF v_lot IS NULL THEN   -- lô đã cạn ⇒ lô gần nhất của mẻ trong bồn
      SELECT id, status INTO v_lot, v_lotst FROM tank_lot WHERE tank_id = t.id AND batch_id = d.batch_id ORDER BY filled_at DESC, id LIMIT 1;
      IF v_lot IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy lô của mẻ trong bồn %', t.code; END IF;
      -- dòng sổ cuối làm cạn lô; cùng giao dịch (đóng trang + "Rót xong") thì cùng giờ ⇒ DISCARD xếp sau DRAW
      SELECT kind INTO v_last FROM tank_movement WHERE tank_lot_id = v_lot
       ORDER BY created_at DESC, (kind = 'DISCARD') DESC, id DESC LIMIT 1;
    END IF;
    IF v_last = 'DISCARD' THEN
      v_disc := v_disc + v_share;
      v_plan := v_plan || jsonb_build_object('batch_id', d.batch_id, 'lot', v_lot, 'qty', v_share, 'mode', 'DISCARD');
    ELSE
      v_back := v_back + v_share;
      v_plan := v_plan || jsonb_build_object('batch_id', d.batch_id, 'lot', v_lot, 'qty', v_share, 'mode', CASE WHEN v_lotst = 'ACTIVE' THEN 'BACK' ELSE 'REOPEN' END);
    END IF;
  END LOOP;
  IF abs(v_given - v_ret) > 0.0005 THEN
    RAISE EXCEPTION 'MESERR:QTY|Lượng % không chia được cho các mẻ của trang — nhập tối đa 3 số lẻ', v_new;
  END IF;

  -- Các chốt của phần ĐỔ LẠI vào bồn (phần cộng vào xả bỏ không chạm bồn)
  IF v_back > 0 THEN
    -- G6-01 (14/12): TRẢ dịch về bồn đã ngừng sử dụng = dịch sống trong bồn bị ẩn khỏi mọi cửa rút
    IF NOT coalesce(t.is_active, true) THEN
      RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đã ngừng sử dụng — không trả dịch về bồn này (mở lại bồn ở Cài đặt MES nếu cần)', t.code;
    END IF;
    SELECT m.material_code INTO v_other FROM tank_lot l JOIN production_batch ob ON ob.id = l.batch_id JOIN "Material" m ON m.id = coalesce(l.material_id, ob.material_id)
     WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0 AND coalesce(l.material_id, ob.material_id) <> v_mat LIMIT 1;
    IF v_other IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % nay đang chứa mã % — không sửa lượng rút của trang này được (trang đã rút mã khác)', t.code, v_other;
    END IF;
    -- trả dịch về bồn đã đặt cho mẻ chưa nạp mang mã khác ⇒ mẻ đó kẹt không nạp được (cùng luật mở mẻ / chuyển bồn)
    SELECT y.batch_code INTO v_other FROM mes_tank_incoming(ARRAY[t.id]) y WHERE y.material_id <> v_mat LIMIT 1;
    IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đã đặt cho mẻ % (mã khác) — đổi bồn của mẻ đó rồi mới trả dịch về', t.code, v_other; END IF;
    SELECT COALESCE(sum(qty_remaining), 0) INTO v_content FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE';
    IF v_content + v_back > t.capacity THEN
      RAISE EXCEPTION 'MESERR:OVER_CAPACITY|Bồn % chỉ còn chỗ cho % % — không trả lại được % %', t.code, t.capacity - v_content, t.unit, v_back, t.unit;
    END IF;
  END IF;

  FOR x IN SELECT * FROM jsonb_array_elements(v_plan) LOOP
    IF x->>'mode' = 'REOPEN' THEN   -- lô cạn vì rút ⇒ mở lại đúng lô (giữ lúc nạp + hạn lưu gốc)
      UPDATE tank_lot SET status = 'ACTIVE', emptied_at = NULL, qty_remaining = qty_remaining + (x->>'qty')::numeric, updated_at = now() WHERE id = x->>'lot';
    ELSIF x->>'mode' = 'BACK' THEN
      UPDATE tank_lot SET qty_remaining = qty_remaining + (x->>'qty')::numeric, updated_at = now() WHERE id = x->>'lot';
    END IF;
    INSERT INTO tank_movement (id, tank_id, tank_lot_id, batch_id, kind, qty, packing_run_id, reason, created_by, created_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, t.id, x->>'lot', x->>'batch_id', 'DRAW', (x->>'qty')::numeric, r.id, v_reason, p->>'actor_id', p->>'actor_name', now(), now());
    IF x->>'mode' = 'DISCARD' THEN   -- lô đã xả cạn: phần trang khai rút bớt đã theo đường xả ⇒ cộng vào xả bỏ, lô giữ cạn
      INSERT INTO tank_movement (id, tank_id, tank_lot_id, batch_id, kind, qty, reason, created_by, created_by_name, created_at, updated_at)
      VALUES (gen_random_uuid()::text, t.id, x->>'lot', x->>'batch_id', 'DISCARD', -(x->>'qty')::numeric,
              'Bồn đã xả trống — phần trang sổ khai rút bớt cộng vào xả bỏ · ' || v_reason, p->>'actor_id', p->>'actor_name', now(), now());
    END IF;
  END LOOP;
  PERFORM mes_batch_sync_qa(ARRAY(SELECT DISTINCT batch_id FROM tank_movement WHERE packing_run_id = r.id));
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  UPDATE packing_runs SET updated_at = now() WHERE id = r.id;
  RETURN jsonb_build_object('drawn', v_new, 'delta', v_delta, 'discarded', v_disc, 'warnings', '[]'::jsonb);
END $function$;

REVOKE ALL ON FUNCTION public.mes_run_redraw(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_run_redraw(jsonb) TO service_role;

COMMIT;
