import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { agentActivity, useAgentActivity } from './agent-activity';
import './agent-cursor.css';

const IDLE_LABEL = 'AgentSam is working…';
const DWELL_MS = 1900;
const isVisible = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
/** A control's own tooltip text becomes the cursor label, e.g. "Invite people to view, comment, or edit." */
const labelOf = (el: Element, fallback: string) => el.getAttribute('data-agent-label') || el.getAttribute('aria-label') || el.getAttribute('title') || fallback;

type Spot = { x: number; y: number; label: string; n: number };

/** The agent's pointer: visits real controls while a run is active, labelled with what it is doing. */
export function AgentCursor() {
  const activity = useAgentActivity();
  const [spot, setSpot] = useState<Spot | null>(null);
  const cursor = useRef(0);

  useEffect(() => {
    if (activity.phase !== 'working') { setSpot(null); return; }
    let alive = true;
    let timer = 0;
    let n = 0;
    const place = (el: Element | null, label: string) => {
      if (!alive) return;
      n += 1;
      if (!el) { setSpot({ x: window.innerWidth * 0.62, y: window.innerHeight * 0.52, label, n }); return; }
      const r = el.getBoundingClientRect();
      setSpot({ x: r.left + Math.min(r.width * 0.5, 120), y: r.top + Math.min(r.height * 0.5, 36), label, n });
    };
    const step = () => {
      if (!alive) return;
      const now = agentActivity.get();
      const fallback = now.label || IDLE_LABEL;
      if (now.target) {
        const el = document.querySelector('[data-agent-target="' + now.target.replace(/"/g, '') + '"]');
        place(el, now.label || (el ? labelOf(el, IDLE_LABEL) : IDLE_LABEL));
      } else {
        const list = Array.from(document.querySelectorAll('[data-agent-target]')).filter(isVisible);
        if (!list.length) place(null, fallback);
        else { const el = list[cursor.current++ % list.length]; place(el, el.getAttribute('data-agent-target') === 'canvas' ? fallback : labelOf(el, fallback)); }
      }
      timer = window.setTimeout(step, DWELL_MS);
    };
    step();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [activity.phase, activity.target, activity.label, activity.runId]);

  if (activity.phase !== 'working' || !spot || typeof document === 'undefined') return null;
  return createPortal(
    <div className="pt-agent" style={{ transform: 'translate(' + spot.x + 'px,' + spot.y + 'px)' }} role="status" aria-live="polite">
      <span key={spot.n} className="pt-agent-ring" />
      <svg className="pt-agent-arrow" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 2.5v14l3.8-3.6 2.6 5.4 2.6-1.2-2.5-5.2H15L3 2.5z" /></svg>
      <span className="pt-agent-pill">{spot.label}</span>
    </div>,
    document.body,
  );
}
