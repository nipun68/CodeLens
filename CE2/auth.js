import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes, randomInt, createHash } from 'node:crypto';
import rateLimit from 'express-rate-limit';
import {
  findAccount,
  findAccountByOAuth,
  getAccount,
  createAccount,
  saveAccount,
  mutateAccount,
  saveOtpChallenge,
  getOtpChallenge,
  updateOtpChallenge,
  deleteOtpChallenge,
  savePasswordReset,
  getPasswordResetByToken,
  getPasswordResetByCode,
  invalidatePasswordReset
} from './store.js';
import {
  sendOtpEmail,
  sendWelcomeEmail,
  sendPasswordResetEmail,
  sendPasswordChangedEmail
} from './email.js';

export function createAuthRouter({ secret, production, appUrl, apiBaseUrl = appUrl, publicAccount, token, fail, text }) {
  const router = express.Router();
  const resolveOAuthCallbackUrl = (provider, envVarName) => {
    const explicit = String(process.env[envVarName] || '').trim();
    if (explicit) return explicit;
    const base = (apiBaseUrl || appUrl || '').replace(/\/+$/, '');
    return `${base}/api/auth/${provider}/callback`;
  };

  const authLimiter = rateLimit({
    windowMs: 15 * 60000,
    limit: 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please try again later.' }
  });

  const otpLimiter = rateLimit({
    windowMs: 10 * 60000,
    limit: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many verification attempts. Please wait a few minutes.' }
  });

  const hashSecret = (val) => createHash('sha256').update(val + secret).digest('hex');

  const COMMON_PASSWORDS = new Set([
    'password1234',
    '123456789012',
    'qwertyuiop12',
    'admin1234567',
    'welcome12345',
    'codelens1234',
    'iloveyou1234',
    'monkey123456',
    'letmein12345',
    'password123456'
  ]);

  function validatePasswordPolicy(password, confirmPassword = undefined) {
    if (typeof password !== 'string') {
      fail('Password must be a valid string.', 400);
    }
    if (password.length < 12) {
      fail('Password must contain at least 12 characters.', 400);
    }
    if (password.length > 128) {
      fail('Password cannot exceed 128 characters.', 400);
    }
    if (COMMON_PASSWORDS.has(password.toLowerCase().trim())) {
      fail('This password is too common or easily guessed. Please choose a stronger password.', 400);
    }
    if (confirmPassword !== undefined && confirmPassword !== null && password !== confirmPassword) {
      fail('Passwords do not match. Please verify both fields.', 400);
    }
  }

  function maskEmail(email) {
    if (!email || !email.includes('@')) return email;
    const [user, domain] = email.split('@');
    if (user.length <= 2) return `${user[0]}*@${domain}`;
    return `${user[0]}${'*'.repeat(Math.max(1, user.length - 2))}${user[user.length - 1]}@${domain}`;
  }

  function normalizeOtpPurpose(raw) {
    return raw === 'login' ? 'login' : 'registration';
  }

  async function issueOtpChallenge({ email, name, purpose, smtpErrorMessage }) {
    const otp = randomInt(100000, 1000000).toString();
    const hashedOtp = hashSecret(otp);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    const resendCooldownUntil = new Date(Date.now() + 60 * 1000);

    await saveOtpChallenge({
      email,
      hashedOtp,
      purpose,
      attempts: 0,
      expiresAt,
      resendCooldownUntil
    });

    const emailResult = await sendOtpEmail({ to: email, name, otp, purpose });
    if (!emailResult.success && emailResult.mode === 'smtp') {
      console.error(`[OTP Email Failed (${purpose})]: Could not deliver OTP to`, maskEmail(email), emailResult.error);
      await deleteOtpChallenge(email, purpose);
      fail(smtpErrorMessage, 502);
    }

    return emailResult;
  }

  // ==========================================================================
  // 1. REGISTRATION & EMAIL OTP DISPATCH
  // ==========================================================================

  router.post('/register', authLimiter, async (req, res, next) => {
    try {
      const email = text(req.body.email, 'Email', 254).toLowerCase().trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter a valid email address.');
      const password = text(req.body.password, 'Password', 128);
      validatePasswordPolicy(password, req.body.confirmPassword);
      const name = text(req.body.name, 'Name', 60).trim();

      const existing = await findAccount('email', email);
      if (existing && existing.emailVerified) {
        fail('An account with this email already exists.', 409);
      }

      const hash = await bcrypt.hash(password, 12);

      let targetAccountId = req.accountId;
      let account;

      if (targetAccountId) {
        // Upgrade current guest workspace
        const current = await getAccount(targetAccountId);
        if (current && current.email && current.email !== email && current.emailVerified) {
          fail('This workspace is already linked to an existing verified account.', 409);
        }
        const mutated = await mutateAccount(targetAccountId, a => {
          a.email = email;
          a.password = hash;
          a.emailVerified = false;
          if (!a.state.profile) a.state.profile = {};
          a.state.profile.name = name;
        });
        account = mutated.account;
      } else {
        // Create new account
        account = await createAccount({
          email,
          password: hash,
          emailVerified: false,
          state: {
            profile: { name, handle: '@' + name.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'user' }
          }
        });
      }

      // Generate and dispatch 6-digit registration OTP
      await issueOtpChallenge({
        email,
        name,
        purpose: 'registration',
        smtpErrorMessage: 'Could not deliver verification email to this address. Please verify your email or SMTP configuration.'
      });

      // Establish session cookie so subsequent actions know the account context
      token(res, account._id);

      res.status(200).json({
        ...(await publicAccount(account)),
        pendingVerification: true,
        otpPurpose: 'registration',
        emailVerified: false,
        email,
        maskedEmail: maskEmail(email),
        resendCooldown: 60,
        message: 'Registration initiated. A 6-digit verification code has been sent to your email.'
      });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // 2. VERIFY EMAIL OTP (REGISTRATION OR LOGIN)
  // ==========================================================================

  router.post('/verify-otp', otpLimiter, async (req, res, next) => {
    try {
      const email = text(req.body.email, 'Email', 254).toLowerCase().trim();
      const otp = text(req.body.otp, 'Verification code', 10).trim();
      const purpose = normalizeOtpPurpose(req.body.purpose);

      const challenge = await getOtpChallenge(email, purpose);
      if (!challenge) {
        fail('No active verification code found for this email. Please request a new code.', 400);
      }

      // Expiration check
      if (new Date() > new Date(challenge.expiresAt)) {
        await deleteOtpChallenge(email, purpose);
        fail('Verification code has expired. Please request a new code.', 400);
      }

      // Max attempts check (max 5)
      if (challenge.attempts >= 5) {
        await deleteOtpChallenge(email, purpose);
        fail('Too many failed verification attempts. This code has been invalidated. Please request a new code.', 429);
      }

      // Compare cryptographic hash
      const hashedInput = hashSecret(otp);
      if (hashedInput !== challenge.hashedOtp) {
        const nextAttempts = challenge.attempts + 1;
        await updateOtpChallenge(challenge._id, { attempts: nextAttempts });
        const remaining = 5 - nextAttempts;
        if (remaining <= 0) {
          await deleteOtpChallenge(email, purpose);
          fail('Too many failed attempts. This code has been invalidated. Please request a new code.', 429);
        }
        fail(`Invalid verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`, 400);
      }

      // Mark challenge invalidated immediately to prevent replay attacks
      await deleteOtpChallenge(email, purpose);

      // Update account to verified
      const account = await findAccount('email', email);
      if (!account) fail('Account not found.', 404);

      let sendWelcome = false;
      const { account: updatedAccount } = await mutateAccount(account._id, a => {
        if (!a.emailVerified) {
          a.emailVerified = true;
          a.verifiedAt = new Date();
        }
        if (purpose === 'registration' && !a.welcomeSent) {
          sendWelcome = true;
          a.welcomeSent = true;
          a.welcomeSentAt = new Date();
        }
      });

      // Send CodeLens Welcome Email (idempotent, only once per user upon registration)
      if (sendWelcome) {
        sendWelcomeEmail({
          to: email,
          name: updatedAccount.state?.profile?.name || 'Learner',
          appUrl,
          force: true
        }).catch(err => console.error('[Welcome Email Background Error]:', err.message));
      }

      // Confirm authenticated session
      token(res, updatedAccount._id);

      res.json({
        success: true,
        verified: true,
        emailVerified: true,
        otpPurpose: purpose,
        account: await publicAccount(updatedAccount),
        message: purpose === 'login'
          ? 'Sign-in verified. Welcome back to CodeLens!'
          : 'Email successfully verified. Welcome to CodeLens!'
      });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // 3. RESEND EMAIL OTP
  // ==========================================================================

  router.post('/resend-otp', otpLimiter, async (req, res, next) => {
    try {
      const email = text(req.body.email, 'Email', 254).toLowerCase().trim();
      const purpose = normalizeOtpPurpose(req.body.purpose);
      const account = await findAccount('email', email);
      if (!account) {
        // Return generic success to avoid enumeration
        return res.json({ success: true, message: 'If an OTP challenge is active for this email, a new code was sent.', resendCooldown: 60 });
      }

      if (purpose === 'registration' && account.emailVerified) {
        fail('This email address is already verified. Please sign in.', 400);
      }

      const existingChallenge = await getOtpChallenge(email, purpose);
      if (existingChallenge && new Date() < new Date(existingChallenge.resendCooldownUntil)) {
        const remainingSec = Math.ceil((new Date(existingChallenge.resendCooldownUntil).getTime() - Date.now()) / 1000);
        fail(`Please wait ${remainingSec} second${remainingSec === 1 ? '' : 's'} before requesting another code.`, 429);
      }

      await issueOtpChallenge({
        email,
        name: account.state?.profile?.name || 'Learner',
        purpose,
        smtpErrorMessage: 'Failed to deliver verification email. Please check your SMTP settings or try again.'
      });

      res.json({
        success: true,
        otpPurpose: purpose,
        message: 'A new 6-digit verification code has been sent to your email.',
        resendCooldown: 60
      });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // 4. SIGN IN
  // ==========================================================================

  router.post('/login', authLimiter, async (req, res, next) => {
    try {
      const email = text(req.body.email, 'Email', 254).toLowerCase().trim();
      const password = text(req.body.password, 'Password', 128);
      const requireOtp = req.body.requireOtp === true;
      const account = await findAccount('email', email);
      if (!account?.password || !(await bcrypt.compare(password, account.password))) {
        fail('Email or password is incorrect.', 401);
      }

      // Require OTP verification when account is unverified OR when 2-step login OTP is requested
      if (account.emailVerified === false || requireOtp) {
        const purpose = account.emailVerified === false ? 'registration' : 'login';
        await issueOtpChallenge({
          email,
          name: account.state?.profile?.name || 'Learner',
          purpose,
          smtpErrorMessage: 'Could not deliver sign-in verification email. Please check your SMTP settings or try again.'
        });

        if (purpose === 'registration') {
          token(res, account._id);
        }

        return res.json({
          ...(purpose === 'registration' ? await publicAccount(account) : {}),
          pendingVerification: true,
          otpPurpose: purpose,
          emailVerified: account.emailVerified ?? false,
          email,
          maskedEmail: maskEmail(email),
          resendCooldown: 60,
          message: purpose === 'login'
            ? 'A 6-digit sign-in verification code has been sent to your email.'
            : 'A 6-digit verification code has been sent to your email.'
        });
      }

      token(res, account._id);
      res.json(await publicAccount(account));
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // 5. SIGN OUT
  // ==========================================================================

  router.post('/logout', (req, res) => {
    res.clearCookie('devpulse_session', { path: '/' });
    res.clearCookie('codelens_oauth_state', { path: '/' });
    res.json({ ok: true, success: true });
  });

  // ==========================================================================
  // 6. FORGOT PASSWORD (REQUEST RESET CODE OR LINK)
  // ==========================================================================

  router.post('/forgot-password', authLimiter, async (req, res, next) => {
    try {
      const email = text(req.body.email || req.body.target || '', 'Email address', 254).toLowerCase().trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        fail('Enter a valid email address.');
      }

      const account = await findAccount('email', email);
      if (!account) {
        fail('No account found with this email address. Please check your email or create an account.', 404);
      }

      // Generate single-use reset token and 6-digit recovery code
      const resetToken = randomBytes(32).toString('hex');
      const resetCode = randomInt(100000, 1000000).toString();
      const hashedToken = hashSecret(resetToken);
      const hashedCode = hashSecret(resetCode);
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

      await savePasswordReset({
        email,
        hashedToken,
        hashedCode,
        expiresAt
      });

      const cleanAppUrl = appUrl.replace(/\/+$/, '');
      const resetUrl = `${cleanAppUrl}/?resetToken=${resetToken}#reset-password`;

      await sendPasswordResetEmail({
        to: email,
        name: account.state?.profile?.name || 'Learner',
        resetUrl,
        code: resetCode
      });

      res.json({
        success: true,
        accountFound: true,
        message: 'Password reset instructions and a 6-digit recovery code have been sent to your email.'
      });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // 7. RESET PASSWORD (SUBMIT TOKEN OR CODE WITH NEW PASSWORD)
  // ==========================================================================

  router.post('/reset-password', authLimiter, async (req, res, next) => {
    try {
      const tokenInput = req.body.token ? String(req.body.token).trim() : null;
      const emailInput = req.body.email ? String(req.body.email).toLowerCase().trim() : null;
      const codeInput = req.body.code ? String(req.body.code).trim() : null;
      const newPassword = text(req.body.newPassword || req.body.password, 'New password', 128);
      validatePasswordPolicy(newPassword, req.body.confirmPassword);

      if (emailInput) {
        const targetAccount = await findAccount('email', emailInput);
        if (!targetAccount) {
          fail('No account found with this email address. Please check your email or create an account.', 404);
        }
      }

      let resetRecord = null;

      if (tokenInput) {
        const hashedToken = hashSecret(tokenInput);
        resetRecord = await getPasswordResetByToken(hashedToken);
      } else if (emailInput && codeInput) {
        const hashedCode = hashSecret(codeInput);
        resetRecord = await getPasswordResetByCode(emailInput, hashedCode);
      } else {
        fail('Password reset token or recovery code is required.', 400);
      }

      if (!resetRecord) {
        fail('Password reset link or code is invalid or has already been used.', 400);
      }

      if (new Date() > new Date(resetRecord.expiresAt)) {
        await invalidatePasswordReset(resetRecord._id);
        fail('Password reset link or code has expired. Please request a new one.', 400);
      }

      const account = await findAccount('email', resetRecord.email);
      if (!account) {
        fail('Account not found.', 404);
      }

      // Hash new password securely
      const hash = await bcrypt.hash(newPassword, 12);

      // Invalidate existing sessions by incrementing tokenVersion
      await mutateAccount(account._id, a => {
        a.password = hash;
        a.tokenVersion = (a.tokenVersion || 0) + 1;
        a.emailVerified = true; // Recovering via verified email proves ownership
      });

      // Invalidate reset credential immediately
      await invalidatePasswordReset(resetRecord._id);

      // Send password changed security notification
      sendPasswordChangedEmail({
        to: account.email,
        name: account.state?.profile?.name || 'Learner'
      }).catch(err => console.error('[Password Changed Email Error]:', err.message));

      res.json({
        success: true,
        message: 'Your password has been successfully reset. You can now sign in with your new password.'
      });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // 8. CHANGE PASSWORD (AUTHENTICATED FROM PROFILE / SETTINGS)
  // ==========================================================================

  router.post('/change-password', async (req, res, next) => {
    try {
      if (!req.accountId) fail('Please sign in to change your password.', 401);
      const account = await getAccount(req.accountId);
      if (!account) fail('Account not found.', 404);

      const currentPassword = text(req.body.currentPassword, 'Current password', 128);
      const newPassword = text(req.body.newPassword, 'New password', 128);
      validatePasswordPolicy(newPassword, req.body.confirmPassword);

      if (account.password && !(await bcrypt.compare(currentPassword, account.password))) {
        fail('Current password is incorrect.', 401);
      }

      const hash = await bcrypt.hash(newPassword, 12);

      await mutateAccount(account._id, a => {
        a.password = hash;
        a.tokenVersion = (a.tokenVersion || 0) + 1;
      });

      // Send confirmation notification
      if (account.email) {
        sendPasswordChangedEmail({
          to: account.email,
          name: account.state?.profile?.name || 'Learner'
        }).catch(err => console.error('[Password Changed Email Error]:', err.message));
      }

      res.json({
        success: true,
        message: 'Password successfully updated. All other active sessions have been invalidated.'
      });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // 9. OAUTH HELPERS & PROVIDER STATUS
  // ==========================================================================

  const isConfiguredValue = (val) => {
    const v = String(val || '').trim();
    return Boolean(v && !/^(your-|replace-this|changeme|placeholder)/i.test(v));
  };

  const getOAuthStatus = () => ({
    google: isConfiguredValue(process.env.GOOGLE_CLIENT_ID) && isConfiguredValue(process.env.GOOGLE_CLIENT_SECRET),
    github: isConfiguredValue(process.env.GITHUB_CLIENT_ID) && isConfiguredValue(process.env.GITHUB_CLIENT_SECRET),
    linkedin: isConfiguredValue(process.env.LINKEDIN_CLIENT_ID) && isConfiguredValue(process.env.LINKEDIN_CLIENT_SECRET)
  });

  const oauthErrorRedirect = (res, message) => {
    return res.redirect(`${appUrl}/#landing?oauthError=${encodeURIComponent(message)}`);
  };

  const handleUnconfiguredOAuth = (req, res, _provider, message) => {
    if (req.accepts('html')) {
      return oauthErrorRedirect(res, message);
    }
    return res.status(503).json({ error: message });
  };

  const issueOAuthState = (res) => {
    const state = randomBytes(24).toString('hex');
    res.cookie('codelens_oauth_state', state, {
      httpOnly: true,
      secure: production,
      sameSite: 'lax',
      maxAge: 10 * 60 * 1000,
      path: '/'
    });
    return state;
  };

  const consumeOAuthState = (req, res) => {
    const savedState = req.cookies?.codelens_oauth_state;
    res.clearCookie('codelens_oauth_state', { path: '/' });
    const incomingState = req.query?.state ? String(req.query.state) : '';
    return Boolean(incomingState && savedState && incomingState === savedState);
  };

  const buildHandle = (raw, fallback) => {
    const slug = String(raw || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);
    return '@' + (slug || fallback);
  };

  const completeOAuthSignIn = async ({ req, res, provider, providerId, email, name, avatar, handle, oauthData }) => {
    let account = await findAccountByOAuth(provider, providerId);
    let isNew = false;

    if (!account) {
      account = await findAccount('email', email);
      if (account) {
        const mutated = await mutateAccount(account._id, a => {
          if (!a.oauth) a.oauth = {};
          a.oauth[provider] = oauthData;
          a.emailVerified = true;
          a.verifiedAt = a.verifiedAt || new Date();
        });
        account = mutated.account;
      } else if (req.accountId) {
        const current = await getAccount(req.accountId);
        if (current && !current.email) {
          isNew = true;
          const mutated = await mutateAccount(current._id, a => {
            a.email = email;
            a.emailVerified = true;
            a.verifiedAt = new Date();
            a.welcomeSent = true;
            a.welcomeSentAt = new Date();
            if (!a.oauth) a.oauth = {};
            a.oauth[provider] = oauthData;
            if (!a.state) a.state = {};
            if (!a.state.profile) a.state.profile = {};
            if (!a.state.profile.name || a.state.profile.name === 'Alex Rivera') {
              a.state.profile.name = name;
            }
            if (!a.state.profile.avatar && avatar) {
              a.state.profile.avatar = avatar;
            }
            if (!a.state.profile.handle || a.state.profile.handle === '@alexbuilds') {
              a.state.profile.handle = handle;
            }
          });
          account = mutated.account;
        }
      }
    }

    if (!account) {
      isNew = true;
      account = await createAccount({
        email,
        emailVerified: true,
        verifiedAt: new Date(),
        welcomeSent: true,
        welcomeSentAt: new Date(),
        oauth: { [provider]: oauthData },
        state: {
          profile: {
            name,
            avatar,
            handle
          }
        }
      });
    }

    if (isNew) {
      sendWelcomeEmail({ to: email, name, appUrl, force: true }).catch(() => {});
    }

    token(res, account._id);
    return res.redirect(`${appUrl}/#workspace?authSuccess=oauth&provider=${encodeURIComponent(provider)}`);
  };

  router.get('/providers', (req, res) => {
    res.json({ providers: getOAuthStatus() });
  });

  // ==========================================================================
  // 10. GOOGLE OAUTH
  // ==========================================================================

  router.get('/google', (req, res) => {
    if (!getOAuthStatus().google) {
      return handleUnconfiguredOAuth(
        req,
        res,
        'google',
        'Google OAuth is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to environment variables.'
      );
    }

    const state = issueOAuthState(res);
    const redirectUri = resolveOAuthCallbackUrl('google', 'GOOGLE_CALLBACK_URL');
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?` + new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID.trim(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      access_type: 'online',
      prompt: 'select_account'
    }).toString();

    res.redirect(authUrl);
  });

  router.get('/google/callback', async (req, res) => {
    try {
      const { code, error, error_description: errorDescription } = req.query;
      if (error) {
        return oauthErrorRedirect(res, String(errorDescription || error));
      }
      if (!consumeOAuthState(req, res)) {
        return oauthErrorRedirect(res, 'Invalid OAuth state verification');
      }
      if (!code) {
        return oauthErrorRedirect(res, 'Google authorization code was not received');
      }
      if (!getOAuthStatus().google) {
        return oauthErrorRedirect(res, 'Google OAuth is not configured.');
      }

      const redirectUri = resolveOAuthCallbackUrl('google', 'GOOGLE_CALLBACK_URL');
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(code),
          client_id: process.env.GOOGLE_CLIENT_ID.trim(),
          client_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
          redirect_uri: redirectUri,
          grant_type: 'authorization_code'
        })
      });

      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData.access_token) {
        return oauthErrorRedirect(res, tokenData.error_description || 'Google token exchange failed');
      }

      const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
      });
      if (!userRes.ok) {
        return oauthErrorRedirect(res, 'Failed to fetch Google user profile');
      }
      const googleUser = await userRes.json();

      if (!googleUser.sub || !googleUser.email || !googleUser.email_verified) {
        return oauthErrorRedirect(res, 'Google email not verified');
      }

      const email = googleUser.email.toLowerCase().trim();
      const googleId = String(googleUser.sub);
      const name = googleUser.name || 'Google Learner';
      const picture = googleUser.picture || '';

      return await completeOAuthSignIn({
        req,
        res,
        provider: 'google',
        providerId: googleId,
        email,
        name,
        avatar: picture,
        handle: buildHandle(name, 'google_user'),
        oauthData: { id: googleId, email, linkedAt: new Date() }
      });
    } catch (err) {
      console.error('[Google OAuth Callback Error]:', err);
      return oauthErrorRedirect(res, err.message);
    }
  });

  // ==========================================================================
  // 11. GITHUB OAUTH
  // ==========================================================================

  router.get('/github', (req, res) => {
    if (!getOAuthStatus().github) {
      return handleUnconfiguredOAuth(
        req,
        res,
        'github',
        'GitHub OAuth is not configured. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to environment variables.'
      );
    }

    const state = issueOAuthState(res);
    const redirectUri = resolveOAuthCallbackUrl('github', 'GITHUB_CALLBACK_URL');
    const authUrl = `https://github.com/login/oauth/authorize?` + new URLSearchParams({
      client_id: process.env.GITHUB_CLIENT_ID.trim(),
      redirect_uri: redirectUri,
      scope: 'read:user user:email',
      state
    }).toString();

    res.redirect(authUrl);
  });

  router.get('/github/callback', async (req, res) => {
    try {
      const { code, error, error_description: errorDescription } = req.query;
      if (error) {
        return oauthErrorRedirect(res, String(errorDescription || error));
      }
      if (!consumeOAuthState(req, res)) {
        return oauthErrorRedirect(res, 'Invalid OAuth state verification');
      }
      if (!code) {
        return oauthErrorRedirect(res, 'GitHub authorization code was not received');
      }
      if (!getOAuthStatus().github) {
        return oauthErrorRedirect(res, 'GitHub OAuth is not configured.');
      }

      const redirectUri = resolveOAuthCallbackUrl('github', 'GITHUB_CALLBACK_URL');
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          client_id: process.env.GITHUB_CLIENT_ID.trim(),
          client_secret: process.env.GITHUB_CLIENT_SECRET.trim(),
          code: String(code),
          redirect_uri: redirectUri
        })
      });

      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData.access_token) {
        return oauthErrorRedirect(res, tokenData.error_description || 'GitHub token exchange failed');
      }

      const headers = {
        Authorization: `Bearer ${tokenData.access_token}`,
        'User-Agent': 'CodeLens-App'
      };

      const userRes = await fetch('https://api.github.com/user', { headers });
      if (!userRes.ok) {
        return oauthErrorRedirect(res, 'Failed to fetch GitHub user profile');
      }
      const ghUser = await userRes.json();
      if (!ghUser?.id) {
        return oauthErrorRedirect(res, 'GitHub user ID not available');
      }
      const githubId = String(ghUser.id);

      // Fetch verified email through GitHub emails API to properly handle private emails
      let email = null;
      const emailsRes = await fetch('https://api.github.com/user/emails', { headers });
      if (emailsRes.ok) {
        const emails = await emailsRes.json();
        const primaryVerified = emails.find(e => e.primary && e.verified) || emails.find(e => e.verified);
        if (primaryVerified) email = primaryVerified.email;
      }
      if (!email && ghUser.email) {
        email = ghUser.email;
      }

      if (!email) {
        return oauthErrorRedirect(res, 'GitHub verified email not available');
      }

      email = email.toLowerCase().trim();
      const name = ghUser.name || ghUser.login || 'GitHub Coder';
      const avatar = ghUser.avatar_url || '';

      return await completeOAuthSignIn({
        req,
        res,
        provider: 'github',
        providerId: githubId,
        email,
        name,
        avatar,
        handle: buildHandle(ghUser.login || name, 'github_coder'),
        oauthData: { id: githubId, username: ghUser.login, email, linkedAt: new Date() }
      });
    } catch (err) {
      console.error('[GitHub OAuth Callback Error]:', err);
      return oauthErrorRedirect(res, err.message);
    }
  });

  // ==========================================================================
  // 12. LINKEDIN OAUTH (OPENID CONNECT)
  // ==========================================================================

  router.get('/linkedin', (req, res) => {
    if (!getOAuthStatus().linkedin) {
      return handleUnconfiguredOAuth(
        req,
        res,
        'linkedin',
        'LinkedIn OAuth is not configured. Add LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET to environment variables.'
      );
    }

    const state = issueOAuthState(res);
    const redirectUri = resolveOAuthCallbackUrl('linkedin', 'LINKEDIN_CALLBACK_URL');
    const authUrl = `https://www.linkedin.com/oauth/v2/authorization?` + new URLSearchParams({
      response_type: 'code',
      client_id: process.env.LINKEDIN_CLIENT_ID.trim(),
      redirect_uri: redirectUri,
      scope: 'openid profile email',
      state
    }).toString();

    res.redirect(authUrl);
  });

  router.get('/linkedin/callback', async (req, res) => {
    try {
      const { code, error, error_description: errorDescription } = req.query;
      if (error) {
        return oauthErrorRedirect(res, String(errorDescription || error));
      }
      if (!consumeOAuthState(req, res)) {
        return oauthErrorRedirect(res, 'Invalid OAuth state verification');
      }
      if (!code) {
        return oauthErrorRedirect(res, 'LinkedIn authorization code was not received');
      }
      if (!getOAuthStatus().linkedin) {
        return oauthErrorRedirect(res, 'LinkedIn OAuth is not configured.');
      }

      const redirectUri = resolveOAuthCallbackUrl('linkedin', 'LINKEDIN_CALLBACK_URL');
      const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: String(code),
          client_id: process.env.LINKEDIN_CLIENT_ID.trim(),
          client_secret: process.env.LINKEDIN_CLIENT_SECRET.trim(),
          redirect_uri: redirectUri
        })
      });

      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData.access_token) {
        return oauthErrorRedirect(res, tokenData.error_description || 'LinkedIn token exchange failed');
      }

      // Fetch user profile via LinkedIn OpenID Connect UserInfo endpoint
      const userRes = await fetch('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
      });
      if (!userRes.ok) {
        return oauthErrorRedirect(res, 'Failed to fetch LinkedIn user profile');
      }
      const lnUser = await userRes.json();

      if (!lnUser.sub || !lnUser.email || lnUser.email_verified === false) {
        return oauthErrorRedirect(res, 'LinkedIn verified email not available');
      }

      const email = lnUser.email.toLowerCase().trim();
      const linkedinId = String(lnUser.sub);
      const name = lnUser.name || `${lnUser.given_name || ''} ${lnUser.family_name || ''}`.trim() || 'LinkedIn Learner';
      const picture = lnUser.picture || '';

      return await completeOAuthSignIn({
        req,
        res,
        provider: 'linkedin',
        providerId: linkedinId,
        email,
        name,
        avatar: picture,
        handle: buildHandle(name, 'linkedin_user'),
        oauthData: { id: linkedinId, email, linkedAt: new Date() }
      });
    } catch (err) {
      console.error('[LinkedIn OAuth Callback Error]:', err);
      return oauthErrorRedirect(res, err.message);
    }
  });

  return router;
}
