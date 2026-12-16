-- 16/12 — ĐỢT RÀ GEMINI PHẦN SẢN XUẤT (MES) · Sổ đóng gói: 13 mục còn lại + nửa chưa làm của mục "kết luận QA của mẻ".
--
-- 1. Kiểm rồi ghi dưới khoá: huỷ nạp đọc lại tập bồn · bồn các chặng sau khoá bồn trước mẻ · mở kèm mẻ dịch khoá mọi bồn một lượt · sửa trang sổ khoá trang.
-- 2. Cửa đảo ngược cùng luật với cửa đi: huỷ chuyển / trả lượng rút không đổ về bồn đã ngừng hoặc đã đặt cho mã khác, không rút ruột bồn đang rót.
-- 3. Kết luận QA của mẻ luôn bằng kết luận xấu nhất trong các bồn còn dịch (mes_batch_sync_qa), không chỉ lúc QA bấm.
-- 4. Không kéo dòng về máy chủ để đếm: packing_runs_agg, mes_tank_stage_use.
BEGIN;

-- ═══ HELPER MỚI

-- Trong sơ đồ quy trình, từ ô p_from có đi TỚI ĐƯỢC ô p_to không (ít nhất một bước)
CREATE OR REPLACE FUNCTION public.mes_route_reaches(p_graph jsonb, p_from text, p_to text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $function$
  WITH RECURSIVE w(id) AS (
    SELECT e->>'to' FROM jsonb_array_elements(coalesce(p_graph->'edges', '[]'::jsonb)) e WHERE e->>'from' = p_from
    UNION SELECT e->>'to' FROM w JOIN jsonb_array_elements(coalesce(p_graph->'edges', '[]'::jsonb)) e ON e->>'from' = w.id)
  SELECT EXISTS (SELECT 1 FROM w WHERE id = p_to)
$function$;

-- Mức kiểm QA khi rút một bồn: Loại kho khai riêng thì thắng Kho; bồn có lô của nhiều mã (mẻ BTP + mẻ dịch) thì lấy mức CHẶT NHẤT.
CREATE OR REPLACE FUNCTION public.mes_tank_qa_gate(p_tank text) RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT CASE WHEN bool_or(g = 'BLOCK') THEN 'BLOCK' WHEN bool_and(g = 'OFF') THEN 'OFF' ELSE 'WARN' END
    FROM (SELECT coalesce(tc.production_qa_gate, w.production_qa_gate, 'WARN') AS g
            FROM production_tank t JOIN "Warehouse" w ON w.id = t.warehouse_id
            LEFT JOIN tank_lot l ON l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0
            LEFT JOIN production_batch b ON b.id = l.batch_id
            LEFT JOIN "Material" m ON m.id = b.material_id
            LEFT JOIN warehouse_type_configs tc ON tc.warehouse_id = t.warehouse_id AND tc.type_code = m.category
           WHERE t.id = p_tank) x
$function$;

-- Kết luận QA của MẺ = xấu nhất trong các bồn CÒN DỊCH (user giao 15/12). mes_tank_qa tính lúc QA bấm; hàm này cho mọi cửa làm lô đổi mà không qua QA
-- (nạp thêm · chuyển sang chặng cần QA · huỷ chuyển · rút / xả hết một bồn · trả lượng rút). Mẻ đã Không đạt thì chỉ QA mới đổi được.
CREATE OR REPLACE FUNCTION public.mes_batch_sync_qa(p_ids text[]) RETURNS void LANGUAGE sql SET search_path TO 'public' AS $function$
  UPDATE production_batch b SET qa_status = agg.st, updated_at = now()
    FROM (SELECT l.batch_id, CASE WHEN bool_or(l.qa_status = 'REJECTED') THEN 'REJECTED' WHEN bool_or(coalesce(l.qa_status, 'HOLD') = 'HOLD') THEN 'HOLD' ELSE 'RELEASED' END AS st
            FROM tank_lot l WHERE l.batch_id = ANY(p_ids) AND l.status = 'ACTIVE' AND l.qty_remaining > 0 GROUP BY l.batch_id) agg
   WHERE b.id = agg.batch_id AND coalesce(b.qa_status, 'HOLD') <> 'REJECTED' AND b.qa_status IS DISTINCT FROM agg.st
$function$;

-- Bồn được các mẻ chọn cho chặng CUỐI / chặng GIỮA (ô chọn bồn của Sổ đóng gói). Mẻ giữ trạng thái OPEN mãi nên mỗi bồn chỉ xét 50 lượt chọn gần nhất.
DROP INDEX IF EXISTS public.idx_prod_batch_stage_tank_tank;
CREATE INDEX IF NOT EXISTS idx_prod_batch_stage_tank_recent ON public.production_batch_stage_tank (tank_id, created_at DESC);
CREATE OR REPLACE FUNCTION public.mes_tank_stage_use(p_ids text[]) RETURNS TABLE(tank_id text, is_final boolean, is_mid boolean) LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT t.id, bool_or(x.f), bool_or(NOT x.f)
    FROM unnest(p_ids) t(id)
    CROSS JOIN LATERAL (SELECT mes_route_final(b.route_graph, s.node_id) AS f
                          FROM (SELECT st.batch_id, st.node_id FROM production_batch_stage_tank st JOIN production_batch o ON o.id = st.batch_id AND o.status = 'OPEN'
                                 WHERE st.tank_id = t.id ORDER BY st.created_at DESC LIMIT 50) s
                          JOIN production_batch b ON b.id = s.batch_id WHERE b.route_graph IS NOT NULL) x
   GROUP BY t.id
$function$;

-- Tổng của nhiều trang Sổ đóng gói (một lượt gọi thay ~20 lượt kéo từng dòng pallet). Quy đổi thùng làm tròn TỪNG pallet — cùng số với màn chi tiết.
CREATE OR REPLACE FUNCTION public.packing_runs_agg(p_run_ids uuid[]) RETURNS TABLE(run_id uuid, pallet_count integer, pallet_open integer, qty_sum numeric, qty_conv numeric)
 LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT l.run_id, count(*)::int, (count(*) FILTER (WHERE l.status = 'OPEN'))::int, coalesce(sum(l.qty_cartons), 0),
         round(coalesce(sum(qty_entry_decimal(l.qty_cartons, m.entry_unit, m.units_per_carton)), 0), 3)
    FROM packing_logs l LEFT JOIN "Material" m ON m.material_code = l.material_code
   WHERE l.run_id = ANY(p_run_ids) AND l.status <> 'CANCELLED'
   GROUP BY l.run_id
$function$;


-- ═══ HUỶ NẠP: đọc lại tập bồn sau khi khoá mẻ · bồn đang có trang Sổ đóng gói mở thì chặn (cùng luật "Xác nhận rót")

CREATE OR REPLACE FUNCTION public.mes_batch_unfill(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b        record;
  v_reason text := nullif(left(btrim(coalesce(p->>'reason', '')), 500), '');
  v_tanks  text[];
  v_n      integer;
  v_qty    numeric;
  v_run    record;
BEGIN
  IF v_reason IS NULL OR length(v_reason) < 3 THEN RAISE EXCEPTION 'MESERR:REASON|Huỷ nạp bồn phải ghi lý do'; END IF;
  -- cùng thứ tự khoá với mes_tank_fill: bồn (theo id) rồi mới tới mẻ
  SELECT array_agg(DISTINCT tank_id) INTO v_tanks FROM tank_movement WHERE batch_id = p->>'batch_id';
  PERFORM 1 FROM production_tank WHERE id = ANY(coalesce(v_tanks, '{}'::text[])) ORDER BY id FOR UPDATE;
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  -- tập bồn đọc TRƯỚC khoá: trong lúc chờ, mẻ có thể vừa được nạp / chuyển sang bồn khác ⇒ bồn đó chưa được khoá
  IF (SELECT array_agg(DISTINCT tank_id) FROM tank_movement WHERE batch_id = b.id) IS DISTINCT FROM v_tanks THEN
    RAISE EXCEPTION 'MESERR:BUSY|Mẻ % vừa được người khác nạp / chuyển bồn — tải lại rồi thử lại', b.batch_code;
  END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_CLOSED|Mẻ % không còn mở', b.batch_code; END IF;
  IF NOT EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN
    RAISE EXCEPTION 'MESERR:NOT_FILLED|Mẻ % chưa nạp bồn', b.batch_code;
  END IF;
  IF EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind <> 'FILL')
     OR EXISTS (SELECT 1 FROM tank_lot WHERE batch_id = b.id AND (status <> 'ACTIVE' OR qty_remaining <> qty_in)) THEN
    RAISE EXCEPTION 'MESERR:NOT_INTACT|Dịch của mẻ % đã chuyển / rút / điều chỉnh / xả — không huỷ nạp được nữa', b.batch_code;
  END IF;
  IF coalesce(b.qa_status, 'HOLD') <> 'HOLD' OR EXISTS (SELECT 1 FROM tank_lot WHERE batch_id = b.id AND coalesce(qa_status, 'HOLD') <> 'HOLD') THEN
    RAISE EXCEPTION 'MESERR:QA_DONE|QA bồn đã kết luận cho mẻ % — QA đổi về "Chờ QA" rồi mới huỷ nạp', b.batch_code;
  END IF;

  SELECT r.machine_code, t.code INTO v_run FROM packing_runs r JOIN production_tank t ON t.id = r.tank_id WHERE r.tank_id = ANY(v_tanks) AND r.status = 'OPEN' LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'MESERR:RUN_OPEN|Bồn % đang có trang Sổ đóng gói mở (máy %) — đóng hoặc huỷ trang đó rồi mới huỷ nạp', v_run.code, v_run.machine_code;
  END IF;

  INSERT INTO tank_fill_void (id, batch_id, tank_id, qty, filled_at, filled_by_name, reason, voided_by, voided_by_name, created_at, updated_at)
  SELECT gen_random_uuid()::text, b.id, mv.tank_id, mv.qty, mv.created_at, mv.created_by_name, v_reason, p->>'actor_id', p->>'actor_name', now(), now()
    FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  SELECT coalesce(sum(qty), 0) INTO v_qty FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL';
  DELETE FROM tank_movement WHERE batch_id = b.id;
  DELETE FROM tank_lot WHERE batch_id = b.id;
  DELETE FROM batch_pour_scan WHERE batch_id = b.id;          -- tem đã quét phải quét lại
  UPDATE production_batch SET first_filled_at = NULL, updated_at = now() WHERE id = b.id;
  UPDATE production_tank SET updated_at = now() WHERE id = ANY(v_tanks);   -- tín hiệu realtime cho màn Bồn
  RETURN jsonb_build_object('batch_id', b.id, 'rows', v_n, 'qty', v_qty);
END $function$;


-- ═══ HUỶ CHUYỂN: bồn nguồn phải còn nhận được như lúc chuyển đi · bồn đích không có trang sổ đang mở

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
  -- khoá hai bồn theo thứ tự id (như mes_tank_transfer) rồi đọc lại — người khác vừa chuyển tiếp thì thấy ngay
  PERFORM 1 FROM production_tank WHERE id IN (p->>'tank_id', v_from) ORDER BY id FOR UPDATE;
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


-- ═══ SỬA BỒN: loại bồn vào cùng giao dịch · không đổi loại / ngừng bồn mà quy trình hoặc mẻ đang chạy còn cần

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


-- ═══ BỒN CÁC CHẶNG SAU: khoá bồn trước mẻ · đổi bồn chặng đầu và các chặng sau trong MỘT lệnh · không trùng bồn theo cả hai chiều

CREATE OR REPLACE FUNCTION public.mes_batch_set_stage_tanks(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b record; s jsonb; nd record; t record; v_tid text; v_seen text[] := '{}'; v_first text[]; v_warn jsonb; v_miss text[]; v_ord int; v_other text;
BEGIN
  -- khoá BỒN (theo id) rồi mới tới MẺ — cùng thứ tự mes_batch_create / mes_tank_fill: phép kiểm "bồn đã đặt cho mã khác" đúng tới lúc ghi
  IF jsonb_typeof(p->'stages') = 'array' THEN
    PERFORM 1 FROM production_tank WHERE id IN (SELECT jsonb_array_elements_text(x->'tank_ids') FROM jsonb_array_elements(p->'stages') x WHERE jsonb_typeof(x->'tank_ids') = 'array')
      ORDER BY id FOR UPDATE;
  END IF;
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

CREATE OR REPLACE FUNCTION public.mes_batch_update(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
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
  v_ratio    numeric;
  v_hold     integer;
  v_ratio_chg boolean;
  v_hold_chg  boolean;
  v_stg      text[] := '{}';   -- bồn các chặng sau gửi kèm (form Gắn bồn lưu cả hai phần một lần)
  v_warn     jsonb := '[]'::jsonb;
  v_hit      record;
BEGIN
  PERFORM 1 FROM production_batch WHERE id = p->>'batch_id';
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  v_old := mes_batch_tanks(p->>'batch_id');
  v_new := CASE WHEN jsonb_typeof(p->'tank_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p->'tank_ids'))
                WHEN p ? 'tank_id' THEN ARRAY[p->>'tank_id'] ELSE v_old END;
  IF jsonb_typeof(p->'stages') = 'array' THEN
    v_stg := ARRAY(SELECT jsonb_array_elements_text(x->'tank_ids') FROM jsonb_array_elements(p->'stages') x WHERE jsonb_typeof(x->'tank_ids') = 'array');
  END IF;
  -- khoá BỒN rồi mới tới MẺ — cùng thứ tự với mes_tank_fill / mes_batch_create ⇒ không khoá chéo
  PERFORM 1 FROM production_tank WHERE id = ANY(v_old || v_new || v_stg) ORDER BY id FOR UPDATE;
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF mes_batch_tanks(b.id) IS DISTINCT FROM v_old THEN RAISE EXCEPTION 'MESERR:BUSY|Mẻ vừa được người khác đổi bồn — tải lại rồi sửa'; END IF;
  IF b.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:BATCH_CANCELLED|Mẻ đã huỷ — không sửa được'; END IF;
  v_mat  := CASE WHEN p ? 'material_id' THEN p->>'material_id' ELSE b.material_id END;
  v_plan := CASE WHEN p ? 'planned_qty' THEN nullif(p->>'planned_qty', '')::numeric ELSE b.planned_qty END;
  v_mat_chg  := v_mat IS DISTINCT FROM b.material_id;
  v_plan_chg := v_plan IS DISTINCT FROM b.planned_qty;
  v_tank_chg := v_new IS DISTINCT FROM v_old;
  IF v_mat_chg AND EXISTS (SELECT 1 FROM "Material" x WHERE x.id = v_mat AND (x.dich_parent_id IS NOT NULL) <> (b.part = 'DICH')) THEN
    RAISE EXCEPTION 'MESERR:KIND|Mẻ BTP chỉ nhận mã BTP, mẻ dịch chỉ nhận mã dịch — huỷ mẻ rồi mở đúng loại mẻ';
  END IF;
  -- 30/11 quy đổi KG → lít + hạn lưu của MẺ (lấy sẵn theo mã lúc mở, sửa được tới khi nạp bồn)
  v_ratio := CASE WHEN p ? 'liters_per_kg' THEN nullif(p->>'liters_per_kg', '')::numeric
                  WHEN v_mat_chg THEN (SELECT liters_per_kg FROM "Material" WHERE id = v_mat) ELSE b.liters_per_kg END;
  v_hold  := CASE WHEN p ? 'hold_hours' THEN nullif(p->>'hold_hours', '')::integer ELSE b.hold_hours END;
  IF v_ratio IS NOT NULL AND (v_ratio <= 0 OR v_ratio > 100) THEN RAISE EXCEPTION 'MESERR:RATIO|Quy đổi 1 KG ra lít phải lớn hơn 0 và không quá 100'; END IF;
  IF v_hold IS NOT NULL AND (v_hold < 1 OR v_hold > 8760) THEN RAISE EXCEPTION 'MESERR:QTY|Hạn lưu từ 1 đến 8.760 giờ'; END IF;
  v_ratio_chg := v_ratio IS DISTINCT FROM b.liters_per_kg;
  v_hold_chg  := v_hold IS DISTINCT FROM b.hold_hours;
  IF (v_ratio_chg OR v_hold_chg) AND NOT v_mat_chg AND EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN
    RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã nạp bồn — không đổi quy đổi lít / hạn lưu được nữa (lượng trong bồn và hạn đã tính theo số lúc nạp)';
  END IF;
  PERFORM mes_to_liters(v_mat, v_ratio, 1);   -- mã tính KG mà chưa có tỷ lệ ⇒ báo ngay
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
    liters_per_kg = v_ratio,
    hold_hours   = v_hold,
    dich_required = CASE WHEN p ? 'dich_required' AND b.part = 'BASE' THEN coalesce((p->>'dich_required')::boolean, false) ELSE dich_required END,
    prod_date    = CASE WHEN p ? 'prod_date' THEN (p->>'prod_date')::date ELSE prod_date END,
    machine_code = CASE WHEN p ? 'machine_code' THEN nullif(upper(btrim(coalesce(p->>'machine_code', ''))), '') ELSE machine_code END,
    shift        = CASE WHEN p ? 'shift' THEN nullif(btrim(coalesce(p->>'shift', '')), '') ELSE shift END,
    note         = CASE WHEN p ? 'note' THEN nullif(btrim(coalesce(p->>'note', '')), '') ELSE note END,
    updated_at   = now()
  WHERE id = b.id;
  -- chu kỳ / số mẻ / bồn / tháng SX ⇒ mes_batch_identity (đọc lại mẻ ⇒ kiểm chỗ ở bồn MỚI theo kế hoạch / mã MỚI)
  v_id_chg := (p ? 'cycle' AND upper(btrim(coalesce(p->>'cycle', ''))) IS DISTINCT FROM b.cycle)
           OR (p ? 'batch_no' AND nullif(p->>'batch_no', '')::integer IS DISTINCT FROM b.batch_no)
           OR (p ? 'prod_period' AND mes_period(p->>'prod_period', b.prod_date) IS DISTINCT FROM b.prod_period)
           OR v_tank_chg;
  IF v_id_chg THEN
    v_ident := mes_batch_identity(jsonb_build_object('batch_id', b.id)
      || CASE WHEN p ? 'cycle' THEN jsonb_build_object('cycle', p->'cycle') ELSE '{}'::jsonb END
      || CASE WHEN p ? 'prod_period' THEN jsonb_build_object('prod_period', p->'prod_period') ELSE '{}'::jsonb END
      || CASE WHEN p ? 'batch_no' THEN jsonb_build_object('batch_no', p->'batch_no') ELSE '{}'::jsonb END
      || CASE WHEN v_tank_chg THEN jsonb_build_object('tank_ids', to_jsonb(v_new)) ELSE '{}'::jsonb END);
  END IF;
  IF jsonb_typeof(p->'stages') = 'array' THEN
    v_warn := mes_batch_set_stage_tanks(jsonb_build_object('batch_id', b.id, 'stages', p->'stages', 'actor_name', p->>'actor_name'))->'warnings';
  END IF;
  -- một bồn không nằm ở hai chặng của cùng mẻ — chiều còn lại của luật trong mes_batch_set_stage_tanks (đổi chặng đầu sang bồn đang là chặng sau)
  IF v_tank_chg THEN
    SELECT t.code, mes_route_node(b.route_graph, st.node_id)->>'name' AS node INTO v_hit FROM production_batch_stage_tank st JOIN production_tank t ON t.id = st.tank_id
     WHERE st.batch_id = b.id AND st.tank_id = ANY(v_new) LIMIT 1;
    IF FOUND THEN RAISE EXCEPTION 'MESERR:DUPLICATE|Bồn % đang được chọn cho chặng "%" của mẻ này — đổi bồn chặng đó ở "Gắn bồn" trước', v_hit.code, v_hit.node; END IF;
  END IF;
  -- kế hoạch / mã đổi mà bồn giữ nguyên ⇒ phần chia đều vẫn phải vừa từng bồn (mẻ chưa nạp)
  IF (v_mat_chg OR v_plan_chg OR v_ratio_chg) AND NOT v_tank_chg AND cardinality(v_old) > 0
     AND NOT EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN
    PERFORM mes_batch_tanks_check(v_old, b.warehouse_id, v_mat, mes_to_liters(v_mat, v_ratio, v_plan), b.id, NULL, b.part, b.route_name);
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
  RETURN (SELECT to_jsonb(x) - 'route_graph' FROM production_batch x WHERE x.id = b.id) || jsonb_build_object('relabel', coalesce((v_ident->>'relabel')::boolean, false), 'stage_warnings', v_warn);
END $function$;


-- ═══ MỞ MẺ: khoá bồn của CẢ mẻ BTP lẫn mẻ dịch một lượt theo id · mã chưa có công thức thì không mở (luật 30/11, trước chỉ chặn ở form)

CREATE OR REPLACE FUNCTION public.mes_batch_create(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_wh     text := p->>'warehouse_id';
  v_mat    text := p->>'material_id';
  v_cycle  text := upper(btrim(coalesce(p->>'cycle', '')));
  v_no     integer := nullif(p->>'batch_no', '')::integer;
  v_period text := mes_period(p->>'prod_period', nullif(p->>'prod_date', '')::date);   -- 1/12: tháng SX — chu kỳ / số mẻ / mã lô duy nhất trong tháng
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
  v_child  jsonb := NULL;
  v_ratio  numeric;
  v_hold   integer;
  v_req    boolean := false;
  v_ndich  integer := 0;
  v_dmat   text;
  v_btp    text;
  v_other  text;
  m        record;
  pb       record;
BEGIN
  -- hai người cùng mở kèm mẻ dịch với hai bồn chéo nhau: khoá lần lượt (bồn mẻ BTP rồi bồn mẻ dịch) là khoá chéo ⇒ gom một lượt, trước mọi khoá mẻ
  PERFORM 1 FROM production_tank WHERE id = ANY(v_tanks || CASE WHEN jsonb_typeof(p->'dich'->'tank_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p->'dich'->'tank_ids'))
                                                                WHEN nullif(p->'dich'->>'tank_id', '') IS NOT NULL THEN ARRAY[p->'dich'->>'tank_id'] ELSE '{}'::text[] END)
    ORDER BY id FOR UPDATE;
  IF v_part NOT IN ('BASE', 'DICH') THEN RAISE EXCEPTION 'MESERR:KIND|Loại mẻ không hợp lệ'; END IF;
  SELECT id, material_code, base_unit, dich_parent_id, dich_required, liters_per_kg, tank_hold_hours INTO m FROM "Material" WHERE id = v_mat;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mã bán thành phẩm'; END IF;
  IF v_part = 'DICH' AND m.dich_parent_id IS NULL THEN RAISE EXCEPTION 'MESERR:KIND|Mã % không phải mã dịch — chọn "Mẻ BTP" cho mã này', m.material_code; END IF;
  IF v_part = 'BASE' AND m.dich_parent_id IS NOT NULL THEN RAISE EXCEPTION 'MESERR:KIND|Mã % là mã dịch — chọn "Mẻ dịch" khi mở mẻ', m.material_code; END IF;
  -- 27/11 KHÔNG ĐỊNH MỨC: chế độ của KHO lúc lập ⇒ chép vào mẻ (đổi công tắc về sau không đổi mẻ đã lập)
  SELECT coalesce(w.mes_no_norm, false) INTO v_nn FROM "Warehouse" w WHERE w.id = v_wh;
  v_nn := coalesce(v_nn, false);
  IF v_nn AND v_plan IS NULL THEN
    RAISE EXCEPTION 'MESERR:QTY|Nhập lượng % (theo phiếu chế biến)', CASE WHEN v_part = 'DICH' THEN 'mẻ dịch' ELSE 'mẻ' END;
  END IF;
  -- 30/11 quy đổi KG → lít + hạn lưu: lấy sẵn theo MÃ, người mở sửa được
  v_ratio := coalesce(nullif(p->>'liters_per_kg', '')::numeric, m.liters_per_kg);
  IF upper(coalesce(m.base_unit, '')) = 'L' THEN v_ratio := NULL; END IF;
  IF v_ratio IS NOT NULL AND (v_ratio <= 0 OR v_ratio > 100) THEN RAISE EXCEPTION 'MESERR:RATIO|Quy đổi 1 KG ra lít phải lớn hơn 0 và không quá 100'; END IF;
  PERFORM mes_to_liters(v_mat, v_ratio, 1);
  v_hold := coalesce(nullif(p->>'hold_hours', '')::integer, m.tank_hold_hours);
  IF v_hold IS NOT NULL AND (v_hold < 1 OR v_hold > 8760) THEN RAISE EXCEPTION 'MESERR:QTY|Hạn lưu từ 1 đến 8.760 giờ'; END IF;

  IF v_part = 'DICH' THEN
    v_btp := m.dich_parent_id;
    IF v_parent IS NOT NULL THEN
      -- mẻ dịch mở TỪ một mẻ BTP: đi theo bản quy trình mẻ BTP đã giữ
      SELECT * INTO pb FROM production_batch WHERE id = v_parent FOR UPDATE;
      IF NOT FOUND OR pb.part <> 'BASE' THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ BTP để gắn mẻ dịch'; END IF;
      IF pb.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:BATCH_CANCELLED|Mẻ BTP % đã huỷ — không gắn mẻ dịch vào được', pb.batch_code; END IF;
      IF pb.warehouse_id <> v_wh THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Mẻ BTP % thuộc kho khác', pb.batch_code; END IF;
      IF pb.material_id <> v_btp THEN RAISE EXCEPTION 'MESERR:DICH|Mã dịch % không thuộc mã BTP của mẻ %', m.material_code, pb.batch_code; END IF;
      -- 30/11 c (user chốt): một mẻ BTP gắn được NHIỀU mẻ dịch (bỏ chặn MES_HAS_DICH)
      v_route := pb.route_id; v_rname := pb.route_name; v_graph := pb.route_graph;
      -- không khai tháng SX ⇒ mẻ dịch đi theo tháng SX của mẻ BTP nó gắn vào
      IF nullif(btrim(coalesce(p->>'prod_period', '')), '') IS NULL THEN v_period := pb.prod_period; END IF;
      IF v_graph IS NOT NULL AND NOT mes_route_has_dich(v_graph) THEN
        RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình "%" của mẻ % không có nhánh Dịch — mở mẻ dịch riêng (không gắn mẻ này)', v_rname, pb.batch_code;
      END IF;
    ELSE
      -- mẻ dịch mở RIÊNG: theo quy trình có nhánh Dịch của mã BTP cha (mặc định trước)
      IF v_route IS NULL THEN
        SELECT mr.route_id INTO v_route FROM production_material_route mr JOIN production_route r ON r.id = mr.route_id
         WHERE mr.material_id = v_btp AND mes_route_has_dich(r.graph) ORDER BY mr.is_default DESC, mr.created_at LIMIT 1;
        IF v_route IS NULL AND EXISTS (SELECT 1 FROM production_material_route mr WHERE mr.material_id = v_btp) THEN
          RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Mã BTP của mã dịch % chưa có quy trình nào vẽ nhánh Dịch — thêm nhánh Dịch ở Cài đặt MES → Quy trình bồn', m.material_code;
        END IF;
      ELSIF NOT EXISTS (SELECT 1 FROM production_material_route mr WHERE mr.material_id = v_btp AND mr.route_id = v_route) THEN
        RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình đã chọn không thuộc mã BTP của mã dịch này';
      END IF;
      IF v_route IS NOT NULL THEN
        SELECT r.name, r.graph INTO v_rname, v_graph FROM production_route r WHERE r.id = v_route;
        IF v_graph IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy quy trình bồn'; END IF;
        IF NOT mes_route_has_dich(v_graph) THEN RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình "%" không có nhánh Dịch — chọn quy trình khác cho mẻ dịch', v_rname; END IF;
      END IF;
    END IF;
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
    SELECT count(*) INTO v_ndich FROM "Material" c WHERE c.dich_parent_id = v_mat AND c.is_active IS NOT FALSE;
    -- mã yêu cầu mẻ dịch ⇒ mẻ mang yêu cầu; `dich_required: false` = người có quyền QA tắt (controller kiểm quyền)
    v_req := coalesce(m.dich_required, false) AND v_ndich > 0 AND coalesce((p->>'dich_required')::boolean, true);
  END IF;
  PERFORM 1 FROM production_tank WHERE id = ANY(v_tanks) ORDER BY id FOR UPDATE;
  PERFORM mes_batch_tanks_check(v_tanks, v_wh, v_mat, mes_to_liters(v_mat, v_ratio, v_plan), NULL, v_graph, v_part, v_rname);
  IF v_no IS NULL THEN v_no := mes_next_batch_no(v_wh, v_cycle, v_tanks[1], v_part, v_period); END IF;
  -- 29/11 user chọn: mẻ nhiều bồn ⇒ mã bồn trộn ĐẦU TIÊN; 30/11: mẻ dịch có số mẻ riêng, mã lô thêm "-D"
  v_code := mes_batch_code(v_wh, v_cycle, v_no, v_tanks[1]) || CASE WHEN v_part = 'DICH' THEN '-D' ELSE '' END;
  SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = v_wh AND prod_period = v_period AND batch_code = v_code;
  IF v_dup = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:CODE_USED|Mã lô % đã dùng cho một mẻ đã huỷ — chọn số mẻ khác', v_code; END IF;
  INSERT INTO production_batch (id, warehouse_id, batch_code, material_id, prod_date, machine_code, shift, prod_period, cycle, batch_no, tank_id, planned_qty, note,
                                status, qa_status, opened_by, opened_by_name, no_norm, part, parent_batch_id, route_id, route_name, route_graph,
                                liters_per_kg, hold_hours, dich_required, created_at, updated_at)
  VALUES (v_id, v_wh, v_code, v_mat, (p->>'prod_date')::date, nullif(p->>'machine_code', ''), nullif(p->>'shift', ''), v_period, v_cycle, v_no, v_tanks[1],
          v_plan, nullif(p->>'note', ''), 'OPEN', 'HOLD', p->>'actor_id', p->>'actor_name', v_nn, v_part, v_parent, v_route, v_rname, v_graph,
          v_ratio, v_hold, v_req, now(), now());
  INSERT INTO production_batch_tank (batch_id, tank_id, sort_order, created_at, updated_at)
  SELECT v_id, x.t, x.o::int, now(), now() FROM unnest(v_tanks) WITH ORDINALITY x(t, o);
  -- bàn làm việc: chép ĐỊNH MỨC (công thức chọn hoặc mặc định) — lỗi ⇒ không tạo mẻ
  v_ap := mes_batch_apply_recipe(jsonb_build_object('batch_id', v_id, 'recipe_id', nullif(p->>'recipe_id', ''), 'actor_name', p->>'actor_name'));
  IF coalesce((v_ap->>'no_recipe')::boolean, false) THEN
    RAISE EXCEPTION 'MESERR:NO_RECIPE|Mã % chưa có công thức đang dùng — khai ở Sản xuất (MES) → Định mức rồi mở mẻ%', m.material_code, CASE WHEN v_nn THEN ' (công thức chỉ cần danh sách mã)' ELSE '' END;
  END IF;
  -- 27/11 KHÔNG ĐỊNH MỨC: danh sách gửi kèm THAY danh sách của công thức (không số lượng)
  IF v_nn AND jsonb_typeof(p->'items') = 'array' THEN
    IF (SELECT count(*) <> count(DISTINCT x->>'material_id') FROM jsonb_array_elements(p->'items') x) THEN
      RAISE EXCEPTION 'MESERR:DUPLICATE|Một nguyên liệu bị khai hai lần';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p->'items') x WHERE x->>'material_id' = v_mat) THEN
      RAISE EXCEPTION 'MESERR:SELF|Danh sách không được chứa chính mã bán thành phẩm của mẻ';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p->'items') x WHERE NOT EXISTS (SELECT 1 FROM "Material" mm WHERE mm.id = x->>'material_id')) THEN
      RAISE EXCEPTION 'MESERR:NOT_FOUND|Có nguyên liệu không còn trong danh mục';
    END IF;
    DELETE FROM batch_requirement WHERE batch_id = v_id;
    INSERT INTO batch_requirement (id, batch_id, material_id, qty_required, qty_standard, tol_pct, sort_order, updated_at, updated_by)
    SELECT gen_random_uuid()::text, v_id, x.e->>'material_id', NULL, NULL, NULL, x.o::int, now(), p->>'actor_name'
      FROM jsonb_array_elements(p->'items') WITH ORDINALITY x(e, o);
    v_ap := v_ap || jsonb_build_object('count', jsonb_array_length(p->'items'));
  END IF;
  IF v_nn AND NOT EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = v_id AND removed_at IS NULL) THEN
    RAISE EXCEPTION 'MESERR:EMPTY_SHEET|Danh sách NVL của % đang trống — thêm các mã có trên phiếu chế biến', CASE WHEN v_part = 'DICH' THEN 'mẻ dịch' ELSE 'mẻ' END;
  END IF;
  PERFORM mes_batch_set_forms(jsonb_build_object('batch_id', v_id)
    || CASE WHEN jsonb_typeof(p->'extra_forms') = 'array' THEN jsonb_build_object('forms', p->'extra_forms') ELSE '{}'::jsonb END);
  UPDATE production_tank SET updated_at = now() WHERE id = ANY(v_tanks);   -- sơ đồ bồn thấy ngay phần "đã đặt"
  -- MỞ KÈM MẺ DỊCH (30/11): cùng giao dịch, mẻ dịch có số mẻ riêng và gắn vào mẻ BTP này
  IF v_part = 'BASE' AND jsonb_typeof(p->'dich') = 'object' THEN
    IF v_ndich = 0 THEN RAISE EXCEPTION 'MESERR:DICH|Mã % không có mã dịch — bỏ phần mẻ dịch', m.material_code; END IF;
    v_dmat := nullif(p->'dich'->>'material_id', '');
    IF v_dmat IS NULL THEN
      IF v_ndich > 1 THEN RAISE EXCEPTION 'MESERR:DICH|Mã % có % mã dịch — chọn mã dịch cho mẻ dịch', m.material_code, v_ndich; END IF;
      SELECT c.id INTO v_dmat FROM "Material" c WHERE c.dich_parent_id = v_mat AND c.is_active IS NOT FALSE LIMIT 1;
    END IF;
    v_child := mes_batch_create(((p->'dich') - 'part' - 'parent_batch_id') || jsonb_build_object('warehouse_id', v_wh, 'material_id', v_dmat,
      'prod_date', p->>'prod_date', 'machine_code', p->>'machine_code', 'shift', p->>'shift', 'cycle', v_cycle, 'prod_period', v_period,
      'part', 'DICH', 'parent_batch_id', v_id, 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  END IF;
  RETURN (SELECT to_jsonb(b) - 'route_graph' FROM production_batch b WHERE b.id = v_id)
    || jsonb_build_object('requirement_count', coalesce((v_ap->>'count')::int, 0), 'dich_id', v_child->>'id', 'dich_code', v_child->>'batch_code');
END $function$;


-- ═══ TÌNH TRẠNG MẺ: hết dịch là xong, kể cả khi QA chưa chấm (không còn gì để chấm)

CREATE OR REPLACE FUNCTION public.mes_batch_stage(p_status text, p_qa text, p_lead timestamp with time zone, p_qa_ok timestamp with time zone, p_filled boolean, p_consumed boolean, p_gate boolean, p_log_pending boolean, p_no_norm boolean DEFAULT false, p_empty boolean DEFAULT false)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
    WHEN p_status = 'CANCELLED' THEN 'cancelled'
    WHEN p_qa = 'REJECTED' THEN 'rejected'
    WHEN p_filled THEN CASE WHEN p_qa IS DISTINCT FROM 'RELEASED' AND NOT COALESCE(p_empty, false) THEN 'filled'
                            WHEN p_gate AND COALESCE(p_log_pending, false) THEN 'closing'   -- 26/11: QA bồn đạt (hoặc dịch đã hết), phiếu chưa đóng
                            WHEN COALESCE(p_empty, false) THEN 'done'                       -- 2/12: dịch của mẻ ở mọi bồn đã về 0 (rót xong / xả)
                            ELSE 'released' END
    WHEN p_gate AND NOT COALESCE(p_no_norm, false) AND p_lead IS NULL THEN 'wait_lead'
    WHEN p_gate AND NOT COALESCE(p_no_norm, false) AND p_qa_ok IS NULL THEN 'wait_qa'
    WHEN p_gate THEN 'working'
    WHEN p_consumed OR p_qa_ok IS NOT NULL THEN 'working'
    WHEN p_lead IS NOT NULL THEN 'wait_qa'
    ELSE 'new'
  END
$function$;

CREATE OR REPLACE FUNCTION public.mes_batch_gate(p_batch_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  b record; v_gate boolean; v_short jsonb; v_missing jsonb; v_scanned int; v_need_log boolean;
  v_block text[] := '{}';
  v_hard text[] := '{}';   -- 30/11 c: chặn ở MỌI kho (không phụ thuộc cờ luồng chặt)
  v_filled boolean; v_stage text; v_has_req boolean; v_step text; v_open text; v_pending boolean; v_empty boolean;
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

  -- 30/11 c (user chốt): mã YÊU CẦU mẻ dịch mà mẻ BTP chưa có mẻ dịch nào ⇒ CHƯA NẠP BỒN được (trước đây chỉ nhắc đỏ).
  -- Gỡ chặn: mở / gắn một mẻ dịch, hoặc QA tắt "mẻ này cần mẻ dịch" (production_batch.dich_required).
  IF b.part = 'BASE' AND b.dich_required AND NOT EXISTS (SELECT 1 FROM production_batch c WHERE c.parent_batch_id = b.id AND c.status <> 'CANCELLED') THEN
    v_hard := v_hard || 'Mã yêu cầu mẻ dịch mà mẻ chưa có mẻ dịch — mở hoặc gắn mẻ dịch, hoặc QA tắt yêu cầu cho mẻ này'::text;
  END IF;

  v_filled := EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL');
  v_empty := v_filled AND NOT EXISTS (SELECT 1 FROM tank_lot tl WHERE tl.batch_id = b.id AND tl.status = 'ACTIVE' AND tl.qty_remaining > 0);
  v_stage := mes_batch_stage(b.status, b.qa_status, b.lead_ok_at, b.qa_ok_at, v_filled,
               EXISTS (SELECT 1 FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL), v_gate, v_pending, b.no_norm, v_empty);
  v_has_req := EXISTS (SELECT 1 FROM batch_requirement r WHERE r.batch_id = b.id AND r.removed_at IS NULL);
  -- BƯỚC ĐANG TỚI — bước đầu tiên chưa xong, đúng thứ tự dải bước của trang mẻ (26/11: Mở phiếu trước Cấp NVL, Đóng phiếu sau QA bồn).
  -- Kho không chặn theo bước: hai bước duyệt không giữ chân khi mẻ đã làm; không có bước Đóng phiếu (tình trạng không có 'closing').
  v_step := CASE
    WHEN v_stage IN ('cancelled', 'released', 'done') THEN NULL
    WHEN v_stage = 'closing' THEN 'close'
    WHEN v_stage = 'rejected' AND v_empty THEN CASE WHEN v_gate AND v_pending THEN 'close' END   -- bồn đã xả hết: không còn gì để QA chấm lại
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
    'fill_blockers', to_jsonb(v_hard || CASE WHEN v_gate THEN v_block ELSE '{}'::text[] END),
    'stage', v_stage, 'step', v_step, 'no_norm', b.no_norm, 'empty_no_qa', v_empty AND b.qa_status = 'HOLD',
    'stage_missing', to_jsonb(mes_batch_stage_missing(b.id)));
END $function$;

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
           -- 1/12 (f): mẻ dịch xếp NGAY DƯỚI mẻ BTP nó gắn vào — khoá xếp của mẻ dịch là ngày + mã của mẻ BTP
           COALESCE(pb.prod_date, b.prod_date) AS g_date, COALESCE(pb.batch_code, b.batch_code) AS g_code, (pb.id IS NOT NULL) AS g_child,
           mes_batch_stage(b.status, b.qa_status, b.lead_ok_at, b.qa_ok_at,
             EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL'),
             EXISTS (SELECT 1 FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL),
             COALESCE(w.mes_flow_gate, false),
             -- 26/11: phiếu chưa đóng ⇒ "Chờ đóng phiếu" (chỉ tính cho mẻ QA bồn đạt ở kho chặn theo bước)
             CASE WHEN COALESCE(w.mes_flow_gate, false) AND (b.qa_status = 'RELEASED' OR (b.qa_status = 'HOLD' AND b.first_filled_at IS NOT NULL)) THEN mes_log_pending(b.id) ELSE false END, b.no_norm,
             NOT EXISTS (SELECT 1 FROM tank_lot tl WHERE tl.batch_id = b.id AND tl.status = 'ACTIVE' AND tl.qty_remaining > 0)) AS stage
      FROM production_batch b
      JOIN "Warehouse" w ON w.id = b.warehouse_id
      LEFT JOIN production_batch pb ON pb.id = b.parent_batch_id
     WHERE b.warehouse_id = ANY(v_wh)
       AND (v_from IS NULL OR b.prod_date >= v_from) AND (v_to IS NULL OR b.prod_date <= v_to)
       AND (v_q IS NULL OR b.batch_code ILIKE v_like
            OR EXISTS (SELECT 1 FROM "Material" m WHERE m.id = b.material_id AND (m.material_code ILIKE v_like OR m.short_name ILIKE v_like)))
  ), pg AS (
    SELECT f.id, f.stage, f.prod_date, f.batch_code, f.g_date, f.g_code, f.g_child FROM f
     WHERE v_stage IS NULL OR f.stage = v_stage
     ORDER BY f.g_date DESC, f.g_code DESC, f.g_child, f.batch_code DESC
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
       'done',      count(*) FILTER (WHERE stage = 'done'),
       'rejected',  count(*) FILTER (WHERE stage = 'rejected'),
       'cancelled', count(*) FILTER (WHERE stage = 'cancelled')) FROM f),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'id', b.id, 'warehouse_id', b.warehouse_id, 'warehouse_name', w.name, 'batch_code', b.batch_code,
             'material_id', b.material_id, 'material_code', m.material_code, 'material_name', m.short_name, 'base_unit', m.base_unit,
             'machine_code', b.machine_code, 'shift', b.shift, 'prod_period', b.prod_period, 'cycle', b.cycle, 'batch_no', b.batch_no, 'tank_id', b.tank_id, 'tank_code', tk.code,
             'part', b.part, 'parent_batch_id', b.parent_batch_id, 'route_name', b.route_name, 'liters_per_kg', b.liters_per_kg,
             'parent_code', (SELECT pb.batch_code FROM production_batch pb WHERE pb.id = b.parent_batch_id),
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
             'in_tank', (SELECT COALESCE(sum(l.qty_remaining), 0) FROM tank_lot l WHERE l.batch_id = b.id AND l.status = 'ACTIVE'),
             -- 1/12 (e): dịch của mẻ ĐANG Ở bồn nào (lô còn lượng) — cột Tình trạng chỉ nói việc của mẻ, không nói dịch đã tới chặng nào
             'now_tanks', (SELECT COALESCE(jsonb_agg(z.code ORDER BY z.code), '[]'::jsonb) FROM (SELECT DISTINCT t3.code FROM tank_lot l JOIN production_tank t3 ON t3.id = l.tank_id
                            WHERE l.batch_id = b.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0) z)
           ) ORDER BY pg.g_date DESC, pg.g_code DESC, pg.g_child, pg.batch_code DESC), '[]'::jsonb)
       FROM pg
       JOIN production_batch b ON b.id = pg.id
       JOIN "Warehouse" w ON w.id = b.warehouse_id
       JOIN "Material" m ON m.id = b.material_id
       LEFT JOIN production_tank tk ON tk.id = b.tank_id)
  INTO v_sum, v_rows;
  RETURN jsonb_build_object('rows', v_rows, 'summary', v_sum, 'page', v_page, 'page_size', v_size);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_cycle_report(p_wh text, p_cycle text, p_period text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_gate    boolean;
  v_batches jsonb;
  v_rows    jsonb;
  v_people  jsonb;
  v_period  text := nullif(btrim(coalesce(p_period, '')), '');
BEGIN
  IF v_period IS NULL THEN SELECT max(prod_period) INTO v_period FROM production_batch WHERE warehouse_id = p_wh AND cycle = p_cycle; END IF;
  SELECT coalesce(mes_flow_gate, false) INTO v_gate FROM "Warehouse" WHERE id = p_wh;

  -- MẺ — tình trạng tính bằng CÙNG hàm với danh sách mẻ; bước đang tới chỉ hỏi hàm cổng cho mẻ đang làm
  WITH bs AS (SELECT b.* FROM production_batch b WHERE b.warehouse_id = p_wh AND b.cycle = p_cycle AND prod_period = v_period),
  fx AS (SELECT mv.batch_id, sum(mv.qty) AS qty, min(mv.created_at) AS first_at,
                (array_agg(mv.created_by_name ORDER BY mv.created_at))[1] AS by_name
           FROM tank_movement mv JOIN bs ON bs.id = mv.batch_id WHERE mv.kind = 'FILL' GROUP BY mv.batch_id),
  -- lần cấp: còn hiệu lực (n) · sai thứ tự luân chuyển (bad) · hàng hết hạn QA duyệt (exp) · đã huỷ (rev — cấp nhầm phải huỷ)
  cx AS (SELECT c.batch_id,
                min(c.created_at) FILTER (WHERE c.reversed_at IS NULL) AS first_at, max(c.created_at) FILTER (WHERE c.reversed_at IS NULL) AS last_at,
                count(*) FILTER (WHERE c.reversed_at IS NULL) AS n,
                count(*) FILTER (WHERE c.reversed_at IS NULL AND COALESCE(c.rotation_violation, false)) AS bad,
                count(*) FILTER (WHERE c.reversed_at IS NULL AND c.expiry_approval_id IS NOT NULL) AS exp,
                count(*) FILTER (WHERE c.reversed_at IS NOT NULL) AS rev
           FROM batch_consumption c JOIN bs ON bs.id = c.batch_id GROUP BY c.batch_id),
  st AS (SELECT b.id, mes_batch_stage(b.status, b.qa_status, b.lead_ok_at, b.qa_ok_at, fx.batch_id IS NOT NULL, COALESCE(cx.n, 0) > 0, v_gate,
                                   CASE WHEN v_gate AND (b.qa_status = 'RELEASED' OR (b.qa_status = 'HOLD' AND b.first_filled_at IS NOT NULL)) THEN mes_log_pending(b.id) ELSE false END, b.no_norm,
                                    NOT EXISTS (SELECT 1 FROM tank_lot tl WHERE tl.batch_id = b.id AND tl.status = 'ACTIVE' AND tl.qty_remaining > 0)) AS stage
           FROM bs b LEFT JOIN fx ON fx.batch_id = b.id LEFT JOIN cx ON cx.batch_id = b.id)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', b.id, 'batch_code', b.batch_code, 'batch_no', b.batch_no, 'shift', b.shift, 'prod_date', b.prod_date,
           'material_id', b.material_id, 'material_code', m.material_code, 'material_name', m.short_name, 'base_unit', m.base_unit,
           'tank_id', b.tank_id, 'tank_code', tk.code, 'planned_qty', b.planned_qty, 'status', b.status, 'qa_status', b.qa_status, 'no_norm', b.no_norm,
           'stage', st.stage, 'step', CASE WHEN st.stage = 'working' THEN mes_batch_gate(b.id)->>'step' END,
           'created_at', b.created_at, 'opened_by_name', b.opened_by_name,
           'lead_ok_at', b.lead_ok_at, 'lead_ok_by_name', b.lead_ok_by_name, 'qa_ok_at', b.qa_ok_at, 'qa_ok_by_name', b.qa_ok_by_name,
           'label_at', b.label_at, 'label_by_name', b.label_by_name, 'label_count', b.label_count,
           'rm_first_at', cx.first_at, 'rm_last_at', cx.last_at, 'rm_lines', COALESCE(cx.n, 0),
           'rm_bad', COALESCE(cx.bad, 0), 'rm_exp', COALESCE(cx.exp, 0), 'rm_rev', COALESCE(cx.rev, 0),
           'filled_qty', COALESCE(fx.qty, 0), 'filled_at', fx.first_at, 'filled_by_name', fx.by_name,
           'tank_qa_at', CASE WHEN b.qa_status IN ('RELEASED', 'REJECTED') THEN b.qa_at END,
           'tank_qa_by_name', CASE WHEN b.qa_status IN ('RELEASED', 'REJECTED') THEN b.qa_by_name END
         ) ORDER BY b.created_at, b.batch_no), '[]'::jsonb)
    INTO v_batches
    FROM bs b
    JOIN st ON st.id = b.id
    JOIN "Material" m ON m.id = b.material_id
    LEFT JOIN production_tank tk ON tk.id = b.tank_id
    LEFT JOIN fx ON fx.batch_id = b.id
    LEFT JOIN cx ON cx.batch_id = b.id;

  -- NVL × MẺ (21/11 — user: "người ta quan tâm định mức và sự chênh lệch của từng ca, từng mẻ"; chốt so với ĐỊNH MỨC GỐC theo công thức,
  -- tách phần trưởng ca sửa phiếu): std = định mức gốc (qty_standard; null = dòng thêm tay vào phiếu) · req = phiếu của mẻ đang hiệu lực
  -- (null = dòng đã bỏ khỏi phiếu, hoặc mã cấp ngoài phiếu) · rm = dòng đã bỏ (vẫn có mặt: định mức gốc của nó vẫn tính) · why = lý do sửa ·
  -- iss = lần cấp chưa huỷ. Trước 21/11 dòng đã bỏ không có mặt và "định mức" là phiếu đã sửa ⇒ sửa phiếu bằng đúng số cấp thì lệch 0.
  WITH bs AS (SELECT id, no_norm FROM production_batch WHERE warehouse_id = p_wh AND cycle = p_cycle AND prod_period = v_period AND status <> 'CANCELLED'),
  req AS (SELECT r.batch_id, r.material_id, CASE WHEN r.removed_at IS NULL THEN r.qty_required END AS qty_required, r.qty_standard,
                 r.removed_at IS NOT NULL AS rm, r.change_reason, r.tol_pct, r.sort_order
            FROM batch_requirement r JOIN bs ON bs.id = r.batch_id),
  iss AS (SELECT c.batch_id, c.material_id, sum(c.qty) AS qty, count(*) AS n
            FROM batch_consumption c JOIN bs ON bs.id = c.batch_id WHERE c.reversed_at IS NULL GROUP BY c.batch_id, c.material_id),
  cell AS (SELECT COALESCE(req.batch_id, iss.batch_id) AS batch_id, COALESCE(req.material_id, iss.material_id) AS material_id,
                  req.qty_required AS req, req.qty_standard AS std, COALESCE(req.rm, false) AS rm, req.change_reason AS why,
                  req.tol_pct AS tol, req.sort_order, COALESCE(iss.qty, 0) AS iss, COALESCE(iss.n, 0) AS n
             FROM req FULL JOIN iss ON iss.batch_id = req.batch_id AND iss.material_id = req.material_id),
  mat AS (SELECT m.id, m.material_code, m.short_name, m.base_unit, m.entry_unit, m.units_per_carton,
                 min(cell.sort_order) AS sort_order,
                 jsonb_object_agg(cell.batch_id, jsonb_build_object('req', cell.req, 'std', cell.std, 'rm', cell.rm, 'why', cell.why, 'tol', cell.tol, 'iss', cell.iss, 'n', cell.n)
                   || CASE WHEN bs.no_norm THEN '{"nn": true}'::jsonb ELSE '{}'::jsonb END) AS cells   -- 27/11 KHÔNG ĐỊNH MỨC: ô của mẻ không định mức — chỉ thực cấp
            FROM cell JOIN "Material" m ON m.id = cell.material_id JOIN bs ON bs.id = cell.batch_id
           GROUP BY m.id, m.material_code, m.short_name, m.base_unit, m.entry_unit, m.units_per_carton)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'material_id', mat.id, 'material_code', mat.material_code, 'material_name', mat.short_name,
           'base_unit', mat.base_unit, 'entry_unit', mat.entry_unit, 'units_per_carton', mat.units_per_carton, 'cells', mat.cells
         ) ORDER BY mat.sort_order NULLS LAST, mat.material_code), '[]'::jsonb)
    INTO v_rows FROM mat;

  -- NHÂN SỰ — mỗi việc một sự kiện có người · mẻ · lúc; đếm theo người (tên). Dòng cấp đã huỷ đếm riêng (rm_rev) — không vào "lần cấp".
  WITH bs AS (SELECT * FROM production_batch WHERE warehouse_id = p_wh AND cycle = p_cycle AND prod_period = v_period),
  ev AS (
    SELECT b.opened_by_name AS who, 'open'::text AS k, b.id AS batch_id, b.shift, b.created_at AS at, false AS bad, false AS exp, false AS rev
      FROM bs b WHERE b.opened_by_name IS NOT NULL
    UNION ALL SELECT b.lead_ok_by_name, 'lead', b.id, b.shift, b.lead_ok_at, false, false, false FROM bs b WHERE b.lead_ok_at IS NOT NULL AND b.lead_ok_by_name IS NOT NULL
    UNION ALL SELECT b.qa_ok_by_name, 'qaok', b.id, b.shift, b.qa_ok_at, false, false, false FROM bs b WHERE b.qa_ok_at IS NOT NULL AND b.qa_ok_by_name IS NOT NULL
    UNION ALL SELECT b.label_by_name, 'label', b.id, b.shift, b.label_at, false, false, false FROM bs b WHERE b.label_at IS NOT NULL AND b.label_by_name IS NOT NULL
    UNION ALL SELECT c.created_by_name, 'rm', c.batch_id, b.shift, c.created_at, COALESCE(c.rotation_violation, false), c.expiry_approval_id IS NOT NULL, c.reversed_at IS NOT NULL
      FROM batch_consumption c JOIN bs b ON b.id = c.batch_id WHERE c.created_by_name IS NOT NULL
    UNION ALL SELECT s.scanned_by_name, 'pour', s.batch_id, b.shift, s.created_at, false, false, false
      FROM batch_pour_scan s JOIN bs b ON b.id = s.batch_id WHERE s.scanned_by_name IS NOT NULL
    UNION ALL SELECT mv.created_by_name, 'fill', mv.batch_id, b.shift, mv.created_at, false, false, false
      FROM tank_movement mv JOIN bs b ON b.id = mv.batch_id WHERE mv.kind = 'FILL' AND mv.created_by_name IS NOT NULL
    UNION ALL SELECT b.qa_by_name, 'tankqa', b.id, b.shift, b.qa_at, false, false, false
      FROM bs b WHERE b.qa_status IN ('RELEASED', 'REJECTED') AND b.qa_at IS NOT NULL AND b.qa_by_name IS NOT NULL
    UNION ALL SELECT st.value->>'by', 'log', l.batch_id, b.shift, (st.value->>'at')::timestamptz, false, false, false
      FROM batch_process_log l JOIN bs b ON b.id = l.batch_id CROSS JOIN LATERAL jsonb_each(COALESCE(l.stamps, '{}'::jsonb)) st
     WHERE jsonb_typeof(st.value) = 'object' AND st.value->>'by' IS NOT NULL AND st.value->>'at' IS NOT NULL
    UNION ALL SELECT l.confirmed_by_name, 'logok', l.batch_id, b.shift, l.confirmed_at, false, false, false
      FROM batch_process_log l JOIN bs b ON b.id = l.batch_id WHERE l.confirmed_at IS NOT NULL AND l.confirmed_by_name IS NOT NULL
  ), pp AS (
    SELECT btrim(ev.who) AS name,
           count(*) FILTER (WHERE k = 'open') AS open, count(*) FILTER (WHERE k = 'lead') AS lead, count(*) FILTER (WHERE k = 'qaok') AS qaok,
           count(*) FILTER (WHERE k = 'label') AS label,
           count(*) FILTER (WHERE k = 'rm' AND NOT rev) AS rm, count(*) FILTER (WHERE k = 'rm' AND rev) AS rm_rev,
           count(*) FILTER (WHERE k = 'rm' AND NOT rev AND bad) AS rm_bad, count(*) FILTER (WHERE k = 'rm' AND NOT rev AND exp) AS rm_exp,
           count(DISTINCT batch_id) FILTER (WHERE k = 'rm' AND NOT rev) AS rm_batches,
           count(*) FILTER (WHERE k = 'pour') AS pour, count(*) FILTER (WHERE k = 'fill') AS fill, count(*) FILTER (WHERE k = 'tankqa') AS tankqa,
           count(*) FILTER (WHERE k = 'log') AS log, count(*) FILTER (WHERE k = 'logok') AS logok,
           count(DISTINCT batch_id) AS batches,
           COALESCE(jsonb_agg(DISTINCT ev.shift) FILTER (WHERE ev.shift IS NOT NULL), '[]'::jsonb) AS shifts,
           min(at) AS first_at, max(at) AS last_at
      FROM ev WHERE btrim(ev.who) <> '' GROUP BY btrim(ev.who)
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(pp) ORDER BY pp.first_at, pp.name), '[]'::jsonb) INTO v_people FROM pp;

  RETURN jsonb_build_object('warehouse_id', p_wh, 'cycle', p_cycle, 'prod_period', v_period, 'batches', v_batches, 'rows', v_rows, 'people', v_people);
END $function$;


-- ═══ RÚT BỒN: mức chặn QA tính trong giao dịch, sau khi khoá bồn · kết luận QA của mẻ theo kịp lô trong bồn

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
  PERFORM 1 FROM production_tank WHERE id IN (p->>'from_tank_id', p->>'to_tank_id') ORDER BY id FOR UPDATE;
  SELECT * INTO a FROM production_tank WHERE id = p->>'from_tank_id';
  SELECT * INTO b FROM production_tank WHERE id = p->>'to_tank_id';
  IF a.id IS NULL OR b.id IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  IF NOT b.is_active THEN RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đang ngừng dùng', b.code; END IF;
  IF a.warehouse_id <> b.warehouse_id THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Hai bồn phải cùng một kho'; END IF;
  IF a.unit <> b.unit THEN RAISE EXCEPTION 'MESERR:UNIT|Hai bồn khác đơn vị (% / %)', a.unit, b.unit; END IF;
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
  -- G6-01 (14/12, rà Gemini nhóm 6): TRẢ dịch về bồn đã ngừng sử dụng = dịch sống trong bồn bị ẩn khỏi mọi cửa rút (cùng chốt mes_tank_fill / mes_tank_transfer)
  IF v_delta < 0 AND NOT coalesce(t.is_active, true) THEN
    RAISE EXCEPTION 'MESERR:TANK_INACTIVE|Bồn % đã ngừng sử dụng — không trả dịch về bồn này (mở lại bồn ở Cài đặt MES nếu cần)', t.code;
  END IF;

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
    -- trả dịch về bồn đã đặt cho mẻ chưa nạp mang mã khác ⇒ mẻ đó kẹt không nạp được (cùng luật mở mẻ / chuyển bồn)
    IF v_delta < 0 THEN
      SELECT x.batch_code INTO v_other FROM mes_tank_incoming(ARRAY[t.id]) x WHERE x.material_id <> v_mat LIMIT 1;
      IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_MATERIAL|Bồn % đã đặt cho mẻ % (mã khác) — đổi bồn của mẻ đó rồi mới trả dịch về', t.code, v_other; END IF;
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
  PERFORM mes_batch_sync_qa(ARRAY(SELECT DISTINCT batch_id FROM tank_movement WHERE packing_run_id = r.id));
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  UPDATE packing_runs SET updated_at = now() WHERE id = r.id;
  RETURN jsonb_build_object('drawn', v_new, 'delta', v_delta, 'warnings', '[]'::jsonb);
END $function$;


-- ═══ GIA PHẢ: cả nhóm mẻ dịch của cùng mẻ BTP · lượng rót khai thẳng ở bồn (không qua trang sổ)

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
    SELECT array_agg(DISTINCT batch_id) INTO v_ids FROM batch_consumption WHERE pallet_code = ANY(pallet_family_codes(ARRAY[v_val])) AND reversed_at IS NULL;   -- họ pallet (ST-20)
  ELSIF p_kind = 'FG_PALLET' THEN
    -- lượng rút THUẦN của (trang, mẻ) > 0 mới nối — sửa lượng rút về 0 thì mẻ đó rời khỏi gia phả của trang
    SELECT array_agg(DISTINCT d.batch_id) INTO v_ids
      FROM (SELECT mv.batch_id FROM packing_logs pl JOIN tank_movement mv ON mv.packing_run_id = pl.run_id AND mv.kind = 'DRAW'
             WHERE pl.pallet_code = ANY(pallet_family_codes(ARRAY[v_val])) AND pl.status <> 'CANCELLED'   -- họ pallet (ST-20)
             GROUP BY mv.packing_run_id, mv.batch_id HAVING sum(mv.qty) < 0) d;
  ELSE
    RAISE EXCEPTION 'MESERR:KIND|Cách tra không hợp lệ';
  END IF;
  -- 29/11: một mẻ có thể gồm phiếu Base + phiếu Dịch ⇒ tra ra phiếu nào cũng trả cả hai
  SELECT array_agg(DISTINCT s.i) INTO v_ids FROM (
    SELECT unnest(coalesce(v_ids, '{}'::text[])) AS i
    UNION SELECT f.id FROM production_batch c JOIN production_batch f ON f.id = coalesce(c.parent_batch_id, c.id) OR f.parent_batch_id = coalesce(c.parent_batch_id, c.id)
           WHERE c.id = ANY(coalesce(v_ids, '{}'::text[])) AND f.status <> 'CANCELLED') s;   -- 16/12: tra từ một mẻ dịch ra cả các mẻ dịch anh em (cùng đổ vào mẻ BTP đó)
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
      'direct_draws', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('tank_code', tk.code, 'qty', -mv.qty, 'unit', tk.unit, 'machine_code', mv.machine_code, 'at', mv.created_at,
                 'by_name', mv.created_by_name) ORDER BY mv.created_at), '[]'::jsonb)
          FROM tank_movement mv JOIN production_tank tk ON tk.id = mv.tank_id
         WHERE mv.batch_id = b.id AND mv.kind = 'DRAW' AND mv.packing_run_id IS NULL),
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

-- ═══ SỔ ĐÓNG GÓI

-- Sửa trang sổ: khoá trang rồi mới đếm pallet + lượng rút bồn, ghi trong cùng giao dịch (cùng khoá với đóng trang / sửa lượng rút / huỷ trang / ghi pallet).
-- patch = các ô đã chuẩn hoá ở máy chủ; ô vắng = giữ nguyên.
CREATE OR REPLACE FUNCTION public.packing_run_update(p jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE
  r     packing_runs;
  n     packing_runs;
  x     jsonb := coalesce(p->'patch', '{}'::jsonb);
  v_chg text[] := '{}';
  v_pal integer;
  v_dup text[];
BEGIN
  SELECT * INTO r FROM packing_runs WHERE id = (p->>'run_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy trang sổ'; END IF;
  IF r.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:CANCELLED|Trang sổ đã hủy — không sửa được'; END IF;
  n := r;
  IF x ? 'shift'        THEN n.shift := x->>'shift'; END IF;
  IF x ? 'cycle'        THEN n.cycle := x->>'cycle'; END IF;
  IF x ? 'machine_code' THEN n.machine_code := x->>'machine_code'; END IF;
  IF x ? 'start_at'     THEN n.start_at := (x->>'start_at')::timestamptz; END IF;
  IF x ? 'end_at'       THEN n.end_at := (x->>'end_at')::timestamptz; END IF;
  IF x ? 'qty_total'    THEN n.qty_total := (x->>'qty_total')::numeric; END IF;
  IF x ? 'note'         THEN n.note := x->>'note'; END IF;
  IF x ? 'tank_id'      THEN n.tank_id := x->>'tank_id'; END IF;
  IF n.end_at < n.start_at THEN RAISE EXCEPTION 'MESERR:TIME_ORDER|Giờ kết thúc đang TRƯỚC giờ bắt đầu'; END IF;

  IF n.tank_id IS DISTINCT FROM r.tank_id AND EXISTS (SELECT 1 FROM tank_movement WHERE packing_run_id = r.id) THEN
    RAISE EXCEPTION 'MESERR:RUN_TANK_LOCKED|Trang sổ đã khai lượng rút từ bồn — không đổi bồn được';
  END IF;
  -- user chốt 15/08: đã có pallet ghi vào thì chỉ sửa được ghi chú. So theo GIÁ TRỊ: gửi nguyên số cũ kèm ghi chú mới vẫn lưu được.
  IF n.shift        IS DISTINCT FROM r.shift        THEN v_chg := v_chg || 'Ca sản xuất'::text; END IF;
  IF n.cycle        IS DISTINCT FROM r.cycle        THEN v_chg := v_chg || 'Chu kỳ'::text; END IF;
  IF n.machine_code IS DISTINCT FROM r.machine_code THEN v_chg := v_chg || 'Máy'::text; END IF;
  IF n.start_at     IS DISTINCT FROM r.start_at     THEN v_chg := v_chg || 'Giờ bắt đầu'::text; END IF;
  IF n.end_at       IS DISTINCT FROM r.end_at       THEN v_chg := v_chg || 'Giờ kết thúc'::text; END IF;
  IF coalesce(n.qty_total, 0) <> coalesce(r.qty_total, 0) THEN v_chg := v_chg || 'Tổng sản lượng'::text; END IF;
  IF cardinality(v_chg) > 0 THEN
    SELECT count(*) INTO v_pal FROM packing_logs WHERE run_id = r.id AND status <> 'CANCELLED';
    IF v_pal > 0 THEN
      RAISE EXCEPTION 'MESERR:RUN_LOCKED_HAS_PALLETS|Trang sổ đã có % pallet quét vào — chỉ sửa được Ghi chú. Muốn sửa % thì phải hủy hết pallet đã quét trước.', v_pal, array_to_string(v_chg, ' · ');
    END IF;
  END IF;
  -- trang đang mở đổi sang máy khác: cùng luật với mở trang — một máy không có hai trang MỞ chung mã
  IF r.status = 'OPEN' AND n.machine_code IS DISTINCT FROM r.machine_code THEN
    PERFORM pg_advisory_xact_lock(hashtext('packing_open|' || r.warehouse_id || '|' || n.machine_code));
    SELECT array_agg(DISTINCT c) INTO v_dup FROM packing_runs o, unnest(o.material_codes) c
     WHERE o.status = 'OPEN' AND o.id <> r.id AND o.warehouse_id = r.warehouse_id AND o.machine_code = n.machine_code AND c = ANY(r.material_codes);
    IF v_dup IS NOT NULL THEN RAISE EXCEPTION 'MESERR:RUN_DUP|Mã % đang có trang sổ MỞ trên máy % — dùng trang đó hoặc bấm Giờ kết thúc trước', array_to_string(v_dup, ', '), n.machine_code; END IF;
  END IF;
  UPDATE packing_runs SET shift = n.shift, cycle = n.cycle, machine_code = n.machine_code, start_at = n.start_at, end_at = n.end_at, qty_total = n.qty_total,
         note = n.note, tank_id = n.tank_id, updated_at = now() WHERE id = r.id RETURNING * INTO n;
  RETURN to_jsonb(n);
END $function$;

-- Pallet lấy máy của trang: trang vừa được sửa máy giữa lúc đọc và lúc ghi ⇒ báo quét lại, không để dòng sổ mang máy cũ
CREATE OR REPLACE FUNCTION public.packing_log_run_must_be_open() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_machine text;
BEGIN
  IF NEW.run_id IS NULL THEN RETURN NEW; END IF;
  SELECT machine_code INTO v_machine FROM packing_runs WHERE id = NEW.run_id AND status = 'OPEN' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MESERR:RUN_NOT_OPEN|Trang sổ vừa đóng / huỷ — chọn trang đang mở' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.machine_code IS NOT NULL AND NEW.machine_code <> v_machine THEN
    RAISE EXCEPTION 'MESERR:RUN_CHANGED|Trang sổ vừa được đổi sang máy % — quét lại tem', v_machine USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $function$;

-- mẻ đang có dịch mà kết luận đã lệch từ trước: khớp lại một lần
SELECT mes_batch_sync_qa(ARRAY(SELECT DISTINCT batch_id FROM tank_lot WHERE status = 'ACTIVE' AND qty_remaining > 0));

REVOKE ALL ON FUNCTION public.mes_route_reaches(jsonb, text, text), public.mes_tank_qa_gate(text), public.mes_batch_sync_qa(text[]), public.mes_tank_stage_use(text[]),
  public.packing_runs_agg(uuid[]), public.packing_run_update(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_route_reaches(jsonb, text, text), public.mes_tank_qa_gate(text), public.mes_batch_sync_qa(text[]), public.mes_tank_stage_use(text[]),
  public.packing_runs_agg(uuid[]), public.packing_run_update(jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
