export const INTERVIEW_TYPES = Object.freeze({
  warm_up: Object.freeze({
    id: 'warm_up',
    label: 'Warm-up',
    description: 'Supportive introductory and core fundamentals with gentle guidance.',
    supportsCoding: false,
    defaultSubTypes: ['warm_up'],
    dimensions: ['clarity', 'reasoning', 'depth', 'correctness']
  }),
  technical: Object.freeze({
    id: 'technical',
    label: 'Technical',
    description: 'Role-specific concepts, internals, practical engineering, and trade-offs.',
    supportsCoding: true,
    defaultSubTypes: ['technical'],
    dimensions: ['correctness', 'depth', 'reasoning', 'clarity']
  }),
  hr: Object.freeze({
    id: 'hr',
    label: 'HR',
    description: 'Motivation, career goals, collaboration, and workplace professionalism.',
    supportsCoding: false,
    defaultSubTypes: ['hr'],
    dimensions: ['communication', 'motivation', 'professionalism', 'role_fit']
  }),
  behavioral: Object.freeze({
    id: 'behavioral',
    label: 'Behavioral',
    description: 'Situational prompts assessed with a structured STAR rubric.',
    supportsCoding: false,
    defaultSubTypes: ['behavioral'],
    dimensions: ['situation', 'task', 'action', 'result']
  }),
  coding: Object.freeze({
    id: 'coding',
    label: 'Coding',
    description: 'Multi-language algorithmic problems verified via Judge0 test suites.',
    supportsCoding: true,
    defaultSubTypes: ['coding', 'technical'],
    dimensions: ['reasoning', 'complexity', 'readability', 'optimization']
  }),
  resume_deep_dive: Object.freeze({
    id: 'resume_deep_dive',
    label: 'Resume Deep Dive',
    description: 'Project decisions, ownership, implementation details, and outcomes.',
    supportsCoding: false,
    defaultSubTypes: ['resume_deep_dive'],
    dimensions: ['technical_ownership', 'architecture_decisions', 'depth', 'impact_clarity']
  }),
  mixed: Object.freeze({
    id: 'mixed',
    label: 'Mixed',
    description: 'Balanced simulation across technical, resume, behavioral, and coding.',
    supportsCoding: true,
    defaultSubTypes: ['technical', 'resume_deep_dive', 'coding', 'behavioral'],
    dimensions: ['correctness', 'depth', 'reasoning', 'clarity']
  })
});

export const INTERVIEW_TYPE_IDS = Object.freeze(Object.keys(INTERVIEW_TYPES));
export const INTERVIEW_MODES = Object.freeze(['topic', 'resume']);
export const ADAPTIVE_DIFFICULTIES = Object.freeze(['easy', 'medium', 'hard', 'adaptive']);

export const QUESTION_STARTERS = Object.freeze(
  'How, What, Why, When, Which, Describe, Tell, Walk, Explain, Suppose, Design'
);

export const TYPE_STRATEGIES = Object.freeze({
  warm_up: {
    question: 'Ask one supportive introductory or foundational question matching the role/experience. Keep tone encouraging and allow practical framing. Start with How/What/Why/Tell/Walk/Explain and end in ? (<=380 chars).',
    grading: 'Grade supportively on clarity, reasoning, depth, correctness (0-4). Include a constructive hint/recommendation (<=220 chars).'
  },
  technical: {
    question: 'Ask one focused role-specific technical question about real-world concepts, trade-offs, or debugging. Start with How/What/Why/When/Which/Explain and end in ? (<=380 chars).',
    grading: 'Grade rigorously on correctness, depth, reasoning, clarity (0-4). Highlight factual gaps and practical next steps (<=220 chars).'
  },
  hr: {
    question: 'Ask one professional HR question about motivation, learning mindset, teamwork, or role goals. Never ask about age, gender, religion, marital status, health, ethnicity, or salary history. End in ? (<=380 chars).',
    grading: 'Grade on communication, motivation, professionalism, role_fit (0-4). Focus on coherence, self-awareness, and alignment (<=220 chars).'
  },
  behavioral: {
    question: 'Ask one concise STAR-style situational/behavioral question about conflict resolution, ownership, failure recovery, or deadlines (<=320 chars).',
    grading: 'Grade using the STAR rubric across situation, task, action, result (0-4). Note which STAR element was strong or missing (<=220 chars).'
  },
  resume_deep_dive: {
    question: 'Ask one targeted, concise deep-dive question about a specific project or skill listed in the candidate profile: individual contribution, technical decision, debugging, or measurable outcome. Never assume unstated skills (<=320 chars).',
    grading: 'Grade on technical_ownership, architecture_decisions, depth, impact_clarity (0-4). Probe vague "we" claims vs verified individual ownership (<=220 chars).'
  }
});

export function getInterviewTypeConfig(typeId = 'technical') {
  return INTERVIEW_TYPES[typeId] || INTERVIEW_TYPES.technical;
}

export function getTurnDimensions(subType = 'technical', kind = 'conceptual') {
  if (kind === 'coding') return INTERVIEW_TYPES.coding.dimensions;
  return (INTERVIEW_TYPES[subType] || INTERVIEW_TYPES.technical).dimensions;
}

export function initialDifficultyFromSetting(difficulty, experienceLevel = 'intermediate') {
  if (difficulty !== 'adaptive') return difficulty || 'medium';
  if (experienceLevel === 'beginner') return 'easy';
  if (experienceLevel === 'advanced') return 'hard';
  return 'medium';
}
