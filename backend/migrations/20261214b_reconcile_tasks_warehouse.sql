-- 14/12/2026 — rà Gemini OUT-06: hàng chờ "Cần xử lý" (đối chiếu SAP ↔ WMS) không có phạm vi kho.
-- reconcile_tasks không mang kho ⇒ danh sách / ô đếm trả việc của MỌI kho, và nút "Áp SAP" ghi
-- cartons_ordered vào dòng hàng của chuyến kho khác. Thêm cột kho + loại kho, điền bằng trigger từ
-- chuyến (gdo_id, rồi group_code) để MỌI cửa ghi (engine đối chiếu, replanKhvcGroups) đi chung một luật.

BEGIN;

ALTER TABLE public.reconcile_tasks
  ADD COLUMN IF NOT EXISTS warehouse_id   text,
  ADD COLUMN IF NOT EXISTS warehouse_type text;

CREATE OR REPLACE FUNCTION public.reconcile_task_fill_wh() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.warehouse_id IS NULL THEN
    SELECT g.warehouse_id, g.warehouse_type INTO NEW.warehouse_id, NEW.warehouse_type
      FROM "GroupDeliveryOrder" g
     WHERE (NEW.gdo_id IS NOT NULL AND g.id = NEW.gdo_id)
        OR (NEW.gdo_id IS NULL AND NEW.group_code IS NOT NULL AND g.group_code = NEW.group_code)
     LIMIT 1;
  END IF;
  RETURN NEW;
END $fn$;

DROP TRIGGER IF EXISTS trg_reconcile_task_fill_wh ON public.reconcile_tasks;
CREATE TRIGGER trg_reconcile_task_fill_wh BEFORE INSERT ON public.reconcile_tasks
  FOR EACH ROW EXECUTE FUNCTION public.reconcile_task_fill_wh();

-- Dữ liệu cũ: theo gdo_id trước, rồi theo group_code (chuyến dựng lại đổi id nhưng giữ Số xe)
UPDATE public.reconcile_tasks t SET warehouse_id = g.warehouse_id, warehouse_type = g.warehouse_type
  FROM "GroupDeliveryOrder" g WHERE t.warehouse_id IS NULL AND t.gdo_id IS NOT NULL AND g.id = t.gdo_id;
UPDATE public.reconcile_tasks t SET warehouse_id = g.warehouse_id, warehouse_type = g.warehouse_type
  FROM "GroupDeliveryOrder" g WHERE t.warehouse_id IS NULL AND t.group_code IS NOT NULL AND g.group_code = t.group_code;

CREATE INDEX IF NOT EXISTS idx_reconcile_tasks_status_wh ON public.reconcile_tasks (status, warehouse_id, created_at DESC);

NOTIFY pgrst, 'reload schema';

COMMIT;
