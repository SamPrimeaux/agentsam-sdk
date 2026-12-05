import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { AgentProfileHero } from '@inneranimalmedia/agentsam-settings/frontend';
import '@inneranimalmedia/agentsam-settings/frontend/styles.css';
import { useCompanionSettings } from './CompanionContext';
import { companionStateAsset, INNERANIMAL_COMPANIONS, type CompanionProfile } from './companions';

export function CompanionPortrait({ companion, state = 'idle', animate = false }: {
  companion: CompanionProfile;
  state?: 'idle' | 'working';
  animate?: boolean;
}) {
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const still = companion.portraitUrl || companion.avatarUrl;
  const animated = animate ? companionStateAsset(companion, state) : null;
  const candidates = [animated, still, companion.avatarUrl];
  const src = candidates.find((url): url is string => !!url && !failed.has(url));
  return <span className="agentsam-companion-portrait" aria-hidden="true">
    {src ? <picture>
      {still && !failed.has(still) && <source media="(prefers-reduced-motion: reduce)" srcSet={still} />}
      <img src={src} data-companion-motion={src === animated ? "true" : undefined} alt="" draggable={false} onError={event => {
        let failedSource = src;
        try {
          if (still && event.currentTarget.currentSrc === new URL(still, document.baseURI).href) failedSource = still;
        } catch { /* An invalid image source is handled by the fallback. */ }
        setFailed(previous => new Set([...previous, failedSource]));
      }} />
    </picture> : <span>{companion.name.slice(0, 1).toUpperCase()}</span>}
  </span>;
}

export function CompanionStage() {
  const { activeCompanion, settings, loading, saving, error, save, refresh } = useCompanionSettings();
  const [choosing, setChoosing] = useState(false);
  const choices = [
    ...INNERANIMAL_COMPANIONS.filter(profile => profile.selectable),
    ...settings.customCompanions.map(profile => ({ id: profile.id, name: profile.name, portraitUrl: profile.imageUrl })),
  ];
  return <div className="agentsam-companion-stage">
    <AgentProfileHero className="agentsam-companion-hero" name={activeCompanion.name}
      subtitle={activeCompanion.role}
      portrait={<CompanionPortrait key={activeCompanion.id} companion={activeCompanion} animate />} />
    <section className="agentsam-companion-details" aria-label="Companion profile">
      <h3>About</h3>
      <p>{activeCompanion.description}</p>
      {activeCompanion.personality?.length ? <ul aria-label="Personality">
        {activeCompanion.personality.map(trait => <li key={trait}>{trait}</li>)}
      </ul> : null}
    </section>
    <section className="agentsam-companion-details" aria-label="Companion appearance">
      <button type="button" className="agentsam-companion-change" aria-expanded={choosing}
        disabled={loading || saving} onClick={() => setChoosing(value => !value)}>
        <span>Change companion</span><ChevronRight size={16} aria-hidden="true" />
      </button>
      {choosing && <div className="agent-companion-picker agentsam-companion-picker">
        {choices.map(profile => <button type="button" key={profile.id} disabled={saving || loading}
          aria-pressed={profile.id === settings.activeId} onClick={() => {
            if (profile.id === settings.activeId) return;
            void save({ ...settings, activeId: profile.id }).then(() => setChoosing(false)).catch(() => {});
          }}>
          {profile.portraitUrl ? <img src={profile.portraitUrl} alt="" loading="lazy" /> : null}
          <span>{profile.name}</span>
        </button>)}
      </div>}
      {saving && <p role="status">Saving companion…</p>}
      {error && <p role="alert">{error} <button type="button" className="underline" onClick={() => void refresh()}>Reload companions</button></p>}
    </section>
  </div>;
}
