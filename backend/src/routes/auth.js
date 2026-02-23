const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { prisma } = require('../utils/prisma');
const { logger } = require('../utils/logger');
const { AppError } = require('../middleware/errorHandler');
const { sendAadhaarOtp, verifyAadhaarOtp, pollTaskResult, maskAadhaar, validateAadhaar } = require('../services/idfyService');

// ─── Token Utilities ────────────────────────────────────────────────────────

const generateTokens = (userId) => ({
  accessToken: jwt.sign(
    { userId, type: 'CITIZEN' },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: process.env.JWT_ACCESS_EXPIRY || '15m' }
  ),
  refreshToken: jwt.sign(
    { userId, type: 'CITIZEN' },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: process.env.JWT_REFRESH_EXPIRY || '7d' }
  ),
});

const setAuthCookies = (res, accessToken, refreshToken) => {
  const prod = process.env.NODE_ENV === 'production';
  res.cookie('accessToken', accessToken, {
    httpOnly: true, secure: prod, sameSite: prod ? 'strict' : 'lax',
    maxAge: 15 * 60 * 1000,
  });
  res.cookie('refreshToken', refreshToken, {
    httpOnly: true, secure: prod, sameSite: prod ? 'strict' : 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/api/auth/refresh',
  });
};

// ─── In-memory OTP task store (replace with Redis in production) ─────────────
// Maps aadhaar -> { taskId, requestId, expiresAt, attempts }
const pendingOtps = new Map();

// ─── Routes ──────────────────────────────────────────────────────────────────

/**
 * POST /api/auth/send-otp
 * Step 1: User provides their Aadhaar number.
 * We call IDfy to trigger OTP to their Aadhaar-linked mobile.
 */
router.post('/send-otp', async (req, res, next) => {
  try {
    const { aadhaar, language = 'en', mobile } = req.body;

    if (!aadhaar) {
      throw new AppError('Aadhaar number is required', 400, 'MISSING_AADHAAR');
    }

    // Validate format
    const cleaned = aadhaar.replace(/\s|-/g, '');
    if (!validateAadhaar(cleaned)) {
      throw new AppError('Invalid Aadhaar number. Must be 12 digits starting with 2–9.', 400, 'INVALID_AADHAAR');
    }

    // Rate limit: check pending OTP
    const existing = pendingOtps.get(cleaned);
    if (existing && existing.expiresAt > Date.now()) {
      const waitSeconds = Math.ceil((existing.expiresAt - Date.now()) / 1000);
      if (existing.attempts >= 3) {
        throw new AppError(`Too many OTP requests. Wait ${waitSeconds}s before retrying.`, 429, 'RATE_LIMIT');
      }
    }

    // Call IDfy (with optional mobile for Twilio fallback)
    const otpResult = await sendAadhaarOtp(cleaned, mobile);

    // Store pending task — include provider for verify step
    pendingOtps.set(cleaned, {
      taskId:    otpResult.taskId,
      requestId: otpResult.requestId,
      provider:  otpResult.provider,
      language,
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts:  (existing?.attempts || 0) + 1,
    });

    logger.info(`OTP [${otpResult.provider}] sent for Aadhaar …${cleaned.slice(-4)}`);

    res.json({
      message:       otpResult.message,
      aadhaarMasked: `XXXX-XXXX-${cleaned.slice(-4)}`,
      provider:      otpResult.provider,
      devMode:       otpResult.provider === 'dev',
      ...(otpResult.devOtp ? { devOtp: otpResult.devOtp } : {}),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/verify-otp
 * Step 2: Verify the OTP entered by the citizen.
 * On success → upsert user, issue JWT tokens.
 */
router.post('/verify-otp', async (req, res, next) => {
  try {
    const { aadhaar, otp, language = 'en' } = req.body;

    if (!aadhaar || !otp) {
      throw new AppError('Aadhaar and OTP are required', 400, 'MISSING_FIELDS');
    }

    const cleaned = aadhaar.replace(/\s|-/g, '');

    if (otp.length !== 6 || !/^\d{6}$/.test(otp)) {
      throw new AppError('OTP must be exactly 6 digits', 400, 'INVALID_OTP_FORMAT');
    }

    // Get pending task
    const pending = pendingOtps.get(cleaned);
    if (!pending || pending.expiresAt < Date.now()) {
      throw new AppError('OTP expired or not requested. Please send OTP first.', 400, 'OTP_EXPIRED');
    }

    // Verify with IDfy / Twilio / dev — using stored provider
    let result = await verifyAadhaarOtp(cleaned, otp, pending.taskId, pending.provider);

    // If IDfy returned an async pending flag, poll for result
    if (result?.asyncPending && result?.requestId) {
      logger.info(`IDfy async OTP — polling requestId: ${result.requestId}`);
      result = await pollTaskResult(result.requestId);
    }

    if (!result.verified) {
      throw new AppError('Invalid OTP. Please try again.', 400, 'INVALID_OTP');
    }

    // Clean up
    pendingOtps.delete(cleaned);

    const aadhaarMasked = maskAadhaar(cleaned);

    // Find or create user by masked Aadhaar
    let user = await prisma.user.findFirst({
      where: { aadhaarMasked },
    });

    if (!user) {
      user = await prisma.user.create({
        data: {
          id: uuidv4(),
          internalRef: `aadh_${cleaned.slice(-8)}`,
          aadhaarMasked,
          name: result.name || null,
          isVerified: true,
          isAnonymous: false,
          language: pending.language || language,
        },
      });
      logger.info(`New citizen registered via Aadhaar: ${aadhaarMasked}`);
    } else {
      // Update name from IDfy if we got it
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          isVerified: true,
          language: pending.language || language,
          ...(result.name ? { name: result.name } : {}),
        },
      });
    }

    // Issue tokens
    const { accessToken, refreshToken } = generateTokens(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { refreshToken: await bcrypt.hash(refreshToken, 8) },
    });

    setAuthCookies(res, accessToken, refreshToken);

    res.json({
      message: 'Aadhaar verified. Login successful.',
      user: {
        id: user.id,
        name: user.name,
        aadhaarMasked: user.aadhaarMasked,
        language: user.language,
        isVerified: true,
        isAnonymous: false,
      },
      accessToken,
      // Return IDfy data if available
      ...(result.dob ? { dob: result.dob } : {}),
      ...(result.gender ? { gender: result.gender } : {}),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/refresh
 * Rotate refresh token (silent re-auth)
 */
router.post('/refresh', async (req, res, next) => {
  try {
    const refreshToken = req.cookies.refreshToken;
    if (!refreshToken) throw new AppError('Refresh token required', 401, 'NO_REFRESH_TOKEN');

    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    const user = await prisma.user.findUnique({ where: { id: decoded.userId } });

    if (!user || !user.refreshToken) {
      throw new AppError('Invalid session', 401, 'INVALID_SESSION');
    }

    const isValid = await bcrypt.compare(refreshToken, user.refreshToken);
    if (!isValid) {
      // Token reuse detected — revoke all sessions
      await prisma.user.update({ where: { id: user.id }, data: { refreshToken: null } });
      throw new AppError('Session compromised. Please login again.', 401, 'TOKEN_REUSE');
    }

    const { accessToken: newAccess, refreshToken: newRefresh } = generateTokens(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { refreshToken: await bcrypt.hash(newRefresh, 8) },
    });

    setAuthCookies(res, newAccess, newRefresh);
    res.json({ message: 'Token refreshed', accessToken: newAccess });
  } catch (error) {
    if (error.name === 'JsonWebTokenError') return next(new AppError('Invalid token', 401, 'INVALID_TOKEN'));
    next(error);
  }
});

/**
 * POST /api/auth/logout
 */
router.post('/logout', async (req, res, next) => {
  try {
    const refreshToken = req.cookies.refreshToken;
    if (refreshToken) {
      try {
        const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
        await prisma.user.update({ where: { id: decoded.userId }, data: { refreshToken: null } });
      } catch (_) {}
    }
    res.clearCookie('accessToken');
    res.clearCookie('refreshToken');
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/anonymous
 * Anonymous filing — no Aadhaar needed
 */
router.post('/anonymous', async (req, res, next) => {
  try {
    const { language = 'en' } = req.body;
    const user = await prisma.user.create({
      data: {
        id: uuidv4(),
        internalRef: `anon_${uuidv4().replace(/-/g, '').slice(0, 10)}`,
        isVerified: true,
        isAnonymous: true,
        language,
      },
    });

    const { accessToken, refreshToken } = generateTokens(user.id);
    setAuthCookies(res, accessToken, refreshToken);

    res.json({
      message: 'Anonymous session created',
      user: { id: user.id, isAnonymous: true, language },
      accessToken,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
