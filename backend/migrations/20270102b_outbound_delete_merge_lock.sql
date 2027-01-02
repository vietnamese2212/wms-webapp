-- ============================================================================
-- 02/01/2027 (chạy ngày vận hành tại máy)
-- C242 KẸT KHOÁ CHÉO: dồn pallet khoá tồn → ô (qua khoá ngoại), chuyển vị trí khoá ô → tồn ⇒ hai người làm cùng lúc vào một ô, một người nhận
-- lỗi 500. Nay mọi hàm đổi ô khoá Ô TRƯỚC, tồn sau.
-- C241: xoá dòng hàng đã soạn = trả tồn + xoá trong MỘT giao dịch. Trước đó trả tồn xong mới xoá; lượt nhặt lẻ chen vào giữa bị xoá theo
-- dây chuyền mà số giữ chỗ nằm lại trên pallet vĩnh viễn.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.outbound_delete_deliveries(p_do_ids text[], p_now text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r jsonb; v_n int;
BEGIN
  -- khoá DO: không ai thêm được dòng mới vào giữa; khoá dòng hàng do outbound_release_scans giữ tới hết giao dịch
  PERFORM 1 FROM "OutboundDelivery" WHERE id = ANY (p_do_ids) ORDER BY id FOR UPDATE;
  r := outbound_release_scans(ARRAY(SELECT id FROM "OutboundItem" WHERE do_id = ANY (p_do_ids) ORDER BY id), p_now);
  DELETE FROM "OutboundItem" WHERE do_id = ANY (p_do_ids);
  DELETE FROM "OutboundDelivery" WHERE id = ANY (p_do_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN r || jsonb_build_object('deleted', v_n);
END $$;
REVOKE ALL ON FUNCTION public.outbound_delete_deliveries(text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_delete_deliveries(text[], text) TO service_role;

-- Bỏ dòng hàng khỏi chuyến (sửa chuyến, nạp lại kế hoạch): chỉ xoá khi CHƯA AI ĐỤNG, kiểm dưới khoá. Đã quét / soạn thì không xoá dòng nào.
CREATE OR REPLACE FUNCTION public.outbound_delete_untouched_items(p_item_ids text[])
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_t int; v_n int;
BEGIN
  PERFORM 1 FROM "OutboundItem" WHERE id = ANY (p_item_ids) ORDER BY id FOR UPDATE;
  SELECT count(*) INTO v_t FROM "OutboundItem" i WHERE i.id = ANY (p_item_ids)
     AND (i.cartons_scanned > 0 OR EXISTS (SELECT 1 FROM "OutboundScanEntry" s WHERE s.item_id = i.id));
  IF v_t > 0 THEN RETURN jsonb_build_object('touched', v_t); END IF;
  DELETE FROM "OutboundItem" WHERE id = ANY (p_item_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('touched', 0, 'deleted', v_n);
END $$;
REVOKE ALL ON FUNCTION public.outbound_delete_untouched_items(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_delete_untouched_items(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.pallet_merge_apply(p_target_id text, p_child_ids text[], p_expected_parents text[], p_location_id text, p_update_date text, p_now text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_active constant text[] := ARRAY['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING'];
  v_t record; v_t_wh text; v_c record; v_i int; v_n int;
BEGIN
  IF p_child_ids IS NULL OR cardinality(p_child_ids) = 0 THEN RETURN jsonb_build_object('ok', true, 'updated', 0); END IF;
  -- Ô trước, tồn sau — cùng chiều với move_pallets_to_location
  PERFORM 1 FROM "Location" WHERE id = p_location_id FOR UPDATE;
  PERFORM 1 FROM "InventoryEntry" WHERE id = ANY (p_child_ids || p_target_id) ORDER BY id FOR UPDATE;

  SELECT e.id, e.pallet_code, e.status, e.parent_pallet_code, e.location_id, coalesce(l.warehouse_id, e.warehouse_id) AS wh
    INTO v_t FROM "InventoryEntry" e LEFT JOIN "Location" l ON l.id = e.location_id WHERE e.id = p_target_id;
  IF NOT FOUND OR NOT (v_t.status = ANY (v_active)) OR v_t.parent_pallet_code IS NOT NULL
     OR v_t.location_id IS DISTINCT FROM p_location_id THEN
    RETURN jsonb_build_object('conflict', 'TARGET', 'code', v_t.pallet_code);
  END IF;
  v_t_wh := v_t.wh;

  FOR v_i IN 1 .. cardinality(p_child_ids) LOOP
    SELECT e.id, e.pallet_code, e.status, e.parent_pallet_code INTO v_c FROM "InventoryEntry" e WHERE e.id = p_child_ids[v_i];
    IF NOT FOUND OR NOT (v_c.status = ANY (v_active))
       OR v_c.parent_pallet_code IS DISTINCT FROM p_expected_parents[v_i] THEN
      RETURN jsonb_build_object('conflict', 'CHILD', 'code', coalesce(v_c.pallet_code, p_child_ids[v_i]));
    END IF;
    IF EXISTS (
      SELECT 1 FROM "InventoryEntry" k LEFT JOIN "Location" kl ON kl.id = k.location_id
       WHERE k.parent_pallet_code = v_c.pallet_code AND k.status = ANY (v_active)
         AND coalesce(kl.warehouse_id, k.warehouse_id) IS NOT DISTINCT FROM v_t_wh
    ) THEN
      RETURN jsonb_build_object('conflict', 'HEAD', 'code', v_c.pallet_code);
    END IF;
  END LOOP;

  -- 22/12 (gói QA 88): pallet con ĐÃ XUẤT HẾT vẫn ghi "con của" tem sắp trở thành con. Xoá lượt quét của nó là nó sống lại dưới một tem không
  -- còn là đầu nhóm ⇒ nhóm hai tầng. Nhóm cũ không còn hàng nên gỡ liên kết luôn; vết dồn vẫn nằm ở "PalletOperation".
  UPDATE "InventoryEntry" k SET parent_pallet_code = NULL, updated_at = p_now::timestamp
    FROM "InventoryEntry" c
   WHERE c.id = ANY (p_child_ids) AND k.parent_pallet_code = c.pallet_code AND NOT (k.status = ANY (v_active))
     AND k.warehouse_id IS NOT DISTINCT FROM c.warehouse_id;

  UPDATE "InventoryEntry"
     SET parent_pallet_code = v_t.pallet_code, location_id = v_t.location_id,
         update_date = p_update_date::timestamp, updated_at = p_now::timestamp
   WHERE id = ANY (p_child_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'updated', v_n);
END $function$;


NOTIFY pgrst, 'reload schema';
