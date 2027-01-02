// Cửa ghi CỘNG DỒN (MES: cấp · nạp · chuyển · rót · xả; Tồn kho: điều chỉnh): vừa có người ghi đúng việc, đúng lượng trong 60 giây thì máy chủ trả
// 409 JUST_DONE. Hỏi ngay, chọn "Ghi thêm" thì gửi lại kèm again; không thì ném lại lỗi để form in lời máy chủ (C243).
import type { AxiosError } from 'axios'
import { confirmDialog } from '@/components/shared/ConfirmDialog'

export async function askIfJustDone<T>(send: (again: boolean) => Promise<T>): Promise<T> {
  try { return await send(false) } catch (e) {
    const er = (e as AxiosError<{ error?: { code?: string; message?: string } }>)?.response?.data?.error
    if (er?.code !== 'MES_JUST_DONE' && er?.code !== 'JUST_DONE') throw e
    if (await confirmDialog({ title: 'Ghi thêm một lần nữa?', body: er.message, confirmLabel: 'Ghi thêm', cancelLabel: 'Không ghi' }) === null) throw e
    return send(true)
  }
}
