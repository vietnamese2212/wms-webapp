-- MES 30/11 (c) — user chốt lại 2 trong 5 lựa chọn mình tự đặt:
--   (1) Mã YÊU CẦU mẻ dịch mà mẻ BTP chưa có mẻ dịch ⇒ CHẶN NẠP BỒN (trước: chỉ nhắc đỏ). Điều kiện nằm ở mes_batch_gate.fill_blockers, áp cho
--       mọi kho (không phụ thuộc cờ luồng chặt mes_flow_gate). Gỡ chặn: mở / gắn mẻ dịch, hoặc QA tắt yêu cầu trên mẻ.
--   (3) Một mẻ BTP gắn được NHIỀU mẻ dịch (trước: tối đa một) — bỏ chặn MES_HAS_DICH ở mes_batch_create và mes_batch_link_parent.
-- Giữ nguyên: QA tắt yêu cầu bằng quyền approve_qa · huỷ mẻ BTP thì các mẻ dịch được gỡ ra đứng riêng · mẻ BTP và mẻ dịch đánh số riêng.
-- Ba hàm dưới đây chép nguyên văn từ 20261129 / 20261130 / 20261130b, chỉ đổi đúng các chỗ ghi "30/11 c". Chạy lại được.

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
    'stage', v_stage, 'step', v_step, 'no_norm', b.no_norm);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_batch_create(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE
  v_wh     text := p->>'warehouse_id';
  v_mat    text := p->>'material_id';
  v_cycle  text := upper(btrim(coalesce(p->>'cycle', '')));
  v_no     integer := nullif(p->>'batch_no', '')::integer;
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
  IF v_no IS NULL THEN v_no := mes_next_batch_no(v_wh, v_cycle, v_tanks[1], v_part); END IF;
  -- 29/11 user chọn: mẻ nhiều bồn ⇒ mã bồn trộn ĐẦU TIÊN; 30/11: mẻ dịch có số mẻ riêng, mã lô thêm "-D"
  v_code := mes_batch_code(v_wh, v_cycle, v_no, v_tanks[1]) || CASE WHEN v_part = 'DICH' THEN '-D' ELSE '' END;
  SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = v_wh AND batch_code = v_code;
  IF v_dup = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:CODE_USED|Mã lô % đã dùng cho một mẻ đã huỷ — chọn số mẻ khác', v_code; END IF;
  INSERT INTO production_batch (id, warehouse_id, batch_code, material_id, prod_date, machine_code, shift, cycle, batch_no, tank_id, planned_qty, note,
                                status, qa_status, opened_by, opened_by_name, no_norm, part, parent_batch_id, route_id, route_name, route_graph,
                                liters_per_kg, hold_hours, dich_required, created_at, updated_at)
  VALUES (v_id, v_wh, v_code, v_mat, (p->>'prod_date')::date, nullif(p->>'machine_code', ''), nullif(p->>'shift', ''), v_cycle, v_no, v_tanks[1],
          v_plan, nullif(p->>'note', ''), 'OPEN', 'HOLD', p->>'actor_id', p->>'actor_name', v_nn, v_part, v_parent, v_route, v_rname, v_graph,
          v_ratio, v_hold, v_req, now(), now());
  INSERT INTO production_batch_tank (batch_id, tank_id, sort_order, created_at, updated_at)
  SELECT v_id, x.t, x.o::int, now(), now() FROM unnest(v_tanks) WITH ORDINALITY x(t, o);
  -- bàn làm việc: chép ĐỊNH MỨC (công thức chọn hoặc mặc định) — lỗi ⇒ không tạo mẻ
  v_ap := mes_batch_apply_recipe(jsonb_build_object('batch_id', v_id, 'recipe_id', nullif(p->>'recipe_id', ''), 'actor_name', p->>'actor_name'));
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
      'prod_date', p->>'prod_date', 'machine_code', p->>'machine_code', 'shift', p->>'shift', 'cycle', v_cycle,
      'part', 'DICH', 'parent_batch_id', v_id, 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  END IF;
  RETURN (SELECT to_jsonb(b) - 'route_graph' FROM production_batch b WHERE b.id = v_id)
    || jsonb_build_object('requirement_count', coalesce((v_ap->>'count')::int, 0), 'dich_id', v_child->>'id', 'dich_code', v_child->>'batch_code');
END $function$;

CREATE OR REPLACE FUNCTION public.mes_batch_link_parent(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE
  v_id     text := p->>'batch_id';
  v_parent text := nullif(p->>'parent_batch_id', '');
  b  production_batch; pb production_batch;
  v_btp text; v_code text; v_other text;
BEGIN
  IF v_parent IS NOT NULL THEN
    SELECT * INTO pb FROM production_batch WHERE id = v_parent FOR UPDATE;
    IF NOT FOUND OR pb.part <> 'BASE' THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ BTP để gắn mẻ dịch'; END IF;
  END IF;
  SELECT * INTO b FROM production_batch WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.part <> 'DICH' THEN RAISE EXCEPTION 'MESERR:KIND|Mẻ % không phải mẻ dịch — chỉ mẻ dịch mới gắn vào mẻ BTP', b.batch_code; END IF;
  IF b.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:BATCH_CANCELLED|Mẻ % đã huỷ', b.batch_code; END IF;

  IF v_parent IS NULL THEN
    UPDATE production_batch SET parent_batch_id = NULL, updated_at = now() WHERE id = b.id;
    RETURN jsonb_build_object('id', b.id, 'parent_batch_id', NULL, 'parent_code', NULL);
  END IF;

  IF b.parent_batch_id = pb.id THEN RETURN jsonb_build_object('id', b.id, 'parent_batch_id', pb.id, 'parent_code', pb.batch_code); END IF;
  IF pb.status = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:BATCH_CANCELLED|Mẻ BTP % đã huỷ — không gắn mẻ dịch vào được', pb.batch_code; END IF;
  IF pb.warehouse_id <> b.warehouse_id THEN RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Mẻ BTP % thuộc kho khác', pb.batch_code; END IF;
  SELECT m.dich_parent_id, m.material_code INTO v_btp, v_code FROM "Material" m WHERE m.id = b.material_id;
  IF v_btp IS NULL OR pb.material_id <> v_btp THEN RAISE EXCEPTION 'MESERR:DICH|Mã dịch % không thuộc mã BTP của mẻ %', v_code, pb.batch_code; END IF;
  -- 30/11 c: một mẻ BTP gắn được nhiều mẻ dịch
  -- mẻ dịch đi theo nhánh Dịch của MỘT quy trình: hai mẻ phải cùng quy trình thì hai nhánh mới gặp nhau ở bồn hoà chung
  IF pb.route_id IS DISTINCT FROM b.route_id THEN
    RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Mẻ dịch % theo quy trình "%", mẻ BTP % theo quy trình "%" — khác quy trình nên không gắn được. Huỷ mẻ dịch rồi mở lại từ trang mẻ BTP',
      b.batch_code, coalesce(b.route_name, 'không có'), pb.batch_code, coalesce(pb.route_name, 'không có');
  END IF;
  IF pb.route_graph IS NOT NULL AND NOT mes_route_has_dich(pb.route_graph) THEN
    RAISE EXCEPTION 'MESERR:ROUTE_MISMATCH|Quy trình "%" của mẻ % không có nhánh Dịch', pb.route_name, pb.batch_code;
  END IF;
  UPDATE production_batch SET parent_batch_id = pb.id, updated_at = now() WHERE id = b.id;
  UPDATE production_batch SET updated_at = now() WHERE id = pb.id;   -- trang mẻ BTP đang mở tự nạp lại (realtime)
  RETURN jsonb_build_object('id', b.id, 'parent_batch_id', pb.id, 'parent_code', pb.batch_code);
END $f$;
