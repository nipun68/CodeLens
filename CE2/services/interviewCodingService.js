import { executeWithJudge0 } from './executionService.js';
import { codingLanguages } from './interviewCodingProblems.js';

const fail = (status, message, code) => Object.assign(new Error(message), { status, code, expose: true });

export function validateCodingInput(language, source) {
  if (!codingLanguages.includes(language)) {
    throw fail(400, 'Choose Python, JavaScript, Java, or C++.', 'INVALID_LANGUAGE');
  }
  if (typeof source !== 'string' || !source.trim() || source.length > 30000 || Buffer.byteLength(source, 'utf8') > 30000) {
    throw fail(400, 'Code must contain 1–30,000 characters (max 30 KB).', 'INVALID_SOURCE');
  }
}

export function normalizeStdout(value = '') {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim();
}

function isProviderTimeout(result) {
  return Boolean(result?.status === 'timeout' && result?.statusDescription === 'Provider job timed out');
}

async function runTestBatch({ tests, language, source, signal, timeoutMs = 45000, includeDetails = false }) {
  const deadline = Date.now() + timeoutMs;
  const results = [];
  let compileError = null;
  let diagnostic = null;
  let firstFailureStatus = null;
  let totalTimeMs = 0;

  for (const tc of tests) {
    const remaining = Math.max(1000, deadline - Date.now());
    if (Date.now() >= deadline) {
      throw fail(504, 'Code execution service timed out. Please retry.', 'INTERVIEW_EXECUTION_UNAVAILABLE');
    }

    let exec;
    try {
      exec = await executeWithJudge0({
        source,
        stdin: tc.stdin,
        language,
        mode: 'run',
        signal,
        timeoutMs: Math.min(15000, remaining)
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw fail(err.status === 504 ? 504 : 503, 'Code execution service unavailable. Retry shortly.', 'INTERVIEW_EXECUTION_UNAVAILABLE');
    }

    if (isProviderTimeout(exec)) {
      throw fail(504, 'Code execution service timed out. Please retry.', 'INTERVIEW_EXECUTION_UNAVAILABLE');
    }

    if (exec.time !== null && exec.time !== undefined && Number.isFinite(Number(exec.time))) {
      totalTimeMs += Math.round(Number(exec.time) * 1000);
    }

    if (exec.isCompileFailure) {
      compileError = (exec.compileOutput || exec.stderr || 'Compilation failed.').slice(0, 2000);
      diagnostic = exec.diagnostic || null;
      firstFailureStatus = exec.isPythonSyntax ? 'Syntax Error' : 'Compilation Error';
      break;
    }

    const actual = normalizeStdout(exec.stdout);
    const expected = normalizeStdout(tc.expectedStdout);
    const runtimeFailed = Boolean(exec.timedOut || exec.exitCode !== 0 || exec.errorCategory === 'runtime_exception' || exec.errorCategory === 'limit_exceeded');
    const passed = !runtimeFailed && actual === expected;

    if (!passed && !firstFailureStatus) {
      firstFailureStatus = exec.timedOut
        ? 'Time Limit Exceeded'
        : runtimeFailed
          ? 'Runtime Error'
          : 'Wrong Answer';
      if (!diagnostic && exec.diagnostic) diagnostic = exec.diagnostic;
    }

    results.push({
      id: tc.id,
      ...(includeDetails && {
        label: tc.label || tc.id,
        stdin: tc.stdin,
        expectedStdout: expected,
        actualStdout: actual,
        stderr: exec.stderr ? exec.stderr.slice(0, 1000) : '',
        status: exec.timedOut ? 'Time Limit Exceeded' : runtimeFailed ? 'Runtime Error' : passed ? 'Accepted' : 'Wrong Answer',
        time: exec.time ?? null
      }),
      passed
    });
  }

  const totalCount = tests.length;
  const passedCount = compileError ? 0 : results.filter(r => r.passed).length;
  const executionStatus = compileError
    ? firstFailureStatus
    : passedCount === totalCount
      ? 'Accepted'
      : (firstFailureStatus || 'Wrong Answer');

  return {
    executionStatus,
    passedCount,
    totalCount,
    testScore: totalCount > 0 ? Math.round((100 * passedCount) / totalCount) : 0,
    timeMs: totalTimeMs,
    compileError,
    diagnostic,
    ...(includeDetails && { results })
  };
}

export async function runPublicCodingTests({ problem, language, source, signal }) {
  validateCodingInput(language, source);
  return runTestBatch({
    tests: problem.publicTests,
    language,
    source,
    signal,
    includeDetails: true
  });
}

export async function runPrivateCodingTests({ problem, language, source, signal }) {
  validateCodingInput(language, source);
  const batch = await runTestBatch({
    tests: problem.privateTests,
    language,
    source,
    signal,
    includeDetails: false
  });
  return {
    problemId: problem.id,
    problemVersion: problem.version,
    language,
    executionStatus: batch.executionStatus,
    passedCount: batch.passedCount,
    totalCount: batch.totalCount,
    testScore: batch.testScore,
    timeMs: batch.timeMs,
    compileError: batch.compileError
  };
}
