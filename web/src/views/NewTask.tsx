import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { Issue } from '../api.ts';

export function NewTask() {
  const [repos, setRepos] = useState<string[]>([]);
  const [repo, setRepo] = useState('');
  const [tab, setTab] = useState<'prompt' | 'issue'>('prompt');
  const [prompt, setPrompt] = useState('');
  const [issues, setIssues] = useState<Issue[]>([]);
  const [issue, setIssue] = useState<number>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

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
    <section className="panel">
      <h2>Saga</h2>
      <p className="muted">Tell Saga what you want. She refines it into a task, then you hand it to Thor.</p>
      {error && <p className="error">{error}</p>}
      <label>Repo
        <select value={repo} onChange={(e) => setRepo(e.target.value)}>
          <option value="" disabled>Choose a repo…</option>
          {repos.map((r) => <option key={r}>{r}</option>)}
        </select>
      </label>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'prompt'} onClick={() => setTab('prompt')}>Prompt</button>
        <button role="tab" aria-selected={tab === 'issue'} onClick={() => setTab('issue')}>From issue</button>
      </div>
      {tab === 'prompt' ? (
        <textarea rows={8} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe what Saga should refine" />
      ) : (
        <ul className="issues">
          {issues.length === 0 && <li className="muted">No open issues.</li>}
          {issues.map((i) => (
            <li key={i.number}>
              <label>
                <input type="radio" name="issue" checked={issue === i.number} onChange={() => setIssue(i.number)} />
                #{i.number} {i.title}
              </label>
            </li>
          ))}
        </ul>
      )}
      <button className="primary" disabled={!ready || busy} onClick={submit}>Start with Saga</button>
    </section>
  );
}
