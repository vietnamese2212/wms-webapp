-- 2/12/2026 (a) — MES: LÀM MỌI VIỆC TRÊN MẺ + QUAY LẠI MỘT BƯỚC (user chốt 2/12).
-- User: "Thao tác trên mẻ làm được mọi việc — QA, nạp bồn trộn, chuyển bồn đệm, Asep, xác nhận rót, xả, rót xong" · "Khi xác nhận rót xong hoặc
-- xả thì bồn trống — coi như xong" · "chưa tìm được cách dễ dàng quay ngược trở lại … việc tìm thao tác gỡ đang hơi khó".
--   1. HUỶ CHUYỂN BỒN (mes_tank_transfer_undo): gỡ LẦN CHUYỂN CUỐI vào một bồn khi sau nó chưa có thao tác nào; dịch về lại bồn nguồn.
--      Sổ bồn chỉ ghi thêm — ngoại lệ thứ hai sau Huỷ nạp bồn: dòng chuyển bị gỡ chuyển sang sổ tank_fill_void (kind = 'TRANSFER').
--   2. XÁC NHẬN RÓT / RÓT XONG ở mẻ + bồn (mes_tank_draw, mes_tank_finish): người có quyền thao tác bồn khai lượng đã rót (không cần trang
--      Sổ đóng gói); "Rót xong" ghi phần còn lại là xả bỏ ⇒ bồn trống. Cùng luật với cửa Sổ đóng gói: cả hai rút qua mes_tank_take (DRAW).
--      Bồn đang có trang sổ MỞ thì khai ở trang sổ (không rút hai cửa một lúc). Đóng trang sổ cũng nhận cờ finish.
--   3. Tình trạng mẻ thêm 'done' "Xong": QA bồn đạt, phiếu đã đóng VÀ dịch của mẻ ở mọi bồn đã về 0.
--   4. Gỡ kết luận QA bồn (về "Chờ QA") bắt buộc lý do.
-- Xả bỏ KHÔNG có lối gỡ (user chốt: dịch đã đổ thật) — bấm nhầm thì Điều chỉnh mức kèm lý do.

ALTER TABLE public.tank_fill_void ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'FILL';
ALTER TABLE public.tank_fill_void ADD COLUMN IF NOT EXISTS from_tank_id text REFERENCES public.production_tank(id);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tank_fill_void_kind_check') THEN
    ALTER TABLE public.tank_fill_void ADD CONSTRAINT tank_fill_void_kind_check CHECK (kind IN ('FILL', 'TRANSFER'));
  END IF;
END $$;

-- ── 3. tình trạng 'done' ─────────────────────────────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.mes_batch_stage(text, text, timestamptz, timestamptz, boolean, boolean, boolean, boolean, boolean);
CREATE OR REPLACE FUNCTION public.mes_batch_stage(p_status text, p_qa text, p_lead timestamp with time zone, p_qa_ok timestamp with time zone, p_filled boolean, p_consumed boolean, p_gate boolean, p_log_pending boolean, p_no_norm boolean DEFAULT false, p_empty boolean DEFAULT false)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
    WHEN p_status = 'CANCELLED' THEN 'cancelled'
    WHEN p_qa = 'REJECTED' THEN 'rejected'
    WHEN p_filled THEN CASE WHEN p_qa IS DISTINCT FROM 'RELEASED' THEN 'filled'
                            WHEN p_gate AND COALESCE(p_log_pending, false) THEN 'closing'   -- 26/11: QA bồn đạt, phiếu chưa đóng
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
               EXISTS (SELECT 1 FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL), v_gate, v_pending, b.no_norm,
               NOT EXISTS (SELECT 1 FROM tank_lot tl WHERE tl.batch_id = b.id AND tl.status = 'ACTIVE' AND tl.qty_remaining > 0));
  v_has_req := EXISTS (SELECT 1 FROM batch_requirement r WHERE r.batch_id = b.id AND r.removed_at IS NULL);
  -- BƯỚC ĐANG TỚI — bước đầu tiên chưa xong, đúng thứ tự dải bước của trang mẻ (26/11: Mở phiếu trước Cấp NVL, Đóng phiếu sau QA bồn).
  -- Kho không chặn theo bước: hai bước duyệt không giữ chân khi mẻ đã làm; không có bước Đóng phiếu (tình trạng không có 'closing').
  v_step := CASE
    WHEN v_stage IN ('cancelled', 'released', 'done') THEN NULL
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
             CASE WHEN COALESCE(w.mes_flow_gate, false) AND b.qa_status = 'RELEASED' THEN mes_log_pending(b.id) ELSE false END, b.no_norm,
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
                                   CASE WHEN v_gate AND b.qa_status = 'RELEASED' THEN mes_log_pending(b.id) ELSE false END, b.no_norm,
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

-- ── 4. gỡ kết luận QA bồn phải có lý do ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.mes_tank_qa(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE t record; v_st text := p->>'qa_status'; v_note text := nullif(left(btrim(coalesce(p->>'note', '')), 500), ''); v_ids text[]; v_codes text;
BEGIN
  IF v_st NOT IN ('HOLD', 'RELEASED', 'REJECTED') THEN RAISE EXCEPTION 'MESERR:KIND|Kết luận QA không hợp lệ'; END IF;
  IF v_st = 'REJECTED' AND v_note IS NULL THEN RAISE EXCEPTION 'MESERR:REASON|Không đạt phải ghi lý do'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT array_agg(DISTINCT l.batch_id) INTO v_ids FROM tank_lot l WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'MESERR:TANK_EMPTY|Bồn % đang trống — chưa có gì để kết luận', t.code; END IF;
  -- 2/12 QUAY LẠI MỘT BƯỚC: đưa bồn đã có kết luận về "Chờ QA" = gỡ kết luận ⇒ bắt buộc lý do (ghi vào qa_note của mẻ)
  IF v_st = 'HOLD' AND v_note IS NULL AND EXISTS (SELECT 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0 AND qa_status <> 'HOLD') THEN
    RAISE EXCEPTION 'MESERR:REASON|Gỡ kết luận QA của bồn % phải ghi lý do', t.code;
  END IF;
  UPDATE tank_lot SET qa_status = v_st, updated_at = now() WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  UPDATE production_batch SET qa_status = v_st, qa_note = v_note, qa_at = now(), qa_by = p->>'actor_id', qa_by_name = p->>'actor_name', updated_at = now()
   WHERE id = ANY(v_ids);
  SELECT string_agg(batch_code, ', ' ORDER BY batch_code) INTO v_codes FROM production_batch WHERE id = ANY(v_ids);
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  RETURN jsonb_build_object('batches', cardinality(v_ids), 'batch_codes', v_codes, 'qa_status', v_st);
END $function$;

-- ── 2. rót xong: phần còn lại ghi xả bỏ ⇒ bồn trống ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.mes_tank_finish(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE t record; v_left numeric; v_note text := nullif(left(btrim(coalesce(p->>'reason', '')), 400), '');
BEGIN
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT COALESCE(sum(qty_remaining), 0) INTO v_left FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  IF v_left <= 0 THEN RETURN jsonb_build_object('discarded', 0, 'content', 0); END IF;
  PERFORM mes_tank_take(jsonb_build_object('tank_id', t.id, 'qty', v_left, 'kind', 'DISCARD',
            'reason', 'Rót xong — phần còn lại trong bồn' || COALESCE(' · ' || v_note, ''), 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  RETURN jsonb_build_object('discarded', v_left, 'content', 0);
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
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  -- bồn đang có trang Sổ đóng gói MỞ ⇒ lượng rót khai lúc đóng trang sổ (hai cửa cùng trừ một bồn thì chỉ một cửa được mở)
  SELECT machine_code INTO v_run FROM packing_runs WHERE tank_id = t.id AND status = 'OPEN' LIMIT 1;
  IF v_run IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:RUN_OPEN|Bồn % đang có trang Sổ đóng gói mở (máy %) — khai lượng rót khi đóng trang sổ đó', t.code, v_run;
  END IF;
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

CREATE OR REPLACE FUNCTION public.mes_close_run(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  r      record;
  v_qty  numeric := nullif(p->>'tank_qty', '')::numeric;
  v_take jsonb := NULL;
  v_fin  jsonb := NULL;
BEGIN
  SELECT * INTO r FROM packing_runs WHERE id = (p->>'run_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy trang sổ'; END IF;
  IF r.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:RUN_NOT_OPEN|Trang sổ vừa được người khác đóng'; END IF;
  IF v_qty IS NOT NULL AND v_qty > 0 THEN
    IF r.tank_id IS NULL THEN RAISE EXCEPTION 'MESERR:NO_TANK|Trang sổ chưa gắn bồn — không khai lượng rút được'; END IF;
    v_take := mes_tank_take(jsonb_build_object('tank_id', r.tank_id, 'qty', v_qty, 'kind', 'DRAW', 'packing_run_id', r.id,
                'qa_gate', p->>'qa_gate', 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  END IF;
  UPDATE packing_runs SET status = 'CLOSED', end_at = (p->>'end_at')::timestamptz,
         qty_total = (p->>'qty_total')::numeric, pallet_count = (p->>'pallet_count')::integer,
         closed_by = CASE WHEN coalesce(p->>'closed_by', '') ~ '^[0-9a-fA-F-]{36}$' THEN (p->>'closed_by')::uuid END,
         closed_by_name = nullif(p->>'closed_by_name', ''), updated_at = now()
   WHERE id = r.id;
  -- 2/12 RÓT XONG: phần còn lại trong bồn ghi xả bỏ ⇒ bồn về trống (cùng luật với cửa "Rót xong" ở mẻ / bồn — hàm mes_tank_finish)
  IF coalesce((p->>'finish')::boolean, false) AND r.tank_id IS NOT NULL THEN
    v_fin := mes_tank_finish(jsonb_build_object('tank_id', r.tank_id, 'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'));
  END IF;
  RETURN jsonb_build_object('run', (SELECT to_jsonb(x) FROM packing_runs x WHERE x.id = r.id), 'tank', v_take, 'finish', v_fin);
END $function$;

-- ── 1. huỷ lần chuyển cuối vào một bồn ───────────────────────────────────────────────────────────────────────────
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
  UPDATE production_tank SET updated_at = now() WHERE id IN (a.id, b.id);
  SELECT string_agg(batch_code, ', ' ORDER BY batch_code) INTO v_codes FROM production_batch WHERE id = ANY(v_ids);
  RETURN jsonb_build_object('from_code', a.code, 'to_code', b.code, 'qty', v_qty, 'batch_codes', v_codes);
END $function$;
