-- ============================================================================
-- QUÉT XUẤT GHI MỘT LẦN (02/01/2027, C241)
-- Cửa quét xuất ghi ba sổ bằng ba lệnh rời: cộng số dòng đơn → ghi lần quét → trừ tồn. Máy chủ bị ngắt ở giữa (đo khi chạy ngày
-- vận hành tại máy) ⇒ dòng đơn báo đủ 13.824 mà chỉ có 9.408 thật sự lên xe, chuyến vẫn hoàn thành. Xoá lần quét, xác nhận nhặt lẻ và ghi
-- tay hàng không tem cùng bệnh. Nay mỗi cửa là một hàm: xong hết hoặc không đổi gì.
-- Thứ tự khoá thống nhất: vị trí → dòng đơn → dòng tồn (cùng chiều với move_pallets_to_location và outbound_release_scans).
-- Trả {"ok":true,…} hoặc {"code":"…"}; mọi kiểm đều nằm TRƯỚC lệnh ghi đầu tiên nên trả mã lỗi là chưa ghi gì.
-- ============================================================================

-- Trạng thái dòng đơn theo tổng đã quét — MỘT luật: còn nhặt lẻ chưa xác nhận thì chưa "đủ".
CREATE OR REPLACE FUNCTION public.outbound_item_status_of(p_item_id text, p_total numeric, p_ordered numeric)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE WHEN p_total <= 0 THEN 'PENDING'
              WHEN p_total >= p_ordered AND NOT EXISTS (
                SELECT 1 FROM "OutboundScanEntry" WHERE item_id = p_item_id AND is_loose_picking AND NOT loose_confirmed) THEN 'COMPLETED'
              ELSE 'IN_PROGRESS' END;
$$;

-- p_expect_total: dòng chia phần theo date tính chỗ trống theo tổng này; tổng đã khác thì trả CHANGED để tính lại.
CREATE OR REPLACE FUNCTION public.outbound_scan_commit(
  p_scan jsonb, p_expect_total numeric DEFAULT NULL, p_move_to text DEFAULT NULL, p_move_by text DEFAULT NULL,
  p_move_date text DEFAULT NULL, p_now text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  s "OutboundScanEntry";
  v_cur numeric; v_ordered numeric; v_total numeric; v_status text; r jsonb; v_move text;
BEGIN
  s := jsonb_populate_record(NULL::"OutboundScanEntry", jsonb_build_object('loose_confirmed', false) || p_scan);
  IF s.cartons_scanned IS NULL OR s.cartons_scanned <= 0 THEN RAISE EXCEPTION 'BAD_QTY'; END IF;
  IF p_move_to IS NOT NULL THEN PERFORM 1 FROM "Location" WHERE id = p_move_to FOR UPDATE; END IF;

  SELECT COALESCE(cartons_scanned, 0), COALESCE(cartons_ordered, 0) INTO v_cur, v_ordered
    FROM "OutboundItem" WHERE id = s.item_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'ITEM_GONE'); END IF;
  -- Cùng pallet quét hai lần vào một dòng (hai máy cùng lúc): kiểm dưới khoá dòng đơn nên không lọt
  IF EXISTS (SELECT 1 FROM "OutboundScanEntry" WHERE item_id = s.item_id AND pallet_code = s.pallet_code
              AND COALESCE(is_loose_picking, false) = COALESCE(s.is_loose_picking, false)) THEN
    RETURN jsonb_build_object('code', 'DUP');
  END IF;
  IF v_cur >= v_ordered THEN RETURN jsonb_build_object('code', 'FULL'); END IF;
  IF v_cur + s.cartons_scanned > v_ordered OR (p_expect_total IS NOT NULL AND v_cur <> p_expect_total) THEN
    RETURN jsonb_build_object('code', 'CHANGED', 'total', v_cur);
  END IF;

  -- Tồn: nhặt lẻ chỉ GIỮ, xuất thẳng thì TRỪ. Hai hàm này tự kiểm dưới khoá và không ghi gì khi từ chối.
  r := CASE WHEN s.is_loose_picking THEN outbound_reserve_exact(s.inventory_entry_id, s.cartons_scanned, p_now)
            ELSE outbound_consume_exact(s.inventory_entry_id, s.cartons_scanned, p_now) END;
  IF NOT COALESCE((r->>'ok')::boolean, false) THEN RETURN jsonb_build_object('code', 'STOCK', 'stock', r); END IF;

  -- Phần dư sang ô khác: hỏng thì huỷ cả lượt (RAISE), người quét chọn ô khác rồi quét lại.
  IF p_move_to IS NOT NULL THEN
    v_move := move_pallets_to_location(ARRAY[s.inventory_entry_id], p_move_to, p_move_by, p_move_date, p_now);
    IF split_part(COALESCE(v_move, ''), '|', 1) <> 'OK' THEN RAISE EXCEPTION 'SCAN_MOVE:%', v_move; END IF;
  END IF;

  INSERT INTO "OutboundScanEntry" SELECT s.*;
  v_total  := v_cur + s.cartons_scanned;
  v_status := CASE WHEN s.is_loose_picking THEN 'IN_PROGRESS' ELSE outbound_item_status_of(s.item_id, v_total, v_ordered) END;
  UPDATE "OutboundItem" SET cartons_scanned = v_total, status = v_status, updated_at = p_now::timestamp WHERE id = s.item_id;
  RETURN jsonb_build_object('ok', true, 'total', v_total, 'status', v_status);
END $$;

-- Xoá một lần quét: xoá sổ + trả tồn / nhả giữ + trừ số dòng đơn.
CREATE OR REPLACE FUNCTION public.outbound_unscan(p_scan_id text, p_item_id text, p_now text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE s "OutboundScanEntry"; v_cur numeric; v_ordered numeric; v_total numeric; v_status text; r jsonb; v_held boolean;
BEGIN
  SELECT COALESCE(cartons_scanned, 0), COALESCE(cartons_ordered, 0) INTO v_cur, v_ordered FROM "OutboundItem" WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'ITEM_GONE'); END IF;
  DELETE FROM "OutboundScanEntry" WHERE id = p_scan_id AND item_id = p_item_id RETURNING * INTO s;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'ALREADY_REMOVED'); END IF;
  v_held := s.is_loose_picking AND NOT s.loose_confirmed;     -- chưa xác nhận: mới giữ, chưa trừ tồn
  IF s.inventory_entry_id IS NOT NULL THEN
    r := outbound_adjust_entry(s.inventory_entry_id, CASE WHEN v_held THEN 0 ELSE s.cartons_scanned END,
                               CASE WHEN v_held THEN -s.cartons_scanned ELSE 0 END, p_now);
  END IF;
  v_total  := v_cur - s.cartons_scanned;
  v_status := outbound_item_status_of(p_item_id, v_total, v_ordered);
  UPDATE "OutboundItem" SET cartons_scanned = v_total, status = v_status, updated_at = p_now::timestamp WHERE id = p_item_id;
  RETURN jsonb_build_object('ok', true, 'total', v_total, 'status', v_status, 'entry_id', s.inventory_entry_id,
                            'clamped', COALESCE((r->>'clamped')::boolean, false));
END $$;

-- Xác nhận nhặt lẻ của một dòng: đánh dấu đã xác nhận + trừ tồn thật + chốt trạng thái dòng.
CREATE OR REPLACE FUNCTION public.outbound_confirm_loose(p_item_id text, p_by text, p_now text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE x record; r jsonb; v_n int := 0; v_cur numeric; v_ordered numeric; v_status text; v_clamped text[] := ARRAY[]::text[];
BEGIN
  SELECT COALESCE(cartons_scanned, 0), COALESCE(cartons_ordered, 0) INTO v_cur, v_ordered FROM "OutboundItem" WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'ITEM_GONE'); END IF;
  FOR x IN
    WITH c AS (
      UPDATE "OutboundScanEntry" SET loose_confirmed = true, loose_confirmed_at = p_now::timestamptz, loose_confirmed_by = p_by, updated_at = p_now::timestamp
       WHERE item_id = p_item_id AND is_loose_picking AND NOT loose_confirmed
      RETURNING inventory_entry_id, cartons_scanned)
    SELECT inventory_entry_id AS eid, sum(cartons_scanned) AS qty, count(*) AS n FROM c GROUP BY 1 ORDER BY 1
  LOOP
    v_n := v_n + x.n;
    CONTINUE WHEN x.eid IS NULL;
    r := outbound_adjust_entry(x.eid, -x.qty, -x.qty, p_now);
    IF COALESCE((r->>'clamped')::boolean, false) THEN v_clamped := v_clamped || x.eid; END IF;
  END LOOP;
  IF v_n = 0 THEN RETURN jsonb_build_object('code', 'NONE'); END IF;
  v_status := outbound_item_status_of(p_item_id, v_cur, v_ordered);
  UPDATE "OutboundItem" SET status = v_status, updated_at = p_now::timestamp WHERE id = p_item_id;
  RETURN jsonb_build_object('ok', true, 'n', v_n, 'total', v_cur, 'status', v_status, 'clamped', to_jsonb(v_clamped));
END $$;

-- Ghi tay số nhặt lẻ của hàng không tem: p_old là số người dùng đang thấy; đã khác thì trả CHANGED.
CREATE OR REPLACE FUNCTION public.outbound_manual_loose(p_scan jsonb, p_existing_id text, p_old numeric, p_now text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE s "OutboundScanEntry"; v_cur numeric; v_ordered numeric; v_row numeric; v_delta numeric; v_total numeric; r jsonb;
BEGIN
  s := jsonb_populate_record(NULL::"OutboundScanEntry", jsonb_build_object('loose_confirmed', false, 'is_loose_picking', true) || p_scan);
  SELECT COALESCE(cartons_scanned, 0), COALESCE(cartons_ordered, 0) INTO v_cur, v_ordered FROM "OutboundItem" WHERE id = s.item_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'ITEM_GONE'); END IF;
  SELECT sum(cartons_scanned) INTO v_row FROM "OutboundScanEntry"
   WHERE item_id = s.item_id AND is_loose_picking AND NOT loose_confirmed AND pallet_code = s.pallet_code
     AND (p_existing_id IS NULL OR id = p_existing_id);
  IF COALESCE(v_row, 0) <> p_old THEN RETURN jsonb_build_object('code', 'CHANGED'); END IF;
  v_delta := s.cartons_scanned - p_old;
  IF v_cur + v_delta > v_ordered AND v_delta > 0 THEN RETURN jsonb_build_object('code', 'CHANGED'); END IF;
  IF v_delta > 0 THEN
    r := outbound_reserve_exact(s.inventory_entry_id, v_delta, p_now);
    IF NOT COALESCE((r->>'ok')::boolean, false) THEN RETURN jsonb_build_object('code', 'STOCK', 'stock', r); END IF;
  ELSIF v_delta < 0 THEN
    PERFORM outbound_adjust_entry(s.inventory_entry_id, 0, v_delta, p_now);
  END IF;
  IF p_existing_id IS NULL THEN
    IF s.cartons_scanned > 0 THEN INSERT INTO "OutboundScanEntry" SELECT s.*; END IF;
  ELSIF s.cartons_scanned = 0 THEN DELETE FROM "OutboundScanEntry" WHERE id = p_existing_id;
  ELSE UPDATE "OutboundScanEntry" SET cartons_scanned = s.cartons_scanned, updated_at = p_now::timestamp WHERE id = p_existing_id;
  END IF;
  v_total := v_cur + v_delta;
  IF v_delta <> 0 THEN
    UPDATE "OutboundItem" SET cartons_scanned = v_total, status = CASE WHEN v_total = 0 THEN 'PENDING' ELSE 'IN_PROGRESS' END,
           updated_at = p_now::timestamp WHERE id = s.item_id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'total', v_total);
END $$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY['outbound_item_status_of(text, numeric, numeric)', 'outbound_scan_commit(jsonb, numeric, text, text, text, text)',
    'outbound_unscan(text, text, text)', 'outbound_confirm_loose(text, text, text)', 'outbound_manual_loose(jsonb, text, numeric, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
