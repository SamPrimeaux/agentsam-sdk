import { useNavigate, useRouterState } from '@tanstack/react-router';
import { PageChrome } from '@/components/shell/page-chrome';
import { LocalStudioWorkPage } from '@/components/work/LocalStudioWorkPage';
import { MediaLibraryPage } from './MediaLibraryPage';
import { Files, Images, LayoutTemplate } from 'lucide-react';
import './library-layout.css';

/** Single view shared by the public Library and legacy Media entry points.
 * File and media authority stays with the existing Work/Cloudflare providers.
 * Template discovery remains in the established PrimeTech gallery. */
export function UnifiedLibraryPage({ view }: { view: 'artifacts' | 'media' }) {
  const navigate = useNavigate();
  const artifactFilter = useRouterState({ select: state => {
    const requested = new URLSearchParams(state.location.searchStr).get('view');
    return requested === 'yours' || requested === 'shared' || requested === 'recent' || requested === 'starred' || requested === 'trash'
      ? requested : 'all';
  }});
  const go = (section: 'artifacts' | 'templates' | 'media') => {
    if (section === 'media') {
      void navigate({ to: '/media', search: {} as never });
      return;
    }
    if (section === 'templates') {
      void navigate({ to: '/admin/canvas', search: { workspace: 'creative', view: 'templates' } as never });
      return;
    }
    void navigate({ to: '/admin/library', search: {} as never });
  };
  return (
    <PageChrome
      className="agentsam-unified-library"
      dataAttributes={{ 'data-studio-product': 'library', 'data-library-view': view }}
      headerClassName="agentsam-library-header"
      contentClassName="agentsam-library-content"
      contentAriaLabel={view === 'artifacts' ? 'Artifacts' : 'Media'}
      title={<h1>Library</h1>}
      actions={
        <nav className="agentsam-library-switch" aria-label="Library sections">
          <button type="button" aria-current={view === 'artifacts' ? 'page' : undefined}
            aria-selected={view === 'artifacts'} className={view === 'artifacts' ? 'is-active' : undefined}
            onClick={() => go('artifacts')}>
            <Files size={17} aria-hidden="true" /> Artifacts
          </button>
          <button type="button" onClick={() => go('templates')}>
            <LayoutTemplate size={17} aria-hidden="true" /> Templates
          </button>
          <button type="button" aria-current={view === 'media' ? 'page' : undefined}
            aria-selected={view === 'media'} className={view === 'media' ? 'is-active' : undefined}
            onClick={() => go('media')}>
            <Images size={17} aria-hidden="true" /> Media
          </button>
        </nav>
      }
    >
      {view === 'artifacts'
        ? <LocalStudioWorkPage surface="artifacts" artifactView={artifactFilter} />
        : <MediaLibraryPage />}
    </PageChrome>
  );
}
