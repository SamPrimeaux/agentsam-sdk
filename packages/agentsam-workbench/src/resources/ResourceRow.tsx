import type { ReactNode } from 'react';

export interface ResourceRowProps {
  children: ReactNode;
  metadata?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/** Shared resource-list anatomy: flexible content, bounded metadata, independent actions.
 * The caller owns selection, navigation and mutations; this component owns layout only.
 */
export function ResourceRow({ children, metadata, actions, className = '' }: ResourceRowProps) {
  return (
    <article className={['as-resource-row', className].filter(Boolean).join(' ')}>
      <div className="as-resource-row__main">{children}</div>
      {metadata != null && <div className="as-resource-row__metadata">{metadata}</div>}
      {actions != null && <div className="as-resource-row__actions">{actions}</div>}
    </article>
  );
}
