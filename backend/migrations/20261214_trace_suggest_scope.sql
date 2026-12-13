-- 14/12/2026 — rà Gemini ST-23: ô gợi ý của Truy xuất lô (`trace_suggest`) không cắt phạm vi kho / loại kho.
-- Người chỉ được giao một kho vẫn liệt kê được mã pallet, lô, tên NPP, mã chuyến, biển số của mọi kho
-- (bản `lot_trace` thì đã cắt từ 01/09). Từ khoá đi thẳng vào LIKE nên gõ "%" thành quét cả bảng tồn.
-- Sửa: thêm p_wh_ids / p_categories (cùng nghĩa với lot_trace: NULL = không giới hạn), cắt các kiểu đọc
-- bảng giao dịch (pallet · batch · npp · trip · plate), và escape từ khoá bằng like_esc() ở mọi kiểu.
-- Danh mục (material · cycle · machine · nmsx) giữ nguyên: không chứa dữ liệu giao dịch của kho khác.

BEGIN;

DROP FUNCTION IF EXISTS public.trace_suggest(text, text, int);

CREATE OR REPLACE FUNCTION public.trace_suggest(
  p_kind       text,                -- pallet | material | batch | npp | trip | plate | cycle | machine | nmsx
  p_search     text   DEFAULT NULL,
  p_limit      int    DEFAULT 50,
  p_wh_ids     text[] DEFAULT NULL, -- NULL = toàn quốc (superadmin / NATIONAL)
  p_categories text[] DEFAULT NULL  -- NULL = mọi loại kho
) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  s   text := btrim(coalesce(p_search, ''));
  e   text := coalesce(like_esc(p_search), '');   -- từ khoá đã escape cho LIKE / ILIKE
  lim int  := least(greatest(coalesce(p_limit, 50), 1), 100);
  v   jsonb := '[]'::jsonb;
BEGIN
  IF p_kind = 'material' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', x.c, 'label', x.l)), '[]') INTO v FROM (
      SELECT m.material_code c, m.material_code || ' — ' || coalesce(m.short_name, m.material_description, '') l
        FROM "Material" m
       WHERE m.is_active IS NOT FALSE
         AND (s = '' OR m.material_code ILIKE '%' || e || '%'
              OR m.short_name ILIKE '%' || e || '%' OR m.material_description ILIKE '%' || e || '%')
       ORDER BY m.material_code LIMIT lim) x;
  ELSIF p_kind = 'cycle' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', y.c, 'label', y.c)), '[]') INTO v FROM (
      SELECT x.c FROM (
        SELECT DISTINCT coalesce(nullif(ltrim(btrim(pr.cycle), '0'), ''), '0') c
          FROM packing_runs pr
         WHERE pr.cycle IS NOT NULL AND btrim(pr.cycle) <> ''
           AND (s = '' OR coalesce(nullif(ltrim(btrim(pr.cycle), '0'), ''), '0') ILIKE e || '%')) x
       ORDER BY length(x.c), x.c LIMIT lim) y;
  ELSIF p_kind = 'machine' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', y.m, 'label', y.m)), '[]') INTO v FROM (
      SELECT DISTINCT upper(btrim(u.code)) m FROM (
        SELECT wm.code FROM warehouse_machines wm
        UNION ALL
        SELECT pr.machine_code AS code FROM packing_runs pr) u
       WHERE u.code IS NOT NULL AND btrim(u.code) <> ''
         AND (s = '' OR upper(btrim(u.code)) LIKE upper(e) || '%')
       ORDER BY 1 LIMIT lim) y;
  ELSIF p_kind = 'nmsx' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', y.c, 'label', y.l)), '[]') INTO v FROM (
      SELECT DISTINCT ON (upper(w.nmsx_code))
             upper(w.nmsx_code) c, upper(w.nmsx_code) || ' — ' || w.name l
        FROM "Warehouse" w
       WHERE w.nmsx_code IS NOT NULL AND btrim(w.nmsx_code) <> ''
         AND (s = '' OR w.nmsx_code ILIKE e || '%' OR w.name ILIKE '%' || e || '%')
       ORDER BY upper(w.nmsx_code), w.name LIMIT lim) y;
  ELSIF s = '' THEN
    RETURN v;   -- các kiểu còn lại quét bảng GIAO DỊCH lớn — bắt buộc có từ khóa mới tìm
  ELSIF p_kind = 'pallet' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', x.pc, 'label', x.pc)), '[]') INTO v FROM (
      SELECT DISTINCT ie.pallet_code pc
        FROM "InventoryEntry" ie
        LEFT JOIN "Material" m ON m.id = ie.material_id
       WHERE ie.pallet_code LIKE e || '%'
         AND (p_wh_ids IS NULL OR ie.warehouse_id = ANY(p_wh_ids))
         AND (p_categories IS NULL OR m.category IS NULL OR m.category = ANY(p_categories))
       ORDER BY 1 LIMIT lim) x;
  ELSIF p_kind = 'batch' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', x.b, 'label', x.b)), '[]') INTO v FROM (
      SELECT DISTINCT ie.batch b
        FROM "InventoryEntry" ie
        LEFT JOIN "Material" m ON m.id = ie.material_id
       WHERE ie.batch IS NOT NULL AND ie.batch ILIKE '%' || e || '%'
         AND (p_wh_ids IS NULL OR ie.warehouse_id = ANY(p_wh_ids))
         AND (p_categories IS NULL OR m.category IS NULL OR m.category = ANY(p_categories))
       ORDER BY 1 LIMIT lim) x;
  ELSIF p_kind = 'npp' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', x.n, 'label', x.n)), '[]') INTO v FROM (
      SELECT DISTINCT d.distributor_name n
        FROM "OutboundDelivery" d
        JOIN "GroupDeliveryOrder" g ON g.id = d.gdo_id
       WHERE d.distributor_name IS NOT NULL AND d.distributor_name ILIKE '%' || e || '%'
         AND (p_wh_ids IS NULL OR g.warehouse_id = ANY(p_wh_ids))
       ORDER BY 1 LIMIT lim) x;
  ELSIF p_kind = 'trip' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', x.g, 'label', x.g)), '[]') INTO v FROM (
      SELECT DISTINCT g.group_code g FROM "GroupDeliveryOrder" g
       WHERE g.group_code ILIKE '%' || e || '%'
         AND (p_wh_ids IS NULL OR g.warehouse_id = ANY(p_wh_ids))
       ORDER BY 1 DESC LIMIT lim) x;
  ELSIF p_kind = 'plate' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', x.p, 'label', x.p)), '[]') INTO v FROM (
      SELECT DISTINCT g.license_plate p FROM "GroupDeliveryOrder" g
       WHERE g.license_plate IS NOT NULL
         AND upper(regexp_replace(g.license_plate, '[^A-Za-z0-9]', '', 'g'))
             LIKE '%' || upper(regexp_replace(s, '[^A-Za-z0-9]', '', 'g')) || '%'
         AND (p_wh_ids IS NULL OR g.warehouse_id = ANY(p_wh_ids))
       ORDER BY 1 LIMIT lim) x;
  END IF;
  RETURN v;
END $fn$;

REVOKE ALL ON FUNCTION public.trace_suggest(text, text, int, text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trace_suggest(text, text, int, text[], text[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
