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
  let view;
  if (parts[0] === 'new') view = <NewTask />;
  else if (parts[0] === 'task' && parts[1]) view = <TaskView key={parts[1]} id={decodeURIComponent(parts[1])} />;
  else if (parts[0] === 'settings') view = <Settings />;
  else view = <Home />;
  return (
    <>
      <header className="topbar">
        <a href="#/" className="brand">Heimdall</a>
        <nav>
          <a href="#/">Home</a>
          <a href="#/new">New task</a>
          <a href="#/settings">Settings</a>
        </nav>
      </header>
      <main>{view}</main>
    </>
  );
}
