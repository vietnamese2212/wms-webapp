-- ST-C04(c) (rà Gemini 10/12, user để Claude chọn 15/12): chuyển pallet ĐẦU NHÓM đã dồn ⇒ CẢ NHÓM đi theo.
--
-- Dồn pallet (`palletOpsController.mergePallets`) chồng tem con lên pallet đầu nhóm: con được kéo về ô của đầu nhóm và
-- KHÔNG kiểm sức chứa ("chồng vật lý, không chiếm thêm chân pallet"). Từ đó nhóm là MỘT pallet thật. Nhưng mọi cửa đổi ô
-- (chuyển hàng loạt, đổi ô khi kiểm kê, tối ưu vị trí, Fill, ✓ Xong ở Việc cần làm, đặt phần dư khi quét xuất) chỉ đổi ô
-- của tem đầu nhóm ⇒ xe nâng chở cả pallet đi mà app vẫn ghi tem con ở ô cũ: lần sau nhặt / kiểm ô cũ không thấy hàng.
--
-- Sửa ở MỘT chỗ mọi cửa cùng đi qua — hàm này (fill_scan_apply cũng gọi nó):
--   · tem con đi theo = còn tồn, trạng thái còn trong ô, `parent_pallet_code` = mã tem đầu nhóm và đang đứng CÙNG ô với đầu
--     nhóm (con đã bị chuyển riêng đi chỗ khác thì không kéo về). Bộ lọc này PHẢI khớp `groupChildrenOf` (services/palletMove.ts)
--     — backend chụp danh sách con trước khi gọi để ghi Sổ chuyển vị trí; test `moveGroupRidesAlong` gác hai bên khớp nhau.
--   · sức chứa: `v_need` vẫn là số pallet người gọi chọn — con chồng trên pallet đầu nhóm, cùng luật lúc Dồn.
--   · trần số mã của ô: tính cả mã của tem con (chúng vào ô thật).
-- Chữ ký và chuỗi trả về giữ nguyên.

BEGIN;
CREATE OR REPLACE FUNCTION public.move_pallets_to_location(p_ids text[], p_location_id text, p_updated_by text, p_update_date text, p_now text, p_max_materials integer DEFAULT NULL::integer, p_putaway_checked boolean DEFAULT NULL::boolean, p_putaway_violation text DEFAULT NULL::text, p_putaway_override_reason text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_max    int;
  v_active boolean;
  v_code   text;
  v_used   int;
  v_need   int;
  v_mats   int;
  v_ids    text[];
BEGIN
  v_need := COALESCE(array_length(p_ids, 1), 0);
  IF v_need = 0 THEN RETURN 'NO_IDS'; END IF;

  -- Khóa dòng Location → serialize mọi lượt dồn vào CÙNG vị trí
  SELECT max_pallets, is_active, location_code
    INTO v_max, v_active, v_code
  FROM "Location" WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND   THEN RETURN 'NOT_FOUND'; END IF;
  IF NOT v_active THEN RETURN 'INACTIVE'; END IF;

  -- NHÓM ĐÃ DỒN ĐI CÙNG đầu nhóm (15/12). Khớp `groupChildrenOf` ở backend.
  SELECT p_ids || COALESCE(array_agg(DISTINCT c.id), '{}'::text[])
    INTO v_ids
  FROM "InventoryEntry" h
  JOIN "InventoryEntry" c
    ON c.parent_pallet_code = h.pallet_code
   AND c.location_id = h.location_id
  WHERE h.id = ANY(p_ids)
    AND h.parent_pallet_code IS NULL
    AND NOT (c.id = ANY(p_ids))
    AND c.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')
    AND c.cartons_remaining > 0;

  -- Kiểm sức chứa DƯỚI LOCK (đếm sống; loại pallet đang được dời vào + pallet tồn=0)
  IF v_max > 0 THEN
    SELECT COUNT(*) INTO v_used
    FROM "InventoryEntry"
    WHERE location_id = p_location_id
      AND inventory_in_slot(status, cartons_remaining, stack_layer)   -- MỘT luật chiếm ô (ST-03)
      AND NOT (id = ANY(v_ids));
    IF (v_max - v_used) < v_need THEN
      RETURN 'FULL|' || GREATEST(0, v_max - v_used)::text || '|' || COALESCE(v_code, '');
    END IF;
  END IF;

  -- Số mã SAU KHI DỜI = mã đang ở lại trong ô ∪ mã của lô sắp vào (kể cả tem con đi theo). Bộ lọc dòng phải KHỚP
  -- `putaway_slot_facts` (stack_layer=1, IN_STOCK/PARTIAL, còn tồn) — lệch bộ lọc là backend
  -- chấm một đằng, RPC chốt một nẻo, và người dùng thấy "lúc chặn lúc không".
  IF p_max_materials IS NOT NULL THEN
    SELECT count(DISTINCT material_id) INTO v_mats
    FROM "InventoryEntry"
    WHERE inventory_in_slot(status, cartons_remaining, stack_layer)
      AND ((location_id = p_location_id AND NOT (id = ANY(v_ids))) OR id = ANY(v_ids));
    IF COALESCE(v_mats, 0) > p_max_materials THEN
      RETURN 'MAXMAT|' || COALESCE(v_mats, 0)::text || '|' || p_max_materials::text;
    END IF;
  END IF;

  IF p_putaway_checked IS NULL THEN
    UPDATE "InventoryEntry"
       SET location_id = p_location_id,
           updated_at  = p_now::timestamp,
           update_date = p_update_date::timestamp,
           updated_by  = COALESCE(p_updated_by, updated_by)
     WHERE id = ANY(v_ids);
  ELSE
    -- Vết đi theo LẦN CẤT gần nhất: pallet được dời chỗ thì lý do "vì sao nó nằm đây" là của lần
    -- dời này, không phải của lần nhập kho đầu tiên. Gán thẳng (kể cả NULL) để lần cất ĐÚNG luật
    -- xoá được vết vi phạm cũ.
    UPDATE "InventoryEntry"
       SET location_id = p_location_id,
           updated_at  = p_now::timestamp,
           update_date = p_update_date::timestamp,
           updated_by  = COALESCE(p_updated_by, updated_by),
           putaway_checked         = p_putaway_checked,
           putaway_violation       = p_putaway_violation,
           putaway_override_reason = p_putaway_override_reason
     WHERE id = ANY(v_ids);
  END IF;

  RETURN 'OK|' || COALESCE(v_code, '');
END $function$;

REVOKE ALL ON FUNCTION public.move_pallets_to_location(text[], text, text, text, text, integer, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_pallets_to_location(text[], text, text, text, text, integer, boolean, text, text) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
