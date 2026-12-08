import { randomUUID } from 'node:crypto';
import { executeWithJudge0 } from '../services/executionService.js';
import { getAccount } from '../models/index.js';
import { buildEntitlementSummary, requireFeatureEntitlement } from '../services/entitlementService.js';
import { fail } from '../middleware/authMiddleware.js';

const RUNTIME_VERSIONS = Object.freeze({
  python: 'Python 3.13 (Judge0 Sandbox)',
  java: 'OpenJDK 17 (Judge0 Sandbox)',
  cpp: 'GCC 14 (C++17, Judge0 Sandbox)',
  javascript: 'Node.js 22 (Judge0 Sandbox)'
});

function sanitizeTraceForEntitlements(trace, entitlements) {
  if (!trace || !Array.isArray(trace.steps)) return trace;
  const features = entitlements?.features || {};
  const maxSteps = Math.max(50, Number(features.maxTraceSteps || 150));
  const callStackUnlocked = Boolean(features.callStackVisualization);
  const memoryUnlocked = Boolean(features.memoryVisualization);

  const originalStepCount = trace.steps.length;
  const truncatedByPlan = originalStepCount > maxSteps;
  const slicedSteps = trace.steps.slice(0, maxSteps).map(step => {
    const next = { ...step };
    if (!callStackUnlocked) {
      next.callStack = [];
      delete next.stackFrames;
    }
    if (!memoryUnlocked) {
      delete next.memory;
    }
    return next;
  });

  return {
    ...trace,
    steps: slicedSteps,
    totalSteps: slicedSteps.length,
    originalStepCount,
    truncatedByPlan,
    callStackLocked: !callStackUnlocked,
    memoryLocked: !memoryUnlocked
  };
}

export const executeCode = async (req, res) => {
  const source = req.body.source;
  if (typeof source !== 'string' || !source.trim() || source.length > 30000) {
    fail('Source code must contain 1–30,000 characters.');
  }
  const stdin = req.body.stdin ?? '';
  if (typeof stdin !== 'string' || stdin.length > 10000) {
    fail('Standard input must be no larger than 10,000 characters.');
  }
  if (Buffer.byteLength(source, 'utf8') > 30000) {
    fail('Source code must be no larger than 30 KB.');
  }
  if (Buffer.byteLength(stdin, 'utf8') > 10000) {
    fail('Standard input must be no larger than 10 KB.');
  }
  const language = req.body.language;
  if (!['python', 'java', 'javascript', 'cpp'].includes(language)) {
    fail('Choose Python, JavaScript, Java, or C++.');
  }

  const account = req.accountId ? await getAccount(req.accountId) : null;
  const entitlements = account ? await buildEntitlementSummary(account) : null;

  const executionId = req.body.executionId || `exec-${randomUUID()}`;
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let result;
  try {
    result = await executeWithJudge0({
      source,
      stdin,
      language,
      mode: req.body.mode || 'run',
      signal: controller.signal,
      timeoutMs: Number(process.env.EXECUTION_TIMEOUT_MS) || 45000
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    throw error;
  }

  const gatedTrace = entitlements && result.trace
    ? sanitizeTraceForEntitlements(result.trace, entitlements)
    : (result.trace || null);

  const execution = {
    executionId,
    sourceVersion: req.body.sourceVersion || `src-${Date.now()}`,
    language,
    runtimeVersion: RUNTIME_VERSIONS[language] || language,
    mode: req.body.mode || 'run',
    status: result.status,
    statusId: result.statusId,
    executionStage: result.executionStage || (result.isCompileFailure ? 'compile_failed' : (result.exitCode === 0 ? 'completed' : 'runtime_failed')),
    compilationStatus: result.compilationStatus || (result.compileOutput ? 'failed' : (['java', 'cpp'].includes(language) ? 'success' : 'not_applicable')),
    compilationDiagnostics: result.compileOutput || (result.isPythonSyntax ? result.stderr : null),
    executionStarted: result.executionStarted ?? (!result.isCompileFailure && result.statusId !== null && result.statusId !== 5),
    traceStatus: result.traceStatus || (result.hasTrace ? 'complete' : 'unavailable'),
    runtimeDiagnostics: (result.statusId >= 7 && result.statusId <= 12 && !result.isPythonSyntax) ? (result.stderr || result.status) : null,
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    time: result.time,
    duration: result.duration || (result.time ? `${result.time}s` : null),
    memory: result.memory,
    timedOut: Boolean(result.timedOut || result.status === 'timeout' || result.statusId === 5),
    errorCategory: result.errorCategory || (result.statusId === 6 ? 'compilation_error' : (result.statusId >= 7 && result.statusId <= 12 ? 'runtime_exception' : (result.timedOut ? 'timeout' : null))),
    diagnostic: result.diagnostic || null
  };

  res.set('Cache-Control', 'no-store').json({
    execution,
    trace: gatedTrace,
    entitlementsApplied: entitlements
      ? {
          plan: entitlements.plan,
          callStackUnlocked: Boolean(entitlements.features?.callStackVisualization),
          memoryUnlocked: Boolean(entitlements.features?.memoryVisualization),
          advancedAlgorithmUnlocked: Boolean(entitlements.features?.advancedAlgorithmVisualization),
          maxTraceSteps: Number(entitlements.features?.maxTraceSteps || 150)
        }
      : null,
    debugger: {
      supported: Boolean(result.hasTrace),
      type: result.hasTrace ? 'Instrumented Runtime Tracing' : 'Standard Runtime Execution',
      reason: result.hasTrace
        ? 'Runtime execution steps and data-structure transitions captured safely.'
        : 'Standard execution completed. Switch to Trace mode or use CodeLens wrappers for step-by-step instrumentation.'
    }
  });
};

export const compareExecutionPerformance = async (req, res) => {
  const account = req.accountId ? await getAccount(req.accountId) : null;
  if (!account) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  try {
    await requireFeatureEntitlement(account, 'aiPerformanceAnalysis', 'pro');
  } catch (err) {
    if (err.code === 'FEATURE_LOCKED') {
      return res.status(403).json({
        error: err.message,
        code: err.code,
        feature: err.feature,
        currentPlan: err.currentPlan,
        subscriptionStatus: err.subscriptionStatus,
        requiredPlan: err.requiredPlan,
        upgradeUrl: err.upgradeUrl || '/#subscription'
      });
    }
    throw err;
  }

  const { originalCode, optimizedCode, language, stdin = '' } = req.body || {};
  if (!['python', 'java', 'javascript', 'cpp'].includes(language)) {
    fail('Choose Python, JavaScript, Java, or C++.');
  }
  if (typeof originalCode !== 'string' || !originalCode.trim() || originalCode.length > 30000) {
    fail('Original code must contain 1–30,000 characters.');
  }
  if (typeof optimizedCode !== 'string' || !optimizedCode.trim() || optimizedCode.length > 30000) {
    fail('Optimized code must contain 1–30,000 characters.');
  }
  if (typeof stdin !== 'string' || stdin.length > 10000) {
    fail('Standard input must be no larger than 10,000 characters.');
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  const timeoutMs = Number(process.env.EXECUTION_TIMEOUT_MS) || 45000;
  const originalResult = await executeWithJudge0({
    source: originalCode,
    stdin,
    language,
    mode: 'run',
    signal: controller.signal,
    timeoutMs
  });
  if (controller.signal.aborted) return;

  const optimizedResult = await executeWithJudge0({
    source: optimizedCode,
    stdin,
    language,
    mode: 'run',
    signal: controller.signal,
    timeoutMs
  });
  if (controller.signal.aborted) return;

  const summarizeRun = (r) => ({
    status: r.status,
    exitCode: r.exitCode,
    timeSeconds: r.time !== null && r.time !== undefined ? Number(r.time) : null,
    memoryKb: r.memory !== null && r.memory !== undefined ? Number(r.memory) : null,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    compileOutput: r.compileOutput || null
  });

  const orig = summarizeRun(originalResult);
  const opt = summarizeRun(optimizedResult);
  const outputsMatch = orig.exitCode === 0 && opt.exitCode === 0 && orig.stdout.trim() === opt.stdout.trim();
  const speedupRatio = orig.timeSeconds && opt.timeSeconds && opt.timeSeconds > 0
    ? Number((orig.timeSeconds / opt.timeSeconds).toFixed(2))
    : null;

  res.set('Cache-Control', 'no-store').json({
    success: true,
    measurementType: 'sandbox_measured',
    runtimeVersion: RUNTIME_VERSIONS[language] || language,
    language,
    original: orig,
    optimized: opt,
    outputsMatch,
    speedupRatio
  });
};
