/** Nhãn "mã · tên" cho một lựa chọn trong ô chọn tìm trên server.
 *  C149 (30/11): `SingleSelect` in NHÃN CỦA LỰA CHỌN vào ô đã chọn (chỉ dùng `selectedLabel` khi giá trị không nằm trong danh sách),
 *  nên muốn ô đã chọn in cả tên thì tên phải nằm trong nhãn — không trông vào `selectedLabel`. */
export function codeNameLabel(code: string, name?: string | null): string {
  const n = (name ?? '').trim()
  return n ? `${code} · ${n}` : code
}
