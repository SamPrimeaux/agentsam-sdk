import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react';
import type { AgentRunMode } from '@inneranimalmedia/agentsam-contracts';

export interface AgentComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
  streaming?: boolean;
  /** Hosts with a real follow-up queue can replace Stop with Send while drafting. */
  queueWhileStreaming?: boolean;
  hasPendingContent?: boolean;
  disabled?: boolean;
  placeholder?: string;
  toolbarStart?: ReactNode;
  /** Structured preview area for pending attachments, kept inside the composer surface. */
  attachmentPreview?: ReactNode;
  /** Compact, non-editable context shown alongside the draft text. */
  inputLeading?: ReactNode;
  /** Shared file-drop handling for hosts that support attachments. */
  onFilesDrop?: (files: File[]) => void | Promise<void>;
  dropHint?: string;
  toolbarEnd?: ReactNode;
  sendControl?: ReactNode;
  cancelControl?: ReactNode;
  containerClassName?: string;
  inputClassName?: string;
  toolbarClassName?: string;
  textareaProps?: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'placeholder'>;
  maxHeight?: number;
  /** Semantic run mode. Hosts own behavior; the primitive exposes it for accessible styling. */
  runMode?: AgentRunMode;
}

/**
 * Presentation-only composer primitive.
 *
 * The host owns send/queue/cancel semantics. While streaming, a non-empty draft
 * can still be submitted (for example to a FIFO follow-up queue) and Stop stays
 * separately reachable.
 */
export function AgentComposer({
  value,
  onChange,
  onSend,
  onCancel,
  streaming = false,
  queueWhileStreaming = false,
  hasPendingContent = false,
  disabled = false,
  placeholder = 'Work with AgentSam',
  toolbarStart,
  attachmentPreview,
  inputLeading,
  onFilesDrop,
  dropHint = 'Drop files to attach',
  toolbarEnd,
  sendControl,
  cancelControl,
  containerClassName,
  inputClassName,
  toolbarClassName,
  textareaProps,
  maxHeight = 220,
  runMode = 'agent',
}: AgentComposerProps) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dragDepth = useRef(0);
  const [dragActive, setDragActive] = useState(false);

  function isFileDrag(event: DragEvent<HTMLDivElement>): boolean {
    return Boolean(onFilesDrop && Array.from(event.dataTransfer?.types ?? []).includes('Files'));
  }
  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  }
  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }
  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!onFilesDrop || !dragActive) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragActive(false);
  }
  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!onFilesDrop) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setDragActive(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length) void onFilesDrop(files);
  }

  // Controlled draft changes (history restore, mode changes, attachments) must resize too.
  const hasLeading = Boolean(inputLeading);
  useEffect(() => { resize(); }, [value, maxHeight, hasLeading]);

  function resize() {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = String(Math.min(el.scrollHeight, maxHeight)) + 'px';
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    textareaProps?.onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !event.repeat) {
      event.preventDefault();
      if (!disabled && (value.trim() || hasPendingContent)) void onSend();
    }
  }

  const defaultSend = <button type="button" disabled={disabled || (!value.trim() && !hasPendingContent)} onClick={() => void onSend()}>Send</button>;
  const defaultStop = <button type="button" onClick={() => void onCancel?.()}>Stop</button>;

  const draftInput = (
    <textarea
      {...textareaProps}
      ref={areaRef}
      value={value}
      rows={textareaProps?.rows ?? 1}
      placeholder={placeholder}
      disabled={disabled}
      className={inputClassName}
      aria-label={textareaProps?.['aria-label'] ?? placeholder}
      onChange={(event) => {
        onChange(event.target.value);
        resize();
      }}
      onInput={(event) => {
        textareaProps?.onInput?.(event);
        resize();
      }}
      onKeyDown={onKeyDown}
    />
  );

  return (
    <div
      className={[containerClassName, onFilesDrop ? 'agentsam-composer-drop-enabled' : ''].filter(Boolean).join(' ')}
      data-agent-composer=""
      data-agent-mode={runMode}
      data-drag-active={dragActive ? 'true' : undefined}
      aria-busy={streaming || undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {dragActive && onFilesDrop ? (
        <div className="agentsam-composer-drop-overlay" role="status" aria-live="polite">
          <span className="agentsam-composer-drop-mark" aria-hidden="true">＋</span>
          <strong>{dropHint}</strong>
          <small>Images · code · documents · slides · audio · video</small>
        </div>
      ) : null}
      {attachmentPreview ? <div className="agentsam-composer-attachments">{attachmentPreview}</div> : null}
      {inputLeading
        ? <div className="agentsam-composer-input-row">{inputLeading}{draftInput}</div>
        : draftInput}
      <div className={toolbarClassName} role="group" aria-label="Composer controls">
        {toolbarStart}
        <span style={{ flex: 1 }} />
        {toolbarEnd}
        {streaming ? (
          <>
            {(value.trim() || hasPendingContent) ? (sendControl ?? defaultSend) : null}
            {!queueWhileStreaming || !(value.trim() || hasPendingContent) ? (cancelControl ?? defaultStop) : null}
          </>
        ) : (sendControl ?? defaultSend)}
      </div>
    </div>
  );
}
