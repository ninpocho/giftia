import { useCallback, useEffect, useState } from 'react';

type Tab = 'tasks' | 'triage' | 'runners';

interface ArtifactRefJson {
  artifactId: string;
  kind: string;
  uri: string;
  title?: string;
  mimeType?: string;
  sizeBytes?: string;
  fingerprint?: { algorithm: string; value: string };
}

interface MandateRecordJson {
  mandate: {
    mandateId: string;
    requiredCapabilities?: string[];
    codeTask?: { repoUrl: string; baseRef: string; goalSummary: string; maxRounds?: number };
    codePublish?: { repoUrl: string; targetBranch: string; patchSpoolId: string; prTitle: string };
  };
  status: string;
  activeNodeId?: string;
  summary?: string;
  outputArtifacts?: ArtifactRefJson[];
  updatedAt?: string;
}

interface MandateEventJson {
  seq: string;
  kind: string;
  message: string;
  emittedAt?: string;
}

interface TriageItemJson {
  triageId: string;
  mandateId?: string;
  kind: string;
  status: string;
  title: string;
  summary: string;
  artifacts?: ArtifactRefJson[];
  createdAt?: string;
}

interface RunnerJson {
  nodeId: string;
  bootId: string;
  profile: string;
  capabilities?: string[];
  maxConcurrency: number;
  availableSlots: number;
  version: string;
  online: boolean;
  lastHeartbeatAt?: string;
}

interface BudgetSnapshotJson {
  windowDateUtc: string;
  dailyCostCapUsd: number;
  dailyCostSpentUsd: number;
  dailyTaskCap?: number;
  dailyTasksStarted: number;
  dailyWallCapSeconds?: string;
  dailyWallSpentSeconds?: string;
  circuitBreakerTripped?: boolean;
  quotaSnapshots?: Array<{
    provider: string;
    unit: string;
    consumed: number;
    remainingPercent?: number;
    windowLabel?: string;
  }>;
}

function extractSpoolId(uri: string): string | null {
  return uri.startsWith('spool://blob/') ? uri.slice('spool://blob/'.length) : null;
}

function UnifiedDiffView({ diff }: { diff: string }) {
  return (
    <pre className="max-h-96 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-5">
      {diff.split('\n').map((line, i) => {
        let cls = 'text-zinc-300';
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
          cls = 'font-semibold text-zinc-100';
        } else if (line.startsWith('@@')) {
          cls = 'text-sky-400';
        } else if (line.startsWith('+')) {
          cls = 'bg-emerald-950/60 text-emerald-300';
        } else if (line.startsWith('-')) {
          cls = 'bg-rose-950/60 text-rose-300';
        }
        return (
          <div key={i} className={`px-1 ${cls}`}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
}

export function App() {
  const [tab, setTab] = useState<Tab>('tasks');
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [loginToken, setLoginToken] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [health, setHealth] = useState('checking...');
  const [banner, setBanner] = useState<string | null>(null);

  // Tasks & SSE state
  const [mandates, setMandates] = useState<MandateRecordJson[]>([]);
  const [selectedMandateId, setSelectedMandateId] = useState<string | null>(null);
  const [liveEvents, setLiveEvents] = useState<MandateEventJson[]>([]);
  const [repoUrl, setRepoUrl] = useState('git@github.com:ninpocho/demo.git');
  const [baseRef, setBaseRef] = useState('master');
  const [goalSummary, setGoalSummary] = useState('');
  const [coderProfile, setCoderProfile] = useState('agy:helium');
  const [reviewerProfile, setReviewerProfile] = useState('agy:neon');
  const [maxRounds, setMaxRounds] = useState(3);
  const [verifyCmd, setVerifyCmd] = useState('cargo test');
  const [submitting, setSubmitting] = useState(false);

  // Triage & Diff state
  const [triageItems, setTriageItems] = useState<TriageItemJson[]>([]);
  const [totalPending, setTotalPending] = useState(0);
  const [selectedTriage, setSelectedTriage] = useState<TriageItemJson | null>(null);
  const [artifactText, setArtifactText] = useState<string | null>(null);
  const [artifactLoading, setArtifactLoading] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');

  // Runners & OCO Budget state
  const [runners, setRunners] = useState<RunnerJson[]>([]);
  const [budget, setBudget] = useState<BudgetSnapshotJson | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const auth = await fetch('/api/auth/status').then((x) => x.json());
      setAuthChecked(true);
      if (!auth.authenticated) {
        setAuthenticated(false);
        return;
      }
      setAuthenticated(true);

      const [h, m, t, r, b] = await Promise.all([
        fetch('/healthz').then((x) => x.json()),
        fetch('/api/mandates').then((x) => x.json()),
        fetch('/api/triage').then((x) => x.json()),
        fetch('/api/runners').then((x) => x.json()),
        fetch('/api/budget').then((x) => x.json()),
      ]);
      setHealth(`online (${h.ordoBaseUrl})`);
      setMandates(m.records ?? []);
      setTriageItems(t.items ?? []);
      setTotalPending(Number(t.totalPending ?? 0));
      setRunners(r.runners ?? []);
      setBudget(b.focusState?.budget ?? null);
    } catch (e) {
      setHealth(`offline (${String(e)})`);
    }
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: loginToken }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setLoginError(data.error || `HTTP ${res.status}`);
      return;
    }
    setLoginToken('');
    await refreshAll();
  };

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setAuthenticated(false);
  };

  useEffect(() => {
    void refreshAll();
    const timer = setInterval(() => void refreshAll(), 8000);
    return () => clearInterval(timer);
  }, [refreshAll]);

  // Live SSE subscription when a mandate is selected
  useEffect(() => {
    if (!selectedMandateId) return;
    setLiveEvents([]);
    const es = new EventSource(`/api/mandates/${selectedMandateId}/events?after_seq=0`);
    es.addEventListener('mandate_event', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as MandateEventJson;
        setLiveEvents((prev) =>
          prev.some((x) => x.seq === parsed.seq) ? prev : [...prev, parsed],
        );
      } catch {
        // ignore malformed event
      }
    });
    return () => es.close();
  }, [selectedMandateId]);

  const handleSubmitTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalSummary.trim()) return;
    setSubmitting(true);
    setBanner(null);
    try {
      const res = await fetch('/api/mandates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl,
          baseRef,
          goalSummary,
          coderProfile,
          reviewerProfile,
          maxRounds,
          verificationCommands: verifyCmd.trim() ? [verifyCmd.trim()] : [],
          allowPrCreation: false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const newId = data.record?.mandate?.mandateId as string | undefined;
      setGoalSummary('');
      if (newId) setSelectedMandateId(newId);
      setBanner(`任务已提交：${newId ?? 'ok'}`);
      await refreshAll();
    } catch (err) {
      setBanner(`提交失败：${String(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenTriage = async (item: TriageItemJson) => {
    setSelectedTriage(item);
    setArtifactText(null);
    const patchArt =
      item.artifacts?.find((a) => a.kind === 'ARTIFACT_KIND_GIT_PATCH') ?? item.artifacts?.[0];
    const spoolId = patchArt ? extractSpoolId(patchArt.uri) : null;
    if (!spoolId) return;

    setArtifactLoading(true);
    try {
      const res = await fetch(`/api/artifacts/${spoolId}`);
      const data = await res.json();
      setArtifactText(data.content ?? '');
    } catch (err) {
      setArtifactText(`无法加载 Spool 产物：${String(err)}`);
    } finally {
      setArtifactLoading(false);
    }
  };

  const handleApprove = async (triageId: string, action: string) => {
    setBanner(null);
    try {
      const res = await fetch(`/api/triage/${triageId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note: approvalNote }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const spawned = (data.result?.spawnedMandateIds as string[] | undefined) ?? [];
      setApprovalNote('');
      setBanner(
        spawned.length > 0
          ? `审批完成 (${action})，已自动派生 CodePublish 任务：${spawned.join(', ')}`
          : `审批完成 (${action})`,
      );
      await refreshAll();
    } catch (err) {
      setBanner(`审批失败：${String(err)}`);
    }
  };

  const handleCancelMandate = async (id: string) => {
    await fetch(`/api/mandates/${id}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Owner cancelled from giftia UI' }),
    });
    await refreshAll();
  };

  const hasOnlinePublishNode = runners.some(
    (r) => r.online && (r.capabilities ?? []).includes('git.publish'),
  );

  if (authChecked && !authenticated) {
    return (
      <div className="mx-auto mt-24 max-w-md px-6">
        <form
          onSubmit={handleLogin}
          className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/80 p-6"
        >
          <h1 className="text-xl font-semibold">giftia 控制面登录</h1>
          <p className="text-xs text-zinc-400">
            请输入管理员口令（<code>GIFTIA_ADMIN_TOKEN</code>）以建立 HttpOnly Session。
          </p>
          <input
            type="password"
            value={loginToken}
            onChange={(e) => setLoginToken(e.target.value)}
            placeholder="GIFTIA_ADMIN_TOKEN"
            className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
          />
          {loginError && <p className="text-xs text-rose-400">{loginError}</p>}
          <button
            type="submit"
            className="w-full rounded-lg bg-zinc-100 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-white"
          >
            登录
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-6 flex items-center justify-between border-b border-zinc-800 pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">giftia</h1>
          <p className="text-sm text-zinc-400">
            ninpocho 分布式多角色 Agent 任务台、实时观测与 Diff 审批中心
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="rounded-md border border-zinc-700 px-3 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            刷新
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="rounded-md border border-zinc-700 px-3 py-1 text-xs text-zinc-400 hover:bg-zinc-800"
          >
            退出
          </button>
          <span className="rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 text-xs text-zinc-300">
            {health}
          </span>
        </div>
      </header>

      {banner && (
        <div className="mb-4 rounded-lg border border-sky-800 bg-sky-950/50 px-4 py-2 text-sm text-sky-200">
          {banner}
        </div>
      )}

      <nav className="mb-6 flex gap-2">
        {(
          [
            ['tasks', `任务与实时观测 (${mandates.length})`],
            ['triage', `Diff 审批收件箱 (${totalPending} 待审)`],
            ['runners', `执行节点 (${runners.filter((r) => r.online).length} 在线) & OCO 预算`],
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

      {tab === 'tasks' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <form
            onSubmit={handleSubmitTask}
            className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-medium">下发多角色代码任务（CodeTask）</h2>
              <div className="flex gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setCoderProfile('agy:helium');
                    setReviewerProfile('agy:neon');
                  }}
                  className="rounded border border-zinc-700 px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
                >
                  agy 双模型
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCoderProfile('dsh:default');
                    setReviewerProfile('agy:neon');
                  }}
                  className="rounded border border-zinc-700 px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
                >
                  dsh + agy
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <label className="col-span-2 block text-xs text-zinc-400">
                仓库地址
                <input
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100"
                />
              </label>
              <label className="block text-xs text-zinc-400">
                基线分支
                <input
                  value={baseRef}
                  onChange={(e) => setBaseRef(e.target.value)}
                  className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100"
                />
              </label>
            </div>

            <label className="block text-xs text-zinc-400">
              任务目标（Goal Summary）
              <textarea
                rows={3}
                value={goalSummary}
                onChange={(e) => setGoalSummary(e.target.value)}
                placeholder="例如：为 parser 补充边界单测并修复空输入 panic..."
                className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
              />
            </label>

            <div className="grid grid-cols-3 gap-3">
              <label className="block text-xs text-zinc-400">
                Coder Profile
                <input
                  value={coderProfile}
                  onChange={(e) => setCoderProfile(e.target.value)}
                  className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100"
                />
              </label>
              <label className="block text-xs text-zinc-400">
                Reviewer Profile
                <input
                  value={reviewerProfile}
                  onChange={(e) => setReviewerProfile(e.target.value)}
                  className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100"
                />
              </label>
              <label className="block text-xs text-zinc-400">
                最大轮次
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={maxRounds}
                  onChange={(e) => setMaxRounds(Number(e.target.value))}
                  className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100"
                />
              </label>
            </div>

            <label className="block text-xs text-zinc-400">
              沙箱断网验证命令（可选）
              <input
                value={verifyCmd}
                onChange={(e) => setVerifyCmd(e.target.value)}
                className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100"
              />
            </label>

            <button
              type="submit"
              disabled={submitting || !goalSummary.trim()}
              className="w-full rounded-lg bg-zinc-100 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
            >
              {submitting ? '提交中...' : '下发任务到 ordo'}
            </button>
          </form>

          <div className="space-y-4">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <h2 className="mb-3 text-base font-medium">最近任务列表</h2>
              <div className="max-h-60 space-y-2 overflow-auto">
                {mandates.length === 0 && (
                  <p className="text-xs text-zinc-500">暂无任务，请从左侧下发一个 CodeTask。</p>
                )}
                {mandates.map((rec) => {
                  const id = rec.mandate.mandateId;
                  const title =
                    rec.mandate.codeTask?.goalSummary ??
                    rec.mandate.codePublish?.prTitle ??
                    id;
                  return (
                    <div
                      key={id}
                      onClick={() => setSelectedMandateId(id)}
                      className={`cursor-pointer rounded-lg border p-3 text-xs transition ${
                        selectedMandateId === id
                          ? 'border-sky-500 bg-zinc-800/80'
                          : 'border-zinc-800 bg-zinc-950/60 hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-zinc-100">{title}</span>
                        <span className="shrink-0 rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                          {rec.status.replace('MANDATE_STATUS_', '')}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
                        <span>{id.slice(0, 8)} · {rec.activeNodeId ?? 'unassigned'}</span>
                        {(rec.status === 'MANDATE_STATUS_PENDING' ||
                          rec.status === 'MANDATE_STATUS_LEASED') && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void handleCancelMandate(id);
                            }}
                            className="text-rose-400 hover:underline"
                          >
                            取消
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <h2 className="mb-2 text-base font-medium">
                实时协作事件流（SSE）
                {selectedMandateId && (
                  <span className="ml-2 font-mono text-xs text-zinc-400">
                    {selectedMandateId.slice(0, 8)}
                  </span>
                )}
              </h2>
              <div className="max-h-52 space-y-1.5 overflow-auto font-mono text-xs">
                {!selectedMandateId && (
                  <p className="text-zinc-500">点击上方任意任务以实时订阅 WatchMandateEvents。</p>
                )}
                {selectedMandateId && liveEvents.length === 0 && (
                  <p className="text-zinc-500">等待 Runner 上报进度事件...</p>
                )}
                {liveEvents.map((ev) => (
                  <div key={ev.seq} className="rounded bg-zinc-950 px-2.5 py-1.5 text-zinc-200">
                    <span className="mr-2 text-sky-400">#{ev.seq}</span>
                    {ev.message}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'triage' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <h2 className="mb-2 text-sm font-medium text-zinc-300">待审批条目</h2>
            {triageItems.length === 0 && (
              <p className="text-xs text-zinc-500">暂无审批项。</p>
            )}
            {triageItems.map((item) => (
              <button
                key={item.triageId}
                type="button"
                onClick={() => void handleOpenTriage(item)}
                className={`block w-full rounded-lg border p-3 text-left text-xs transition ${
                  selectedTriage?.triageId === item.triageId
                    ? 'border-sky-500 bg-zinc-800'
                    : 'border-zinc-800 bg-zinc-950/60 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-zinc-100">{item.title}</span>
                  <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px]">
                    {item.status.replace('TRIAGE_STATUS_', '')}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-zinc-400">{item.summary}</p>
              </button>
            ))}
          </div>

          <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 lg:col-span-2">
            {!selectedTriage ? (
              <p className="text-sm text-zinc-500">从左侧选择一条审批项以拉取 Spool 完整 Diff。</p>
            ) : (
              <>
                <div>
                  <h2 className="text-base font-semibold">{selectedTriage.title}</h2>
                  <p className="mt-1 text-sm text-zinc-300">{selectedTriage.summary}</p>
                </div>

                {artifactLoading && <p className="text-xs text-zinc-400">正在从 ordo Spool 拉取 Diff...</p>}
                {artifactText !== null && <UnifiedDiffView diff={artifactText} />}

                <div className="space-y-3 border-t border-zinc-800 pt-4">
                  {!hasOnlinePublishNode && (
                    <div className="rounded-md border border-amber-800/80 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
                      提示：当前无在线的 <code>git.publish</code> 节点；批准后 <code>CodePublish</code> 任务会排队等待具备写权限的节点上线认领。
                    </div>
                  )}
                  <input
                    value={approvalNote}
                    onChange={(e) => setApprovalNote(e.target.value)}
                    placeholder="可选审批备注（会附带进提交说明）"
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleApprove(selectedTriage.triageId, 'APPROVE_COMMIT')}
                      className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400"
                    >
                      批准并推送 agent 分支
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleApprove(selectedTriage.triageId, 'ARCHIVE')}
                      className="rounded-lg border border-zinc-700 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-800"
                    >
                      归档
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleApprove(selectedTriage.triageId, 'REJECT')}
                      className="rounded-lg border border-rose-800 bg-rose-950/60 px-4 py-2 text-sm text-rose-200 hover:bg-rose-900/60"
                    >
                      拒绝
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'runners' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
            <h2 className="mb-3 text-base font-medium">已注册执行节点（orgy）</h2>
            <div className="space-y-2.5">
              {runners.length === 0 && <p className="text-xs text-zinc-500">暂无在线节点。</p>}
              {runners.map((r) => (
                <div key={r.nodeId} className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-zinc-100">{r.nodeId}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] ${
                        r.online ? 'bg-emerald-950 text-emerald-300' : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {r.online ? 'ONLINE' : 'OFFLINE'}
                    </span>
                  </div>
                  <div className="mt-1 text-zinc-400">
                    槽位: {r.availableSlots}/{r.maxConcurrency} · 版本: {r.version}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(r.capabilities ?? []).map((cap) => (
                      <span
                        key={cap}
                        className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-sky-300"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
            <h2 className="mb-3 text-base font-medium">
              OCO 多维度预算水位 {budget ? `(${budget.windowDateUtc})` : ''}
            </h2>
            {!budget ? (
              <p className="text-xs text-zinc-500">暂无预算快照。</p>
            ) : (
              <div className="space-y-3 text-sm">
                <div className="flex justify-between rounded-lg bg-zinc-950 px-3 py-2">
                  <span className="text-zinc-400">今日任务数</span>
                  <span className="font-mono">
                    {budget.dailyTasksStarted} / {budget.dailyTaskCap ?? '∞'}
                  </span>
                </div>
                <div className="flex justify-between rounded-lg bg-zinc-950 px-3 py-2">
                  <span className="text-zinc-400">今日墙钟时长</span>
                  <span className="font-mono">
                    {budget.dailyWallSpentSeconds ?? '0'}s / {budget.dailyWallCapSeconds ?? '∞'}s
                  </span>
                </div>
                <div className="flex justify-between rounded-lg bg-zinc-950 px-3 py-2">
                  <span className="text-zinc-400">估算 USD 消耗</span>
                  <span className="font-mono">
                    ${budget.dailyCostSpentUsd.toFixed(4)} / ${budget.dailyCostCapUsd.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between rounded-lg bg-zinc-950 px-3 py-2">
                  <span className="text-zinc-400">熔断状态</span>
                  <span
                    className={
                      budget.circuitBreakerTripped ? 'font-semibold text-rose-400' : 'text-emerald-400'
                    }
                  >
                    {budget.circuitBreakerTripped ? 'TRIPPED' : 'NORMAL'}
                  </span>
                </div>

                {(budget.quotaSnapshots ?? []).length > 0 && (
                  <div className="space-y-1.5 pt-2">
                    <h3 className="text-xs font-medium text-zinc-400">订阅套餐额度快照</h3>
                    {budget.quotaSnapshots!.map((q) => (
                      <div key={q.provider} className="flex justify-between rounded bg-zinc-950 px-3 py-1.5 text-xs">
                        <span className="font-mono text-zinc-200">{q.provider}</span>
                        <span className="font-mono text-sky-300">
                          {q.remainingPercent !== undefined
                            ? `剩余 ${q.remainingPercent.toFixed(1)}%`
                            : `已用 ${q.consumed} ${q.unit}`}
                          {q.windowLabel ? ` (${q.windowLabel})` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
