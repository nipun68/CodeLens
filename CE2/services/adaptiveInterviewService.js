import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { InterviewSession } from '../models/interviewModels.js';
import { reserveSharedAiQuotaSlot, finalizeSharedAiQuotaSlot } from './aiQuotaService.js';
import { cleanInterviewText, codingInference, finalReport, interviewInference, planNext, turnLimit } from './interviewAssessment.js';
import { getCodingProblemById, publicCodingProblem } from './interviewCodingProblems.js';
import { runPrivateCodingTests, runPublicCodingTests, validateCodingInput } from './interviewCodingService.js';
import { publicProctoringSummary } from './interviewProctoringService.js';

const error = (status, message, code) => Object.assign(new Error(message), { status, code, expose: true });
const conflict = () => error(409, 'Interview changed or is processing; refresh and retry.', 'INTERVIEW_CONFLICT');
const identity = s => ({ _id: s._id, userId: s.userId, mode: 'adaptive', expiresAt: { $gt: new Date() } });
const available = () => ({ $or: [{ lease: null }, { 'lease.until': { $lte: new Date() } }] });
const finished = s => s.deadline <= new Date() || s.answerRevision >= turnLimit(s);

function formatActiveQuestion(turn) {
  if (!turn) return null;
  if (turn.kind === 'coding') {
    const problem = getCodingProblemById(turn.problemId);
    return {
      id: turn._id,
      kind: 'coding',
      subType: turn.subType || 'coding',
      topic: turn.topic,
      difficulty: turn.difficulty,
      prompt: turn.prompt,
      problem: publicCodingProblem(problem)
    };
  }
  return {
    id: turn._id,
    kind: 'conceptual',
    subType: turn.subType || 'technical',
    ...(turn.targetProject && { targetProject: turn.targetProject }),
    topic: turn.topic,
    prompt: turn.prompt
  };
}

export function adaptiveDetail(s) {
  const last = s.turns.at(-1);
  const ended = s.status === 'completed';
  const current = !ended && !finished(s) && last && !last.assessment;
  const proctoring = (s.proctoring?.enabled || (s.proctoring?.readiness?.cameraPermission && s.proctoring.readiness.cameraPermission !== 'skipped'))
    ? publicProctoringSummary(s.proctoring)
    : undefined;
  return {
    id: s._id, mode: s.mode,
    interviewMode: s.interviewMode || 'topic',
    interviewType: s.interviewType || 'technical',
    includeCoding: Boolean(s.includeCoding),
    role: s.role,
    ...(s.customRole && { customRole: s.customRole }),
    ...(s.targetCompany && { targetCompany: s.targetCompany }),
    ...(s.resumeProfileId && { hasResume: true }),
    topics: s.topics, experienceLevel: s.experienceLevel,
    difficulty: s.difficulty, durationMinutes: s.durationMinutes, status: s.status, deadline: s.deadline,
    answered: s.answerRevision, lastQuestionId: last?._id ?? null,
    state: ended ? 'completed' : finished(s) ? 'ready_to_complete' : current ? 'awaiting_answer' : 'awaiting_question',
    question: current ? formatActiveQuestion(last) : null,
    ...(proctoring && { proctoring }),
    ...(ended && { completedAt: s.completedAt, expiresAt: s.expiresAt, report: s.report })
  };
}

async function assertTransactionalMongo() {
  const topology = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!topology.setName && topology.msg !== 'isdbgrid') {
    throw error(503, 'Adaptive interviews require transaction-capable MongoDB.', 'INTERVIEW_STORAGE');
  }
}

// Never hold a DB transaction open during inference or execution. Both the claim and
// the counter reservation expire if a worker dies. A stale worker cannot publish.
async function runWithLeaseAndQuota(s, work, makeUpdate, { requireActiveDeadline = true } = {}) {
  const lease = { token: randomUUID(), until: new Date(Date.now() + 120000) };
  const claim = await InterviewSession.updateOne({
    ...identity(s), revision: s.revision, status: 'in_progress', deadline: { $gt: new Date() }, ...available()
  }, { $set: { lease } });
  if (!claim.modifiedCount) throw conflict();
  const filter = { ...identity(s), 'lease.token': lease.token };
  let reservation;
  try {
    await assertTransactionalMongo();
    reservation = await reserveSharedAiQuotaSlot(s.userId, 'interviewer', { lease });
    if (reservation.tier === 'free') throw error(403, 'Premium interview entitlement required.', 'FEATURE_LOCKED');
    const result = await work(reservation.tier);
    const update = makeUpdate(result);
    return await mongoose.connection.transaction(async session => {
      const now = new Date();
      const updated = await InterviewSession.findOneAndUpdate({
        ...filter, expiresAt: { $gt: now }, 'lease.until': { $gt: now },
        ...(requireActiveDeadline && { deadline: { $gt: now } })
      }, { ...update, $inc: { revision: 1, ...update.$inc }, $unset: { lease: 1 } }, { new: true, session }).lean();
      if (!updated || !await finalizeSharedAiQuotaSlot(reservation, { ...result.usage, success: true, session })) throw conflict();
      return updated;
    }, { writeConcern: { w: 'majority' } });
  } catch (err) {
    try {
      await finalizeSharedAiQuotaSlot(reservation, { success: false });
    } finally {
      await InterviewSession.updateOne(filter, { $unset: { lease: 1 } });
    }
    throw err;
  }
}

async function runTurn(s, plan, answer, makeUpdate) {
  return runWithLeaseAndQuota(
    s,
    async tier => {
      try {
        return await interviewInference(s, plan, answer, tier, AbortSignal.timeout(100000));
      } catch (err) {
        if (err.code === 'INTERVIEW_INVALID_RESPONSE') throw err;
        throw error(err.status === 429 ? 429 : 503, 'Interview provider unavailable. Retry this turn.', 'INTERVIEW_PROVIDER');
      }
    },
    result => makeUpdate(result.value),
    { requireActiveDeadline: answer === undefined }
  );
}

export async function nextQuestion(s, afterId) {
  // The predecessor, not a process-local key, identifies this generation forever.
  const index = afterId === null ? -1 : s.turns.findIndex(t => String(t._id) === afterId);
  if (afterId !== null && index < 0) throw error(404, 'Question not found.');
  if (s.turns.length > index + 1) return s;
  if (s.status !== 'in_progress' || finished(s) || (index >= 0 && !s.turns[index].assessment)) throw conflict();
  const plan = planNext(s);
  if (plan.kind === 'coding') {
    const problem = getCodingProblemById(plan.problemId);
    if (!problem) throw error(503, 'Coding problem bank unavailable.', 'INTERVIEW_STORAGE');
    const updated = await InterviewSession.findOneAndUpdate({
      ...identity(s), revision: s.revision, status: 'in_progress', deadline: { $gt: new Date() }, ...available()
    }, {
      $push: {
        turns: {
          kind: 'coding',
          subType: plan.subType || 'coding',
          topic: plan.topic,
          difficulty: plan.difficulty,
          probe: null,
          problemId: problem.id,
          problemVersion: problem.version,
          prompt: problem.description
        }
      },
      $inc: { revision: 1 }
    }, { new: true }).lean();
    if (!updated) throw conflict();
    return updated;
  }
  const { kind: _kind, followUpToCoding: _follow, ...storedPlan } = plan;
  return runTurn(s, plan, undefined, value => ({
    $push: { turns: { kind: 'conceptual', ...storedPlan, prompt: value.question } }
  }));
}

export async function assessAnswer(s, questionId, raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2400) throw error(400, 'Answer must contain 1–2400 characters.');
  const answer = cleanInterviewText(raw);
  if (!answer) throw error(400, 'Answer is empty.');
  const turn = s.turns.find(t => String(t._id) === questionId);
  if (!turn) throw error(404, 'Question not found.');
  if (turn.kind === 'coding') throw error(409, 'Submit your code solution for this coding question.', 'INTERVIEW_CONFLICT');
  const digest = createHash('sha256').update(`${questionId}:${answer}`).digest('hex');
  if (turn.answerDigest === digest) return s;
  if (turn !== s.turns.at(-1) || turn.assessment || finished(s) || s.status !== 'in_progress') throw conflict();
  const key = `turns.${s.turns.length - 1}`;
  return runTurn(s, null, answer, assessment => ({
    $set: { [`${key}.assessment`]: assessment, [`${key}.answerDigest`]: digest },
    $inc: { answerRevision: 1 }
  }));
}

export async function runCodingTurn(s, questionId, language, source, signal) {
  validateCodingInput(language, source);
  if (s.status !== 'in_progress' || finished(s)) throw conflict();
  const turn = s.turns.find(t => String(t._id) === questionId);
  if (!turn) throw error(404, 'Question not found.');
  if (turn !== s.turns.at(-1) || turn.kind !== 'coding' || turn.assessment) throw conflict();
  const problem = getCodingProblemById(turn.problemId);
  if (!problem) throw error(503, 'Coding problem unavailable.', 'INTERVIEW_STORAGE');
  return runPublicCodingTests({ problem, language, source, signal });
}

export async function submitCodingTurn(s, questionId, language, source, signal) {
  validateCodingInput(language, source);
  const turn = s.turns.find(t => String(t._id) === questionId);
  if (!turn) throw error(404, 'Question not found.');
  if (turn.kind !== 'coding') throw conflict();
  const digest = createHash('sha256').update(`${questionId}:${language}:${source}`).digest('hex');
  if (turn.answerDigest === digest) return s;
  if (turn !== s.turns.at(-1) || turn.assessment || finished(s) || s.status !== 'in_progress') throw conflict();
  const problem = getCodingProblemById(turn.problemId);
  if (!problem) throw error(503, 'Coding problem unavailable.', 'INTERVIEW_STORAGE');
  const key = `turns.${s.turns.length - 1}`;

  return runWithLeaseAndQuota(
    s,
    async tier => {
      const execSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(55000)]) : AbortSignal.timeout(55000);
      const privateRun = await runPrivateCodingTests({ problem, language, source, signal: execSignal });
      const { compileError: _compileErr, ...codingResult } = privateRun;
      let aiEval;
      try {
        aiEval = await codingInference(s, problem, language, source, privateRun, tier, AbortSignal.timeout(45000));
      } catch (err) {
        if (err.code === 'INTERVIEW_INVALID_RESPONSE') throw err;
        throw error(err.status === 429 ? 429 : 503, 'Interview provider unavailable. Retry this turn.', 'INTERVIEW_PROVIDER');
      }
      return { codingResult, assessment: aiEval.assessment, approachSummary: aiEval.approachSummary, usage: aiEval.usage };
    },
    result => ({
      $set: {
        [`${key}.codingResult`]: result.codingResult,
        [`${key}.assessment`]: result.assessment,
        [`${key}.approachSummary`]: result.approachSummary,
        [`${key}.answerDigest`]: digest
      },
      $inc: { answerRevision: 1 }
    }),
    { requireActiveDeadline: false }
  );
}

export async function finishAdaptive(s) {
  if (s.status === 'completed') return s;
  if (!finished(s)) throw conflict();
  const updated = await InterviewSession.findOneAndUpdate({
    ...identity(s), status: 'in_progress', revision: s.revision, ...available()
  }, { $set: { status: 'completed', completedAt: new Date(), report: finalReport(s) }, $unset: { lease: 1 } }, { new: true }).lean();
  if (updated) return updated;
  const completed = await InterviewSession.findOne({ ...identity(s), status: 'completed' }).lean();
  if (!completed) throw conflict();
  return completed;
}
