-- 27/12/2026 (c) — MES: chế độ định mức thứ ba "QA nhập số lượng" + bảo mật phiếu mẻ đã đóng.
--
-- User chốt 27/12:
--   1. Cài đặt MES → Định mức có thêm lựa chọn ở giữa: công thức cho DANH SÁCH MÃ, QA lập mẻ và NHẬP TAY số lượng từng mã.
--      Số QA nhập là số PHẢI CẤP: cấp vượt bị chặn ngay lúc cấp, cấp thiếu thì chưa nạp bồn được (mọi kho).
--   2. Phiếu mẻ đóng rồi ⇒ chỉ người có quyền "Xem phiếu mẻ đã đóng" (production.view_closed) thấy mã + số lượng; quá số giờ khai ở
--      Cài đặt MES (mặc định 12) thì người không có quyền không mở được phiếu nữa. Luật "ai thấy gì" ở backend/src/utils/batchSecrecy.ts;
--      DB chỉ giữ MỐC ĐÓNG (production_batch.closed_at) và lọc danh sách mẻ.
--
-- Sửa thân hàm từ bản đang chạy (đối chiếu md5 DB tại máy = staging ngày 27/12).
BEGIN;

-- ── 1. Cột ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Chế độ của KHO: FULL = công thức có số lượng (như cũ) · QA_QTY = công thức cho danh sách mã, QA nhập số khi lập mẻ · LIST = chỉ danh sách mã
ALTER TABLE public."Warehouse" ADD COLUMN IF NOT EXISTS mes_norm_mode text NOT NULL DEFAULT 'FULL';
ALTER TABLE public."Warehouse" DROP CONSTRAINT IF EXISTS warehouse_mes_norm_mode_ck;
ALTER TABLE public."Warehouse" ADD CONSTRAINT warehouse_mes_norm_mode_ck CHECK (mes_norm_mode IN ('FULL', 'QA_QTY', 'LIST'));
DO $$
BEGIN
  -- mes_no_norm (27/11) thành cột DẪN XUẤT: một nguồn là mes_norm_mode, bản code cũ vẫn đọc được
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Warehouse' AND column_name = 'mes_no_norm' AND is_generated = 'NEVER') THEN
    UPDATE public."Warehouse" SET mes_norm_mode = 'LIST' WHERE mes_no_norm;
    ALTER TABLE public."Warehouse" DROP COLUMN mes_no_norm;
    ALTER TABLE public."Warehouse" ADD COLUMN mes_no_norm boolean NOT NULL GENERATED ALWAYS AS (mes_norm_mode = 'LIST') STORED;
  END IF;
END $$;
ALTER TABLE public."Warehouse" ADD COLUMN IF NOT EXISTS mes_closed_hide_hours integer NOT NULL DEFAULT 12;
ALTER TABLE public."Warehouse" DROP CONSTRAINT IF EXISTS warehouse_mes_closed_hide_hours_ck;
ALTER TABLE public."Warehouse" ADD CONSTRAINT warehouse_mes_closed_hide_hours_ck CHECK (mes_closed_hide_hours BETWEEN 0 AND 8760);
COMMENT ON COLUMN public."Warehouse".mes_norm_mode IS 'Định mức của kho chế biến: FULL công thức có số · QA_QTY công thức cho mã, QA nhập số khi lập mẻ (số phải cấp) · LIST chỉ danh sách mã';
COMMENT ON COLUMN public."Warehouse".mes_no_norm IS 'Dẫn xuất từ mes_norm_mode = LIST — không ghi trực tiếp';
COMMENT ON COLUMN public."Warehouse".mes_closed_hide_hours IS 'Phiếu mẻ đóng quá số giờ này thì người không có quyền production.view_closed không mở được nữa (0 = ngay khi đóng)';

-- mẻ nhớ chế độ lúc lập (đổi công tắc về sau không đổi mẻ đã lập)
ALTER TABLE public.production_batch ADD COLUMN IF NOT EXISTS qa_qty boolean NOT NULL DEFAULT false;
ALTER TABLE public.production_batch DROP CONSTRAINT IF EXISTS production_batch_norm_mode_ck;
ALTER TABLE public.production_batch ADD CONSTRAINT production_batch_norm_mode_ck CHECK (NOT (no_norm AND qa_qty));
COMMENT ON COLUMN public.production_batch.qa_qty IS 'Mẻ lập ở chế độ QA nhập số lượng: qty_required là số phải cấp — không vượt, không thiếu';
COMMENT ON COLUMN public.production_batch.closed_at IS 'Lúc phiếu mẻ ĐÓNG (hủy · QA bồn đạt / loại + đóng đủ phiếu theo dõi · dịch đã hết). Do trigger giữ (mes_batch_close_sync) — không ghi tay';


-- ── 2. Số lượng trên phiếu theo chế độ của mẻ ─────────────────────────────────────────────────────────────────────────────────
-- QA_QTY: số chuẩn = số QA nhập (không có định mức nào khác để so), không có mức lệch cho phép.

CREATE OR REPLACE FUNCTION public.mes_req_qty_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_nn boolean; v_qq boolean;
BEGIN
  SELECT no_norm, qa_qty INTO v_nn, v_qq FROM production_batch WHERE id = NEW.batch_id;
  IF coalesce(v_nn, false) THEN
    NEW.qty_required := NULL; NEW.qty_standard := NULL; NEW.tol_pct := NULL;
  ELSIF NEW.qty_required IS NULL THEN
    RAISE EXCEPTION 'MESERR:QTY|Mỗi nguyên liệu của mẻ phải có số lượng';
  ELSIF coalesce(v_qq, false) THEN
    IF NEW.qty_required <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Mỗi nguyên liệu phải có số lượng lớn hơn 0'; END IF;
    NEW.qty_standard := NEW.qty_required; NEW.tol_pct := NULL;
  END IF;
  RETURN NEW;
END $function$;

-- Mã lạ: chặn ở cả hai chế độ do QA lập (LIST · QA_QTY)

CREATE OR REPLACE FUNCTION public.mes_no_norm_code_check(p_batch_id text, p_material_id text)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE v_nn boolean; v_bcode text; v_code text;
BEGIN
  SELECT no_norm OR qa_qty, batch_code INTO v_nn, v_bcode FROM production_batch WHERE id = p_batch_id;
  IF NOT coalesce(v_nn, false) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = p_batch_id AND material_id = p_material_id AND removed_at IS NULL) THEN RETURN; END IF;
  SELECT material_code INTO v_code FROM "Material" WHERE id = p_material_id;
  RAISE EXCEPTION 'MESERR:NOT_ON_LIST|Mã % không có trong danh sách NVL của mẻ % — sai mã? Phiếu chế biến có mã này thì QA thêm vào danh sách rồi quét lại',
    coalesce(v_code, '?'), v_bcode;
END $function$;

-- CẤP VƯỢT ở mẻ QA nhập số: chặn trong chính giao dịch trừ tồn. Khoá dòng phiếu ⇒ hai người cấp cùng một mã cùng lúc cũng không vượt.
-- Gọi SAU khi đã khoá dòng tồn (cả hai cửa cấp cùng thứ tự: tồn → dòng phiếu).
CREATE OR REPLACE FUNCTION public.mes_qa_qty_over_check(p_batch_id text, p_material_id text, p_qty numeric, p_lock boolean DEFAULT true)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_req numeric; v_iss numeric; v_code text; v_unit text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM production_batch WHERE id = p_batch_id AND qa_qty) THEN RETURN; END IF;
  IF p_lock THEN PERFORM 1 FROM batch_requirement WHERE batch_id = p_batch_id AND material_id = p_material_id FOR UPDATE; END IF;
  SELECT qty_required INTO v_req FROM batch_requirement WHERE batch_id = p_batch_id AND material_id = p_material_id AND removed_at IS NULL;
  IF NOT FOUND THEN PERFORM mes_no_norm_code_check(p_batch_id, p_material_id); RETURN; END IF;
  -- câu riêng sau khoá ⇒ thấy cả lần cấp vừa xong của người khác
  SELECT coalesce(sum(qty), 0) INTO v_iss FROM batch_consumption WHERE batch_id = p_batch_id AND material_id = p_material_id AND reversed_at IS NULL;
  IF v_iss + p_qty > v_req + 0.0005 THEN
    SELECT material_code, base_unit INTO v_code, v_unit FROM "Material" WHERE id = p_material_id;
    RAISE EXCEPTION 'MESERR:OVER|Mã % cần % %, đã cấp % — %', v_code, trim_scale(v_req), coalesce(v_unit, ''), trim_scale(v_iss),
      CASE WHEN v_req - v_iss > 0.0005 THEN 'chỉ cấp thêm được ' || trim_scale(v_req - v_iss) ELSE 'đã đủ, không cấp thêm' END;
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.mes_consume_scan(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_wh   text := mes_open_batch_wh(p->>'batch_id');
  v_qty  numeric := (p->>'qty')::numeric;
  v_rot  jsonb := COALESCE(p->'rotation', '{}'::jsonb);
  e      record;
  v_appr mes_expiry_approval;
  v_new  numeric;
  v_id   text := gen_random_uuid()::text;
BEGIN
  PERFORM mes_consume_flow_gate(p->>'batch_id');   -- 25/11 N1: luật luồng chặt kiểm TRONG giao dịch, sau khoá mẻ (FOR SHARE)
  IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Số lượng rút phải lớn hơn 0'; END IF;
  SELECT * INTO e FROM "InventoryEntry" WHERE id = p->>'entry_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy dòng tồn'; END IF;
  PERFORM mes_no_norm_code_check(p->>'batch_id', e.material_id);   -- 27/11 KHÔNG ĐỊNH MỨC: mã lạ (không có trong danh sách của mẻ) ⇒ chặn
  IF e.warehouse_id IS DISTINCT FROM v_wh THEN
    RAISE EXCEPTION 'MESERR:WRONG_WAREHOUSE|Tem % không nằm trong kho của mẻ — chuyển hàng sang kho chế biến trước', e.pallet_code;
  END IF;
  IF e.status NOT IN ('IN_STOCK', 'PARTIAL') THEN
    RAISE EXCEPTION 'MESERR:NOT_IN_STOCK|Tem % không còn là hàng trong kho (trạng thái %) — không rút vào mẻ được', e.pallet_code, e.status;
  END IF;
  IF qa_is_hold(e.qa_status_id) THEN
    RAISE EXCEPTION 'MESERR:QA_HOLD|Tem % đang bị QA giữ — không rút vào mẻ được', e.pallet_code;
  END IF;
  IF e.expiry_calc IS NOT NULL AND e.expiry_calc < mes_vn_today() THEN
    SELECT * INTO v_appr FROM mes_expiry_approval WHERE batch_id = p->>'batch_id' AND subject_key = 'E:' || e.id;
    IF v_appr.status IS NULL OR v_appr.status = 'PENDING' THEN
      RAISE EXCEPTION 'MESERR:EXPIRED|Tem % đã hết hạn (HSD %) — chỉ cấp vào mẻ khi QA duyệt', e.pallet_code, to_char(e.expiry_calc, 'DD-MM-YYYY');
    ELSIF v_appr.status = 'REJECTED' THEN
      RAISE EXCEPTION 'MESERR:EXPIRED_REJECTED|QA đã từ chối dùng tem % (hết hạn %) cho mẻ này', e.pallet_code, to_char(e.expiry_calc, 'DD-MM-YYYY');
    END IF;
  END IF;
  IF COALESCE(e.cartons_remaining, e.cartons_imported, 0) - COALESCE(e.cartons_reserved, 0) < v_qty THEN
    RAISE EXCEPTION 'MESERR:SHORT|Tem % chỉ còn % có thể rút', e.pallet_code,
      COALESCE(e.cartons_remaining, e.cartons_imported, 0) - COALESCE(e.cartons_reserved, 0);
  END IF;
  PERFORM mes_qa_qty_over_check(p->>'batch_id', e.material_id, v_qty);   -- 27/12: mẻ QA nhập số ⇒ không cấp vượt
  v_new := COALESCE(e.cartons_remaining, e.cartons_imported, 0) - v_qty;
  UPDATE "InventoryEntry" SET cartons_remaining = v_new, status = inventory_entry_status(e.status, v_new, COALESCE(e.cartons_imported, 0), e.cartons_reserved),
         updated_at = now() WHERE id = e.id;
  INSERT INTO batch_consumption (id, batch_id, entry_id, pallet_code, material_id, production_date, batch_lot, ncc_id,
         qty, source, created_by, created_by_name, created_at, updated_at,
         rotation_violation, rotation_principle, rotation_best_date, rotation_override_reason, expiry_approval_id)
  VALUES (v_id, p->>'batch_id', e.id, e.pallet_code, e.material_id, e.production_date::date, e.batch, e.ncc_id,
         v_qty, 'SCAN', p->>'actor_id', p->>'actor_name', clock_timestamp(), now(),
         CASE WHEN v_rot ? 'violation' THEN (v_rot->>'violation')::boolean END,
         NULLIF(v_rot->>'principle', ''), NULLIF(v_rot->>'best_date', ''), NULLIF(v_rot->>'override_reason', ''), v_appr.id);
  RETURN jsonb_build_object('rows', jsonb_build_array(jsonb_build_object('id', v_id, 'entry_id', e.id, 'pallet_code', e.pallet_code,
    'qty', v_qty, 'remaining', v_new, 'rotation_violation', (v_rot->>'violation')::boolean, 'expiry_approval_id', v_appr.id)));
END $function$;

CREATE OR REPLACE FUNCTION public.mes_consume_lot(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_wh    text := mes_open_batch_wh(p->>'batch_id');
  v_qty   numeric := (p->>'qty')::numeric;
  v_date  date := nullif(p->>'production_date', '')::date;
  v_lot   text := nullif(btrim(coalesce(p->>'batch_lot', '')), '');
  v_rot   jsonb := COALESCE(p->'rotation', '{}'::jsonb);
  v_appr  mes_expiry_approval;
  v_exp   date;
  v_left  numeric;
  v_avail numeric := 0;
  v_take  numeric;
  v_new   numeric;
  v_id    text;
  v_rows  jsonb := '[]'::jsonb;
  v_code  text;
  v_tem   numeric;
  e       record;
BEGIN
  PERFORM mes_consume_flow_gate(p->>'batch_id');   -- 25/11 N1: luật luồng chặt kiểm TRONG giao dịch, sau khoá mẻ (FOR SHARE)
  IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Số lượng rút phải lớn hơn 0'; END IF;
  v_left := v_qty;
  PERFORM mes_no_norm_code_check(p->>'batch_id', p->>'material_id');   -- 27/11 KHÔNG ĐỊNH MỨC: mã lạ ⇒ chặn
  PERFORM mes_qa_qty_over_check(p->>'batch_id', p->>'material_id', v_qty, false);   -- 27/12: mẻ QA nhập số ⇒ không cấp vượt
  SELECT upper(material_code) INTO v_code FROM "Material" WHERE id = p->>'material_id';
  -- HẾT HẠN: lô (hàng không tem cấp được) có dòng quá HSD ⇒ phải có QA duyệt lô này cho mẻ này
  SELECT min(expiry_calc) INTO v_exp FROM "InventoryEntry"
   WHERE warehouse_id = v_wh AND material_id = p->>'material_id' AND status IN ('IN_STOCK', 'PARTIAL')
     AND (production_date::date IS NOT DISTINCT FROM v_date)
     AND nullif(btrim(coalesce(batch, '')), '') IS NOT DISTINCT FROM v_lot
     AND NOT qa_is_hold(qa_status_id)
     AND COALESCE(cartons_remaining, cartons_imported, 0) - COALESCE(cartons_reserved, 0) > 0
     AND upper(pallet_code) = v_code;
  IF v_exp IS NOT NULL AND v_exp < mes_vn_today() THEN
    SELECT * INTO v_appr FROM mes_expiry_approval WHERE batch_id = p->>'batch_id' AND subject_key = mes_lot_subject(p->>'material_id', v_date, v_lot);
    IF v_appr.status IS NULL OR v_appr.status = 'PENDING' THEN
      RAISE EXCEPTION 'MESERR:EXPIRED|Lô % đã hết hạn (HSD %) — chỉ cấp vào mẻ khi QA duyệt', coalesce(v_lot, to_char(v_date, 'DD-MM-YYYY'), '—'), to_char(v_exp, 'DD-MM-YYYY');
    ELSIF v_appr.status = 'REJECTED' THEN
      RAISE EXCEPTION 'MESERR:EXPIRED_REJECTED|QA đã từ chối dùng lô % (hết hạn %) cho mẻ này', coalesce(v_lot, to_char(v_date, 'DD-MM-YYYY'), '—'), to_char(v_exp, 'DD-MM-YYYY');
    END IF;
  END IF;
  FOR e IN
    SELECT * FROM "InventoryEntry"
     WHERE warehouse_id = v_wh AND material_id = p->>'material_id'
       AND status IN ('IN_STOCK', 'PARTIAL')
       AND (production_date::date IS NOT DISTINCT FROM v_date)
       AND nullif(btrim(coalesce(batch, '')), '') IS NOT DISTINCT FROM v_lot   -- ĐÚNG lô đã chọn: lô không mã lô ≠ lô có mã lô cùng NSX
       AND NOT qa_is_hold(qa_status_id)
       AND COALESCE(cartons_remaining, cartons_imported, 0) - COALESCE(cartons_reserved, 0) > 0
       AND upper(pallet_code) = v_code   -- CHỈ hàng không có tem (tồn gộp, mã tem = mã hàng); hàng có tem QR phải quét
     ORDER BY expiry_calc NULLS LAST, created_at, id
     FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(v_left, COALESCE(e.cartons_remaining, e.cartons_imported, 0) - COALESCE(e.cartons_reserved, 0));
    v_new  := COALESCE(e.cartons_remaining, e.cartons_imported, 0) - v_take;
    UPDATE "InventoryEntry" SET cartons_remaining = v_new, status = inventory_entry_status(e.status, v_new, COALESCE(e.cartons_imported, 0), e.cartons_reserved),
           updated_at = now() WHERE id = e.id;
    v_id := gen_random_uuid()::text;
    INSERT INTO batch_consumption (id, batch_id, entry_id, pallet_code, material_id, production_date, batch_lot, ncc_id,
           qty, source, created_by, created_by_name, created_at, updated_at,
           rotation_violation, rotation_principle, rotation_best_date, rotation_override_reason, expiry_approval_id)
    VALUES (v_id, p->>'batch_id', e.id, e.pallet_code, e.material_id, e.production_date::date, e.batch, e.ncc_id,
           v_take, 'LOT', p->>'actor_id', p->>'actor_name', clock_timestamp(), now(),
           CASE WHEN v_rot ? 'violation' THEN (v_rot->>'violation')::boolean END,
           NULLIF(v_rot->>'principle', ''), NULLIF(v_rot->>'best_date', ''), NULLIF(v_rot->>'override_reason', ''), v_appr.id);
    v_rows := v_rows || jsonb_build_object('id', v_id, 'entry_id', e.id, 'pallet_code', e.pallet_code, 'qty', v_take, 'remaining', v_new,
                'rotation_violation', (v_rot->>'violation')::boolean, 'expiry_approval_id', v_appr.id);
    v_avail := v_avail + v_take;
    v_left  := v_left - v_take;
  END LOOP;
  IF v_left > 0 THEN
    SELECT COALESCE(sum(COALESCE(cartons_remaining, cartons_imported, 0) - COALESCE(cartons_reserved, 0)), 0) INTO v_tem FROM "InventoryEntry"
     WHERE warehouse_id = v_wh AND material_id = p->>'material_id' AND status IN ('IN_STOCK', 'PARTIAL')
       AND (production_date::date IS NOT DISTINCT FROM v_date) AND nullif(btrim(coalesce(batch, '')), '') IS NOT DISTINCT FROM v_lot
       AND NOT qa_is_hold(qa_status_id) AND upper(pallet_code) <> v_code
       AND COALESCE(cartons_remaining, cartons_imported, 0) - COALESCE(cartons_reserved, 0) > 0;
    IF v_tem > 0 THEN
      RAISE EXCEPTION 'MESERR:MUST_SCAN|Lô này còn % nằm trên pallet / bao CÓ TEM QR — quét tem để cấp (chỉ hàng không có tem mới chọn lô bằng tay)', v_tem;
    END IF;
    RAISE EXCEPTION 'MESERR:SHORT|Lô đã chọn chỉ còn % có thể rút (cần %)', v_avail, v_qty;   -- huỷ cả giao dịch
  END IF;
  PERFORM mes_qa_qty_over_check(p->>'batch_id', p->>'material_id', 0);   -- chốt sau khi trừ tồn, có khoá dòng phiếu: hai người cấp cùng lúc không vượt
  RETURN jsonb_build_object('rows', v_rows);
END $function$;

-- ── 3. Lập mẻ · sửa phiếu ──────────────────────────────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.mes_batch_apply_recipe(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b     record;
  r     record;
  v_rid text := nullif(p->>'recipe_id', '');
  v_k   numeric;
  v_n   integer := 0;
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_NOT_OPEN|Mẻ % đã đóng — mở lại mới sửa yêu cầu nguyên liệu được', b.batch_code; END IF;
  -- 27/12: mẻ QA nhập số ⇒ công thức chỉ dùng lúc lập (danh sách mã); lập rồi thì sửa từng mã trong phiếu
  IF b.qa_qty AND EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = b.id) THEN
    RAISE EXCEPTION 'MESERR:APPROVED|Mẻ do QA nhập số lượng — sửa từng mã trong phiếu, không chép lại công thức';
  END IF;
  IF b.qa_ok_at IS NOT NULL THEN RAISE EXCEPTION 'MESERR:APPROVED|QA đã duyệt phiếu của mẻ — bỏ duyệt rồi mới sửa được'; END IF;
  IF v_rid IS NOT NULL THEN
    SELECT * INTO r FROM production_recipe WHERE id = v_rid;
    IF NOT FOUND OR r.material_id <> b.material_id THEN RAISE EXCEPTION 'MESERR:RECIPE_MISMATCH|Công thức không thuộc mã bán thành phẩm của mẻ'; END IF;
    IF NOT r.is_active THEN RAISE EXCEPTION 'MESERR:RECIPE_INACTIVE|Công thức "%" đã ngừng dùng', r.name; END IF;
  ELSE
    SELECT * INTO r FROM production_recipe WHERE id = b.recipe_id AND material_id = b.material_id AND is_active;
    IF NOT FOUND THEN
      SELECT * INTO r FROM production_recipe WHERE material_id = b.material_id AND is_active ORDER BY is_default DESC, updated_at DESC LIMIT 1;
    END IF;
    IF NOT FOUND THEN
      UPDATE production_batch SET recipe_id = NULL WHERE id = b.id AND recipe_id IS NOT NULL;
      RETURN jsonb_build_object('count', 0, 'no_recipe', true);
    END IF;
  END IF;
  -- 27/11 KHÔNG ĐỊNH MỨC: mẻ không định mức chép DANH SÁCH MÃ (không số lượng); mẻ có định mức cần công thức có số lượng (chặn — user chốt 27/11)
  -- 27/12 QA NHẬP SỐ: chỉ ghi nhận công thức đã chọn — mã + số do QA gửi kèm lúc lập (mes_batch_create ghi)
  IF b.qa_qty THEN
    UPDATE production_batch SET recipe_id = r.id, updated_at = now() WHERE id = b.id;
    RETURN jsonb_build_object('count', 0, 'no_recipe', false, 'recipe_id', r.id, 'recipe_name', r.name);
  END IF;
  IF NOT b.no_norm AND (r.base_qty IS NULL OR EXISTS (SELECT 1 FROM production_recipe_line x WHERE x.recipe_id = r.id AND x.qty IS NULL)) THEN
    RAISE EXCEPTION 'MESERR:RECIPE_NO_QTY|Công thức "%" chỉ có danh sách mã, chưa có số lượng — kho đang chạy có định mức: vào Sản xuất (MES) → Định mức điền số lượng rồi mở mẻ', r.name;
  END IF;
  IF b.no_norm AND coalesce((p->>'replace')::boolean, false)
     AND EXISTS (SELECT 1 FROM batch_consumption c WHERE c.batch_id = b.id AND c.reversed_at IS NULL) THEN
    RAISE EXCEPTION 'MESERR:CONSUMED|Mẻ đã cấp nguyên liệu — sửa từng mã trong danh sách thay vì đổi công thức';
  END IF;
  v_k := CASE WHEN b.no_norm THEN NULL WHEN b.planned_qty IS NOT NULL THEN b.planned_qty / r.base_qty ELSE 1 END;
  IF coalesce((p->>'replace')::boolean, false) THEN DELETE FROM batch_requirement WHERE batch_id = b.id; END IF;
  INSERT INTO batch_requirement (id, batch_id, material_id, qty_required, qty_standard, tol_pct, sort_order, note, updated_at, updated_by)
  SELECT gen_random_uuid()::text, b.id, l.material_id,
         CASE WHEN b.no_norm THEN NULL ELSE GREATEST(round(l.qty * v_k, 3), 0.001) END,
         CASE WHEN b.no_norm THEN NULL ELSE GREATEST(round(l.qty * v_k, 3), 0.001) END,
         CASE WHEN b.no_norm THEN NULL ELSE l.tol_pct END, l.sort_order, l.note, now(), p->>'actor_name'
    FROM production_recipe_line l WHERE l.recipe_id = r.id
  ON CONFLICT (batch_id, material_id) DO UPDATE SET qty_required = EXCLUDED.qty_required, qty_standard = EXCLUDED.qty_standard,
         tol_pct = EXCLUDED.tol_pct, sort_order = EXCLUDED.sort_order, note = EXCLUDED.note, removed_at = NULL, replaces_material_id = NULL,
         change_reason = NULL, changed_by_name = NULL, changed_at = NULL, updated_at = now(), updated_by = EXCLUDED.updated_by;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE production_batch SET recipe_id = r.id, updated_at = now() WHERE id = b.id;
  RETURN jsonb_build_object('count', v_n, 'no_recipe', false, 'factor', v_k, 'recipe_id', r.id, 'recipe_name', r.name);
END $function$;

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
  v_qq     boolean;   -- 27/12: kho QA nhập số lượng
  v_nqty   integer;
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
    ORDER BY id FOR NO KEY UPDATE;
  IF v_part NOT IN ('BASE', 'DICH') THEN RAISE EXCEPTION 'MESERR:KIND|Loại mẻ không hợp lệ'; END IF;
  SELECT id, material_code, base_unit, dich_parent_id, dich_required, liters_per_kg, tank_hold_hours INTO m FROM "Material" WHERE id = v_mat;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mã bán thành phẩm'; END IF;
  IF v_part = 'DICH' AND m.dich_parent_id IS NULL THEN RAISE EXCEPTION 'MESERR:KIND|Mã % không phải mã dịch — chọn "Mẻ BTP" cho mã này', m.material_code; END IF;
  IF v_part = 'BASE' AND m.dich_parent_id IS NOT NULL THEN RAISE EXCEPTION 'MESERR:KIND|Mã % là mã dịch — chọn "Mẻ dịch" khi mở mẻ', m.material_code; END IF;
  -- 27/11 KHÔNG ĐỊNH MỨC: chế độ của KHO lúc lập ⇒ chép vào mẻ (đổi công tắc về sau không đổi mẻ đã lập)
  SELECT w.mes_norm_mode = 'LIST', w.mes_norm_mode = 'QA_QTY' INTO v_nn, v_qq FROM "Warehouse" w WHERE w.id = v_wh;
  v_nn := coalesce(v_nn, false); v_qq := coalesce(v_qq, false);
  IF (v_nn OR v_qq) AND v_plan IS NULL THEN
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
  PERFORM 1 FROM production_tank WHERE id = ANY(v_tanks) ORDER BY id FOR NO KEY UPDATE;
  PERFORM mes_batch_tanks_check(v_tanks, v_wh, v_mat, mes_to_liters(v_mat, v_ratio, v_plan), NULL, v_graph, v_part, v_rname);
  IF v_no IS NULL THEN v_no := mes_next_batch_no(v_wh, v_cycle, v_tanks[1], v_part, v_period); END IF;
  -- 29/11 user chọn: mẻ nhiều bồn ⇒ mã bồn trộn ĐẦU TIÊN; 30/11: mẻ dịch có số mẻ riêng, mã lô thêm "-D"
  v_code := mes_batch_code(v_wh, v_cycle, v_no, v_tanks[1]) || CASE WHEN v_part = 'DICH' THEN '-D' ELSE '' END;
  SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = v_wh AND prod_period = v_period AND batch_code = v_code;
  IF v_dup = 'CANCELLED' THEN RAISE EXCEPTION 'MESERR:CODE_USED|Mã lô % đã dùng cho một mẻ đã huỷ — chọn số mẻ khác', v_code; END IF;
  INSERT INTO production_batch (id, warehouse_id, batch_code, material_id, prod_date, machine_code, shift, prod_period, cycle, batch_no, tank_id, planned_qty, note,
                                status, qa_status, opened_by, opened_by_name, no_norm, qa_qty, part, parent_batch_id, route_id, route_name, route_graph,
                                liters_per_kg, hold_hours, dich_required, created_at, updated_at)
  VALUES (v_id, v_wh, v_code, v_mat, (p->>'prod_date')::date, nullif(p->>'machine_code', ''), nullif(p->>'shift', ''), v_period, v_cycle, v_no, v_tanks[1],
          v_plan, nullif(p->>'note', ''), 'OPEN', 'HOLD', p->>'actor_id', p->>'actor_name', v_nn, v_qq, v_part, v_parent, v_route, v_rname, v_graph,
          v_ratio, v_hold, v_req, now(), now());
  INSERT INTO production_batch_tank (batch_id, tank_id, sort_order, created_at, updated_at)
  SELECT v_id, x.t, x.o::int, now(), now() FROM unnest(v_tanks) WITH ORDINALITY x(t, o);
  -- bàn làm việc: chép ĐỊNH MỨC (công thức chọn hoặc mặc định) — lỗi ⇒ không tạo mẻ
  v_ap := mes_batch_apply_recipe(jsonb_build_object('batch_id', v_id, 'recipe_id', nullif(p->>'recipe_id', ''), 'actor_name', p->>'actor_name'));
  IF coalesce((v_ap->>'no_recipe')::boolean, false) THEN
    RAISE EXCEPTION 'MESERR:NO_RECIPE|Mã % chưa có công thức đang dùng — khai ở Sản xuất (MES) → Định mức rồi mở mẻ%', m.material_code, CASE WHEN v_nn OR v_qq THEN ' (công thức chỉ cần danh sách mã)' ELSE '' END;
  END IF;
  -- 27/12 QA NHẬP SỐ: mã + số lượng QA gửi kèm; công thức không điền thay
  IF v_qq THEN
    IF jsonb_typeof(p->'items') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'MESERR:EMPTY_SHEET|Nhập số lượng từng nguyên liệu của %', CASE WHEN v_part = 'DICH' THEN 'mẻ dịch' ELSE 'mẻ' END;
    END IF;
    SELECT count(*) INTO v_nqty FROM jsonb_array_elements(p->'items') x WHERE coalesce(nullif(x->>'qty', '')::numeric, 0) <= 0;
    IF v_nqty > 0 THEN
      RAISE EXCEPTION 'MESERR:QTY|Còn % nguyên liệu của % chưa nhập số lượng', v_nqty, CASE WHEN v_part = 'DICH' THEN 'mẻ dịch' ELSE 'mẻ' END;
    END IF;
  END IF;
  -- 27/11 KHÔNG ĐỊNH MỨC: danh sách gửi kèm THAY danh sách của công thức (không số lượng)
  IF (v_nn OR v_qq) AND jsonb_typeof(p->'items') = 'array' THEN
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
    SELECT gen_random_uuid()::text, v_id, x.e->>'material_id', CASE WHEN v_qq THEN (x.e->>'qty')::numeric END, NULL, NULL, x.o::int, now(), p->>'actor_name'
      FROM jsonb_array_elements(p->'items') WITH ORDINALITY x(e, o);
    v_ap := v_ap || jsonb_build_object('count', jsonb_array_length(p->'items'));
  END IF;
  IF (v_nn OR v_qq) AND NOT EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = v_id AND removed_at IS NULL) THEN
    RAISE EXCEPTION 'MESERR:EMPTY_SHEET|Danh sách NVL của % đang trống — thêm các mã có trên phiếu chế biến', CASE WHEN v_part = 'DICH' THEN 'mẻ dịch' ELSE 'mẻ' END;
  END IF;
  -- QA lập và nhập số = QA đã duyệt phiếu ⇒ đặt luôn hai dấu duyệt: cổng cấp, tình trạng, báo cáo đi đúng đường của mẻ có định mức
  IF v_qq THEN
    UPDATE production_batch SET lead_ok_at = now(), lead_ok_by = p->>'actor_id', lead_ok_by_name = p->>'actor_name',
           qa_ok_at = now(), qa_ok_by = p->>'actor_id', qa_ok_by_name = p->>'actor_name' WHERE id = v_id;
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

CREATE OR REPLACE FUNCTION public.mes_batch_set_requirements(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b        record;
  l        jsonb;
  cur      record;
  v_i      integer := 0;
  v_chg    integer := 0;
  v_qty    numeric;
  v_rep    text;
  v_reason text := nullif(btrim(coalesce(p->>'reason', '')), '');
  v_actor  text := p->>'actor_name';
  v_iss    numeric;
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_NOT_OPEN|Mẻ % đã đóng — mở lại mới sửa yêu cầu nguyên liệu được', b.batch_code; END IF;
  IF b.qa_ok_at IS NOT NULL AND NOT b.qa_qty THEN RAISE EXCEPTION 'MESERR:APPROVED|QA đã duyệt phiếu của mẻ — bỏ duyệt rồi mới sửa được'; END IF;
  -- 27/11 KHÔNG ĐỊNH MỨC (và 27/12 QA nhập số): phiếu sửa được tới khi mẻ nạp bồn
  IF (b.no_norm OR b.qa_qty) AND EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN
    RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã nạp BTP vào bồn — không sửa danh sách NVL được nữa';
  END IF;
  IF (SELECT count(*) <> count(DISTINCT x->>'material_id') FROM jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) x) THEN
    RAISE EXCEPTION 'MESERR:DUPLICATE|Một nguyên liệu bị khai hai lần';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) x WHERE x->>'material_id' = b.material_id) THEN
    RAISE EXCEPTION 'MESERR:SELF|Yêu cầu không được chứa chính mã bán thành phẩm của mẻ';
  END IF;
  -- dòng đang hiệu lực mà danh sách mới không còn
  FOR cur IN SELECT * FROM batch_requirement WHERE batch_id = b.id AND removed_at IS NULL
                AND material_id NOT IN (SELECT x->>'material_id' FROM jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) x) LOOP
    v_chg := v_chg + 1;
    -- 27/11 KHÔNG ĐỊNH MỨC: mã đã cấp vào mẻ không bỏ khỏi danh sách được (nếu bỏ, phần đã cấp thành "mã lạ" mà cửa cấp vốn chặn)
    IF (b.no_norm OR b.qa_qty) AND EXISTS (SELECT 1 FROM batch_consumption c WHERE c.batch_id = b.id AND c.material_id = cur.material_id AND c.reversed_at IS NULL) THEN
      RAISE EXCEPTION 'MESERR:CONSUMED|Mã % đã cấp vào mẻ — huỷ các dòng cấp của mã này trước rồi mới bỏ khỏi danh sách',
        (SELECT material_code FROM "Material" WHERE id = cur.material_id);
    END IF;
    IF cur.qty_standard IS NULL AND NOT b.no_norm THEN DELETE FROM batch_requirement WHERE id = cur.id;
    ELSE UPDATE batch_requirement SET removed_at = now(), change_reason = v_reason, changed_by_name = v_actor, changed_at = now(),
                updated_at = now(), updated_by = v_actor WHERE id = cur.id;
    END IF;
  END LOOP;
  FOR l IN SELECT * FROM jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) LOOP
    v_i := v_i + 1;
    v_qty := CASE WHEN b.no_norm THEN NULL ELSE nullif(l->>'qty', '')::numeric END;
    IF NOT b.no_norm AND (v_qty IS NULL OR v_qty <= 0) THEN RAISE EXCEPTION 'MESERR:QTY|Mỗi nguyên liệu phải có số lượng lớn hơn 0'; END IF;
    IF NOT EXISTS (SELECT 1 FROM "Material" WHERE id = l->>'material_id') THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Có nguyên liệu không còn trong danh mục'; END IF;
    -- 27/12 QA NHẬP SỐ: số cần không thấp hơn phần đã cấp (mẻ đang khoá FOR UPDATE ⇒ không lần cấp nào chen vào giữa)
    IF b.qa_qty THEN
      SELECT coalesce(sum(c.qty), 0) INTO v_iss FROM batch_consumption c WHERE c.batch_id = b.id AND c.material_id = l->>'material_id' AND c.reversed_at IS NULL;
      IF v_qty < v_iss - 0.0005 THEN
        RAISE EXCEPTION 'MESERR:CONSUMED|Mã % đã cấp % — số cần không thấp hơn phần đã cấp (huỷ bớt dòng cấp trước)',
          (SELECT material_code FROM "Material" WHERE id = l->>'material_id'), trim_scale(v_iss);
      END IF;
    END IF;
    SELECT * INTO cur FROM batch_requirement WHERE batch_id = b.id AND material_id = l->>'material_id';
    IF NOT FOUND THEN
      v_rep := nullif(l->>'replaces', '');
      IF v_rep IS NOT NULL AND NOT EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = b.id AND material_id = v_rep) THEN v_rep := NULL; END IF;
      INSERT INTO batch_requirement (id, batch_id, material_id, qty_required, qty_standard, sort_order, note, replaces_material_id,
                                     change_reason, changed_by_name, changed_at, updated_at, updated_by)
      VALUES (gen_random_uuid()::text, b.id, l->>'material_id', v_qty, NULL, v_i, nullif(btrim(coalesce(l->>'note', '')), ''), v_rep,
              v_reason, v_actor, now(), now(), v_actor);
      v_chg := v_chg + 1;
    ELSIF cur.removed_at IS NOT NULL OR cur.qty_required IS DISTINCT FROM v_qty THEN
      v_chg := v_chg + 1;
      IF cur.qty_standard IS NOT NULL AND v_qty = cur.qty_standard AND cur.replaces_material_id IS NULL THEN
        -- về đúng định mức gốc ⇒ thôi dấu sửa
        UPDATE batch_requirement SET qty_required = v_qty, removed_at = NULL, change_reason = NULL, changed_by_name = NULL, changed_at = NULL,
               sort_order = v_i, updated_at = now(), updated_by = v_actor WHERE id = cur.id;
      ELSE
        -- mẻ QA nhập số không có định mức gốc để so ⇒ giữ vết "số cũ → số mới" ngay trong lý do
        UPDATE batch_requirement SET qty_required = v_qty, removed_at = NULL,
               change_reason = CASE WHEN b.qa_qty AND v_reason IS NOT NULL AND cur.qty_required IS DISTINCT FROM v_qty
                                    THEN trim_scale(cur.qty_required) || ' → ' || trim_scale(v_qty) || ' · ' || v_reason ELSE v_reason END, changed_by_name = v_actor, changed_at = now(),
               sort_order = v_i, updated_at = now(), updated_by = v_actor WHERE id = cur.id;
      END IF;
    ELSE
      UPDATE batch_requirement SET sort_order = v_i WHERE id = cur.id AND sort_order <> v_i;
    END IF;
  END LOOP;
  IF v_chg > 0 AND v_reason IS NULL THEN
    RAISE EXCEPTION 'MESERR:REASON|%', CASE WHEN b.no_norm THEN 'Nhập lý do sửa danh sách NVL của mẻ' WHEN b.qa_qty THEN 'Nhập lý do sửa số lượng NVL của mẻ' ELSE 'Nhập lý do sửa định mức của mẻ' END;
  END IF;
  IF (b.no_norm OR b.qa_qty) AND NOT EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = b.id AND removed_at IS NULL) THEN
    RAISE EXCEPTION 'MESERR:EMPTY_SHEET|Danh sách NVL của mẻ không được trống';
  END IF;
  UPDATE production_batch SET updated_at = now() WHERE id = b.id;
  RETURN jsonb_build_object('count', v_i, 'changed', v_chg);
END $function$;

-- Đổi lượng mẻ ở mẻ QA nhập số: KHÔNG nhân lại số QA đã nhập (số là của QA, không phải của công thức).

CREATE OR REPLACE FUNCTION public.mes_batch_requirements_refresh(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b       record;
  v_base  numeric;
  v_old   numeric;
  v_new   numeric;
  v_k     numeric;
  v_n     integer := 0;
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.qa_qty THEN RETURN jsonb_build_object('mode', 'scale', 'count', 0); END IF;   -- 27/12 QA nhập số
  IF b.status = 'OPEN' AND b.qa_ok_at IS NOT NULL THEN RAISE EXCEPTION 'MESERR:APPROVED|QA đã duyệt phiếu của mẻ — bỏ duyệt rồi mới sửa được'; END IF;
  IF coalesce((p->>'reset')::boolean, false) THEN
    DELETE FROM batch_requirement WHERE batch_id = b.id;
    UPDATE production_batch SET recipe_id = NULL WHERE id = b.id;   -- công thức cũ thuộc mã cũ
    IF b.status <> 'OPEN' THEN RETURN jsonb_build_object('mode', 'reset', 'count', 0); END IF;
    RETURN mes_batch_apply_recipe(jsonb_build_object('batch_id', b.id, 'actor_name', p->>'actor_name')) || jsonb_build_object('mode', 'reset');
  END IF;
  IF b.status <> 'OPEN' THEN RETURN jsonb_build_object('mode', 'scale', 'count', 0); END IF;
  IF b.no_norm THEN RETURN jsonb_build_object('mode', 'scale', 'count', 0); END IF;   -- 27/11 KHÔNG ĐỊNH MỨC: không có số để nhân theo kế hoạch
  SELECT base_qty INTO v_base FROM production_recipe WHERE id = b.recipe_id;
  IF v_base IS NULL THEN
    SELECT base_qty INTO v_base FROM production_recipe WHERE material_id = b.material_id AND is_active ORDER BY is_default DESC, updated_at DESC LIMIT 1;
  END IF;
  v_old := COALESCE(nullif(p->>'old_planned', '')::numeric, v_base);
  v_new := COALESCE(b.planned_qty, v_base);
  IF v_old IS NULL OR v_new IS NULL OR v_old <= 0 OR v_old = v_new THEN RETURN jsonb_build_object('mode', 'scale', 'count', 0); END IF;
  v_k := v_new / v_old;
  UPDATE batch_requirement SET qty_required = LEAST(GREATEST(round(qty_required * v_k, 3), 0.001), 10000000),
         qty_standard = CASE WHEN qty_standard IS NULL THEN NULL ELSE LEAST(GREATEST(round(qty_standard * v_k, 3), 0.001), 10000000) END,
         updated_at = now(), updated_by = p->>'actor_name'
   WHERE batch_id = b.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('mode', 'scale', 'count', v_n, 'factor', v_k);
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
  PERFORM 1 FROM production_tank WHERE id = ANY(v_old || v_new || v_stg) ORDER BY id FOR NO KEY UPDATE;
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
  -- 27/12 QA NHẬP SỐ: đổi mã là đổi cả phiếu ⇒ huỷ mẻ rồi lập lại; lượng mẻ thì sửa được tới khi nạp bồn, không được để trống
  IF b.qa_qty AND v_mat_chg THEN
    RAISE EXCEPTION 'MESERR:BATCH_LOCKED|Mẻ do QA nhập số lượng theo mã lúc lập — không đổi được mã; huỷ mẻ rồi lập mẻ mới';
  END IF;
  IF b.qa_qty AND v_plan_chg THEN
    IF v_plan IS NULL THEN RAISE EXCEPTION 'MESERR:QTY|Nhập lượng mẻ (theo phiếu chế biến)'; END IF;
    IF EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã nạp BTP vào bồn — không sửa lượng mẻ được nữa'; END IF;
  END IF;
  IF (v_mat_chg OR v_plan_chg) AND b.qa_ok_at IS NOT NULL AND NOT b.qa_qty THEN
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

CREATE OR REPLACE FUNCTION public.mes_batch_approve(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b      record;
  v_step text := p->>'step';
  v_ok   boolean := coalesce((p->>'approve')::boolean, false);
  v_busy text := 'MESERR:BATCH_STATUS|Phiếu vừa được người khác duyệt / bỏ duyệt — tải lại';
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;   -- chờ lượt nạp bồn đang chạy (mes_tank_fill giữ FOR NO KEY UPDATE)
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.no_norm THEN RAISE EXCEPTION 'MESERR:NO_NORM|Mẻ không định mức không có bước duyệt phiếu — QA lập mẻ là đã duyệt'; END IF;
  IF b.qa_qty THEN RAISE EXCEPTION 'MESERR:NO_NORM|Mẻ do QA nhập số lượng không có bước duyệt phiếu — QA lập mẻ là đã duyệt'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_STATUS|Mẻ không còn mở'; END IF;
  IF v_step = 'lead' AND v_ok THEN
    IF b.lead_ok_at IS NOT NULL THEN RAISE EXCEPTION '%', v_busy; END IF;
    IF NOT EXISTS (SELECT 1 FROM batch_requirement WHERE batch_id = b.id AND removed_at IS NULL) THEN
      RAISE EXCEPTION 'MESERR:EMPTY_SHEET|Phiếu của mẻ chưa có nguyên liệu nào — khai nguyên liệu rồi mới duyệt';
    END IF;
    UPDATE production_batch SET lead_ok_at = now(), lead_ok_by = p->>'actor_id', lead_ok_by_name = p->>'actor_name', updated_at = now() WHERE id = b.id;
  ELSIF v_step = 'lead' THEN
    IF b.lead_ok_at IS NULL THEN RAISE EXCEPTION '%', v_busy; END IF;
    IF b.qa_ok_at IS NOT NULL THEN RAISE EXCEPTION 'MESERR:APPROVED|QA đã duyệt — QA bỏ duyệt trước'; END IF;
    UPDATE production_batch SET lead_ok_at = NULL, lead_ok_by = NULL, lead_ok_by_name = NULL, updated_at = now() WHERE id = b.id;
  ELSIF v_step = 'qa' AND v_ok THEN
    IF b.qa_ok_at IS NOT NULL THEN RAISE EXCEPTION '%', v_busy; END IF;
    IF b.lead_ok_at IS NULL THEN RAISE EXCEPTION 'MESERR:NOT_APPROVED|Trưởng ca chưa duyệt phiếu'; END IF;
    UPDATE production_batch SET qa_ok_at = now(), qa_ok_by = p->>'actor_id', qa_ok_by_name = p->>'actor_name', updated_at = now() WHERE id = b.id;
  ELSIF v_step = 'qa' THEN
    IF b.qa_ok_at IS NULL THEN RAISE EXCEPTION '%', v_busy; END IF;
    IF EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id) THEN RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã nạp bồn — không bỏ duyệt được nữa'; END IF;
    UPDATE production_batch SET qa_ok_at = NULL, qa_ok_by = NULL, qa_ok_by_name = NULL, updated_at = now() WHERE id = b.id;
  ELSE
    RAISE EXCEPTION 'MESERR:KIND|Bước duyệt không hợp lệ';
  END IF;
  RETURN (SELECT to_jsonb(x) FROM production_batch x WHERE x.id = b.id);
END $function$;

-- Cấp THIẾU ở mẻ QA nhập số chặn nạp bồn ở MỌI kho (không phụ thuộc "Chặn theo từng bước").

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
  IF jsonb_array_length(v_short) > 0 AND b.qa_qty THEN
    v_hard := v_hard || format('%s nguyên liệu cấp chưa đủ số QA nhập', jsonb_array_length(v_short));
  ELSIF jsonb_array_length(v_short) > 0 THEN
    v_block := v_block || format(CASE WHEN b.no_norm THEN '%s mã trong danh sách chưa cấp' ELSE '%s nguyên liệu cấp chưa đủ' END, jsonb_array_length(v_short));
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
    'stage', v_stage, 'step', v_step, 'no_norm', b.no_norm, 'qa_qty', b.qa_qty, 'empty_no_qa', v_empty AND b.qa_status = 'HOLD',
    'stage_missing', to_jsonb(mes_batch_stage_missing(b.id)));
END $function$;

-- ── 4. Mốc ĐÓNG PHIẾU (production_batch.closed_at) ─────────────────────────────────────────────────────────────────────────────
-- LƯU mốc thay vì tính lúc đọc: tình trạng "chờ đóng phiếu" tính theo mẫu phiếu ĐANG bật, nên bật thêm một mẫu phiếu là mọi mẻ cũ "chưa
-- đóng" trở lại và lộ mã + số lượng ra cho mọi người. Mốc chỉ đổi khi chính mẻ đó có việc: hủy · QA bồn kết luận / đổi về chờ · đóng
-- hoặc mở lại phiếu theo dõi · thêm phiếu bổ sung · hủy nạp · bồn cạn.
-- Đóng = cùng luật tình trạng với danh sách mẻ (mes_batch_stage): hủy · QA đạt · dịch đã hết; QA loại khi không còn phiếu phải đóng.
CREATE OR REPLACE FUNCTION public.mes_batch_close_sync(p_batch_id text, p_reopen boolean DEFAULT true)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE b record; v_gate boolean; v_filled boolean; v_empty boolean; v_pend boolean; v_stage text; v_closed boolean;
BEGIN
  -- khoá mẻ TRƯỚC rồi mới xét: hai người đóng hai phiếu cuối cùng lúc thì người sau thấy phiếu của người trước
  SELECT * INTO b FROM production_batch WHERE id = p_batch_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(mes_flow_gate, false) INTO v_gate FROM "Warehouse" WHERE id = b.warehouse_id;
  v_filled := EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL');
  v_empty  := v_filled AND NOT EXISTS (SELECT 1 FROM tank_lot tl WHERE tl.batch_id = b.id AND tl.status = 'ACTIVE' AND tl.qty_remaining > 0);
  v_pend   := coalesce(v_gate, false) AND mes_log_pending(b.id);
  v_stage  := mes_batch_stage(b.status, b.qa_status, b.lead_ok_at, b.qa_ok_at, v_filled, true, v_gate, v_pend, b.no_norm, v_empty);
  v_closed := v_stage IN ('cancelled', 'released', 'done') OR (v_stage = 'rejected' AND NOT v_pend);
  IF v_closed AND b.closed_at IS NULL THEN
    UPDATE production_batch SET closed_at = now(), updated_at = now() WHERE id = b.id;
  ELSIF NOT v_closed AND b.closed_at IS NOT NULL AND p_reopen THEN
    UPDATE production_batch SET closed_at = NULL, updated_at = now() WHERE id = b.id;
  END IF;
END $function$;

-- HOÃN TỚI CUỐI GIAO DỊCH: nạp bồn ghi sổ rồi mới ghi lô, chuyển bồn trừ lô cũ rồi mới thêm lô mới — xét giữa chừng sẽ thấy "bồn cạn".
CREATE OR REPLACE FUNCTION public.mes_batch_close_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_id text; v_closed timestamptz; v_live boolean; r record;
BEGIN
  IF TG_TABLE_NAME = 'production_batch' THEN
    PERFORM mes_batch_close_sync(NEW.id);
  ELSIF TG_TABLE_NAME = 'batch_process_log' THEN
    v_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.batch_id ELSE NEW.batch_id END;
    IF TG_OP = 'INSERT' AND NEW.confirmed_at IS NULL THEN
      -- mở một phiếu chỉ có thể làm mẻ "chưa đóng" ⇒ mẻ chưa đóng thì khỏi khoá mẻ
      SELECT closed_at INTO v_closed FROM production_batch WHERE id = v_id;
      IF v_closed IS NULL THEN RETURN NULL; END IF;
    END IF;
    PERFORM mes_batch_close_sync(v_id);
  ELSIF TG_TABLE_NAME = 'tank_lot' THEN
    v_live := NEW.status = 'ACTIVE' AND NEW.qty_remaining > 0;
    SELECT closed_at INTO v_closed FROM production_batch WHERE id = NEW.batch_id;
    -- bồn cạn chỉ ĐÓNG thêm, không mở lại mẻ đã đóng; bồn có dịch trở lại (sửa lượng rút) mới xét mở lại
    IF v_live = (v_closed IS NOT NULL) THEN PERFORM mes_batch_close_sync(NEW.batch_id, v_live); END IF;
  ELSE
    -- kho tắt "Chặn theo từng bước" / ngừng một mẫu phiếu ⇒ các mẻ đang chờ đóng phiếu có thể thành đã đóng
    FOR r IN SELECT b.id FROM production_batch b
              WHERE b.closed_at IS NULL AND b.first_filled_at IS NOT NULL AND (TG_TABLE_NAME <> 'Warehouse' OR b.warehouse_id = to_jsonb(NEW)->>'id') ORDER BY b.id LOOP
      PERFORM mes_batch_close_sync(r.id, false);
    END LOOP;
  END IF;
  RETURN NULL;
END $function$;

DROP TRIGGER IF EXISTS trg_mes_close_batch ON public.production_batch;
CREATE CONSTRAINT TRIGGER trg_mes_close_batch AFTER UPDATE ON public.production_batch DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.qa_status IS DISTINCT FROM NEW.qa_status
        OR OLD.extra_forms IS DISTINCT FROM NEW.extra_forms OR OLD.first_filled_at IS DISTINCT FROM NEW.first_filled_at)
  EXECUTE FUNCTION public.mes_batch_close_touch();
DROP TRIGGER IF EXISTS trg_mes_close_log ON public.batch_process_log;
CREATE CONSTRAINT TRIGGER trg_mes_close_log AFTER INSERT OR DELETE OR UPDATE OF confirmed_at ON public.batch_process_log DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public.mes_batch_close_touch();
DROP TRIGGER IF EXISTS trg_mes_close_lot ON public.tank_lot;
CREATE CONSTRAINT TRIGGER trg_mes_close_lot AFTER UPDATE ON public.tank_lot DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD.status = 'ACTIVE' AND OLD.qty_remaining > 0) IS DISTINCT FROM (NEW.status = 'ACTIVE' AND NEW.qty_remaining > 0))
  EXECUTE FUNCTION public.mes_batch_close_touch();
DROP TRIGGER IF EXISTS trg_mes_close_wh ON public."Warehouse";
CREATE CONSTRAINT TRIGGER trg_mes_close_wh AFTER UPDATE ON public."Warehouse" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.mes_flow_gate AND NOT NEW.mes_flow_gate) EXECUTE FUNCTION public.mes_batch_close_touch();
DROP TRIGGER IF EXISTS trg_mes_close_form ON public.production_process_form;
CREATE CONSTRAINT TRIGGER trg_mes_close_form AFTER UPDATE ON public.production_process_form DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD.is_active AND NOT NEW.is_active) OR (NEW.optional IS TRUE AND OLD.optional IS NOT TRUE)) EXECUTE FUNCTION public.mes_batch_close_touch();

-- Ghi ô phiếu theo dõi giữ khoá mẻ ở mức nhẹ hơn: FOR SHARE xung với khoá của mốc đóng phiếu ⇒ một người ghi ô, một người đóng đúng phiếu đó
-- cùng lúc là khoá chéo. KEY SHARE vẫn chặn được hủy mẻ / đổi mẻ (các hàm đó khoá FOR UPDATE).

CREATE OR REPLACE FUNCTION public.mes_log_cell(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b record; l record; f record;
  v_form   text := p->>'form';
  v_op     text := coalesce(nullif(p->>'op', ''), 'set');
  v_key    text := nullif(p->>'key', '');
  v_hasval boolean := (p ? 'value') AND jsonb_typeof(p->'value') = 'string';
  v_val    text := btrim(coalesce(p->>'value', ''));
  v_who    text := p->>'actor_name';
  v_hhmm   text := to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI');
  v_blocks jsonb; v_data jsonb; v_stamps jsonb; v_kind text; v_err text; v_old text; v_m text[];
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  -- một người ghi một lúc trên MỘT phiếu của mẻ (các phiếu / mẻ khác không chờ nhau)
  PERFORM pg_advisory_xact_lock(hashtext('mes_log:' || b.id || ':' || coalesce(v_form, '')));
  v_err := mes_batch_form_error(b.id, v_form);   -- mẻ huỷ · mẫu không có / đã ngưng · phiếu bổ sung chưa thêm vào mẻ
  IF v_err IS NOT NULL THEN RAISE EXCEPTION 'MESERR:%', v_err; END IF;
  SELECT * INTO f FROM production_process_form WHERE code = v_form;
  SELECT * INTO l FROM batch_process_log WHERE batch_id = b.id AND form = v_form FOR UPDATE;
  IF l.id IS NOT NULL AND l.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:PROCESS_LOG_CONFIRMED|Phiếu đã được QA xác nhận — bỏ xác nhận rồi mới ghi được';
  END IF;
  v_blocks := COALESCE(l.blocks, f.blocks, '[]'::jsonb);
  v_data   := COALESCE(l.data, '{}'::jsonb);
  v_stamps := COALESCE(l.stamps, '{}'::jsonb);
  IF l.id IS NULL THEN
    -- phiếu mới: điền sẵn những gì mẻ đã biết (ô khai "điền sẵn" ở mẫu) — cùng luật form cũ
    SELECT v_data || COALESCE(jsonb_object_agg(fld->>'key',
             CASE fld->>'prefill' WHEN 'machine_code' THEN b.machine_code ELSE replace(trim_scale(b.planned_qty)::text, '.', ',') END), '{}'::jsonb)
      INTO v_data
      FROM jsonb_array_elements(v_blocks) blk,
           jsonb_array_elements(CASE WHEN blk->>'type' = 'fields' THEN blk->'fields' ELSE '[]'::jsonb END) fld
     WHERE (fld->>'prefill' = 'machine_code' AND nullif(btrim(b.machine_code), '') IS NOT NULL)
        OR (fld->>'prefill' = 'planned_qty' AND b.planned_qty IS NOT NULL);
  END IF;

  IF v_op = 'start' THEN
    -- BẮT ĐẦU: mốc giờ đầu tiên của phiếu (ô Giờ đầu tiên của các nhóm ô, theo thứ tự trên mẫu)
    SELECT fld.v->>'key' INTO v_key
      FROM jsonb_array_elements(v_blocks) WITH ORDINALITY AS blk(v, bi),
           jsonb_array_elements(CASE WHEN blk.v->>'type' = 'fields' THEN blk.v->'fields' ELSE '[]'::jsonb END) WITH ORDINALITY AS fld(v, fi)
     WHERE fld.v->>'kind' = 'time'
     ORDER BY blk.bi, fld.fi LIMIT 1;
    IF v_key IS NOT NULL AND COALESCE(btrim(v_data->>v_key), '') = '' THEN
      v_data := v_data || jsonb_build_object(v_key, v_hhmm);
      v_stamps := v_stamps || jsonb_build_object(v_key, jsonb_build_object('by', v_who, 'at', now()));
    ELSIF l.id IS NOT NULL THEN
      RETURN jsonb_build_object('key', v_key, 'value', v_data->>v_key, 'changed', false);   -- đã bắt đầu từ trước
    END IF;
  ELSE
    IF v_key IS NULL THEN RAISE EXCEPTION 'MESERR:KEY|Thiếu mã ô'; END IF;
    -- loại ô: ô của nhóm ô, hoặc ô của bảng theo dõi (<bảng>_<lần>_<cột>_<ô>)
    SELECT fld->>'kind' INTO v_kind
      FROM jsonb_array_elements(v_blocks) blk,
           jsonb_array_elements(CASE WHEN blk->>'type' = 'fields' THEN blk->'fields' ELSE '[]'::jsonb END) fld
     WHERE fld->>'key' = v_key LIMIT 1;
    IF v_kind IS NULL THEN
      v_m := regexp_match(v_key, '^([a-z][a-z0-9]{0,11})_([0-9]{1,2})_([a-z0-9]{1,8})_([a-z0-9]{1,8})$');
      IF v_m IS NOT NULL THEN
        SELECT c->>'kind' INTO v_kind
          FROM jsonb_array_elements(v_blocks) blk,
               jsonb_array_elements(CASE WHEN blk->>'type' = 'grid' THEN blk->'cells' ELSE '[]'::jsonb END) c
         WHERE blk->>'key' = v_m[1] AND v_m[2]::int BETWEEN 1 AND (blk->>'rows')::int AND c->>'key' = v_m[4]
           AND EXISTS (SELECT 1 FROM jsonb_array_elements(blk->'cols') co WHERE co->>'key' = v_m[3])
         LIMIT 1;
      END IF;
    END IF;
    IF v_kind IS NULL THEN RAISE EXCEPTION 'MESERR:KEY|Phiếu không có ô này (mẫu vừa đổi?) — tải lại phiếu'; END IF;
    v_old := COALESCE(btrim(v_data->>v_key), '');
    IF NOT v_hasval THEN
      -- BẤM Ô GIỜ = giờ máy chủ + người bấm. Ô đã có giờ ⇒ báo (hai người cùng bấm / bấm đúp) — sửa giờ thì nhập giờ
      IF v_kind <> 'time' THEN RAISE EXCEPTION 'MESERR:KIND|Ô này không phải ô giờ — nhập giá trị'; END IF;
      IF v_old <> '' THEN RAISE EXCEPTION 'MESERR:ALREADY|Ô này đã ghi lúc % — bấm vào ô để sửa giờ', v_old; END IF;
      v_val := v_hhmm;
      v_stamps := v_stamps || jsonb_build_object(v_key, jsonb_build_object('by', v_who, 'at', now()));
    ELSE
      IF length(v_val) > 300 THEN RAISE EXCEPTION 'MESERR:TOO_LONG|Tối đa 300 ký tự'; END IF;
      IF v_kind = 'time' AND v_val <> '' AND v_val !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
        RAISE EXCEPTION 'MESERR:TIME|Giờ ghi dạng HH:MM (vd 08:30)';
      END IF;
      -- 22/12: ô SỐ chỉ nhận số — "chưa đo" / "mười hai" từng lọt và làm ô bắt buộc coi như đã ghi. Cách đọc số kiểu Việt Nam
      -- nằm ở MỘT chỗ (parseVnNumber, backend/src/utils/vnNumber.ts): controller đọc rồi gửi num_ok; hàm này chỉ biết ô nào là ô số.
      -- Số ngoài ngưỡng vẫn lưu (màn hình tô đỏ) — chỉ chặn chữ không phải số.
      IF v_kind = 'num' AND v_val <> '' AND NOT coalesce((p->>'num_ok')::boolean, false) THEN
        RAISE EXCEPTION 'MESERR:NUM|Ô này chỉ nhận số (vd 12,5) — "%" không phải số', left(v_val, 40);
      END IF;
      IF v_val = v_old THEN RETURN jsonb_build_object('key', v_key, 'value', v_val, 'changed', false); END IF;
      -- ô trống ⇒ người ghi + lúc ghi; ô đã có ⇒ giữ người ghi đầu, thêm người sửa + lúc sửa (lưu vết, luật 17/11)
      v_stamps := v_stamps || jsonb_build_object(v_key, CASE WHEN v_old = '' THEN jsonb_build_object('by', v_who, 'at', now())
                    ELSE COALESCE(v_stamps->v_key, '{}'::jsonb) || jsonb_build_object('edited_by', v_who, 'edited_at', now()) END);
    END IF;
    v_data := CASE WHEN v_val = '' THEN v_data - v_key ELSE v_data || jsonb_build_object(v_key, v_val) END;
  END IF;

  IF l.id IS NULL THEN
    INSERT INTO batch_process_log (id, batch_id, form, data, stamps, created_by_name, updated_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, b.id, v_form, v_data, v_stamps, v_who, v_who, now(), now());
  ELSE
    UPDATE batch_process_log SET data = v_data, stamps = v_stamps, updated_by_name = v_who, updated_at = now() WHERE id = l.id;
  END IF;
  RETURN jsonb_build_object('key', v_key, 'value', v_data->>v_key, 'changed', true);
END $function$;

-- Mẻ cũ: mốc đóng ước theo việc cuối cùng đã ghi
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM production_batch WHERE closed_at IS NULL ORDER BY id LOOP PERFORM mes_batch_close_sync(r.id, false); END LOOP;
  UPDATE production_batch b SET closed_at = LEAST(now(), COALESCE(b.cancelled_at,
           GREATEST(b.qa_at, b.first_filled_at, (SELECT max(l.confirmed_at) FROM batch_process_log l WHERE l.batch_id = b.id),
                    (SELECT max(mv.created_at) FROM tank_movement mv WHERE mv.batch_id = b.id AND b.qa_status <> 'RELEASED')), b.closed_at))
   WHERE b.closed_at IS NOT NULL;
END $$;

-- ── 5. Danh sách mẻ: bỏ mẻ đã đóng quá hạn với người không có quyền (see_closed do controller tính từ quyền) ──────────────────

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
  v_all   boolean := coalesce((p->>'see_closed')::boolean, false);   -- 27/12: quyền Xem phiếu mẻ đã đóng; không gửi = ẩn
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
       AND (v_all OR b.closed_at IS NULL OR b.closed_at > now() - make_interval(hours => w.mes_closed_hide_hours))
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
             'lead_ok_at', b.lead_ok_at, 'qa_ok_at', b.qa_ok_at, 'stage', pg.stage, 'no_norm', b.no_norm, 'qa_qty', b.qa_qty, 'closed_at', b.closed_at,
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

-- Truy xuất: trả thêm mốc đóng để controller quyết định ẩn số lượng (batchSecrecy)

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
      'prod_date', b.prod_date, 'machine_code', b.machine_code, 'shift', b.shift, 'status', b.status, 'qa_status', b.qa_status, 'closed_at', b.closed_at,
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

-- ── 5b. Khoá dòng BỒN ở mức FOR NO KEY UPDATE ────────────────────────────────────────────────────────────────────────────────
-- Mốc đóng phiếu là lần sửa THỨ HAI lên cùng một dòng mẻ trong một giao dịch ⇒ Postgres kiểm lại mọi khoá ngoại của mẻ, trong đó có bồn
-- (KEY SHARE trên production_tank). Cửa bồn nào cũng giữ bồn rồi mới chờ mẻ, nên FOR UPDATE trên bồn là khoá chéo (đo 27/12: 33 lần / 3.840
-- thao tác cùng lúc). NO KEY UPDATE vẫn loại trừ nhau giữa các cửa bồn, chỉ không chặn phép kiểm khoá ngoại.
-- Các hàm dưới đây chỉ đổi đúng chữ khoá đó. Lưới: backend/tests/unit/mesTankLockMode.test.ts · gói QA 89.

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
  PERFORM 1 FROM production_tank WHERE id = ANY(v_tanks || ARRAY[p->>'tank_id']) ORDER BY id FOR NO KEY UPDATE;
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
  v_rejb   text[];
  v_nf     text[];
  v_mix    text[];
  v_wtext  text;
BEGIN
  IF v_kind NOT IN ('DRAW', 'DISCARD', 'ADJUST', 'TRANSFER_OUT') THEN RAISE EXCEPTION 'MESERR:KIND|Loại thao tác bồn không hợp lệ'; END IF;
  IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Lượng lấy ra phải lớn hơn 0'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  PERFORM 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' FOR UPDATE;
  SELECT COALESCE(sum(qty_remaining), 0), count(*) INTO v_total, v_n FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  IF v_qty > v_total THEN
    RAISE EXCEPTION 'MESERR:TANK_SHORT|Bồn % chỉ đang chứa % % (cần %) — khớp lại mức bồn bằng "Điều chỉnh" nếu đồng hồ báo khác', t.code, v_total, t.unit, v_qty;
  END IF;
  -- 22/12 (user chốt): mẻ bị QA LOẠI ⇒ dịch của mẻ ở MỌI bồn chỉ được xả bỏ. Khoá mẻ trước khi đọc (cùng thứ tự bồn → lô → mẻ với mes_tank_qa):
  -- QA loại ở bồn khác cùng lúc với lượt rút thì người đến sau thấy kết luận mới.
  IF v_kind IN ('DRAW', 'TRANSFER_OUT') THEN
    PERFORM 1 FROM production_batch WHERE id IN (SELECT batch_id FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0) ORDER BY id FOR NO KEY UPDATE;
    SELECT array_agg(DISTINCT b.batch_code) INTO v_rejb FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND b.qa_status = 'REJECTED' AND coalesce(l2.qa_status, 'HOLD') <> 'REJECTED';
    IF v_rejb IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:QA_REJECTED|Mẻ % đã bị QA loại — dịch của mẻ còn trong bồn % chỉ được xả bỏ. QA muốn dùng lại: xả các bồn không đạt rồi kết luận Đạt lại ở bồn này', array_to_string(v_rejb, ', '), t.code;
    END IF;
  END IF;
  IF v_kind = 'TRANSFER_OUT' THEN
    SELECT array_agg(DISTINCT b.batch_code) INTO v_rej FROM tank_lot l2 JOIN production_batch b ON b.id = l2.batch_id
     WHERE l2.tank_id = t.id AND l2.status = 'ACTIVE' AND l2.qty_remaining > 0 AND l2.qa_status = 'REJECTED';
    IF v_rej IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:QA_REJECTED|Bồn % đang chứa lô bị QA loại: % — chỉ được xả bỏ (hoặc QA đổi kết luận), không chuyển sang bồn khác', t.code, array_to_string(v_rej, ', ');
    END IF;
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
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR NO KEY UPDATE;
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

CREATE OR REPLACE FUNCTION public.mes_tank_finish(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE t record; v_left numeric; v_note text := nullif(left(btrim(coalesce(p->>'reason', '')), 400), ''); v_run text; v_nf text[];
BEGIN
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR NO KEY UPDATE;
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

CREATE OR REPLACE FUNCTION public.mes_tank_adjust(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  t       record;
  l       record;
  v_level numeric := (p->>'level')::numeric;
  v_total numeric;
  v_delta numeric;
  v_n     integer;
  v_i     integer := 0;
  v_given numeric := 0;
  v_share numeric;
BEGIN
  IF length(btrim(coalesce(p->>'reason', ''))) = 0 THEN RAISE EXCEPTION 'MESERR:REASON|Nhập lý do điều chỉnh'; END IF;
  IF v_level IS NULL OR v_level < 0 THEN RAISE EXCEPTION 'MESERR:QTY|Mức bồn phải là số không âm'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  IF v_level > t.capacity THEN RAISE EXCEPTION 'MESERR:OVER_CAPACITY|Mức % vượt sức chứa bồn (%)', v_level, t.capacity; END IF;
  PERFORM 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' FOR UPDATE;
  SELECT COALESCE(sum(qty_remaining), 0), count(*) INTO v_total, v_n FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  v_delta := v_level - v_total;
  IF v_delta = 0 THEN RETURN jsonb_build_object('content', v_total, 'delta', 0); END IF;
  IF v_delta < 0 THEN
    RETURN mes_tank_take(jsonb_build_object('tank_id', t.id, 'qty', -v_delta, 'kind', 'ADJUST', 'reason', p->>'reason',
                                            'actor_id', p->>'actor_id', 'actor_name', p->>'actor_name'))
           || jsonb_build_object('delta', v_delta);
  END IF;
  IF v_n = 0 THEN RAISE EXCEPTION 'MESERR:TANK_EMPTY|Bồn % đang trống — muốn có hàng thì nạp từ mẻ, không điều chỉnh tăng', t.code; END IF;
  FOR l IN SELECT * FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0 ORDER BY qty_remaining, filled_at, id LOOP
    v_i := v_i + 1;
    v_share := CASE WHEN v_i = v_n THEN v_delta - v_given ELSE round(v_delta * l.qty_remaining / v_total, 3) END;
    CONTINUE WHEN v_share <= 0;
    v_given := v_given + v_share;
    UPDATE tank_lot SET qty_remaining = qty_remaining + v_share, updated_at = now() WHERE id = l.id;
    INSERT INTO tank_movement (id, tank_id, tank_lot_id, batch_id, kind, qty, reason, created_by, created_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, t.id, l.id, l.batch_id, 'ADJUST', v_share, left(btrim(p->>'reason'), 500),
           p->>'actor_id', p->>'actor_name', now(), now());
  END LOOP;
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  RETURN jsonb_build_object('content', v_level, 'delta', v_delta);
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
  PERFORM 1 FROM production_tank WHERE id IN (p->>'from_tank_id', p->>'to_tank_id') ORDER BY id FOR NO KEY UPDATE;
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
  PERFORM 1 FROM production_tank WHERE id IN (p->>'tank_id', v_from) ORDER BY id FOR NO KEY UPDATE;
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

CREATE OR REPLACE FUNCTION public.mes_tank_qa(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE t record; v_st text := p->>'qa_status'; v_note text := nullif(left(btrim(coalesce(p->>'note', '')), 500), ''); v_ids text[]; v_codes text;
BEGIN
  IF v_st NOT IN ('HOLD', 'RELEASED', 'REJECTED') THEN RAISE EXCEPTION 'MESERR:KIND|Kết luận QA không hợp lệ'; END IF;
  IF v_st = 'REJECTED' AND v_note IS NULL THEN RAISE EXCEPTION 'MESERR:REASON|Không đạt phải ghi lý do'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT array_agg(DISTINCT l.batch_id) INTO v_ids FROM tank_lot l WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'MESERR:TANK_EMPTY|Bồn % đang trống — chưa có gì để kết luận', t.code; END IF;
  -- 2/12 QUAY LẠI MỘT BƯỚC: đưa bồn đã có kết luận về "Chờ QA" = gỡ kết luận ⇒ bắt buộc lý do (ghi vào qa_note của mẻ)
  IF v_st = 'HOLD' AND v_note IS NULL AND EXISTS (SELECT 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0 AND qa_status <> 'HOLD') THEN
    RAISE EXCEPTION 'MESERR:REASON|Gỡ kết luận QA của bồn % phải ghi lý do', t.code;
  END IF;
  UPDATE tank_lot SET qa_status = v_st, updated_at = now() WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  -- MES-03 (15/12, rà Gemini nhóm 6 — user để Claude quyết): mẻ nạp NHIỀU bồn ⇒ kết luận của MẺ = kết luận XẤU NHẤT trong các bồn còn dịch
  -- của mẻ (Không đạt > Chờ QA > Đạt), không phải lần bấm cuối. Bản cũ: bồn 2 Không đạt rồi bồn 1 Đạt ⇒ mẻ hiện Đạt.
  -- Ghi chú QA của mẻ chỉ thay khi kết luận của mẻ đi theo lần bấm này (bấm Đạt bồn 1 không xoá lý do Không đạt của bồn 2).
  -- Bồn vẫn rót / chặn theo kết luận của CHÍNH bồn (tank_lot.qa_status) — không đổi.
  PERFORM 1 FROM production_batch WHERE id = ANY(v_ids) ORDER BY id FOR NO KEY UPDATE;   -- 16/12: như mes_batch_sync_qa — hai người chấm hai bồn của một mẻ cùng lúc
  UPDATE production_batch b
     SET qa_status = agg.st,
         qa_note = CASE WHEN agg.st = v_st THEN v_note ELSE b.qa_note END,
         qa_at = now(), qa_by = p->>'actor_id', qa_by_name = p->>'actor_name', updated_at = now()
    FROM (SELECT l.batch_id,
                 CASE WHEN bool_or(l.qa_status = 'REJECTED') THEN 'REJECTED'
                      WHEN bool_or(coalesce(l.qa_status, 'HOLD') = 'HOLD') THEN 'HOLD'
                      ELSE 'RELEASED' END AS st
            FROM tank_lot l
           WHERE l.batch_id = ANY(v_ids) AND l.status = 'ACTIVE' AND l.qty_remaining > 0
           GROUP BY l.batch_id) agg
   WHERE b.id = agg.batch_id;
  SELECT string_agg(batch_code, ', ' ORDER BY batch_code) INTO v_codes FROM production_batch WHERE id = ANY(v_ids);
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  RETURN jsonb_build_object('batches', cardinality(v_ids), 'batch_codes', v_codes, 'qa_status', v_st);
END $function$;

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
  -- đổi loại / ngừng bồn xếp hàng một (trước khoá bồn): phép "chặng còn bồn khác" đọc bồn KHÁC, khoá riêng bồn này không đủ
  IF p ? 'tank_type' OR p ? 'is_active' THEN PERFORM pg_advisory_xact_lock(hashtext('mes_tank_config')); END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR NO KEY UPDATE;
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
    SELECT machine_code INTO v_code FROM packing_runs WHERE tank_id = t.id AND status = 'OPEN' LIMIT 1;
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:RUN_OPEN|Bồn % đang có trang Sổ đóng gói mở (máy %) — đóng hoặc huỷ trang đó trước', t.code, v_code;
    END IF;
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
  PERFORM 1 FROM production_tank WHERE id = ANY(coalesce(v_tanks, '{}'::text[])) ORDER BY id FOR NO KEY UPDATE;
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

CREATE OR REPLACE FUNCTION public.mes_batch_identity(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b       record;
  v_cycle text; v_no integer; v_code text; v_dup text; v_relabel boolean := false; v_period text;
  v_old   text[];
  v_tanks text[];
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_STATUS|Mẻ không còn mở — không đổi được chu kỳ / số mẻ / bồn'; END IF;
  IF EXISTS (SELECT 1 FROM tank_movement mv WHERE mv.batch_id = b.id) THEN
    RAISE EXCEPTION 'MESERR:FILLED|Mẻ đã nạp bồn — mã lô giữ nguyên; muốn đưa sang bồn khác thì dùng "Chuyển bồn" ở trang Bồn';
  END IF;
  v_old   := mes_batch_tanks(b.id);
  v_tanks := CASE WHEN jsonb_typeof(p->'tank_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p->'tank_ids'))
                  WHEN p ? 'tank_id' THEN ARRAY[p->>'tank_id'] ELSE v_old END;
  v_cycle := CASE WHEN p ? 'cycle' THEN upper(btrim(coalesce(p->>'cycle', ''))) ELSE b.cycle END;
  v_no    := CASE WHEN p ? 'batch_no' THEN nullif(p->>'batch_no', '')::integer ELSE b.batch_no END;
  v_period := CASE WHEN p ? 'prod_period' THEN mes_period(p->>'prod_period', b.prod_date) ELSE b.prod_period END;
  IF coalesce(cardinality(v_tanks), 0) = 0 OR v_tanks[1] IS NULL THEN RAISE EXCEPTION 'MESERR:TANK|Chọn bồn cho mẻ'; END IF;
  PERFORM 1 FROM production_tank WHERE id = ANY(v_old || v_tanks) ORDER BY id FOR NO KEY UPDATE;
  IF v_tanks IS DISTINCT FROM v_old THEN
    PERFORM mes_batch_tanks_check(v_tanks, b.warehouse_id, b.material_id, mes_to_liters(b.material_id, b.liters_per_kg, b.planned_qty), b.id, b.route_graph, b.part, b.route_name);
  END IF;
  v_code := mes_batch_code(b.warehouse_id, v_cycle, v_no, v_tanks[1]) || CASE WHEN b.part = 'DICH' THEN '-D' ELSE '' END;
  IF v_code <> b.batch_code OR v_period <> b.prod_period THEN
    SELECT status INTO v_dup FROM production_batch WHERE warehouse_id = b.warehouse_id AND prod_period = v_period AND batch_code = v_code AND id <> b.id;
    IF v_dup IS NOT NULL THEN
      RAISE EXCEPTION 'MESERR:CODE_USED|Tháng % đã có mã lô %', substr(v_period, 6, 2) || '/' || substr(v_period, 1, 4), v_code ||
        CASE WHEN v_dup = 'CANCELLED' THEN ' (mẻ đã huỷ) — chọn số mẻ khác' ELSE ' — chọn số mẻ khác' END;
    END IF;
    v_relabel := b.label_at IS NOT NULL AND v_code <> b.batch_code;   -- chỉ đổi tháng SX thì mã lô giữ nguyên ⇒ tem còn dùng được
  END IF;
  UPDATE production_batch SET prod_period = v_period, cycle = v_cycle, batch_no = v_no, tank_id = v_tanks[1], batch_code = v_code,
         label_ver = CASE WHEN v_code <> b.batch_code AND b.label_ver > 0 THEN b.label_ver + 1 ELSE b.label_ver END,
         label_at = CASE WHEN v_code <> b.batch_code THEN NULL ELSE b.label_at END,
         updated_at = now()
   WHERE id = b.id;
  IF v_tanks IS DISTINCT FROM v_old THEN
    DELETE FROM production_batch_tank WHERE batch_id = b.id;
    INSERT INTO production_batch_tank (batch_id, tank_id, sort_order, created_at, updated_at)
    SELECT b.id, x.t, x.o::int, now(), now() FROM unnest(v_tanks) WITH ORDINALITY x(t, o);
    -- tem đã quét ở bồn không còn thuộc mẻ ⇒ bỏ lượt quét đó (pallet quét lại ở bồn mới)
    DELETE FROM batch_pour_scan WHERE batch_id = b.id AND NOT (tank_id = ANY(v_tanks));
  END IF;
  UPDATE production_tank SET updated_at = now() WHERE id = ANY(v_old || v_tanks);
  RETURN jsonb_build_object('batch_code', v_code, 'old_code', b.batch_code, 'relabel', v_relabel);
END $function$;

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
      ORDER BY id FOR NO KEY UPDATE;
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
  SELECT * INTO t FROM production_tank WHERE id = r.tank_id FOR NO KEY UPDATE;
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

-- ── 6. Quyền mới: ai đang xem / khai công thức thì được xem phiếu mẻ đã đóng ─────────────────────────────────────────────────────
UPDATE public."JobTitle" SET module_permissions = jsonb_set(module_permissions, '{production}', (module_permissions->'production') || '["view_closed"]'::jsonb), updated_at = now()
 WHERE jsonb_typeof(module_permissions->'production') = 'array'
   AND (module_permissions->'production' ? 'view_recipe' OR module_permissions->'production' ? 'manage_recipe')
   AND NOT module_permissions->'production' ? 'view_closed';

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['mes_qa_qty_over_check(text, text, numeric, boolean)', 'mes_batch_close_sync(text, boolean)', 'mes_batch_close_touch()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
