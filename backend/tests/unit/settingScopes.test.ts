// PHẠM VI CÀI ĐẶT (28/12, user: "phải làm rõ cái nào là chung, cái nào là riêng… đồng bộ 1 cách làm"). Bốn lưới:
//   1. phạm vi khai ở config/settingScopes khớp BẢNG THẬT (có cột kho hay không) — khai sai là nhãn nói dối người dùng;
//   2. mọi tab của ba trang Cài đặt có khai phạm vi, và mọi khóa đã khai có màn dùng;
//   3. màn khai riêng từng kho không tự lấy kho đầu danh sách khi người dùng chưa chọn;
//   4. nhãn chỉ vẽ qua ScopeBadge / OwnChip, không tự chế lại.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { SETTING_SCOPES, type ScopeKey } from '../../../frontend/src/config/settingScopes'
import { levelFromTopBar, settingsLevel, settingsWarehouse } from '../../../frontend/src/utils/settingsWarehouse'

const SRC = join(__dirname, '../../../frontend/src')
const read = (p: string) => readFileSync(join(SRC, p), 'utf8').replace(/\r/g, '')
const DB = readFileSync(join(__dirname, '../../src/types/database.ts'), 'utf8').replace(/\r/g, '')
const files = (d: string): string[] => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.old\./.test(n) ? [p] : [] })
const ALL = files(SRC).filter(p => !/settingScopes\.ts$|ScopeBadge\.tsx$/.test(p)).map(p => ({ p, s: readFileSync(p, 'utf8').replace(/\r/g, '') }))

/** cột kho của bảng: 'warehouse' = bắt buộc · 'optional' = để trống được · null = không có · undefined = không có bảng */
function whColumn(table: string) {
  const row = DB.match(new RegExp(`\\n      ${table}: \\{\\n        Row: \\{([\\s\\S]*?)\\n        \\}`))?.[1]
  if (row == null) return undefined
  const t = row.match(/\n\s+(?:from_)?warehouse_id: ([^\n]+)/)?.[1]
  return t == null ? null : /null/.test(t) ? 'optional' : 'warehouse'
}

describe('phạm vi khai khớp bảng thật', () => {
  for (const [key, d] of Object.entries(SETTING_SCOPES)) it(`${key} (${d.table}) = ${d.scope === 'shared' ? 'dùng chung' : 'riêng từng kho'}`, () => {
    const col = whColumn(d.table)
    expect(col, `không thấy bảng ${d.table} trong kiểu sinh từ DB`).not.toBeUndefined()
    if (d.table === 'Warehouse') expect(d.scope).toBe('warehouse')            // cột nằm ngay trên dòng của kho
    else if (key === 'kpi.targetsWh') expect(read('components/wms/DashboardKpi.tsx')).toMatch(/by_warehouse/)
    else if (key === 'mes.ratioWh') expect(col).toBe('optional')               // cùng bảng với bản chung: dòng có kho = phần kho khai riêng
    else if (col === 'optional') expect(d.scope).toBe('shared')               // để trống kho = áp mọi kho
    else expect(d.scope).toBe(col === 'warehouse' ? 'warehouse' : 'shared')
  })
})

describe('mọi tab của ba trang Cài đặt đều khai phạm vi', () => {
  const tabs = (file: string, re: RegExp) => [...read(file).matchAll(re)].map(m => m[1])
  it.each([
    ['wms', 'pages/wms/WMSSettings.tsx', /canManage\w+\s+&& \{ key: '(\w+)',\s+label:/g, 10],
    ['mes', 'pages/wms/ProductionSettings.tsx', /\{ key: '(\w+)', label: '[^']+' \}/g, 4],
    ['tms', 'pages/tms/TMSSettings.tsx', /&& \{ key: '([\w-]+)' as const,/g, 4],
    ['freight', 'pages/tms/Freight.tsx', /\{ key: '(\w+)', label: '[^']+', icon: \w+ \},\n/g, 3],
  ] as const)('%s', (prefix, file, re, atLeast) => {
    const ks = tabs(file, re)
    expect(ks.length).toBeGreaterThanOrEqual(atLeast)
    expect(ks.filter(k => !(`${prefix}.${k}` in SETTING_SCOPES))).toEqual([])
  })
  it('khóa nào đã khai cũng có màn gắn nhãn', () => {
    const text = ALL.map(f => f.s).join('\n')
    const dyn = (k: string) => k.startsWith('freight.') && text.includes('of={`freight.${f.tab}`}')
    expect((Object.keys(SETTING_SCOPES) as ScopeKey[]).filter(k => !text.includes(`"${k}"`) && !text.includes(`'${k}'`) && !dyn(k))).toEqual([])
  })
})

describe('chưa chọn kho thì bắt chọn', () => {
  const A = { id: 'a' }, B = { id: 'b' }
  it('đã chọn ⇒ lấy; một kho ⇒ lấy luôn; nhiều kho chưa chọn ⇒ trống; kho ngoài danh sách ⇒ coi như chưa chọn', () => {
    expect(settingsWarehouse([A, B], 'b')).toBe('b')
    expect(settingsWarehouse([A], '')).toBe('a')
    expect(settingsWarehouse([A, B], '')).toBe('')
    expect(settingsWarehouse([A, B], 'khac')).toBe('')
    expect(settingsWarehouse([], '')).toBe('')
  })
  it('màn cài đặt không tự lấy kho đầu danh sách', () => {
    expect(read('pages/wms/WMSSettings.tsx')).not.toMatch(/Wh\w*\[0\]\?\.id/)
    expect(read('pages/wms/Slotting.tsx')).toMatch(/<ConfigTab warehouseId=\{configWhId\}/)
  })
})

describe('màn hai tầng Chung → kho (28/12, user: "Chung trước, rồi mới tới kho")', () => {
  const A = { id: 'a' }, B = { id: 'b' }
  it('mở ra là bản Chung, kể cả khi chỉ có một kho; chọn kho nào thì ra kho đó; kho ngoài danh sách ⇒ bản Chung', () => {
    expect(settingsLevel([A, B], null, true)).toBe('')
    expect(settingsLevel([A], null, true)).toBe('')
    expect(settingsLevel([A, B], 'b', true)).toBe('b')
    expect(settingsLevel([A, B], '', false)).toBe('')
    expect(settingsLevel([A], 'khac', true)).toBe('')
  })
  it('người không sửa được bản Chung: giữ một kho thì vào thẳng kho đó, giữ nhiều kho thì xem bản Chung trước', () => {
    expect(settingsLevel([A], null, false)).toBe('a')
    expect(settingsLevel([A, B], null, false)).toBe('')
  })
  it('đổi kho ở thanh trên thì đổi theo; thanh trên tự chọn kho duy nhất của người dùng thì KHÔNG tính là đổi kho', () => {
    const list = [{ id: 'a', parent_warehouse_id: 'p' }, { id: 'b', parent_warehouse_id: 'q' }, { id: 'c', parent_warehouse_id: 'q' }]
    expect(levelFromTopBar(list, 'a', 5)).toBe('a')
    expect(levelFromTopBar(list, 'p', 5)).toBe('a')
    expect(levelFromTopBar(list, 'q', 5)).toBe('')
    expect(levelFromTopBar(list, '', 5)).toBe('')
    expect(levelFromTopBar(list.slice(0, 1), 'a', 1)).toBeNull()
    expect(read('pages/wms/ProductionSettings.tsx')).toMatch(/levelFromTopBar\(kitchens, globalWh, topChoices\)/)
  })
  it('Cài đặt MES đi theo luật này và chọn kho bằng ô lọc "Cấu hình" như Dòng xe', () => {
    const mes = read('pages/wms/ProductionSettings.tsx'), tms = read('components/tms/VehicleModelsPanel.tsx')
    expect(mes).toMatch(/settingsLevel\(/); expect(mes).not.toMatch(/defaultKitchen|kitchens\[0\]/)
    for (const s of [mes, tms]) expect(s).toMatch(/key: 'wh', label: 'Cấu hình', type: 'single', pinned: true, allLabel: 'Dùng chung mọi kho'/)
  })
})

it('dấu "riêng" và nhãn phạm vi chỉ vẽ ở ScopeBadge', () => {
  expect(ALL.filter(f => /bg-sky-100[^>]*>\s*(riêng|Dùng chung)\s*</.test(f.s)).map(f => f.p)).toEqual([])
})
