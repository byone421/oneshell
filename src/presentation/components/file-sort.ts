import type { LocalEntry } from '@/domain/entities/upload';
import type { RemoteFile } from '@/domain/entities/sftp';
import { formatFileType, formatPermissions } from './sftp-format';

export type FileSortColumn = 'name' | 'size' | 'type' | 'modified' | 'permissions' | 'owner';
export interface FileSort { column: FileSortColumn; direction: 'ascending' | 'descending' }
export function nextFileSort(current: FileSort | null, column: FileSortColumn): FileSort {
  return { column, direction: current?.column === column && current.direction === 'descending' ? 'ascending' : 'descending' };
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function sortFiles<T extends LocalEntry | RemoteFile>(files: T[], sort: FileSort | null): T[] {
  if (!sort) return files;
  const value = (file: T): string | number | null => {
    const remote = 'fileType' in file;
    const type = remote ? file.fileType : file.kind;
    switch (sort.column) {
      case 'name': return file.name;
      case 'size': return type === 'directory' ? null : file.size;
      case 'type': return formatFileType(type);
      case 'modified': return file.modifiedAt ?? null;
      case 'permissions': return remote && file.permissions !== null ? formatPermissions(file) : null;
      case 'owner': return remote ? file.ownerName ?? null : null;
    }
  };
  return [...files].sort((a, b) => {
    const aDir = ('fileType' in a ? a.fileType : a.kind) === 'directory';
    const bDir = ('fileType' in b ? b.fileType : b.kind) === 'directory';
    if (aDir !== bDir) return aDir ? -1 : 1;
    const left = value(a); const right = value(b);
    if (left === null || right === null) return left === right ? collator.compare(a.name, b.name) : left === null ? 1 : -1;
    const result = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right));
    return result === 0 ? collator.compare(a.name, b.name) : result * (sort.direction === 'ascending' ? 1 : -1);
  });
}
