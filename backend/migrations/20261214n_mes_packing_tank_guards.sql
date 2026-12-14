-- Rà Gemini nhóm 6 (MES · Sổ đóng gói), 14/12:
--  · MES-05: mở dòng sổ đóng gói (packing_logs) vào trang sổ vừa ĐÓNG — đua openLog ↔ closeRun lọt pallet vào trang đã đóng, số chốt trang sai.
--    Chốt ở DB: trigger trước INSERT khoá CHIA SẺ dòng trang sổ và đòi trang còn OPEN. Lệnh đóng trang (UPDATE packing_runs) phải chờ các lượt
--    mở dòng đang chạy xong; sau khi đóng thì không lượt mở nào lọt được ⇒ backend đếm lại sau khi đóng là số đúng.
--  · G6-01: mes_run_redraw (sửa lượng rút của trang đã đóng) TRẢ dịch về bồn đã ngừng sử dụng.
--  · MES-07: mes_consumption_raw phần "Nạp bồn" ghi ĐVT của mã BTP (KG) cạnh số lít của sổ bồn.
-- Thân hai hàm lấy từ bản đang chạy trên staging (pg_get_functiondef, so md5 trước khi sửa) — khác bản cũ đúng các chỗ ghi chú.
BEGIN;

CREATE OR REPLACE FUNCTION public.packing_log_run_must_be_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.run_id IS NULL THEN RETURN NEW; END IF;
  PERFORM 1 FROM packing_runs WHERE id = NEW.run_id AND status = 'OPEN' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MESERR:RUN_NOT_OPEN|Trang sổ vừa đóng / huỷ — chọn trang đang mở' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.packing_log_run_must_be_open() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_packing_log_run_open ON public.packing_logs;
CREATE TRIGGER trg_packing_log_run_open BEFORE INSERT ON public.packing_logs
  FOR EACH ROW EXECUTE FUNCTION public.packing_log_run_must_be_open();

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
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  UPDATE packing_runs SET updated_at = now() WHERE id = r.id;
  RETURN jsonb_build_object('drawn', v_new, 'delta', v_delta, 'warnings', '[]'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION public.mes_consumption_raw(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_wh    text := nullif(p->>'warehouse_id', '');
  v_part  text := coalesce(nullif(p->>'part', ''), 'events');
  v_page_mode boolean := coalesce(p->>'mode', 'page') = 'page';
  v_from  date := nullif(p->>'date_from', '')::date;
  v_to    date := nullif(p->>'date_to', '')::date;
  v_cycle text := nullif(btrim(coalesce(p->>'cycle', '')), '');
  v_period text := nullif(btrim(coalesce(p->>'prod_period', '')), '');
  v_q     text := nullif(btrim(coalesce(p->>'search', '')), '');
  v_event text := nullif(p->>'event', '');
  v_flag  text := nullif(p->>'flag', '');
  v_desc  boolean := coalesce(p->>'sort', 'desc') = 'desc';
  v_size  int := least(greatest(coalesce((p->>'page_size')::int, 100), 1), 2000);
  v_page  int := greatest(coalesce((p->>'page')::int, 1), 1);
  v_t0    timestamptz;
  v_t1    timestamptz;
  v_like  text;
  v_out   jsonb;
BEGIN
  IF v_wh IS NULL THEN RAISE EXCEPTION 'MESERR:WAREHOUSE|Chọn kho chế biến'; END IF;
  IF (v_from IS NULL) <> (v_to IS NULL) THEN RAISE EXCEPTION 'MESERR:DATE_RANGE|Chọn đủ Từ ngày và Đến ngày'; END IF;
  IF v_cycle IS NULL AND v_from IS NULL THEN RAISE EXCEPTION 'MESERR:DATE_RANGE|Chọn khoảng ngày (hoặc một chu kỳ)'; END IF;
  IF v_from IS NOT NULL AND (v_to < v_from OR v_to - v_from > 366) THEN
    RAISE EXCEPTION 'MESERR:DATE_RANGE|Khoảng ngày không hợp lệ — Đến ngày phải sau Từ ngày, tối đa 367 ngày';
  END IF;
  IF v_part NOT IN ('events', 'req', 'fill') THEN RAISE EXCEPTION 'MESERR:KIND|Phần dữ liệu không hợp lệ'; END IF;
  -- ngày theo giờ Việt Nam: [00:00 Từ ngày, 00:00 ngày sau Đến ngày)
  IF v_from IS NOT NULL THEN
    v_t0 := v_from::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
    v_t1 := (v_to + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
  END IF;
  v_like := '%' || like_esc(coalesce(v_q, '')) || '%';

  IF v_part = 'events' THEN
    WITH ev AS MATERIALIZED (
      SELECT c.id, 'ISSUE'::text AS ev, c.created_at AS at
        FROM batch_consumption c JOIN production_batch b ON b.id = c.batch_id
       WHERE b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND (v_t0 IS NULL OR (c.created_at >= v_t0 AND c.created_at < v_t1))
         AND (v_event IS NULL OR v_event = 'ISSUE')
      UNION ALL
      SELECT c.id, 'REVERSAL'::text, c.reversed_at
        FROM batch_consumption c JOIN production_batch b ON b.id = c.batch_id
       WHERE c.reversed_at IS NOT NULL AND b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND (v_t0 IS NULL OR (c.reversed_at >= v_t0 AND c.reversed_at < v_t1))
         AND (v_event IS NULL OR v_event = 'REVERSAL')
    ), f AS MATERIALIZED (
      SELECT ev.id, ev.ev, ev.at, c.qty, c.batch_id, c.material_id, m.base_unit AS unit,
             COALESCE(c.rotation_violation, false) AS rot, c.expiry_approval_id IS NOT NULL AS xp
        FROM ev
        JOIN batch_consumption c ON c.id = ev.id
        JOIN production_batch b ON b.id = c.batch_id
        JOIN "Material" m ON m.id = c.material_id
       WHERE (v_q IS NULL OR b.batch_code ILIKE v_like OR m.material_code ILIKE v_like OR m.short_name ILIKE v_like
              OR c.pallet_code ILIKE v_like OR c.batch_lot ILIKE v_like)
         AND (v_flag IS NULL
              OR (v_flag = 'rotation' AND COALESCE(c.rotation_violation, false))
              OR (v_flag = 'expiry'   AND c.expiry_approval_id IS NOT NULL)
              OR (v_flag = 'reversed' AND c.reversed_at IS NOT NULL))
    ), pg AS (
      SELECT f.* FROM f
       ORDER BY CASE WHEN v_desc THEN f.at END DESC, CASE WHEN NOT v_desc THEN f.at END ASC, f.id, f.ev
       LIMIT v_size OFFSET (v_page - 1) * v_size
    )
    SELECT jsonb_build_object(
      'rows', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'line_id', c.id, 'event', pg.ev, 'at', pg.at, 'qty', c.qty,
            'signed_qty', CASE WHEN pg.ev = 'REVERSAL' THEN -c.qty ELSE c.qty END,
            'by_name', CASE WHEN pg.ev = 'REVERSAL' THEN c.reversed_by_name ELSE c.created_by_name END,
            'by_code', CASE WHEN pg.ev = 'REVERSAL' THEN er.employee_code ELSE ei.employee_code END,
            'wh_code', w.code, 'wh_name', w.name, 'factory_code', pw.code, 'factory_name', pw.name,
            'sap_plant', COALESCE(w.sap_plant, pw.sap_plant),
            'sap_sloc', NULLIF(array_to_string(CASE WHEN cardinality(w.sap_storage_locations) > 0 THEN w.sap_storage_locations
                                                     ELSE pw.sap_storage_locations END, ','), ''),
            'nmsx', COALESCE(w.nmsx_code, pw.nmsx_code),
            'batch_id', b.id, 'batch_code', b.batch_code, 'cycle', b.cycle, 'prod_period', b.prod_period, 'batch_no', b.batch_no, 'shift', b.shift,
            'prod_date', b.prod_date, 'batch_status', b.status, 'batch_qa', b.qa_status, 'tank_code', tk.code, 'machine_code', b.machine_code,
            'btp_code', bm.material_code, 'btp_name', bm.short_name, 'btp_unit', bm.base_unit)
          || jsonb_build_object(
            'mat_code', m.material_code, 'mat_name', m.short_name, 'mat_desc', m.material_description, 'mat_category', m.category,
            'unit', m.base_unit, 'entry_unit', m.entry_unit, 'units_per_carton', m.units_per_carton,
            'source', c.source, 'pallet_code', c.pallet_code, 'batch_lot', c.batch_lot, 'production_date', c.production_date,
            'expiry_date', COALESCE(ie.expiry_date, ie.expiry_calc, xa.expiry_date),
            -- import_date là timestamp không múi giờ, ghi theo mốc UTC ⇒ đổi về NGÀY Việt Nam
            'import_date', ((ie.import_date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
            'ncc_code', n.code, 'ncc_name', n.name, 'manufacturer', mf.name,
            'rotation_violation', COALESCE(c.rotation_violation, false), 'rotation_principle', c.rotation_principle,
            'rotation_best_date', c.rotation_best_date, 'rotation_reason', c.rotation_override_reason,
            'exp_approved', c.expiry_approval_id IS NOT NULL, 'exp_by', xa.decided_by_name, 'exp_at', xa.decided_at, 'exp_note', xa.note,
            'issued_at', c.created_at, 'issued_by', c.created_by_name,
            'reversed_at', c.reversed_at, 'reversed_by', c.reversed_by_name, 'reverse_reason', c.reverse_reason)
          ORDER BY CASE WHEN v_desc THEN pg.at END DESC, CASE WHEN NOT v_desc THEN pg.at END ASC, pg.id, pg.ev)
          FROM pg
          JOIN batch_consumption c ON c.id = pg.id
          JOIN production_batch b ON b.id = c.batch_id
          JOIN "Material" m ON m.id = c.material_id
          JOIN "Material" bm ON bm.id = b.material_id
          JOIN "Warehouse" w ON w.id = b.warehouse_id
          LEFT JOIN "Warehouse" pw ON pw.id = w.parent_warehouse_id
          LEFT JOIN production_tank tk ON tk.id = b.tank_id
          LEFT JOIN "InventoryEntry" ie ON ie.id = c.entry_id
          LEFT JOIN "TransportCompany" n ON n.id = c.ncc_id               -- NCC dùng chung bảng ĐVVT / NCC (mã = mã NCC của SAP)
          LEFT JOIN "Manufacturer" mf ON mf.id = COALESCE(ie.manufacturer_id, m.manufacturer_id)
          LEFT JOIN mes_expiry_approval xa ON xa.id = c.expiry_approval_id
          LEFT JOIN "Employee" ei ON ei.id = c.created_by
          LEFT JOIN "Employee" er ON er.id = c.reversed_by), '[]'::jsonb),
      'total', CASE WHEN v_page_mode THEN (SELECT count(*) FROM f) END,
      'summary', CASE WHEN v_page_mode THEN (
        SELECT jsonb_build_object(
          'events', count(*), 'issues', count(*) FILTER (WHERE f.ev = 'ISSUE'), 'reversals', count(*) FILTER (WHERE f.ev = 'REVERSAL'),
          'batches', count(DISTINCT f.batch_id), 'materials', count(DISTINCT f.material_id),
          'rotation', count(*) FILTER (WHERE f.ev = 'ISSUE' AND f.rot), 'expiry', count(*) FILTER (WHERE f.ev = 'ISSUE' AND f.xp),
          'by_unit', (SELECT COALESCE(jsonb_agg(jsonb_build_object('unit', u.unit, 'issued', u.iss, 'reversed', u.rev, 'net', u.iss - u.rev) ORDER BY u.unit), '[]'::jsonb)
                        FROM (SELECT COALESCE(f2.unit, '') AS unit,
                                     COALESCE(sum(f2.qty) FILTER (WHERE f2.ev = 'ISSUE'), 0) AS iss,
                                     COALESCE(sum(f2.qty) FILTER (WHERE f2.ev = 'REVERSAL'), 0) AS rev
                                FROM f f2 GROUP BY COALESCE(f2.unit, '')) u))
          FROM f) END)
    INTO v_out;

  ELSIF v_part = 'req' THEN
    WITH bs AS MATERIALIZED (
      SELECT b.id FROM production_batch b
       WHERE b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period))) AND (v_from IS NULL OR b.prod_date BETWEEN v_from AND v_to)
      UNION
      SELECT c.batch_id FROM batch_consumption c JOIN production_batch b ON b.id = c.batch_id
       WHERE v_t0 IS NOT NULL AND b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND c.created_at >= v_t0 AND c.created_at < v_t1
      UNION
      SELECT c.batch_id FROM batch_consumption c JOIN production_batch b ON b.id = c.batch_id
       WHERE v_t0 IS NOT NULL AND b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND c.reversed_at >= v_t0 AND c.reversed_at < v_t1
    ), rq AS (
      -- 21/11: cả dòng ĐÃ BỎ khỏi phiếu (định mức gốc của nó vẫn tính khi so với định mức) — req chỉ cộng dòng còn hiệu lực
      SELECT r.batch_id, r.material_id, sum(r.qty_required) FILTER (WHERE r.removed_at IS NULL) AS req, sum(r.qty_standard) AS std,
             bool_and(r.removed_at IS NOT NULL) AS rm, max(r.change_reason) AS why, max(r.tol_pct) AS tol, min(r.sort_order) AS so
        FROM batch_requirement r JOIN bs ON bs.id = r.batch_id
       GROUP BY r.batch_id, r.material_id
    ), cs AS (
      SELECT c.batch_id, c.material_id,
             COALESCE(sum(c.qty) FILTER (WHERE c.reversed_at IS NULL), 0) AS iss, count(*) FILTER (WHERE c.reversed_at IS NULL) AS n,
             count(*) FILTER (WHERE c.reversed_at IS NOT NULL) AS n_rev, COALESCE(sum(c.qty) FILTER (WHERE c.reversed_at IS NOT NULL), 0) AS rev_qty,
             count(*) FILTER (WHERE c.reversed_at IS NULL AND COALESCE(c.rotation_violation, false)) AS n_rot,
             min(c.created_at) FILTER (WHERE c.reversed_at IS NULL) AS first_at, max(c.created_at) FILTER (WHERE c.reversed_at IS NULL) AS last_at
        FROM batch_consumption c JOIN bs ON bs.id = c.batch_id GROUP BY c.batch_id, c.material_id
    ), j AS (
      SELECT COALESCE(rq.batch_id, cs.batch_id) AS batch_id, COALESCE(rq.material_id, cs.material_id) AS material_id,
             rq.req, rq.std, COALESCE(rq.rm, false) AS rm, rq.why, rq.tol, rq.so, COALESCE(cs.iss, 0) AS iss, COALESCE(cs.n, 0) AS n, COALESCE(cs.n_rev, 0) AS n_rev,
             COALESCE(cs.rev_qty, 0) AS rev_qty, COALESCE(cs.n_rot, 0) AS n_rot, cs.first_at, cs.last_at
        FROM rq FULL JOIN cs ON cs.batch_id = rq.batch_id AND cs.material_id = rq.material_id
    ), k AS (
      SELECT j.*, b.prod_date, b.batch_no, b.batch_code, m.material_code
        FROM j JOIN production_batch b ON b.id = j.batch_id JOIN "Material" m ON m.id = j.material_id
       ORDER BY b.prod_date, b.batch_no NULLS LAST, b.batch_code, j.so NULLS LAST, m.material_code
       LIMIT v_size OFFSET (v_page - 1) * v_size
    )
    SELECT jsonb_build_object('rows', COALESCE(jsonb_agg(
             jsonb_build_object(
               'batch_id', b.id, 'batch_code', b.batch_code, 'cycle', b.cycle, 'prod_period', b.prod_period, 'batch_no', b.batch_no, 'shift', b.shift, 'prod_date', b.prod_date,
               'batch_status', b.status, 'batch_qa', b.qa_status, 'tank_code', tk.code,
               'btp_code', bm.material_code, 'btp_name', bm.short_name, 'planned_qty', b.planned_qty, 'btp_unit', bm.base_unit,
               'wh_code', w.code, 'sap_plant', COALESCE(w.sap_plant, pw.sap_plant),
               'sap_sloc', NULLIF(array_to_string(CASE WHEN cardinality(w.sap_storage_locations) > 0 THEN w.sap_storage_locations
                                                        ELSE pw.sap_storage_locations END, ','), ''))
             || jsonb_build_object(
               'mat_code', m.material_code, 'mat_name', m.short_name, 'mat_desc', m.material_description, 'unit', m.base_unit,
               'in_sheet', k.req IS NOT NULL, 'removed', k.rm, 'change_reason', k.why, 'req', k.req, 'std', k.std, 'tol_pct', k.tol, 'iss', k.iss,
               'diff', CASE WHEN k.req IS NULL THEN NULL ELSE k.iss - k.req END,
               'diff_std', CASE WHEN k.std IS NULL THEN NULL ELSE k.iss - k.std END,
               'lines', k.n, 'reversed_lines', k.n_rev, 'reversed_qty', k.rev_qty, 'rotation_lines', k.n_rot,
               'first_at', k.first_at, 'last_at', k.last_at)
             ORDER BY k.prod_date, k.batch_no NULLS LAST, k.batch_code, k.so NULLS LAST, k.material_code), '[]'::jsonb))
      INTO v_out
      FROM k
      JOIN production_batch b ON b.id = k.batch_id
      JOIN "Material" m ON m.id = k.material_id
      JOIN "Material" bm ON bm.id = b.material_id
      JOIN "Warehouse" w ON w.id = b.warehouse_id
      LEFT JOIN "Warehouse" pw ON pw.id = w.parent_warehouse_id
      LEFT JOIN production_tank tk ON tk.id = b.tank_id;

  ELSE   -- 'fill'
    WITH fm AS (
      SELECT mv.id, mv.created_at FROM tank_movement mv JOIN production_batch b ON b.id = mv.batch_id
       WHERE mv.kind = 'FILL' AND b.warehouse_id = v_wh AND (v_cycle IS NULL OR (b.cycle = v_cycle AND (v_period IS NULL OR b.prod_period = v_period)))
         AND (v_t0 IS NULL OR (mv.created_at >= v_t0 AND mv.created_at < v_t1))
       ORDER BY mv.created_at, mv.id
       LIMIT v_size OFFSET (v_page - 1) * v_size
    )
    SELECT jsonb_build_object('rows', COALESCE(jsonb_agg(jsonb_build_object(
             'move_id', mv.id, 'at', mv.created_at, 'qty', mv.qty, 'by_name', mv.created_by_name, 'warning', mv.warning,
             'tank_code', tk.code, 'batch_id', b.id, 'batch_code', b.batch_code, 'cycle', b.cycle, 'prod_period', b.prod_period, 'batch_no', b.batch_no, 'shift', b.shift,
             'prod_date', b.prod_date, 'batch_status', b.status, 'batch_qa', b.qa_status,
             'btp_code', bm.material_code, 'btp_name', bm.short_name, 'btp_desc', bm.material_description,
             -- MES-07 (14/12): SL nạp là số của SỔ BỒN (đơn vị bồn, lít) — ĐVT đi theo bồn; kế hoạch mẻ giữ ĐVT của mã BTP ở cột riêng
             'unit', COALESCE(tk.unit, 'L'), 'btp_unit', bm.base_unit,
             'planned_qty', b.planned_qty, 'wh_code', w.code, 'sap_plant', COALESCE(w.sap_plant, pw.sap_plant),
             'sap_sloc', NULLIF(array_to_string(CASE WHEN cardinality(w.sap_storage_locations) > 0 THEN w.sap_storage_locations
                                                      ELSE pw.sap_storage_locations END, ','), ''))
             ORDER BY fm.created_at, fm.id), '[]'::jsonb))
      INTO v_out
      FROM fm
      JOIN tank_movement mv ON mv.id = fm.id
      JOIN production_batch b ON b.id = mv.batch_id
      JOIN "Material" bm ON bm.id = b.material_id
      JOIN "Warehouse" w ON w.id = b.warehouse_id
      LEFT JOIN "Warehouse" pw ON pw.id = w.parent_warehouse_id
      LEFT JOIN production_tank tk ON tk.id = mv.tank_id;
  END IF;
  RETURN v_out;
END $function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
