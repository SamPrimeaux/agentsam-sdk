import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Plus } from "lucide-react";
import type {
  SettingsAccountHost,
  SettingsAccountAvatarOption,
  SettingsAccountOverview,
  SettingsAccountProfile,
  SettingsAccountProfilePatch,
  SettingsAccountSession,
  SettingsTeam,
} from "../contracts/account";

/**
 * Self-service account panel. Every value comes from the host's account authority;
 * nothing here is a fixture or a brand constant. Colors come from the active theme
 * (`bg-primary`, `--settings-*` inks), so the panel re-skins with any brand.
 */

const ERROR_COPY: Record<string, string> = {
  session_required: "Your session expired. Sign in again to manage your account.",
  current_password_required: "Enter your current password to continue.",
  current_password_invalid: "That current password is incorrect.",
  passwords_do_not_match: "The new passwords don't match.",
  password_too_short: "Use at least 8 characters for your password.",
  display_name_required: "Display name can't be empty.",
  avatar_url_must_be_https: "Choose a supported profile image.",
  avatar_too_large: "Choose an image smaller than 5 MB.",
  avatar_format_unsupported: "Use a PNG, JPEG, WebP or AVIF image.",
  avatar_file_required: "Choose an image first.",
  avatar_storage_unavailable: "Profile image storage is unavailable right now.",
  email_invalid: "Enter a valid email address.",
  email_unchanged: "That is already your sign-in email.",
  email_already_in_use: "That email is already connected to another account.",
  email_change_failed: "Your sign-in email could not be updated.",
  password_required: "Add a password before changing your sign-in email.",
  notification_email_invalid: "Enter a valid notification email.",
  timezone_invalid: "Choose a valid time zone.",
  field_too_long: "One of the fields is too long.",
  session_not_found: "That session already ended.",
  account_security_migration_required: "Account security isn't installed on this host yet.",
  account_api_not_supported: "This host doesn't provide account self-service.",
  local_password_required: "Set a password before enabling email two-factor.",
  invalid_code: "That code is not correct. Check the latest email and try again.",
  code_expired_or_invalid: "That code has expired. Send a new one.",
  too_many_attempts: "Too many attempts. Send a new code.",
  too_many_requests: "Too many requests. Wait an hour, then try again.",
  delivery_failed: "We couldn't send that email. Try again in a moment.",
  email_verification_required: "Verify your email address before inviting people.",
  already_member: "That person is already on your team.",
  forbidden: "Only account owners and administrators can do that.",
};

function describeError(error: unknown) {
  const code = error instanceof Error ? error.message : String(error || "");
  return ERROR_COPY[code] || "Something went wrong. Try again.";
}

function formatWhen(unix: number | null) {
  if (!unix) return "—";
  const date = new Date(unix * 1000);
  const diff = Date.now() - date.getTime();
  if (diff >= 0 && diff < 60_000) return "Just now";
  if (diff >= 0 && diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function sessionLabel(session: SettingsAccountSession) {
  const kind = session.type === "desktop" ? "Desktop app" : "Web browser";
  const via = session.provider === "backup_code"
    ? "backup code"
    : session.provider === "email" ? "password" : session.provider;
  return `${kind} · signed in with ${via}`;
}

function timeZones(current: string | null) {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  const zones = typeof intl.supportedValuesOf === "function" ? intl.supportedValuesOf("timeZone") : [];
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [...new Set([current, local, ...zones].filter((zone): zone is string => Boolean(zone)))];
}

function Panel({ title, description, action, children }: {
  title: string; description?: string; action?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="py-5 first:pt-0">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold">{title}</h2>
          {description && <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[11px] font-medium text-foreground">{label}</span>
      <span className="mt-1.5 block">{children}</span>
      {hint && <span className="mt-1 block text-[10px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

const inputClass =
  "h-10 w-full rounded-lg border border-border bg-background px-3 text-[12px] text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-60";
const primaryButton =
  "inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-[12px] font-medium text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
const secondaryButton =
  "inline-flex h-9 items-center justify-center rounded-lg border border-border px-3 text-[12px] font-medium transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";

function Notice({ tone, children }: { tone: "error" | "success"; children: ReactNode }) {
  return (
    <p role={tone === "error" ? "alert" : "status"}
      className={tone === "error" ? "text-[11px] text-[var(--settings-danger-ink)]" : "text-[11px] text-[var(--settings-success-ink)]"}>
      {children}
    </p>
  );
}

export function AccountAvatar({ profile, initials, className }: {
  profile?: SettingsAccountProfile | null; initials: string; className: string;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const following = profile?.avatarSource === "active-companion";
  const src = [profile?.avatarUrl, following ? profile?.profilePhotoUrl : null]
    .find((url): url is string => Boolean(url && !failed.includes(url)));
  return <span className={`relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-muted font-semibold text-foreground ${className}`} aria-hidden="true">
    {!src && <span>{initials}</span>}
    {src && <img key={src} src={src} alt="" referrerPolicy="no-referrer" draggable={false}
      className="absolute inset-0 size-full object-cover"
      onError={() => setFailed(previous => [...previous, src])} />}
  </span>;
}

function ProfileForm({ host, overview, onSaved }: {
  host: SettingsAccountHost; overview: SettingsAccountOverview; onSaved: () => Promise<void>;
}) {
  const { profile } = overview;
  const [draft, setDraft] = useState({
    displayName: profile.displayName || "",
    timezone: profile.timezone || "",
    notificationEmail: profile.notificationEmail || "",
  });
  const [busy, setBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [showCompanions, setShowCompanions] = useState(false);
  const [avatarOptions, setAvatarOptions] = useState<SettingsAccountAvatarOption[]>([]);
  const [loadingCompanions, setLoadingCompanions] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [avatarMessage, setAvatarMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const zones = useMemo(() => timeZones(profile.timezone), [profile.timezone]);

  useEffect(() => {
    setDraft({
      displayName: profile.displayName || "",
      timezone: profile.timezone || "",
      notificationEmail: profile.notificationEmail || "",
    });
  }, [profile.displayName, profile.timezone, profile.notificationEmail]);

  const patch = useMemo(() => {
    const out: SettingsAccountProfilePatch = {};
    const norm = (v: string) => v.trim() || null;
    if (draft.displayName.trim() !== (profile.displayName || "")) out.displayName = draft.displayName.trim();
    if (norm(draft.timezone) !== profile.timezone) out.timezone = norm(draft.timezone);
    if (norm(draft.notificationEmail) !== profile.notificationEmail) out.notificationEmail = norm(draft.notificationEmail);
    return out;
  }, [draft, profile]);
  const dirty = Object.keys(patch).length > 0;
  const initials = (draft.displayName || profile.email).trim().slice(0, 1).toUpperCase();

  useEffect(() => {
    if (!showCompanions || avatarOptions.length) return;
    let active = true;
    setLoadingCompanions(true);
    void host.listAvatarCompanions()
      .then(options => { if (active) setAvatarOptions(options); })
      .catch(error => { if (active) setAvatarMessage({ tone: "error", text: describeError(error) }); })
      .finally(() => { if (active) setLoadingCompanions(false); });
    return () => { active = false; };
  }, [showCompanions, avatarOptions.length, host]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!dirty) return;
    setBusy(true); setMessage(null);
    try {
      await host.updateAccountProfile(patch);
      await onSaved();
      setMessage({ tone: "success", text: "Profile saved." });
    } catch (error) {
      setMessage({ tone: "error", text: describeError(error) });
    } finally { setBusy(false); }
  }

  async function uploadPhoto(file?: File) {
    if (!file) return;
    setAvatarBusy(true); setAvatarMessage(null);
    try {
      await host.uploadAccountAvatar(file);
      await onSaved();
      setAvatarMessage({ tone: "success", text: "Profile photo updated." });
    } catch (error) {
      setAvatarMessage({ tone: "error", text: describeError(error) });
    } finally { setAvatarBusy(false); }
  }

  const followsActive = profile.avatarSource === "active-companion";

  async function followActiveCompanion() {
    setAvatarBusy(true); setAvatarMessage(null);
    try {
      await host.updateAccountProfile({ avatarSource: "active-companion" });
      await onSaved();
      setShowCompanions(false);
      setAvatarMessage({ tone: "success", text: "Your account avatar now follows your active companion." });
    } catch (error) {
      setAvatarMessage({ tone: "error", text: describeError(error) });
    } finally { setAvatarBusy(false); }
  }

  async function chooseCompanion(option: SettingsAccountAvatarOption) {
    setAvatarBusy(true); setAvatarMessage(null);
    try {
      await host.updateAccountProfile({ avatarUrl: option.avatarUrl, avatarSource: "companion", avatarCompanionId: option.id });
      await onSaved();
      setShowCompanions(false);
      setAvatarMessage({ tone: "success", text: `${option.name} is now your account avatar.` });
    } catch (error) {
      setAvatarMessage({ tone: "error", text: describeError(error) });
    } finally { setAvatarBusy(false); }
  }

  async function useProfilePhoto() {
    if (!profile.profilePhotoUrl) return;
    setAvatarBusy(true); setAvatarMessage(null);
    try {
      await host.updateAccountProfile({ avatarUrl: profile.profilePhotoUrl, avatarSource: "photo", avatarCompanionId: null });
      await onSaved();
      setAvatarMessage({ tone: "success", text: "Your profile photo is now the account avatar." });
    } catch (error) {
      setAvatarMessage({ tone: "error", text: describeError(error) });
    } finally { setAvatarBusy(false); }
  }

  async function removeAvatar() {
    setAvatarBusy(true); setAvatarMessage(null);
    try {
      await host.updateAccountProfile({ avatarUrl: null, avatarSource: null, avatarCompanionId: null, profilePhotoUrl: null });
      await onSaved();
      setAvatarMessage({ tone: "success", text: "Profile image removed." });
    } catch (error) {
      setAvatarMessage({ tone: "error", text: describeError(error) });
    } finally { setAvatarBusy(false); }
  }

  return (
    <Panel title="Profile" description="Your account name and the image shown across AgentSam.">
      <form onSubmit={submit} className="space-y-4 rounded-xl border border-border/70 p-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="relative size-24 shrink-0">
            <AccountAvatar key={profile.id} profile={profile} initials={initials} className="size-24 border border-border text-[26px]" />
            <label htmlFor="account-avatar-upload" title="Upload a profile photo"
              className="absolute -bottom-1 -right-1 grid size-7 cursor-pointer place-items-center rounded-full border-2 border-background bg-primary text-primary-foreground shadow-sm transition hover:opacity-90">
              <Plus className="size-4" />
              <span className="sr-only">Upload profile photo</span>
            </label>
            <input id="account-avatar-upload" className="sr-only" type="file" accept="image/png,image/jpeg,image/webp,image/avif"
              disabled={avatarBusy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void uploadPhoto(file); }} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-semibold">{draft.displayName || profile.displayName || "Your account"}</p>
            <p className="truncate text-[12px] text-muted-foreground">{profile.email}</p>
            {followsActive && <p className="mt-1 text-xs text-muted-foreground">Follows your active companion</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {overview.capabilities.activeCompanionAvatar && !followsActive && <button type="button" className={secondaryButton} disabled={avatarBusy}
                onClick={() => void followActiveCompanion()}>Use active companion</button>}
              <button type="button" className={secondaryButton} disabled={avatarBusy}
                onClick={() => { setAvatarMessage(null); setShowCompanions(value => !value); }}>
                {showCompanions ? "Close companion picker" : "Choose a fixed companion"}
              </button>
              {(followsActive || profile.avatarSource === "companion") && profile.profilePhotoUrl && <button type="button" className={secondaryButton} disabled={avatarBusy} onClick={() => void useProfilePhoto()}>
                Use my profile photo
              </button>}
              {((!followsActive && profile.avatarUrl) || (followsActive && !profile.profilePhotoUrl)) && <button type="button" className={secondaryButton} disabled={avatarBusy} onClick={() => void removeAvatar()}>
                {followsActive ? "Use initials" : "Remove avatar"}
              </button>}
            </div>
          </div>
        </div>
        {avatarBusy && <p className="text-[11px] text-muted-foreground">Updating avatar…</p>}
        {avatarMessage && <Notice tone={avatarMessage.tone}>{avatarMessage.text}</Notice>}
        {showCompanions && (
          <div className="rounded-lg border border-border/70 p-3">
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="text-[12px] font-medium">Choose an account avatar</p>
              <span className="text-[10px] text-muted-foreground">Your active companion setting stays unchanged</span>
            </div>
            {loadingCompanions ? <p className="text-[11px] text-muted-foreground">Loading companions…</p> : avatarOptions.length ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {avatarOptions.map(option => (
                  <button key={option.id} type="button" disabled={avatarBusy}
                    onClick={() => void chooseCompanion(option)}
                    className={`flex min-w-0 items-center gap-2 rounded-lg border p-2 text-left transition hover:bg-muted disabled:opacity-50 ${profile.avatarSource === "companion" && profile.avatarCompanionId === option.id ? "border-primary bg-primary/5" : "border-border/70"}`}>
                    <img src={option.avatarUrl} alt="" className="size-11 shrink-0 rounded-full object-cover" />
                    <span className="min-w-0">
                      <span className="block truncate text-[11px] font-medium">{option.name}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">{option.animal}</span>
                    </span>
                  </button>
                ))}
              </div>
            ) : <p className="text-[11px] text-muted-foreground">No companion portraits are available yet.</p>}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <input className={inputClass} value={draft.displayName} maxLength={80} required autoComplete="name"
              onChange={(e) => setDraft((d) => ({ ...d, displayName: e.target.value }))}/>
          </Field>
          <Field label="Notification email" hint="Optional; leave blank to use your sign-in email.">
            <input className={inputClass} type="email" value={draft.notificationEmail} autoComplete="email"
              onChange={(e) => setDraft((d) => ({ ...d, notificationEmail: e.target.value }))}/>
          </Field>
          <Field label="Time zone">
            <select className={inputClass} value={draft.timezone}
              onChange={(e) => setDraft((d) => ({ ...d, timezone: e.target.value }))}>
              <option value="">Use device time zone</option>
              {zones.map((zone) => <option key={zone} value={zone}>{zone.replace(/_/g, " ")}</option>)}
            </select>
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={primaryButton} disabled={!dirty || busy}>{busy ? "Saving…" : "Save changes"}</button>
          {dirty && !busy && <button type="button" className={secondaryButton} onClick={() => setDraft({
            displayName: profile.displayName || "", timezone: profile.timezone || "",
            notificationEmail: profile.notificationEmail || "",
          })}>Discard</button>}
          {message && <Notice tone={message.tone}>{message.text}</Notice>}
        </div>
      </form>
    </Panel>
  );
}

function EmailForm({ host, profile, hasPassword, onSaved }: {
  host: SettingsAccountHost; profile: SettingsAccountOverview["profile"]; hasPassword: boolean; onSaved: () => Promise<void>;
}) {
  const [email, setEmail] = useState(profile.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const dirty = email.trim().toLowerCase() !== profile.email.toLowerCase();
  useEffect(() => { setEmail(profile.email); }, [profile.email]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!dirty || !hasPassword) return;
    setBusy(true); setMessage(null);
    try {
      await host.changeAccountEmail(email.trim(), currentPassword);
      setCurrentPassword("");
      await onSaved();
      setMessage({ tone: "success", text: "Sign-in email updated." });
    } catch (error) {
      setMessage({ tone: "error", text: describeError(error) });
    } finally { setBusy(false); }
  }

  return (
    <Panel title="Sign-in email" description="This address is used to sign in and identify the owner account.">
      <form onSubmit={submit} className="grid gap-3 rounded-xl border border-border/70 p-4 sm:grid-cols-2">
        <Field label="Current email">
          <input className={inputClass} value={profile.email} readOnly disabled />
        </Field>
        <Field label="New email">
          <input className={inputClass} type="email" value={email} required autoComplete="email" disabled={!hasPassword}
            onChange={event => setEmail(event.target.value)} />
        </Field>
        {hasPassword ? <Field label="Current password" hint="Confirm this change with your password.">
          <input className={inputClass} type="password" value={currentPassword} required autoComplete="current-password"
            onChange={event => setCurrentPassword(event.target.value)} />
        </Field> : <div className="flex items-center text-[11px] text-muted-foreground sm:col-span-2">
          Add a password in the Password section before changing your sign-in email.
        </div>}
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button type="submit" className={primaryButton} disabled={!hasPassword || !dirty || !currentPassword || busy}>
            {busy ? "Updating…" : "Update sign-in email"}
          </button>
          {message && <Notice tone={message.tone}>{message.text}</Notice>}
        </div>
      </form>
    </Panel>
  );
}

function PasswordForm({ host, hasPassword, onSaved }: {
  host: SettingsAccountHost; hasPassword: boolean; onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState({ currentPassword: "", password: "", confirmPassword: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage(null);
    try {
      await host.changePassword({ ...draft, currentPassword: hasPassword ? draft.currentPassword : undefined });
      setDraft({ currentPassword: "", password: "", confirmPassword: "" });
      await onSaved();
      setMessage({ tone: "success", text: hasPassword ? "Password changed." : "Password added. You can now sign in with email." });
    } catch (error) {
      setMessage({ tone: "error", text: describeError(error) });
    } finally { setBusy(false); }
  }
  return (
    <Panel title={hasPassword ? "Password" : "Add a password"}
      description={hasPassword
        ? "Change the password you use to sign in with email."
        : "You sign in with a connected provider. Add a password to also sign in with email."}>
      <form onSubmit={submit} className="space-y-4 rounded-xl border border-border/70 p-4">
        <div className="grid gap-4 sm:grid-cols-3">
          {hasPassword && <Field label="Current password">
            <input className={inputClass} type="password" autoComplete="current-password" required value={draft.currentPassword}
              onChange={(e) => setDraft((d) => ({ ...d, currentPassword: e.target.value }))}/>
          </Field>}
          <Field label="New password" hint="At least 8 characters.">
            <input className={inputClass} type="password" autoComplete="new-password" minLength={8} required value={draft.password}
              onChange={(e) => setDraft((d) => ({ ...d, password: e.target.value }))}/>
          </Field>
          <Field label="Confirm new password">
            <input className={inputClass} type="password" autoComplete="new-password" minLength={8} required value={draft.confirmPassword}
              onChange={(e) => setDraft((d) => ({ ...d, confirmPassword: e.target.value }))}/>
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={primaryButton} disabled={busy || !draft.password}>
            {busy ? "Saving…" : hasPassword ? "Change password" : "Add password"}
          </button>
          {message && <Notice tone={message.tone}>{message.text}</Notice>}
        </div>
      </form>
    </Panel>
  );
}

function BackupCodes({ host, overview, onSaved }: {
  host: SettingsAccountHost; overview: SettingsAccountOverview; onSaved: () => Promise<void>;
}) {
  const { backupCodes, hasPassword } = overview.security;
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  async function generate(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const result = await host.regenerateBackupCodes(hasPassword ? password : undefined);
      setCodes(result.codes); setConfirming(false); setPassword("");
      await onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally { setBusy(false); }
  }
  const text = codes ? codes.join("\n") : "";
  function download() {
    const blob = new Blob([`Backup codes for ${overview.profile.email}\nEach code works once.\n\n${text}\n`], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "backup-codes.txt"; a.click();
    URL.revokeObjectURL(url);
  }
  async function copy() {
    await navigator.clipboard?.writeText(text);
    setCopied(true); setTimeout(() => setCopied(false), 1600);
  }

  const status = backupCodes.total === 0
    ? "No backup codes yet."
    : `${backupCodes.remaining} of ${backupCodes.total} codes left · generated ${formatWhen(backupCodes.generatedAt)}`;
  return (
    <Panel title="Backup codes"
      description="One-time codes that sign you in if you lose access to your password or provider. Store them somewhere safe."
      action={!confirming && !codes
        ? <button type="button" className={secondaryButton} onClick={() => setConfirming(true)}>
            {backupCodes.total ? "Regenerate codes" : "Generate codes"}
          </button>
        : undefined}>
      <div className="space-y-3 rounded-xl border border-border/70 p-4">
        <p className="text-[12px]">{status}</p>
        {backupCodes.total > 0 && backupCodes.remaining <= 2 && !codes && (
          <p className="text-[11px] text-[var(--settings-warning-ink)]">
            You're running low. Generate a new set.
          </p>
        )}
        {confirming && (
          <form onSubmit={generate} className="space-y-3 rounded-lg border border-border/70 p-3">
            <p className="text-[11px] text-muted-foreground">
              {backupCodes.total ? "Your existing codes will stop working immediately." : "You'll see the codes once."}
            </p>
            {hasPassword && <Field label="Confirm with your password">
              <input className={inputClass} type="password" autoComplete="current-password" required value={password}
                onChange={(e) => setPassword(e.target.value)}/>
            </Field>}
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className={primaryButton} disabled={busy}>{busy ? "Generating…" : "Generate codes"}</button>
              <button type="button" className={secondaryButton} onClick={() => { setConfirming(false); setError(""); }}>Cancel</button>
              {error && <Notice tone="error">{error}</Notice>}
            </div>
          </form>
        )}
        {codes && (
          <div className="space-y-3">
            <p className="text-[11px] text-[var(--settings-warning-ink)]">
              Save these now. They won't be shown again.
            </p>
            <ol className="grid grid-cols-1 gap-2 rounded-lg border border-border/70 bg-muted/40 p-3 font-mono text-[13px] sm:grid-cols-2">
              {codes.map((code) => <li key={code} className="tracking-wider">{code}</li>)}
            </ol>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondaryButton} onClick={() => void copy()}>{copied ? "Copied" : "Copy all"}</button>
              <button type="button" className={secondaryButton} onClick={download}>Download .txt</button>
              <button type="button" className={primaryButton} onClick={() => setCodes(null)}>I saved them</button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}

function TwoFactor({ host, overview, onSaved }: {
  host: SettingsAccountHost; overview: SettingsAccountOverview; onSaved: () => Promise<void>;
}) {
  const { twoFactor, emailVerified, hasPassword } = overview.security;
  const [step, setStep] = useState<"idle" | "code" | "disable">("idle");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void> | undefined, next: "idle" | "code", reload = false) {
    setBusy(true); setError("");
    try {
      await action();
      setStep(next); setValue("");
      if (reload) await onSaved();
    } catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => step === "code" ? host.confirmTwoFactor?.(value) : host.disableTwoFactor?.(value), "idle", true);
  };
  return (
    <Panel title="Two-factor authentication"
      description="When on, signing in with your password also asks for a one-time code sent to your email.">
      <div className="space-y-3 rounded-xl border border-border/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[12px] font-medium">Email codes are {twoFactor ? "on" : "off"}</p>
            <p className="mt-1 break-all text-[11px] text-muted-foreground">
              {overview.profile.email}{emailVerified ? " · Verified" : " · Not verified yet"}
            </p>
          </div>
          {step === "idle" && hasPassword && (twoFactor
            ? <button type="button" className={secondaryButton} onClick={() => { setError(""); setStep("disable"); }}>Turn off</button>
            : <button type="button" className={primaryButton} disabled={busy}
                onClick={() => void run(() => host.startTwoFactor?.(), "code")}>{busy ? "Sending code…" : "Turn on"}</button>)}
        </div>
        {!hasPassword && <p className="text-[11px] text-muted-foreground">
          You sign in with a connected provider, which applies its own two-factor settings. Set a password first to manage email two-factor.
        </p>}
        {step !== "idle" && (
          <form onSubmit={submit} className="space-y-3 rounded-lg border border-border/70 p-3">
            <Field label={step === "code" ? "6-digit code from your email" : "Confirm with your password"}>
              <input className={inputClass} required autoFocus value={value} onChange={(e) => setValue(e.target.value)}
                type={step === "code" ? "text" : "password"} inputMode={step === "code" ? "numeric" : undefined}
                autoComplete={step === "code" ? "one-time-code" : "current-password"} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={primaryButton} disabled={busy || !value}>
                {step === "code" ? "Verify and turn on" : "Turn off two-factor"}
              </button>
              {step === "code" && <button type="button" className={secondaryButton} disabled={busy}
                onClick={() => void run(() => host.startTwoFactor?.(), "code")}>Send a new code</button>}
              <button type="button" className={secondaryButton} onClick={() => { setStep("idle"); setValue(""); setError(""); }}>Cancel</button>
            </div>
          </form>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {twoFactor && overview.security.backupCodes.total === 0 && (
          <p className="text-[11px] text-[var(--settings-warning-ink)]">Generate backup codes below and store them somewhere safe.</p>
        )}
      </div>
    </Panel>
  );
}

function Team({ host }: { host: SettingsAccountHost }) {
  const [team, setTeam] = useState<SettingsTeam | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const load = useCallback(async () => {
    try { setTeam((await host.readTeam?.()) ?? null); }
    catch (err) { setMessage({ tone: "error", text: describeError(err) }); }
  }, [host]);
  useEffect(() => { void load(); }, [load]);

  async function invite(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage(null);
    try {
      await host.inviteTeamMember?.(email.trim(), role);
      setMessage({ tone: "success", text: `Invitation sent to ${email.trim()}.` });
      setEmail("");
      await load();
    } catch (err) { setMessage({ tone: "error", text: describeError(err) }); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setMessage(null);
    try { await host.revokeTeamInvitation?.(id); await load(); }
    catch (err) { setMessage({ tone: "error", text: describeError(err) }); }
  }
  const row = "flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-3 last:border-b-0";
  return (
    <Panel title="Team" description="Invite people to this account. They get access only after they accept.">
      <div className="space-y-3">
        {team && team.roles.length > 0 && (
          <form onSubmit={invite} className="flex flex-wrap items-end gap-2 rounded-xl border border-border/70 p-4">
            <div className="min-w-[220px] flex-1"><Field label="Email address">
              <input className={inputClass} type="email" required value={email} placeholder="name@example.com"
                onChange={(e) => setEmail(e.target.value)} />
            </Field></div>
            <Field label="Role">
              <select className={inputClass} value={role} onChange={(e) => setRole(e.target.value)}>
                {team.roles.map((item) => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}
              </select>
            </Field>
            <button type="submit" className={primaryButton} disabled={busy || !email}>{busy ? "Sending…" : "Send invitation"}</button>
          </form>
        )}
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        {team && (
          <div className="rounded-xl border border-border/70">
            {team.members.map((member) => (
              <div key={member.email} className={row}>
                <span className="min-w-0 break-all text-[12px]">{member.name || member.email}<span className="block text-[10px] text-muted-foreground">{member.email}</span></span>
                <span className="text-[11px] capitalize text-muted-foreground">{member.role}</span>
              </div>
            ))}
            {team.invitations.map((item) => (
              <div key={item.id} className={row}>
                <span className="min-w-0 break-all text-[12px]">{item.email}<span className="block text-[10px] text-muted-foreground">Invited as {item.role} · expires {new Date(item.expiresAt * 1000).toLocaleDateString()}</span></span>
                {team.roles.includes(item.role) && <button type="button" className={secondaryButton} onClick={() => void revoke(item.id)}>Revoke</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}

function Sessions({ host, onChanged }: { host: SettingsAccountHost; onChanged: () => Promise<void> }) {
  const [sessions, setSessions] = useState<SettingsAccountSession[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setSessions(await host.listAccountSessions()); setError(""); }
    catch (err) { setError(describeError(err)); }
  }, [host]);
  useEffect(() => { void load(); }, [load]);

  async function revoke(id: string) {
    setBusy(id); setError("");
    try { await host.revokeAccountSession(id); await load(); await onChanged(); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(null); }
  }
  async function revokeOthers() {
    setBusy("others"); setError("");
    try { await host.revokeOtherAccountSessions(); await load(); await onChanged(); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(null); }
  }
  const others = sessions?.filter((s) => !s.current).length || 0;
  return (
    <Panel title="Where you're signed in"
      description="Active sessions for this account. End any you don't recognize."
      action={others > 0
        ? <button type="button" className={secondaryButton} disabled={busy === "others"} onClick={() => void revokeOthers()}>
            {busy === "others" ? "Signing out…" : `Sign out ${others} other${others === 1 ? "" : "s"}`}
          </button>
        : undefined}>
      <div className="rounded-xl border border-border/70">
        {sessions === null && !error && <p className="p-4 text-[11px] text-muted-foreground">Loading sessions…</p>}
        {sessions?.map((session) => (
          <div key={session.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-4 py-3 last:border-b-0">
            <div className="min-w-0">
              <p className="text-[12px] font-medium">
                {sessionLabel(session)}
                {session.current && <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-[10px] font-normal text-muted-foreground">This device</span>}
              </p>
              <p className="text-[10px] text-muted-foreground">
                Active {formatWhen(session.lastActiveAt)} · started {formatWhen(session.createdAt)}
              </p>
            </div>
            {!session.current && (
              <button type="button" className={secondaryButton} disabled={busy === session.id} onClick={() => void revoke(session.id)}>
                {busy === session.id ? "Ending…" : "Sign out"}
              </button>
            )}
          </div>
        ))}
        {error && <div className="p-4"><Notice tone="error">{error}</Notice></div>}
      </div>
    </Panel>
  );
}

export function SettingsAccountPanel({ host, footer }: { host: SettingsAccountHost; footer?: ReactNode }) {
  const [overview, setOverview] = useState<SettingsAccountOverview | null>(null);
  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const load = useCallback(async () => {
    try { setOverview(await host.readAccount()); setError(""); }
    catch (err) { setError(describeError(err)); }
  }, [host]);
  useEffect(() => { void load(); }, [load]);

  if (error && !overview) {
    return <Panel title="Account"><div className="rounded-xl border border-border/70 p-4"><Notice tone="error">{error}</Notice>
      <button type="button" className={`${secondaryButton} mt-3`} onClick={() => void load()}>Try again</button></div></Panel>;
  }
  if (!overview) return <p className="py-5 text-[11px] text-muted-foreground">Loading your account…</p>;
  return (
    <>
      <ProfileForm host={host} overview={overview} onSaved={load}/>
      <EmailForm host={host} profile={overview.profile} hasPassword={overview.security.hasPassword} onSaved={load}/>
      <PasswordForm host={host} hasPassword={overview.security.hasPassword} onSaved={load}/>
      {host.startTwoFactor && overview.security.twoFactor !== undefined && <TwoFactor host={host} overview={overview} onSaved={load}/>}
      <BackupCodes host={host} overview={overview} onSaved={load}/>
      {host.readTeam && <Team host={host}/>}
      <Sessions host={host} onChanged={load}/>
      {footer}
      <Panel title="Sign out" description="End this session on this device.">
        <button type="button" className={secondaryButton} disabled={signingOut}
          onClick={() => { setSigningOut(true); void host.signOut().finally(() => setSigningOut(false)); }}>
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </Panel>
    </>
  );
}
