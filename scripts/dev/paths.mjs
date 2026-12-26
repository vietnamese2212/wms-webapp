import path from 'node:path'

/** Thư mục trí nhớ của Claude Code cho một thư mục dự án (tên = đường dẫn, mọi ký tự không phải chữ / số thành "-"). */
export const memoryDir = (root, home) => path.join(home, '.claude', 'projects', path.resolve(root).replace(/[^A-Za-z0-9]/g, '-'), 'memory')
