import { ChevronDown, ChevronUp } from 'lucide-react';
import type { FileSort, FileSortColumn } from './file-sort';
import { useI18n } from '@/presentation/i18n';

export function FileSortButton({ label, column, sort, onSort }: { label: string; column: FileSortColumn; sort: FileSort | null; onSort: (column: FileSortColumn) => void }) {
  const { t } = useI18n();
  const active = sort?.column === column;
  return <button type="button" className="file-sort-button" aria-label={`${label}${t('排序')}${active ? `, ${t('当前')}${t(sort.direction === 'ascending' ? '升序' : '降序')}` : ''}`} onClick={() => onSort(column)} onKeyDown={(event) => event.stopPropagation()}>{label}{active && (sort.direction === 'ascending' ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}</button>;
}
