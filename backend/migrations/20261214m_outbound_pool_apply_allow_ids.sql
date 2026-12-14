-- OUT-10 (14/12, rà Gemini nhóm 2): "Lưu thủ công" / "Xuất luôn" hàng không tem trừ tồn gộp mà không xét mức %Date của dòng đơn —
-- đơn chốt ≥ 80 % vẫn trừ được dòng tồn còn 10 %. Cửa quét QR đã chặn từ 20/09 (dateRuleBelowError); cửa tồn gộp thì mù.
-- Backend lọc dòng tồn theo luật date (palletMeetsDateRule — một nguồn) rồi gửi DANH SÁCH ĐƯỢC LẤY. p_order_ids cũ chỉ để SẮP THỨ TỰ
-- (dòng ngoài danh sách vẫn bị lấy sau cùng), nên cần tham số riêng: p_allow_ids — khác NULL thì CHỈ các dòng trong danh sách được trừ.
-- Chỉ chiều TRỪ bị ảnh hưởng (eligible); chiều HOÀN trả theo sổ như cũ. NULL = hành vi cũ (mọi cửa không gửi tham số này không đổi).
-- Thêm tham số = chữ ký mới ⇒ DROP bản 10 tham số rồi tạo lại (để cả hai thì PostgREST báo mơ hồ). Thân hàm khác 20261214i đúng một điều kiện.
BEGIN;

DROP FUNCTION IF EXISTS public.outbound_pool_apply(text, text, text, text, numeric, text, text, boolean, boolean, text[]);

CREATE FUNCTION public.outbound_pool_apply(p_item_id text, p_material_code text, p_warehouse_id text, p_mode text, p_new_qty numeric, p_item_status text, p_chosen_date text DEFAULT NULL::text, p_claim_only_pending boolean DEFAULT false, p_touch_pool boolean DEFAULT true, p_order_ids text[] DEFAULT NULL::text[], p_allow_ids text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_now   timestamp := (now() AT TIME ZONE 'UTC');
  v_old   numeric;
  v_status text;
  v_delta numeric;
  v_pool  RECORD;
  v_row   RECORD;
  v_total numeric := 0;
  v_need  numeric;
  v_take  numeric;
  v_entry text := NULL;
  v_scan_id text;
  v_has_rows boolean := false;
  v_hit   int;
BEGIN
  SELECT cartons_scanned, status INTO v_old, v_status
  FROM "OutboundItem" WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'NOT_FOUND'); END IF;
  IF p_claim_only_pending AND v_status = 'COMPLETED' THEN
    RETURN jsonb_build_object('outcome', 'CLAIM_LOST');
  END IF;

  v_old   := COALESCE(v_old, 0);
  v_delta := p_new_qty - v_old;

  IF p_touch_pool AND v_delta <> 0 THEN
    CREATE TEMP TABLE IF NOT EXISTS _pool_rows_v2(
      id text, remaining numeric, imported numeric, reserved numeric, status text, eligible boolean, ord int) ON COMMIT DROP;
    TRUNCATE _pool_rows_v2;
    INSERT INTO _pool_rows_v2
    SELECT locked.id, COALESCE(locked.cartons_remaining, 0), COALESCE(locked.cartons_imported, 0), COALESCE(locked.cartons_reserved, 0),
           locked.status,
           (locked.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING') AND NOT qa_is_hold(locked.qa_status_id)
            AND (p_allow_ids IS NULL OR locked.id = ANY (p_allow_ids))),
           row_number() OVER (ORDER BY array_position(p_order_ids, locked.id) NULLS LAST, locked.production_date ASC NULLS LAST, locked.id)::int
    FROM (
      SELECT e.id, e.cartons_remaining, e.cartons_imported, e.cartons_reserved, e.status, e.qa_status_id, e.production_date
      FROM "InventoryEntry" e
      WHERE e.pallet_code = p_material_code AND e.warehouse_id = p_warehouse_id
        AND (p_mode <> 'QTY_DATE' OR p_chosen_date IS NULL
             OR to_char(e.production_date, 'YYYY-MM-DD') = p_chosen_date)
      FOR UPDATE OF e
    ) locked;
    SELECT COALESCE(SUM(GREATEST(remaining - reserved, 0)) FILTER (WHERE eligible), 0), COUNT(*) > 0 INTO v_total, v_has_rows FROM _pool_rows_v2;

    IF v_delta > 0 THEN
      -- TRỪ TỒN — mỗi dòng tồn bị trừ có dòng sổ quét riêng
      IF NOT v_has_rows THEN
        IF p_mode IN ('QTY', 'QTY_DATE') THEN
          RETURN jsonb_build_object('outcome', 'INSUFFICIENT', 'available', 0);
        END IF;
        -- NONE/khác: không theo dõi tồn mã này — sổ giữ một dòng không trỏ dòng tồn
        UPDATE "OutboundScanEntry" SET cartons_scanned = cartons_scanned + v_delta, updated_at = v_now
         WHERE id = (SELECT id FROM "OutboundScanEntry" WHERE item_id = p_item_id AND inventory_entry_id IS NULL
                      AND NOT coalesce(is_loose_picking, false) ORDER BY created_at LIMIT 1);
        GET DIAGNOSTICS v_hit = ROW_COUNT;
        IF v_hit = 0 THEN
          INSERT INTO "OutboundScanEntry"(id, item_id, inventory_entry_id, pallet_code, cartons_scanned,
            is_loose_picking, scanned_at, created_at, updated_at)
          VALUES (gen_random_uuid()::text, p_item_id, NULL, p_material_code, v_delta, false, v_now, v_now, v_now);
        END IF;
      ELSIF v_total < v_delta THEN
        RETURN jsonb_build_object('outcome', 'INSUFFICIENT', 'available', v_total);
      ELSE
        v_need := v_delta;
        FOR v_pool IN
          SELECT * FROM _pool_rows_v2 WHERE eligible AND remaining - reserved > 0
          ORDER BY CASE WHEN p_order_ids IS NOT NULL OR p_mode = 'QTY_DATE' THEN ord END ASC NULLS LAST,
                   CASE WHEN p_order_ids IS NULL AND p_mode IS DISTINCT FROM 'QTY_DATE' THEN remaining END DESC NULLS LAST,
                   ord
        LOOP
          EXIT WHEN v_need <= 0;
          v_take := LEAST(v_need, v_pool.remaining - v_pool.reserved);
          UPDATE "InventoryEntry" SET
            cartons_remaining = cartons_remaining - v_take,
            status = inventory_entry_status(status, cartons_remaining - v_take, cartons_imported, cartons_reserved),
            updated_at = v_now
          WHERE id = v_pool.id;
          UPDATE "OutboundScanEntry" SET cartons_scanned = cartons_scanned + v_take, scanned_at = v_now, updated_at = v_now
           WHERE id = (SELECT id FROM "OutboundScanEntry" WHERE item_id = p_item_id AND inventory_entry_id = v_pool.id
                        AND NOT coalesce(is_loose_picking, false) ORDER BY created_at LIMIT 1);
          GET DIAGNOSTICS v_hit = ROW_COUNT;
          IF v_hit = 0 THEN
            INSERT INTO "OutboundScanEntry"(id, item_id, inventory_entry_id, pallet_code, cartons_scanned,
              is_loose_picking, scanned_at, created_at, updated_at)
            VALUES (gen_random_uuid()::text, p_item_id, v_pool.id, p_material_code, v_take, false, v_now, v_now, v_now);
          END IF;
          v_need := v_need - v_take;
          IF v_entry IS NULL THEN v_entry := v_pool.id; END IF;
        END LOOP;
      END IF;
    ELSE
      -- HOÀN |v_delta| — trả ngược theo sổ: dòng ghi sau trả trước, về ĐÚNG dòng tồn đã trừ
      v_need := -v_delta;
      FOR v_row IN
        SELECT id, inventory_entry_id, cartons_scanned FROM "OutboundScanEntry"
         WHERE item_id = p_item_id AND NOT coalesce(is_loose_picking, false) AND cartons_scanned > 0
         ORDER BY scanned_at DESC NULLS LAST, created_at DESC, id DESC
         FOR UPDATE
      LOOP
        EXIT WHEN v_need <= 0;
        v_take := LEAST(v_need, v_row.cartons_scanned);
        IF v_row.inventory_entry_id IS NOT NULL THEN
          UPDATE "InventoryEntry" SET
            cartons_remaining = cartons_remaining + v_take,
            status = inventory_entry_status(status, cartons_remaining + v_take, cartons_imported, cartons_reserved),
            updated_at = v_now
          WHERE id = v_row.inventory_entry_id AND pallet_code = p_material_code AND warehouse_id = p_warehouse_id;
          GET DIAGNOSTICS v_hit = ROW_COUNT;
          IF v_hit = 0 THEN
            -- dòng tồn đã mất (xoá / đổi kho): trả theo luật cũ ở dưới
            CONTINUE;
          END IF;
          IF v_entry IS NULL THEN v_entry := v_row.inventory_entry_id; END IF;
        END IF;
        IF v_row.cartons_scanned - v_take <= 0 THEN
          DELETE FROM "OutboundScanEntry" WHERE id = v_row.id;
        ELSE
          UPDATE "OutboundScanEntry" SET cartons_scanned = cartons_scanned - v_take, updated_at = v_now WHERE id = v_row.id;
        END IF;
        v_need := v_need - v_take;
      END LOOP;
      -- Còn dư mà sổ không chỉ được dòng tồn nào (sổ cũ lệch) ⇒ luật cũ: dòng còn tồn đầu tiên
      IF v_need > 0 AND v_has_rows THEN
        SELECT id INTO v_scan_id FROM _pool_rows_v2 ORDER BY (remaining > 0) DESC, ord ASC LIMIT 1;
        UPDATE "InventoryEntry" SET
          cartons_remaining = cartons_remaining + v_need,
          status = inventory_entry_status(status, cartons_remaining + v_need, cartons_imported, cartons_reserved),
          updated_at = v_now
        WHERE id = v_scan_id;
        IF v_entry IS NULL THEN v_entry := v_scan_id; END IF;
        -- sổ: bớt nốt phần dư ở các dòng còn số (dòng trỏ dòng tồn đã mất)
        FOR v_row IN
          SELECT id, cartons_scanned FROM "OutboundScanEntry"
           WHERE item_id = p_item_id AND NOT coalesce(is_loose_picking, false) AND cartons_scanned > 0
           ORDER BY scanned_at DESC NULLS LAST, created_at DESC, id DESC
        LOOP
          EXIT WHEN v_need <= 0;
          v_take := LEAST(v_need, v_row.cartons_scanned);
          IF v_row.cartons_scanned - v_take <= 0 THEN DELETE FROM "OutboundScanEntry" WHERE id = v_row.id;
          ELSE UPDATE "OutboundScanEntry" SET cartons_scanned = cartons_scanned - v_take, updated_at = v_now WHERE id = v_row.id; END IF;
          v_need := v_need - v_take;
        END LOOP;
      END IF;
    END IF;
  END IF;

  UPDATE "OutboundItem"
  SET status = p_item_status, cartons_scanned = p_new_qty, updated_at = v_now
  WHERE id = p_item_id;

  RETURN jsonb_build_object('outcome', 'OK', 'inv_entry_id', v_entry, 'available', v_total - v_delta);
END $function$;

REVOKE ALL ON FUNCTION public.outbound_pool_apply(text, text, text, text, numeric, text, text, boolean, boolean, text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_pool_apply(text, text, text, text, numeric, text, text, boolean, boolean, text[], text[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
