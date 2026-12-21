/**
 * Document Encryption & Decryption Service
 * Implements authenticated AES-256-GCM encryption with per-document scrypt key derivation.
 *
 * Security Properties:
 * - Never stores plaintext document passwords or derived keys.
 * - Uses a unique 32-byte random salt per document for scrypt KDF.
 * - Uses a unique 12-byte random IV/nonce per document for AES-256-GCM.
 * - Verifies a 16-byte GCM authentication tag on decryption, cryptographically
 *   rejecting wrong passwords and tampered ciphertexts.
 * - Never logs passwords, derived keys, salts, IVs, or plaintext contents.
 */

const crypto = require('crypto');
const path = require('path');

const ALGORITHM = 'aes-256-gcm';
const ALGORITHM_LABEL = 'AES-256-GCM';
const KDF_NAME = 'scrypt';
const DEFAULT_KDF_PARAMS = {
  N: 16384, // CPU/memory cost (2^14 — strong & responsive on Node servers)
  r: 8,
  p: 1,
  keyLen: 32 // 256-bit key
};
const SALT_BYTES = 32;
const IV_BYTES = 12; // NIST recommended 96-bit nonce for GCM
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 256;

/**
 * Derive a 256-bit symmetric key from a user-supplied document password and salt via scrypt.
 * Async to avoid blocking the Node.js event loop.
 */
const deriveKey = (password, saltBuffer, params = DEFAULT_KDF_PARAMS) => {
  return new Promise((resolve, reject) => {
    const N = Number(params.N) || DEFAULT_KDF_PARAMS.N;
    const r = Number(params.r) || DEFAULT_KDF_PARAMS.r;
    const p = Number(params.p) || DEFAULT_KDF_PARAMS.p;
    const keyLen = Number(params.keyLen) || DEFAULT_KDF_PARAMS.keyLen;
    // maxmem must exceed 128 * N * r
    const maxmem = Math.max(64 * 1024 * 1024, 256 * N * r);

    crypto.scrypt(password, saltBuffer, keyLen, { N, r, p, maxmem }, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(derivedKey);
    });
  });
};

/**
 * Validate document-specific password rules.
 * Returns { valid: boolean, message?: string }.
 */
const validateDocumentPassword = (password) => {
  if (typeof password !== 'string' || password.length === 0) {
    return { valid: false, message: 'A document-specific password is required to protect this file.' };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      message: `Document password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      message: `Document password cannot exceed ${MAX_PASSWORD_LENGTH} characters.`
    };
  }
  return { valid: true };
};

/**
 * Sanitize original filename preserving extension while preventing header injection or path traversal.
 */
const sanitizeDownloadFilename = (originalName, fallbackExt = '.bin') => {
  const base = path.basename(String(originalName || 'document')).replace(/[\r\n"\\/:*?<>|]/g, '_').trim();
  if (!base) return `document${fallbackExt}`;
  if (!path.extname(base) && fallbackExt) {
    return `${base}${fallbackExt}`;
  }
  return base;
};

/**
 * Determine MIME type safely from filename extension when missing/octet-stream.
 */
const resolveMimeType = (mimeType, fileName) => {
  const allowed = ['application/pdf', 'image/jpeg', 'image/png'];
  if (mimeType && allowed.includes(mimeType.toLowerCase())) {
    return mimeType.toLowerCase();
  }
  const ext = path.extname(fileName || '').toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  return 'application/octet-stream';
};

/**
 * Encrypt a plaintext Buffer with AES-256-GCM using a scrypt-derived key.
 * Zeroes the derived key buffer in memory immediately after encryption.
 *
 * @param {Buffer} plainBuffer - Original file bytes
 * @param {string} password - Document-specific password (never stored)
 * @param {Object} fileMeta - { originalFileName, originalMimeType }
 * @returns {Promise<{ encryptedBuffer: Buffer, encryption: Object }>}
 */
const encryptBuffer = async (plainBuffer, password, fileMeta = {}) => {
  if (!Buffer.isBuffer(plainBuffer) || plainBuffer.length === 0) {
    throw new Error('Cannot encrypt an empty file.');
  }

  const pwdCheck = validateDocumentPassword(password);
  if (!pwdCheck.valid) {
    const err = new Error(pwdCheck.message);
    err.statusCode = 400;
    err.code = 'INVALID_DOCUMENT_PASSWORD_FORMAT';
    throw err;
  }

  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  const key = await deriveKey(password, salt, DEFAULT_KDF_PARAMS);

  try {
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    const encryptedBuffer = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const originalFileName = sanitizeDownloadFilename(fileMeta.originalFileName || 'document');
    const originalMimeType = resolveMimeType(fileMeta.originalMimeType, originalFileName);

    return {
      encryptedBuffer,
      encryption: {
        algorithm: ALGORITHM_LABEL,
        kdf: KDF_NAME,
        kdfParams: { ...DEFAULT_KDF_PARAMS },
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        authTag: authTag.toString('base64'),
        originalFileName,
        originalMimeType,
        originalFileSize: plainBuffer.length,
        encryptedFileSize: encryptedBuffer.length,
        version: 1
      }
    };
  } finally {
    // Clear key material from memory promptly
    key.fill(0);
  }
};

/**
 * Decrypt an AES-256-GCM ciphertext Buffer using stored encryption metadata and user password.
 * Throws a clean error with code 'INVALID_DOCUMENT_PASSWORD' if password or authTag fails.
 *
 * @param {Buffer} encryptedBuffer - Raw ciphertext bytes
 * @param {Object} encryptionMeta - { algorithm, kdf, kdfParams, salt, iv, authTag }
 * @param {string} password - User-supplied document password
 * @returns {Promise<Buffer>} Decrypted original file bytes
 */
const decryptBuffer = async (encryptedBuffer, encryptionMeta, password) => {
  if (!Buffer.isBuffer(encryptedBuffer) || encryptedBuffer.length === 0) {
    const err = new Error('Encrypted document payload is missing or corrupted.');
    err.statusCode = 500;
    err.code = 'ENCRYPTED_DATA_MISSING';
    throw err;
  }

  if (!encryptionMeta || !encryptionMeta.salt || !encryptionMeta.iv || !encryptionMeta.authTag) {
    const err = new Error('Document encryption metadata is incomplete.');
    err.statusCode = 500;
    err.code = 'ENCRYPTION_METADATA_INVALID';
    throw err;
  }

  if (typeof password !== 'string' || password.length === 0) {
    const err = new Error('Document password is required.');
    err.statusCode = 400;
    err.code = 'DOCUMENT_PASSWORD_REQUIRED';
    throw err;
  }

  const salt = Buffer.from(encryptionMeta.salt, 'base64');
  const iv = Buffer.from(encryptionMeta.iv, 'base64');
  const authTag = Buffer.from(encryptionMeta.authTag, 'base64');
  const params = encryptionMeta.kdfParams || DEFAULT_KDF_PARAMS;

  const key = await deriveKey(password, salt, params);

  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encryptedBuffer), decipher.final()]);
    return decrypted;
  } catch (err) {
    const authErr = new Error('Incorrect document password. Please try again.');
    authErr.statusCode = 401;
    authErr.code = 'INVALID_DOCUMENT_PASSWORD';
    throw authErr;
  } finally {
    key.fill(0);
  }
};

/**
 * Strip sensitive storage URLs, Cloudinary identifiers, and cryptographic parameters
 * from a document object before sending it to the frontend.
 */
const sanitizeDocumentForClient = (doc) => {
  if (!doc) return doc;
  const plain = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  const id = plain.id || (plain._id ? plain._id.toString() : undefined);

  const hasEncryptedFile = Boolean(plain.isEncrypted);
  const hasStoredFile = Boolean(
    plain.cloudinaryPublicId ||
    plain.encryptedLocalPath ||
    (plain.fileUrl && String(plain.fileUrl).trim().length > 0)
  );

  // Never expose Cloudinary URLs, publicIds, encrypted paths, salt, IV, or authTag
  const encMeta = plain.encryption || {};
  const originalFileName = encMeta.originalFileName || plain.fileName || '';
  const originalMimeType = encMeta.originalMimeType || resolveMimeType(plain.mimeType, originalFileName);
  const originalFileSize = encMeta.originalFileSize || null;

  delete plain.cloudinaryUrl;
  delete plain.cloudinaryPublicId;
  delete plain.encryptedLocalPath;
  delete plain.encryption;
  delete plain.fileUrl; // Always route preview/download through authenticated backend endpoints
  delete plain.storageProvider;
  delete plain.storageResourceType;
  delete plain.storageDeliveryType;

  return {
    ...plain,
    id,
    _id: plain._id || id,
    isEncrypted: hasEncryptedFile,
    encryptionAlgo: hasEncryptedFile ? (encMeta.algorithm || ALGORITHM_LABEL) : null,
    fileName: originalFileName,
    mimeType: originalMimeType,
    originalFileSize,
    hasFile: hasStoredFile,
    storageStatus: hasEncryptedFile ? 'encrypted-vault' : (hasStoredFile ? 'standard-vault' : 'none')
  };
};

module.exports = {
  ALGORITHM_LABEL,
  KDF_NAME,
  MIN_PASSWORD_LENGTH,
  validateDocumentPassword,
  sanitizeDownloadFilename,
  resolveMimeType,
  encryptBuffer,
  decryptBuffer,
  sanitizeDocumentForClient
};
