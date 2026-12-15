// Tải nhiều tệp lên Storage cho MỘT bản ghi (ảnh hồ sơ…) — tất cả hoặc không gì (ST-42, 15/12).
//
// Bước ghi RA NGOÀI DB (Storage) mà bước sau hỏng thì phải gỡ chính thứ vừa ghi (khuôn C169): trước đây hồ sơ truy xuất tải
// ảnh 1, 2 rồi ảnh 3 lỗi (hoặc lệnh ghi hồ sơ lỗi) ⇒ hai tệp nằm lại bucket riêng tư, không bản ghi nào trỏ tới, ăn dần hạn
// mức Storage mà không ai thấy. Caller: tải xong mà ghi DB hỏng thì gọi `removeUploaded` với đúng `paths` nhận về.
import { db } from '../lib/supabase'

export type UploadItem = { path: string; buf: Buffer; contentType: string }

/** Tải lần lượt; tệp nào lỗi thì gỡ các tệp đã tải trước nó rồi trả lỗi kèm vị trí (0-based). */
export async function uploadAllOrNone(bucket: string, items: UploadItem[]): Promise<{ paths: string[] } | { error: string; index: number }> {
  const done: string[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const { error } = await db.storage.from(bucket).upload(it.path, it.buf, { contentType: it.contentType, upsert: true })
    if (error) {
      await removeUploaded(bucket, done)
      return { error: error.message, index: i }
    }
    done.push(it.path)
  }
  return { paths: done }
}

/** Gỡ các tệp vừa tải (dọn khi bước sau hỏng). Gỡ không được thì chỉ ghi log — không che lỗi gốc của caller. */
export async function removeUploaded(bucket: string, paths: string[]): Promise<void> {
  if (!paths.length) return
  try {
    const { error } = await db.storage.from(bucket).remove(paths)
    if (error) console.warn('[storageUpload] không gỡ được tệp mồ côi', bucket, paths, error.message)
  } catch (e) {
    console.warn('[storageUpload] không gỡ được tệp mồ côi', bucket, paths, String(e))
  }
}
