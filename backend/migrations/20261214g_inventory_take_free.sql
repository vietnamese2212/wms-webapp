-- ST-05 (14/12, rà Gemini): Tách pallet trừ pallet gốc bằng CAS tự viết trong controller, tự tính status
-- (`newRemaining < imported ? 'PARTIAL' : giữ`) ⇒ đè LOOSE_PICKING, để gốc tách hết thành PARTIAL thay vì
-- EXPORTED; và trừ SAU khi đã chèn pallet con ⇒ giữa hai bước (hoặc khi hàm chết giữa chừng) tồn bị thổi
-- phồng bằng hàng ma.
--
-- Hàm mới: khoá dòng gốc, kiểm còn trống (tồn − đang giữ ≥ số lấy) DƯỚI khoá, trừ tồn, status qua
-- inventory_entry_status (cùng luật mọi cửa ghi tồn). Controller gọi hàm này TRƯỚC khi chèn pallet con;
-- chèn con thất bại thì cộng trả qua outbound_adjust_entry.
BEGIN;

CREATE OR REPLACE FUNCTION public.inventory_take_free(p_entry_id text, p_qty numeric, p_now text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE
  v_rem numeric; v_res numeric; v_imp numeric; v_cur text; v_new numeric; v_status text;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN RETURN jsonb_build_object('bad_qty', true); END IF;
  SELECT coalesce(cartons_remaining, 0), coalesce(cartons_reserved, 0), coalesce(cartons_imported, 0), status
    INTO v_rem, v_res, v_imp, v_cur
    FROM "InventoryEntry" WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('missing', true); END IF;
  IF v_cur NOT IN ('IN_STOCK', 'PARTIAL', 'LOOSE_PICKING', 'QUARANTINE') THEN
    RETURN jsonb_build_object('blocked', 'STATUS', 'status', v_cur);
  END IF;
  IF v_rem - v_res < p_qty THEN
    RETURN jsonb_build_object('short', true, 'available', greatest(0, v_rem - v_res));
  END IF;
  v_new := v_rem - p_qty;
  v_status := inventory_entry_status(v_cur, v_new, v_imp, v_res);
  UPDATE "InventoryEntry"
     SET cartons_remaining = v_new, status = v_status, updated_at = p_now::timestamp
   WHERE id = p_entry_id;
  RETURN jsonb_build_object('ok', true, 'remaining', v_new, 'status', v_status);
END $$;

REVOKE ALL ON FUNCTION public.inventory_take_free(text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_take_free(text, numeric, text) TO service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
