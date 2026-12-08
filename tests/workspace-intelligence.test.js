import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createAccount, mutateAccount, getAccount, saasStore } from '../server/models/index.js';
import { connectStore } from '../server/store.js';
import { runWorkspaceAiAssist } from '../server/services/aiAssistantService.js';
import { buildEntitlementSummary } from '../server/services/entitlementService.js';
import { traceJavaScriptCode } from '../client/src/tracer.js';
import { reconstructStateAtStep } from '../client/src/reconstruction.js';
import { analyzeAlgorithmExecution } from '../client/src/algorithmIntelligence.js';

function createMockAiService(replyPayload) {
  return {
    env: { NODE_ENV: 'test' },
    async generateCodingResponse() {
      return {
        requestId: 'mock-ws-req-1',
        content: '```json\n' + JSON.stringify(replyPayload) + '\n```',
        modelDeployment: 'codelens-chat-model',
        apiMode: 'azure-openai',
        usage: { inputTokens: 45, outputTokens: 85, totalTokens: 130, estimatedCostUsd: 0.0002 },
        latencyMs: 12
      };
    }
  };
}

describe('CodeLens Premium Workspace Intelligence: Algorithm Viz, Call Stack, Memory, AI Optimization & Entitlements', () => {
  it('classifies Bubble Sort, Selection Sort, Binary Search, Merge Sort, BFS, DFS, DP & refuses false matches on generic code', () => {
    const bubbleCode = `let arr = [5, 2, 9, 1, 5, 6];
for (let i = 0; i < arr.length - 1; i++) {
  for (let j = 0; j < arr.length - 1 - i; j++) {
    if (arr[j] > arr[j + 1]) { let t = arr[j]; arr[j] = arr[j+1]; arr[j+1] = t; }
  }
}`;
    const bubbleTrace = traceJavaScriptCode(bubbleCode);
    const bubbleReco = reconstructStateAtStep(bubbleTrace, Math.min(8, bubbleTrace.steps.length - 1));
    const bubbleAlgo = analyzeAlgorithmExecution({ code: bubbleCode, language: 'javascript', trace: bubbleTrace, currentStepIndex: 8, reconstructed: bubbleReco });
    assert.equal(bubbleAlgo.detected, true);
    assert.equal(bubbleAlgo.name, 'Bubble Sort');
    assert.ok(bubbleAlgo.metrics.comparisons >= 1);

    const selCode = `let arr = [64, 25, 12, 22, 11];
for (let i = 0; i < arr.length; i++) { let minIdx = i; }`;
    assert.equal(analyzeAlgorithmExecution({ code: selCode, language: 'javascript' }).name, 'Selection Sort');

    const bsCode = `let low = 0, high = arr.length - 1;
while (low <= high) { let mid = Math.floor((low + high) / 2); }`;
    assert.equal(analyzeAlgorithmExecution({ code: bsCode, language: 'javascript' }).name, 'Binary Search');

    const msCode = `function mergeSort(a) { if (a.length <= 1) return a; return merge(left, right); }`;
    assert.equal(analyzeAlgorithmExecution({ code: msCode, language: 'javascript' }).name, 'Merge Sort');

    const dpCode = `let dp = [0, 1];
for (let i = 2; i <= 6; i++) dp[i] = dp[i - 1] + dp[i - 2];`;
    assert.equal(analyzeAlgorithmExecution({ code: dpCode, language: 'javascript' }).name, 'Dynamic Programming');

    const bfsCode = `function bfs(graph, start) { const queue = [start]; const visited = new Set([start]); }`;
    assert.equal(analyzeAlgorithmExecution({ code: bfsCode, language: 'javascript' }).name, 'Breadth-First Search (BFS)');

    const dfsCode = `function dfs(node, visited) { visited.add(node); }`;
    assert.equal(analyzeAlgorithmExecution({ code: dfsCode, language: 'javascript' }).name, 'Depth-First Search (DFS)');

    const genericCode = `const greeting = "hello"; const sum = 2 + 3; console.log(greeting, sum);`;
    const genericAlgo = analyzeAlgorithmExecution({ code: genericCode, language: 'javascript' });
    assert.equal(genericAlgo.detected, false);
    assert.equal(genericAlgo.name, 'Generic Program Execution');
  });

  it('captures genuine JS AST call stack frames, return unwinding, nested object references & logical heap memory', () => {
    const recCode = `function addPair(a, b) {
  const sum = a + b;
  return sum;
}
function compute(x) {
  const meta = { tag: "nested", items: [x, x + 1] };
  const total = addPair(x, meta.items[1]);
  return total;
}
const out = compute(4);`;

    const tr = traceJavaScriptCode(recCode, { maxSteps: 200 });
    assert.equal(tr.success, true);
    assert.ok(tr.steps.length >= 6);

    const insideAddPairIdx = tr.steps.findIndex(s => Array.isArray(s.stackFrames) && s.stackFrames.some(f => f.name === 'addPair'));
    assert.ok(insideAddPairIdx >= 0, 'Expected runtime addPair stack frame');
    const state = reconstructStateAtStep(tr, insideAddPairIdx);
    assert.equal(state.stackFrames.map(f => f.name).includes('compute'), true);
    assert.equal(state.stackFrames.map(f => f.name).includes('addPair'), true);
    assert.equal(state.memory?.accuracy, 'logical_reference_ids');
    assert.ok(Array.isArray(state.memory?.heapObjects) && state.memory.heapObjects.length >= 1);

    const unwindIdx = tr.steps.findIndex(s => s.type === 'method_exit' && s.stackFrames?.some(f => f.name === 'addPair' && f.returnValue === 9));
    assert.ok(unwindIdx >= 0, 'Expected returnValue = 9 on addPair return');

    // Final step must unwind stack back to main
    const endState = reconstructStateAtStep(tr, tr.steps.length - 1);
    assert.equal(endState.stackFrames.length, 1);
    assert.equal(endState.stackFrames[0].name, 'main');
  });

  it('enforces Free, Pro, Pro Max, Expired Pro & Expired Pro Max AI entitlements and shared quotas in service layer', async () => {
    const dir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'codelens-ws-svc-'));
    const prevDataFile = process.env.DATA_FILE;
    const prevMongo = process.env.MONGODB_URI;
    process.env.DATA_FILE = path.join(dir, 'store.json');
    process.env.MONGODB_URI = '';

    try {
      await connectStore();
      const mockAi = createMockAiService({
        summary: 'Analyzed code cleanly.',
        analysis: 'Nested loop takes O(n^2) time.',
        bottlenecks: ['Inner loop scans all elements'],
        bugs: [],
        improvements: ['Use const instead of var'],
        complexity: { currentTime: 'O(n^2)', currentSpace: 'O(1)', optimizedTime: 'O(n log n)', optimizedSpace: 'O(n)' },
        optimizedCode: 'arr.sort((a, b) => a - b);',
        modifications: ['Replaced quadratic sort with linearithmic sort'],
        tradeOffs: ['Uses auxiliary Timsort space'],
        alternativeAlgorithm: { name: 'Merge Sort', whyBetter: 'O(n log n)', requirements: 'Auxiliary array', timeComparison: 'O(n log n) vs O(n^2)', spaceComparison: 'O(n) vs O(1)', keepOriginalWhen: 'Tiny nearly-sorted arrays' },
        strategies: [
          { title: 'Hash Set', timeComplexity: 'O(n)', spaceComplexity: 'O(n)', summary: 'O(n) lookup', tradeOffs: 'Extra heap', code: 'new Set(arr)' },
          { title: 'Sort + Two Pointers', timeComplexity: 'O(n log n)', spaceComplexity: 'O(1)', summary: 'In-place sort', tradeOffs: 'Mutates array', code: 'arr.sort()' }
        ]
      });

      const freeAcc = await createAccount({ email: `free_${Date.now()}@test.local`, emailVerified: true });
      // Free can explain (1/2 quota used)
      const freeExplain = await runWorkspaceAiAssist({ account: freeAcc, action: 'explain', code: 'let a = [3,1];', aiService: mockAi });
      assert.equal(freeExplain.success, true);
      assert.equal(freeExplain.quota.remaining, 1);

      // Free CANNOT optimize (rejected with 403 FEATURE_LOCKED and quota remains 1)
      await assert.rejects(
        () => runWorkspaceAiAssist({ account: freeAcc, action: 'optimize', code: 'let a = [3,1];', aiService: mockAi }),
        (err) => err.status === 403 && err.code === 'FEATURE_LOCKED' && err.requiredPlan === 'pro'
      );
      const freeFindBugs = await runWorkspaceAiAssist({ account: freeAcc, action: 'find_bugs', code: 'let a = [3,1];', aiService: mockAi });
      assert.equal(freeFindBugs.quota.remaining, 0);

      // 3rd Free call hits shared quota exhaustion (429)
      await assert.rejects(
        () => runWorkspaceAiAssist({ account: freeAcc, action: 'improve', code: 'let a = [3,1];', aiService: mockAi }),
        (err) => err.status === 429 && err.code === 'AI_QUOTA_EXHAUSTED'
      );

      // Pro user unlocks optimize & refactor, capped from pro_max multi_optimize
      const proAcc = await createAccount({ email: `pro_${Date.now()}@test.local`, emailVerified: true });
      await saasStore.upsertUserSubscription(proAcc._id, {
        tier: 'pro',
        status: 'active',
        interval: 'monthly',
        provider: 'razorpay',
        currentPeriodEnd: new Date(Date.now() + 86400000).toISOString()
      });
      const proReloaded = await getAccount(proAcc._id);
      const proOptimize = await runWorkspaceAiAssist({ account: proReloaded, action: 'optimize', code: 'for(let i=0;i<10;i++){}', aiService: mockAi });
      assert.equal(proOptimize.success, true);
      assert.ok(proOptimize.structured.optimizedCode);
      assert.equal(proOptimize.structured.strategies.length, 1);

      await assert.rejects(
        () => runWorkspaceAiAssist({ account: proReloaded, action: 'multi_optimize', code: 'for(let i=0;i<10;i++){}', aiService: mockAi }),
        (err) => err.status === 403 && err.code === 'FEATURE_LOCKED' && err.requiredPlan === 'pro_max'
      );

      // Pro Max unlocks multi_optimize with up to 3 strategies & priority flag
      const maxAcc = await createAccount({ email: `max_${Date.now()}@test.local`, emailVerified: true });
      await saasStore.upsertUserSubscription(maxAcc._id, {
        tier: 'pro_max',
        status: 'active',
        interval: 'monthly',
        provider: 'razorpay',
        currentPeriodEnd: new Date(Date.now() + 86400000).toISOString()
      });
      const maxReloaded = await getAccount(maxAcc._id);
      const maxRes = await runWorkspaceAiAssist({ account: maxReloaded, action: 'multi_optimize', code: 'for(let i=0;i<10;i++){}', aiService: mockAi });
      assert.equal(maxRes.priorityProcessed, true);
      assert.equal(maxRes.structured.strategies.length, 2);

      // Expired Pro Max downgrades immediately to Free -> locked from optimize & callStackVisualization
      await saasStore.upsertUserSubscription(maxAcc._id, {
        tier: 'pro_max',
        status: 'active',
        interval: 'monthly',
        provider: 'razorpay',
        currentPeriodEnd: new Date(Date.now() - 3600000).toISOString()
      });
      const expiredMaxAcc = await getAccount(maxAcc._id);
      const expiredMaxSummary = await buildEntitlementSummary(expiredMaxAcc);
      assert.equal(expiredMaxSummary.plan, 'free');
      assert.equal(expiredMaxSummary.isExpired, true);
      assert.equal(expiredMaxSummary.features.callStackVisualization, false);
      assert.equal(expiredMaxSummary.features.memoryVisualization, false);
      await assert.rejects(
        () => runWorkspaceAiAssist({ account: expiredMaxAcc, action: 'optimize', code: 'let x=1;', aiService: mockAi }),
        (err) => err.status === 403 && err.code === 'FEATURE_LOCKED'
      );

      // Payment status pending also does not grant Pro access
      await saasStore.upsertUserSubscription(proAcc._id, {
        tier: 'pro',
        status: 'pending',
        interval: 'monthly',
        provider: 'razorpay',
        currentPeriodEnd: new Date(Date.now() + 86400000).toISOString()
      });
      const pendingSummary = await buildEntitlementSummary(await getAccount(proAcc._id));
      assert.equal(pendingSummary.plan, 'free');
      assert.equal(pendingSummary.features.aiCodeOptimization, false);
    } finally {
      if (prevDataFile === undefined) delete process.env.DATA_FILE; else process.env.DATA_FILE = prevDataFile;
      if (prevMongo === undefined) delete process.env.MONGODB_URI; else process.env.MONGODB_URI = prevMongo;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('HTTP E2E: unauthenticated & Free users are blocked from Pro endpoints while frontend permission spoofing fails', async () => {
    const dir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'codelens-ws-http-'));
    const reservation = net.createServer();
    await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));

    const env = {
      ...process.env,
      PORT: String(port),
      MONGODB_URI: '',
      JWT_SECRET: 'workspace-intelligence-http-secret-32-chars',
      APP_URL: `http://localhost:${port}`,
      FRONTEND_URL: `http://localhost:${port}`,
      NODE_ENV: 'test',
      DATA_FILE: path.join(dir, 'store.json'),
      DEMO_BILLING: 'true',
      RAZORPAY_ENABLED: 'false',
      RAZORPAY_KEY_ID: '',
      RAZORPAY_KEY_SECRET: '',
      STRIPE_SECRET_KEY: '',
      APPLICATIONINSIGHTS_ENABLED: 'false',
      APPLICATIONINSIGHTS_CONNECTION_STRING: '',
      RAG_ENABLED: 'false'
    };

    const server = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
      let logs = '';
      const t = setTimeout(() => reject(new Error(`Server boot timed out: ${logs}`)), 20000);
      server.stdout.on('data', d => {
        logs += d;
        if (logs.includes('DevPulse API:')) { clearTimeout(t); resolve(); }
      });
      server.stderr.on('data', d => { logs += d; });
      server.once('exit', code => { clearTimeout(t); reject(new Error(`Exited ${code}: ${logs}`)); });
    });

    try {
      const base = `http://127.0.0.1:${port}/api`;

      // Unauthenticated blocked with 401
      const unauthAi = await fetch(`${base}/ai/workspace/assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'optimize', code: 'let x=1;', language: 'javascript' })
      });
      assert.equal(unauthAi.status, 401);

      const unauthCompare = await fetch(`${base}/v1/execution/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ originalCode: 'let x=1;', optimizedCode: 'let x=1;', language: 'javascript' })
      });
      assert.equal(unauthCompare.status, 401);

      // Create Free session
      const guestRes = await fetch(`${base}/session`);
      assert.equal(guestRes.status, 200);
      const cookie = guestRes.headers.get('set-cookie').split(';')[0];

      // Spoofed plan in body cannot unlock Pro AI or Compare
      const freeOptRes = await fetch(`${base}/ai/workspace/assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          action: 'optimize',
          code: 'let arr = [5, 2, 1];',
          language: 'javascript',
          plan: 'pro_max',
          entitlements: { aiCodeOptimization: true }
        })
      });
      assert.equal(freeOptRes.status, 403);
      const lockedData = await freeOptRes.json();
      assert.equal(lockedData.code, 'FEATURE_LOCKED');
      assert.equal(lockedData.upgradeUrl, '/#subscription');

      const freeCompareRes = await fetch(`${base}/v1/execution/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ originalCode: 'print(1)', optimizedCode: 'print(1)', language: 'python', plan: 'pro' })
      });
      assert.equal(freeCompareRes.status, 403);
      const compareLocked = await freeCompareRes.json();
      assert.equal(compareLocked.code, 'FEATURE_LOCKED');

      // Upgrade via demo consent & verify entitlements update dynamically
      const upRes = await fetch(`${base}/billing/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ confirmDemo: true, interval: 'monthly' })
      });
      assert.equal(upRes.status, 200);

      const entRes = await fetch(`${base}/entitlements`, { headers: { Cookie: cookie } });
      assert.equal(entRes.status, 200);
      const ent = await entRes.json();
      assert.equal(ent.plan, 'pro');
      assert.equal(ent.features.callStackVisualization, true);
      assert.equal(ent.features.memoryVisualization, true);
      assert.equal(ent.features.aiCodeOptimization, true);
    } finally {
      server.kill();
      await new Promise(resolve => server.once('exit', resolve));
      await rm(dir, { recursive: true, force: true });
    }
  });
});
