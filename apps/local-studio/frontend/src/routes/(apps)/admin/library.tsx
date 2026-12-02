import { createFileRoute, Navigate, useRouterState } from '@tanstack/react-router';
import { UnifiedLibraryPage } from '@/components/media/UnifiedLibraryPage';

export const Route = createFileRoute('/(apps)/admin/library')({
  component: LibraryRoute,
});

function LibraryRoute() {
  const section = useRouterState({ select: state => new URLSearchParams(state.location.searchStr).get('section') });
  if (section === 'templates') {
    return <Navigate to="/admin/canvas" search={{ workspace: 'creative', view: 'templates' }} replace />;
  }
  return <UnifiedLibraryPage view="artifacts" />;
}
