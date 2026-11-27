import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { Settings as S } from '../api.ts';

const AGENTS = ['saga', 'thor', 'forseti'] as const;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export function Settings() {
  const [s, setS] = useState<S>();
  const [token, setToken] = useState('');
  const [newRepo, setNewRepo] = useState('');
  const [known, setKnown] = useState<string[]>([]);
  const [domains, setDomains] = useState('');
  const [perRepo, setPerRepo] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');

  useEffect(() => {
    Promise.all([api.settings(), api.githubRepos().catch(() => [] as string[])]).then(([cfg, repos]) => {
      setS(cfg); setKnown(repos);
      setDomains(cfg.network.defaultAllowedDomains.join('\n'));
      setPerRepo(Object.fromEntries(Object.entries(cfg.network.perRepo).map(([k, v]) => [k, v.join('\n')])));
    }).catch((e: Error) => setMsg(e.message));
  }, []);
  if (!s) return <p>{msg || 'Loading...'}</p>;

  const toggle = (repo: string, on: boolean) =>
    setS({ ...s, repos: on ? [...new Set([...s.repos, repo])] : s.repos.filter((r) => r !== repo) });
  const allRepos = [...new Set([...known, ...s.repos])];

  const save = () => {
    const network = {
      defaultAllowedDomains: lines(domains),
      perRepo: Object.fromEntries(Object.entries(perRepo).map(([k, v]) => [k, lines(v)]).filter(([, v]) => v!.length > 0)),
    };
    api.saveSettings({ auth: s.auth, repos: s.repos, agents: s.agents, budgets: s.budgets, network, ...(token ? { githubToken: token } : {}) })
      .then((saved) => { setS(saved); setToken(''); setMsg(saved.restartRequired ? 'Saved — restart Heimdall to use the new token.' : 'Saved.'); })
      .catch((e: Error) => setMsg(e.message));
  };

  return (
    <div>
      <section className="panel">
        <h2>Settings</h2>
        <label>Agent authentication
          <select value={s.auth} onChange={(e) => setS({ ...s, auth: e.target.value as S['auth'] })}>
            <option value="subscription">Claude subscription (your Claude Code login)</option>
            <option value="apiKey">API key (ANTHROPIC_API_KEY or anthropicApiKey in config.json)</option>
          </select>
        </label>
        <label>GitHub token (write-only)
          <input type="password" autoComplete="off" value={token} placeholder="leave blank to keep current" onChange={(e) => setToken(e.target.value)} />
        </label>
      </section>
      <section className="panel">
        <h3>Repos</h3>
        {allRepos.map((r) => (
          <label key={r} className="check"><input type="checkbox" checked={s.repos.includes(r)} onChange={(e) => toggle(r, e.target.checked)} /> {r}</label>
        ))}
        <div className="row">
          <input value={newRepo} placeholder="owner/name" onChange={(e) => setNewRepo(e.target.value)} />
          <button disabled={!/^[^/\s]+\/[^/\s]+$/.test(newRepo)} onClick={() => { toggle(newRepo, true); setNewRepo(''); }}>Add</button>
        </div>
      </section>
      <section className="panel">
        <h3>Agents</h3>
        {AGENTS.map((a) => (
          <div key={a} className="row">
            <strong className="agent-name">{a}</strong>
            <input aria-label={`${a} model`} value={s.agents[a].model} onChange={(e) => setS({ ...s, agents: { ...s.agents, [a]: { ...s.agents[a], model: e.target.value } } })} />
            <select aria-label={`${a} effort`} value={s.agents[a].effort} onChange={(e) => setS({ ...s, agents: { ...s.agents, [a]: { ...s.agents[a], effort: e.target.value as (typeof EFFORTS)[number] } } })}>
              {EFFORTS.map((x) => <option key={x}>{x}</option>)}
            </select>
            <input aria-label={`${a} maxTurns`} type="number" min="1" value={s.agents[a].maxTurns} onChange={(e) => setS({ ...s, agents: { ...s.agents, [a]: { ...s.agents[a], maxTurns: Number(e.target.value) } } })} />
          </div>
        ))}
      </section>
      <section className="panel">
        <h3>Budgets (USD)</h3>
        <label>Per task <input type="number" min="0" step="0.5" value={s.budgets.taskUsd} onChange={(e) => setS({ ...s, budgets: { ...s.budgets, taskUsd: Number(e.target.value) } })} /></label>
        <label>Per day <input type="number" min="0" step="0.5" value={s.budgets.dailyUsd} onChange={(e) => setS({ ...s, budgets: { ...s.budgets, dailyUsd: Number(e.target.value) } })} /></label>
      </section>
      <section className="panel">
        <h3>Network allowlist</h3>
        <label>Default allowed domains (one per line)
          <textarea rows={4} value={domains} onChange={(e) => setDomains(e.target.value)} />
        </label>
        {s.repos.map((r) => (
          <label key={r}>{r}
            <textarea rows={2} value={perRepo[r] ?? ''} onChange={(e) => setPerRepo({ ...perRepo, [r]: e.target.value })} />
          </label>
        ))}
      </section>
      <button className="primary" onClick={save}>Save settings</button> <span>{msg}</span>
    </div>
  );
}
