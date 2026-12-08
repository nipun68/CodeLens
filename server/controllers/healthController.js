import { isMongoConnected } from '../models/index.js';
import { getAiDiagnostics } from '../config/aiConfig.js';
import { getRagStatusSnapshot } from '../services/rag/index.js';
import { validateRazorpayConfig } from '../config/billingConfig.js';
import { getTelemetryStatus } from '../services/telemetryService.js';

let currentStorageMode = 'memory';

export const setStorageMode = (mode) => {
  currentStorageMode = mode;
};

export const getStorageMode = () => currentStorageMode;

/**
 * Health check controller
 * Checks API status, active storage layer, MongoDB Atlas connectivity, AI/RAG readiness, billing readiness, and monitoring
 */
export const checkHealth = (req, res) => {
  const mongoConnected = isMongoConnected();
  const ai = getAiDiagnostics();
  const rag = getRagStatusSnapshot();
  const razorpayCheck = validateRazorpayConfig();
  res.json({
    ok: true,
    service: 'CodeLens API',
    storage: currentStorageMode,
    mongoConnected,
    billing: {
      razorpayEnabled: razorpayCheck.config.razorpay.enabled,
      razorpayConfigured: razorpayCheck.config.razorpay.configured,
      razorpayMode: razorpayCheck.config.razorpay.configured ? razorpayCheck.config.razorpay.mode : null,
      configured: razorpayCheck.valid,
      demoBilling: razorpayCheck.config.demoBilling
    },
    ai: {
      enabled: ai.enabled,
      configured: ai.configured,
      endpointValid: ai.endpointValid,
      deploymentValid: ai.deploymentValid,
      apiMode: ai.apiMode,
      modelDeployment: ai.modelDeployment
    },
    rag: {
      enabled: rag.enabled,
      configured: rag.configured,
      status: rag.status,
      indexName: rag.indexName
    },
    monitoring: getTelemetryStatus(),
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    version: '2.0.0'
  });
};
