-- 02/01/2027 — C243 mở rộng: xưởng có nơi vài người dùng chung MỘT tài khoản (user xác nhận) ⇒ cùng tài khoản ghi đúng việc, đúng lượng trong
-- 60 giây cũng hỏi lại như hai tài khoản khác nhau. Chỉ là câu hỏi: bấm "Ghi thêm" (again = true) là ghi. Nạp vẫn
-- tính theo MẺ: máy chủ tự chia một lượt nạp cho mọi bồn của mẻ, nên nạp tiếp ở bồn kia cũng là ghi gấp đôi. Chỉ đổi thân mes_just_done.
CREATE OR REPLACE FUNCTION public.mes_just_done(p jsonb, p_kind text, p_qty numeric, p_tank text, p_batch text, p_subject text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_who text; v_by text; v_at timestamptz; v_me text := coalesce(p->>'actor_id', ''); v_from timestamptz := clock_timestamp() - interval '60 seconds';
BEGIN
  IF coalesce((p->>'again')::boolean, false) THEN RETURN; END IF;
  IF p_kind = 'CONSUME' THEN
    -- một lượt "không tem" có thể chia nhiều dòng tồn ⇒ gộp theo giao dịch (updated_at = now() của lượt đó); cửa này kiểm SAU khi ghi ⇒ bỏ dòng của chính lượt đang chạy
    SELECT max(c.created_by_name), max(c.created_at), max(c.created_by) INTO v_who, v_at, v_by FROM batch_consumption c
     WHERE c.batch_id = p_batch AND c.created_at > v_from AND c.reversed_at IS NULL AND c.updated_at IS DISTINCT FROM now()
       AND CASE WHEN p_tank IS NOT NULL THEN c.entry_id = p_tank ELSE c.source = 'LOT' AND mes_lot_subject(c.material_id, c.production_date, c.batch_lot) = p_subject END
     GROUP BY c.updated_at, c.created_by HAVING abs(sum(c.qty) - p_qty) < 0.0005 ORDER BY 2 DESC LIMIT 1;
  ELSE
    -- nạp: tính theo MẺ (mẻ nhiều bồn chia đều trong một lượt) · còn lại: theo bồn, lượt của máy rót (sổ đóng gói) không tính
    SELECT max(m.created_by_name), max(m.created_at), max(m.created_by) INTO v_who, v_at, v_by FROM tank_movement m
     WHERE m.kind = p_kind AND m.created_at > v_from AND m.packing_run_id IS NULL
       AND CASE WHEN p_kind = 'FILL' THEN m.batch_id = p_batch ELSE m.tank_id = p_tank END AND (p_subject IS NULL OR m.ref_tank_id = p_subject)
     GROUP BY m.created_at, m.created_by HAVING abs(abs(sum(m.qty)) - p_qty) < 0.0005 ORDER BY 2 DESC LIMIT 1;
  END IF;
  IF v_at IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:JUST_DONE|% vừa % % lúc % — ghi nữa là thành hai lần', CASE WHEN v_by = v_me THEN 'Tài khoản của bạn' ELSE coalesce(v_who, 'Người khác') END,
      CASE p_kind WHEN 'FILL' THEN 'nạp' WHEN 'DRAW' THEN 'khai rót' WHEN 'DISCARD' THEN 'xả' WHEN 'CONSUME' THEN 'cấp' ELSE 'chuyển' END,
      replace(trim_scale(p_qty)::text, '.', ','), to_char(v_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI:SS');
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.mes_just_done(jsonb, text, numeric, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_just_done(jsonb, text, numeric, text, text, text) TO service_role;
