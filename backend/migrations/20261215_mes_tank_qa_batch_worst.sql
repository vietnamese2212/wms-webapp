-- MES-03 (rà Gemini nhóm 6, 14/12 — user 15/12 "làm theo bạn"): kết luận QA của MẺ nạp nhiều bồn = kết luận xấu nhất trong các bồn còn
-- dịch của mẻ. Thân hàm lấy từ staging (pg_get_functiondef, so md5 48e99266… trước khi sửa) — khác bản cũ đúng câu UPDATE production_batch.
BEGIN;

CREATE OR REPLACE FUNCTION public.mes_tank_qa(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE t record; v_st text := p->>'qa_status'; v_note text := nullif(left(btrim(coalesce(p->>'note', '')), 500), ''); v_ids text[]; v_codes text;
BEGIN
  IF v_st NOT IN ('HOLD', 'RELEASED', 'REJECTED') THEN RAISE EXCEPTION 'MESERR:KIND|Kết luận QA không hợp lệ'; END IF;
  IF v_st = 'REJECTED' AND v_note IS NULL THEN RAISE EXCEPTION 'MESERR:REASON|Không đạt phải ghi lý do'; END IF;
  SELECT * INTO t FROM production_tank WHERE id = p->>'tank_id' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy bồn'; END IF;
  SELECT array_agg(DISTINCT l.batch_id) INTO v_ids FROM tank_lot l WHERE l.tank_id = t.id AND l.status = 'ACTIVE' AND l.qty_remaining > 0;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'MESERR:TANK_EMPTY|Bồn % đang trống — chưa có gì để kết luận', t.code; END IF;
  -- 2/12 QUAY LẠI MỘT BƯỚC: đưa bồn đã có kết luận về "Chờ QA" = gỡ kết luận ⇒ bắt buộc lý do (ghi vào qa_note của mẻ)
  IF v_st = 'HOLD' AND v_note IS NULL AND EXISTS (SELECT 1 FROM tank_lot WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0 AND qa_status <> 'HOLD') THEN
    RAISE EXCEPTION 'MESERR:REASON|Gỡ kết luận QA của bồn % phải ghi lý do', t.code;
  END IF;
  UPDATE tank_lot SET qa_status = v_st, updated_at = now() WHERE tank_id = t.id AND status = 'ACTIVE' AND qty_remaining > 0;
  -- MES-03 (15/12, rà Gemini nhóm 6 — user để Claude quyết): mẻ nạp NHIỀU bồn ⇒ kết luận của MẺ = kết luận XẤU NHẤT trong các bồn còn dịch
  -- của mẻ (Không đạt > Chờ QA > Đạt), không phải lần bấm cuối. Bản cũ: bồn 2 Không đạt rồi bồn 1 Đạt ⇒ mẻ hiện Đạt.
  -- Ghi chú QA của mẻ chỉ thay khi kết luận của mẻ đi theo lần bấm này (bấm Đạt bồn 1 không xoá lý do Không đạt của bồn 2).
  -- Bồn vẫn rót / chặn theo kết luận của CHÍNH bồn (tank_lot.qa_status) — không đổi.
  UPDATE production_batch b
     SET qa_status = agg.st,
         qa_note = CASE WHEN agg.st = v_st THEN v_note ELSE b.qa_note END,
         qa_at = now(), qa_by = p->>'actor_id', qa_by_name = p->>'actor_name', updated_at = now()
    FROM (SELECT l.batch_id,
                 CASE WHEN bool_or(l.qa_status = 'REJECTED') THEN 'REJECTED'
                      WHEN bool_or(coalesce(l.qa_status, 'HOLD') = 'HOLD') THEN 'HOLD'
                      ELSE 'RELEASED' END AS st
            FROM tank_lot l
           WHERE l.batch_id = ANY(v_ids) AND l.status = 'ACTIVE' AND l.qty_remaining > 0
           GROUP BY l.batch_id) agg
   WHERE b.id = agg.batch_id;
  SELECT string_agg(batch_code, ', ' ORDER BY batch_code) INTO v_codes FROM production_batch WHERE id = ANY(v_ids);
  UPDATE production_tank SET updated_at = now() WHERE id = t.id;
  RETURN jsonb_build_object('batches', cardinality(v_ids), 'batch_codes', v_codes, 'qa_status', v_st);
END $function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
