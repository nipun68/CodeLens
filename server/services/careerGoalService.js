import { saasStore } from '../models/index.js';
import { getSubscriptionStatus } from './entitlementService.js';

export const CAREER_GOALS_CATALOG = {
  'software-engineer-intern': {
    id: 'software-engineer-intern',
    title: 'Software Engineer Intern',
    summary: 'Core data structures, clean coding, debugging fundamentals, and foundational system fluency.',
    coreTopics: ['Arrays & Strings', 'Hash Maps & Sets', 'Stacks & Queues', 'Linked Lists', 'Recursion & Trees', 'Big-O Complexity', 'Git & Debugging'],
    dsaFocus: ['Two Pointers', 'Sliding Window', 'BFS / DFS Basics', 'Binary Search', 'Hash Table Lookups'],
    projects: [
      { title: 'Interactive Algorithm Trace Notebook', stack: 'JavaScript / Python', outcome: 'Demonstrates step-by-step state reasoning and test coverage.' },
      { title: 'CLI Task & Log Analyzer', stack: 'Node.js or Python', outcome: 'Shows file parsing, data structures, and error handling.' }
    ],
    interviewQuestions: [
      'When would you choose a Hash Table over a sorted Array?',
      'Trace BFS vs DFS on a binary tree and compare memory usage.',
      'How do you debug an off-by-one bug in binary search?'
    ]
  },
  'backend-developer': {
    id: 'backend-developer',
    title: 'Backend Developer',
    summary: 'APIs, database modeling, concurrency, authentication, reliability, and payment/webhook safety.',
    coreTopics: ['REST API Design', 'Authentication & JWT', 'Database Indexing & Transactions', 'Rate Limiting & Caching', 'Queues & Async Jobs', 'Graphs & Trees', 'Testing & Observability'],
    dsaFocus: ['Graphs & Shortest Path', 'Heaps / Priority Queues', 'Hash Maps & LRU Cache', 'Intervals & Scheduling', 'Concurrency Patterns'],
    projects: [
      { title: 'Idempotent Webhook & Order Ledger Service', stack: 'Node.js / Express / MongoDB', outcome: 'Demonstrates HMAC verification, atomic state transitions, and deduplication.' },
      { title: 'Rate-Limited Code Execution Proxy', stack: 'Express / Redis or MongoDB', outcome: 'Demonstrates bounded timeouts, input validation, and structured errors.' }
    ],
    interviewQuestions: [
      'How do you guarantee webhook idempotency under concurrent retries?',
      'Explain how database indexes speed up reads and slow down writes.',
      'Design an LRU Cache using a Hash Map and Doubly Linked List in O(1).'
    ]
  },
  'ai-ml-engineer': {
    id: 'ai-ml-engineer',
    title: 'AI/ML Engineer',
    summary: 'Applied LLM engineering, retrieval grounding, Python data pipelines, evaluation, and scalable inference APIs.',
    coreTopics: ['Python & NumPy Fluency', 'Prompt & Context Engineering', 'Retrieval & Grounding (RAG)', 'LLM Evaluation & Guardrails', 'API Latency & Token Cost Control', 'Graphs & Search Trees'],
    dsaFocus: ['Graphs & DAGs', 'Heaps (Top-K Retrieval)', 'Dynamic Programming', 'String & Token Processing', 'Matrix Operations'],
    projects: [
      { title: 'Grounded Documentation Q&A Service with Citation Checks', stack: 'Python / Node.js / Azure AI', outcome: 'Shows retrieval, prompt-injection defense, and token/cost telemetry.' },
      { title: 'Automated LLM Output Evaluator', stack: 'Python', outcome: 'Measures latency, refusal accuracy, and structured JSON adherence.' }
    ],
    interviewQuestions: [
      'How do you prevent prompt injection and hallucinated claims in a grounded assistant?',
      'Explain Top-K selection using a min-heap vs sorting.',
      'How do you design retry/backoff and token budgets for external model APIs?'
    ]
  },
  'data-science-intern': {
    id: 'data-science-intern',
    title: 'Data Science Intern',
    summary: 'Python data manipulation, probability, SQL/aggregation logic, visualization, and clean experimentation.',
    coreTopics: ['Python Data Structures', 'Descriptive Statistics & Probability', 'SQL & Aggregation', 'Data Cleaning & Validation', 'Feature Engineering', 'Experiment Evaluation'],
    dsaFocus: ['Arrays & Prefix Sums', 'Sorting & Grouping', 'Hash Maps (Frequency Counting)', 'Sliding Window Metrics', 'Trees & Splits'],
    projects: [
      { title: 'Cohort Retention & Funnel Explorer', stack: 'Python / SQL', outcome: 'Shows reproducible data cleaning and cohort metrics.' },
      { title: 'A/B Test Significance Calculator', stack: 'Python', outcome: 'Demonstrates hypothesis testing and clear visual interpretation.' }
    ],
    interviewQuestions: [
      'How do you handle missing values and outliers without leaking test data?',
      'Compute a rolling 7-day average efficiently using a sliding window.',
      'What is the difference between precision, recall, and F1 score?'
    ]
  },
  'machine-learning-engineer': {
    id: 'machine-learning-engineer',
    title: 'Machine Learning Engineer',
    summary: 'End-to-end model training, feature stores, production serving, latency budgets, and algorithmic optimization.',
    coreTopics: ['Python Optimization', 'Supervised & Unsupervised Algorithms', 'Model Serving & Batching', 'Feature Pipelines', 'Vector Search & Ranking', 'Distributed Systems Basics'],
    dsaFocus: ['Graphs & Tensors', 'Heaps & Beam Search', 'Dynamic Programming', 'Divide & Conquer', 'Space-Time Tradeoffs'],
    projects: [
      { title: 'Low-Latency Ranking & Top-K Inference Service', stack: 'Python / FastAPI or Node', outcome: 'Highlights batching, caching, and SLA monitoring.' },
      { title: 'Reproducible Training & Drift Monitor', stack: 'Python', outcome: 'Demonstrates deterministic seeds, metrics logging, and alerts.' }
    ],
    interviewQuestions: [
      'Compare beam search with greedy decoding using a priority queue.',
      'How do you detect training-serving skew in production?',
      'Explain time/space complexity of k-nearest neighbors and how approximate search helps.'
    ]
  },
  custom: {
    id: 'custom',
    title: 'Custom Career Goal',
    summary: 'Tailored coding practice, DSA fundamentals, and structured weekly milestones for your target role.',
    coreTopics: ['Core Language Fluency', 'Data Structures & Algorithms', 'Debugging & Testing', 'System & API Design', 'Technical Communication'],
    dsaFocus: ['Arrays & Hash Maps', 'Stacks & Queues', 'Trees & Graphs', 'Complexity Analysis'],
    projects: [
      { title: 'End-to-End Portfolio Application', stack: 'Your chosen stack', outcome: 'Demonstrates tests, clean architecture, and documentation.' }
    ],
    interviewQuestions: [
      'Walk through a bug you diagnosed systematically using traces or logs.',
      'Explain the time and space complexity of your recent solution.'
    ]
  }
};

export const DISCLAIMER_NOTE =
  'Career Goal Mode provides structured learning roadmaps and practice recommendations based on your inputs. CodeLens does not guarantee job placement, interview selection, or hiring outcomes.';

function buildInitialModules(template, experienceLevel = 'beginner') {
  return template.coreTopics.map((topic, idx) => ({
    id: `mod-${idx + 1}`,
    title: topic,
    completed: false,
    recommendedDifficulty: experienceLevel === 'advanced' ? 'medium-hard' : experienceLevel === 'intermediate' ? 'medium' : 'easy-medium'
  }));
}

function buildInitialObjectives(template) {
  return [
    { id: 'wk-1', title: `Complete 2 code-traced drills on ${template.dsaFocus[0] || 'Arrays'}`, completed: false },
    { id: 'wk-2', title: `Analyze time & space complexity on 3 Studio snippets`, completed: false },
    { id: 'wk-3', title: `Practice 1 mock interview prompt for ${template.title}`, completed: false },
    { id: 'wk-4', title: `Document a learning reflection in Daily Check-in`, completed: false }
  ];
}

export async function getOrInitCareerGoal(account) {
  let goal = await saasStore.getLearningGoal(account._id);
  const sub = await getSubscriptionStatus(account);
  const features = sub.planConfig.entitlements;

  if (!goal) {
    const template = CAREER_GOALS_CATALOG['software-engineer-intern'];
    goal = await saasStore.upsertLearningGoal(account._id, {
      targetRole: template.id,
      customRoleTitle: '',
      experienceLevel: 'beginner',
      skillAssessment: { completed: false, scores: {}, lastAssessedAt: null },
      roadmapModules: buildInitialModules(template, 'beginner'),
      weeklyObjectives: buildInitialObjectives(template),
      weakTopics: [],
      practiceHistory: [],
      projectRecommendations: template.projects
    });
  }

  const template = CAREER_GOALS_CATALOG[goal.targetRole] || CAREER_GOALS_CATALOG.custom;
  return {
    ...goal,
    roleTitle: goal.targetRole === 'custom' && goal.customRoleTitle ? goal.customRoleTitle : template.title,
    roleSummary: template.summary,
    dsaFocus: template.dsaFocus,
    interviewQuestions: features.interviewPrepAdvanced ? template.interviewQuestions : template.interviewQuestions.slice(0, 1),
    companyGoalModeAvailable: features.companyGoalMode,
    analyticsAvailable: features.learningAnalytics,
    disclaimer: DISCLAIMER_NOTE,
    catalog: Object.values(CAREER_GOALS_CATALOG).map(g => ({
      id: g.id,
      title: g.title,
      summary: g.summary
    }))
  };
}

export async function updateCareerGoalSelection(account, { targetRole, customRoleTitle = '', experienceLevel = 'beginner' }) {
  const validRole = CAREER_GOALS_CATALOG[targetRole] ? targetRole : 'custom';
  const validLevel = ['beginner', 'intermediate', 'advanced'].includes(experienceLevel) ? experienceLevel : 'beginner';
  const template = CAREER_GOALS_CATALOG[validRole];

  await saasStore.upsertLearningGoal(account._id, {
    targetRole: validRole,
    customRoleTitle: validRole === 'custom' ? String(customRoleTitle || 'Custom Engineering Role').slice(0, 80) : '',
    experienceLevel: validLevel,
    roadmapModules: buildInitialModules(template, validLevel),
    weeklyObjectives: buildInitialObjectives(template),
    projectRecommendations: template.projects
  });

  return getOrInitCareerGoal(account);
}

export async function submitSkillAssessment(account, { scores = {} }) {
  const current = await getOrInitCareerGoal(account);
  const normalizedScores = {};
  const weakTopics = [];

  for (const [topic, rawScore] of Object.entries(scores || {})) {
    const score = Math.max(0, Math.min(100, Number(rawScore) || 0));
    normalizedScores[String(topic).slice(0, 60)] = score;
    if (score < 60) {
      weakTopics.push(String(topic).slice(0, 60));
    }
  }

  await saasStore.upsertLearningGoal(account._id, {
    skillAssessment: {
      completed: true,
      scores: normalizedScores,
      lastAssessedAt: new Date().toISOString()
    },
    weakTopics
  });

  return getOrInitCareerGoal(account);
}

export async function toggleCareerObjective(account, objectiveId, kind = 'weekly') {
  const goal = await saasStore.getLearningGoal(account._id);
  if (!goal) return getOrInitCareerGoal(account);

  if (kind === 'module') {
    const roadmapModules = (goal.roadmapModules || []).map(m =>
      m.id === objectiveId ? { ...m, completed: !m.completed } : m
    );
    await saasStore.upsertLearningGoal(account._id, { roadmapModules });
  } else {
    const weeklyObjectives = (goal.weeklyObjectives || []).map(o =>
      o.id === objectiveId ? { ...o, completed: !o.completed } : o
    );
    await saasStore.upsertLearningGoal(account._id, { weeklyObjectives });
  }

  return getOrInitCareerGoal(account);
}

export default {
  CAREER_GOALS_CATALOG,
  DISCLAIMER_NOTE,
  getOrInitCareerGoal,
  updateCareerGoalSelection,
  submitSkillAssessment,
  toggleCareerObjective
};
