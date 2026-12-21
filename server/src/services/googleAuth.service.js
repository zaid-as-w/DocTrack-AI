/**
 * Google OAuth 2.0 / Identity Services Token Verification Service
 * Verifies Google ID tokens cryptographically on the backend using Google's official OAuth2Client.
 * Never trusts client-supplied email, sub, or profile claims without signature verification.
 */

const { google } = require('googleapis');
const config = require('../config/env');

const getValidGoogleClientIds = () => {
  const candidates = [
    config.googleAuth?.clientId,
    process.env.GOOGLE_OAUTH_CLIENT_ID,
    process.env.GOOGLE_AUTH_CLIENT_ID,
    process.env.VITE_GOOGLE_CLIENT_ID,
    config.gmail?.clientId
  ];
  return [...new Set(candidates.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean))];
};

const isGoogleAuthConfigured = () => getValidGoogleClientIds().length > 0;

/**
 * Verify a Google Identity Services ID token (JWT credential string).
 * Returns verified identity { googleId, email, name, picture, emailVerified }.
 */
const verifyGoogleIdToken = async (idToken) => {
  if (!idToken || typeof idToken !== 'string' || idToken.trim().length < 20) {
    const err = new Error('A valid Google ID token credential is required.');
    err.statusCode = 400;
    err.code = 'MISSING_GOOGLE_TOKEN';
    throw err;
  }

  const audiences = getValidGoogleClientIds();
  if (audiences.length === 0) {
    const err = new Error('Google Sign-In is not configured on the server. Please set GOOGLE_OAUTH_CLIENT_ID.');
    err.statusCode = 503;
    err.code = 'GOOGLE_AUTH_NOT_CONFIGURED';
    throw err;
  }

  try {
    const client = new google.auth.OAuth2(audiences[0]);
    const ticket = await client.verifyIdToken({
      idToken: idToken.trim(),
      audience: audiences
    });

    const payload = ticket.getPayload();
    if (!payload || !payload.sub || !payload.email) {
      const err = new Error('Google token verification did not return required account information.');
      err.statusCode = 401;
      err.code = 'INVALID_GOOGLE_TOKEN';
      throw err;
    }

    if (payload.email_verified !== true) {
      const err = new Error('Your Google account email address is not verified.');
      err.statusCode = 401;
      err.code = 'GOOGLE_EMAIL_UNVERIFIED';
      throw err;
    }

    return {
      googleId: payload.sub,
      email: payload.email.toLowerCase().trim(),
      name: (payload.name || payload.given_name || payload.email.split('@')[0] || 'User').trim(),
      picture: payload.picture || '',
      emailVerified: true
    };
  } catch (err) {
    if (err.statusCode) throw err;
    const authErr = new Error('Google authentication failed or token expired. Please try signing in again.');
    authErr.statusCode = 401;
    authErr.code = 'INVALID_GOOGLE_TOKEN';
    throw authErr;
  }
};

module.exports = {
  isGoogleAuthConfigured,
  getValidGoogleClientIds,
  verifyGoogleIdToken
};
