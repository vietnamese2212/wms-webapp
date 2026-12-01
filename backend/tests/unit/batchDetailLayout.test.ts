// 1/12 (user): trang mẻ — "từ phiếu theo dõi trở xuống thể hiện dạng expand, mặc định đóng"; "nút gắn bồn đem ra ngoài, gom chọn bồn trộn
// trong đó luôn (bỏ action sửa bồn)"; "các diễn giải đưa vào tooltip — dài dòng, chiếm không gian". Khoá ba ý đó bằng nguồn.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'

const fe = (p: string) => readFileSync(path.join(__dirname, '../../../frontend/src', p), 'utf8')

describe('Trang mẻ — khối phụ đóng sẵn, một nút Gắn bồn', () => {
  const src = fe('pages/wms/ProductionBatchDetail.tsx')
  it('4 khối dưới bảng nguyên liệu là CollapseSection đóng sẵn', () => {
    for (const t of ['sec-forms', 'sec-rm-log', 'sec-lots', 'sec-moves'])
      expect(src).toMatch(new RegExp(`<CollapseSection[^>]*defaultOpen=\\{false\\}[^>]*testid="${t}"`))
  })
  it('nút Gắn bồn có ở cả máy tính và điện thoại, nằm ngoài khối thu gọn của thông số', () => {
    expect(src).toContain("tankBtn('batch-stage-open')")
    expect(src).toContain("tankBtn('batch-stage-open-m')")
  })
  it('không còn action "Sửa / đổi bồn"; form bồn tự tính quyền theo từng mẻ', () => {
    expect(src).not.toContain('Sửa / đổi bồn')
    expect(src).toContain('<StageTanksSheet open={stageOpen} onClose={() => setStageOpen(false)} batch={b} P={P} />')
  })
  it('form Sửa mẻ không còn ô chọn bồn', () => expect(fe('components/wms/production/BatchFormSheet.tsx')).toMatch(/\{!editing && <TankPicker testid="batch-tanks"/))
})

describe('Diễn giải dài vào nút ⓘ', () => {
  it('FormSheet: mô tả dài hơn ngưỡng vào ⓘ cạnh tiêu đề, không tự nhận tiêu điểm', () => {
    const src = fe('components/shared/FormSheet.tsx')
    expect(src).toContain('FORM_DESC_TIP_FROM')
    expect(src).toMatch(/<InfoTip tip=\{description\} noFocus \/>/)
    expect(src).toMatch(/\{description && !longDesc && <p/)
  })
  it('Cài đặt MES: diễn giải của công tắc nằm ở tip, không in dưới tên', () => {
    const src = fe('pages/wms/ProductionSettings.tsx')
    expect(src).not.toMatch(/desc=\{<>/)
  })
  it('trang mẻ không in đoạn giải thích dưới hàng thông số', () => {
    const src = fe('pages/wms/ProductionBatchDetail.tsx')
    expect(src).not.toMatch(/<p className="text-\[11px\][^"]*" data-testid="(no-norm-note|nvl-locked|need-open)"/)
  })
})
