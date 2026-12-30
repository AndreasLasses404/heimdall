import { useCallback, useEffect, useRef, useState } from 'react';
import { COUNCIL_ID, CouncilDrawer } from './components/CouncilDrawer.tsx';
import { UsageHeader } from './components/UsageHeader.tsx';
import { Eitri } from './views/Eitri.tsx';
import { Forseti } from './views/Forseti.tsx';
import { Review } from './views/Review.tsx';
import { Home } from './views/Home.tsx';
import { NewTask } from './views/NewTask.tsx';
import { TaskView } from './views/TaskView.tsx';
import { Settings } from './views/Settings.tsx';
import { UrdsWell } from './views/UrdsWell.tsx';
import { AGENTS } from './agents.ts';

function useHash(): string {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(location.hash || '#/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

type Tone = 'gold' | 'well' | 'mimir' | 'eitri' | 'forseti' | 'muted';
type Route = 'home' | 'well' | 'new' | 'eitri' | 'forseti' | 'settings' | 'task' | 'review';

/** The sidebar, top to bottom. Each agent says its job in a few words; Settings sits apart at the bottom. */
const NAV: Array<{ route: Route; href: string; label: string; rune: string; tone: Tone; job?: string; bottom?: boolean }> = [
  { route: 'home', href: '#/', label: 'Home', rune: 'ᛟ', tone: 'gold' },
  { route: 'well', href: '#/well', label: "Urd's Well", rune: 'ᛚ', tone: 'well', job: 'The task board' },
  { route: 'new', href: '#/new', label: AGENTS.mimir.name, rune: AGENTS.mimir.rune, tone: 'mimir', job: AGENTS.mimir.job },
  { route: 'eitri', href: '#/eitri', label: AGENTS.eitri.name, rune: AGENTS.eitri.rune, tone: 'eitri', job: AGENTS.eitri.job },
  { route: 'forseti', href: '#/forseti', label: AGENTS.forseti.name, rune: AGENTS.forseti.rune, tone: 'forseti', job: AGENTS.forseti.job },
  { route: 'settings', href: '#/settings', label: 'Settings', rune: 'ᛇ', tone: 'muted', bottom: true },
];

const RUNE_DIVIDER = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ';
const DEFAULT_BAR_HEIGHT = 64;

const COUNCIL_KEY = 'heimdall.council.open';

function useCouncilOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(COUNCIL_KEY) === '1'; } catch { return false; }
  });
  const set = useCallback((v: boolean) => {
    setOpen(v);
    try { localStorage.setItem(COUNCIL_KEY, v ? '1' : '0'); } catch { /* storage unavailable: just not remembered */ }
  }, []);
  return [open, set];
}

export function App() {
  const [council, setCouncil] = useCouncilOpen();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeCouncil = useCallback(() => { setCouncil(false); toggleRef.current?.focus(); }, [setCouncil]);
  const hash = useHash();
  const parts = hash.replace(/^#\/?/, '').split('/');
  const route: Route = parts[0] === 'new' ? 'new' : parts[0] === 'task' && parts[1] ? 'task' : parts[0] === 'review' && parts[1] ? 'review' : parts[0] === 'settings' ? 'settings' : parts[0] === 'eitri' || parts[0] === 'thor' /* the old name still opens Eitri's page */ ? 'eitri' : parts[0] === 'forseti' ? 'forseti' : parts[0] === 'well' ? 'well' : 'home';
  let view;
  if (route === 'new') view = <NewTask />;
  else if (route === 'task') view = <TaskView key={parts[1]} id={decodeURIComponent(parts[1])} />;
  else if (route === 'review') view = <Review key={parts[1]} id={decodeURIComponent(parts[1]!)} />;
  else if (route === 'eitri') view = <Eitri />;
  else if (route === 'forseti') view = <Forseti />;
  else if (route === 'settings') view = <Settings />;
  else if (route === 'well') view = <UrdsWell />;
  else view = <Home />;
  // A review belongs to the Forseti tab.
  const current = (r: Route) => (route === r || (r === 'forseti' && route === 'review') ? 'page' : undefined);
  // The drawer opens directly below the top bar, which grows when it wraps: publish its height as --council-h.
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === 'undefined') return;
    const publish = () => document.documentElement.style.setProperty('--council-h', `${bar.offsetHeight || DEFAULT_BAR_HEIGHT}px`);
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(bar);
    return () => { ro.disconnect(); document.documentElement.style.removeProperty('--council-h'); };
  }, []);
  return (
    <div className="layout">
      <header className="sidebar">
        <a href="#/" className="brand" aria-label="Heimdall" aria-describedby="brand-sub">
          <span className="brand-tile" aria-hidden="true">ᚺ</span>
          <span className="brand-text">
            <span className="brand-name">Heimdall</span>
            <span id="brand-sub" className="brand-sub">Warden of the Bifröst</span>
          </span>
        </a>
        <div className="rune-divider" aria-hidden="true">{RUNE_DIVIDER}</div>
        <nav>
          {NAV.map((n) => (
            <a key={n.route} href={n.href} aria-current={current(n.route)} aria-label={n.label} className={n.bottom ? 'nav-bottom' : undefined}
              {...(n.job ? { 'aria-describedby': `nav-job-${n.route}` } : {})}>
              <span className={`nav-rune tone-${n.tone}`} aria-hidden="true">{n.rune}</span>
              <span className="nav-text">
                <span className="nav-label">{n.label}</span>
                {n.job && <small id={`nav-job-${n.route}`} className="nav-job">{n.job}</small>}
              </span>
            </a>
          ))}
        </nav>
        <div className="sidebar-footer">{location.host}</div>
      </header>
      <main>
        <div className="topbar" ref={barRef}>
          <UsageHeader />
          <button
            ref={toggleRef} className="council-toggle" aria-expanded={council} aria-controls={COUNCIL_ID}
            onClick={() => (council ? closeCouncil() : setCouncil(true))}
          ><span className="council-rune" aria-hidden="true">ᛗ</span>Council</button>
        </div>
        <div className="page">{view}</div>
      </main>
      <CouncilDrawer open={council} onClose={closeCouncil} routeTaskId={route === 'task' ? decodeURIComponent(parts[1]!) : undefined} />
    </div>
  );
}
