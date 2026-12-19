-- ── QUY ĐỊNH GẮN VỊ TRÍ CÔNG VIỆC (19/12/2026) ─────────────────────────────────────────────────────────────────────────
-- Bảng tình huống C1: câu ôn đầu ca chọn theo VỊ TRÍ được phân công hôm đó (WorkAssignment.skill_id), không có phân công
-- thì theo chức danh. Quy định nay khai thêm danh sách vị trí (Skill) áp dụng; rỗng = không giới hạn theo vị trí.
ALTER TABLE public.hr_rules ADD COLUMN IF NOT EXISTS skill_ids text[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.hr_save_rule(p jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := p->>'id'; v_ver int; q jsonb; v_qids text[];
BEGIN
  IF v_id IS NULL OR btrim(coalesce(p->>'title', '')) = '' OR btrim(coalesce(p->>'body', '')) = '' THEN
    RAISE EXCEPTION 'KPI_BAD_INPUT: Thiếu tiêu đề hoặc nội dung quy định' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO hr_rules (id, title, body, version, warehouse_ids, job_title_ids, skill_ids, screen_key, reminder, is_active, created_by_name, updated_by_name, updated_at)
  VALUES (v_id, btrim(p->>'title'), p->>'body', 1,
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'warehouse_ids', '[]'::jsonb))),
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'job_title_ids', '[]'::jsonb))),
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'skill_ids', '[]'::jsonb))),
          nullif(p->>'screen_key', ''), nullif(btrim(coalesce(p->>'reminder', '')), ''), coalesce((p->>'is_active')::boolean, true),
          p->>'by', p->>'by', now())
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title, body = EXCLUDED.body, warehouse_ids = EXCLUDED.warehouse_ids, job_title_ids = EXCLUDED.job_title_ids, skill_ids = EXCLUDED.skill_ids,
    screen_key = EXCLUDED.screen_key, reminder = EXCLUDED.reminder, is_active = EXCLUDED.is_active, updated_by_name = EXCLUDED.updated_by_name,
    -- B4: đổi cách làm ⇒ phiên bản mới, mọi người xác nhận lại; B5: sửa chính tả ⇒ giữ phiên bản
    version = hr_rules.version + CASE WHEN coalesce((p->>'bump_version')::boolean, false) THEN 1 ELSE 0 END,
    updated_at = now()
  RETURNING version INTO v_ver;

  IF p ? 'questions' THEN
    SELECT coalesce(array_agg(x->>'id'), '{}') INTO v_qids FROM jsonb_array_elements(p->'questions') x;
    DELETE FROM hr_rule_questions WHERE rule_id = v_id AND NOT (id = ANY (v_qids));
    FOR q IN SELECT * FROM jsonb_array_elements(p->'questions') LOOP
      INSERT INTO hr_rule_questions (id, rule_id, question, options, correct_index, is_active, updated_at)
      VALUES (q->>'id', v_id, btrim(q->>'question'), q->'options', (q->>'correct_index')::int, coalesce((q->>'is_active')::boolean, true), now())
      ON CONFLICT (id) DO UPDATE SET question = EXCLUDED.question, options = EXCLUDED.options, correct_index = EXCLUDED.correct_index,
        is_active = EXCLUDED.is_active, updated_at = now()
      WHERE hr_rule_questions.rule_id = v_id;
    END LOOP;
  END IF;
  -- C7: đổi cách làm ⇒ câu của quy định tới hạn ngay, để buổi ôn những ngày tới hỏi lại
  IF coalesce((p->>'bump_version')::boolean, false) THEN
    UPDATE hr_quiz_state s SET next_due = LEAST(s.next_due, (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date), streak = 0, updated_at = now()
      FROM hr_rule_questions q WHERE q.id = s.question_id AND q.rule_id = v_id;
  END IF;
  RETURN v_ver;
END $$;


REVOKE ALL ON FUNCTION public.hr_save_rule(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_save_rule(jsonb) TO service_role;
