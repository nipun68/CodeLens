import mongoose from 'mongoose';
import { difficulties, experienceLevels, interviewTopics } from '../services/interviewQuestions.js';
import { ADAPTIVE_DIFFICULTIES, INTERVIEW_MODES, INTERVIEW_TYPE_IDS } from '../services/interviewTypes.js';

const { Schema } = mongoose;
const optionIndex = { type: Number, min: 0, max: 2, validate: Number.isInteger };
const question = new Schema({
  topic: { type: String, required: true, enum: interviewTopics },
  prompt: { type: String, required: true },
  options: { type: [String], required: true },
  correctIndex: { ...optionIndex, required: true, select: false },
  choiceIndex: { ...optionIndex, default: null, validate: n => n === null || Number.isInteger(n) }
});

const codingResult = new Schema({
  problemId: String,
  problemVersion: Number,
  language: String,
  executionStatus: String,
  passedCount: Number,
  totalCount: Number,
  testScore: Number,
  timeMs: Number
}, { _id: false });

const turn = new Schema({
  kind: { type: String, enum: ['conceptual', 'coding'], default: 'conceptual' },
  subType: String,
  topic: String, difficulty: String, prompt: String, probe: String,
  targetProject: String,
  problemId: String,
  problemVersion: Number,
  // No raw transcript: a question-bound digest identifies identical retries.
  answerDigest: String,
  codingResult,
  approachSummary: String,
  assessment: new Schema({
    correctness: Number, depth: Number, reasoning: Number, clarity: Number,
    complexity: Number, readability: Number, optimization: Number,
    scores: { type: Map, of: Number },
    strength: String, weakness: String, correction: String, recommendation: String, probe: String
  }, { _id: false })
});

const schema = new Schema({
  userId: { type: String, ref: 'Account', required: true },
  requestKey: { type: String, select: false },
  experienceLevel: { type: String, required: true, enum: experienceLevels },
  difficulty: { type: String, required: true, enum: ADAPTIVE_DIFFICULTIES },
  durationMinutes: { type: Number, required: true, min: 5, max: 120, validate: Number.isInteger },
  status: { type: String, enum: ['in_progress', 'completed'], default: 'in_progress' },
  questions: { type: [question], default: undefined, validate: qs => qs.length > 0 && qs.length <= interviewTopics.length },
  mode: { type: String, enum: ['adaptive'] },
  interviewMode: { type: String, enum: INTERVIEW_MODES, default: 'topic' },
  interviewType: { type: String, enum: INTERVIEW_TYPE_IDS, default: 'technical' },
  includeCoding: { type: Boolean, default: false },
  role: String,
  customRole: String,
  targetCompany: String,
  resumeProfileId: { type: String, default: null },
  blueprint: { type: Schema.Types.Mixed, default: undefined },
  topics: { type: [String], default: undefined },
  turns: { type: [turn], default: undefined },
  revision: { type: Number, default: 0 },
  lease: new Schema({ token: String, until: Date }, { _id: false }),
  report: new Schema({
    answered: Number, plannedQuestions: Number, score: Number,
    interviewMode: String,
    interviewType: String,
    targetRole: String,
    targetCompany: String,
    completionReason: String,
    scoreBreakdown: String,
    dimensions: { type: Map, of: Number },
    coding: new Schema({
      problemsAttempted: Number,
      problemsSolved: Number,
      testsPassed: Number,
      testsTotal: Number,
      testScore: Number,
      dimensions: { type: Map, of: Number },
      submissions: [codingResult]
    }, { _id: false }),
    questionFeedback: [new Schema({
      kind: String,
      subType: String,
      topic: String,
      difficulty: String,
      prompt: String,
      answered: Boolean,
      score: Number,
      dimensions: { type: Map, of: Number },
      codingResult,
      approachSummary: String,
      strength: String,
      weakness: String,
      correction: String,
      recommendation: String
    }, { _id: false })],
    resumeUnderstanding: new Schema({
      assessedTurns: Number,
      ownershipScore: Number,
      projectsDiscussed: [String],
      summary: String
    }, { _id: false }),
    jdGapAnalysis: new Schema({
      matchedSkills: [String],
      gapSkills: [String],
      recommendation: String
    }, { _id: false }),
    learningResources: [new Schema({
      title: String,
      description: String,
      hash: String
    }, { _id: false })],
    monitoringSummary: new Schema({
      enabled: Boolean,
      mode: String,
      disclaimer: String,
      coveragePercent: Number,
      activeMs: Number,
      degradedMs: Number,
      totalMonitoredMs: Number,
      interruptions: Number,
      degradedReasons: [String],
      eventCounts: { type: Map, of: Number },
      timeline: [new Schema({
        type: String,
        severity: String,
        occurredAt: Date,
        durationMs: Number,
        source: String
      }, { _id: false })],
      recommendations: [String]
    }, { _id: false }),
    strengths: [String], weaknesses: [String], corrections: [String], studyRecommendations: [String]
  }, { _id: false }),
  proctoring: new Schema({
    enabled: { type: Boolean, default: false },
    consentAccepted: { type: Boolean, default: false },
    consentAt: Date,
    policyVersion: { type: String, default: '2026-phase4-v1' },
    mode: { type: String, enum: ['proctored_practice', 'unproctored'], default: 'unproctored' },
    readiness: new Schema({
      cameraPermission: { type: String, enum: ['granted', 'denied', 'unavailable', 'skipped'], default: 'skipped' },
      micPermission: { type: String, enum: ['granted', 'denied', 'unavailable', 'skipped'], default: 'skipped' },
      faceCheckPassed: { type: Boolean, default: false },
      lightingStatus: { type: String, enum: ['good', 'low_light', 'unknown'], default: 'unknown' }
    }, { _id: false }),
    coverage: new Schema({
      activeMs: { type: Number, min: 0, max: 14400000, default: 0 },
      degradedMs: { type: Number, min: 0, max: 14400000, default: 0 },
      lastHeartbeatAt: Date,
      degradedReasons: { type: [String], default: [] },
      detectorStatus: { type: String, enum: ['disabled', 'initializing', 'active', 'degraded', 'stopped', 'error'], default: 'disabled' }
    }, { _id: false }),
    eventCounts: { type: Map, of: Number, default: {} },
    events: {
      type: [new Schema({
        clientEventId: { type: String, required: true },
        type: {
          type: String,
          required: true,
          enum: [
            'face_absent', 'multiple_faces', 'camera_low_light', 'camera_disconnected',
            'model_unavailable', 'tab_hidden', 'window_blur', 'fullscreen_exit', 'editor_paste'
          ]
        },
        severity: { type: String, enum: ['info', 'notice', 'warning'], default: 'notice' },
        occurredAt: { type: Date, required: true },
        durationMs: { type: Number, min: 0, max: 7200000 },
        source: { type: String, enum: ['vision', 'browser', 'system'], default: 'system' },
        questionId: String
      }, { _id: false })],
      default: []
    },
    receivedEventIds: { type: [String], default: [], select: false }
  }, { _id: false }),
  answerRevision: { type: Number, default: 0 },
  deadline: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  completedAt: Date,
  evaluation: {
    type: new Schema({ correct: Number, total: Number, score: Number }, { _id: false })
  }
}, { timestamps: true, collection: 'premium_interview_sessions' });

schema.index({ userId: 1, _id: -1 });
schema.index({ userId: 1, requestKey: 1 }, { unique: true, partialFilterExpression: { requestKey: { $type: 'string' } } });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const InterviewSession = mongoose.models.PremiumInterviewSession || mongoose.model('PremiumInterviewSession', schema);

const resumeProfileSchema = new Schema({
  userId: { type: String, ref: 'Account', required: true },
  fileName: { type: String, required: true },
  fileType: { type: String, enum: ['pdf', 'docx'], required: true },
  fileSizeBytes: { type: Number, required: true, min: 1 },
  fileSha256: { type: String, required: true },
  consentAccepted: { type: Boolean, required: true, default: false },
  consentAt: { type: Date, required: true },
  editedByUser: { type: Boolean, default: false },
  usage: new Schema({
    inputTokens: Number,
    outputTokens: Number,
    totalTokens: Number,
    latencyMs: Number
  }, { _id: false }),
  profile: {
    headline: String,
    experienceSummary: new Schema({
      yearsEstimate: Number,
      levelSignal: { type: String, enum: experienceLevels, default: 'intermediate' },
      inferred: Boolean
    }, { _id: false }),
    education: [new Schema({
      degree: String, field: String, yearOrStatus: String, sourceEvidence: String, inferred: Boolean
    }, { _id: false })],
    skills: [new Schema({
      name: String, category: String, sourceEvidence: String, inferred: Boolean
    }, { _id: false })],
    projects: [new Schema({
      title: String, stack: [String], summary: String, contribution: String, outcome: String, sourceEvidence: String, inferred: Boolean
    }, { _id: false })],
    experience: [new Schema({
      roleTitle: String, domain: String, duration: String, highlights: [String], sourceEvidence: String, inferred: Boolean
    }, { _id: false })],
    achievements: [new Schema({
      text: String, sourceEvidence: String, inferred: Boolean
    }, { _id: false })],
    certifications: [new Schema({
      name: String, issuer: String, sourceEvidence: String, inferred: Boolean
    }, { _id: false })],
    confidenceNotes: String
  },
  expiresAt: { type: Date, required: true }
}, { timestamps: true, collection: 'interview_resume_profiles' });

resumeProfileSchema.index({ userId: 1, _id: -1 });
resumeProfileSchema.index({ userId: 1, fileSha256: 1 }, { unique: true });
resumeProfileSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ResumeProfile = mongoose.models.InterviewResumeProfile || mongoose.model('InterviewResumeProfile', resumeProfileSchema);
