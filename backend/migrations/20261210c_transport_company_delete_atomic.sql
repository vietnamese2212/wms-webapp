-- 10/12/2026 — Xoá ĐVVT/NCC trong MỘT giao dịch (rà Gemini TMS-05).
-- Bản cũ (transportCompanyController.deleteTransportCompany) xoá cứng tài khoản tài xế → xoá xe → rồi mới
-- DELETE công ty qua ba lời gọi PostgREST riêng. Danh sách đếm tham chiếu trước khi xoá không theo kịp các bảng
-- mới (freight_tariff, freight_surcharge, carrier_allocation, carrier_share_target, dispatch_trip) ⇒ bước cuối
-- vấp khoá ngoại, nhưng đội xe + tài khoản tài xế ĐÃ MẤT.
-- Nay ba bước nằm trong một hàm: khoá ngoại nào còn vướng ⇒ cả giao dịch hoàn lại, không mất gì.
BEGIN;

CREATE OR REPLACE FUNCTION public.transport_company_delete(p_id uuid)
RETURNS text
LANGUAGE plpgsql
AS $function$
BEGIN
  PERFORM 1 FROM "TransportCompany" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;

  -- Tài khoản tài xế gắn biển số của đội xe công ty này
  DELETE FROM "Employee" e
   WHERE e.ncc_id = p_id AND e.is_driver = true
     AND e.employee_code IN (SELECT v.license_plate FROM "Vehicle" v WHERE v.ncc_id = p_id);
  DELETE FROM "Vehicle" WHERE ncc_id = p_id;
  DELETE FROM "TransportCompany" WHERE id = p_id;   -- 23503 nếu còn tham chiếu ⇒ hoàn lại cả hàm
  RETURN 'OK';
END $function$;

REVOKE ALL ON FUNCTION public.transport_company_delete(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transport_company_delete(uuid) TO service_role;

COMMIT;
