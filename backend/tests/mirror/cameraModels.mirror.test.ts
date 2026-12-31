// Model camera theo kho: danh sách ở máy chủ, ở màn hình và ở ràng buộc của DB phải là một.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CAMERA_MODELS, applyCameraBody } from '../../src/utils/cameraModels'
import { LINKED_CAMS } from '../../../frontend/src/utils/cognexCam'

describe('model camera của kho', () => {
  it('BE = FE = CHECK ở DB', () => {
    const dir = path.resolve(__dirname, '../../migrations'), sql = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(f => fs.readFileSync(path.join(dir, f), 'utf8')).filter(s => s.includes('CHECK (camera_model IN (')).at(-1)!
    const inDb = [...sql.match(/CHECK \(camera_model IN \(([^)]*)\)/)![1].matchAll(/'(\w+)'/g)].map(m => m[1]), all = [...CAMERA_MODELS].sort()
    expect(Object.keys(LINKED_CAMS).sort()).toEqual(all); expect(inDb.sort()).toEqual(all)
  })
  it('không gửi thì giữ nguyên, trống là chưa dùng, model lạ thì báo lỗi chứ không tự tắt', () => {
    const put = (body: object) => { const t: Record<string, unknown> = {}; return [applyCameraBody(body as Record<string, unknown>, t), t] }
    expect(put({})).toEqual([null, {}]); expect(put({ camera_model: '' })).toEqual([null, { camera_model: null }]); expect(put({ camera_model: null })).toEqual([null, { camera_model: null }])
    expect(put({ camera_model: 'Sentech ' })).toEqual([null, { camera_model: 'sentech' }])
    const [err, t] = put({ camera_model: 'hikvision' }); expect(err).toMatch(/không hợp lệ/); expect(t).toEqual({})
  })
})
