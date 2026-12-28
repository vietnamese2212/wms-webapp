-- MES — CẶP TỶ LỆ NGUYÊN LIỆU (28/12/2026)
-- User: "mã 410000001 BTP sữa nền khi nhập vào là 1000 thì theo tỷ lệ mã 210000281 Sữa bột gầy ra 900 luôn, config trong MES cài đặt theo kiểu
-- cặp tỷ lệ, chỉnh tự do theo phiếu". Bốn quyết định user chốt 28/12:
--   1. CHUNG + RIÊNG: btp_id NULL = áp cho mọi mã bán thành phẩm của kho; btp_id có = riêng mã đó. RIÊNG THẮNG THEO MÃ ĐÍCH: mã BTP có dòng
--      riêng cho mã đích nào thì mã đích đó bỏ hết dòng chung, chỉ tính theo dòng riêng.
--   2. MỘT CHIỀU: số mã gốc ra số mã đích, không ngược lại.
--   3. CỘNG TỪ NHIỀU MÃ: nhiều dòng cùng mã đích ⇒ cộng các phần.
--   4. Số QA đã sửa tay thì giữ (luật ở form, frontend/src/utils/mesRatio.ts).
-- Bảng này chỉ nuôi việc ĐIỀN SẴN số trong form của mẻ "QA nhập số". Mẻ lưu số thật vào phiếu của nó ⇒ sửa cặp tỷ lệ không đổi mẻ cũ.
-- Tỷ lệ cũng là công thức ⇒ cửa đọc đòi quyền Xem công thức / Khai định mức / QA duyệt phiếu (routes/wms.ts), không đi chung GET settings.
BEGIN;

CREATE TABLE IF NOT EXISTS public.production_material_ratio (
  id              text PRIMARY KEY,
  warehouse_id    text NOT NULL REFERENCES public."Warehouse"(id) ON DELETE CASCADE,
  btp_id          text REFERENCES public."Material"(id) ON DELETE CASCADE,
  source_id       text NOT NULL REFERENCES public."Material"(id) ON DELETE CASCADE,
  target_id       text NOT NULL REFERENCES public."Material"(id) ON DELETE CASCADE,
  source_qty      numeric NOT NULL CHECK (source_qty > 0),
  target_qty      numeric NOT NULL CHECK (target_qty > 0),
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT production_material_ratio_self_chk CHECK (source_id <> target_id AND target_id IS DISTINCT FROM btp_id),
  CONSTRAINT production_material_ratio_pair_uq UNIQUE NULLS NOT DISTINCT (warehouse_id, btp_id, source_id, target_id)
);
ALTER TABLE public.production_material_ratio ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.production_material_ratio FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.production_material_ratio TO service_role;

-- Mã nằm trong VÒNG (A ra B, B ra A…) của bộ tỷ lệ đang áp — xét bộ chung và bộ của TỪNG mã BTP có dòng riêng. NULL = không có vòng.
CREATE OR REPLACE FUNCTION public.mes_ratio_loop(p_wh text) RETURNS text
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  WITH RECURSIVE r AS (
    SELECT btp_id, source_id, target_id FROM production_material_ratio WHERE warehouse_id = p_wh
  ), scopes AS (
    SELECT NULL::text AS btp UNION SELECT btp_id FROM r WHERE btp_id IS NOT NULL
  ), eff AS (
    SELECT s.btp, r.source_id, r.target_id
      FROM scopes s JOIN r ON r.btp_id IS NOT DISTINCT FROM s.btp
        OR (r.btp_id IS NULL AND NOT EXISTS (SELECT 1 FROM r o WHERE o.btp_id = s.btp AND o.target_id = r.target_id))
     WHERE r.source_id IS DISTINCT FROM s.btp   -- mã BTP của mẻ lấy lượng mẻ, không lấy từ dòng nào
  ), walk AS (
    SELECT btp, source_id AS start_id, target_id AS cur FROM eff
    UNION
    SELECT w.btp, w.start_id, e.target_id FROM walk w JOIN eff e ON e.btp IS NOT DISTINCT FROM w.btp AND e.source_id = w.cur
  )
  SELECT string_agg(DISTINCT m.material_code, ', ') FROM walk w JOIN "Material" m ON m.id = w.start_id WHERE w.start_id = w.cur
$f$;

-- Thêm (id trống) / sửa một cặp. Khoá theo kho: hai người khai cùng lúc không tạo được vòng hay trùng cặp.
CREATE OR REPLACE FUNCTION public.mes_material_ratio_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE
  v_id text := nullif(p->>'id', ''); v_wh text := p->>'warehouse_id'; v_btp text := nullif(p->>'btp_id', '');
  v_src text := p->>'source_id'; v_tgt text := p->>'target_id';
  v_sq numeric := (p->>'source_qty')::numeric; v_tq numeric := (p->>'target_qty')::numeric;
  v_loop text; m record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('mes_ratio:' || v_wh));
  IF v_sq IS NULL OR v_sq <= 0 OR v_tq IS NULL OR v_tq <= 0 THEN RAISE EXCEPTION 'MESERR:QTY|Hai số của cặp tỷ lệ phải lớn hơn 0'; END IF;
  IF v_src = v_tgt THEN RAISE EXCEPTION 'MESERR:SELF|Mã gốc và mã đích phải khác nhau'; END IF;
  IF v_tgt = v_btp THEN RAISE EXCEPTION 'MESERR:SELF|Mã đích trùng mã bán thành phẩm của mẻ — mẻ không cấp chính nó'; END IF;
  IF (SELECT count(*) FROM "Material" WHERE id IN (v_src, v_tgt)) <> 2 THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Có mã hàng không còn trong danh mục'; END IF;
  IF v_btp IS NOT NULL THEN
    SELECT material_code, is_semi_finished INTO m FROM "Material" WHERE id = v_btp;
    IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mã bán thành phẩm'; END IF;
    IF m.is_semi_finished IS NOT TRUE THEN RAISE EXCEPTION 'MESERR:KIND|Mã % không phải bán thành phẩm — "Riêng một mã" chỉ khai cho mã bán thành phẩm', m.material_code; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM production_material_ratio WHERE warehouse_id = v_wh AND btp_id IS NOT DISTINCT FROM v_btp AND source_id = v_src AND target_id = v_tgt AND id IS DISTINCT FROM v_id) THEN
    RAISE EXCEPTION 'MESERR:DUPLICATE|Cặp này đã khai rồi — sửa dòng đang có';
  END IF;
  IF v_id IS NULL THEN
    IF (SELECT count(*) FROM production_material_ratio WHERE warehouse_id = v_wh) >= 500 THEN RAISE EXCEPTION 'MESERR:BAD_INPUT|Một kho khai tối đa 500 cặp tỷ lệ'; END IF;
    v_id := gen_random_uuid()::text;
    INSERT INTO production_material_ratio (id, warehouse_id, btp_id, source_id, target_id, source_qty, target_qty, updated_by_name, created_at, updated_at)
    VALUES (v_id, v_wh, v_btp, v_src, v_tgt, v_sq, v_tq, p->>'actor_name', now(), now());
  ELSE
    UPDATE production_material_ratio SET btp_id = v_btp, source_id = v_src, target_id = v_tgt, source_qty = v_sq, target_qty = v_tq,
           updated_by_name = p->>'actor_name', updated_at = now()
     WHERE id = v_id AND warehouse_id = v_wh;
    IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Cặp tỷ lệ này vừa bị người khác xóa'; END IF;
  END IF;
  v_loop := mes_ratio_loop(v_wh);
  IF v_loop IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MISMATCH|Các cặp tỷ lệ tạo thành vòng (%): mã này tính ra mã kia rồi tính ngược lại. Tỷ lệ chỉ tính một chiều', v_loop; END IF;
  RETURN jsonb_build_object('id', v_id);
END $f$;

-- Xóa một cặp. Bỏ dòng RIÊNG làm dòng CHUNG của mã đích đó áp trở lại ⇒ cũng phải xét vòng.
CREATE OR REPLACE FUNCTION public.mes_material_ratio_delete(p_id text, p_wh text) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE v_loop text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('mes_ratio:' || p_wh));
  DELETE FROM production_material_ratio WHERE id = p_id AND warehouse_id = p_wh;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Cặp tỷ lệ này đã được xóa'; END IF;
  v_loop := mes_ratio_loop(p_wh);
  IF v_loop IS NOT NULL THEN RAISE EXCEPTION 'MESERR:MISMATCH|Xóa dòng riêng này thì tỷ lệ chung áp trở lại và tạo thành vòng (%) — sửa dòng chung trước', v_loop; END IF;
  RETURN jsonb_build_object('id', p_id);
END $f$;

REVOKE ALL ON FUNCTION public.mes_ratio_loop(text), public.mes_material_ratio_save(jsonb), public.mes_material_ratio_delete(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_ratio_loop(text), public.mes_material_ratio_save(jsonb), public.mes_material_ratio_delete(text, text) TO service_role;

-- realtime: event trigger tự gắn khi tạo bảng (20260902b); DB nào chưa có event trigger thì gắn tay
DO $rt$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_wms_notify' AND tgrelid = 'public.production_material_ratio'::regclass) THEN
    CREATE TRIGGER trg_wms_notify AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.production_material_ratio FOR EACH STATEMENT EXECUTE FUNCTION public.wms_notify_change();
  END IF;
END $rt$;

COMMIT;
NOTIFY pgrst, 'reload schema';
