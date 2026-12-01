-- 1/12/2026 — BỒN CÁC CHẶNG SAU CỦA MẺ (user: "phải xử lý ở Mẻ … tại bước in tem QR là phải chọn xong bồn rồi. Không cho sửa nếu đã đổ vào bồn").
-- Chốt cùng ngày: (1) mỗi chặng chọn được NHIỀU bồn · (2) chuyển bồn chỉ tới bồn đã chọn trên mẻ (chặn hẳn) · (3) bồn đã chọn KHÔNG giữ chỗ:
-- mẻ khác chọn trùng thì chỉ báo; trong CÙNG một mẻ một bồn không được chọn hai lần (hai chặng / trùng bồn chặng đầu) ⇒ chặn.
-- Bồn chặng ĐẦU vẫn ở production_batch_tank (giữ chỗ, ghép mã lô); bảng mới chỉ giữ bồn của các chặng SAU theo ô (node) của sơ đồ mẻ.

CREATE TABLE IF NOT EXISTS public.production_batch_stage_tank (
  batch_id        text NOT NULL REFERENCES public.production_batch(id) ON DELETE CASCADE,
  node_id         text NOT NULL,
  tank_id         text NOT NULL REFERENCES public.production_tank(id),
  sort_order      integer NOT NULL DEFAULT 1,
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, node_id, tank_id)
);
CREATE INDEX IF NOT EXISTS idx_prod_batch_stage_tank_tank ON public.production_batch_stage_tank (tank_id);
ALTER TABLE public.production_batch_stage_tank ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_batch_stage_tank FROM anon, authenticated;

-- Các CHẶNG SAU của một nhánh: ô bồn thuộc nhánh của mẻ (hoặc ô hoà chung) VÀ có mũi tên đi vào (ô đầu nhánh đã chọn lúc mở mẻ).
CREATE OR REPLACE FUNCTION public.mes_batch_stage_nodes(p_graph jsonb, p_part text)
 RETURNS TABLE(node_id text, name text, type text, pinned jsonb)
 LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $f$
  SELECT n->>'id', coalesce(n->>'name', ''), n->>'type', coalesce(n->'tank_ids', '[]'::jsonb)
    FROM jsonb_array_elements(coalesce(p_graph->'nodes', '[]'::jsonb)) n
   WHERE coalesce(n->>'kind', 'tank') = 'tank' AND n->>'branch' IN (p_part, 'MIX')
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_graph->'edges', '[]'::jsonb)) e WHERE e->>'to' = n->>'id')
$f$;

-- Tên các chặng sau CHƯA có bồn nào của một mẻ (mẻ không có quy trình ⇒ rỗng).
CREATE OR REPLACE FUNCTION public.mes_batch_stage_missing(p_batch_id text)
 RETURNS text[] LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  SELECT coalesce(array_agg(s.name ORDER BY s.name), '{}'::text[])
    FROM production_batch b, mes_batch_stage_nodes(b.route_graph, b.part) s
   WHERE b.id = p_batch_id AND b.route_graph IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM production_batch_stage_tank st WHERE st.batch_id = b.id AND st.node_id = s.node_id)
$f$;

-- Ghi bồn các chặng sau của mẻ: p = { batch_id, stages: [{ node_id, tank_ids: [] }], actor_name }. Thay TRỌN danh sách.
CREATE OR REPLACE FUNCTION public.mes_batch_set_stage_tanks(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE
  b record; s jsonb; nd record; t record; v_tid text; v_seen text[] := '{}'; v_first text[]; v_warn jsonb; v_miss text[]; v_ord int;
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
     AND NOT (ob.cycle IS NOT DISTINCT FROM b.cycle AND ob.batch_no IS NOT DISTINCT FROM b.batch_no AND ob.warehouse_id = b.warehouse_id);
  RETURN jsonb_build_object('batch_id', b.id, 'missing', to_jsonb(v_miss), 'warnings', v_warn);
END $function$;

REVOKE ALL ON FUNCTION public.mes_batch_stage_nodes(jsonb, text), public.mes_batch_stage_missing(text), public.mes_batch_set_stage_tanks(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_batch_stage_nodes(jsonb, text), public.mes_batch_stage_missing(text), public.mes_batch_set_stage_tanks(jsonb) TO service_role;

-- ── vá 3 hàm cũ (nguyên văn bản mới nhất + đúng một chỗ thay) ──────────────────────────────────────────────────────────

-- in tem: đòi chọn xong bồn các chặng sau
CREATE OR REPLACE FUNCTION public.mes_batch_labels(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE b record; v_n integer := (p->>'count')::integer; v_gate boolean; v_reprint boolean;
BEGIN
  IF v_n IS NULL OR v_n < 1 OR v_n > 99 THEN RAISE EXCEPTION 'MESERR:QTY|Số pallet từ 1 đến 99'; END IF;
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_STATUS|Mẻ không còn mở — không in tem được'; END IF;
  IF b.tank_id IS NULL THEN RAISE EXCEPTION 'MESERR:TANK|Mẻ chưa chọn bồn — chọn bồn rồi mới in tem'; END IF;
  SELECT coalesce(mes_flow_gate, false) INTO v_gate FROM "Warehouse" WHERE id = b.warehouse_id;
  IF v_gate AND NOT b.no_norm AND (b.lead_ok_at IS NULL OR b.qa_ok_at IS NULL) THEN RAISE EXCEPTION 'MESERR:NOT_APPROVED|Phiếu của mẻ chưa đủ hai bước duyệt — chưa in tem được'; END IF;
  IF EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL') AND (b.label_at IS NULL OR v_n <> b.label_count) THEN
    RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã nạp bồn — không đổi số pallet được nữa';
  END IF;
  v_reprint := b.label_at IS NOT NULL AND b.label_count = v_n;
  -- 1/12 (user chốt): tới bước in tem là phải chọn XONG bồn của mọi chặng sau (in lại tem cũ thì không xét — mẻ đang chạy dở không bị kẹt)
  IF NOT v_reprint AND cardinality(mes_batch_stage_missing(b.id)) > 0 THEN
    RAISE EXCEPTION 'MESERR:STAGE_TANKS|Chưa chọn bồn cho chặng: % — chọn xong bồn các chặng rồi mới in tem', array_to_string(mes_batch_stage_missing(b.id), ', ');
  END IF;
  IF NOT v_reprint THEN
    UPDATE production_batch SET label_count = v_n, label_ver = label_ver + 1, label_at = now(), label_by_name = p->>'actor_name', updated_at = now() WHERE id = b.id;
  END IF;
  RETURN (SELECT jsonb_build_object('batch_code', x.batch_code, 'count', x.label_count, 'ver', x.label_ver, 'reprint', v_reprint) FROM production_batch x WHERE x.id = b.id);
END $function$;

-- cổng của mẻ: thêm stage_missing (tên các chặng chưa có bồn)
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
  v_filled boolean; v_stage text; v_has_req boolean; v_step text; v_open text; v_pending boolean;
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
  v_stage := mes_batch_stage(b.status, b.qa_status, b.lead_ok_at, b.qa_ok_at, v_filled,
               EXISTS (SELECT 1 FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL), v_gate, v_pending, b.no_norm);
  v_has_req := EXISTS (SELECT 1 FROM batch_requirement r WHERE r.batch_id = b.id AND r.removed_at IS NULL);
  -- BƯỚC ĐANG TỚI — bước đầu tiên chưa xong, đúng thứ tự dải bước của trang mẻ (26/11: Mở phiếu trước Cấp NVL, Đóng phiếu sau QA bồn).
  -- Kho không chặn theo bước: hai bước duyệt không giữ chân khi mẻ đã làm; không có bước Đóng phiếu (tình trạng không có 'closing').
  v_step := CASE
    WHEN v_stage IN ('cancelled', 'released') THEN NULL
    WHEN v_stage = 'closing' THEN 'close'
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
    'stage', v_stage, 'step', v_step, 'no_norm', b.no_norm,
    'stage_missing', to_jsonb(mes_batch_stage_missing(b.id)));
END $function$;

-- chuyển bồn: mẻ đã khai bồn các chặng ⇒ chỉ tới bồn đã chọn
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
  UPDATE production_tank SET updated_at = now() WHERE id = b.id;
  RETURN jsonb_build_object('parts', v_take->'parts', 'off_route', v_isoff, 'machine_code', v_machine);
END $function$;
