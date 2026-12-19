import { useEffect, useState } from 'react';

type Tab = 'tasks' | 'triage' | 'runners';

export function App() {
  const [tab, setTab] = useState<Tab>('tasks');
  const [health, setHealth] = useState<string>('checking...');

  useEffect(() => {
    fetch('/healthz')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => setHealth(`connected (${d.ordoBaseUrl})`))
      .catch((e) => setHealth(`offline (${String(e)})`));
  }, []);

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <header className="mb-8 flex items-center justify-between border-b border-zinc-800 pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">giftia</h1>
          <p className="text-sm text-zinc-400">
            ninpocho 多角色 Agent 任务下发、实时观测与 Diff 审批台
          </p>
        </div>
        <span className="rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 text-xs text-zinc-300">
          {health}
        </span>
      </header>

      <nav className="mb-6 flex gap-2">
        {(
          [
            ['tasks', '任务与观测'],
            ['triage', 'Diff 审批收件箱'],
            ['runners', '执行节点与 OCO 预算'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
              tab === id
                ? 'bg-zinc-100 text-zinc-950'
                : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 text-sm text-zinc-300">
        {tab === 'tasks' && <p>M1.3 将在此接入 CodeTask 下发与 WatchMandateEvents SSE 实时流。</p>}
        {tab === 'triage' && <p>M1.3 将在此接入 DownloadMandateArtifact 高亮 Diff 审阅与一键审批。</p>}
        {tab === 'runners' && <p>M1.3 将在此接入 ListRunners 在线节点与 OCO 预算水位面板。</p>}
      </main>
    </div>
  );
}
