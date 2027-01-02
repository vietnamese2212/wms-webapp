-- 03/01/2027 — Điều chỉnh tồn: hai người cùng nhập một số cho cùng một pallet trong 60 giây thì người sau được HỎI (C243 mở rộng sang Tồn kho, mọi kho).
-- Thêm tham số p_again (mặc định NULL = không hỏi) ⇒ bản app cũ gọi chín tham số vẫn chạy như trước. Bỏ bản chín tham số để PostgREST không phân vân hai bản.
BEGIN;
DROP FUNCTION IF EXISTS public.adjust_inventory_atomic(text, numeric, text, text, text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.adjust_inventory_atomic(p_entry_id text, p_delta numeric, p_note text, p_actor_name text, p_actor_id text, p_stocktake_by text, p_now text, p_vn_date text, p_updated_by text, p_again boolean DEFAULT NULL)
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
  v_dup       record;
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

  -- hỏi lại khi vừa có lượt điều chỉnh ĐÚNG pallet, ĐÚNG số trong 60 giây (hai người, hoặc một tài khoản dùng chung). Kiểm SAU khoá dòng nên
  -- hai người bấm cùng lúc cũng bắt được. p_again: NULL = phía gọi cũ, không hỏi · false = hỏi · true = người dùng đã chọn Ghi thêm.
  if p_again is false then
    select l.actor_name, l.actor_id, l.adjusted_at into v_dup from "InventoryAdjustmentLog" l
     where l.entry_id = p_entry_id and l.delta = p_delta and l.adjusted_at > clock_timestamp() - interval '60 seconds'
     order by l.adjusted_at desc limit 1;
    if found then
      return format('JUST_DONE|%s vừa điều chỉnh pallet này đúng số đó lúc %s, tồn hiện còn đã tính cả lượt đó — ghi nữa là thành hai lần',
        case when v_dup.actor_id = p_actor_id then 'Tài khoản của bạn' else coalesce(v_dup.actor_name, 'Người khác') end,
        to_char(v_dup.adjusted_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS'));
    end if;
  end if;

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
REVOKE ALL ON FUNCTION public.adjust_inventory_atomic(text, numeric, text, text, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_inventory_atomic(text, numeric, text, text, text, text, text, text, text, boolean) TO service_role;
COMMIT;

NOTIFY pgrst, 'reload schema';
