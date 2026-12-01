-- 1/12/2026 — HUỶ NẠP BỒN (user: "muốn sửa [bồn] gỡ lại bước trước" · chốt "ok làm theo đề xuất").
-- Bấm nhầm / chọn nhầm bồn lúc nạp: huỷ GHI NHẬN nạp để mẻ quay về bước trước (sửa bồn, cấp thêm / huỷ dòng cấp, quét lại tem).
-- KHÔNG phải đổ dịch đi — đổ dịch là "Xả bỏ" (mes_tank_take DISCARD).
-- Luật user chốt:
--   (1) Chỉ huỷ khi dịch CÒN NGUYÊN trong bồn: mẻ chỉ có dòng nạp (chưa chuyển / rút / điều chỉnh / xả), lô còn đủ lượng đã nạp, QA bồn CHƯA kết luận.
--   (2) Huỷ xong: sổ nguyên liệu mở lại (không còn dòng nạp ⇒ mọi cổng "đã nạp" tự mở), tem pallet đã quét phải quét lại.
-- Sổ bồn vẫn "chỉ ghi thêm" với mọi thao tác khác; riêng dòng nạp bị huỷ được CHUYỂN sang sổ tank_fill_void (chỉ ghi thêm: ai nạp, lúc nào,
-- bao nhiêu, ai huỷ, lý do). Lý do chuyển thay vì ghi dòng đảo: ~20 hàm / báo cáo đang hiểu "mẻ có dòng FILL = đã nạp" — giữ MỘT nghĩa đó.

CREATE TABLE IF NOT EXISTS public.tank_fill_void (
  id              text PRIMARY KEY,
  batch_id        text NOT NULL REFERENCES public.production_batch(id) ON DELETE CASCADE,
  tank_id         text NOT NULL REFERENCES public.production_tank(id),
  qty             numeric NOT NULL,
  filled_at       timestamptz NOT NULL,
  filled_by_name  text,
  reason          text NOT NULL,
  voided_by       text,
  voided_by_name  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tank_fill_void_batch ON public.tank_fill_void (batch_id);
ALTER TABLE public.tank_fill_void ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tank_fill_void FROM anon, authenticated;

-- p = { batch_id, reason, actor_id, actor_name }
CREATE OR REPLACE FUNCTION public.mes_batch_unfill(p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE
  b        record;
  v_reason text := nullif(left(btrim(coalesce(p->>'reason', '')), 500), '');
  v_tanks  text[];
  v_n      integer;
  v_qty    numeric;
BEGIN
  IF v_reason IS NULL OR length(v_reason) < 3 THEN RAISE EXCEPTION 'MESERR:REASON|Huỷ nạp bồn phải ghi lý do'; END IF;
  -- cùng thứ tự khoá với mes_tank_fill: bồn (theo id) rồi mới tới mẻ
  SELECT array_agg(DISTINCT tank_id) INTO v_tanks FROM tank_movement WHERE batch_id = p->>'batch_id';
  PERFORM 1 FROM production_tank WHERE id = ANY(coalesce(v_tanks, '{}'::text[])) ORDER BY id FOR UPDATE;
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  IF b.status <> 'OPEN' THEN RAISE EXCEPTION 'MESERR:BATCH_CLOSED|Mẻ % không còn mở', b.batch_code; END IF;
  IF NOT EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL') THEN
    RAISE EXCEPTION 'MESERR:NOT_FILLED|Mẻ % chưa nạp bồn', b.batch_code;
  END IF;
  IF EXISTS (SELECT 1 FROM tank_movement WHERE batch_id = b.id AND kind <> 'FILL')
     OR EXISTS (SELECT 1 FROM tank_lot WHERE batch_id = b.id AND (status <> 'ACTIVE' OR qty_remaining <> qty_in)) THEN
    RAISE EXCEPTION 'MESERR:NOT_INTACT|Dịch của mẻ % đã chuyển / rút / điều chỉnh / xả — không huỷ nạp được nữa', b.batch_code;
  END IF;
  IF coalesce(b.qa_status, 'HOLD') <> 'HOLD' OR EXISTS (SELECT 1 FROM tank_lot WHERE batch_id = b.id AND coalesce(qa_status, 'HOLD') <> 'HOLD') THEN
    RAISE EXCEPTION 'MESERR:QA_DONE|QA bồn đã kết luận cho mẻ % — QA đổi về "Chờ QA" rồi mới huỷ nạp', b.batch_code;
  END IF;

  INSERT INTO tank_fill_void (id, batch_id, tank_id, qty, filled_at, filled_by_name, reason, voided_by, voided_by_name, created_at, updated_at)
  SELECT gen_random_uuid()::text, b.id, mv.tank_id, mv.qty, mv.created_at, mv.created_by_name, v_reason, p->>'actor_id', p->>'actor_name', now(), now()
    FROM tank_movement mv WHERE mv.batch_id = b.id AND mv.kind = 'FILL';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  SELECT coalesce(sum(qty), 0) INTO v_qty FROM tank_movement WHERE batch_id = b.id AND kind = 'FILL';
  DELETE FROM tank_movement WHERE batch_id = b.id;
  DELETE FROM tank_lot WHERE batch_id = b.id;
  DELETE FROM batch_pour_scan WHERE batch_id = b.id;          -- tem đã quét phải quét lại
  UPDATE production_batch SET first_filled_at = NULL, updated_at = now() WHERE id = b.id;
  UPDATE production_tank SET updated_at = now() WHERE id = ANY(v_tanks);   -- tín hiệu realtime cho màn Bồn
  RETURN jsonb_build_object('batch_id', b.id, 'rows', v_n, 'qty', v_qty);
END $f$;
REVOKE ALL ON FUNCTION public.mes_batch_unfill(jsonb) FROM PUBLIC, anon, authenticated;

-- QUYỀN MỚI production.unfill "Huỷ nạp bồn" — cấp cho chức danh giám sát mẻ: đang có quyền duyệt của trưởng ca hoặc quyền chuyển ngoài quy trình
UPDATE "JobTitle"
   SET module_permissions = jsonb_set(module_permissions, '{production}', (module_permissions->'production') || '["unfill"]'::jsonb),
       updated_at = now()
 WHERE jsonb_typeof(module_permissions->'production') = 'array'
   AND (module_permissions->'production') ?| ARRAY['approve_lead', 'off_route']
   AND NOT ((module_permissions->'production') ? 'unfill');
