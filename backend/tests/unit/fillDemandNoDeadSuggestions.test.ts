// ST-C06 (15/12): gợi ý pallet của Fill do `withLotCheck` (backend) dựng theo luật thật của kho; mọi đường gọi
// `fill_demand` đều đi qua nó. Bản SQL từng tự dựng gợi ý (CTE cand0/cand/pick) rồi bị vứt ⇒ ~60 % bộ nhớ đọc mỗi lần
// mở Fill / chạy bộ đối chiếu. Test giữ hai điều: SQL không dựng lại phần đó, và không có đường nào gọi RPC mà bỏ qua
// withLotCheck (nếu có, đường đó sẽ nhận dòng không có gợi ý).
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(__dirname, '..', '..')
const dir = join(root, 'migrations')
const latest = readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
  .map(f => readFileSync(join(dir, f), 'utf8'))
  .filter(s => /FUNCTION public\.fill_demand\(/.test(s)).pop() ?? ''
const body = latest.slice(latest.indexOf('FUNCTION public.fill_demand('))

describe('fill_demand — không dựng gợi ý thừa', () => {
  it('bản SQL mới nhất không còn CTE gợi ý pallet', () => {
    expect(body, 'không thấy định nghĩa fill_demand').not.toBe('')
    expect(body).not.toMatch(/\bcand0\s+AS\s*\(/)
    expect(body).not.toMatch(/'suggestions'\s*,/)
  })
  it('mọi lời gọi RPC fill_demand trong backend đều đưa kết quả qua withLotCheck', () => {
    const src = readFileSync(join(root, 'src', 'controllers', 'wms', 'fillController.ts'), 'utf8')
    const calls = src.split("rpc('fill_demand'").length - 1
    const wrapped = (src.match(/withLotCheck\(data as FillDemandPayload/g) ?? []).length
    expect(calls).toBeGreaterThan(0)
    expect(wrapped).toBe(calls)
  })
})
