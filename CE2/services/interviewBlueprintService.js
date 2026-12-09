import { CAREER_GOALS_CATALOG } from './careerGoalService.js';
import { getInterviewTypeConfig, initialDifficultyFromSetting } from './interviewTypes.js';

const KNOWN_TECH_TERMS = [
  'JavaScript', 'TypeScript', 'Python', 'Java', 'C++', 'C#', 'Go', 'Rust', 'SQL',
  'React', 'Next.js', 'Angular', 'Vue', 'Node.js', 'Express', 'FastAPI', 'Django', 'Spring Boot',
  'MongoDB', 'PostgreSQL', 'MySQL', 'Redis', 'Kafka', 'Docker', 'Kubernetes', 'AWS', 'Azure', 'GCP',
  'REST', 'GraphQL', 'gRPC', 'Microservices', 'Caching', 'Indexing', 'Transactions', 'CI/CD',
  'Testing', 'Playwright', 'PyTorch', 'TensorFlow', 'Scikit-learn', 'LLM', 'RAG', 'Transformers',
  'Data Structures', 'Algorithms', 'Dynamic Programming', 'Graphs', 'System Design', 'Security', 'OAuth', 'JWT'
];

export function resolveRoleLabel(role, customRole, sanitize) {
  if (role === 'custom' && customRole) return sanitize(customRole).slice(0, 100);
  if (role && Object.hasOwn(CAREER_GOALS_CATALOG, role)) return CAREER_GOALS_CATALOG[role].title;
  return 'Technical Candidate';
}

export function extractJdSummary(jobDescription = '', resumeSkills = [], roleCatalogEntry = null, sanitize = s => s) {
  const cleanJd = sanitize(String(jobDescription || '')).slice(0, 4000);
  if (!cleanJd) {
    return { hasJd: false, requiredSkills: [], matchedSkills: [], gapSkills: [] };
  }
  const jdLower = cleanJd.toLowerCase();
  const candidates = [...new Set([
    ...KNOWN_TECH_TERMS,
    ...(roleCatalogEntry?.coreTopics || []),
    ...(roleCatalogEntry?.dsaFocus || [])
  ])];

  const requiredSkills = [];
  for (const term of candidates) {
    const escaped = term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    if (re.test(jdLower)) requiredSkills.push(term);
    if (requiredSkills.length >= 12) break;
  }

  const resumeLower = new Set(resumeSkills.map(s => String(s || '').toLowerCase()));
  const matchedSkills = [];
  const gapSkills = [];
  for (const req of requiredSkills) {
    const rl = req.toLowerCase();
    const matched = [...resumeLower].some(rs => rs === rl || rs.includes(rl) || rl.includes(rs));
    if (matched) matchedSkills.push(req);
    else gapSkills.push(req);
  }

  return {
    hasJd: true,
    requiredSkills: requiredSkills.slice(0, 10),
    matchedSkills: matchedSkills.slice(0, 10),
    gapSkills: gapSkills.slice(0, 8)
  };
}

export function buildMixedSchedule({ limit, interviewMode, includeCoding, hasProjects }) {
  const schedule = [];
  const codingIndex = includeCoding ? (limit <= 2 ? 0 : 1) : -1;
  for (let i = 0; i < limit; i += 1) {
    if (i === codingIndex) {
      schedule.push('coding');
    } else if (i === 0) {
      schedule.push(interviewMode === 'resume' && hasProjects ? 'resume_deep_dive' : 'technical');
    } else if (hasProjects && i === 2 && !schedule.includes('resume_deep_dive')) {
      schedule.push('resume_deep_dive');
    } else if (i === limit - 1 && limit >= 3) {
      schedule.push('behavioral');
    } else {
      schedule.push('technical');
    }
  }
  return schedule;
}

export function buildInterviewBlueprint({
  interviewMode = 'topic',
  interviewType = 'technical',
  role,
  customRole = '',
  targetCompany = '',
  jobDescription = '',
  experienceLevel = 'intermediate',
  difficulty = 'medium',
  includeCoding = false,
  topics = ['algorithms'],
  resumeDoc = null,
  plannedTurns = 3,
  sanitize = s => String(s || '').trim()
}) {
  const roleCatalog = role && Object.hasOwn(CAREER_GOALS_CATALOG, role) ? CAREER_GOALS_CATALOG[role] : null;
  const roleLabel = resolveRoleLabel(role, customRole, sanitize);
  const typeCfg = getInterviewTypeConfig(interviewType);
  const effectiveCoding = typeCfg.supportsCoding && (interviewType === 'coding' || Boolean(includeCoding));

  const profile = resumeDoc?.profile || null;
  const skills = (profile?.skills || [])
    .slice()
    .sort((a, b) => Number(Boolean(a.inferred)) - Number(Boolean(b.inferred)))
    .map(s => s.name)
    .filter(Boolean)
    .slice(0, 12);

  const projects = (profile?.projects || []).slice(0, 4).map(p => ({
    title: p.title,
    stack: (p.stack || []).slice(0, 5),
    summary: String(p.summary || '').slice(0, 140),
    contribution: String(p.contribution || '').slice(0, 140)
  }));

  const experience = (profile?.experience || []).slice(0, 3).map(e => ({
    roleTitle: e.roleTitle,
    domain: e.domain,
    highlight: (e.highlights || [])[0] || ''
  }));

  const educationSummary = profile?.education?.[0]
    ? [profile.education[0].degree, profile.education[0].field, profile.education[0].yearOrStatus].filter(Boolean).join(' · ').slice(0, 120)
    : '';

  const jdSummary = extractJdSummary(jobDescription, skills, roleCatalog, sanitize);

  const turnPlan = interviewType === 'mixed'
    ? buildMixedSchedule({
        limit: plannedTurns,
        interviewMode,
        includeCoding: effectiveCoding,
        hasProjects: projects.length > 0
      })
    : interviewType === 'coding'
      ? Array.from({ length: plannedTurns }, (_, i) => (i === 0 ? 'coding' : 'technical'))
      : Array.from({ length: plannedTurns }, () => interviewType);

  return {
    roleLabel,
    experienceLevel,
    startingDifficulty: initialDifficultyFromSetting(difficulty, experienceLevel),
    company: targetCompany ? sanitize(targetCompany).slice(0, 80) : null,
    interviewMode,
    interviewType,
    topics,
    skills,
    projects,
    experience,
    educationSummary,
    headline: profile?.headline ? String(profile.headline).slice(0, 140) : null,
    jdSummary,
    turnPlan
  };
}
