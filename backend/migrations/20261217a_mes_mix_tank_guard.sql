-- 17/12/2026 — MES-S4: BỒN HÒA CHUNG CỦA CẶP MẺ BTP ⇄ MẺ DỊCH thi hành ở DB (trước chỉ form "Bồn của mẻ" giữ).
-- Luật (docs/modules/production.md, 16/12): một trong hai mẻ đã đổ bồn ⇒ ô Hòa chung của mẻ kia theo đúng bồn mẻ đó đã chọn.
-- MỘT chỗ tính: mes_mix_tank_conflict — dùng ở lúc chọn bồn (mes_batch_set_stage_tanks, kể cả đường Sửa mẻ) và ở cổng nạp bồn (mes_batch_gate).
-- Thân hai hàm chép nguyên từ 20261216k, chỉ thêm đoạn ghi 17/12. Chạy lại được.

-- Trả câu báo khi bồn hòa chung của mẻ khác bồn của mẻ liên quan ĐÃ ĐỔ BỒN; NULL = không lệch (hoặc mẻ chưa chọn bồn cho ô đó).
-- Mẻ liên quan = mẻ BTP cha · các mẻ dịch của nó · mẻ dịch anh em; cùng quy trình, chưa hủy. Trùng với MỘT mẻ đã đổ là được:
-- dữ liệu cũ có hai mẻ đã đổ lệch nhau thì mẻ thứ ba vẫn đi tiếp được.
CREATE OR REPLACE FUNCTION public.mes_mix_tank_conflict(p_batch_id text)
 RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  WITH b AS (SELECT id, parent_batch_id, route_id, route_graph, part FROM production_batch WHERE id = p_batch_id AND route_graph IS NOT NULL),
  mix AS (
    SELECT s.node_id, s.name, (SELECT array_agg(st.tank_id ORDER BY st.tank_id) FROM production_batch_stage_tank st WHERE st.batch_id = b.id AND st.node_id = s.node_id) AS tanks
      FROM b, mes_batch_stage_nodes(b.route_graph, b.part) s
     WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(b.route_graph->'nodes') n WHERE n->>'id' = s.node_id AND n->>'branch' = 'MIX')),
  mate AS (
    SELECT m.id, m.batch_code FROM b JOIN production_batch m
        ON m.id <> b.id AND (m.id = b.parent_batch_id OR m.parent_batch_id = coalesce(b.parent_batch_id, b.id))
     WHERE m.status <> 'CANCELLED' AND m.route_id IS NOT DISTINCT FROM b.route_id
       AND EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = m.id)),
  held AS (
    SELECT x.node_id, x.name, x.tanks, m.batch_code,
           array_agg(st.tank_id ORDER BY st.tank_id) AS mate_tanks, string_agg(t.code, ', ' ORDER BY st.sort_order, t.code) AS mate_codes
      FROM mix x CROSS JOIN mate m
      JOIN production_batch_stage_tank st ON st.batch_id = m.id AND st.node_id = x.node_id
      JOIN production_tank t ON t.id = st.tank_id
     WHERE x.tanks IS NOT NULL
     GROUP BY x.node_id, x.name, x.tanks, m.id, m.batch_code)
  SELECT format('Chặng "%s" dùng chung bồn với mẻ %s (đã đổ bồn): phải chọn đúng bồn %s — sửa ở "Gắn bồn"', h.name, h.batch_code, h.mate_codes)
    FROM held h
   WHERE NOT EXISTS (SELECT 1 FROM held o WHERE o.node_id = h.node_id AND o.mate_tanks = o.tanks)
   ORDER BY h.node_id, h.batch_code LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public.mes_mix_tank_conflict(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_mix_tank_conflict(text) TO service_role;

CREATE OR REPLACE FUNCTION public.mes_batch_set_stage_tanks(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b record; s jsonb; nd record; t record; v_tid text; v_seen text[] := '{}'; v_first text[]; v_warn jsonb; v_miss text[]; v_ord int; v_other text; v_mix text;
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
  -- 17/12: ô chung của hai nhánh (Hòa chung) phải theo mẻ liên quan đã đổ bồn
  v_mix := mes_mix_tank_conflict(b.id);
  IF v_mix IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MIX_TANK|%', v_mix; END IF;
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
  v_filled boolean; v_stage text; v_has_req boolean; v_step text; v_open text; v_pending boolean; v_empty boolean; v_mix text;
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
  -- 17/12: hai mẻ chọn lệch nhau khi CHƯA mẻ nào đổ bồn (hoặc gắn mẻ dịch sau khi đã chọn) ⇒ mẻ đổ sau sửa lại bồn hòa chung rồi mới nạp
  IF NOT v_filled THEN
    v_mix := mes_mix_tank_conflict(b.id);
    IF v_mix IS NOT NULL THEN v_hard := v_hard || v_mix; END IF;
  END IF;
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
