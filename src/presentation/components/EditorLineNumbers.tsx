import { useEffect, useState, type RefObject } from 'react';

export function EditorLineNumbers({ value, textareaRef }: { value: string; textareaRef: RefObject<HTMLTextAreaElement | null> }) {
  const [viewport, setViewport] = useState({ top: 0, height: 0 });
  const lineCount = 1 + (value.match(/\n/gu)?.length ?? 0);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const update = () => setViewport({ top: textarea.scrollTop, height: textarea.clientHeight });
    const observer = new ResizeObserver(update);
    observer.observe(textarea);
    textarea.addEventListener('scroll', update);
    update();
    return () => { observer.disconnect(); textarea.removeEventListener('scroll', update); };
  }, [textareaRef]);

  const first = Math.max(0, Math.floor((viewport.top - 12) / 20));
  const last = Math.min(lineCount, Math.ceil((viewport.top + viewport.height) / 20));
  const numbers = Array.from({ length: Math.max(0, last - first) }, (_, index) => first + index + 1).join('\n');

  return <div className="editor-line-numbers" aria-hidden="true" style={{ width: `${Math.max(4, String(lineCount).length + 2)}ch` }}><div style={{ transform: `translateY(${12 + first * 20 - viewport.top}px)` }}>{numbers}</div></div>;
}
