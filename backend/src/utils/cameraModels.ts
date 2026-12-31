// Model camera công nghiệp một kho đang dùng (`Warehouse.camera_model`, 31/12). Trống = chưa dùng camera. Khớp LINKED_CAMS của FE và CHECK ở DB: tests/mirror/cameraModels.mirror.test.ts.
export const CAMERA_MODELS = ['sentech', 'cognex'] as const
/** Ghi `camera_model` từ body vào dòng Kho. Trả câu lỗi nếu model lạ: im lặng đổi thành "chưa dùng" thì camera của kho tắt mà không ai hay. */
export function applyCameraBody(body: Record<string, unknown>, target: Record<string, unknown>): string | null {
  if (body.camera_model === undefined) return null
  const v = String(body.camera_model ?? '').trim().toLowerCase()
  if (v && !(CAMERA_MODELS as readonly string[]).includes(v)) return `Model camera không hợp lệ: ${v}`
  target.camera_model = v || null
  return null
}
