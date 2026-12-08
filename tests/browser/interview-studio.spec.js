import { test, expect } from '@playwright/test';

async function premiumAccount(page, plan) {
  const entitlements = { plan, features: { interviewPrepAdvanced: true }, aiQuota: {
    shared: { used: 3, limit: 200, remaining: 197, period: 'monthly', shared: true }
  } };
  await page.route('**/api/session', async route => {
    const response = await route.fetch();
    const account = await response.json();
    await route.fulfill({ response, json: { ...account, id: 'interview-browser', isGuest: false, emailVerified: true, entitlements } });
  });
  await page.route('**/api/entitlements', route => route.fulfill({ json: entitlements }));
  await page.route('**/api/ai/career-goal', route => route.fulfill({ json: { goal: {
    targetRole: 'backend-developer', experienceLevel: 'intermediate',
    catalog: [{ id: 'backend-developer', title: 'Backend Developer' }]
  } } }));
  return entitlements;
}

test('Free access shows plans without requesting private sessions', async ({ page }) => {
  const requests = [];
  page.on('request', r => { if (r.url().includes('/api/interviews')) requests.push(r.url()); });
  await page.goto('/#interviewer', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Premium access required' })).toBeVisible();
  await page.getByRole('button', { name: 'View plans' }).click();
  await expect(page).toHaveURL(/#subscription$/);
  expect(requests).toEqual([]);
});

test('paid studio recovers a lost start and answer, handles quota and expiry, and reopens a private report', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  const entitlements = await premiumAccount(page, mobile ? 'pro_max' : 'pro');
  if (mobile) await page.addInitScript(() => localStorage.setItem('devpulse-theme', 'light'));
  const starts = [], answers = [];
  let nextAttempts = 0, current;
  const report = { answered: 1, score: 75, dimensions: { correctness: 75, depth: 75, reasoning: 100, clarity: 50 },
    strengths: ['Clear reasoning'], weaknesses: ['Explain invalidation'], corrections: ['Bound the cache size'], studyRecommendations: ['Compare eviction policies'] };
  await page.route('**/api/interviews**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname.replace('/api/interviews', '');
    if (path === '/speech/status') return route.fulfill({ json: { configured: false, voices: [], quota: null } });
    if (!path) return route.fulfill({ json: { sessions: current ? [{ ...current, createdAt: new Date().toISOString() }] : [], nextCursor: null } });
    if (path === '/adaptive') {
      starts.push({ key: req.headers()['idempotency-key'], settings: req.postDataJSON() });
      if (!current) {
        current = { ...req.postDataJSON(), mode: 'adaptive', id: 'studio-one', status: 'in_progress', answered: 0, state: 'awaiting_answer',
          deadline: new Date(Date.now() + 600000).toISOString(), lastQuestionId: 'q1', question: { id: 'q1', topic: 'systems', prompt: 'How would you test a cache?' } };
        return route.abort('failed'); // The session exists; the client never received its ID.
      }
    } else if (path.endsWith('/answers')) {
      answers.push(req.postDataJSON());
      Object.assign(current, { answered: 1, state: 'awaiting_question', question: null });
      return route.abort('failed');
    } else if (path.endsWith('/next')) {
      expect(req.postDataJSON()).toEqual({ afterQuestionId: 'q1' });
      if (++nextAttempts === 1) {
        Object.assign(entitlements.aiQuota.shared, { remaining: 0, exhausted: true });
        return route.fulfill({ status: 429, json: { code: 'AI_QUOTA_EXHAUSTED', error: 'Limit reached' } });
      }
      Object.assign(current, { state: 'awaiting_answer', lastQuestionId: 'q2', question: { id: 'q2', topic: 'systems', prompt: 'Which trade-off matters most?' } });
    } else if (path.endsWith('/complete')) {
      Object.assign(current, { status: 'completed', state: 'completed', completedAt: new Date().toISOString(), question: null });
    }
    // Even a misplaced report field on an active response must never be rendered.
    return route.fulfill({ json: { session: { ...current, report } } });
  });
  await page.goto('/#interviewer', { waitUntil: 'domcontentloaded' });
  if (mobile) await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByLabel('Target role')).toHaveValue('backend-developer');
  await page.getByLabel('Systems', { exact: true }).check();
  await page.getByLabel('Duration (minutes)').fill('10');
  await page.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Retry start' }).click();
  await expect(page.getByRole('heading', { name: 'How would you test a cache?' })).toBeVisible();
  expect(starts).toHaveLength(2);
  expect(starts[0]).toEqual(starts[1]);
  expect(starts[0].key).toMatch(/^[a-f\d-]{36}$/);
  await expect(page.getByRole('timer')).toBeVisible();
  await expect(page.getByText('Compare eviction policies')).toHaveCount(0);
  await page.getByLabel('Your answer').fill('Private candidate response.');
  await page.getByRole('button', { name: 'Submit answer' }).click();
  await expect(page.getByRole('heading', { name: 'Answer received' })).toBeVisible();
  expect(answers).toEqual([{ questionId: 'q1', answer: 'Private candidate response.' }]);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('Private candidate');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Get next question' }).click();
  await expect(page.getByRole('alert')).toContainText('allowance is exhausted');
  await expect(page.getByRole('button', { name: 'Get next question' })).toBeDisabled();
  Object.assign(entitlements.aiQuota.shared, { remaining: 5, exhausted: false });
  await page.getByRole('button', { name: 'Check allowance' }).click();
  await page.getByRole('button', { name: 'Get next question' }).click();
  await expect(page.getByRole('heading', { name: 'Which trade-off matters most?' })).toBeVisible();
  current.deadline = new Date(Date.now() - 1000).toISOString();
  await page.getByRole('button', { name: 'Sync room' }).click();
  await expect(page.getByRole('heading', { name: 'Time is up' })).toBeVisible();
  await expect(page.getByLabel('Your answer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Finish and view report' }).click();
  await expect(page.getByRole('heading', { name: 'Performance report' })).toBeVisible();
  await expect(page.getByText('Compare eviction policies')).toBeVisible();
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.getByRole('button', { name: 'View report' }).click();
  await expect(page.getByRole('heading', { name: 'Performance report' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('coding interview workspace runs public tests, submits solution, asks follow-up, and renders coding report', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  await premiumAccount(page, mobile ? 'pro_max' : 'pro');
  const problem = {
    id: 'alg-two-sum-v1',
    version: 1,
    topic: 'algorithms',
    difficulty: 'easy',
    title: 'Two Sum Indices',
    description: 'Read n and target, then print the two 0-based indices summing to target.',
    constraints: ['2 <= n <= 10^4'],
    examples: [{ input: '4 9\n2 7 11 15', output: '0 1', explanation: 'nums[0] + nums[1] = 9.' }],
    starterCode: {
      python: 'print("0 1")',
      javascript: 'console.log("0 1");',
      java: 'public class Main { public static void main(String[] a) {} }',
      cpp: 'int main() { return 0; }'
    },
    languages: ['python', 'javascript', 'java', 'cpp'],
    publicTestCount: 2,
    privateTestCount: 3
  };
  let current;
  const codingReport = {
    answered: 2,
    score: 80,
    dimensions: { correctness: 100, depth: 75, reasoning: 75, clarity: 75 },
    coding: {
      problemsAttempted: 1,
      problemsSolved: 1,
      testsPassed: 3,
      testsTotal: 3,
      testScore: 100,
      dimensions: { reasoning: 75, complexity: 75, readability: 100, optimization: 50 },
      submissions: [{ problemId: 'alg-two-sum-v1', language: 'javascript', executionStatus: 'Accepted', passedCount: 3, totalCount: 3, testScore: 100 }]
    },
    strengths: ['algorithms: Clean hash map'],
    weaknesses: ['algorithms: Mention collision trade-offs'],
    corrections: [],
    studyRecommendations: ['algorithms: Practice sliding window']
  };
  await page.route('**/api/interviews**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/interviews', '');
    if (path === '/speech/status') return route.fulfill({ json: { configured: false, voices: [], quota: null } });
    if (!path) return route.fulfill({ json: { sessions: [], nextCursor: null } });
    if (path === '/adaptive') {
      current = {
        ...req.postDataJSON(),
        id: 'coding-one',
        mode: 'adaptive',
        includeCoding: true,
        status: 'in_progress',
        answered: 0,
        state: 'awaiting_answer',
        deadline: new Date(Date.now() + 600000).toISOString(),
        lastQuestionId: 'cq1',
        question: { id: 'cq1', kind: 'coding', topic: 'algorithms', difficulty: 'easy', prompt: problem.description, problem }
      };
      return route.fulfill({ status: 201, json: { session: current } });
    }
    if (path.endsWith('/code/run')) {
      const payload = req.postDataJSON();
      expect(payload.language).toBe('javascript');
      return route.fulfill({
        json: {
          execution: {
            executionStatus: 'Accepted',
            passedCount: 2,
            totalCount: 2,
            results: [
              { id: 'pub-1', label: 'Basic sorted pair', passed: true, status: 'Accepted' },
              { id: 'pub-2', label: 'Unsorted pair', passed: true, status: 'Accepted' }
            ]
          }
        }
      });
    }
    if (path.endsWith('/code/submit')) {
      Object.assign(current, { answered: 1, state: 'awaiting_question', question: null });
      return route.fulfill({ json: { session: current } });
    }
    if (path.endsWith('/next')) {
      Object.assign(current, {
        state: 'awaiting_answer',
        lastQuestionId: 'fq2',
        question: { id: 'fq2', kind: 'conceptual', topic: 'algorithms', prompt: 'How does your solution handle duplicate numbers?' }
      });
      return route.fulfill({ json: { session: current } });
    }
    if (path.endsWith('/answers')) {
      Object.assign(current, { answered: 2, state: 'ready_to_complete', question: null });
      return route.fulfill({ json: { session: current } });
    }
    if (path.endsWith('/complete')) {
      Object.assign(current, { status: 'completed', state: 'completed', completedAt: new Date().toISOString(), question: null, report: codingReport });
      return route.fulfill({ json: { session: current } });
    }
    return route.fulfill({ json: { session: current } });
  });

  await page.goto('/#interviewer', { waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel(/Include coding assessment/)).toBeChecked();
  await page.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByRole('heading', { name: 'Two Sum Indices' })).toBeVisible();
  await page.getByLabel('Language').selectOption('javascript');
  await page.getByLabel(/Solution editor/).fill('console.log("0 1");');
  await page.getByRole('button', { name: 'Run Code' }).click();
  await expect(page.getByText('Public tests: 2/2 passed')).toBeVisible();
  await page.getByRole('button', { name: 'Submit Solution' }).click();
  await page.getByRole('button', { name: 'Get next question' }).click();
  await expect(page.getByRole('heading', { name: 'How does your solution handle duplicate numbers?' })).toBeVisible();
  await page.getByLabel('Your answer').fill('A hash map checks the complement before inserting the current index.');
  await page.getByRole('button', { name: 'Submit answer' }).click();
  await page.getByRole('button', { name: 'Finish and view report' }).click();
  await expect(page.getByRole('heading', { name: /Deterministic tests/ })).toBeVisible();
  await expect(page.getByText('3/3 private tests · 1/1 solved')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('voice mode supports voice selection/preview and falls back cleanly to text when mic or speech fails', async ({ page }) => {
  await premiumAccount(page, 'pro');
  let previewCalled = 0;
  let current;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => { throw Object.assign(new Error('Denied'), { name: 'NotAllowedError' }); },
        enumerateDevices: async () => []
      }
    });
  });
  await page.route('**/api/interviews**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/interviews', '');
    if (path === '/speech/status') {
      return route.fulfill({
        json: {
          configured: true,
          enabled: true,
          region: 'eastus',
          defaultVoiceId: 'en-US-AvaMultilingualNeural',
          voices: [
            { id: 'en-US-AvaMultilingualNeural', name: 'Ava', gender: 'female', style: 'Warm & conversational' },
            { id: 'en-US-GuyNeural', name: 'Guy', gender: 'male', style: 'Direct & measured' }
          ],
          quota: { limit: 120, remaining: 120, exhausted: false }
        }
      });
    }
    if (path === '/speech/preview') {
      previewCalled += 1;
      return route.fulfill({ status: 503, json: { code: 'SPEECH_UNAVAILABLE', error: 'Preview unavailable in offline mock.' } });
    }
    if (!path) return route.fulfill({ json: { sessions: [], nextCursor: null } });
    if (path === '/adaptive') {
      current = {
        ...req.postDataJSON(),
        id: 'voice-one',
        mode: 'adaptive',
        status: 'in_progress',
        answered: 0,
        state: 'awaiting_answer',
        deadline: new Date(Date.now() + 600000).toISOString(),
        lastQuestionId: 'vq1',
        question: { id: 'vq1', kind: 'conceptual', topic: 'systems', prompt: 'How do you prevent duplicate webhook processing?' }
      };
      return route.fulfill({ status: 201, json: { session: current } });
    }
    if (path.endsWith('/answers')) {
      Object.assign(current, { answered: 1, state: 'ready_to_complete', question: null });
      return route.fulfill({ json: { session: current } });
    }
    return route.fulfill({ json: { session: current } });
  });

  await page.goto('/#interviewer', { waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel('Interviewer voice')).toBeVisible();
  await page.getByLabel('Interviewer voice').selectOption('en-US-GuyNeural');
  await page.getByRole('button', { name: 'Preview voice' }).click();
  expect(previewCalled).toBe(1);

  await page.getByLabel(/Include coding assessment/).uncheck();
  await page.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByRole('heading', { name: 'How do you prevent duplicate webhook processing?' })).toBeVisible();
  await page.getByRole('button', { name: 'Enable voice mode' }).click();
  await expect(page.getByRole('alert')).toContainText(/Microphone permission was denied/);
  await page.getByLabel('Your answer').fill('Record the delivery ID in a unique index.');
  await page.getByRole('button', { name: 'Submit answer' }).click();
  await expect(page.getByRole('heading', { name: 'Ready to finish' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('voice mode does not get stuck on connecting or abort playback when quota/status refreshes', async ({ page }) => {
  await premiumAccount(page, 'pro');
  let tokenCalls = 0;
  let ttsCalls = 0;
  let current;
  // Valid 44-byte + 1600-byte silent 16kHz mono PCM WAV so AudioContext.decodeAudioData succeeds (~50ms)
  const wav = Buffer.alloc(44 + 1600);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + 1600, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(1600, 40);

  await page.routeWebSocket('wss://uaenorth.stt.speech.microsoft.com/**', ws => {
    ws.onMessage(() => {});
  });
  await page.route('**/api/interviews**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/interviews', '');
    if (path === '/speech/status') {
      return route.fulfill({
        json: {
          configured: true,
          enabled: true,
          region: 'uaenorth',
          defaultVoiceId: 'en-US-JennyNeural',
          voices: [{ id: 'en-US-JennyNeural', name: 'Jenny', gender: 'female', style: 'Clear & structured' }],
          quota: { limit: 120, remaining: Math.max(0, 120 - tokenCalls - ttsCalls), exhausted: false }
        }
      });
    }
    if (!path) return route.fulfill({ json: { sessions: [], nextCursor: null } });
    if (path === '/adaptive') {
      current = {
        ...req.postDataJSON(),
        id: 'voice-live-flow',
        mode: 'adaptive',
        status: 'in_progress',
        answered: 0,
        state: 'awaiting_answer',
        deadline: new Date(Date.now() + 600000).toISOString(),
        lastQuestionId: 'vq1',
        question: { id: 'vq1', kind: 'conceptual', topic: 'algorithms', prompt: 'Explain articulation points.' }
      };
      return route.fulfill({ status: 201, json: { session: current } });
    }
    if (path.endsWith('/speech/token')) {
      tokenCalls += 1;
      return route.fulfill({ json: { token: 'mock-sts-token', region: 'uaenorth', endpoint: null, locale: 'en-US', expiresInSeconds: 540 } });
    }
    if (path.endsWith('/speech/tts')) {
      ttsCalls += 1;
      return route.fulfill({ status: 200, contentType: 'audio/wav', body: wav });
    }
    return route.fulfill({ json: { session: current } });
  });

  await page.goto('/#interviewer', { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/Enable voice mode/).check();
  await page.getByLabel(/Include coding assessment/).uncheck();
  await page.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByRole('heading', { name: 'Explain articulation points.' })).toBeVisible();
  await expect(page.locator('.interview-voice-state')).toHaveText(/Speaking|Listening/, { timeout: 10000 });
  await expect(page.locator('.interview-voice-state')).toHaveText('Listening', { timeout: 10000 });
  expect(tokenCalls).toBe(1);
  expect(ttsCalls).toBe(1);
});

test('proctoring readiness check handles denied camera gracefully and starts unproctored', async ({ page }) => {
  await premiumAccount(page, 'pro');
  const startBodies = [];
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    };
  });
  await page.route('**/api/interviews**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/interviews', '');
    if (path === '/speech/status') return route.fulfill({ json: { configured: false, voices: [], quota: null } });
    if (!path) return route.fulfill({ json: { sessions: [], nextCursor: null } });
    if (path === '/adaptive') {
      const body = req.postDataJSON();
      startBodies.push(body);
      return route.fulfill({
        status: 201,
        json: {
          session: {
            ...body,
            id: 'unproctored-fallback',
            mode: 'adaptive',
            status: 'in_progress',
            answered: 0,
            state: 'ready_to_complete',
            deadline: new Date(Date.now() + 600000).toISOString(),
            lastQuestionId: 'q1',
            question: null
          }
        }
      });
    }
    return route.fulfill({ json: { session: null } });
  });

  await page.goto('/#interviewer', { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/Enable proctored practice mode/).check();
  await page.getByRole('button', { name: 'Run camera & mic readiness check' }).click();
  await expect(page.getByText(/Camera access was denied\. Continuing in unproctored practice mode/)).toBeVisible();
  await expect(page.getByLabel(/Enable proctored practice mode/)).not.toBeChecked();

  await page.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByRole('heading', { name: 'Ready to finish' })).toBeVisible();
  expect(startBodies[0].proctoring?.enabled).toBe(false);
  expect(startBodies[0].proctoring?.readiness?.cameraPermission).toBe('denied');
});

test('proctored coding + voice session detects camera/browser signals, deduplicates events, cleans up tracks, and renders informational report', async ({ page }) => {
  await premiumAccount(page, 'pro_max');
  const wav = Buffer.alloc(44 + 1600);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + 1600, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(1600, 40);

  await page.addInitScript(() => {
    window.__CODELENS_TEST_PROCTOR_CONFIG__ = {
      sampleIntervalMs: 120,
      faceAbsentThresholdMs: 220,
      multipleFacesThresholdMs: 220,
      eventCooldownMs: 10000,
      flushIntervalMs: 300
    };
    window.__CODELENS_TEST_TRACKS__ = [];
    const origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await origGUM(constraints);
      window.__CODELENS_TEST_TRACKS__.push(...stream.getTracks());
      return stream;
    };
    let calls = 0;
    window.__CODELENS_TEST_VISION__ = {
      createMockDetector: () => ({
        detect: () => ({ detections: [{ categories: [{ score: 0.96 }] }] }),
        detectForVideo: () => {
          calls += 1;
          if (calls <= 2) return { detections: [{ categories: [{ score: 0.95 }] }] };
          if (calls <= 6) return { detections: [{ categories: [{ score: 0.91 }] }, { categories: [{ score: 0.89 }] }] };
          return { detections: [] };
        },
        close: () => {}
      })
    };
  });

  await page.routeWebSocket('wss://uaenorth.stt.speech.microsoft.com/**', ws => ws.onMessage(() => {}));

  const seenEventIds = new Set();
  const recordedEvents = [];
  let current;

  await page.route('**/api/interviews**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/interviews', '');
    if (path === '/speech/status') {
      return route.fulfill({
        json: {
          configured: true,
          enabled: true,
          region: 'uaenorth',
          defaultVoiceId: 'en-US-JennyNeural',
          voices: [{ id: 'en-US-JennyNeural', name: 'Jenny', gender: 'female', style: 'Clear' }],
          quota: { limit: 600, remaining: 599, exhausted: false }
        }
      });
    }
    if (!path) return route.fulfill({ json: { sessions: [], nextCursor: null } });
    if (path.endsWith('/speech/token')) {
      return route.fulfill({ json: { token: 'mock-sts', region: 'uaenorth', endpoint: null, locale: 'en-US', expiresInSeconds: 540 } });
    }
    if (path.endsWith('/speech/tts')) {
      return route.fulfill({ status: 200, contentType: 'audio/wav', body: wav });
    }
    if (path === '/adaptive') {
      const body = req.postDataJSON();
      current = {
        ...body,
        id: 'proctored-coding-1',
        mode: 'adaptive',
        status: 'in_progress',
        answered: 0,
        state: 'awaiting_answer',
        deadline: new Date(Date.now() + 600000).toISOString(),
        lastQuestionId: '507f1f77bcf86cd799439022',
        question: {
          id: '507f1f77bcf86cd799439022',
          kind: 'coding',
          topic: 'algorithms',
          difficulty: 'easy',
          prompt: 'Find two numbers matching target.',
          problem: {
            id: 'alg-two-sum-v1',
            version: 1,
            title: 'Two Sum',
            difficulty: 'easy',
            languages: ['python', 'javascript', 'java', 'cpp'],
            publicTestCount: 2,
            privateTestCount: 3,
            starterCode: { python: 'def solve(nums, target):\n  return [0, 1]', javascript: 'function solve() {}', java: 'class Solution {}', cpp: '// cpp' },
            constraints: ['2 <= nums.length <= 10^4'],
            examples: [{ input: 'nums=[2,7], target=9', output: '[0,1]' }]
          }
        }
      };
      return route.fulfill({ status: 201, json: { session: current } });
    }
    if (path.endsWith('/proctoring/events')) {
      const body = req.postDataJSON();
      for (const ev of body.events || []) {
        if (!seenEventIds.has(ev.clientEventId)) {
          seenEventIds.add(ev.clientEventId);
          recordedEvents.push(ev);
        }
      }
      return route.fulfill({ json: { proctoring: { enabled: true, mode: 'proctored_practice', eventCounts: {}, coveragePercent: 100 } } });
    }
    if (path.endsWith('/code/submit')) {
      Object.assign(current, { answered: 1, state: 'ready_to_complete', question: null });
      return route.fulfill({ json: { session: current } });
    }
    if (path.endsWith('/complete')) {
      const counts = recordedEvents.reduce((acc, ev) => ({ ...acc, [ev.type]: (acc[ev.type] || 0) + 1 }), {});
      const completed = {
        ...current,
        status: 'completed',
        state: 'completed',
        completedAt: new Date().toISOString(),
        report: {
          answered: 1,
          score: 100,
          dimensions: {},
          coding: {
            problemsAttempted: 1,
            problemsSolved: 1,
            testsPassed: 3,
            testsTotal: 3,
            testScore: 100,
            dimensions: { reasoning: 100, complexity: 100, readability: 100, optimization: 100 },
            submissions: [{ problemId: 'alg-two-sum-v1', language: 'python', executionStatus: 'Accepted', passedCount: 3, totalCount: 3, testScore: 100 }]
          },
          monitoringSummary: {
            enabled: true,
            mode: 'proctored_practice',
            disclaimer: 'Monitoring signals are informational and never reduce technical marks.',
            coveragePercent: 100,
            activeMs: 4000,
            degradedMs: 0,
            totalMonitoredMs: 4000,
            interruptions: (counts.tab_hidden || 0) + (counts.window_blur || 0),
            degradedReasons: [],
            eventCounts: counts,
            timeline: recordedEvents.slice(0, 10).map(ev => ({ type: ev.type, occurredAt: ev.occurredAt, source: 'vision' })),
            recommendations: ['Keep only one face visible during practice.']
          },
          strengths: ['algorithms: Optimal hash map'],
          weaknesses: [],
          corrections: [],
          studyRecommendations: ['Explore 3Sum next.']
        }
      };
      return route.fulfill({ json: { session: completed } });
    }
    return route.fulfill({ json: { session: current } });
  });

  await page.goto('/#interviewer', { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/Enable voice mode/).check();
  await page.getByLabel(/Enable proctored practice mode/).check();
  await page.getByRole('button', { name: 'Run camera & mic readiness check' }).click();
  await expect(page.getByText('Single face ready')).toBeVisible();

  await page.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByLabel('Proctored practice monitor')).toBeVisible();
  await expect(page.locator('.interview-proctor-state')).toHaveText('Active', { timeout: 10000 });
  await expect(page.locator('.interview-voice-state')).toHaveText(/Speaking|Listening/, { timeout: 10000 });

  // Verify camera panel sits on the right without horizontal overflow, and Fullscreen mode works responsively
  const camBox = await page.getByLabel('Live local proctoring preview').boundingBox();
  const mainBox = await page.locator('.interview-room-main').boundingBox();
  const vp = page.viewportSize();
  expect(camBox).not.toBeNull();
  expect(mainBox).not.toBeNull();
  if (vp.width > 900) {
    expect(camBox.x).toBeGreaterThan(mainBox.x + mainBox.width - 5);
  } else {
    expect(camBox.x + camBox.width / 2).toBeGreaterThan(vp.width / 2);
  }
  await page.getByRole('button', { name: 'Fullscreen mode' }).click();
  await expect(page.locator('.interview-room.is-fullscreen')).toBeVisible();
  const fsBox = await page.locator('.interview-room.is-fullscreen').boundingBox();
  expect(fsBox.x).toBeLessThanOrEqual(1);
  expect(fsBox.y).toBeLessThanOrEqual(1);
  expect(fsBox.width).toBeGreaterThanOrEqual(vp.width - 2);
  expect(fsBox.height).toBeGreaterThanOrEqual(vp.height - 2);
  const overflowX = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(overflowX).toBe(true);
  await page.locator('.interview-room-head').getByRole('button', { name: 'Exit fullscreen' }).click();
  await expect(page.locator('.interview-room.is-fullscreen')).toHaveCount(0);

  // Wait for multiple_faces + face_absent CV transitions
  await expect.poll(() => recordedEvents.map(e => e.type), { timeout: 10000 }).toEqual(
    expect.arrayContaining(['multiple_faces', 'face_absent'])
  );

  // Coding editor paste & submit work smoothly alongside voice + proctoring
  const editor = page.getByLabel(/Solution editor/);
  await editor.dispatchEvent('paste');
  await page.getByRole('button', { name: 'Submit Solution' }).click();
  await expect(page.getByRole('button', { name: 'Finish and view report' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish and view report' }).click();

  await expect(page.getByRole('heading', { name: /Camera & browser signals/i })).toBeVisible();
  await expect(page.getByText(/never reduce technical marks/i)).toBeVisible();
  await expect(page.locator('.interview-score strong').first()).toContainText('100');

  // Verify camera & mic tracks are cleanly stopped on completion
  const liveTracksAfter = await page.evaluate(() => (window.__CODELENS_TEST_TRACKS__ || []).filter(t => t.readyState === 'live').length);
  expect(liveTracksAfter).toBe(0);
});

test('Phase 5A resume upload, preview edit, custom role, JD gap check, and non-coding report', async ({ page }) => {
  await premiumAccount(page, 'pro');
  let resumeProfile = null;
  let session = null;
  const starts = [];

  await page.route('**/api/interviews**', async route => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname.replace('/api/interviews', '');

    if (path === '/speech/status') return route.fulfill({ json: { configured: false, voices: [], quota: null } });
    if (path === '/types') {
      return route.fulfill({
        json: {
          types: [
            { id: 'warm_up', label: 'Warm-up', description: 'Introductory fundamentals.', supportsCoding: false },
            { id: 'technical', label: 'Technical', description: 'Role-specific internals.', supportsCoding: true },
            { id: 'hr', label: 'HR', description: 'Motivation and role fit.', supportsCoding: false },
            { id: 'behavioral', label: 'Behavioral', description: 'STAR situational prompts.', supportsCoding: false },
            { id: 'coding', label: 'Coding', description: 'Judge0 algorithmic problems.', supportsCoding: true },
            { id: 'resume_deep_dive', label: 'Resume Deep Dive', description: 'Projects & ownership.', supportsCoding: false },
            { id: 'mixed', label: 'Mixed', description: 'Balanced simulation.', supportsCoding: true }
          ],
          difficulties: ['easy', 'medium', 'hard', 'adaptive'],
          resumeLimits: { maxBytes: 5 * 1024 * 1024, maxPages: 12 }
        }
      });
    }
    if (!path) {
      return route.fulfill({ json: { sessions: session ? [{ ...session, createdAt: new Date().toISOString() }] : [], nextCursor: null } });
    }
    if (path === '/resume/latest') return route.fulfill({ json: { profile: resumeProfile } });
    if (path === '/resume/upload' && method === 'POST') {
      expect(req.headers()['x-resume-consent']).toBe('true');
      resumeProfile = {
        id: 'res-prof-1',
        fileName: decodeURIComponent(req.headers()['x-file-name'] || 'resume.pdf'),
        fileType: 'pdf',
        fileSizeBytes: 1200,
        editedByUser: false,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        profile: {
          headline: 'Backend Developer building Node services',
          levelSignal: 'intermediate',
          yearsEstimate: 2,
          skills: [{ name: 'Node.js', inferred: false }, { name: 'PostgreSQL', inferred: false }],
          projects: [{
            title: 'StreamLedger',
            stack: ['Node.js', 'Redis'],
            summary: 'Idempotent webhook processor',
            contribution: 'Implemented Redis leases',
            sourceEvidence: 'Project: StreamLedger',
            inferred: false
          }],
          education: [{ degree: 'B.Tech', field: 'CS', yearOrStatus: '2024' }],
          experience: []
        }
      };
      return route.fulfill({ status: 201, json: { profile: resumeProfile, deduplicated: false } });
    }
    if (path === '/resume/res-prof-1' && method === 'PATCH') {
      const body = req.postDataJSON();
      resumeProfile = {
        ...resumeProfile,
        editedByUser: true,
        profile: { ...resumeProfile.profile, ...body }
      };
      return route.fulfill({ json: { profile: resumeProfile } });
    }
    if (path === '/resume/res-prof-1' && method === 'DELETE') {
      resumeProfile = null;
      return route.fulfill({ json: { deleted: true } });
    }
    if (path === '/adaptive' && method === 'POST') {
      const body = req.postDataJSON();
      starts.push(body);
      expect(body.interviewMode).toBe('resume');
      expect(body.interviewType).toBe('resume_deep_dive');
      expect(body.includeCoding).toBe(false);
      expect(body.customRole).toBe('Platform Engineer');
      expect(body.targetCompany).toBe('Stripe');
      session = {
        id: 'phase5a-sess',
        mode: 'adaptive',
        status: 'in_progress',
        state: 'awaiting_answer',
        role: 'custom',
        customRole: 'Platform Engineer',
        targetCompany: 'Stripe',
        interviewMode: 'resume',
        interviewType: 'resume_deep_dive',
        experienceLevel: 'intermediate',
        difficulty: 'adaptive',
        durationMinutes: 10,
        includeCoding: false,
        answered: 0,
        deadline: new Date(Date.now() + 600000).toISOString(),
        lastQuestionId: 'q-res-1',
        question: {
          id: 'q-res-1',
          kind: 'open',
          subType: 'resume_deep_dive',
          targetProject: 'StreamLedger',
          topic: 'systems',
          difficulty: 'medium',
          prompt: 'How did you guarantee atomic webhook processing in StreamLedger?'
        }
      };
      return route.fulfill({ status: 201, json: { session } });
    }
    if (path.endsWith('/answers') && method === 'PUT') {
      session = { ...session, answered: 1, state: 'ready_to_complete', question: null };
      return route.fulfill({ json: { session } });
    }
    if (path.endsWith('/complete') && method === 'POST') {
      session = {
        ...session,
        status: 'completed',
        state: 'completed',
        completedAt: new Date().toISOString(),
        report: {
          interviewMode: 'resume',
          interviewType: 'resume_deep_dive',
          targetRole: 'Platform Engineer',
          targetCompany: 'Stripe',
          completionReason: 'partial',
          answered: 1,
          plannedQuestions: 3,
          score: 84,
          scoreBreakdown: 'Weighted AI rubric score across 1 answered turn.',
          dimensions: { technical_ownership: 88, architecture_decisions: 80, depth: 85, impact_clarity: 83 },
          strengths: ['StreamLedger: Clear atomic idempotency boundary'],
          weaknesses: ['Discuss Redis lease expiry corner cases'],
          corrections: ['Use fencing tokens on lease renewal'],
          studyRecommendations: ['Review distributed locks'],
          resumeUnderstanding: {
            assessedTurns: 1,
            ownershipScore: 88,
            projectsDiscussed: ['StreamLedger'],
            summary: 'Demonstrated strong ownership of StreamLedger idempotency guarantees.'
          },
          jdGapAnalysis: {
            matchedSkills: ['Node.js', 'PostgreSQL'],
            gapSkills: ['Kafka', 'Kubernetes'],
            recommendation: 'Build a hands-on exercise covering Kafka.'
          },
          questionFeedback: [{
            kind: 'open',
            subType: 'resume_deep_dive',
            topic: 'systems',
            difficulty: 'medium',
            prompt: 'How did you guarantee atomic webhook processing in StreamLedger?',
            answered: true,
            score: 84,
            dimensions: { technical_ownership: 88, architecture_decisions: 80 }
          }],
          learningResources: [{ hash: 'career', title: 'Career Goals & Roadmap', description: 'Track target role milestones.' }]
        }
      };
      return route.fulfill({ json: { session } });
    }
    return route.fulfill({ json: { session } });
  });

  await page.goto('/#interviewer', { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/Resume-based/i).check();
  await page.getByLabel(/I consent to extract structured skills/i).check();

  const fileInput = page.locator('.interview-upload-btn input[type="file"]');
  await fileInput.setInputFiles({
    name: 'asha-resume.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')
  });

  await expect(page.getByText('StreamLedger', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit parsed details' }).click();
  await page.getByLabel('Candidate headline').fill('Senior Platform & Backend Engineer');
  await page.getByRole('button', { name: 'Save resume edits' }).click();
  await expect(page.getByText('Senior Platform & Backend Engineer')).toBeVisible();

  await page.getByLabel('Target role').selectOption('custom');
  await page.getByLabel('Custom target role').fill('Platform Engineer');
  await page.getByLabel(/Target company/i).fill('Stripe');
  await page.getByLabel(/Job description/i).fill('Looking for Node.js, PostgreSQL, Kafka, and Kubernetes experience.');
  await page.getByLabel('Difficulty').selectOption('adaptive');
  await expect(page.getByText(/coding sandbox is disabled/i)).toBeVisible();

  await page.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByText(/Project: StreamLedger/)).toBeVisible();
  await expect(page.getByRole('heading', { name: /How did you guarantee atomic webhook processing/i })).toBeVisible();
  await expect(page.getByLabel(/Solution editor/)).toHaveCount(0);

  await page.getByLabel('Your answer').fill('Used PostgreSQL unique idempotency keys paired with Redis leases.');
  await page.getByRole('button', { name: 'Submit answer' }).click();
  await page.getByRole('button', { name: 'Finish and view report' }).click();

  await expect(page.locator('.interview-report').getByText('Platform Engineer @ Stripe', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Project depth & ownership/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Job description skill-gap check/i })).toBeVisible();
  await expect(page.locator('.interview-chip.is-gap', { hasText: 'Kafka' })).toBeVisible();

  // Verify returning to Dashboard allows explicit deletion of resume data
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.getByLabel(/Resume-based/i).check();
  await page.getByRole('button', { name: 'Delete resume data' }).click();
  await expect(page.getByText(/Structured resume profile deleted/i)).toBeVisible();
});
