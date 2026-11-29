import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { Settings as S } from '../api.ts';
import { AGENTS as AGENT_INFO } from '../agents.ts';
import { HELP } from '../settingsHelp.ts';
import { Setting, SettingGroup } from '../components/Setting.tsx';
import { MODELS } from '../../../src/config/defaults.ts';
import type { AgentSettings } from '../../../src/config/defaults.ts';

const AGENTS = ['saga', 'thor', 'forseti'] as const;
/** The offered models, plus the configured one when it is not among them, so saving never changes it silently. */
const modelOptions = (current: string) => (MODELS.some((m) => m.id === current) ? MODELS : [...MODELS, { id: current, label: current }]);
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export function Settings() {
  const [s, setS] = useState<S>();
  const [token, setToken] = useState('');
  // The repos the GitHub token can reach: read-only here, you change them on the token.
  const [repos, setRepos] = useState<string[]>([]);
  const [repoError, setRepoError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [domains, setDomains] = useState('');
  const [perRepo, setPerRepo] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');

  useEffect(() => {
    api.settings().then((cfg) => {
      setS(cfg);
      setDomains(cfg.network.defaultAllowedDomains.join('\n'));
      setPerRepo(Object.fromEntries(Object.entries(cfg.network.perRepo).map(([k, v]) => [k, v.join('\n')])));
    }).catch((e: Error) => setMsg(e.message));
    api.repos().then(setRepos).catch((e: Error) => setRepoError(e.message));
  }, []);
  if (!s) return <p>{msg || 'Loading...'}</p>;

  const refreshRepos = () => {
    setRefreshing(true);
    api.repos({ fresh: true })
      .then((r) => { setRepos(r); setRepoError(''); })
      .catch((e: Error) => setRepoError(e.message))
      .finally(() => setRefreshing(false));
  };
  const setAgent = (a: (typeof AGENTS)[number], patch: Partial<AgentSettings>) =>
    setS({ ...s, agents: { ...s.agents, [a]: { ...s.agents[a], ...patch } } });

  const save = () => {
    const network = {
      defaultAllowedDomains: lines(domains),
      perRepo: Object.fromEntries(Object.entries(perRepo).map(([k, v]) => [k, lines(v)]).filter(([, v]) => v!.length > 0)),
    };
    api.saveSettings({ auth: s.auth, agents: s.agents, budgets: s.budgets, network, ...(token ? { githubToken: token } : {}) })
      .then((saved) => { setS(saved); setToken(''); setMsg(saved.restartRequired ? 'Saved — restart Heimdall to use the new token.' : 'Saved.'); })
      .catch((e: Error) => setMsg(e.message));
  };

  return (
    <div>
      <section className="panel">
        <h2>Settings</h2>
        <Setting id="auth" title="Agent authentication" help={HELP.auth}>
          {(c) => (
            <select {...c} value={s.auth} onChange={(e) => setS({ ...s, auth: e.target.value as S['auth'] })}>
              <option value="subscription">Claude subscription (your Claude Code login)</option>
              <option value="apiKey">API key (ANTHROPIC_API_KEY or anthropicApiKey in config.json)</option>
            </select>
          )}
        </Setting>
        <Setting id="token" title="GitHub token" help={HELP.token}>
          {(c) => <input {...c} type="password" autoComplete="off" value={token} placeholder="leave blank to keep current" onChange={(e) => setToken(e.target.value)} />}
        </Setting>
      </section>
      <SettingGroup id="repos" title="Repos" help={HELP.repos}>
        {repos.length === 0 ? <p className="muted">No repos yet.</p> : (
          <ul className="repo-list">{repos.map((r) => <li key={r}>{r}</li>)}</ul>
        )}
        {repoError && <p className="error" role="alert">{repoError}</p>}
        <button disabled={refreshing} onClick={refreshRepos}>Refresh</button>
      </SettingGroup>
      <SettingGroup id="agents" title="Agents" help={HELP.agents}>
        {AGENTS.map((a) => (
          <fieldset key={a} className="agent-settings">
            <legend><span className="agent-name">{AGENT_INFO[a].name}</span> — {AGENT_INFO[a].job}</legend>
            <div className="agent-fields">
              <Setting id={`${a}-model`} title="Model">
                {(c) => (
                  <select {...c} value={s.agents[a].model} onChange={(e) => setAgent(a, { model: e.target.value })}>
                    {modelOptions(s.agents[a].model).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                )}
              </Setting>
              <Setting id={`${a}-effort`} title="Effort">
                {(c) => (
                  <select {...c} value={s.agents[a].effort} onChange={(e) => setAgent(a, { effort: e.target.value as (typeof EFFORTS)[number] })}>
                    {EFFORTS.map((x) => <option key={x}>{x}</option>)}
                  </select>
                )}
              </Setting>
              <Setting id={`${a}-maxTurns`} title="Max turns">
                {(c) => <input {...c} type="number" min="1" value={s.agents[a].maxTurns} onChange={(e) => setAgent(a, { maxTurns: Number(e.target.value) })} />}
              </Setting>
            </div>
          </fieldset>
        ))}
      </SettingGroup>
      <SettingGroup id="budgets" title="Budgets (USD)" help={HELP.budgets}>
        <Setting id="taskUsd" title="Per task" help={HELP.taskUsd}>
          {(c) => <input {...c} type="number" min="0" step="0.5" value={s.budgets.taskUsd} onChange={(e) => setS({ ...s, budgets: { ...s.budgets, taskUsd: Number(e.target.value) } })} />}
        </Setting>
        <Setting id="dailyUsd" title="Per day" help={HELP.dailyUsd}>
          {(c) => <input {...c} type="number" min="0" step="0.5" value={s.budgets.dailyUsd} onChange={(e) => setS({ ...s, budgets: { ...s.budgets, dailyUsd: Number(e.target.value) } })} />}
        </Setting>
      </SettingGroup>
      <SettingGroup id="network" title="Network allowlist" help={HELP.network}>
        <Setting id="defaultDomains" title="Default allowed domains" help={HELP.defaultDomains}>
          {(c) => <textarea {...c} rows={4} value={domains} onChange={(e) => setDomains(e.target.value)} />}
        </Setting>
        {repos.map((r) => (
          <Setting key={r} id={`domains-${r.replace(/[^\w-]/g, '-')}`} title={r} help={HELP.repoDomains}>
            {(c) => <textarea {...c} rows={2} value={perRepo[r] ?? ''} onChange={(e) => setPerRepo({ ...perRepo, [r]: e.target.value })} />}
          </Setting>
        ))}
      </SettingGroup>
      <button className="primary" onClick={save}>Save settings</button> <span>{msg}</span>
    </div>
  );
}
