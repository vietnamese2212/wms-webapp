-- Hai mẻ ĐI CHUNG một bồn mà chọn bồn kế tiếp khác nhau: dịch đã hoà vào nhau thì chỉ chảy được sang MỘT bồn, nên tới lúc chuyển
-- mes_tank_transfer chặn NOT_PLANNED khi bồn đã đầy dịch. Hàm này báo ngay lúc chọn bồn (ca mô phỏng 02/01/2027 kẹt ở đúng chỗ này).
-- Chỉ BÁO, không chặn: mẻ kia có thể đi trước và rời bồn từ lâu rồi mẻ này mới vào.
-- Trả [{tank, batch, mine:[mã bồn kế của mẻ này], theirs:[mã bồn kế của mẻ kia]}] — rỗng khi hai tập có bồn chung hoặc một bên chưa chọn.
CREATE OR REPLACE FUNCTION public.mes_batch_next_tank_conflicts(p_batch text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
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
           ARRAY(SELECT DISTINCT st.tank_id FROM production_batch_stage_tank st, jsonb_array_elements(coalesce(me.route_graph->'edges', '[]'::jsonb)) e
                  WHERE st.batch_id = me.id AND e->>'from' = m.node_id AND e->>'to' = st.node_id) AS a,
           ARRAY(SELECT DISTINCT st.tank_id FROM production_batch_stage_tank st, jsonb_array_elements(coalesce(o.route_graph->'edges', '[]'::jsonb)) e
                  WHERE st.batch_id = o.id AND e->>'from' = o.node_id AND e->>'to' = st.node_id) AS b
      FROM me CROSS JOIN mine m JOIN others o ON o.tank_id = m.tank_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('tank', t.code, 'batch', p.batch_code,
           'mine',   (SELECT jsonb_agg(c.code ORDER BY c.code) FROM production_tank c WHERE c.id = ANY (p.a)),
           'theirs', (SELECT jsonb_agg(c.code ORDER BY c.code) FROM production_tank c WHERE c.id = ANY (p.b))) ORDER BY t.code, p.batch_code), '[]'::jsonb)
    FROM pair p JOIN production_tank t ON t.id = p.tank_id
   WHERE cardinality(p.a) > 0 AND cardinality(p.b) > 0 AND NOT p.a && p.b
$function$;
REVOKE ALL ON FUNCTION public.mes_batch_next_tank_conflicts(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_batch_next_tank_conflicts(text) TO service_role;
