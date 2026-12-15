-- ST-34 (rà Gemini 15/12) — Hàng đợi SẮP LẠI theo tồn (`wms_replan_queue`) có ổ khoá theo kho.
--
-- Trước: `drainReplanQueue` lấy dòng bằng DELETE … RETURNING rồi sắp lại từng chuyến, không khoá gì. Hai người mở bảng
-- Việc cần làm cùng lúc ⇒ hai lượt cùng sắp lại MỘT chuyến song song (đọc "việc chưa ai đụng" cùng lúc, cùng huỷ, cùng
-- lập lại). Và lượt chết giữa chừng (hết 60 s, DB bận) thì các (kho, mã) đã xoá khỏi hàng đợi mất hẳn — việc treo cứ trỏ
-- pallet cũ tới lần tồn đổi kế tiếp.
-- Nay: thuê kho trước khi lấy hàng đợi (lease có hạn, có token — lượt chết thì hết hạn tự nhả); lỗi thì backend trả các
-- mã chưa xử lý về hàng đợi. Bảng NỘI BỘ: không realtime, RLS đóng (giống wms_replan_queue / fill_reconcile_state).

BEGIN;

CREATE TABLE IF NOT EXISTS public.wms_replan_lease (
  warehouse_id text PRIMARY KEY,
  lease_until  timestamptz,
  lease_token  text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_wms_notify ON public.wms_replan_lease;
ALTER TABLE public.wms_replan_lease ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wms_replan_lease FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.wms_replan_lease TO service_role;

-- true = kho này giờ thuộc token của người gọi tới `now() + p_lease_s`; false = lượt khác đang giữ
CREATE OR REPLACE FUNCTION public.wms_replan_take(p_wh text, p_token text, p_lease_s int DEFAULT 60) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  INSERT INTO wms_replan_lease (warehouse_id) VALUES (p_wh) ON CONFLICT (warehouse_id) DO NOTHING;
  UPDATE wms_replan_lease
     SET lease_until = now() + make_interval(secs => p_lease_s), lease_token = p_token, updated_at = now()
   WHERE warehouse_id = p_wh AND (lease_until IS NULL OR lease_until < now());
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;

-- Chỉ người đang giữ (đúng token) mới nhả được — lượt cũ hết hạn rồi mới xong không nhả hộ lượt mới
CREATE OR REPLACE FUNCTION public.wms_replan_release(p_wh text, p_token text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE wms_replan_lease SET lease_until = NULL, lease_token = NULL, updated_at = now()
   WHERE warehouse_id = p_wh AND lease_token = p_token
$$;

REVOKE ALL ON FUNCTION public.wms_replan_take(text, text, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wms_replan_take(text, text, int) TO service_role;
REVOKE ALL ON FUNCTION public.wms_replan_release(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wms_replan_release(text, text) TO service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
