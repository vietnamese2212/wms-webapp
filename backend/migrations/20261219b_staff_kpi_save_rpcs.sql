-- QUY ĐỊNH & KPI NHÂN VIÊN — CỬA GHI NHIỀU BẢNG ĐI MỘT GIAO DỊCH (19/12, đi cùng 20261219a).
--
-- Luật CLAUDE.md: cửa ghi chạm từ hai sổ trở lên phải nằm trong một giao dịch. Ở module này có bốn cửa như vậy:
--   • lưu bộ tiêu chí  = bộ + chức danh dùng bộ + nhóm tiêu chí + tiêu chí;
--   • lưu KPI nhóm     = nhóm + chức danh trong nhóm + chỉ tiêu;
--   • lưu quy định     = quy định + câu hỏi ôn;
--   • nộp bài ôn       = buổi ôn trong ngày + lịch ôn từng câu (chỉ lần nộp ĐẦU TIÊN được tính — C11).
-- Id do backend sinh (randomUUID) và gửi kèm; mục không còn trong payload thì xoá (lịch sử sự việc giữ tên tiêu chí / nhóm đã chụp).
-- Thêm: ghi lỗi gắn quy định ⇒ câu hỏi của quy định đó lên đầu các buổi ôn kế tiếp (C6) — trigger, cùng giao dịch với lệnh ghi lỗi.

BEGIN;

-- ═══ 1. BỘ TIÊU CHÍ ═══════════════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.kpi_save_criteria_set(p jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := p->>'id'; v_taken text; g jsonb; c jsonb; v_gids text[]; v_cids text[];
BEGIN
  IF v_id IS NULL OR btrim(coalesce(p->>'name', '')) = '' THEN
    RAISE EXCEPTION 'KPI_BAD_INPUT: Thiếu tên bộ tiêu chí' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO kpi_criteria_sets (id, name, is_active, updated_by_name, updated_at)
  VALUES (v_id, btrim(p->>'name'), coalesce((p->>'is_active')::boolean, true), p->>'by', now())
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = EXCLUDED.is_active, updated_by_name = EXCLUDED.updated_by_name, updated_at = now();

  -- Chức danh dùng bộ: một chức danh chỉ thuộc một bộ (A4)
  SELECT string_agg(jt.name, ', ') INTO v_taken
    FROM kpi_criteria_set_titles t JOIN "JobTitle" jt ON jt.id = t.job_title_id
   WHERE t.set_id <> v_id AND t.job_title_id IN (SELECT jsonb_array_elements_text(coalesce(p->'title_ids', '[]'::jsonb)));
  IF v_taken IS NOT NULL THEN
    RAISE EXCEPTION 'KPI_TITLE_TAKEN: Chức danh đã thuộc bộ tiêu chí khác: %', v_taken USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM kpi_criteria_set_titles WHERE set_id = v_id
     AND job_title_id NOT IN (SELECT jsonb_array_elements_text(coalesce(p->'title_ids', '[]'::jsonb)));
  INSERT INTO kpi_criteria_set_titles (job_title_id, set_id, updated_at)
  SELECT x, v_id, now() FROM jsonb_array_elements_text(coalesce(p->'title_ids', '[]'::jsonb)) x
  ON CONFLICT (job_title_id) DO NOTHING;

  SELECT coalesce(array_agg(x->>'id'), '{}') INTO v_gids FROM jsonb_array_elements(coalesce(p->'groups', '[]'::jsonb)) x;
  DELETE FROM kpi_criteria_groups WHERE set_id = v_id AND NOT (id = ANY (v_gids));
  FOR g IN SELECT * FROM jsonb_array_elements(coalesce(p->'groups', '[]'::jsonb)) LOOP
    INSERT INTO kpi_criteria_groups (id, set_id, name, weight, sort_order, updated_at)
    VALUES (g->>'id', v_id, btrim(g->>'name'), (g->>'weight')::numeric, coalesce((g->>'sort_order')::int, 0), now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, weight = EXCLUDED.weight, sort_order = EXCLUDED.sort_order, updated_at = now()
    WHERE kpi_criteria_groups.set_id = v_id;
    SELECT coalesce(array_agg(x->>'id'), '{}') INTO v_cids FROM jsonb_array_elements(coalesce(g->'criteria', '[]'::jsonb)) x;
    DELETE FROM kpi_criteria WHERE group_id = g->>'id' AND NOT (id = ANY (v_cids));
    FOR c IN SELECT * FROM jsonb_array_elements(coalesce(g->'criteria', '[]'::jsonb)) LOOP
      INSERT INTO kpi_criteria (id, group_id, name, default_level, rule_id, is_other, is_active, sort_order, updated_at)
      VALUES (c->>'id', g->>'id', btrim(c->>'name'), c->>'default_level', nullif(c->>'rule_id', ''),
              coalesce((c->>'is_other')::boolean, false), coalesce((c->>'is_active')::boolean, true), coalesce((c->>'sort_order')::int, 0), now())
      ON CONFLICT (id) DO UPDATE SET group_id = EXCLUDED.group_id, name = EXCLUDED.name, default_level = EXCLUDED.default_level,
        rule_id = EXCLUDED.rule_id, is_other = EXCLUDED.is_other, is_active = EXCLUDED.is_active, sort_order = EXCLUDED.sort_order, updated_at = now()
      WHERE kpi_criteria.group_id IN (SELECT id FROM kpi_criteria_groups WHERE set_id = v_id);   -- không "mượn" id tiêu chí của bộ khác
    END LOOP;
  END LOOP;
  RETURN v_id;
END $$;

-- ═══ 2. KPI NHÓM ══════════════════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.kpi_save_team(p jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := p->>'id'; v_wh text := p->>'warehouse_id'; v_taken text; m jsonb; v_mids text[];
BEGIN
  IF v_id IS NULL OR v_wh IS NULL OR btrim(coalesce(p->>'name', '')) = '' THEN
    RAISE EXCEPTION 'KPI_BAD_INPUT: Thiếu tên nhóm hoặc kho' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM kpi_teams WHERE id = v_id AND warehouse_id <> v_wh) THEN
    RAISE EXCEPTION 'KPI_BAD_INPUT: Không đổi kho của một nhóm đã có' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO kpi_teams (id, warehouse_id, name, is_active, updated_by_name, updated_at)
  VALUES (v_id, v_wh, btrim(p->>'name'), coalesce((p->>'is_active')::boolean, true), p->>'by', now())
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = EXCLUDED.is_active, updated_by_name = EXCLUDED.updated_by_name, updated_at = now();

  SELECT string_agg(jt.name || ' (' || t2.name || ')', ', ') INTO v_taken
    FROM kpi_team_titles t JOIN kpi_teams t2 ON t2.id = t.team_id JOIN "JobTitle" jt ON jt.id = t.job_title_id
   WHERE t.warehouse_id = v_wh AND t.team_id <> v_id
     AND t.job_title_id IN (SELECT jsonb_array_elements_text(coalesce(p->'title_ids', '[]'::jsonb)));
  IF v_taken IS NOT NULL THEN
    RAISE EXCEPTION 'KPI_TITLE_TAKEN: Chức danh đã thuộc nhóm khác trong kho này: %', v_taken USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM kpi_team_titles WHERE team_id = v_id
     AND job_title_id NOT IN (SELECT jsonb_array_elements_text(coalesce(p->'title_ids', '[]'::jsonb)));
  INSERT INTO kpi_team_titles (warehouse_id, job_title_id, team_id, updated_at)
  SELECT v_wh, x, v_id, now() FROM jsonb_array_elements_text(coalesce(p->'title_ids', '[]'::jsonb)) x
  ON CONFLICT (warehouse_id, job_title_id) DO NOTHING;

  SELECT coalesce(array_agg(x->>'id'), '{}') INTO v_mids FROM jsonb_array_elements(coalesce(p->'metrics', '[]'::jsonb)) x;
  DELETE FROM kpi_team_metrics WHERE team_id = v_id AND NOT (id = ANY (v_mids));
  FOR m IN SELECT * FROM jsonb_array_elements(coalesce(p->'metrics', '[]'::jsonb)) LOOP
    INSERT INTO kpi_team_metrics (id, team_id, name, unit, op, threshold, sort_order, updated_at)
    VALUES (m->>'id', v_id, btrim(m->>'name'), nullif(btrim(coalesce(m->>'unit', '')), ''), m->>'op', (m->>'threshold')::numeric,
            coalesce((m->>'sort_order')::int, 0), now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, unit = EXCLUDED.unit, op = EXCLUDED.op, threshold = EXCLUDED.threshold,
      sort_order = EXCLUDED.sort_order, updated_at = now()
    WHERE kpi_team_metrics.team_id = v_id;
  END LOOP;
  RETURN v_id;
END $$;

-- ═══ 3. QUY ĐỊNH + CÂU HỎI ÔN ═════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.hr_save_rule(p jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := p->>'id'; v_ver int; q jsonb; v_qids text[];
BEGIN
  IF v_id IS NULL OR btrim(coalesce(p->>'title', '')) = '' OR btrim(coalesce(p->>'body', '')) = '' THEN
    RAISE EXCEPTION 'KPI_BAD_INPUT: Thiếu tiêu đề hoặc nội dung quy định' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO hr_rules (id, title, body, version, warehouse_ids, job_title_ids, screen_key, reminder, is_active, created_by_name, updated_by_name, updated_at)
  VALUES (v_id, btrim(p->>'title'), p->>'body', 1,
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'warehouse_ids', '[]'::jsonb))),
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'job_title_ids', '[]'::jsonb))),
          nullif(p->>'screen_key', ''), nullif(btrim(coalesce(p->>'reminder', '')), ''), coalesce((p->>'is_active')::boolean, true),
          p->>'by', p->>'by', now())
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title, body = EXCLUDED.body, warehouse_ids = EXCLUDED.warehouse_ids, job_title_ids = EXCLUDED.job_title_ids,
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
  RETURN v_ver;
END $$;

-- ═══ 4. NỘP BÀI ÔN — chỉ lần đầu được tính (C11) ═══════════════════════════════════════════════════════════════════
-- p_states: [{question_id, streak, next_due, priority}] đã tính sẵn ở backend (utils/staffKpi.nextQuizState)
CREATE OR REPLACE FUNCTION public.hr_quiz_submit(p_emp text, p_day date, p_wh text, p_qids text[], p_answers jsonb, p_correct int, p_states jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_done timestamptz; s jsonb;
BEGIN
  INSERT INTO hr_quiz_days (id, employee_id, work_date, warehouse_id, question_ids, updated_at)
  VALUES (gen_random_uuid()::text, p_emp, p_day, p_wh, p_qids, now())
  ON CONFLICT (employee_id, work_date) DO NOTHING;
  SELECT completed_at INTO v_done FROM hr_quiz_days WHERE employee_id = p_emp AND work_date = p_day FOR UPDATE;
  IF v_done IS NOT NULL THEN RETURN false; END IF;
  UPDATE hr_quiz_days SET question_ids = p_qids, answers = p_answers, asked = coalesce(array_length(p_qids, 1), 0), correct = p_correct,
         completed_at = now(), warehouse_id = coalesce(warehouse_id, p_wh), updated_at = now()
   WHERE employee_id = p_emp AND work_date = p_day;
  FOR s IN SELECT * FROM jsonb_array_elements(p_states) LOOP
    INSERT INTO hr_quiz_state (employee_id, question_id, streak, next_due, priority, last_at, updated_at)
    VALUES (p_emp, s->>'question_id', (s->>'streak')::int, (s->>'next_due')::date, (s->>'priority')::boolean, now(), now())
    ON CONFLICT (employee_id, question_id) DO UPDATE SET streak = EXCLUDED.streak, next_due = EXCLUDED.next_due, priority = EXCLUDED.priority,
      last_at = now(), updated_at = now();
  END LOOP;
  RETURN true;
END $$;

-- ═══ 5. GHI LỖI GẮN QUY ĐỊNH ⇒ CÂU HỎI LÊN ĐẦU BUỔI ÔN (C6) ══════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.kpi_event_quiz_priority() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.kind = 'violation' AND NEW.rule_id IS NOT NULL AND NEW.status <> 'rejected' THEN
    INSERT INTO hr_quiz_state (employee_id, question_id, streak, next_due, priority, updated_at)
    SELECT NEW.employee_id, q.id, 0, NEW.event_date, true, now()
      FROM hr_rule_questions q WHERE q.rule_id = NEW.rule_id AND q.is_active
    ON CONFLICT (employee_id, question_id) DO UPDATE SET priority = true, streak = 0,
      next_due = LEAST(hr_quiz_state.next_due, EXCLUDED.next_due), updated_at = now();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_kpi_event_quiz_priority ON public.kpi_events;
CREATE TRIGGER trg_kpi_event_quiz_priority AFTER INSERT ON public.kpi_events
  FOR EACH ROW EXECUTE FUNCTION public.kpi_event_quiz_priority();

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['kpi_save_criteria_set(jsonb)', 'kpi_save_team(jsonb)', 'hr_save_rule(jsonb)',
    'hr_quiz_submit(text, date, text, text[], jsonb, integer, jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.kpi_event_quiz_priority() FROM PUBLIC, anon, authenticated;

COMMIT;
NOTIFY pgrst, 'reload schema';
