import React, { useState } from 'react';
import {
  Lock, Sparkles, Layers, Cpu, Zap, Play, Copy, Check, ArrowRight,
  AlertTriangle, Bug, Wand2, Gauge, GitBranch, BookOpen, RefreshCw, ShieldCheck
} from 'lucide-react';
import { api } from '../api.js';

export function LockedFeatureCard({
  title,
  badge = 'PRO',
  description,
  highlights = [],
  onUpgrade
}) {
  return (
    <div className="pro-lock-card">
      <div className="pro-lock-header">
        <div className="pro-lock-title-row">
          <span className="pro-lock-icon-wrap"><Lock size={16} /></span>
          <h4>{title}</h4>
        </div>
        <span className={`pro-lock-badge ${badge === 'PRO MAX' ? 'is-max' : ''}`}>
          {badge} <Lock size={11} />
        </span>
      </div>
      <p className="pro-lock-desc">{description}</p>
      {highlights.length > 0 && (
        <ul className="pro-lock-list">
          {highlights.map((item, idx) => (
            <li key={idx}><Check size={13} /> <span>{item}</span></li>
          ))}
        </ul>
      )}
      <div className="pro-lock-actions">
        <button
          type="button"
          className="pro-unlock-btn"
          onClick={onUpgrade || (() => { window.location.hash = 'subscription'; })}
        >
          <Sparkles size={14} />
          <span>Unlock {badge === 'PRO MAX' ? 'Pro Max' : 'Pro'}</span>
          <ArrowRight size={14} />
        </button>
      </div>
    </div>
  );
}

export function AlgorithmIntelligenceView({
  hasExecuted,
  languageLabel,
  algo,
  isPro,
  onUpgrade
}) {
  if (!hasExecuted) {
    return (
      <div className="tab-pane algorithm-pane">
        <div className="tab-pane-empty">
          <div className="empty-icon"><BookOpen size={22} /></div>
          <h4>Algorithm Intelligence Idle</h4>
          <p>Click <strong>Run</strong> or <strong>Trace</strong> to classify algorithmic patterns, invariants, and step-by-step animation.</p>
        </div>
      </div>
    );
  }

  const arr = Array.isArray(algo?.arrayValues) ? algo.arrayValues : null;
  const numericVals = arr ? arr.map(v => (typeof v === 'number' ? v : Number(v))).filter(n => Number.isFinite(n)) : [];
  const maxVal = numericVals.length ? Math.max(...numericVals, 1) : 1;

  return (
    <div className="tab-pane algorithm-pane">
      <div className="algorithm-card">
        <div className="algo-header">
          <BookOpen size={20} className="text-lime" />
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h3>{algo.name}</h3>
              <span className="algo-category-pill">{algo.category}</span>
              {!algo.detected && <span className="algo-generic-pill">Generic Execution</span>}
            </div>
            <p>{languageLabel} Pattern Intelligence & Runtime Synchronization</p>
          </div>
        </div>

        <p className="algo-body">{algo.summary}</p>

        {/* Free plan: Basic Algorithm Overview + complexity summary */}
        <div className="algo-properties">
          <div><strong>Best Case:</strong> {algo.complexity?.best || 'N/A'}</div>
          <div><strong>Average Case:</strong> {algo.complexity?.average || 'N/A'}</div>
          <div><strong>Worst Case:</strong> {algo.complexity?.worst || 'N/A'}</div>
          <div><strong>Space:</strong> {algo.complexity?.space || 'N/A'}</div>
          <div><strong>Stability:</strong> {algo.stability || 'N/A'}</div>
          <div><strong>In-Place:</strong> {algo.inPlace ? 'Yes' : 'Auxiliary Memory'}</div>
        </div>

        {Array.isArray(algo.invariants) && algo.invariants.length > 0 && (
          <div className="algo-invariants-box">
            <div className="algo-section-label">Key Invariants</div>
            <ul>
              {algo.invariants.map((inv, idx) => <li key={idx}>{inv}</li>)}
            </ul>
          </div>
        )}

        {/* Pro/Pro Max: Synchronized Step Animation, Counters & Pointer State */}
        {!isPro ? (
          <div style={{ marginTop: 14 }}>
            <LockedFeatureCard
              title="ADVANCED ALGORITHM VISUALIZER"
              badge="PRO"
              description="Unlock step-synchronized sorting bars, swap/comparison animations, sorted-region highlights, and live comparison/swap counters."
              highlights={[
                'Synchronized array blocks & swap highlights',
                'Live comparison, swap & recursion depth telemetry',
                'Index pointers (i, j, low, mid, high, pivot)'
              ]}
              onUpgrade={onUpgrade}
            />
          </div>
        ) : (
          <div className="algo-pro-visualizer">
            <div className="algo-stats-strip">
              <div className="algo-stat-box">
                <span>Step</span>
                <strong>{algo.metrics?.stepNumber || 0} / {algo.metrics?.totalSteps || 0}</strong>
              </div>
              <div className="algo-stat-box">
                <span>Comparisons</span>
                <strong>{algo.metrics?.comparisons ?? 0}</strong>
              </div>
              <div className="algo-stat-box">
                <span>Swaps / Writes</span>
                <strong>{algo.metrics?.swaps ?? 0}</strong>
              </div>
              <div className="algo-stat-box">
                <span>Stack Depth</span>
                <strong>{algo.metrics?.currentDepth ?? 1} (max {algo.metrics?.maxDepth ?? 1})</strong>
              </div>
            </div>

            {arr && (
              <div className="algo-bars-stage">
                <div className="algo-stage-caption">
                  <span>Synchronized Array State</span>
                  <div className="algo-legend">
                    <span className="legend-dot comparing" /> Compare
                    <span className="legend-dot swapped" /> Swap
                    <span className="legend-dot sorted" /> Sorted
                  </div>
                </div>
                <div className="algo-bars-grid">
                  {arr.map((val, idx) => {
                    const isComparing = algo.comparingIndices?.includes(idx);
                    const isSwapped = algo.swappedIndices?.includes(idx);
                    const isSortedRight = algo.sortedFromRight > 0 && idx >= arr.length - algo.sortedFromRight;
                    const numeric = typeof val === 'number' ? val : Number(val);
                    const barHeight = Number.isFinite(numeric)
                      ? Math.max(18, Math.round((Math.abs(numeric) / Math.max(1, maxVal)) * 90))
                      : 44;
                    const activePointers = (algo.pointers || []).filter(p => p.index === idx);

                    return (
                      <div key={idx} className="algo-bar-col">
                        <div className="algo-bar-pointers">
                          {activePointers.map(p => (
                            <span key={p.name} className="algo-pointer-tag">{p.name}</span>
                          ))}
                        </div>
                        <div
                          className={`algo-bar-block ${isSwapped ? 'is-swapped' : isComparing ? 'is-comparing' : isSortedRight ? 'is-sorted' : ''}`}
                          style={{ height: `${barHeight}px` }}
                          title={`[${idx}] = ${val}`}
                        >
                          <span>{typeof val === 'object' ? JSON.stringify(val) : String(val)}</span>
                        </div>
                        <span className="algo-bar-idx">[{idx}]</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="algo-step-narration">
              <Sparkles size={14} />
              <span>{algo.stepExplanation}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function CallStackVisualizerView({
  hasExecuted,
  executionStage,
  isPro,
  frames = [],
  rawFrames = [],
  languageLabel,
  fileName,
  activeLine,
  stackAccuracy,
  onUpgrade
}) {
  const [selectedIdx, setSelectedIdx] = useState(0);

  if (!isPro) {
    return (
      <div className="tab-pane stack-pane">
        <LockedFeatureCard
          title="CALL STACK VISUALIZER"
          badge="PRO"
          description="Inspect active and caller execution frames, function arguments, local variables, recursion depth, and return values synchronized with every trace step."
          highlights={[
            'Live recursive & nested stack frame stack',
            'Interactive frame selection with local variables & args',
            'Synchronized line numbers & return value tracking'
          ]}
          onUpgrade={onUpgrade}
        />
      </div>
    );
  }

  const displayFrames = frames.length > 0
    ? [...frames].reverse()
    : [...rawFrames].reverse().map((label, idx) => ({
        name: String(label || 'main()'),
        args: {},
        locals: {},
        line: idx === 0 ? activeLine : null,
        status: idx === 0 ? 'active' : 'waiting'
      }));

  const safeIdx = Math.min(selectedIdx, Math.max(0, displayFrames.length - 1));
  const inspectedFrame = displayFrames[safeIdx] || null;
  const isApprox = stackAccuracy === 'approximate' || (!stackAccuracy && languageLabel === 'C++17');

  return (
    <div className="tab-pane stack-pane">
      <div className="pane-header">
        <div>
          <h3>Call Stack Frames</h3>
          <span className="scope-tag" style={{ marginLeft: 0, marginTop: 4, display: 'inline-block' }}>
            {isApprox ? 'Instrumented Wrapper Frames' : 'Runtime Stack Instrumentation'}
          </span>
        </div>
        <span className="scope-tag">
          {hasExecuted ? `${displayFrames.length} frame${displayFrames.length === 1 ? '' : 's'}` : (executionStage === 'compile_failed' ? 'Compilation Failed' : 'Idle')}
        </span>
      </div>

      {executionStage === 'compile_failed' ? (
        <div className="tab-pane-empty compile-error-empty">
          <div className="empty-icon error-icon"><AlertTriangle size={22} /></div>
          <h4>Call Stack Idle</h4>
          <p>Program failed to compile. No execution stack frames were allocated.</p>
        </div>
      ) : !hasExecuted || displayFrames.length === 0 ? (
        <div className="tab-pane-empty">
          <div className="empty-icon"><Layers size={22} /></div>
          <h4>Call Stack Empty</h4>
          <p>Click <strong>Trace</strong> to capture function calls, parameters, and stack-frame lifecycles.</p>
        </div>
      ) : (
        <div className="stack-pro-grid">
          <div className="stack-frames-list">
            {displayFrames.map((fr, idx) => {
              const isActive = idx === 0;
              const isSelected = idx === safeIdx;
              const argSummary = Object.entries(fr.args || {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
              const titleText = fr.name.includes('(') ? fr.name : `${fr.name}(${argSummary})`;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  className={`stack-frame-card stack-frame-btn ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}`}
                >
                  <div className="frame-icon"><Layers size={16} /></div>
                  <div className="frame-info">
                    <strong>{titleText}</strong>
                    <span>{fileName}: Line {fr.line || (isActive && activeLine) || '—'}</span>
                    {fr.returnValue !== undefined && (
                      <span className="frame-return-badge">return → {JSON.stringify(fr.returnValue)}</span>
                    )}
                  </div>
                  <span className="frame-active-pill">
                    {fr.status === 'returning' ? 'RETURN' : isActive ? 'ACTIVE' : 'CALLER'}
                  </span>
                </button>
              );
            })}
          </div>

          {inspectedFrame && (
            <div className="stack-frame-detail-card">
              <div className="frame-detail-head">
                <strong>Frame Inspector: {inspectedFrame.name}</strong>
                <span>Line {inspectedFrame.line || activeLine || '—'}</span>
              </div>
              <div className="frame-detail-section">
                <span className="algo-section-label">Arguments</span>
                {Object.keys(inspectedFrame.args || {}).length === 0 ? (
                  <p className="frame-empty-note">No arguments captured</p>
                ) : (
                  <div className="frame-kv-list">
                    {Object.entries(inspectedFrame.args).map(([k, v]) => (
                      <div key={k} className="frame-kv-row"><code>{k}</code><span>{JSON.stringify(v)}</span></div>
                    ))}
                  </div>
                )}
              </div>
              <div className="frame-detail-section">
                <span className="algo-section-label">Local Variables</span>
                {Object.keys(inspectedFrame.locals || {}).length === 0 ? (
                  <p className="frame-empty-note">No locals captured in this frame</p>
                ) : (
                  <div className="frame-kv-list">
                    {Object.entries(inspectedFrame.locals).map(([k, v]) => (
                      <div key={k} className="frame-kv-row"><code>{k}</code><span>{typeof v === 'string' ? v : JSON.stringify(v)}</span></div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function MemoryVisualizerView({
  hasExecuted,
  executionStage,
  isPro,
  language,
  languageLabel,
  frames = [],
  variables = {},
  dataStructures = {},
  memory = null,
  onUpgrade
}) {
  if (!isPro) {
    return (
      <div className="tab-pane memory-pane">
        <LockedFeatureCard
          title="MEMORY ALLOCATION VISUALIZER"
          badge="PRO"
          description="Explore stack frames, heap objects, object references, pointer links, and allocation events as your program executes."
          highlights={[
            'Stack vs Heap layout synchronized with each step',
            'Reference mapping across Arrays, Objects, Trees & Graphs',
            'Language-accurate models (JS/Python logical refs, JVM identity, C++ pointers)'
          ]}
          onUpgrade={onUpgrade}
        />
      </div>
    );
  }

  const modelLabels = {
    javascript: 'JS Managed Heap (Logical Reference IDs)',
    python: 'Python CPython Objects (id() & tracemalloc)',
    java: 'JVM Heap (System.identityHashCode Logical Refs)',
    cpp: 'C++17 Stack & Heap (Runtime uintptr_t Addresses)'
  };

  // Derive heap entries strictly from runtime memory payload or genuine captured data structures
  const runtimeHeap = Array.isArray(memory?.heapObjects) && memory.heapObjects.length > 0
    ? memory.heapObjects
    : Object.values(dataStructures || {}).map((ds, idx) => ({
        id: memory?.model ? `${ds.id}` : `Ref#${idx + 1}`,
        label: ds.id,
        type: ds.type,
        size: Array.isArray(ds.snapshot) ? ds.snapshot.length : Object.keys(ds.snapshot || {}).length,
        value: ds.snapshot
      }));

  const activeFrames = frames.length > 0
    ? [...frames].reverse()
    : Object.keys(variables || {}).length > 0
      ? [{ name: 'main', locals: variables, status: 'active' }]
      : [];

  return (
    <div className="tab-pane memory-pane">
      <div className="pane-header">
        <div>
          <h3>Memory Allocation & References</h3>
          <span className="memory-model-note">{modelLabels[language] || `${languageLabel} Logical Memory`}</span>
        </div>
        {memory?.currentBytes !== undefined && (
          <span className="scope-tag">
            {(memory.currentBytes / 1024).toFixed(1)} KB active
            {memory.peakBytes ? ` / ${(memory.peakBytes / 1024).toFixed(1)} KB peak` : ''}
          </span>
        )}
      </div>

      {executionStage === 'compile_failed' ? (
        <div className="tab-pane-empty compile-error-empty">
          <div className="empty-icon error-icon"><AlertTriangle size={22} /></div>
          <h4>No Memory Allocated</h4>
          <p>Compilation failed before runtime initialization. Zero stack or heap allocations occurred.</p>
        </div>
      ) : !hasExecuted ? (
        <div className="tab-pane-empty">
          <div className="empty-icon"><Cpu size={22} /></div>
          <h4>Memory Visualizer Idle</h4>
          <p>Click <strong>Trace</strong> to inspect stack variables, heap allocations, and reference links.</p>
        </div>
      ) : (
        <div className="memory-two-col">
          {/* STACK COLUMN */}
          <div className="memory-region-card">
            <div className="memory-region-header">
              <Layers size={15} />
              <strong>STACK FRAMES</strong>
              <span>{activeFrames.length} active</span>
            </div>
            <div className="memory-blocks-list">
              {activeFrames.map((fr, idx) => (
                <div key={idx} className={`memory-stack-frame ${idx === 0 ? 'is-top' : ''}`}>
                  <div className="mem-frame-title">{fr.name}()</div>
                  {Object.keys(fr.locals || {}).length === 0 ? (
                    <div className="mem-empty-line">No stack locals</div>
                  ) : (
                    Object.entries(fr.locals).map(([k, v]) => (
                      <div key={k} className="mem-var-line">
                        <code>{k}</code>
                        <span className={typeof v === 'string' && v.startsWith('-> Heap') ? 'mem-ptr-ref' : ''}>
                          {typeof v === 'string' ? v : JSON.stringify(v)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* HEAP COLUMN */}
          <div className="memory-region-card">
            <div className="memory-region-header">
              <Cpu size={15} />
              <strong>HEAP / OBJECTS</strong>
              <span>{runtimeHeap.length} tracked</span>
            </div>
            <div className="memory-blocks-list">
              {runtimeHeap.length === 0 ? (
                <div className="mem-empty-line" style={{ padding: 12 }}>
                  Only stack primitives active at this step (no dynamic heap containers allocated).
                </div>
              ) : (
                runtimeHeap.map((obj, idx) => (
                  <div key={obj.id || idx} className={`memory-heap-block ${obj.freed ? 'is-freed' : ''}`}>
                    <div className="mem-heap-head">
                      <code className="mem-addr-pill">{obj.id}</code>
                      <span>{obj.label ? `${obj.label} • ` : ''}{obj.type}</span>
                      {obj.bytes ? <small>{obj.bytes} B</small> : (obj.size !== undefined ? <small>{obj.size} items</small> : null)}
                    </div>
                    <pre className="mem-heap-val">{JSON.stringify(obj.value)}</pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkspaceAiPanel({
  code,
  language,
  hasExecuted,
  executionResult,
  trace,
  entitlements,
  onApplyCode,
  onRunCode,
  onUpgrade,
  onQuotaRefresh,
  notify
}) {
  const [loadingAction, setLoadingAction] = useState(null);
  const [aiResult, setAiResult] = useState(null);
  const [aiError, setAiError] = useState(null);
  const [lockedPrompt, setLockedPrompt] = useState(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [copied, setCopied] = useState(false);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareResult, setCompareResult] = useState(null);
  const [selectedStrategyIdx, setSelectedStrategyIdx] = useState(0);

  const features = entitlements?.features || {};
  const tier = entitlements?.plan || 'free';
  const isPro = tier === 'pro' || tier === 'pro_max';
  const isProMax = tier === 'pro_max';
  const quota = entitlements?.aiQuota?.shared;

  const actions = [
    { id: 'explain', label: 'Explain Code', icon: BookOpen, tier: 'free', unlocked: true },
    { id: 'find_bugs', label: 'Find Bugs', icon: Bug, tier: 'free', unlocked: true },
    { id: 'improve', label: 'Improvements', icon: Wand2, tier: 'free', unlocked: true },
    { id: 'optimize', label: 'Optimize Code', icon: Zap, tier: 'pro', unlocked: Boolean(features.aiCodeOptimization) },
    { id: 'refactor', label: 'AI Refactor', icon: RefreshCw, tier: 'pro', unlocked: Boolean(features.aiRefactoring) },
    { id: 'performance', label: 'Performance', icon: Gauge, tier: 'pro', unlocked: Boolean(features.aiPerformanceAnalysis) },
    { id: 'alternatives', label: 'Alternatives', icon: GitBranch, tier: 'pro', unlocked: Boolean(features.aiAlternativeAlgorithms) },
    { id: 'multi_optimize', label: 'Multi-Strategy', icon: Sparkles, tier: 'pro_max', unlocked: Boolean(features.aiMultipleOptimizationStrategies) }
  ];

  const handleAction = async (act) => {
    setAiError(null);
    setLockedPrompt(null);
    setConfirmApply(false);
    setCompareResult(null);
    setSelectedStrategyIdx(0);

    if (!act.unlocked) {
      setLockedPrompt(act);
      return;
    }

    setLoadingAction(act.id);
    try {
      const executionContext = hasExecuted && executionResult
        ? {
            executed: true,
            stdout: executionResult.stdout || '',
            stderr: executionResult.stderr || '',
            exitCode: executionResult.exitCode,
            compilerDiagnostics: executionResult.compileOutput || null,
            traceSteps: Array.isArray(trace?.steps) ? trace.steps.slice(0, 15) : []
          }
        : { executed: false };

      const data = await api('/ai/workspace/assist', {
        method: 'POST',
        body: {
          action: act.id,
          code,
          language,
          executionContext,
          clientRequestId: `ws-${act.id}-${Date.now()}`
        }
      });

      setAiResult(data);
      if (onQuotaRefresh) onQuotaRefresh();
    } catch (err) {
      const msg = err.message || 'AI request failed.';
      if (/requires an active CodeLens/i.test(msg) || /Upgrade to CodeLens/i.test(msg)) {
        setLockedPrompt(act);
      } else {
        setAiError(msg);
      }
      if (notify) notify(msg, 'error');
    } finally {
      setLoadingAction(null);
    }
  };

  const strategies = aiResult?.structured?.strategies || [];
  const activeProposedCode =
    strategies.length > 0 && strategies[selectedStrategyIdx]?.code
      ? strategies[selectedStrategyIdx].code
      : aiResult?.structured?.optimizedCode;

  const handleBenchmarkCompare = async () => {
    if (!activeProposedCode) return;
    setCompareLoading(true);
    setCompareResult(null);
    try {
      const data = await api('/v1/execution/compare', {
        method: 'POST',
        body: {
          originalCode: code,
          optimizedCode: activeProposedCode,
          language,
          stdin: ''
        }
      });
      setCompareResult(data);
    } catch (err) {
      setAiError(err.message || 'Benchmark comparison failed.');
    } finally {
      setCompareLoading(false);
    }
  };

  return (
    <div className="tab-pane ai-workspace-pane">
      <div className="pane-header">
        <div>
          <h3>Workspace AI Intelligence</h3>
          <span className="scope-tag" style={{ marginLeft: 0, marginTop: 4, display: 'inline-block' }}>
            Azure Foundry ({aiResult?.modelDeployment || 'codelens-chat-model'}) • {tier.toUpperCase()}
          </span>
        </div>
        {quota && (
          <span className="scope-tag">
            AI Quota: Used {quota.used ?? 0} / {quota.limit ?? 2} · {quota.remaining ?? 0} left
          </span>
        )}
      </div>

      <div className="ai-actions-grid">
        {actions.map(act => {
          const Icon = act.icon;
          const busy = loadingAction === act.id;
          return (
            <button
              key={act.id}
              type="button"
              disabled={Boolean(loadingAction)}
              onClick={() => handleAction(act)}
              className={`ai-action-chip ${act.unlocked ? '' : 'is-locked'} ${aiResult?.action === act.id ? 'is-active' : ''}`}
            >
              <Icon size={13} />
              <span>{busy ? 'Analyzing...' : act.label}</span>
              {!act.unlocked && (
                <span className={`chip-tier-tag ${act.tier === 'pro_max' ? 'is-max' : ''}`}>
                  {act.tier === 'pro_max' ? 'MAX' : 'PRO'} <Lock size={10} />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {lockedPrompt && (
        <div style={{ marginTop: 14 }}>
          <LockedFeatureCard
            title={lockedPrompt.tier === 'pro_max' ? 'PRO MAX MULTI-STRATEGY INTELLIGENCE' : `AI ${lockedPrompt.label.toUpperCase()}`}
            badge={lockedPrompt.tier === 'pro_max' ? 'PRO MAX' : 'PRO'}
            description={
              lockedPrompt.tier === 'pro_max'
                ? 'Unlock multiple parallel optimization strategies, alternative paradigm trade-offs, and priority AI processing.'
                : 'Get optimized implementations, complexity reductions, refactoring guidance, and live sandbox performance comparisons.'
            }
            highlights={[
              'Before vs After code diff & manual apply guard',
              'Alternative algorithm recommendations & complexity matrix',
              'Actual sandbox runtime & memory benchmark comparison'
            ]}
            onUpgrade={onUpgrade}
          />
        </div>
      )}

      {aiError && (
        <div className="ai-error-banner">
          <AlertTriangle size={15} />
          <span>{aiError}</span>
        </div>
      )}

      {!aiResult && !lockedPrompt && !aiError && (
        <div className="tab-pane-empty">
          <div className="empty-icon"><Sparkles size={22} /></div>
          <h4>Ready for AI Code Intelligence</h4>
          <p>
            Select a Free action (<strong>Explain Code</strong>, <strong>Find Bugs</strong>, <strong>Improvements</strong>)
            {isPro ? ' or run Pro Optimization, Refactoring, and Sandbox Benchmarking.' : ' — or upgrade to Pro for AI Code Optimization and Benchmarks.'}
          </p>
        </div>
      )}

      {aiResult && (
        <div className="ai-result-stack">
          <div className="ai-summary-card">
            <div className="ai-card-top">
              <strong>{aiResult.label}</strong>
              <span className="scope-tag">
                {aiResult.executed ? 'Grounded in Execution' : 'Static Code Analysis'}
                {aiResult.priorityProcessed ? ' • Priority' : ''}
              </span>
            </div>
            <p className="ai-summary-text">{aiResult.structured?.summary || aiResult.message}</p>
            {aiResult.structured?.analysis && (
              <p className="ai-analysis-detail">{aiResult.structured.analysis}</p>
            )}
          </div>

          {aiResult.structured?.complexity && (
            <div className="algo-properties">
              <div><strong>Current Time:</strong> {aiResult.structured.complexity.currentTime || '—'}</div>
              <div><strong>Current Space:</strong> {aiResult.structured.complexity.currentSpace || '—'}</div>
              <div><strong>Optimized Time:</strong> {aiResult.structured.complexity.optimizedTime || '—'}</div>
              <div><strong>Optimized Space:</strong> {aiResult.structured.complexity.optimizedSpace || '—'}</div>
            </div>
          )}

          {Array.isArray(aiResult.structured?.bottlenecks) && aiResult.structured.bottlenecks.length > 0 && (
            <div className="ai-list-card">
              <div className="algo-section-label">Bottlenecks & Inefficiencies</div>
              <ul>{aiResult.structured.bottlenecks.map((b, i) => <li key={i}>{b}</li>)}</ul>
            </div>
          )}

          {Array.isArray(aiResult.structured?.bugs) && aiResult.structured.bugs.length > 0 && (
            <div className="ai-list-card">
              <div className="algo-section-label">Detected Bugs & Fixes</div>
              <ul>
                {aiResult.structured.bugs.map((b, i) => (
                  <li key={i}>
                    {b.line ? `Line ${b.line}: ` : ''}<strong>{b.issue}</strong> — {b.fix}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {aiResult.structured?.alternativeAlgorithm?.name && (
            <div className="ai-list-card">
              <div className="algo-section-label">Alternative Algorithm: {aiResult.structured.alternativeAlgorithm.name}</div>
              <p style={{ fontSize: 13, margin: '4px 0' }}>{aiResult.structured.alternativeAlgorithm.whyBetter}</p>
              <div className="algo-properties" style={{ marginTop: 8 }}>
                <div><strong>Requirements:</strong> {aiResult.structured.alternativeAlgorithm.requirements}</div>
                <div><strong>Time:</strong> {aiResult.structured.alternativeAlgorithm.timeComparison}</div>
                <div><strong>Space:</strong> {aiResult.structured.alternativeAlgorithm.spaceComparison}</div>
                <div><strong>Keep Original When:</strong> {aiResult.structured.alternativeAlgorithm.keepOriginalWhen}</div>
              </div>
            </div>
          )}

          {strategies.length > 1 && (
            <div className="ai-strategies-tabs">
              {strategies.map((st, idx) => (
                <button
                  key={idx}
                  type="button"
                  className={`ai-strategy-tab ${selectedStrategyIdx === idx ? 'active' : ''}`}
                  onClick={() => { setSelectedStrategyIdx(idx); setCompareResult(null); setConfirmApply(false); }}
                >
                  Strategy {idx + 1}: {st.title} ({st.timeComplexity})
                </button>
              ))}
            </div>
          )}

          {activeProposedCode && isPro && (
            <div className="ai-diff-section">
              <div className="ai-diff-header">
                <strong>Before vs After Comparison</strong>
                <div className="ai-diff-actions">
                  <button
                    type="button"
                    className="ide-btn ide-btn-secondary"
                    onClick={() => {
                      navigator.clipboard?.writeText(activeProposedCode);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    }}
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                  {onRunCode && (
                    <button type="button" className="ide-btn ide-btn-secondary" onClick={onRunCode}>
                      <Play size={13} />
                      <span>Run Original</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="ide-btn ide-btn-secondary"
                    onClick={handleBenchmarkCompare}
                    disabled={compareLoading}
                  >
                    <Gauge size={13} />
                    <span>{compareLoading ? 'Measuring...' : 'Compare Performance'}</span>
                  </button>
                  {!confirmApply ? (
                    <button
                      type="button"
                      className="ide-btn ide-btn-primary"
                      onClick={() => setConfirmApply(true)}
                    >
                      <ShieldCheck size={13} />
                      <span>Apply Optimized Code</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="ide-btn ide-btn-primary"
                      onClick={() => {
                        onApplyCode?.(activeProposedCode);
                        setConfirmApply(false);
                        if (notify) notify('Applied AI optimized code to editor', 'success');
                      }}
                    >
                      <Check size={13} />
                      <span>Confirm Replace Editor</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="ai-diff-grid">
                <div className="ai-code-box">
                  <div className="ai-code-box-head">Original Code</div>
                  <pre>{code}</pre>
                </div>
                <div className="ai-code-box is-proposed">
                  <div className="ai-code-box-head">AI Proposed Code</div>
                  <pre>{activeProposedCode}</pre>
                </div>
              </div>

              {compareResult && (
                <div className="ai-benchmark-card">
                  <div className="algo-section-label">
                    Measured Sandbox Benchmark ({compareResult.runtimeVersion})
                  </div>
                  <div className="algo-properties">
                    <div>
                      <strong>Original Time:</strong>{' '}
                      {compareResult.original?.timeSeconds !== null ? `${compareResult.original.timeSeconds}s` : 'N/A'}
                    </div>
                    <div>
                      <strong>Optimized Time:</strong>{' '}
                      {compareResult.optimized?.timeSeconds !== null ? `${compareResult.optimized.timeSeconds}s` : 'N/A'}
                    </div>
                    <div>
                      <strong>Original Memory:</strong>{' '}
                      {compareResult.original?.memoryKb !== null ? `${compareResult.original.memoryKb} KB` : 'N/A'}
                    </div>
                    <div>
                      <strong>Optimized Memory:</strong>{' '}
                      {compareResult.optimized?.memoryKb !== null ? `${compareResult.optimized.memoryKb} KB` : 'N/A'}
                    </div>
                    <div>
                      <strong>Output Correctness:</strong>{' '}
                      {compareResult.outputsMatch ? 'Identical stdout (Verified)' : 'Output mismatch or error'}
                    </div>
                    <div>
                      <strong>Speedup:</strong>{' '}
                      {compareResult.speedupRatio ? `${compareResult.speedupRatio}x` : 'Insufficient timing delta'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
