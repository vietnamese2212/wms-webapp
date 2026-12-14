// Hằng TS IN_SLOT_STATUSES phải khớp hàm SQL inventory_in_slot (migration mới nhất định nghĩa nó).
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { IN_SLOT_STATUSES, inventoryInSlot } from '../../src/utils/slotOccupancy'

describe('slotOccupancy — một luật chiếm ô', () => {
  it('hằng TS khớp danh sách trạng thái trong hàm SQL inventory_in_slot mới nhất', () => {
    const dir = join(__dirname, '..', '..', 'migrations')
    const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
    const def = files.map(f => readFileSync(join(dir, f), 'utf8'))
      .filter(s => /FUNCTION public\.inventory_in_slot\(/.test(s)).pop() ?? ''
    const m = def.match(/inventory_in_slot\([\s\S]*?p_status IN \(([^)]*)\)/)
    expect(m, 'không thấy định nghĩa SQL').toBeTruthy()
    const sql = [...m![1].matchAll(/'([A-Z_]+)'/g)].map(x => x[1]).sort()
    expect(sql).toEqual([...IN_SLOT_STATUSES].sort())
  })
  it('pallet đang nhặt lẻ / cách ly chiếm ô; tầng 2, tồn 0, đã xuất thì không', () => {
    expect(inventoryInSlot('LOOSE_PICKING', 5, 1)).toBe(true)
    expect(inventoryInSlot('QUARANTINE', 5, 1)).toBe(true)
    expect(inventoryInSlot('IN_STOCK', 5, null)).toBe(true)
    expect(inventoryInSlot('IN_STOCK', 5, 2)).toBe(false)
    expect(inventoryInSlot('IN_STOCK', 0, 1)).toBe(false)
    expect(inventoryInSlot('EXPORTED', 5, 1)).toBe(false)
  })
})
