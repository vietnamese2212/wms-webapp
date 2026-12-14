-- OUT-02 (14/12, rà Gemini): hai cửa GIỮ hàng nhặt lẻ (quét tem chế độ nhặt lẻ · nhập tay hàng không tem) đọc
-- "còn trống = tồn − đang giữ" ở backend rồi mới gọi `outbound_adjust_entry(Δgiữ)` — hàm đó cộng mù và chỉ kẹp về 0.
-- Hai người giữ cùng một pallet cùng lúc đều thấy đủ ⇒ đang giữ vượt tồn. Hàm mới kiểm LẠI dưới khoá dòng:
-- trạng thái còn lấy được, không bị QA giữ, và tồn − đang giữ ≥ số cần giữ. Thiếu thì KHÔNG ghi, trả số còn trống.
BEGIN;

CREATE OR REPLACE FUNCTION public.outbound_reserve_exact(p_entry_id text, p_qty numeric, p_now text)
RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE
  v_remaining numeric;
  v_reserved  numeric;
  v_imported  numeric;
  v_cur       text;
  v_qa        text;
  v_new_res   numeric;
  v_status    text;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RETURN jsonb_build_object('error', 'BAD_QTY');
  END IF;
  SELECT COALESCE(cartons_remaining, 0), COALESCE(cartons_reserved, 0), COALESCE(cartons_imported, 0), status, qa_status_id
    INTO v_remaining, v_reserved, v_imported, v_cur, v_qa
  FROM "InventoryEntry" WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('missing', true);
  END IF;
  IF v_cur NOT IN ('IN_STOCK', 'PARTIAL', 'LOOSE_PICKING') THEN
    RETURN jsonb_build_object('blocked', 'STATUS', 'status', v_cur);
  END IF;
  IF qa_is_hold(v_qa) THEN
    RETURN jsonb_build_object('blocked', 'QA');
  END IF;
  IF v_remaining - v_reserved < p_qty - 1e-9 THEN
    RETURN jsonb_build_object('short', true, 'available', GREATEST(0, v_remaining - v_reserved));
  END IF;
  v_new_res := v_reserved + p_qty;
  v_status  := inventory_entry_status(v_cur, v_remaining, v_imported, v_new_res);
  UPDATE "InventoryEntry"
     SET cartons_reserved = v_new_res, status = v_status, updated_at = p_now::timestamp
   WHERE id = p_entry_id;
  RETURN jsonb_build_object('ok', true, 'remaining', v_remaining, 'reserved', v_new_res, 'status', v_status);
END $$;

REVOKE ALL ON FUNCTION public.outbound_reserve_exact(text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_reserve_exact(text, numeric, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
