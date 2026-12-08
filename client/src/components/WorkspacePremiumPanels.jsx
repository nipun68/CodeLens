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
