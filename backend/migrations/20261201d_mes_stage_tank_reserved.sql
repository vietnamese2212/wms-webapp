-- 1/12/2026 (d) — MES: chọn bồn các chặng sau chặn bồn đã đặt cho mẻ khác mã
-- Lỗi tìm thấy khi chạy kịch bản trên kho CBBV: form "Gắn bồn" cho chọn bồn đệm BD65 (đang là bồn chặng đầu của một mẻ CHƯA NẠP mang mã khác).
-- Tới lúc chuyển bồn, mes_tank_transfer chặn MIX_MATERIAL — nhưng khi đó mẻ đã đổ bồn nên bồn các chặng sau đã khoá ⇒ dịch kẹt ở bồn trộn.
-- Sửa: cửa chọn bồn áp cùng phép kiểm mes_tank_incoming như cửa mở mẻ và cửa chuyển bồn.

CREATE OR REPLACE FUNCTION public.mes_batch_set_stage_tanks(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b record; s jsonb; nd record; t record; v_tid text; v_seen text[] := '{}'; v_first text[]; v_warn jsonb; v_miss text[]; v_ord int; v_other text;
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_STATUS|Mẻ không còn mở — không sửa bồn được'; END IF;
  IF b.route_graph IS NULL THEN RAISE EXCEPTION 'MESERR:NO_ROUTE|Mẻ này không có quy trình bồn — không có chặng sau để chọn bồn'; END IF;
  IF EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id) THEN
    RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã đổ vào bồn — không sửa bồn các chặng sau được nữa';
  END IF;
  IF jsonb_typeof(p->'stages') <> 'array' THEN RAISE EXCEPTION 'MESERR:INPUT|Thiếu danh sách chặng'; END IF;
  v_first := mes_batch_tanks(b.id);
  -- kiểm TRƯỚC khi ghi: sai một chỗ thì không ghi gì
  FOR s IN SELECT * FROM jsonb_array_elements(p->'stages') LOOP
    SELECT * INTO nd FROM mes_batch_stage_nodes(b.route_graph, b.part) x WHERE x.node_id = s->>'node_id';
    IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:STAGE|Chặng không thuộc quy trình của mẻ (hoặc là chặng đầu — sửa bồn chặng đầu ở form Sửa mẻ)'; END IF;
    IF jsonb_typeof(s->'tank_ids') <> 'array' THEN RAISE EXCEPTION 'MESERR:INPUT|Thiếu danh sách bồn của chặng "%"', nd.name; END IF;
    FOR v_tid IN SELECT jsonb_array_elements_text(s->'tank_ids') LOOP
      SELECT * INTO t FROM production_tank WHERE id = v_tid;
      IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
      IF t.warehouse_id <> b.warehouse_id THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Bồn % thuộc kho khác', t.code; END IF;
      IF NOT t.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', t.code; END IF;
      IF t.tank_type IS DISTINCT FROM nd.type OR (jsonb_array_length(nd.pinned) > 0 AND NOT nd.pinned ? t.id) THEN
        RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Bồn % không thuộc chặng "%" của quy trình', t.code, nd.name;
      END IF;
      -- user chốt: trong CÙNG một mẻ một bồn không chọn hai lần (hai chặng, lặp, hoặc trùng bồn chặng đầu) ⇒ chặn
      IF v_tid = ANY(v_first) THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Bồn % đang là bồn chặng đầu của mẻ — không chọn lại cho chặng "%"', t.code, nd.name; END IF;
      IF v_tid = ANY(v_seen) THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Bồn % bị chọn hai lần trong mẻ này', t.code; END IF;
      v_seen := v_seen || v_tid;
      -- 1/12 (d): bồn đã ĐẶT làm bồn chặng đầu cho một mẻ CHƯA NẠP mang mã khác ⇒ chặn ngay lúc chọn — cùng luật với mở mẻ và chuyển bồn
      -- (trước đây chọn được, tới lúc chuyển bồn mới bị chặn MIX_MATERIAL, khi đó bồn các chặng sau đã khoá)
      SELECT x.batch_code INTO v_other FROM mes_tank_incoming(ARRAY[v_tid]) x WHERE x.batch_id <> b.id AND x.material_id <> b.material_id LIMIT 1;
      IF v_other IS NOT NULL THEN
        RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đã đặt cho mẻ % (mã khác) — chọn bồn khác cho chặng "%"', t.code, v_other, nd.name;
      END IF;
    END LOOP;
  END LOOP;
  DELETE FROM production_batch_stage_tank WHERE batch_id = b.id;
  FOR s IN SELECT * FROM jsonb_array_elements(p->'stages') LOOP
    v_ord := 0;
    FOR v_tid IN SELECT jsonb_array_elements_text(s->'tank_ids') LOOP
      v_ord := v_ord + 1;
      INSERT INTO production_batch_stage_tank (batch_id, node_id, tank_id, sort_order, updated_by_name, created_at, updated_at)
      VALUES (b.id, s->>'node_id', v_tid, v_ord, p->>'actor_name', now(), now());
    END LOOP;
  END LOOP;
  v_miss := mes_batch_stage_missing(b.id);
  -- đã in tem ⇒ không được để chặng nào trống (bước in tem đòi chọn xong)
  IF b.label_at IS NOT NULL AND cardinality(v_miss) > 0 THEN
    RAISE EXCEPTION 'MESERR:STAGE_TANKS|Mẻ đã in tem — mỗi chặng phải còn ít nhất một bồn (đang thiếu: %)', array_to_string(v_miss, ', ');
  END IF;
  UPDATE production_batch SET updated_at = now() WHERE id = b.id;   -- trang mẻ + sơ đồ bồn thấy ngay
  -- mẻ KHÁC (khác chu kỳ / khác số mẻ) đang mở cũng chọn bồn này ⇒ chỉ BÁO (không giữ chỗ); cặp mẻ BTP ⇄ mẻ dịch của nhau thì không báo (hoà chung)
  SELECT coalesce(jsonb_agg(jsonb_build_object('tank', pt.code, 'batch', ob.batch_code) ORDER BY pt.code, ob.batch_code), '[]'::jsonb) INTO v_warn
    FROM production_batch_stage_tank st
    JOIN production_batch_stage_tank o ON o.tank_id = st.tank_id AND o.batch_id <> st.batch_id
    JOIN production_batch ob ON ob.id = o.batch_id AND ob.status = 'OPEN'
    JOIN production_tank pt ON pt.id = st.tank_id
   WHERE st.batch_id = b.id AND ob.id IS DISTINCT FROM b.parent_batch_id AND ob.parent_batch_id IS DISTINCT FROM b.id
     AND NOT (ob.cycle IS NOT DISTINCT FROM b.cycle AND ob.batch_no IS NOT DISTINCT FROM b.batch_no AND ob.prod_period = b.prod_period AND ob.warehouse_id = b.warehouse_id);
  RETURN jsonb_build_object('batch_id', b.id, 'missing', to_jsonb(v_miss), 'warnings', v_warn);
END $function$;
