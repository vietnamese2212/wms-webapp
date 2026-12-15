// ST-45 (3) (rà Gemini 10/12, sửa 15/12): bảng Việc cần làm (`GET /wms/directed/board`) vẽ việc từ HAI sổ — `wms_tasks` và
// `FillTask` (directedWorkController). Bảng nào nuôi bảng đó thì tín hiệu realtime của nó phải làm mới khoá 'directed-board';
// bản cũ thiếu ở FillTask ⇒ người khác quét Fill xong, dòng FILL trên Việc cần làm vẫn đứng im tới lần tải sau.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const ROOT = join(__dirname, '..', '..', '..')
const src = readFileSync(join(ROOT, 'frontend', 'src', 'api', 'realtimeEvents.ts'), 'utf8')
const keysOf = (table: string): string => {
  const m = new RegExp(`^\\s*${table}:\\s*\\[(.*)\\],?\\s*(//.*)?$`, 'm').exec(src)
  return m ? m[1] : ''
}
const boardSrc = readFileSync(join(ROOT, 'backend', 'src', 'controllers', 'wms', 'directedWorkController.ts'), 'utf8')

describe('TABLE_QUERY_MAP — sổ nuôi bảng Việc cần làm', () => {
  for (const table of ['wms_tasks', 'FillTask']) {
    it(`${table} làm mới 'directed-board'`, () => {
      expect(boardSrc.includes(`from('${table}')`)).toBe(true)   // vẫn là sổ của bảng — đổi nguồn thì sửa danh sách này
      expect(keysOf(table)).toContain("['directed-board']")
    })
  }
})
