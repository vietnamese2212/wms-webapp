// MES-S5 (17/12): không có mẫu phiếu theo dõi nào đang dùng ⇒ DB bỏ hẳn bước mở / đóng phiếu (mes_log_unopened, mes_log_pending).
// Chủ đích là không chặn, nhưng ba màn phải BÁO — trước đây mẻ chạy trọn mà không ai biết là không có phiếu.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { hasMainForm } from '../../../frontend/src/config/processForms'

const f = (is_active: boolean, optional: boolean) => ({ code: 'X', is_active, optional })
describe('hasMainForm — cùng điều kiện với hàm DB mes_log_unopened', () => {
  it('trống · chỉ có mẫu ngưng · chỉ có phiếu bổ sung ⇒ chưa có', () => {
    expect(hasMainForm([])).toBe(false)
    expect(hasMainForm([f(false, false)])).toBe(false)
    expect(hasMainForm([f(true, true)])).toBe(false)
  })
  it('một mẫu thường đang dùng là đủ', () => expect(hasMainForm([f(false, false), f(true, false)])).toBe(true))
})
describe('ba màn đều báo khi chưa có mẫu phiếu', () => {
  const src = (p: string) => readFileSync(resolve(__dirname, '../../../frontend/src', p), 'utf8')
  it.each(['pages/wms/ProductionBatchDetail.tsx', 'components/wms/production/BatchFormSheet.tsx', 'components/wms/production/ProcessFormSettings.tsx'])('%s', p => {
    expect(src(p)).toContain('<NoProcessFormNotice')
  })
})
