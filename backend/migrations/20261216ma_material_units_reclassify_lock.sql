-- 16/12 (rà Mã hàng): đổi cờ "Đơn vị đo" của một đơn vị phải KHOÁ các mã dùng nó làm đơn vị gốc trước khi soát và chuyển.
--
-- material_units_reclassify (20261128) đếm + soát điều kiện (hệ số nguyên, số / pallet chia hết, tồn không lẻ) bằng một SELECT
-- rồi mới UPDATE. Không khoá dòng thì form sửa mã / nạp Excel ghi cùng lúc lọt vào giữa hai bước: bước soát xét bản cũ, UPDATE
-- lại chạy trên bản người khác vừa ghi (Postgres đọc lại dòng mới nhất khi UPDATE) ⇒ số / pallet chia cụt, hệ số lẻ thành nguyên.
-- Nay p_apply = true thì khoá trước (thứ tự theo id để hai lượt cùng đơn vị không khoá chéo nhau). p_apply = false (chỉ đếm cho
-- màn Cài đặt hỏi trước) không khoá. Phần còn lại giữ nguyên bản đang chạy.

BEGIN;
CREATE OR REPLACE FUNCTION public.material_units_reclassify(p_unit text, p_measure boolean, p_apply boolean, p_actor text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_unit    text := upper(btrim(coalesce(p_unit, '')));
  v_actor   text := left(coalesce(nullif(btrim(p_actor), ''), 'đổi cờ đơn vị đo'), 200);
  v_total   int;
  v_sample  jsonb;
  v_blocked int;
  v_blocks  jsonb;
BEGIN
  IF v_unit = '' THEN RAISE EXCEPTION 'UNIT_BAD_INPUT: Thiếu mã đơn vị'; END IF;

  -- 16/12: khoá mọi mã đang dùng đơn vị này làm đơn vị gốc TRƯỚC khi đếm / soát — sửa mã cùng lúc phải chờ lượt chuyển xong.
  IF p_apply THEN
    PERFORM 1 FROM "Material" WHERE upper(btrim(base_unit)) = v_unit ORDER BY id FOR UPDATE;
  END IF;

  IF p_measure THEN
    -- ĐẾM → ĐO: mọi mã đơn vị gốc này đang có entry unit ⇒ thành quy cách gợi ý. Luôn chuyển trọn (nhân số nguyên).
    SELECT count(*),
           coalesce(jsonb_agg(jsonb_build_object('code', material_code, 'name', coalesce(short_name, material_description),
                    'from', entry_unit || ' = ' || coalesce(units_per_carton::text, '?') || ' ' || v_unit)
                    ORDER BY material_code) FILTER (WHERE rn <= 20), '[]'::jsonb)
      INTO v_total, v_sample
      FROM (SELECT m.*, row_number() OVER (ORDER BY m.material_code) rn FROM "Material" m
             WHERE upper(btrim(m.base_unit)) = v_unit AND COALESCE(btrim(m.entry_unit), '') <> '') x;
    v_blocked := 0; v_blocks := '[]'::jsonb;

    IF p_apply AND v_total > 0 THEN
      UPDATE "Material" m SET
        pack_unit = CASE WHEN COALESCE(m.units_per_carton, 0) > 0 THEN upper(btrim(m.entry_unit)) END,
        pack_size = CASE WHEN COALESCE(m.units_per_carton, 0) > 0 THEN m.units_per_carton END,
        cartons_per_pallet    = CASE WHEN COALESCE(m.units_per_carton, 0) > 0 THEN m.cartons_per_pallet * m.units_per_carton ELSE m.cartons_per_pallet END,
        cartons_per_pallet_mn = CASE WHEN COALESCE(m.units_per_carton, 0) > 0 THEN m.cartons_per_pallet_mn * m.units_per_carton ELSE m.cartons_per_pallet_mn END,
        warehouse_pallet_overrides = CASE
          WHEN COALESCE(m.units_per_carton, 0) > 0 AND jsonb_typeof(m.warehouse_pallet_overrides) = 'array' THEN (
            SELECT coalesce(jsonb_agg(CASE WHEN o ? 'cartons_per_pallet' AND jsonb_typeof(o->'cartons_per_pallet') = 'number'
                                           THEN jsonb_set(o, '{cartons_per_pallet}', to_jsonb((o->>'cartons_per_pallet')::numeric * m.units_per_carton))
                                           ELSE o END), '[]'::jsonb)
              FROM jsonb_array_elements(m.warehouse_pallet_overrides) o)
          ELSE m.warehouse_pallet_overrides END,
        entry_unit = NULL,
        units_per_carton = NULL,
        updated_at = now(),
        updated_by = v_actor
      WHERE upper(btrim(m.base_unit)) = v_unit AND COALESCE(btrim(m.entry_unit), '') <> '';
    END IF;

  ELSE
    -- ĐO → ĐẾM: quy cách gợi ý ⇒ entry unit thật. Chuyển được khi: hệ số nguyên (units_per_carton là số nguyên), số / pallet
    -- chia hết cho hệ số (số / pallet theo thùng là số nguyên), tồn kho của mã không có số lẻ (mã đếm có thùng ⇒ số nguyên).
    WITH c AS (
      SELECT m.*,
             array_remove(ARRAY[
               CASE WHEN m.pack_size <> trunc(m.pack_size) THEN '1 ' || m.pack_unit || ' = ' || m.pack_size || ' ' || v_unit || ' — hệ số phải là số nguyên' END,
               CASE WHEN m.cartons_per_pallet IS NOT NULL AND m.pack_size = trunc(m.pack_size) AND m.cartons_per_pallet % m.pack_size::int <> 0
                    THEN 'số / pallet ' || m.cartons_per_pallet || ' ' || v_unit || ' không chia hết cho ' || m.pack_size END,
               CASE WHEN m.cartons_per_pallet_mn IS NOT NULL AND m.pack_size = trunc(m.pack_size) AND m.cartons_per_pallet_mn % m.pack_size::int <> 0
                    THEN 'số / pallet (miền Nam) ' || m.cartons_per_pallet_mn || ' ' || v_unit || ' không chia hết cho ' || m.pack_size END,
               CASE WHEN jsonb_typeof(m.warehouse_pallet_overrides) = 'array' AND EXISTS (
                      SELECT 1 FROM jsonb_array_elements(m.warehouse_pallet_overrides) o
                       WHERE jsonb_typeof(o->'cartons_per_pallet') = 'number'
                         AND mod((o->>'cartons_per_pallet')::numeric, m.pack_size) <> 0)
                    THEN 'số / pallet riêng của kho không chia hết cho ' || m.pack_size END,
               CASE WHEN EXISTS (
                      SELECT 1 FROM "InventoryEntry" e
                       WHERE e.material_id = m.id
                         AND (COALESCE(e.cartons_remaining, 0) <> trunc(COALESCE(e.cartons_remaining, 0))
                              OR COALESCE(e.cartons_imported, 0) <> trunc(COALESCE(e.cartons_imported, 0))))
                    THEN 'đang có tồn kho số lẻ theo ' || v_unit END
             ], NULL) AS reasons,
             row_number() OVER (ORDER BY m.material_code) rn
        FROM "Material" m
       WHERE upper(btrim(m.base_unit)) = v_unit AND m.pack_unit IS NOT NULL
    )
    SELECT count(*),
           coalesce(jsonb_agg(jsonb_build_object('code', material_code, 'name', coalesce(short_name, material_description),
                    'from', pack_unit || ' = ' || pack_size || ' ' || v_unit)
                    ORDER BY material_code) FILTER (WHERE rn <= 20), '[]'::jsonb),
           count(*) FILTER (WHERE cardinality(reasons) > 0),
           coalesce(jsonb_agg(jsonb_build_object('code', material_code, 'name', coalesce(short_name, material_description),
                    'reason', array_to_string(reasons, ' · '))
                    ORDER BY material_code) FILTER (WHERE cardinality(reasons) > 0), '[]'::jsonb)
      INTO v_total, v_sample, v_blocked, v_blocks
      FROM c;

    IF p_apply AND v_blocked > 0 THEN
      RAISE EXCEPTION 'UNIT_RECLASSIFY_BLOCKED: % mã dùng % làm đơn vị gốc không chuyển sang đơn vị đếm được (vd %: %) — sửa các mã đó ở Mã hàng trước',
        v_blocked, v_unit, v_blocks->0->>'code', v_blocks->0->>'reason';
    END IF;

    IF p_apply AND v_total > 0 THEN
      UPDATE "Material" m SET
        entry_unit = upper(btrim(m.pack_unit)),
        units_per_carton = m.pack_size::int,
        cartons_per_pallet    = m.cartons_per_pallet / m.pack_size::int,
        cartons_per_pallet_mn = m.cartons_per_pallet_mn / m.pack_size::int,
        warehouse_pallet_overrides = CASE
          WHEN jsonb_typeof(m.warehouse_pallet_overrides) = 'array' THEN (
            SELECT coalesce(jsonb_agg(CASE WHEN o ? 'cartons_per_pallet' AND jsonb_typeof(o->'cartons_per_pallet') = 'number'
                                           THEN jsonb_set(o, '{cartons_per_pallet}', to_jsonb((o->>'cartons_per_pallet')::numeric / m.pack_size))
                                           ELSE o END), '[]'::jsonb)
              FROM jsonb_array_elements(m.warehouse_pallet_overrides) o)
          ELSE m.warehouse_pallet_overrides END,
        pack_unit = NULL,
        pack_size = NULL,
        updated_at = now(),
        updated_by = v_actor
      WHERE upper(btrim(m.base_unit)) = v_unit AND m.pack_unit IS NOT NULL;
    END IF;
  END IF;

  RETURN jsonb_build_object('unit', v_unit, 'measure', p_measure, 'total', v_total, 'sample', v_sample,
                            'blocked', v_blocked, 'blockers', v_blocks, 'applied', p_apply AND v_blocked = 0);
END $function$;

-- Hàm chỉ chạy từ backend / trigger danh mục (service role) — không mở cho vai đăng nhập / ẩn danh.
REVOKE ALL ON FUNCTION public.material_units_reclassify(text, boolean, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.material_units_reclassify(text, boolean, boolean, text) TO service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
