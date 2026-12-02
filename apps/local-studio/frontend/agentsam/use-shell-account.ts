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

export type AvatarMode = 'auto' | 'photo' | 'companion' | 'initials';
export type AvatarPreference = {
  avatar_url: string | null;
  mode: AvatarMode;
  companion_url: string | null;
};

type ShellUser = {
  id?: string;
  isDevFallback?: boolean;
} | null | undefined;

export function resolveAccountAvatar(pref: AvatarPreference | null, authImage?: string | null) {
  if (pref?.mode === 'initials') return undefined;
  if (pref?.mode === 'companion') return pref.companion_url || undefined;
  return pref?.avatar_url || authImage || (pref?.mode !== 'photo' ? pref?.companion_url : null) || undefined;
}

export async function accountAvatarRequest(options: RequestInit = {}) {
  return fetch('/api/settings/account-avatar', { credentials: 'same-origin', ...options });
}

/**
 * Owns the account identity boundary used by navigation, theme selection,
 * account-scoped app refresh, profile display, and the shell sign-out bridge.
 */
export function useShellAccount(user: ShellUser) {
  // Registers the shared app-catalog refresh listener for navigation changes.
  useAccountApps();

  const [hostedAccountId, setHostedAccountId] = useState<string | null>(() => knownHostedAccountId());
  const [hostedAccountProfile, setHostedAccountProfile] = useState<SettingsAccountProfile | null>(null);
  const [avatarPreference, setAvatarPreference] = useState<AvatarPreference | null>(null);

  useEffect(() => {
    if (isPackagedDesktop()) {
      setHostedAccountId(user && !user.isDevFallback ? user.id || null : null);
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
    setAvatarPreference(null);
    if (!hostedAccountId || isPackagedDesktop()) return;

    let active = true;
    let controller: AbortController | undefined;

    const refresh = () => {
      controller?.abort();
      const request = controller = new AbortController();
      void Promise.all([
        studioAccountHost.readAccount().catch(() => null),
        accountAvatarRequest({ signal: request.signal })
          .then(async response => response.ok ? response.json() as Promise<AvatarPreference> : null)
          .catch(() => null),
      ]).then(([overview, preference]) => {
        if (!active || request.signal.aborted) return;
        if (overview?.profile?.id === hostedAccountId) setHostedAccountProfile(overview.profile);
        if (preference) setAvatarPreference(preference);
      });
    };

    refresh();
    window.addEventListener('agentsam:companions-changed', refresh);
    window.addEventListener('agentsam:account-avatar-changed', refresh);
    window.addEventListener('agentsam:account-profile-changed', refresh);

    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener('agentsam:companions-changed', refresh);
      window.removeEventListener('agentsam:account-avatar-changed', refresh);
      window.removeEventListener('agentsam:account-profile-changed', refresh);
    };
  }, [hostedAccountId]);

  return {
    hostedAccountId,
    hostedAccountProfile,
    avatarPreference,
    setAvatarPreference,
  };
}
