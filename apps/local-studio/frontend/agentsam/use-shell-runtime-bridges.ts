import { useEffect, useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { NavValue } from '@inneranimalmedia/agentsam-nav';
import { useWorkStore } from '@/lib/work/store';

type Navigate = ReturnType<typeof useNavigate>;

export function useShellNavigationEvents({
  navigate,
  go,
  onIdentityOpen,
}: {
  navigate: Navigate;
  go: (to: string) => void;
  onIdentityOpen: () => void;
}) {
  useEffect(() => {
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ to?: string; params?: Record<string, string> }>).detail;
      if (!detail?.to) return;
      if (!detail.params) {
        go(detail.to);
        return;
      }
      void navigate({ to: detail.to, params: detail.params } as never);
    };

    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key === String.fromCharCode(96)) {
        event.preventDefault();
        useWorkStore.getState().toggleTerminal();
      }
      // New Chat is the shared chat.new command: see NativeCommandBridge.
    };

    const flushOfflineQueue = () => {
      void useWorkStore.getState().flushOfflineQueue();
    };

    window.addEventListener('agentsam:navigate', onNavigate);
    window.addEventListener('agentsam:identity-open', onIdentityOpen);
    window.addEventListener('keydown', onKey);
    window.addEventListener('online', flushOfflineQueue);
    if (navigator.onLine) flushOfflineQueue();

    return () => {
      window.removeEventListener('agentsam:navigate', onNavigate);
      window.removeEventListener('agentsam:identity-open', onIdentityOpen);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('online', flushOfflineQueue);
    };
  }, [navigate, go, onIdentityOpen]);
}

export type WorkspaceNavigationRevision = {
  pathname: string;
  activeApplication: string;
  activeChatId: string | null;
  activeProjectId: string | null;
  chats: unknown;
  workProjects: unknown;
  historyStatus: string;
};

/**
 * Publishes the current shell navigation contract to the independently mounted
 * workspace surfaces. The ref keeps event handlers current without rebroadcasting
 * on every render; the explicit revision fields define when consumers must refresh.
 */
export function useWorkspaceNavigationBridge(
  value: NavValue,
  revision: WorkspaceNavigationRevision,
) {
  const latestValue = useRef(value);
  latestValue.current = value;

  useEffect(() => {
    const current = latestValue.current;
    const projection = {
      codeDestination: current.destinations?.find(item => item.id === 'code'),
      productSwitcher: current.productSwitcher,
      onCreateConversation: current.onCreateConversation,
      projects: current.projects,
      conversations: current.conversations,
      project: current.project,
      conversation: current.conversation,
      historyStatus: current.historyStatus,
      onRetryHistory: current.onRetryHistory,
      onSelectConversation: current.onSelectConversation,
      onSelectProject: current.onSelectProject,
      onPinConversation: current.onPinConversation,
      onAssignConversationToProject: current.onAssignConversationToProject,
      onDeleteConversation: current.onDeleteConversation,
      onShare: current.onShare,
      conversationActions: current.conversationActions,
      onPinProject: current.onPinProject,
      onRenameConversation: current.onRenameConversation,
      onRenameProject: current.onRenameProject,
    };

    const host = window as Window & {
      __agentsamWorkspaceNavigation?: typeof projection;
    };
    host.__agentsamWorkspaceNavigation = projection;
    window.dispatchEvent(new Event('agentsam:workspace-navigation'));

    return () => {
      if (host.__agentsamWorkspaceNavigation === projection) {
        delete host.__agentsamWorkspaceNavigation;
      }
    };
  }, [
    revision.pathname,
    revision.activeApplication,
    revision.activeChatId,
    revision.activeProjectId,
    revision.chats,
    revision.workProjects,
    revision.historyStatus,
  ]);
}
