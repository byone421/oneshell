import type { RemoteFile } from '@/domain/entities/sftp';

export const formatModified = (time: number | null | undefined) => time == null ? '—' : new Date(time * 1000).toLocaleString();
export const formatFileType = (kind: string) => ({ file: '文件', directory: '文件夹', symlink: '符号链接', special: '特殊文件', unknown: '特殊 / 未知' })[kind] ?? '未知';

export function formatBytes(bytes: number | null) {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024; let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value.toFixed(1)} ${units[index]}`;
}
export function formatPermissions(file: RemoteFile) {
  const mode = file.permissions;
  if (mode === null) return '—';
  const type = { directory: 'd', symlink: 'l', file: '-', unknown: '?' }[file.fileType];
  const bits = [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001];
  const permissions = bits.map((bit, index) => mode & bit ? 'rwx'[index % 3] : '-');
  if (mode & 0o4000) permissions[2] = mode & 0o100 ? 's' : 'S';
  if (mode & 0o2000) permissions[5] = mode & 0o010 ? 's' : 'S';
  if (mode & 0o1000) permissions[8] = mode & 0o001 ? 't' : 'T';
  return type + permissions.join('');
}

