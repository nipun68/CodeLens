import express, { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { requireAuth } from '../middleware/authMiddleware.js';
import { getAccount, isMongoConnected } from '../models/index.js';
import { getSubscriptionStatus } from '../services/entitlementService.js';
import { getResumeLimits } from '../services/resumeParserService.js';
import {
  createSession, createAdaptiveSession, listSessions, getSession, saveAnswer, completeSession,
  postNextQuestion, runCodingSolution, submitCodingSolution,
  getSpeechStatus, postSpeechPreview, postSpeechToken, postTurnSpeech,
  postProctoringEvents,
  getInterviewTypesMeta, uploadResume, getLatestResume, getResume, patchResume, removeResume
} from '../controllers/interviewController.js';

const perUserKey = req => req.accountId || ipKeyGenerator(req.ip || '127.0.0.1');

const interviewExecutionLimiter = rateLimit({
  windowMs: 60000,
  limit: 20,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Interview code execution limit reached. Please wait a minute.' }
});

const speechLimiter = rateLimit({
  windowMs: 60000,
  limit: 24,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Voice service rate limit reached. Continue in text mode or wait a minute.' }
});

const proctoringLimiter = rateLimit({
  windowMs: 60000,
  limit: 30,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Proctoring telemetry rate limit reached. Local monitoring continues cleanly.' }
});

const interviewTurnLimiter = rateLimit({
  windowMs: 60000,
  limit: 60,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Interview turn limit reached. Wait a moment before submitting or advancing.' }
});

const resumeUploadLimiter = rateLimit({
  windowMs: 60000,
  limit: 10,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Resume analysis limit reached. Wait a minute before uploading another resume.' }
});

const resumeBinaryParser = express.raw({
  type: ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/octet-stream'],
  limit: getResumeLimits().maxBytes + 4096
});

const router = Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
router.use(requireAuth, async (req, res, next) => {
  if (!isMongoConnected()) return res.status(503).json({ error: 'Interview storage unavailable.' });
  const account = await getAccount(req.accountId);
  if (!account) {
    return res.status(401).json({ error: 'Your session expired. Please refresh or sign in again.' });
  }
  if (!account.email || account.emailVerified !== true) {
    return res.status(403).json({ code: 'VERIFICATION_REQUIRED', error: 'Verify your email to access interviews.' });
  }
  req.account = account;
  const subscription = await getSubscriptionStatus(account);
  req.completedReportsOnly = !subscription.planConfig.entitlements.interviewPrepAdvanced;
  next();
});
router.get('/types', getInterviewTypesMeta);
router.get('/speech/status', getSpeechStatus);
router.get('/', listSessions);
router.get('/resume/latest', getLatestResume);
router.get('/resume/:profileId', getResume);
router.delete('/resume/:profileId', removeResume);
router.get('/:id', getSession);
router.use((req, res, next) => {
  if (req.completedReportsOnly) return res.status(403).json({ code: 'FEATURE_LOCKED', error: 'Interview practice requires an active Pro or Pro Max plan.' });
  next();
});
router.post('/resume/upload', resumeUploadLimiter, resumeBinaryParser, uploadResume);
router.patch('/resume/:profileId', interviewTurnLimiter, patchResume);
router.post('/speech/preview', speechLimiter, postSpeechPreview);
router.post('/:id/speech/token', speechLimiter, postSpeechToken);
router.post('/:id/speech/tts', speechLimiter, postTurnSpeech);
router.post('/', interviewTurnLimiter, createSession);
router.post('/adaptive', interviewTurnLimiter, createAdaptiveSession);
router.post('/:id/next', interviewTurnLimiter, postNextQuestion);
router.post('/:id/code/run', interviewExecutionLimiter, runCodingSolution);
router.put('/:id/code/submit', interviewExecutionLimiter, submitCodingSolution);
router.put('/:id/answers', interviewTurnLimiter, saveAnswer);
router.post('/:id/proctoring/events', proctoringLimiter, postProctoringEvents);
router.post('/:id/complete', interviewTurnLimiter, completeSession);

// Database errors can include the failed write. Never forward its contents to logs.
router.use((err, req, res, next) => {
  if (err.status && (err.status < 500 || err.expose)) return next(err);
  res.status(503).json({ code: 'INTERVIEW_STORAGE', error: 'Interview storage unavailable. Retry shortly.' });
});

export default router;
