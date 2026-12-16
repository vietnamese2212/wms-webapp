-- 16/12 (Gemini kiểm lại, R4-03): nút "Tính lại nhặt lẻ" ghi số cho cả dòng vừa bị huỷ, hoặc số nhặt lẻ lớn hơn số đặt vừa bị giảm.
BEGIN;
CREATE OR REPLACE FUNCTION public.outbound_items_set_loose(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_n   int := COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(p_rows) = 'array' THEN p_rows END), 0);
  v_upd int;
BEGIN
  IF v_n = 0 THEN RETURN jsonb_build_object('updated', 0, 'skipped', 0); END IF;
  IF v_n > 2000 THEN RAISE EXCEPTION 'Quá 2.000 dòng một lượt' USING ERRCODE = '22023'; END IF;
  WITH x AS (
    SELECT r->>'id' AS id, (r->>'from')::numeric AS f, (r->>'to')::numeric AS t
      FROM jsonb_array_elements(p_rows) r
  ), u AS (
    UPDATE "OutboundItem" oi
       SET loose_picking = x.t, updated_at = (now() AT TIME ZONE 'UTC')
      FROM x
     WHERE oi.id = x.id
       AND x.t >= 0
       -- dòng vừa bị huỷ / giảm số đặt trong lúc tính ⇒ bỏ qua (Gemini kiểm lại 16/12, R4-03)
       AND COALESCE(oi.status, '') <> 'CANCELLED'
       AND x.t <= COALESCE(oi.cartons_ordered, 0)
       AND COALESCE(oi.loose_picking, 0) = x.f
       AND EXISTS (SELECT 1 FROM "OutboundDelivery" d JOIN "GroupDeliveryOrder" g ON g.id = d.gdo_id
                    WHERE d.id = oi.do_id AND g.status = 'PENDING')
       AND x.t >= COALESCE((SELECT sum(s.cartons_scanned) FROM "OutboundScanEntry" s
                             WHERE s.item_id = oi.id AND s.is_loose_picking), 0)
    RETURNING oi.id
  )
  SELECT count(*) INTO v_upd FROM u;
  RETURN jsonb_build_object('updated', v_upd, 'skipped', v_n - v_upd);
END $function$;
REVOKE ALL ON FUNCTION public.outbound_items_set_loose(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbound_items_set_loose(jsonb) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
