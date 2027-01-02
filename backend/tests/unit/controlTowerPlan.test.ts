import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

// C246: hàm SQL gộp "mọi kho" và "một kho" trong một câu (`p is null or … = any(p)`) mà để Postgres dùng kế hoạch chung thì chậm gấp 3–4 lần.
// Bản MỚI NHẤT của mỗi hàm Giám sát vận hành phải lập kế hoạch theo đúng tham số từng lần gọi.
const DIR = join(__dirname, '../../migrations')

function latest(fn: string): string {
  const re = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?\\$(?:function)?\\$`, 'gi')
  const files = readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
  return files.flatMap(f => readFileSync(join(DIR, f), 'utf8').match(re) ?? []).pop() ?? ''
}

describe('Giám sát vận hành: hàm tổng hợp lập kế hoạch theo tham số', () => {
  it.each(['control_tower_stats', 'control_tower_resources'])('%s', fn => {
    expect(latest(fn)).toMatch(/plan_cache_mode TO 'force_custom_plan'/)
  })
})
