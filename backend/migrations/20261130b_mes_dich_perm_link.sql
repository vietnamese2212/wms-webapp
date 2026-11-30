-- MES 30/11 (b) — user: "chức năng ở MES này thì có admin và Phó phòng QA, Trưởng phòng QA làm được thôi" + làm nốt phần chưa làm.
--   1. QUYỀN MỚI production.manage_dich "Khai mã dịch · quy đổi lít · mã yêu cầu mẻ dịch": cửa ghi riêng ở Sản xuất
--      (POST/PUT /wms/production/btp/…, /dich-codes/…), cửa Mã hàng (form) không còn nhận 4 trường này. Cấp cho Phó phòng QA và
--      Trưởng phòng QA (chức danh hiện mang tên "QA Manager"); superadmin có sẵn mọi quyền.
--   2. Hàm mes_batch_link_parent: GẮN một mẻ dịch đang đứng riêng vào một mẻ BTP (hoặc gỡ ra) SAU khi đã mở — cùng luật với lúc mở kèm.
-- Chạy lại được (idempotent).

-- ═══ 1. QUYỀN ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
UPDATE "JobTitle"
   SET module_permissions = jsonb_set(module_permissions, '{production}', (module_permissions->'production') || '["manage_dich"]'::jsonb),
       updated_at = now()
 WHERE jsonb_typeof(module_permissions->'production') = 'array'
   AND name IN ('Phó phòng QA', 'Trưởng phòng QA', 'QA Manager')
   AND NOT ((module_permissions->'production') ? 'manage_dich');

-- ═══ 2. GẮN / GỠ MẺ DỊCH ⇄ MẺ BTP ═══════════════════════════════════════════════════════════════════════════════════════════
-- p: batch_id (mẻ dịch) · parent_batch_id (mẻ BTP; rỗng = gỡ ra đứng riêng) · actor_name
-- Khoá mẻ BTP trước rồi mới khoá mẻ dịch (cùng thứ tự với mes_batch_create / mes_batch_cancel ⇒ không khoá chéo).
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
  SELECT c.batch_code INTO v_other FROM production_batch c WHERE c.parent_batch_id = pb.id AND c.status <> 'CANCELLED' AND c.id <> b.id LIMIT 1;
  IF v_other IS NOT NULL THEN RAISE EXCEPTION 'MESERR:HAS_DICH|Mẻ % đã có mẻ dịch %', pb.batch_code, v_other; END IF;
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
REVOKE ALL ON FUNCTION public.mes_batch_link_parent(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_batch_link_parent(jsonb) TO service_role;
