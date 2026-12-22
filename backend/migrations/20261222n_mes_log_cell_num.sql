-- 22/12/2026 — Phiếu theo dõi mẻ: ô SỐ (kind 'num') chỉ nhận số (vận hành thử 22/12).
-- Lỗi: mes_log_cell chỉ kiểm ô Giờ ⇒ ô số nhận "chưa đo", "mười hai"… và ô bắt buộc được tính là đã ghi.
-- Nay: controller đọc giá trị bằng parseVnNumber (một luật đọc số cho cả app) và gửi num_ok; hàm chặn ô số có chữ
-- (MESERR:NUM → 422 MES_NUM). Số ngoài ngưỡng min / max vẫn lưu, màn hình tô đỏ như cũ. Cửa PUT trọn phiếu kiểm cùng luật ở controller.
BEGIN;

CREATE OR REPLACE FUNCTION public.mes_log_cell(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  b record; l record; f record;
  v_form   text := p->>'form';
  v_op     text := coalesce(nullif(p->>'op', ''), 'set');
  v_key    text := nullif(p->>'key', '');
  v_hasval boolean := (p ? 'value') AND jsonb_typeof(p->'value') = 'string';
  v_val    text := btrim(coalesce(p->>'value', ''));
  v_who    text := p->>'actor_name';
  v_hhmm   text := to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI');
  v_blocks jsonb; v_data jsonb; v_stamps jsonb; v_kind text; v_err text; v_old text; v_m text[];
BEGIN
  SELECT * INTO b FROM production_batch WHERE id = p->>'batch_id' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MESERR:NOT_FOUND|Không tìm thấy mẻ'; END IF;
  -- một người ghi một lúc trên MỘT phiếu của mẻ (các phiếu / mẻ khác không chờ nhau)
  PERFORM pg_advisory_xact_lock(hashtext('mes_log:' || b.id || ':' || coalesce(v_form, '')));
  v_err := mes_batch_form_error(b.id, v_form);   -- mẻ huỷ · mẫu không có / đã ngưng · phiếu bổ sung chưa thêm vào mẻ
  IF v_err IS NOT NULL THEN RAISE EXCEPTION 'MESERR:%', v_err; END IF;
  SELECT * INTO f FROM production_process_form WHERE code = v_form;
  SELECT * INTO l FROM batch_process_log WHERE batch_id = b.id AND form = v_form FOR UPDATE;
  IF l.id IS NOT NULL AND l.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'MESERR:PROCESS_LOG_CONFIRMED|Phiếu đã được QA xác nhận — bỏ xác nhận rồi mới ghi được';
  END IF;
  v_blocks := COALESCE(l.blocks, f.blocks, '[]'::jsonb);
  v_data   := COALESCE(l.data, '{}'::jsonb);
  v_stamps := COALESCE(l.stamps, '{}'::jsonb);
  IF l.id IS NULL THEN
    -- phiếu mới: điền sẵn những gì mẻ đã biết (ô khai "điền sẵn" ở mẫu) — cùng luật form cũ
    SELECT v_data || COALESCE(jsonb_object_agg(fld->>'key',
             CASE fld->>'prefill' WHEN 'machine_code' THEN b.machine_code ELSE replace(trim_scale(b.planned_qty)::text, '.', ',') END), '{}'::jsonb)
      INTO v_data
      FROM jsonb_array_elements(v_blocks) blk,
           jsonb_array_elements(CASE WHEN blk->>'type' = 'fields' THEN blk->'fields' ELSE '[]'::jsonb END) fld
     WHERE (fld->>'prefill' = 'machine_code' AND nullif(btrim(b.machine_code), '') IS NOT NULL)
        OR (fld->>'prefill' = 'planned_qty' AND b.planned_qty IS NOT NULL);
  END IF;

  IF v_op = 'start' THEN
    -- BẮT ĐẦU: mốc giờ đầu tiên của phiếu (ô Giờ đầu tiên của các nhóm ô, theo thứ tự trên mẫu)
    SELECT fld.v->>'key' INTO v_key
      FROM jsonb_array_elements(v_blocks) WITH ORDINALITY AS blk(v, bi),
           jsonb_array_elements(CASE WHEN blk.v->>'type' = 'fields' THEN blk.v->'fields' ELSE '[]'::jsonb END) WITH ORDINALITY AS fld(v, fi)
     WHERE fld.v->>'kind' = 'time'
     ORDER BY blk.bi, fld.fi LIMIT 1;
    IF v_key IS NOT NULL AND COALESCE(btrim(v_data->>v_key), '') = '' THEN
      v_data := v_data || jsonb_build_object(v_key, v_hhmm);
      v_stamps := v_stamps || jsonb_build_object(v_key, jsonb_build_object('by', v_who, 'at', now()));
    ELSIF l.id IS NOT NULL THEN
      RETURN jsonb_build_object('key', v_key, 'value', v_data->>v_key, 'changed', false);   -- đã bắt đầu từ trước
    END IF;
  ELSE
    IF v_key IS NULL THEN RAISE EXCEPTION 'MESERR:KEY|Thiếu mã ô'; END IF;
    -- loại ô: ô của nhóm ô, hoặc ô của bảng theo dõi (<bảng>_<lần>_<cột>_<ô>)
    SELECT fld->>'kind' INTO v_kind
      FROM jsonb_array_elements(v_blocks) blk,
           jsonb_array_elements(CASE WHEN blk->>'type' = 'fields' THEN blk->'fields' ELSE '[]'::jsonb END) fld
     WHERE fld->>'key' = v_key LIMIT 1;
    IF v_kind IS NULL THEN
      v_m := regexp_match(v_key, '^([a-z][a-z0-9]{0,11})_([0-9]{1,2})_([a-z0-9]{1,8})_([a-z0-9]{1,8})$');
      IF v_m IS NOT NULL THEN
        SELECT c->>'kind' INTO v_kind
          FROM jsonb_array_elements(v_blocks) blk,
               jsonb_array_elements(CASE WHEN blk->>'type' = 'grid' THEN blk->'cells' ELSE '[]'::jsonb END) c
         WHERE blk->>'key' = v_m[1] AND v_m[2]::int BETWEEN 1 AND (blk->>'rows')::int AND c->>'key' = v_m[4]
           AND EXISTS (SELECT 1 FROM jsonb_array_elements(blk->'cols') co WHERE co->>'key' = v_m[3])
         LIMIT 1;
      END IF;
    END IF;
    IF v_kind IS NULL THEN RAISE EXCEPTION 'MESERR:KEY|Phiếu không có ô này (mẫu vừa đổi?) — tải lại phiếu'; END IF;
    v_old := COALESCE(btrim(v_data->>v_key), '');
    IF NOT v_hasval THEN
      -- BẤM Ô GIỜ = giờ máy chủ + người bấm. Ô đã có giờ ⇒ báo (hai người cùng bấm / bấm đúp) — sửa giờ thì nhập giờ
      IF v_kind <> 'time' THEN RAISE EXCEPTION 'MESERR:KIND|Ô này không phải ô giờ — nhập giá trị'; END IF;
      IF v_old <> '' THEN RAISE EXCEPTION 'MESERR:ALREADY|Ô này đã ghi lúc % — bấm vào ô để sửa giờ', v_old; END IF;
      v_val := v_hhmm;
      v_stamps := v_stamps || jsonb_build_object(v_key, jsonb_build_object('by', v_who, 'at', now()));
    ELSE
      IF length(v_val) > 300 THEN RAISE EXCEPTION 'MESERR:TOO_LONG|Tối đa 300 ký tự'; END IF;
      IF v_kind = 'time' AND v_val <> '' AND v_val !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
        RAISE EXCEPTION 'MESERR:TIME|Giờ ghi dạng HH:MM (vd 08:30)';
      END IF;
      -- 22/12: ô SỐ chỉ nhận số — "chưa đo" / "mười hai" từng lọt và làm ô bắt buộc coi như đã ghi. Cách đọc số kiểu Việt Nam
      -- nằm ở MỘT chỗ (parseVnNumber, backend/src/utils/vnNumber.ts): controller đọc rồi gửi num_ok; hàm này chỉ biết ô nào là ô số.
      -- Số ngoài ngưỡng vẫn lưu (màn hình tô đỏ) — chỉ chặn chữ không phải số.
      IF v_kind = 'num' AND v_val <> '' AND NOT coalesce((p->>'num_ok')::boolean, false) THEN
        RAISE EXCEPTION 'MESERR:NUM|Ô này chỉ nhận số (vd 12,5) — "%" không phải số', left(v_val, 40);
      END IF;
      IF v_val = v_old THEN RETURN jsonb_build_object('key', v_key, 'value', v_val, 'changed', false); END IF;
      -- ô trống ⇒ người ghi + lúc ghi; ô đã có ⇒ giữ người ghi đầu, thêm người sửa + lúc sửa (lưu vết, luật 17/11)
      v_stamps := v_stamps || jsonb_build_object(v_key, CASE WHEN v_old = '' THEN jsonb_build_object('by', v_who, 'at', now())
                    ELSE COALESCE(v_stamps->v_key, '{}'::jsonb) || jsonb_build_object('edited_by', v_who, 'edited_at', now()) END);
    END IF;
    v_data := CASE WHEN v_val = '' THEN v_data - v_key ELSE v_data || jsonb_build_object(v_key, v_val) END;
  END IF;

  IF l.id IS NULL THEN
    INSERT INTO batch_process_log (id, batch_id, form, data, stamps, created_by_name, updated_by_name, created_at, updated_at)
    VALUES (gen_random_uuid()::text, b.id, v_form, v_data, v_stamps, v_who, v_who, now(), now());
  ELSE
    UPDATE batch_process_log SET data = v_data, stamps = v_stamps, updated_by_name = v_who, updated_at = now() WHERE id = l.id;
  END IF;
  RETURN jsonb_build_object('key', v_key, 'value', v_data->>v_key, 'changed', true);
END $function$;

REVOKE ALL ON FUNCTION public.mes_log_cell(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mes_log_cell(jsonb) TO service_role;

COMMIT;
