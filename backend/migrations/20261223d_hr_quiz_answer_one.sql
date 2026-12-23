-- ÔN ĐẦU CA TỪNG CÂU (23/12/2026) — docs/modules/hr_rules.md "Ôn đầu ca".
-- Trả lời câu nào chấm ngay câu đó: lựa chọn ghi vào hr_quiz_days.items[].choice, lựa chọn ĐẦU TIÊN được giữ (đã thấy đáp án thì không đổi được).
-- Khoá dòng ngày nên hai máy / bấm hai lần không ghi đè nhau. Khớp cả p_hash: câu vừa được phát lại theo nội dung mới thì không nhận lựa chọn của câu cũ.
CREATE OR REPLACE FUNCTION public.hr_quiz_answer(p_emp text, p_day date, p_qid text, p_hash text, p_choice int)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_items jsonb; v_done timestamptz; v_new jsonb;
BEGIN
  SELECT items, completed_at INTO v_items, v_done FROM hr_quiz_days WHERE employee_id = p_emp AND work_date = p_day FOR UPDATE;
  IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' THEN RETURN NULL; END IF;
  IF v_done IS NOT NULL THEN RETURN v_items; END IF;
  SELECT jsonb_agg(CASE WHEN x->>'question_id' = p_qid AND x->>'hash' = p_hash AND NOT (x ? 'choice') THEN x || jsonb_build_object('choice', p_choice) ELSE x END ORDER BY n)
    INTO v_new FROM jsonb_array_elements(v_items) WITH ORDINALITY AS t(x, n);
  IF v_new IS DISTINCT FROM v_items THEN
    UPDATE hr_quiz_days SET items = v_new, updated_at = now() WHERE employee_id = p_emp AND work_date = p_day;
  END IF;
  RETURN v_new;
END $$;
REVOKE ALL ON FUNCTION public.hr_quiz_answer(text, date, text, text, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_quiz_answer(text, date, text, text, int) TO service_role;

-- Trả lời từng câu làm số lần ghi tăng gấp mấy lần; bảng công và báo cáo chỉ cần biết lúc ÔN XONG ⇒ chỉ phát tín hiệu khi completed_at được ghi.
DROP TRIGGER IF EXISTS trg_wms_notify ON public.hr_quiz_days;
CREATE TRIGGER trg_wms_notify AFTER INSERT OR DELETE OR TRUNCATE OR UPDATE OF completed_at ON public.hr_quiz_days
  FOR EACH STATEMENT EXECUTE FUNCTION public.wms_notify_change();
NOTIFY pgrst, 'reload schema';
