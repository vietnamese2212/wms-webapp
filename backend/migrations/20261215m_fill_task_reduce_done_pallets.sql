-- 15/12/2026 — rà Gemini ST-45 (2): fill_task_reduce — dòng máy hạ về đúng phần đã quét thì XONG, số pallet cần = số đã quét.
-- Trước đây số pallet co theo tỉ lệ SL: dòng 2 pallet đã quét 1 pallet lớn (80/100) hạ về 80 ⇒ DONE mà màn vẫn "1/2 pl · 50%".
-- Thân hàm lấy từ bản đang chạy (staging = DB tại máy, so 15/12). Chữ ký giữ nguyên.

BEGIN;

CREATE OR REPLACE FUNCTION public.fill_task_reduce(p_task_id text, p_target_qty numeric, p_reason text, p_now text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  t        "FillTask"%ROWTYPE;
  v_done   numeric;
  v_new    numeric;
  v_pal    int;
BEGIN
  SELECT * INTO t FROM "FillTask" WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND                     THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF t.status <> 'PENDING'         THEN RETURN jsonb_build_object('code', 'NOT_PENDING'); END IF;
  IF COALESCE(t.created_by,'') <> 'Hệ thống' THEN RETURN jsonb_build_object('code', 'MANUAL'); END IF;

  v_done := COALESCE(t.qty_done_base, 0);
  v_new  := GREATEST(COALESCE(p_target_qty, 0), v_done);
  IF v_new >= t.qty_base THEN RETURN jsonb_build_object('code', 'NOOP'); END IF;

  IF v_new <= 0 THEN
    UPDATE "FillTask"
       SET status = 'CANCELLED', cancel_reason = p_reason, updated_at = p_now::timestamptz
     WHERE id = t.id;
    RETURN jsonb_build_object('code', 'CANCELLED', 'freed', t.qty_base - v_done);
  END IF;

  -- Số pallet co theo SL, nhưng không thấp hơn số pallet đã quét (đã hạ rồi thì có thật)
  v_pal := GREATEST(COALESCE(t.scanned_pallets, 0), 1,
                    CEIL(v_new / NULLIF(t.qty_base, 0) * GREATEST(t.required_pallets, 1))::int);
  -- ST-45 (15/12): hạ về đúng phần đã quét ⇒ dòng XONG — số pallet cần = số đã quét (bản cũ giữ tỉ lệ SL ⇒ "1/2 pl" trên dòng đã xong)
  IF v_done > 0 AND v_new <= v_done THEN v_pal := GREATEST(COALESCE(t.scanned_pallets, 0), 1); END IF;
  UPDATE "FillTask"
     SET qty_base = v_new, required_pallets = v_pal,
         status   = CASE WHEN v_done > 0 AND v_new <= v_done THEN 'DONE' ELSE 'PENDING' END,
         done_at  = CASE WHEN v_done > 0 AND v_new <= v_done THEN p_now::timestamptz ELSE done_at END,
         updated_at = p_now::timestamptz
   WHERE id = t.id;
  RETURN jsonb_build_object('code', 'REDUCED', 'freed', t.qty_base - v_new, 'qty', v_new);
END $function$
;

REVOKE ALL ON FUNCTION public.fill_task_reduce(text, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_task_reduce(text, numeric, text, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
