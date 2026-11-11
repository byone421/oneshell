import { useEffect, useRef } from 'react';
import { Plus, X } from 'lucide-react';
import { useI18n } from '@/presentation/i18n';

export function DirectoryTabs({ label, tabs, activeId, disabled, onSelect, onAdd, onClose }: {
  label: string; tabs: { id: string; path: string }[]; activeId: string; disabled: boolean;
  onSelect: (id: string) => void; onAdd: () => void; onClose: (id: string) => void;
}) {
  const { t } = useI18n();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [activeId]);
  return <div className="directory-tab-bar">
    <div className="directory-tabs" ref={list} role="tablist" aria-label={`${label}${t('目录页签')}`} onKeyDown={(event) => {
      if (disabled || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const index = tabs.findIndex((tab) => tab.id === activeId);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      onSelect(tabs[next].id);
      list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    }}>
      {tabs.map((tab) => {
        const name = tab.path.replace(/[/\\]+$/u, '').split(/[/\\]/u).at(-1) || tab.path || t('默认目录');
        return <div className={`directory-tab ${tab.id === activeId ? 'active' : ''}`} key={tab.id}>
          <button type="button" role="tab" title={tab.path || t('默认目录')} aria-selected={tab.id === activeId} tabIndex={tab.id === activeId ? 0 : -1} disabled={disabled} onClick={() => onSelect(tab.id)}>{name}</button>
          <button type="button" className="directory-tab-close" title={`${t('关闭')} ${tab.path || name}`} aria-label={`${t('关闭')}${label}${t('页签')} ${tab.path || name}`} disabled={disabled || tabs.length < 2} onClick={() => onClose(tab.id)}><X size={11} /></button>
        </div>;
      })}
    </div>
    <button type="button" className="icon-button directory-tab-add" title={`${t('新建')}${label}${t('页签')}`} aria-label={`${t('新建')}${label}${t('页签')}`} disabled={disabled} onClick={onAdd}><Plus size={14} /></button>
  </div>;
}
