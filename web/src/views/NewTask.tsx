import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { Issue } from '../api.ts';
import { StonePanel, PanelHeading, PrimaryButton, RepoTag } from '../components/ui.tsx';
import { money } from '../components/CostBadge.tsx';
import { taskLabel } from '../tasks.ts';
import { useTasks } from '../useTasks.ts';

export function NewTask() {
  const [repos, setRepos] = useState<string[]>([]);
  const [repo, setRepo] = useState('');
  const [tab, setTab] = useState<'prompt' | 'issue'>('prompt');
  const [prompt, setPrompt] = useState('');
  const [issues, setIssues] = useState<Issue[]>([]);
  const [issue, setIssue] = useState<number>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { tasks } = useTasks();
  const weaving = tasks.filter((t) => t.state === 'refining');

  useEffect(() => {
    // No default repo: picking the first one silently started tasks in the wrong repo.
    api.repos().then(setRepos).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    if (tab !== 'issue' || !repo) return;
    setIssue(undefined);
    api.issues(repo).then(setIssues).catch((e: Error) => setError(e.message));
  }, [tab, repo]);

  const ready = repo !== '' && (tab === 'prompt' ? prompt.trim() !== '' : issue !== undefined);
  const submit = () => {
    setBusy(true);
    api.createTask(tab === 'prompt' ? { repo, prompt } : { repo, issueNumber: issue })
      .then((t) => { location.hash = `#/task/${t.id}`; })
      .catch((e: Error) => { setError(e.message); setBusy(false); });
  };

  return (
    <div className="mimir-page">
      <header className="mimir-hero">
        <div className="mimir-tile stone" aria-hidden="true">ᚨ</div>
        <div>
          <h1>Mímir</h1>
          <p className="muted">Keeper of the well of wisdom beneath Yggdrasil. Odin asks him before he acts; you ask him before Eitri builds.</p>
        </div>
      </header>
      <div className="mimir-columns">
        <StonePanel className="mimir-form">
          <PanelHeading>New task</PanelHeading>
          {error && <p className="error">{error}</p>}
          <div className="mimir-field">
            <label htmlFor="mimir-repo">Repository <span className="mimir-field-note">· required, no default</span></label>
            <select id="mimir-repo" data-missing={repo === '' ? 'true' : undefined} value={repo} onChange={(e) => setRepo(e.target.value)}>
              <option value="" disabled>Choose a repo…</option>
              {repos.map((r) => <option key={r}>{r}</option>)}
            </select>
          </div>
          <div className="source-tabs" role="tablist" aria-label="Task source">
            <button type="button" role="tab" aria-selected={tab === 'prompt'} onClick={() => setTab('prompt')}>Prompt</button>
            <button type="button" role="tab" aria-selected={tab === 'issue'} onClick={() => setTab('issue')}>From issue</button>
          </div>
          {tab === 'prompt' ? (
            <div className="mimir-field">
              <label htmlFor="mimir-prompt">What should be built?</label>
              <textarea id="mimir-prompt" rows={7} value={prompt} onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe the change. Mímir will read the repo and ask what he needs to know." />
            </div>
          ) : (
            <fieldset className="issue-list">
              <legend>Open issues in {repo || 'the chosen repo'}</legend>
              {issues.length === 0 && <p className="muted">No open issues.</p>}
              {issues.map((i) => (
                <label key={i.number} className="issue-option">
                  <input type="radio" name="issue" checked={issue === i.number} onChange={() => setIssue(i.number)} />
                  <span className="issue-text">
                    <span className="issue-title">{i.title}</span>
                    <span className="issue-meta">
                      <span className="issue-num">#{i.number}</span>
                      {i.labels.length > 0 && <> · {i.labels.join(', ')}</>}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="mimir-actions">
            <PrimaryButton className="mimir-start" disabled={!ready || busy} onClick={submit}>
              <span aria-hidden="true">ᚨ </span>Start with Mímir
            </PrimaryButton>
            <span className="mimir-hint">{repo === '' ? 'Choose a repo to begin.' : 'Starts a Mímir run on your Pro usage.'}</span>
          </div>
        </StonePanel>
        <aside className="mimir-side">
          <StonePanel>
            <PanelHeading>What Mímir gives back</PanelHeading>
            <ul className="mimir-gives">
              <li>Title and goal</li>
              <li>Context from the code</li>
              <li>Acceptance criteria</li>
              <li>Out of scope</li>
              <li>Notes for Eitri</li>
            </ul>
            <p className="mimir-note">You review it before anything is built.</p>
          </StonePanel>
          <StonePanel>
            <PanelHeading>Mímir is pondering</PanelHeading>
            {weaving.length === 0 ? <p className="muted">Mímir is not refining anything right now.</p> : (
              <ul className="weaving-list">
                {weaving.map((t) => (
                  <li key={t.id}>
                    <a className="weaving-item" href={`#/task/${t.id}`}>
                      <span className="weaving-title">{taskLabel(t)}</span>
                      <span className="weaving-meta"><RepoTag>{t.repo}</RepoTag> {money(t.spend, t.spendEstimated)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </StonePanel>
        </aside>
      </div>
    </div>
  );
}
