import { useEffect, useState } from 'react';
import { Home } from './views/Home.tsx';
import { NewTask } from './views/NewTask.tsx';
import { TaskView } from './views/TaskView.tsx';
import { Settings } from './views/Settings.tsx';

function useHash(): string {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(location.hash || '#/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function App() {
  const hash = useHash();
  const parts = hash.replace(/^#\/?/, '').split('/');
  const route = parts[0] === 'new' ? 'new' : parts[0] === 'task' && parts[1] ? 'task' : parts[0] === 'settings' ? 'settings' : 'home';
  let view;
  if (route === 'new') view = <NewTask />;
  else if (route === 'task') view = <TaskView key={parts[1]} id={decodeURIComponent(parts[1])} />;
  else if (route === 'settings') view = <Settings />;
  else view = <Home />;
  const current = (r: typeof route) => (route === r ? 'page' : undefined);
  return (
    <>
      <header className="topbar">
        <a href="#/" className="brand"><span className="rune" aria-hidden="true">ᚺ</span>Heimdall</a>
        <nav>
          <a href="#/" aria-current={current('home')}>Home</a>
          <a href="#/new" aria-current={current('new')}>Saga</a>
          <a href="#/settings" aria-current={current('settings')}>Settings</a>
        </nav>
      </header>
      <main>{view}</main>
    </>
  );
}
