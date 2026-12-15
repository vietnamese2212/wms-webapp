-- ST-N02 (rà Gemini 10/12, xác nhận + sửa 15/12): sổ điều chỉnh tồn lọt khe giữa hai ca MES.
--
-- Chốt ca (`mes_shift_save`) lấy khoá ĐỘC QUYỀN `mes_shift:<kho>`, chụp số qua `mes_shift_calc` → `mes_wh_adjust` (đọc
-- InventoryAdjustmentLog theo `adjusted_at >= from_at`), rồi đặt `to_at = clock_timestamp()`; ca sau mở từ `from_at = to_at`.
-- Cấp NVL / chặn / huỷ chặn (`mes_open_batch_wh`, `mes_block_act`) lấy khoá CHIA SẺ và đóng dấu `clock_timestamp()` SAU khoá.
-- Ba cửa ghi sổ điều chỉnh thì không:
--   · Điều chỉnh tồn (`adjust_inventory_atomic`) — đóng dấu bằng `p_now` của Node (trước lúc gọi RPC);
--   · Nhập trả gộp vào pallet cũ (inboundController) và Upload tồn (inventoryController) — insert thẳng qua PostgREST, giờ Node.
-- Dòng sổ ghi với giờ < to_at nhưng COMMIT sau khi chốt ca đã chụp ⇒ ca vừa chốt không thấy (chưa commit), ca sau cũng không
-- (giờ < from_at của nó) ⇒ mất khỏi CẢ HAI ca.
--
-- Sửa ở MỘT chỗ cho mọi cửa ghi: trigger BEFORE INSERT lấy khoá CHIA SẺ của kho rồi đóng dấu `adjusted_at = clock_timestamp()`.
--   · Chốt ca đang giữ khoá ⇒ dòng sổ chờ, đóng dấu ≥ to_at ⇒ thuộc ca sau.
--   · Dòng sổ giữ khoá trước ⇒ chốt ca chờ commit ⇒ thấy dòng, giờ < to_at ⇒ thuộc ca đang chốt.
-- `adjust_inventory_atomic` lấy khoá chia sẻ TRƯỚC khi khoá dòng pallet (cùng thứ tự với `mes_block_act`: khoá ca → khoá dòng)
-- — nếu lấy sau, lượt điều chỉnh giữ dòng pallet chờ khoá ca trong khi `mes_shift_adjust` giữ khoá ca chờ dòng pallet ⇒ khoá chéo.
-- Khoá chia sẻ không chặn nhau ⇒ điều chỉnh / upload chỉ chờ đúng lúc một kho đang chốt ca.

BEGIN;

CREATE OR REPLACE FUNCTION public.inventory_adjust_log_stamp()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_wh text;
BEGIN
  SELECT warehouse_id INTO v_wh FROM "InventoryEntry" WHERE id = NEW.entry_id;
  IF v_wh IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock_shared(hashtext('mes_shift:' || v_wh));
  END IF;
  -- Mốc của sổ là giờ DB SAU khoá — giá trị phía gọi gửi lên (giờ máy Node) bị thay
  NEW.adjusted_at := clock_timestamp();
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_inventory_adjust_log_stamp ON public."InventoryAdjustmentLog";
CREATE TRIGGER trg_inventory_adjust_log_stamp BEFORE INSERT ON public."InventoryAdjustmentLog"
  FOR EACH ROW EXECUTE FUNCTION public.inventory_adjust_log_stamp();

CREATE OR REPLACE FUNCTION public.adjust_inventory_atomic(p_entry_id text, p_delta numeric, p_note text, p_actor_name text, p_actor_id text, p_stocktake_by text, p_now text, p_vn_date text, p_updated_by text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_before    numeric;
  v_imported  numeric;
  v_adj       numeric;
  v_status    text;
  v_reserved  numeric;
  v_new       numeric;
  v_newstatus text;
  v_wh        text;
begin
  -- ST-N02 (15/12): khoá CA của kho (chia sẻ) TRƯỚC khoá dòng — cùng thứ tự với mes_block_act, tránh khoá chéo với mes_shift_adjust
  select warehouse_id into v_wh from "InventoryEntry" where id = p_entry_id;
  if not found then return 'NOT_FOUND'; end if;
  if v_wh is not null then perform pg_advisory_xact_lock_shared(hashtext('mes_shift:' || v_wh)); end if;

  -- Khóa dòng: mọi lượt chỉnh cùng pallet xếp hàng, không mất cập nhật, không cần CAS client.
  select cartons_remaining, cartons_imported, adjustment_qty, status, coalesce(cartons_reserved, 0)
    into v_before, v_imported, v_adj, v_status, v_reserved
  from "InventoryEntry" where id = p_entry_id
  for update;

  if not found then return 'NOT_FOUND'; end if;

  v_before := coalesce(v_before, 0);
  v_new    := v_before + p_delta;
  if v_new < 0 then return 'NEGATIVE'; end if;
  -- 25/11: không hạ tồn xuống dưới phần đang GIỮ cho nhặt lẻ (người đang nhặt sẽ xác nhận trừ phần đó)
  if p_delta < 0 and v_new < v_reserved then return 'RESERVED'; end if;

  v_newstatus := inventory_entry_status(v_status, v_new, v_imported, v_reserved);

  update "InventoryEntry" set
    cartons_remaining = v_new,
    adjustment_qty    = coalesce(v_adj, 0) + p_delta,
    status            = v_newstatus,
    updated_at        = p_now::timestamp,
    update_date       = p_vn_date::timestamp,
    updated_by        = coalesce(p_updated_by, updated_by),
    stocktake_by      = case when p_stocktake_by is not null then p_stocktake_by else stocktake_by end,
    stocktake_at      = case when p_stocktake_by is not null then p_now::timestamptz else stocktake_at end
  where id = p_entry_id;

  -- adjusted_at: trigger trg_inventory_adjust_log_stamp đóng dấu giờ DB sau khoá ca (giá trị ở đây chỉ để đủ cột)
  insert into "InventoryAdjustmentLog"(id, entry_id, delta, cartons_before, cartons_after, note, actor_name, actor_id, adjusted_at)
    values (gen_random_uuid()::text, p_entry_id, p_delta, v_before, v_new,
            p_note, p_actor_name, p_actor_id, clock_timestamp());

  return 'OK';
end
$function$;

REVOKE ALL ON FUNCTION public.adjust_inventory_atomic(text, numeric, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_inventory_atomic(text, numeric, text, text, text, text, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.inventory_adjust_log_stamp() FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
