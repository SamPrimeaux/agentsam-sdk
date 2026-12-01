import { useNavigate, useRouterState } from '@tanstack/react-router';
import { PageChrome } from '@/components/shell/page-chrome';
import { LocalStudioWorkPage } from '@/components/work/LocalStudioWorkPage';
import { MediaLibraryPage } from './MediaLibraryPage';
import { TemplateLibraryPage } from './TemplateLibraryPage';
import { Files, Images, LayoutTemplate } from 'lucide-react';
import './library-layout.css';

/** Single view shared by the public Library and legacy Media entry points.
 * File and media authority stays with the existing Work/Cloudflare providers. */
export function UnifiedLibraryPage({ view }: { view: 'artifacts' | 'templates' | 'media' }) {
  const navigate = useNavigate();
  const artifactFilter = useRouterState({ select: state => {
    const requested = new URLSearchParams(state.location.searchStr).get('view');
    return requested === 'yours' || requested === 'shared' || requested === 'recent' || requested === 'starred' || requested === 'trash'
      ? requested : 'all';
  }});
  const go = (section: 'artifacts' | 'templates' | 'media') => {
    if (section === 'media') {
      void navigate({ to: '/admin/media', search: {} as never });
      return;
    }
    void navigate({
      to: '/admin/library',
      search: section === 'templates' ? { section: 'templates' } as never : {} as never,
    });
  };
  return (
    <PageChrome
      className="agentsam-unified-library"
      dataAttributes={{ 'data-studio-product': 'library', 'data-library-view': view }}
      headerClassName="agentsam-library-header"
      contentClassName="agentsam-library-content"
      contentAriaLabel={view === 'artifacts' ? 'Artifacts' : view === 'templates' ? 'Templates' : 'Media'}
      title={<h1>Library</h1>}
      actions={
        <nav className="agentsam-library-switch" aria-label="Library sections">
          <button type="button" aria-current={view === 'artifacts' ? 'page' : undefined}
            aria-selected={view === 'artifacts'} className={view === 'artifacts' ? 'is-active' : undefined}
            onClick={() => go('artifacts')}>
            <Files size={17} aria-hidden="true" /> Artifacts
          </button>
          <button type="button" aria-current={view === 'templates' ? 'page' : undefined}
            aria-selected={view === 'templates'} className={view === 'templates' ? 'is-active' : undefined}
            onClick={() => go('templates')}>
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
        : view === 'templates'
          ? <TemplateLibraryPage />
          : <MediaLibraryPage />}
    </PageChrome>
  );
}
