import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { requireAuth } from '../middleware/authMiddleware.js';
import {
  getAiStatus,
  getAiHealth,
  getRagStatus,
  getRagHealth,
  postRagSearch,
  getEntitlements,
  postXyzChat,
  listXyzConversations,
  deleteXyzConversation,
  postMentorChat,
  postWorkspaceAiAssist,
  listMentorConversations,
  getMentorConversation,
  deleteMentorConversation,
  getCareerGoal,
  putCareerGoal,
  postCareerAssessment,
  postCareerToggle
} from '../controllers/aiController.js';

const perUserKey = (req) => req.accountId || ipKeyGenerator(req.ip || '127.0.0.1');

const aiRateLimiter = rateLimit({
  windowMs: 60000,
  limit: 30,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'AI message rate limit reached. Please wait a minute.' }
});

const ragRateLimiter = rateLimit({
  windowMs: 60000,
  limit: 40,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Knowledge search rate limit reached. Please wait a minute.' }
});

export const createAiRouter = () => {
  const router = Router();

  router.get('/ai/status', getAiStatus);
  router.get('/ai/health', requireAuth, getAiHealth);
  router.get('/entitlements', requireAuth, getEntitlements);

  // Shared Azure AI Search RAG endpoints
  router.get('/rag/status', getRagStatus);
  router.get('/rag/health', requireAuth, getRagHealth);
  router.post('/rag/search', requireAuth, ragRateLimiter, postRagSearch);

  // XYZ Website Help Bot
  router.post('/ai/xyz/chat', requireAuth, aiRateLimiter, postXyzChat);
  router.get('/ai/xyz/conversations', requireAuth, listXyzConversations);
  router.delete('/ai/xyz/conversations/:id', requireAuth, deleteXyzConversation);

  // CodeLens AI Mentor
  router.post('/ai/mentor/chat', requireAuth, aiRateLimiter, postMentorChat);
  router.post('/ai/workspace/assist', requireAuth, aiRateLimiter, postWorkspaceAiAssist);
  router.get('/ai/mentor/conversations', requireAuth, listMentorConversations);
  router.get('/ai/mentor/conversations/:id', requireAuth, getMentorConversation);
  router.delete('/ai/mentor/conversations/:id', requireAuth, deleteMentorConversation);

  // Career Goal Mode
  router.get('/ai/career-goal', requireAuth, getCareerGoal);
  router.put('/ai/career-goal', requireAuth, putCareerGoal);
  router.post('/ai/career-goal/assess', requireAuth, postCareerAssessment);
  router.post('/ai/career-goal/toggle/:id', requireAuth, postCareerToggle);

  return router;
};

export default createAiRouter;
