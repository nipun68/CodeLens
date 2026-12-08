/**
 * CodeLens Centralized Error & 404 Middleware
 */

export const apiNotFoundHandler = (req, res) => {
  res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: 'API endpoint not found'
    }
  });
};

export const centralizedErrorHandler = (error, req, res, next) => {
  const status = error.status || (error.type === 'entity.too.large' ? 413 : error.code === 11000 ? 409 : 500);
  
  if (status >= 500 && !error.expose) {
    console.error(`[Server Error] ${req.method} ${req.originalUrl}:`, error);
  }

  const message = (status >= 500 && !error.expose)
    ? 'Something went wrong. Please try again.'
    : error.code === 11000
      ? 'This email is already registered.'
      : (error.message || 'An unexpected error occurred.');

  const body = { success: false, error: message };
  if (typeof error.code === 'string' && (status < 500 || error.expose)) {
    body.code = error.code;
  }
  if (error.category && (status < 500 || error.expose)) {
    body.category = error.category;
  }
  if (typeof error.retryable === 'boolean' && (status < 500 || error.expose)) {
    body.retryable = error.retryable;
  }
  if (error.rejectedParam && (status < 500 || error.expose)) {
    body.rejectedParam = error.rejectedParam;
  }

  res.status(status).json(body);
};
