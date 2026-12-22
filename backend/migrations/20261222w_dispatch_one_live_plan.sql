-- 22/12/2026 (gói 90 — ngày điều vận ngẫu nhiên): bốn lỗ của bàn ghép xe.
-- (1) Mỗi kho × ngày × mảng MỘT kế hoạch còn sống, kể cả bản đã xác nhận. Chỉ mục cũ chỉ gác nháp / chờ ĐVVT ⇒ lập lại (không cờ reuse) hoặc
--     lập lại đúng lúc người khác Xác nhận thì ra kế hoạch thứ hai cho ngày đã chốt (luật C95 mới chỉ giữ ở nút Xem đơn).
-- (2) Dời xe sang ngày có đơn đó đang nằm KHUNG CHỜ ⇒ đơn đứng hai dòng trong kế hoạch đích (6 pallet / 3); phần còn chờ của đơn chia xe thì kẹt lại
--     ngày cũ. Nay: dòng chờ của kế hoạch đích nhường chỗ, phần chờ ở kế hoạch nguồn đi theo xe (một đơn chỉ đi một ngày).
-- (3) Rào "một đơn trên xe ở một kế hoạch" kiểm rồi mới ghi, không khoá ⇒ hai người ghép hai ngày cùng lúc thì cùng đơn lên xe ở cả hai ngày.
-- (4) Đơn lên xe ở ngày khác thì rời khung chờ của MỌI kế hoạch còn sống; trước đây bỏ sót kế hoạch đã xác nhận ⇒ mở Sửa kéo lại được, đơn lên xe hai ngày.
BEGIN;
DO $$
DECLARE d text;
BEGIN
  SELECT string_agg(x, '; ') INTO d FROM (SELECT warehouse_id || ' ' || plan_date || ' ' || segment x FROM public.dispatch_plan WHERE status <> 'DISCARDED' GROUP BY warehouse_id, plan_date, segment HAVING count(*) > 1) q;
  IF d IS NOT NULL THEN RAISE EXCEPTION 'Còn ngày có hai kế hoạch điều vận sống, gộp trước rồi áp lại: %', d; END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_dispatch_plan_live ON public.dispatch_plan (warehouse_id, plan_date, segment) WHERE status <> 'DISCARDED';
DROP INDEX IF EXISTS public.uq_dispatch_plan_open;

CREATE OR REPLACE FUNCTION public.dispatch_move_trips_date(p_trip_ids uuid[], p_seqs integer[], p_target uuid, p_gcs text[], p_date date, p_actor text)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
DECLARE
  n integer := 0;
  kept jsonb;
  src uuid[];
  mv_ods text[];
  started text;
BEGIN
  -- kho bấm Bắt đầu chen giữa lúc bàn kiểm và lúc dời ⇒ khoá chuyến rồi hỏi lại trong cùng giao dịch
  PERFORM 1 FROM public."GroupDeliveryOrder" g WHERE g.group_code = ANY (p_gcs) FOR UPDATE;
  SELECT g.group_code INTO started FROM public."GroupDeliveryOrder" g WHERE g.group_code = ANY (p_gcs) AND g.status IN ('IN_PROGRESS', 'PAUSED', 'COMPLETED') LIMIT 1;
  IF started IS NOT NULL THEN RAISE EXCEPTION 'TRIP_STARTED: Xe % vừa được kho bắt đầu — tải lại bàn; kho Bỏ bắt đầu trước rồi mới đổi ngày', started; END IF;
  SELECT array_agg(DISTINCT plan_id) INTO src FROM public.dispatch_trip WHERE id = ANY (p_trip_ids) AND plan_id <> p_target;
  SELECT array_agg(DISTINCT od_number) INTO mv_ods FROM public.dispatch_trip_od WHERE trip_id = ANY (p_trip_ids);
  UPDATE public.dispatch_trip t SET plan_id = p_target, seq = s.seq, updated_at = now()
    FROM unnest(p_trip_ids, p_seqs) AS s(id, seq) WHERE t.id = s.id;
  DELETE FROM public.dispatch_trip_od o WHERE o.plan_id = p_target AND o.trip_id IS NULL AND o.od_number = ANY (mv_ods);
  UPDATE public.dispatch_trip_od SET plan_id = p_target WHERE trip_id = ANY (p_trip_ids);
  UPDATE public.dispatch_trip_od SET plan_id = p_target, updated_at = now() WHERE plan_id = ANY (src) AND trip_id IS NULL AND od_number = ANY (mv_ods);
  IF coalesce(array_length(p_gcs, 1), 0) > 0 THEN
    SELECT coalesce(jsonb_agg(to_jsonb(k) || jsonb_build_object('export_date', p_date, 'uploaded_by', p_actor, 'updated_at', now())), '[]'::jsonb) INTO kept
      FROM public.khvc_lines k WHERE k.group_code = ANY (p_gcs) AND k.sync_status IS DISTINCT FROM 'OBSOLETE';
    DELETE FROM public.khvc_lines k WHERE k.group_code = ANY (p_gcs) AND k.sync_status IS DISTINCT FROM 'OBSOLETE';
    INSERT INTO public.khvc_lines SELECT * FROM jsonb_populate_recordset(NULL::public.khvc_lines, kept);
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  RETURN n;
END $function$;

CREATE OR REPLACE FUNCTION public.dispatch_od_one_open_vehicle()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  fam text[];
  hit record;
BEGIN
  IF NEW.trip_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.trip_id IS NOT DISTINCT FROM OLD.trip_id AND NEW.od_number = OLD.od_number THEN RETURN NEW; END IF;
  -- khoá theo plant tới hết giao dịch: hai lượt ghép hai ngày cùng lúc không thấy dòng chưa ghi xong của nhau (một khoá / plant ⇒ không khoá vòng)
  PERFORM pg_advisory_xact_lock(hashtextextended('dispatch_od:' || (SELECT coalesce(w.sap_plant, w.id::text) FROM public.dispatch_plan p JOIN public."Warehouse" w ON w.id = p.warehouse_id WHERE p.id = NEW.plan_id), 0));
  fam := public.od_family(NEW.od_number);
  SELECT o.od_number, p.plan_date, p.created_by, t.seq INTO hit
    FROM public.dispatch_trip_od o
    JOIN public.dispatch_plan p ON p.id = o.plan_id
    JOIN public.dispatch_trip t ON t.id = o.trip_id
   WHERE o.od_number = ANY (fam)
     AND o.plan_id <> NEW.plan_id
     AND o.trip_id IS NOT NULL
     -- xe NHÁP trên kế hoạch đã xác nhận cũng tính: kế hoạch chỉ đổi sang "mở một phần" sau khi đơn đã lên xe mới
     AND (p.status IN ('DRAFT', 'TENDERED') OR (p.status = 'CONFIRMED' AND t.status <> 'CONFIRMED'))
     AND t.status <> 'DISCARDED'
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'OD_ON_OTHER_PLAN: DO % đang xếp trên xe #% của nháp ngày % (%)% — "Kéo về đây" ở tab Đang xếp nơi khác, hoặc bên kia gỡ trước',
      hit.od_number, hit.seq, to_char(hit.plan_date, 'DD/MM/YYYY'), coalesce(hit.created_by, '?'),
      CASE WHEN hit.od_number <> NEW.od_number THEN format(' — cùng họ với DO %s', NEW.od_number) ELSE '' END
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.dispatch_od_leave_other_pools()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  m_plan uuid[];
  m_od text[];
  touched uuid[];
BEGIN
  -- dòng vừa LÊN XE trong câu lệnh này: thêm mới có trip_id · sửa từ trip_id NULL sang có
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(n.plan_id), array_agg(n.od_number) INTO m_plan, m_od FROM new_rows n WHERE n.trip_id IS NOT NULL;
  ELSE
    SELECT array_agg(n.plan_id), array_agg(n.od_number) INTO m_plan, m_od
      FROM new_rows n JOIN old_rows o ON o.id = n.id
     WHERE n.trip_id IS NOT NULL AND o.trip_id IS NULL;
  END IF;
  IF m_od IS NULL THEN RETURN NULL; END IF;

  WITH fam AS (
    SELECT DISTINCT m.plan_id, f.od
      FROM unnest(m_plan, m_od) AS m(plan_id, od_number)
      CROSS JOIN LATERAL unnest(public.od_family(m.od_number)) AS f(od)
  ), gone AS (
    DELETE FROM public.dispatch_trip_od o
     USING public.dispatch_plan p, fam
     WHERE o.plan_id = p.id AND o.plan_id <> fam.plan_id AND o.trip_id IS NULL
       AND o.od_number = fam.od
       AND p.status <> 'DISCARDED'   -- cả kế hoạch đã xác nhận: khung chờ của nó vẫn kéo được khi Sửa (22/12)
    RETURNING o.plan_id)
  SELECT array_agg(DISTINCT plan_id) INTO touched FROM gone;

  IF touched IS NOT NULL THEN
    UPDATE public.dispatch_plan p
       SET summary = jsonb_set(coalesce(p.summary, '{}'::jsonb), '{pool_ods}',
                               to_jsonb((SELECT count(DISTINCT o.od_number) FROM public.dispatch_trip_od o WHERE o.plan_id = p.id AND o.trip_id IS NULL)))
     WHERE p.id = ANY (touched);
  END IF;
  RETURN NULL;
END $function$;
COMMIT;
