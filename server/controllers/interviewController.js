import mongoose from 'mongoose';
import { InterviewSession } from '../models/interviewModels.js';
import { getAiConfig } from '../config/aiConfig.js';
import { difficulties, experienceLevels, interviewTopics, selectQuestions } from '../services/interviewQuestions.js';
import { CAREER_GOALS_CATALOG } from '../services/careerGoalService.js';
import { adaptiveDetail, assessAnswer, finishAdaptive, nextQuestion, runCodingTurn, submitCodingTurn } from '../services/adaptiveInterviewService.js';
import { getSpeechStatusSummary, issueSessionSpeechToken, synthesizeTurnSpeech, synthesizeVoicePreview } from '../services/interviewSpeechService.js';
import { recordProctoringBatch, validateStartProctoring } from '../services/interviewProctoringService.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const validId = id => typeof id === 'string' && mongoose.isObjectIdOrHexString(id);
const notFound = () => fail(404, 'Interview session not found.');
const owner = req => ({
  userId: req.accountId, expiresAt: { $gt: new Date() },
  ...(req.completedReportsOnly && { status: 'completed' })
});
const ownSession = req => {
  if (!validId(req.params.id)) throw notFound();
  return { ...owner(req), _id: req.params.id };
};

function fields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !allowed.includes(key))) {
    throw fail(400, 'Invalid interview request fields.');
  }
}

function detail(session) {
  if (session.mode === 'adaptive') return adaptiveDetail(session);
  const { _id, createdAt, completedAt, status, experienceLevel, difficulty, durationMinutes, deadline, evaluation } = session;
  return {
    id: _id, createdAt, completedAt, expiresAt: session.expiresAt, status, experienceLevel, difficulty, durationMinutes, deadline,
    answeredQuestionIds: session.questions.filter(q => q.choiceIndex != null).map(q => q._id),
    ...(status === 'completed' && { evaluation }),
    questions: session.questions.map(({ _id: id, topic, prompt, options, choiceIndex }) => ({
      id, topic, prompt, options, choiceIndex: status === 'completed' ? choiceIndex : null
    }))
  };
}

export const createSession = (req, res) => startSession(req, res, false);
export const createAdaptiveSession = (req, res) => startSession(req, res, true);

async function startSession(req, res, adaptive) {
  fields(req.body, ['topics', 'experienceLevel', 'difficulty', 'durationMinutes', ...(adaptive ? ['role', 'includeCoding', 'proctoring'] : [])]);
  const { topics, experienceLevel, difficulty, durationMinutes } = req.body;
  if (!Array.isArray(topics) || !topics.length || topics.length > interviewTopics.length ||
      !topics.every(t => interviewTopics.includes(t)) || new Set(topics).size !== topics.length) {
    throw fail(400, `Choose distinct topics from: ${interviewTopics.join(', ')}.`);
  }
  if (!experienceLevels.includes(experienceLevel) || !difficulties.includes(difficulty) ||
      !Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 120) {
    throw fail(400, 'Invalid experience level, difficulty or duration (5–120 whole minutes).');
  }
  if (adaptive && req.body.includeCoding !== undefined && typeof req.body.includeCoding !== 'boolean') {
    throw fail(400, 'includeCoding must be a boolean.');
  }
  const includeCoding = Boolean(adaptive && req.body.includeCoding);
  const proctoring = adaptive ? validateStartProctoring(req.body.proctoring) : null;
  const requestKey = req.get('Idempotency-Key');
  const role = req.body.role;
  if (adaptive && (!requestKey || typeof role !== 'string' || !Object.hasOwn(CAREER_GOALS_CATALOG, role) || role === 'custom')) {
    throw fail(400, 'Adaptive sessions require a career catalog role and a UUID Idempotency-Key.');
  }
  if (requestKey !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestKey)) {
    throw fail(400, 'Idempotency-Key must be a UUID.');
  }
  const deadline = new Date(Date.now() + durationMinutes * 60000);
  const expiresAt = new Date(+deadline + getAiConfig().conversationRetentionDays * 86400000);
  await InterviewSession.init(); // Creation retries rely on the owner/key unique index.
  let session, status = 201;
  try {
    session = (await InterviewSession.create({
      userId: req.accountId, requestKey, experienceLevel, difficulty, durationMinutes, deadline, expiresAt,
      ...(adaptive ? { mode: 'adaptive', includeCoding, role, topics, turns: [], ...(proctoring && { proctoring }) } : { questions: selectQuestions(topics, difficulty) })
    })).toObject();
  } catch (err) {
    if (!requestKey || err.code !== 11000) throw err;
    session = await InterviewSession.findOne({ ...owner(req), requestKey }).lean();
    if (!session || (session.mode === 'adaptive') !== adaptive || Boolean(session.includeCoding) !== includeCoding || session.role !== role ||
        session.experienceLevel !== experienceLevel || session.difficulty !== difficulty ||
        Boolean(session.proctoring?.enabled) !== Boolean(proctoring?.enabled) ||
        session.durationMinutes !== durationMinutes || (session.topics || session.questions.map(q => q.topic)).join() !== topics.join()) {
      throw fail(409, 'Idempotency key already used.');
    }
    status = 200;
  }
  if (adaptive) session = await nextQuestion(session, null);
  return res.status(status).json({ session: detail(session) });
}

export async function listSessions(req, res) {
  const filter = owner(req);
  if (req.query.before !== undefined) {
    if (!validId(req.query.before)) throw fail(400, 'Invalid history cursor.');
    filter._id = { $lt: req.query.before };
  }
  const sessions = await InterviewSession.find(filter)
    .select('createdAt completedAt deadline status difficulty experienceLevel durationMinutes evaluation mode role report.score')
    .sort({ _id: -1 }).limit(21).lean();
  const page = sessions.slice(0, 20).map(({ _id: id, ...summary }) => ({ id, ...summary }));
  res.json({ sessions: page, nextCursor: sessions.length > 20 ? page.at(-1).id : null });
}

export async function getSession(req, res) {
  const session = await InterviewSession.findOne(ownSession(req)).lean();
  if (!session) throw notFound();
  res.json({ session: detail(session) });
}

export async function saveAnswer(req, res) {
  const filter = ownSession(req);
  const adaptive = await InterviewSession.findOne({ ...filter, mode: 'adaptive' }).lean();
  if (adaptive) {
    fields(req.body, ['questionId', 'answer']);
    if (!validId(req.body.questionId)) throw fail(400, 'Invalid question identifier.');
    const saved = await assessAnswer(adaptive, req.body.questionId.toLowerCase(), req.body.answer);
    return res.json({ session: detail(saved) });
  }
  if (req.body && Object.hasOwn(req.body, 'answer')) throw notFound();
  fields(req.body, ['questionId', 'choiceIndex']);
  const { questionId, choiceIndex } = req.body;
  if (!validId(questionId) || !Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex > 2) {
    throw fail(400, 'Invalid answer.');
  }
  const updated = await InterviewSession.findOneAndUpdate({
    ...filter, status: 'in_progress', $expr: { $gt: ['$deadline', '$$NOW'] },
    questions: { $elemMatch: { _id: questionId, choiceIndex: null } }
  }, { $set: { 'questions.$.choiceIndex': choiceIndex }, $inc: { answerRevision: 1 } }, { new: true }).lean();
  if (updated) return res.json({ session: detail(updated) });
  const session = await InterviewSession.findOne(filter).lean();
  const question = session?.questions.find(q => q._id.toString() === questionId.toLowerCase());
  if (!question) throw notFound();
  if (question.choiceIndex === choiceIndex) return res.json({ session: detail(session) });
  throw fail(409, 'Question already answered or session is closed.');
}

export async function completeSession(req, res) {
  fields(req.body ?? {}, []);
  const filter = ownSession(req);
  const session = await InterviewSession.findOne(filter).select('+questions.correctIndex').lean();
  if (!session) throw notFound();
  if (session.mode === 'adaptive') return res.json({ session: detail(await finishAdaptive(session)) });
  if (session.status === 'completed') return res.json({ session: detail(session) });
  const completedAt = new Date();
  const total = session.questions.length;
  if (session.answerRevision < total && session.deadline > completedAt) throw fail(409, 'Answer all questions before completing.');
  const correct = session.questions.filter(q => q.choiceIndex === q.correctIndex).length;
  const evaluation = { correct, total, score: Math.round(100 * correct / total) };
  const updated = await InterviewSession.findOneAndUpdate({
    ...filter, status: 'in_progress', answerRevision: session.answerRevision
  }, { $set: { status: 'completed', completedAt, evaluation } }, { new: true }).lean();
  if (updated) return res.json({ session: detail(updated) });
  const completed = await InterviewSession.findOne({ ...filter, status: 'completed' }).lean();
  if (completed) return res.json({ session: detail(completed) });
  throw fail(409, 'Session changed; retry completion.');
}

export async function postNextQuestion(req, res) {
  fields(req.body, ['afterQuestionId']);
  if (req.body.afterQuestionId !== null && !validId(req.body.afterQuestionId)) throw fail(400, 'Expected previous question identifier.');
  const s = await InterviewSession.findOne({ ...ownSession(req), mode: 'adaptive' }).lean();
  if (!s) throw notFound();
  res.json({ session: detail(await nextQuestion(s, req.body.afterQuestionId?.toLowerCase() ?? null)) });
}

function attachAbortSignal(res) {
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });
  return controller.signal;
}

export async function runCodingSolution(req, res) {
  fields(req.body, ['questionId', 'language', 'source']);
  if (!validId(req.body.questionId)) throw fail(400, 'Invalid question identifier.');
  const s = await InterviewSession.findOne({ ...ownSession(req), mode: 'adaptive' }).lean();
  if (!s) throw notFound();
  const execution = await runCodingTurn(s, req.body.questionId.toLowerCase(), req.body.language, req.body.source, attachAbortSignal(res));
  res.json({ execution });
}

export async function submitCodingSolution(req, res) {
  fields(req.body, ['questionId', 'language', 'source']);
  if (!validId(req.body.questionId)) throw fail(400, 'Invalid question identifier.');
  const s = await InterviewSession.findOne({ ...ownSession(req), mode: 'adaptive' }).lean();
  if (!s) throw notFound();
  const updated = await submitCodingTurn(s, req.body.questionId.toLowerCase(), req.body.language, req.body.source, attachAbortSignal(res));
  res.json({ session: detail(updated) });
}

function sendAudio(res, result) {
  res.set('Content-Type', result.contentType);
  res.set('X-Speech-Voice', result.voiceId);
  res.set('X-Speech-Latency-Ms', String(result.latencyMs));
  res.set('X-Speech-Cache', result.cached ? 'hit' : 'miss');
  res.send(result.audioBuffer);
}

export async function getSpeechStatus(req, res) {
  res.json(await getSpeechStatusSummary(req.account));
}

export async function postSpeechPreview(req, res) {
  fields(req.body ?? {}, ['voiceId']);
  const result = await synthesizeVoicePreview(req.account, req.body?.voiceId, { signal: attachAbortSignal(res) });
  sendAudio(res, result);
}

export async function postSpeechToken(req, res) {
  fields(req.body ?? {}, []);
  const s = await InterviewSession.findOne({ ...ownSession(req), mode: 'adaptive' }).lean();
  if (!s) throw notFound();
  if (s.status !== 'in_progress' || s.deadline <= new Date()) throw fail(409, 'Interview session is closed.');
  const tokenPayload = await issueSessionSpeechToken(req.account, s, {
    idempotencyKey: req.get('Idempotency-Key') || null,
    signal: attachAbortSignal(res)
  });
  res.json(tokenPayload);
}

export async function postTurnSpeech(req, res) {
  fields(req.body ?? {}, ['questionId', 'voiceId']);
  if (!validId(req.body?.questionId)) throw fail(400, 'Invalid question identifier.');
  const s = await InterviewSession.findOne({ ...ownSession(req), mode: 'adaptive' }).lean();
  if (!s) throw notFound();
  const qid = req.body.questionId.toLowerCase();
  const turn = s.turns.find(t => String(t._id) === qid);
  if (!turn) throw notFound();
  if (s.status !== 'in_progress' || s.deadline <= new Date() || turn !== s.turns.at(-1) || turn.assessment) {
    throw fail(409, 'Question is already closed.');
  }
  const result = await synthesizeTurnSpeech(req.account, s, turn, req.body?.voiceId, { signal: attachAbortSignal(res) });
  sendAudio(res, result);
}

export async function postProctoringEvents(req, res) {
  const filter = { ...ownSession(req), mode: 'adaptive' };
  const proctoring = await recordProctoringBatch({
    sessionId: req.params.id,
    ownerFilter: filter,
    body: req.body,
    requestKey: req.get('Idempotency-Key') || null
  });
  res.json({ proctoring });
}
