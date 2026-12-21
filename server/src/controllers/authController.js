const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Profile = require('../models/Profile');
const { isDbConnected } = require('../config/db');
const { jwtSecret, jwtExpiresIn } = require('../config/env');
const emailService = require('../services/email.service');
const localDb = require('../services/localDb');
const { verifyGoogleIdToken } = require('../services/googleAuth.service');

// SECURITY constants
const BCRYPT_ROUNDS = 12;
const PASSWORD_MIN_LENGTH = 8;
const OTP_MAX_ATTEMPTS = 5;

// In-process OTP attempt tracker: email -> { count, windowStart }
// Prevents brute-force of 6-digit OTP codes (10^6 space)
const otpAttemptTracker = new Map();
const OTP_ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function checkOtpAttempts(email) {
  const now = Date.now();
  const entry = otpAttemptTracker.get(email);
  if (!entry || now - entry.windowStart > OTP_ATTEMPT_WINDOW_MS) {
    otpAttemptTracker.set(email, { count: 1, windowStart: now });
    return true; // allowed
  }
  if (entry.count >= OTP_MAX_ATTEMPTS) return false; // blocked
  entry.count++;
  return true;
}

function resetOtpAttempts(email) {
  otpAttemptTracker.delete(email);
}

/**
 * Register a new user & immediately allocate primary vault profile
 * POST /api/auth/register
 */
const register = async (req, res, next) => {
  try {
    const { name, email, password, phone } = req.body;

    // Validation
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Full name is required.' });
    }
    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Valid email address is required.' });
    }
    let cleanPhone = '';
    if (phone && phone.trim()) {
      const digitsOnly = phone.trim().replace(/\D/g, '');
      if (digitsOnly.length < 10) {
        return res.status(400).json({ success: false, message: 'Please provide a valid 10-digit mobile number if providing phone.' });
      }
      cleanPhone = phone.trim();
    }
    if (!password || password.length < PASSWORD_MIN_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    let newUserRecord = null;
    let allocatedProfile = null;

    // 1. Check if user already exists
    if (isDbConnected()) {
      const existing = await User.findOne({ email: normalizedEmail });
      if (existing) {
        return res.status(409).json({
          success: false,
          message: 'An account with this email address already exists.'
        });
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const newUser = await User.create({
        name: name.trim(),
        email: normalizedEmail,
        phone: cleanPhone,
        passwordHash,
        onboardingCompleted: true
      });

      const profile = await Profile.create({
        userId: newUser._id.toString(),
        name: newUser.name.trim() || 'Personal Vault',
        type: 'self',
        relation: 'Self',
        icon: 'User',
        description: 'Primary account owner & personal document vault',
        isPrimary: true
      });

      newUserRecord = {
        id: newUser._id.toString(),
        name: newUser.name,
        email: newUser.email,
        phone: newUser.phone,
        onboardingCompleted: true
      };
      allocatedProfile = profile;
    } else {
      // Persistent Local Database Store
      const existing = localDb.findUserByEmail(normalizedEmail);
      if (existing) {
        return res.status(409).json({
          success: false,
          message: 'An account with this email address already exists.'
        });
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const newUser = localDb.createUser({
        name: name.trim(),
        email: normalizedEmail,
        phone: cleanPhone,
        passwordHash,
        onboardingCompleted: true
      });

      const profile = localDb.createProfile({
        userId: newUser.id,
        name: newUser.name.trim() || 'Personal Vault',
        type: 'self',
        relation: 'Self',
        icon: 'User',
        description: 'Primary account owner & personal document vault',
        isPrimary: true
      });

      newUserRecord = {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        phone: newUser.phone,
        onboardingCompleted: true
      };
      allocatedProfile = profile;
    }

    // Issue JWT Token
    const token = jwt.sign(
      {
        id: newUserRecord.id,
        email: newUserRecord.email,
        name: newUserRecord.name,
        phone: newUserRecord.phone,
        onboardingCompleted: true
      },
      jwtSecret,
      { expiresIn: jwtExpiresIn || '7d' }
    );

    // Trigger asynchronous welcome email
    emailService.sendWelcomeEmail({ name: newUserRecord.name, email: newUserRecord.email }).catch(err => {
      console.warn('[Welcome Email Notice] Could not dispatch welcome email:', err.message);
    });

    return res.status(201).json({
      success: true,
      message: 'Account registered and primary vault profile allocated successfully.',
      token,
      user: newUserRecord,
      profile: allocatedProfile
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Log in an existing user against database records
 * POST /api/auth/login
 */
const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both email and password.'
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    let userRecord = null;
    let userId = null;

    if (isDbConnected()) {
      const dbUser = await User.findOne({ email: normalizedEmail });
      if (dbUser) {
        userRecord = dbUser;
        userId = dbUser._id.toString();
      }
    } else {
      const localUser = localDb.findUserByEmail(normalizedEmail);
      if (localUser) {
        userRecord = localUser;
        userId = localUser.id;
      }
    }

    if (!userRecord) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email address or password.'
      });
    }

    // Prevent password login attempt on Google-only accounts without a local password
    if (!userRecord.passwordHash) {
      return res.status(401).json({
        success: false,
        code: 'GOOGLE_ACCOUNT_ONLY',
        message: 'This account uses Google Sign-In. Please continue with Google, or set a password via Forgot Password.'
      });
    }

    // Verify password hash with bcrypt
    const isMatch = await bcrypt.compare(password, userRecord.passwordHash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email address or password.'
      });
    }

    // Ensure allocated profile is ready for user
    let userProfiles = [];
    if (isDbConnected()) {
      userProfiles = await Profile.find({ userId });
      if (userProfiles.length === 0) {
        const defaultProfile = await Profile.create({
          userId,
          name: userRecord.name ? userRecord.name.trim() : 'Personal Vault',
          type: 'self',
          relation: 'Self',
          icon: 'User',
          description: 'Primary personal document vault',
          isPrimary: true
        });
        userProfiles = [defaultProfile];
      }
    } else {
      userProfiles = localDb.getProfilesByUserId(userId);
      if (userProfiles.length === 0) {
        const defaultProfile = localDb.createProfile({
          userId,
          name: userRecord.name ? userRecord.name.trim() : 'Personal Vault',
          type: 'self',
          relation: 'Self',
          icon: 'User',
          description: 'Primary personal document vault',
          isPrimary: true
        });
        userProfiles = [defaultProfile];
      }
    }

    // Sign JWT Token
    const token = jwt.sign(
      {
        id: userId,
        email: userRecord.email,
        name: userRecord.name,
        phone: userRecord.phone || '',
        onboardingCompleted: true
      },
      jwtSecret,
      { expiresIn: jwtExpiresIn || '7d' }
    );

    return res.status(200).json({
      success: true,
      message: 'Sign in successful.',
      token,
      user: {
        id: userId,
        name: userRecord.name,
        email: userRecord.email,
        phone: userRecord.phone || '',
        avatar: userRecord.avatar || '',
        authProvider: userRecord.authProvider || 'local',
        onboardingCompleted: true
      },
      profiles: userProfiles
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Authenticate or register using a verified Google Identity Services ID token
 * POST /api/auth/google
 */
const googleSignIn = async (req, res, next) => {
  try {
    const idToken = req.body?.credential || req.body?.idToken;
    if (!idToken || typeof idToken !== 'string') {
      return res.status(400).json({
        success: false,
        code: 'MISSING_GOOGLE_TOKEN',
        message: 'Google ID token credential is required.'
      });
    }

    // Cryptographically verify Google ID token signature, issuer, expiry, audience & verified email
    const googleProfile = await verifyGoogleIdToken(idToken);
    const normalizedEmail = googleProfile.email;

    let userRecord = null;
    let userId = null;
    let isNewUser = false;

    if (isDbConnected()) {
      // 1. Look up by verified Google sub first
      let dbUser = await User.findOne({ googleId: googleProfile.googleId });

      // 2. If not linked yet, look up by verified email to safely link existing account (no duplicates)
      if (!dbUser) {
        dbUser = await User.findOne({ email: normalizedEmail });
        if (dbUser) {
          dbUser.googleId = googleProfile.googleId;
          dbUser.authProvider = dbUser.passwordHash ? 'both' : 'google';
          if (!dbUser.avatar && googleProfile.picture) {
            dbUser.avatar = googleProfile.picture;
          }
          await dbUser.save();
        }
      }

      // 3. Create new account if none exists
      if (!dbUser) {
        isNewUser = true;
        dbUser = await User.create({
          name: googleProfile.name,
          email: normalizedEmail,
          phone: '',
          passwordHash: '',
          googleId: googleProfile.googleId,
          avatar: googleProfile.picture || '',
          authProvider: 'google',
          onboardingCompleted: true
        });
      }

      userRecord = dbUser;
      userId = dbUser._id.toString();
    } else {
      // Persistent Local DB fallback
      let localUser = localDb.findUserByGoogleId(googleProfile.googleId);
      if (!localUser) {
        localUser = localDb.findUserByEmail(normalizedEmail);
        if (localUser) {
          localUser = localDb.updateUser(localUser.id, {
            googleId: googleProfile.googleId,
            authProvider: localUser.passwordHash ? 'both' : 'google',
            avatar: localUser.avatar || googleProfile.picture || ''
          });
        }
      }

      if (!localUser) {
        isNewUser = true;
        localUser = localDb.createUser({
          name: googleProfile.name,
          email: normalizedEmail,
          phone: '',
          passwordHash: '',
          googleId: googleProfile.googleId,
          avatar: googleProfile.picture || '',
          authProvider: 'google',
          onboardingCompleted: true
        });
      }

      userRecord = localUser;
      userId = localUser.id;
    }

    // Ensure primary vault profile exists for this user
    let userProfiles = [];
    if (isDbConnected()) {
      userProfiles = await Profile.find({ userId });
      if (userProfiles.length === 0) {
        const defaultProfile = await Profile.create({
          userId,
          name: userRecord.name ? userRecord.name.trim() : 'Personal Vault',
          type: 'self',
          relation: 'Self',
          icon: 'User',
          description: 'Primary personal document vault',
          isPrimary: true
        });
        userProfiles = [defaultProfile];
      }
    } else {
      userProfiles = localDb.getProfilesByUserId(userId);
      if (userProfiles.length === 0) {
        const defaultProfile = localDb.createProfile({
          userId,
          name: userRecord.name ? userRecord.name.trim() : 'Personal Vault',
          type: 'self',
          relation: 'Self',
          icon: 'User',
          description: 'Primary personal document vault',
          isPrimary: true
        });
        userProfiles = [defaultProfile];
      }
    }

    // Issue normal DocTrack AI JWT session token
    const token = jwt.sign(
      {
        id: userId,
        email: userRecord.email,
        name: userRecord.name,
        phone: userRecord.phone || '',
        onboardingCompleted: true
      },
      jwtSecret,
      { expiresIn: jwtExpiresIn || '7d' }
    );

    if (isNewUser) {
      emailService.sendWelcomeEmail({ name: userRecord.name, email: userRecord.email }).catch(err => {
        console.warn('[Welcome Email Notice] Could not dispatch welcome email:', err.message);
      });
    }

    return res.status(isNewUser ? 201 : 200).json({
      success: true,
      isNewUser,
      message: isNewUser ? 'Google account registered and vault created.' : 'Signed in with Google successfully.',
      token,
      user: {
        id: userId,
        name: userRecord.name,
        email: userRecord.email,
        phone: userRecord.phone || '',
        avatar: userRecord.avatar || '',
        authProvider: userRecord.authProvider || 'google',
        onboardingCompleted: true
      },
      profiles: userProfiles
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code || 'GOOGLE_AUTH_FAILED',
        message: error.message
      });
    }
    next(error);
  }
};

/**
 * Get current authenticated user profile
 * GET /api/auth/me
 */
const getMe = async (req, res, next) => {
  try {
    let name = req.user.name;
    let email = req.user.email;
    let phone = req.user.phone || '';
    let onboardingCompleted = true;

    if (isDbConnected()) {
      const user = await User.findById(req.user.id);
      if (user) {
        name = user.name;
        email = user.email;
        phone = user.phone || '';
        onboardingCompleted = true;
      }
    } else {
      const localUser = localDb.findUserById(req.user.id) || localDb.findUserByEmail(req.user.email);
      if (localUser) {
        name = localUser.name;
        email = localUser.email;
        phone = localUser.phone || '';
        onboardingCompleted = true;
      }
    }

    return res.status(200).json({
      success: true,
      user: {
        id: req.user.id,
        name,
        email,
        phone,
        onboardingCompleted
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Mark onboarding as completed for current user
 * POST /api/auth/complete-onboarding
 */
const completeOnboarding = async (req, res, next) => {
  try {
    const userId = req.user.id;
    if (isDbConnected()) {
      await User.findByIdAndUpdate(userId, { onboardingCompleted: true });
    } else {
      localDb.updateUser(userId, { onboardingCompleted: true });
    }

    return res.status(200).json({
      success: true,
      message: 'Onboarding marked as completed.',
      onboardingCompleted: true
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Log out user session
 * POST /api/auth/logout
 */
const logout = async (req, res, next) => {
  try {
    return res.status(200).json({
      success: true,
      message: 'Sign out successful.'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Request password reset token and send email
 * POST /api/auth/forgot-password
 */
const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Please provide your registered email address.' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    let user = null;

    if (isDbConnected()) {
      user = await User.findOne({ email: normalizedEmail });
    } else {
      user = localDb.findUserByEmail(normalizedEmail);
    }

    if (!user) {
      // Don't leak user existence; return generic success confirmation
      return res.status(200).json({
        success: true,
        message: 'If an account exists with that email address, a password reset link has been dispatched.'
      });
    }

    // Generate secure 32-byte hex token
    const rawResetToken = crypto.randomBytes(32).toString('hex');
    const hashedResetToken = crypto.createHash('sha256').update(rawResetToken).digest('hex');
    const resetExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    if (isDbConnected()) {
      user.resetPasswordToken = hashedResetToken;
      user.resetPasswordExpires = resetExpires;
      await user.save();
    } else {
      localDb.updateUser(user.id, {
        resetPasswordToken: hashedResetToken,
        resetPasswordExpires: resetExpires.toISOString()
      });
    }

    // Send reset email via Google Gmail API email service
    try {
      await emailService.sendPasswordReset({ name: user.name, email: user.email }, rawResetToken);
    } catch (mailErr) {
      console.warn('[Password Reset Email Error]', mailErr.message);
      return res.status(mailErr.statusCode || 500).json({
        success: false,
        code: mailErr.code || 'EMAIL_DELIVERY_FAILED',
        message: mailErr.message || 'Failed to dispatch password reset email.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Password reset link dispatched to your email address. Valid for 60 minutes.'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Reset password using valid time-limited token
 * POST /api/auth/reset-password
 */
const resetPassword = async (req, res, next) => {
  try {
    const { token, password } = req.body;
    if (!token || !token.trim()) {
      return res.status(400).json({ success: false, message: 'Password reset token is required.' });
    }
    if (!password || password.length < PASSWORD_MIN_LENGTH) {
      return res.status(400).json({ success: false, message: `New password must be at least ${PASSWORD_MIN_LENGTH} characters long.` });
    }

    const hashedToken = crypto.createHash('sha256').update(token.trim()).digest('hex');
    let user = null;

    if (isDbConnected()) {
      user = await User.findOne({
        resetPasswordToken: hashedToken,
        resetPasswordExpires: { $gt: new Date() }
      });
    } else {
      user = localDb.findUserByResetToken(hashedToken);
    }

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Password reset token is invalid or has expired. Please request a new one.'
      });
    }

    const newPasswordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    if (isDbConnected()) {
      user.passwordHash = newPasswordHash;
      user.resetPasswordToken = null;
      user.resetPasswordExpires = null;
      await user.save();
    } else {
      localDb.updateUser(user.id, {
        passwordHash: newPasswordHash,
        resetPasswordToken: null,
        resetPasswordExpires: null
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Password has been reset successfully. You can now sign in with your new password.'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Safely look up user by email without hanging if MongoDB has SRV/network latency
 */
const findUserSafe = async (email) => {
  const normalizedEmail = (email || '').toLowerCase().trim();
  if (!normalizedEmail) return { user: null, source: null };

  if (isDbConnected()) {
    try {
      const user = await Promise.race([
        User.findOne({ email: normalizedEmail }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('DB_TIMEOUT')), 2000))
      ]);
      if (user) return { user, source: 'db' };
    } catch (err) {
      console.warn('[Auth] Mongo lookup error or timeout, checking localDb:', err.message);
    }
  }

  const localUser = localDb.findUserByEmail(normalizedEmail);
  if (localUser) return { user: localUser, source: 'local' };
  return { user: null, source: null };
};

/**
 * Send a 6-digit OTP code to the user's email for password reset
 * POST /api/auth/send-otp
 */
const sendOtp = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Please provide your email address.' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
    }

    // Reset OTP attempt counter when a fresh OTP is requested
    resetOtpAttempts(normalizedEmail);

    // Generate cryptographically secure 6-digit OTP
    const rawOtp = String(Math.floor(100000 + (crypto.randomBytes(3).readUIntBE(0, 3) % 900000)));
    const hashedOtp = crypto.createHash('sha256').update(rawOtp).digest('hex');
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // Find or provision user in DB/localDb
    let { user, source } = await findUserSafe(normalizedEmail);

    if (!user) {
      // Auto-provision user account so ANY entered email receives the verification code
      // and can successfully complete the password recovery/setup!
      const defaultName = normalizedEmail.split('@')[0];
      const placeholderHash = await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 10);
      user = localDb.createUser({
        name: defaultName,
        email: normalizedEmail,
        passwordHash: placeholderHash,
        resetPasswordToken: hashedOtp,
        resetPasswordExpires: otpExpires.toISOString()
      });
      source = 'local';

      if (isDbConnected()) {
        try {
          await User.create({
            name: defaultName,
            email: normalizedEmail,
            passwordHash: placeholderHash,
            resetPasswordToken: hashedOtp,
            resetPasswordExpires: otpExpires
          });
        } catch (dbErr) {
          // ignore duplicate or validation error in Mongo
        }
      }
    } else {
      if (source === 'db' && user._id) {
        user.resetPasswordToken = hashedOtp;
        user.resetPasswordExpires = otpExpires;
        await user.save();
      } else {
        localDb.updateUser(user.id || user._id, {
          resetPasswordToken: hashedOtp,
          resetPasswordExpires: otpExpires.toISOString()
        });
      }
    }

    // Dispatch OTP email through Google Gmail API email service
    try {
      await emailService.sendOtpEmail(
        { name: user.name || normalizedEmail.split('@')[0], email: normalizedEmail },
        rawOtp
      );
      console.log(`[Auth] ✓ Password recovery OTP email dispatched to ${normalizedEmail}`);

      return res.status(200).json({
        success: true,
        message: `A 6-digit verification code has been sent to ${normalizedEmail}. Valid for 10 minutes.`
      });
    } catch (mailErr) {
      console.warn('[OTP Email Error] Failed to dispatch OTP email:', mailErr.message);

      // Invalidate the un-sent OTP so user doesn't have an undelivered active token
      if (source === 'db' && user._id) {
        user.resetPasswordToken = null;
        user.resetPasswordExpires = null;
        await user.save().catch(() => {});
      } else if (user.id || user._id) {
        localDb.updateUser(user.id || user._id, {
          resetPasswordToken: null,
          resetPasswordExpires: null
        });
      }

      const statusCode = mailErr.statusCode || 500;
      return res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
        success: false,
        code: mailErr.code || 'EMAIL_DELIVERY_FAILED',
        message: mailErr.message || 'Failed to dispatch verification email.'
      });
    }
  } catch (error) {
    next(error);
  }
};

/**
 * Verify OTP code and reset password in one step
 * POST /api/auth/verify-otp-reset
 */
const verifyOtpAndReset = async (req, res, next) => {
  try {
    const { email, otp } = req.body;
    const password = req.body.password || req.body.newPassword;

    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Email address is required.' });
    }
    if (!otp || String(otp).trim().length !== 6) {
      return res.status(400).json({ success: false, message: 'Please enter the 6-digit code from your email.' });
    }
    if (!password || password.length < PASSWORD_MIN_LENGTH) {
      return res.status(400).json({ success: false, message: `New password must be at least ${PASSWORD_MIN_LENGTH} characters long.` });
    }

    const normalizedEmail = email.toLowerCase().trim();

    // SECURITY: Check OTP attempt limit before doing any DB lookup
    if (!checkOtpAttempts(normalizedEmail)) {
      return res.status(429).json({
        success: false,
        code: 'OTP_ATTEMPTS_EXCEEDED',
        errorCode: 'OTP_ATTEMPTS_EXCEEDED',
        message: 'Too many incorrect code attempts. Please request a new verification code.'
      });
    }

    const hashedOtp = crypto.createHash('sha256').update(String(otp).trim()).digest('hex');
    let user = null;

    if (isDbConnected()) {
      try {
        user = await Promise.race([
          User.findOne({
            email: normalizedEmail,
            resetPasswordToken: hashedOtp,
            resetPasswordExpires: { $gt: new Date() }
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT')), 2500))
        ]);
      } catch (err) {
        console.warn('[Auth] Mongo lookup failed, checking localDb:', err.message);
      }
    }

    if (!user) {
      const candidate = localDb.findUserByEmail(normalizedEmail);
      if (candidate &&
          candidate.resetPasswordToken === hashedOtp &&
          candidate.resetPasswordExpires &&
          new Date(candidate.resetPasswordExpires) > new Date()) {
        user = candidate;
      }
    }

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification code. Please request a new one.'
      });
    }

    // Success — reset attempt counter and invalidate the OTP immediately
    resetOtpAttempts(normalizedEmail);

    const newPasswordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    if (isDbConnected()) {
      try {
        const dbUser = await User.findOne({ email: normalizedEmail });
        if (dbUser) {
          dbUser.passwordHash = newPasswordHash;
          dbUser.resetPasswordToken = null;
          dbUser.resetPasswordExpires = null;
          await dbUser.save();
        }
      } catch (e) {}
    }

    const localCandidate = localDb.findUserByEmail(normalizedEmail);
    if (localCandidate) {
      localDb.updateUser(localCandidate.id, {
        passwordHash: newPasswordHash,
        resetPasswordToken: null,
        resetPasswordExpires: null
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Password updated successfully. You can now sign in with your new password.'
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
  googleSignIn,
  logout,
  getMe,
  completeOnboarding,
  forgotPassword,
  resetPassword,
  sendOtp,
  verifyOtpAndReset
};
