import mongoose from 'mongoose';
import { InterviewSession } from '../models/interviewModels.js';
import { getAiConfig } from '../config/aiConfig.js';
import { difficulties, experienceLevels, interviewTopics, selectQuestions } from '../services/interviewQuestions.js';
import { ADAPTIVE_DIFFICULTIES, INTERVIEW_MODES, INTERVIEW_TYPES, INTERVIEW_TYPE_IDS, getInterviewTypeConfig } from '../services/interviewTypes.js';
import { cleanInterviewText, turnLimit } from '../services/interviewAssessment.js';
import { CAREER_GOALS_CATALOG } from '../services/careerGoalService.js';
import { adaptiveDetail, assessAnswer, finishAdaptive, nextQuestion, runCodingTurn, submitCodingTurn } from '../services/adaptiveInterviewService.js';
import { buildInterviewBlueprint } from '../services/interviewBlueprintService.js';
import { getSpeechStatusSummary, issueSessionSpeechToken, synthesizeTurnSpeech, synthesizeVoicePreview } from '../services/interviewSpeechService.js';
import { recordProctoringBatch, validateStartProctoring } from '../services/interviewProctoringService.js';
import { getResumeLimits } from '../services/resumeParserService.js';
import {
  analyzeAndStoreResume,
  deleteOwnedResumeProfile,
  getLatestOwnedResumeProfile,
  getOwnedResumeProfile,
  publicResumeProfile,
  updateOwnedResumeProfile
} from '../services/resumeAnalysisService.js';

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
  fields(req.body, [
    'topics', 'experienceLevel', 'difficulty', 'durationMinutes',
    ...(adaptive ? ['role', 'customRole', 'includeCoding', 'proctoring', 'interviewMode', 'interviewType', 'targetCompany', 'jobDescription', 'resumeProfileId'] : [])
  ]);
  const { experienceLevel, difficulty, durationMinutes } = req.body;
  const interviewMode = adaptive ? (req.body.interviewMode || 'topic') : 'topic';
  const interviewType = adaptive ? (req.body.interviewType || 'technical') : 'technical';

  if (adaptive && !INTERVIEW_MODES.includes(interviewMode)) {
    throw fail(400, 'Invalid interviewMode. Choose topic or resume.');
  }
  if (adaptive && !INTERVIEW_TYPE_IDS.includes(interviewType)) {
    throw fail(400, `Invalid interviewType. Choose from: ${INTERVIEW_TYPE_IDS.join(', ')}.`);
  }

  let topics = req.body.topics;
  if (adaptive && topics === undefined && (interviewMode === 'resume' || interviewType !== 'technical')) {
    topics = ['systems', 'algorithms'];
  }
  if (!Array.isArray(topics) || !topics.length || topics.length > interviewTopics.length ||
      !topics.every(t => interviewTopics.includes(t)) || new Set(topics).size !== topics.length) {
    throw fail(400, `Choose distinct topics from: ${interviewTopics.join(', ')}.`);
  }
  const validDiff = adaptive ? ADAPTIVE_DIFFICULTIES.includes(difficulty) : difficulties.includes(difficulty);
  if (!experienceLevels.includes(experienceLevel) || !validDiff ||
      !Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 120) {
    throw fail(400, 'Invalid experience level, difficulty or duration (5–120 whole minutes).');
  }
  if (adaptive && req.body.includeCoding !== undefined && typeof req.body.includeCoding !== 'boolean') {
    throw fail(400, 'includeCoding must be a boolean.');
  }
  const typeCfg = getInterviewTypeConfig(interviewType);
  const includeCoding = Boolean(adaptive && typeCfg.supportsCoding && (interviewType === 'coding' || req.body.includeCoding));
  const proctoring = adaptive ? validateStartProctoring(req.body.proctoring) : null;
  const requestKey = req.get('Idempotency-Key');
  const role = req.body.role;
  let customRole = '';
  if (adaptive) {
    if (!requestKey || typeof role !== 'string') {
      throw fail(400, 'Adaptive sessions require a target role and a UUID Idempotency-Key.');
    }
    if (role === 'custom') {
      if (typeof req.body.customRole !== 'string' || cleanInterviewText(req.body.customRole).trim().length < 2) {
        throw fail(400, 'Provide a custom target role title (2–100 characters).');
      }
      customRole = cleanInterviewText(req.body.customRole).trim().slice(0, 100);
    } else if (!Object.hasOwn(CAREER_GOALS_CATALOG, role)) {
      throw fail(400, 'Adaptive sessions require a valid career catalog role or custom role.');
    }
  }
  if (requestKey !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestKey)) {
    throw fail(400, 'Idempotency-Key must be a UUID.');
  }

  let targetCompany = '';
  if (adaptive && req.body.targetCompany !== undefined && req.body.targetCompany !== null && req.body.targetCompany !== '') {
    if (typeof req.body.targetCompany !== 'string' || req.body.targetCompany.length > 100) {
      throw fail(400, 'targetCompany must be 100 characters or fewer.');
    }
    targetCompany = cleanInterviewText(req.body.targetCompany).trim().slice(0, 80);
  }
  let jobDescription = '';
  if (adaptive && req.body.jobDescription !== undefined && req.body.jobDescription !== null && req.body.jobDescription !== '') {
    if (typeof req.body.jobDescription !== 'string' || req.body.jobDescription.length > 5000) {
      throw fail(400, 'jobDescription must be 5000 characters or fewer.');
    }
    jobDescription = req.body.jobDescription;
  }

  let resumeDoc = null;
  const resumeProfileId = adaptive && req.body.resumeProfileId ? String(req.body.resumeProfileId) : null;
  if (adaptive && (interviewMode === 'resume' || resumeProfileId)) {
    if (!resumeProfileId) {
      throw fail(400, 'Upload and confirm your resume before starting a resume-based interview.');
    }
    resumeDoc = await getOwnedResumeProfile(req.accountId, resumeProfileId);
    if (!resumeDoc) {
      throw fail(404, 'Resume profile not found or expired.');
    }
  } else if (adaptive && interviewType === 'resume_deep_dive') {
    throw fail(400, 'Resume Deep Dive interviews require an analyzed resume profile.');
  }

  const useBlueprint = Boolean(
    adaptive && (
      interviewMode === 'resume' ||
      interviewType !== 'technical' ||
      difficulty === 'adaptive' ||
      customRole ||
      targetCompany ||
      jobDescription ||
      resumeDoc
    )
  );
  const blueprint = useBlueprint
    ? buildInterviewBlueprint({
        interviewMode,
        interviewType,
        role,
        customRole,
        targetCompany,
        jobDescription,
        experienceLevel,
        difficulty,
        includeCoding,
        topics,
        resumeDoc,
        plannedTurns: turnLimit({ topics, durationMinutes }),
        sanitize: cleanInterviewText
      })
    : undefined;

  const deadline = new Date(Date.now() + durationMinutes * 60000);
  const expiresAt = new Date(+deadline + getAiConfig().conversationRetentionDays * 86400000);
  await InterviewSession.init(); // Creation retries rely on the owner/key unique index.
  let session, status = 201;
  try {
    session = (await InterviewSession.create({
      userId: req.accountId, requestKey, experienceLevel, difficulty, durationMinutes, deadline, expiresAt,
      ...(adaptive
        ? {
            mode: 'adaptive',
            interviewMode,
            interviewType,
            includeCoding,
            role,
            ...(customRole && { customRole }),
            ...(targetCompany && { targetCompany }),
            ...(resumeDoc && { resumeProfileId: String(resumeDoc._id) }),
            ...(blueprint && { blueprint }),
            topics,
            turns: [],
            ...(proctoring && { proctoring })
          }
        : { questions: selectQuestions(topics, difficulty) })
    })).toObject();
  } catch (err) {
    if (!requestKey || err.code !== 11000) throw err;
    session = await InterviewSession.findOne({ ...owner(req), requestKey }).lean();
    if (!session || (session.mode === 'adaptive') !== adaptive || Boolean(session.includeCoding) !== includeCoding || session.role !== role ||
        (session.interviewMode || 'topic') !== interviewMode || (session.interviewType || 'technical') !== interviewType ||
        (session.customRole || '') !== customRole || (session.resumeProfileId || null) !== (resumeDoc ? String(resumeDoc._id) : null) ||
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
    .select('createdAt completedAt deadline status difficulty experienceLevel durationMinutes evaluation mode interviewMode interviewType role customRole targetCompany report.score')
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

export async function getInterviewTypesMeta(_req, res) {
  res.json({
    types: Object.values(INTERVIEW_TYPES),
    difficulties: ADAPTIVE_DIFFICULTIES,
    resumeLimits: getResumeLimits()
  });
}

export async function uploadResume(req, res) {
  let rawName = 'resume.pdf';
  const hdrName = req.get('X-File-Name');
  if (hdrName) {
    try { rawName = decodeURIComponent(hdrName); } catch { rawName = hdrName; }
  }
  const consentAccepted = req.get('X-Resume-Consent') === 'true';
  const result = await analyzeAndStoreResume({
    accountId: req.accountId,
    buffer: req.body,
    mimeType: req.get('Content-Type') || '',
    fileName: rawName,
    consentAccepted,
    signal: attachAbortSignal(res)
  });
  res.status(result.deduplicated ? 200 : 201).json(result);
}

export async function getLatestResume(req, res) {
  const doc = await getLatestOwnedResumeProfile(req.accountId);
  res.json({ profile: publicResumeProfile(doc) });
}

export async function getResume(req, res) {
  const doc = await getOwnedResumeProfile(req.accountId, req.params.profileId);
  if (!doc) throw fail(404, 'Resume profile not found.');
  res.json({ profile: publicResumeProfile(doc) });
}

export async function patchResume(req, res) {
  const profile = await updateOwnedResumeProfile(req.accountId, req.params.profileId, req.body);
  res.json({ profile });
}

export async function removeResume(req, res) {
  await deleteOwnedResumeProfile(req.accountId, req.params.profileId);
  res.json({ deleted: true });
}
