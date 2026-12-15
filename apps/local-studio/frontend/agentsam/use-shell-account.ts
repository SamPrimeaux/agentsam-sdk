import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { SettingsAccountProfile } from '@inneranimalmedia/agentsam-settings/contracts';
import { clearStudioAppearanceCache } from '../../shared/shell-appearance.mjs';
import {
  invalidateAccountApps,
  reloadAccountApps,
  useAccountApps,
} from '@/lib/apps-account';
import { isPackagedDesktop } from '@/lib/desktop/tauri';
import { signOut } from '@/lib/auth/client';
import { forgetHostedAccountId, knownHostedAccountId, resolveHostedAccountId } from '@/lib/themes/hosted-account';
import { studioAccountHost } from '@/lib/account/account-host';

type ShellUser = {
  id?: string;
  accountId?: string | null;
  isDevFallback?: boolean;
} | null | undefined;

/**
 * Owns the account identity boundary used by navigation, theme selection,
 * account-scoped app refresh, profile display, and the shell sign-out bridge.
 */
export function useShellAccount(user: ShellUser) {
  // Registers the shared app-catalog refresh listener for navigation changes.
  useAccountApps();

  const [hostedAccountId, setHostedAccountId] = useState<string | null>(() => knownHostedAccountId());
  const [hostedAccountProfile, setHostedAccountProfile] = useState<SettingsAccountProfile | null>(null);

  useEffect(() => {
    if (isPackagedDesktop()) {
      setHostedAccountId(user && !user.isDevFallback ? user.accountId || user.id || null : null);
      return;
    }

    let active = true;
    void resolveHostedAccountId(true).then(id => {
      if (active) setHostedAccountId(id);
    });
    return () => {
      active = false;
    };
  }, [user?.id, user?.isDevFallback]);

  useEffect(() => {
    invalidateAccountApps();
    if (hostedAccountId) void reloadAccountApps();
  }, [hostedAccountId]);

  useEffect(() => {
    const shell = window as Window & { __agentsamSignOut?: () => Promise<void> };
    const action = async () => {
      try {
        clearStudioAppearanceCache(hostedAccountId);
        clearStudioAppearanceCache(user && !user.isDevFallback ? user.id || null : null);
        forgetHostedAccountId();
        setHostedAccountId(null);
        await signOut();
      } catch {
        toast.error('Sign out could not be completed. Please try again.');
      }
    };

    shell.__agentsamSignOut = action;
    return () => {
      if (shell.__agentsamSignOut === action) delete shell.__agentsamSignOut;
    };
  }, [user?.id, hostedAccountId]);

  useEffect(() => {
    setHostedAccountProfile(null);
    if (!hostedAccountId || isPackagedDesktop()) return;

    let active = true;
    let controller: AbortController | undefined;

    const refresh = () => {
      controller?.abort();
      const request = controller = new AbortController();
      void studioAccountHost.readAccount().catch(() => null).then(overview => {
        if (!active || request.signal.aborted) return;
        if (overview?.profile?.id === hostedAccountId) setHostedAccountProfile(overview.profile);
      });
    };

    refresh();
    window.addEventListener('agentsam:account-avatar-changed', refresh);
    window.addEventListener('agentsam:account-profile-changed', refresh);
    window.addEventListener('agentsam:companions-changed', refresh);
    window.addEventListener('focus', refresh);

    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener('agentsam:account-avatar-changed', refresh);
      window.removeEventListener('agentsam:account-profile-changed', refresh);
      window.removeEventListener('agentsam:companions-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [hostedAccountId]);

  return {
    hostedAccountId,
    hostedAccountProfile,
  };
}
