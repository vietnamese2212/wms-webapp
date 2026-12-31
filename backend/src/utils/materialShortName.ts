// Tên ngắn của mã hàng hiện trên các màn: "<tên rút gọn, hoặc mô tả> [3 số cuối của mã]". MIRROR: frontend/src/utils/materialShortName.ts
// Một hàm cho form thêm, form sửa, nạp Excel (31/12: nạp Excel từng tự ghép từ mô tả nên khai "Tên rút gọn" trong file mà màn hình không đổi).
/** Tên khai sẵn đuôi "[127]" (chép từ file theo dõi) thì không ghép đuôi lần nữa. */
export function buildShortName(description: string | null | undefined, code: string, custom?: string | null): string {
  const suffix = `[${code.trim().slice(-3)}]`, own = (custom ?? '').trim()
  const base = own.endsWith(suffix) ? own.slice(0, -suffix.length).trim() : own
  return `${base || (description ?? '').trim()} ${suffix}`
}
