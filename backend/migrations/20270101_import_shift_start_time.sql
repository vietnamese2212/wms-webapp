-- Giờ bắt đầu của từng ca (Cài đặt WMS → Ca nhập) — app điền sẵn ca theo giờ hiện tại khi mở báo cáo ca, lập mẻ, nhập hàng.
-- Trước đó "Mở ca" luôn điền sẵn Ca 1, không xem giờ. Để trống = app không tự chọn, người dùng phải chọn ca.
ALTER TABLE public."ImportShift" ADD COLUMN IF NOT EXISTS start_time text;
ALTER TABLE public."ImportShift" DROP CONSTRAINT IF EXISTS import_shift_start_time_chk;
ALTER TABLE public."ImportShift" ADD CONSTRAINT import_shift_start_time_chk CHECK (start_time IS NULL OR start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
NOTIFY pgrst, 'reload schema';
