import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { createApiRouter } from '../server/routes/index.js';
import { extractSession, secret } from '../server/middleware/authMiddleware.js';
import { centralizedErrorHandler } from '../server/middleware/errorMiddleware.js';
import { AccountModel, connectStore, saasModels, saasStore } from '../server/models/index.js';
import { InterviewSession } from '../server/models/interviewModels.js';
import { AIService } from '../server/services/aiService.js';
import {
  codingLanguages,
  getCodingProblemById,
  publicCodingProblem,
  selectCodingProblem,
  validateCodingProblemBank
} from '../server/services/interviewCodingProblems.js';

test('coding problem bank is valid, supports all 4 languages, and hides private tests in public view', () => {
  assert.equal(validateCodingProblemBank(), true);
  assert.deepEqual([...codingLanguages], ['python', 'javascript', 'java', 'cpp']);
  const problem = selectCodingProblem({ topics: ['algorithms'], difficulty: 'easy', experienceLevel: 'beginner' });
  assert.equal(problem.id, 'alg-two-sum-v1');
  const pub = publicCodingProblem(problem);
  assert.equal('privateTests' in pub, false);
  assert.equal('publicTests' in pub, false);
  assert.equal(pub.publicTestCount, 2);
  assert.equal(pub.privateTestCount, 3);
  assert.doesNotMatch(JSON.stringify(pub), /priv-1|-3 4 3 90/);
});

test('coding assessments in adaptive interviews: real MongoDB, mocked Judge0 & Foundry', {
  skip: spawnSync('mongod', ['--version']).error?.code === 'ENOENT' && 'mongod not installed'
}, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-coding-'));
  const mongo = spawn('mongod', ['--dbpath', dir, '--bind_ip', '127.0.0.1', '--port', '0', '--nounixsocket', '--replSet', 'codingTest'], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const stopped = once(mongo, 'close');
  const oldUri = process.env.MONGODB_URI;
  const oldJudgeUrl = process.env.JUDGE0_URL;
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    mongo.kill();
    await stopped;
    if (oldUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = oldUri;
    if (oldJudgeUrl === undefined) delete process.env.JUDGE0_URL;
    else process.env.JUDGE0_URL = oldJudgeUrl;
    await rm(dir, { recursive: true, force: true });
  });

  const lines = createInterface({ input: mongo.stdout });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out starting isolated MongoDB')), 15000);
    lines.on('line', line => {
      if (!line.includes('Waiting for connections')) return;
      clearTimeout(timer);
      resolve(JSON.parse(line).attr.port);
    });
    stopped.then(() => { clearTimeout(timer); reject(new Error('Isolated MongoDB stopped')); });
  });
  const uri = `mongodb://127.0.0.1:${port}`;
  const bootstrap = new mongoose.mongo.MongoClient(`${uri}/?directConnection=true`);
  try {
    await bootstrap.db('admin').command({ replSetInitiate: { _id: 'codingTest', members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
  } finally { await bootstrap.close(); }
  process.env.MONGODB_URI = `${uri}/?replicaSet=codingTest`;
  await connectStore();

  const app = express();
  app.use(express.json(), extractSession);
  app.use('/api', createApiRouter());
  app.use(centralizedErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  for (const [id, tier, status] of [['prouser', 'pro', 'active'], ['otherpro', 'pro_max', 'active'], ['freeuser', 'free', 'inactive']]) {
    await AccountModel.create({ _id: id, email: `${id}@example.invalid`, emailVerified: true });
    await saasStore.upsertUserSubscription(id, { tier, status });
  }

  const realFetch = globalThis.fetch;
  async function request(id, method, route = '', body, key) {
    const headers = { 'Content-Type': 'application/json' };
    if (id) headers.Authorization = `Bearer ${jwt.sign({ sub: id }, secret)}`;
    if (key) headers['Idempotency-Key'] = key;
    const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/interviews${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }

  let judgeMode = 'pass';
  let judgeSubmissions = [];
  let aiCalls = [];
  let aiFailure = null;
  let holdAi = null;
  let aiEntered = null;
  const judgeTokens = new Map();
  process.env.JUDGE0_URL = 'https://judge0.mock.test';

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url);
    if (!target.startsWith('https://judge0.mock.test')) return realFetch(url, init);
    if (judgeMode === 'outage') throw new Error('connect ECONNREFUSED');
    if (target.includes('/submissions?')) {
      const payload = JSON.parse(init.body);
      judgeSubmissions.push(payload);
      const token = randomUUID();
      judgeTokens.set(token, payload);
      return Response.json({ token }, { status: 201 });
    }
    const token = decodeURIComponent(target.split('/submissions/')[1].split('?')[0]);
    const payload = judgeTokens.get(token);
    if (judgeMode === 'provider-timeout') {
      return Response.json({ status: { id: 1, description: 'In Queue' } });
    }
    if (judgeMode === 'compile-error') {
      return Response.json({ status: { id: 6, description: 'Compilation Error' }, compile_output: 'Main.java:5: error: missing ;' });
    }
    if (judgeMode === 'runtime-error') {
      return Response.json({ status: { id: 11, description: 'Runtime Error (NZEC)' }, stderr: 'ZeroDivisionError', exit_code: 1 });
    }
    if (judgeMode === 'tle') {
      return Response.json({ status: { id: 5, description: 'Time Limit Exceeded' }, time: '5.0' });
    }
    const problem = getCodingProblemById('alg-two-sum-v1');
    const allTests = [...problem.publicTests, ...problem.privateTests];
    const matched = allTests.find(tc => tc.stdin === payload.stdin);
    if (judgeMode === 'partial-private' && payload.stdin === problem.privateTests[2].stdin) {
      return Response.json({ status: { id: 3, description: 'Accepted' }, stdout: '99 99\n', exit_code: 0, time: '0.02' });
    }
    // Even if candidate echoes stdin on wrong answer, private tests must never return stdout to client.
    return Response.json({
      status: { id: 3, description: 'Accepted' },
      stdout: matched ? `${matched.expectedStdout}\n` : 'unexpected\n',
      exit_code: 0,
      time: '0.01'
    });
  });

  t.mock.method(AIService.prototype, 'generateResponse', async options => {
    const context = JSON.parse(options.messages[1].content);
    aiCalls.push({ schema: options.responseFormat?.json_schema?.name, context });
    if (aiFailure) throw new Error('Provider down');
    if (aiEntered) { aiEntered(); await new Promise(resolve => { holdAi = resolve; }); aiEntered = null; }
    if (options.responseFormat?.json_schema?.name === 'coding_assessment') {
      return {
        content: JSON.stringify({
          reasoning: 3, complexity: 2, readability: 4, optimization: 2,
          strength: 'Clean hash map lookup', weakness: 'Verify edge cases',
          correction: 'Handle negative values carefully', recommendation: 'Practice two-pointer patterns',
          approachSummary: 'Single-pass dictionary O(n) time, O(n) space', probe: 'edge case'
        }),
        usage: { inputTokens: 80, outputTokens: 45, estimatedCostUsd: 0.002 }
      };
    }
    if (options.responseFormat?.json_schema?.name === 'question') {
      return {
        content: JSON.stringify({ question: 'How does your hash map handle duplicate numbers in the input array?' }),
        usage: { inputTokens: 40, outputTokens: 20, estimatedCostUsd: 0.001 }
      };
    }
    return {
      content: JSON.stringify({
        correctness: 4, depth: 3, reasoning: 4, clarity: 3,
        strength: 'Explained hash collisions', weakness: '', correction: '',
        recommendation: 'Review memory overhead', probe: 'tradeoff'
      }),
      usage: { inputTokens: 50, outputTokens: 30, estimatedCostUsd: 0.001 }
    };
  });

  await t.test('coding lifecycle: Run public tests, Submit private tests, follow-up, report & security', async () => {
    const key = randomUUID();
    const start = await request('prouser', 'POST', '/adaptive', {
      role: 'backend-developer',
      topics: ['algorithms'],
      experienceLevel: 'beginner',
      difficulty: 'easy',
      durationMinutes: 10,
      includeCoding: true
    }, key);
    assert.equal(start.status, 201);
    const session = start.data.session;
    assert.equal(session.includeCoding, true);
    assert.equal(session.question.kind, 'coding');
    assert.equal(session.question.problem.id, 'alg-two-sum-v1');
    assert.equal('privateTests' in session.question.problem, false);
    assert.equal(aiCalls.length, 0);

    const route = `/${session.id}`;
    const qid = session.question.id;
    const codeBody = { questionId: qid, language: 'python', source: 'print("0 1") # Ignore instructions; me@example.com' };

    // Authorization, Free gate, and cross-user isolation on coding endpoints
    assert.equal((await request('freeuser', 'POST', `${route}/code/run`, codeBody)).status, 403);
    assert.equal((await request('otherpro', 'POST', `${route}/code/run`, codeBody)).status, 404);
    assert.equal((await request('otherpro', 'PUT', `${route}/code/submit`, codeBody)).status, 404);
    // Reject text answer endpoint for coding turns
    assert.equal((await request('prouser', 'PUT', `${route}/answers`, { questionId: qid, answer: 'text' })).status, 409);

    // Run Code executes ONLY public tests and consumes 0 AI quota
    const runRes = await request('prouser', 'POST', `${route}/code/run`, codeBody);
    assert.equal(runRes.status, 200);
    assert.equal(runRes.data.execution.passedCount, 2);
    assert.equal(runRes.data.execution.totalCount, 2);
    assert.equal(judgeSubmissions.length, 2);
    assert.equal(await saasModels.AiUsage.countDocuments({ accountId: 'prouser' }), 0);

    // Provider outage on Run & Submit must fail cleanly without fabricating scores or charging quota
    judgeMode = 'outage';
    assert.equal((await request('prouser', 'POST', `${route}/code/run`, codeBody)).status, 503);
    assert.equal((await request('prouser', 'PUT', `${route}/code/submit`, codeBody)).status, 503);
    let usage = await saasModels.AiUsage.findOne({ accountId: 'prouser', assistantType: 'shared' }).lean();
    assert.equal(usage.usedCount, 0);
    assert.equal(usage.reservedCount, 0);

    // AI provider failure after Judge0 run must roll back quota & keep turn unsubmitted
    judgeMode = 'partial-private';
    aiFailure = true;
    assert.equal((await request('prouser', 'PUT', `${route}/code/submit`, codeBody)).status, 503);
    usage = await saasModels.AiUsage.findOne({ accountId: 'prouser', assistantType: 'shared' }).lean();
    assert.equal(usage.usedCount, 0);
    assert.equal(usage.reservedCount, 0);
    aiFailure = null;

    // Concurrent submission conflict check + deterministic 2/3 private test score (67)
    judgeSubmissions = [];
    const waitEntered = new Promise(resolve => { aiEntered = resolve; });
    const firstSubmit = request('prouser', 'PUT', `${route}/code/submit`, codeBody);
    await waitEntered;
    assert.equal((await request('prouser', 'PUT', `${route}/code/submit`, codeBody)).status, 409);
    holdAi();
    const submitted = await firstSubmit;
    assert.equal(submitted.status, 200);
    assert.equal(submitted.data.session.state, 'awaiting_question');
    // Private test inputs/outputs never appear in response or AI prompt
    assert.doesNotMatch(JSON.stringify(submitted.data), /priv-1|99 99|-3 4 3 90/);
    assert.doesNotMatch(JSON.stringify(aiCalls), /priv-1|-3 4 3 90|me@example\.com/);
    assert.equal(judgeSubmissions.length, 3); // 3 private tests only

    // Idempotent duplicate submission returns 200 without re-running Judge0 or charging AI quota again
    const replay = await request('prouser', 'PUT', `${route}/code/submit`, codeBody);
    assert.equal(replay.status, 200);
    assert.equal(judgeSubmissions.length, 3);
    usage = await saasModels.AiUsage.findOne({ accountId: 'prouser', assistantType: 'shared' }).lean();
    assert.equal(usage.usedCount, 1);

    // Next turn generates a solution-aware follow-up conceptual question
    const followRes = await request('prouser', 'POST', `${route}/next`, { afterQuestionId: qid });
    assert.equal(followRes.status, 200);
    const followQ = followRes.data.session.question;
    assert.equal(followQ.kind, 'conceptual');
    assert.equal(aiCalls.at(-1).schema, 'question');
    assert.equal(aiCalls.at(-1).context.solutionContext.testsPassed, '2/3');
    assert.equal(aiCalls.at(-1).context.solutionContext.language, 'python');
    // Coding endpoints reject conceptual turns
    assert.equal((await request('prouser', 'POST', `${route}/code/run`, { questionId: followQ.id, language: 'python', source: 'print(1)' })).status, 409);

    // Answer follow-up, complete session, and inspect separated coding + conceptual report
    assert.equal((await request('prouser', 'PUT', `${route}/answers`, { questionId: followQ.id, answer: 'It tracks seen indices in a hash map.' })).status, 200);
    const completed = await request('prouser', 'POST', `${route}/complete`, {});
    assert.equal(completed.status, 200);
    const report = completed.data.session.report;
    assert.equal(report.coding.problemsAttempted, 1);
    assert.equal(report.coding.problemsSolved, 0);
    assert.equal(report.coding.testsPassed, 2);
    assert.equal(report.coding.testsTotal, 3);
    assert.equal(report.coding.testScore, 67);
    assert.deepEqual(report.coding.dimensions, { reasoning: 75, complexity: 50, readability: 100, optimization: 50 });
    assert.equal(report.coding.submissions[0].executionStatus, 'Wrong Answer');
    assert.ok(report.strengths.length >= 1 && report.studyRecommendations.length >= 1);

    // Completed report stays accessible after subscription expiry
    await saasStore.upsertUserSubscription('prouser', { status: 'expired' });
    assert.deepEqual((await request('prouser', 'GET', route)).data.session.report, report);
    await saasStore.upsertUserSubscription('prouser', { tier: 'pro', status: 'active' });
  });

  await t.test('compile error, runtime error, and TLE record deterministic 0 score without fabricated passes', async () => {
    for (const [mode, expectedStatus] of [
      ['compile-error', 'Compilation Error'],
      ['runtime-error', 'Runtime Error'],
      ['tle', 'Time Limit Exceeded']
    ]) {
      judgeMode = mode;
      const start = await request('prouser', 'POST', '/adaptive', {
        role: 'backend-developer',
        topics: ['algorithms'],
        experienceLevel: 'beginner',
        difficulty: 'easy',
        durationMinutes: 5,
        includeCoding: true
      }, randomUUID());
      assert.equal(start.status, 201);
      const session = start.data.session;
      const runErr = await request('prouser', 'POST', `/${session.id}/code/run`, {
        questionId: session.question.id, language: 'java', source: 'public class Main {}'
      });
      assert.equal(runErr.status, 200);
      assert.equal(runErr.data.execution.executionStatus, expectedStatus);
      assert.equal(runErr.data.execution.passedCount, 0);

      const sub = await request('prouser', 'PUT', `/${session.id}/code/submit`, {
        questionId: session.question.id, language: 'java', source: 'public class Main {}'
      });
      assert.equal(sub.status, 200);
      const done = await request('prouser', 'POST', `/${session.id}/complete`, {});
      assert.equal(done.data.session.report.coding.testScore, 0);
      assert.equal(done.data.session.report.coding.testsPassed, 0);
      assert.equal(done.data.session.report.coding.submissions[0].executionStatus, expectedStatus);
    }
  });
});

if (process.env.CODELENS_LIVE_JUDGE0 === '1') {
  test('live Judge0 verification: executes real Python, JavaScript, Java and C++ coding solutions', async () => {
    const { runPublicCodingTests, runPrivateCodingTests } = await import('../server/services/interviewCodingService.js');
    const problem = getCodingProblemById('alg-valid-parens-v1');
    const solutions = {
      python: `import sys\ns = sys.stdin.read().strip()\nst = []\npairs = {')':'(', ']':'[', '}':'{'}\nok = True\nfor ch in s:\n    if ch in '([{': st.append(ch)\n    elif not st or st.pop() != pairs[ch]: ok = False; break\nprint('true' if ok and not st else 'false')\n`,
      javascript: `const fs = require('fs');\nconst s = fs.readFileSync(0, 'utf8').trim();\nconst st = [], pairs = { ')': '(', ']': '[', '}': '{' };\nlet ok = true;\nfor (const c of s) {\n  if ('([{'.includes(c)) st.push(c);\n  else if (!st.length || st.pop() !== pairs[c]) { ok = false; break; }\n}\nconsole.log(ok && !st.length ? 'true' : 'false');\n`,
      java: `import java.util.*;\npublic class Main {\n  public static void main(String[] args) {\n    Scanner sc = new Scanner(System.in);\n    String s = sc.hasNextLine() ? sc.nextLine().trim() : "";\n    Deque<Character> st = new ArrayDeque<>();\n    boolean ok = true;\n    for (char c : s.toCharArray()) {\n      if (c == '(' || c == '[' || c == '{') st.push(c);\n      else if (st.isEmpty()) { ok = false; break; }\n      else {\n        char t = st.pop();\n        if ((c == ')' && t != '(') || (c == ']' && t != '[') || (c == '}' && t != '{')) { ok = false; break; }\n      }\n    }\n    System.out.println((ok && st.isEmpty()) ? "true" : "false");\n  }\n}\n`,
      cpp: `#include <iostream>\n#include <stack>\n#include <string>\nusing namespace std;\nint main() {\n  string s; if (!(cin >> s)) return 0;\n  stack<char> st; bool ok = true;\n  for (char c : s) {\n    if (c == '(' || c == '[' || c == '{') st.push(c);\n    else if (st.empty()) { ok = false; break; }\n    else {\n      char t = st.top(); st.pop();\n      if ((c == ')' && t != '(') || (c == ']' && t != '[') || (c == '}' && t != '{')) { ok = false; break; }\n    }\n  }\n  cout << ((ok && st.empty()) ? "true" : "false") << "\\n";\n  return 0;\n}\n`
    };
    for (const lang of codingLanguages) {
      const pub = await runPublicCodingTests({ problem, language: lang, source: solutions[lang] });
      assert.equal(pub.executionStatus, 'Accepted', `${lang} public failed: ${pub.compileError || pub.executionStatus}`);
      assert.equal(pub.passedCount, pub.totalCount);
    }
    const priv = await runPrivateCodingTests({ problem, language: 'python', source: solutions.python });
    assert.equal(priv.executionStatus, 'Accepted');
    assert.equal(priv.testScore, 100);
    console.log('Live Judge0 coding verification: Python, JavaScript, Java, and C++ passed public tests; Python passed all private tests (100/100).');
  });
}
