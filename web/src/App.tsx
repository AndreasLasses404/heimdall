import { useCallback, useEffect, useRef, useState } from 'react';
import { COUNCIL_ID, CouncilDrawer } from './components/CouncilDrawer.tsx';
import { Thor } from './views/Thor.tsx';
import { Forseti } from './views/Forseti.tsx';
import { Home } from './views/Home.tsx';
import { NewTask } from './views/NewTask.tsx';
import { TaskView } from './views/TaskView.tsx';
import { Settings } from './views/Settings.tsx';
import { UrdsWell } from './views/UrdsWell.tsx';

function useHash(): string {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(location.hash || '#/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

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
  const route = parts[0] === 'new' ? 'new' : parts[0] === 'task' && parts[1] ? 'task' : parts[0] === 'settings' ? 'settings' : parts[0] === 'thor' ? 'thor' : parts[0] === 'forseti' ? 'forseti' : parts[0] === 'well' ? 'well' : 'home';
  let view;
  if (route === 'new') view = <NewTask />;
  else if (route === 'task') view = <TaskView key={parts[1]} id={decodeURIComponent(parts[1])} />;
  else if (route === 'thor') view = <Thor />;
  else if (route === 'forseti') view = <Forseti />;
  else if (route === 'settings') view = <Settings />;
  else if (route === 'well') view = <UrdsWell />;
  else view = <Home />;
  const current = (r: typeof route) => (route === r ? 'page' : undefined);
  return (
    <>
      <header className="topbar">
        <a href="#/" className="brand"><span className="rune" aria-hidden="true">ᚺ</span>Heimdall</a>
        <nav>
          <a href="#/" aria-current={current('home')}>Home</a>
          <a href="#/well" aria-current={current('well')}>Urd's Well</a>
          <a href="#/new" aria-current={current('new')}>Saga</a>
          <a href="#/thor" aria-current={current('thor')}>Thor</a>
          <a href="#/forseti" aria-current={current('forseti')}>Forseti</a>
          <a href="#/settings" aria-current={current('settings')}>Settings</a>
        </nav>
        <button
          ref={toggleRef} className="council-toggle" aria-expanded={council} aria-controls={COUNCIL_ID}
          onClick={() => (council ? closeCouncil() : setCouncil(true))}
        >Council</button>
      </header>
      <main>{view}</main>
      <CouncilDrawer open={council} onClose={closeCouncil} routeTaskId={route === 'task' ? decodeURIComponent(parts[1]!) : undefined} />
    </>
  );
}
