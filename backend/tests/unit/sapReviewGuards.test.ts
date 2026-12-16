// Lưới tĩnh của đợt rà SAP · Điều vận (16/12) — những luật không gọi API nào đo được tại máy.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const ROOT = join(__dirname, '..', '..', '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const walk = (d: string): string[] => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [] })

describe('SAP-12 — header Permissions-Policy khớp tính năng trình duyệt mà app dùng', () => {
  const policy = /"Permissions-Policy"[\s\S]{0,80}?"value":\s*"([^"]+)"/.exec(read('vercel.json'))?.[1] ?? ''
  const src = walk(join(ROOT, 'frontend', 'src')).map(f => readFileSync(f, 'utf8')).join('\n')
  it('app gọi navigator.geolocation ⇒ geolocation phải mở cho chính app (đóng "()" thì nút Lấy vị trí điện thoại luôn báo "chưa cho phép")', () => {
    expect(src).toMatch(/navigator\.geolocation/)
    expect(policy).toMatch(/geolocation=\(self\)/)
  })
  it('camera mở cho app (quét QR); micro không dùng thì đóng', () => {
    expect(policy).toMatch(/camera=\(self\)/)
    if (!/getUserMedia\([^)]*audio:\s*true/.test(src)) expect(policy).toMatch(/microphone=\(\)/)
  })
})

describe('SAP-15 — máy định vị không đè ghim của người', () => {
  it('câu ghi toạ độ của lượt định vị hàng loạt có điều kiện geo_source rỗng hoặc của máy, và kiểm số dòng trúng', () => {
    const s = read('backend/src/controllers/masterdata/customerGeoController.ts')
    const i = s.indexOf('geo_source: source, geo_accuracy_m: p.accuracy_m')
    expect(i).toBeGreaterThan(0)
    const stmt = s.slice(i, i + 500)
    expect(stmt).toMatch(/\.or\(`geo_source\.is\.null,geo_source\.in\./)
    expect(stmt).toMatch(/!hit\?\.length/)
  })
})

describe('SAP-09 — không nơi nào tự đọc replaced_by_od để suy "DO nào thay DO nào"', () => {
  it('chỉ services/odLineage và các cửa ghi / hiển thị trạng thái một DO được chạm cột này', () => {
    const bad = walk(join(ROOT, 'backend', 'src')).filter(f => /\.in\('replaced_by_od'/.test(readFileSync(f, 'utf8')))
    expect(bad).toEqual([])
  })
})

describe('SAP-N4 — nút Đổi số DO cùng quyền với route', () => {
  it('route renumber nhận external_khvc.edit ⇒ FE phải hỏi đúng quyền đó cho nút Đổi số', () => {
    expect(read('backend/src/routes/tms.ts')).toMatch(/khvc\/renumber',\s*requireAnyPerm\(\['dispatch', 'confirm'\], \['external_khvc', 'edit'\]\)/)
    expect(read('frontend/src/pages/tms/Dispatch.tsx')).toMatch(/canRenumberKhvc = canConfirm \|\| can\(perms, 'external_khvc', 'edit'\)/)
    expect(read('frontend/src/components/tms/DispatchDecisionQueue.tsx')).toMatch(/r\.kind === 'REPLACED' && canRenumber/)
  })
})
