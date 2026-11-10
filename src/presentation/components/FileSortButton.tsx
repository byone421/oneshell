import { ChevronDown, ChevronUp } from 'lucide-react';
import type { FileSort, FileSortColumn } from './file-sort';

export function FileSortButton({ label, column, sort, onSort }: { label: string; column: FileSortColumn; sort: FileSort | null; onSort: (column: FileSortColumn) => void }) {
  const active = sort?.column === column;
  return <button type="button" className="file-sort-button" aria-label={`${label}排序${active ? `，当前${sort.direction === 'ascending' ? '升序' : '降序'}` : ''}`} onClick={() => onSort(column)} onKeyDown={(event) => event.stopPropagation()}>{label}{active && (sort.direction === 'ascending' ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}</button>;
}
