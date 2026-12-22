-- DỒN PALLET: gỡ liên kết của pallet con đã xuất hết khỏi tem sắp thành con (nhóm chỉ một tầng). Thân hàm = 20261222i + một câu UPDATE.
BEGIN;

CREATE OR REPLACE FUNCTION public.pallet_merge_apply(
  p_target_id text, p_child_ids text[], p_expected_parents text[],
  p_location_id text, p_update_date text, p_now text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE
  v_active constant text[] := ARRAY['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING'];
  v_t record; v_t_wh text; v_c record; v_i int; v_n int;
BEGIN
  IF p_child_ids IS NULL OR cardinality(p_child_ids) = 0 THEN RETURN jsonb_build_object('ok', true, 'updated', 0); END IF;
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
END $$;

REVOKE ALL ON FUNCTION public.pallet_merge_apply(text, text[], text[], text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pallet_merge_apply(text, text[], text[], text, text, text) TO service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
