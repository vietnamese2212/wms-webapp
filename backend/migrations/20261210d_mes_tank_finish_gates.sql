-- 10/12/2026 — "Rót xong" (mes_tank_finish) giữ đúng luật của lượt rót (rà Gemini MES-02).
-- Hai cửa gọi hàm này: nút "Rót xong" ở mẻ / bồn (mes_tank_draw, lượng có thể = 0) và đóng trang Sổ đóng gói (mes_close_run).
-- Lỗ cũ:
--   (1) lượng 0 + Rót xong ⇒ không qua mes_tank_take(DRAW) ⇒ bồn CHƯA tới chặng cuối vẫn bị xả trắng, ghi lý do "Rót xong".
--   (2) hai máy rót mở hai trang sổ trên CÙNG một bồn: máy đóng trước tick "Rót xong" xả luôn phần máy kia đang rót
--       ⇒ trang còn lại đóng bị MES_TANK_SHORT.
-- Nay: bồn còn lô chưa ở chặng cuối ⇒ MESERR:NOT_FINAL (muốn bỏ thì dùng "Xả bỏ" có lý do); còn trang sổ khác đang MỞ
-- trên bồn ⇒ MESERR:RUN_OPEN. mes_close_run đã chuyển trang của chính nó sang đóng trước khi gọi hàm này.
BEGIN;

CREATE OR REPLACE FUNCTION public.mes_tank_finish(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE t record; v_left numeric; v_note text := nullif(left(btrim(coalesce(p->>'reason', '')), 400), ''); v_run text; v_nf text[];
BEGIN
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT COALESCE(sum(qty_remaining), 0) INTO v_left FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  IF v_left <= 0 THEN RETURN jsonb_build_object('discarded', 0, 'content', 0); END IF;
  -- (2) máy rót khác còn đang rút bồn này
  SELECT machine_code INTO v_run FROM packing_runs WHERE tank_id = t.id AND status = 'OPEN' LIMIT 1;
  IF v_run IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:RUN_OPEN|Bồn % còn trang Sổ đóng gói mở (máy %) — chưa "Rót xong" được; đóng trang đó trước', t.code, v_run;
  END IF;
  -- (1) cùng luật chặng cuối như mes_tank_take(DRAW)
  SELECT array_agg(DISTINCT b.batch_code) INTO v_nf FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
   WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND b.route_graph IS NOT NULL
     AND NOT (l2.node_id IS NOT NULL AND mes_route_final(b.route_graph, l2.node_id));
  IF v_nf IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:NOT_FINAL|Bồn % chưa ở chặng cuối của quy trình (lô %) — "Rót xong" chỉ dùng ở bồn chặng rót; muốn bỏ dịch thì dùng "Xả bỏ"', t.code, array_to_string(v_nf, ', ');
  END IF;
  PERFORM mes_tank_take(jsonb_build_object('tank_id', t.id, 'qty', v_left, 'kind', 'DISCARD',
            'reason', 'Rót xong — phần còn lại trong bồn' || COALESCE(' · ' || v_note, ''), 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  RETURN jsonb_build_object('discarded', v_left, 'content', 0);
END $function$;

REVOKE ALL ON FUNCTION public.mes_tank_finish(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_tank_finish(jsonb) TO service_role;

COMMIT;
