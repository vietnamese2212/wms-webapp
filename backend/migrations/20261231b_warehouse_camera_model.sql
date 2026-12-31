-- Kho dùng model camera nào (31/12). Trống = chưa dùng camera ⇒ kho đó không hiện trong ô "Ghi vào kho" của trạm camera.
-- Giá trị khớp CAMERA_MODELS (backend/src/utils/cameraModels.ts) và LINKED_CAMS (frontend/src/utils/cognexCam.ts).
ALTER TABLE "Warehouse" ADD COLUMN IF NOT EXISTS camera_model text;
ALTER TABLE "Warehouse" DROP CONSTRAINT IF EXISTS "Warehouse_camera_model_check";
ALTER TABLE "Warehouse" ADD CONSTRAINT "Warehouse_camera_model_check" CHECK (camera_model IN ('sentech', 'cognex'));
-- Kho đang có camera gửi về thì giữ nguyên đang chạy (tới nay chỉ có Sentech)
UPDATE "Warehouse" w SET camera_model = 'sentech'
 WHERE camera_model IS NULL AND (EXISTS (SELECT 1 FROM automation_wrap_passes p WHERE p.warehouse_id = w.id) OR EXISTS (SELECT 1 FROM automation_fork_moves m WHERE m.warehouse_id = w.id));
NOTIFY pgrst, 'reload schema';
