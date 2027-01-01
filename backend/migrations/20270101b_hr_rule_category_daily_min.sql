-- Loại quy định: số câu tối thiểu mỗi buổi ôn (user 01/01/2027: lái xe nâng phải được nhắc an toàn mỗi ngày).
-- 0 = như cũ, chỉ chia theo tỷ lệ. Người không có câu nào thuộc loại đó thì không bị ảnh hưởng.
ALTER TABLE public.hr_rule_categories ADD COLUMN IF NOT EXISTS daily_min integer NOT NULL DEFAULT 0;
ALTER TABLE public.hr_rule_categories DROP CONSTRAINT IF EXISTS hr_rule_categories_daily_min_ok;
ALTER TABLE public.hr_rule_categories ADD CONSTRAINT hr_rule_categories_daily_min_ok CHECK (daily_min BETWEEN 0 AND 20);
NOTIFY pgrst, 'reload schema';
