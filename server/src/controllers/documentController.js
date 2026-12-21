const path = require('path');
const fs = require('fs');
const Document = require('../models/Document');
const ActivityLog = require('../models/ActivityLog');
const { isDbConnected } = require('../config/db');
const {
  getDocuments,
  getDocumentById: getLocalDocById,
  addDocument: addLocalDoc,
  updateDocument: updateLocalDoc,
  deleteDocument: deleteLocalDoc,
  calculateExpiryStatus
} = require('../services/documentStore');
const { ocrService } = require('../services/ocr');
const cloudinaryService = require('../services/cloudinary.service');
const {
  validateDocumentPassword,
  sanitizeDownloadFilename,
  resolveMimeType,
  encryptBuffer,
  decryptBuffer,
  sanitizeDocumentForClient
} = require('../services/encryption.service');
const { checkAndDispatchExpiryNotification, dispatchDocumentUploadedNotification } = require('../services/notificationService');
const documentProcessingQueue = require('../services/documentProcessingQueue');

const uploadsDir = path.resolve(__dirname, '../../uploads');

/**
 * Format bytes to human-readable string
 */
const formatFileSize = (bytes) => {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

/**
 * Fetch a document record owned by the authenticated user (full raw record incl. internal storage/crypto fields)
 */
const findOwnedDocumentRaw = async (id, userId) => {
  if (isDbConnected()) {
    const mongoose = require('mongoose');
    if (mongoose.Types.ObjectId.isValid(id)) {
      return Document.findOne({ _id: id, userId });
    }
    return Document.findOne({ $or: [{ id }, { docNumber: id }], userId });
  }
  return getLocalDocById(id, userId);
};

/**
 * Retrieve raw stored bytes (encrypted ciphertext for encrypted docs, or original bytes for legacy docs)
 * strictly on the backend. Never exposes storage URLs to clients.
 */
const fetchStoredFileBuffer = async (doc) => {
  // 1. Cloudinary stored encrypted or legacy file
  if (doc.cloudinaryPublicId || (doc.cloudinaryUrl && doc.cloudinaryUrl.includes('cloudinary.com')) || (doc.fileUrl && doc.fileUrl.includes('cloudinary.com'))) {
    return cloudinaryService.downloadFileBuffer({
      publicId: doc.cloudinaryPublicId || '',
      url: doc.cloudinaryUrl || doc.fileUrl || '',
      resourceType: doc.storageResourceType || (doc.isEncrypted ? 'raw' : undefined),
      deliveryType: doc.storageDeliveryType || (doc.isEncrypted ? 'authenticated' : 'upload')
    });
  }

  // 2. Local encrypted .enc file
  if (doc.encryptedLocalPath) {
    const safeName = path.basename(doc.encryptedLocalPath);
    const encPath = path.resolve(uploadsDir, safeName);
    if (fs.existsSync(encPath)) {
      return fs.readFileSync(encPath);
    }
  }

  // 3. Legacy local plaintext file in /uploads/
  if (doc.fileUrl && doc.fileUrl.startsWith('/uploads/')) {
    const safeName = path.basename(doc.fileUrl.replace('/uploads/', ''));
    const localPath = path.resolve(uploadsDir, safeName);
    if (fs.existsSync(localPath)) {
      return fs.readFileSync(localPath);
    }
  }

  const err = new Error('Stored file could not be located in the vault.');
  err.statusCode = 404;
  err.code = 'STORED_FILE_NOT_FOUND';
  throw err;
};

/**
 * Safely delete temporary plaintext file if it exists
 */
const safeUnlink = (filePath) => {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (e) {
    console.warn('[DocumentController] File cleanup warning:', e.message);
  }
};

/**
 * Build RFC 5987 safe Content-Disposition header
 */
const buildContentDisposition = (dispositionType, filename) => {
  const safeAscii = sanitizeDownloadFilename(filename).replace(/[^\x20-\x7E]/g, '_');
  const encoded = encodeURIComponent(sanitizeDownloadFilename(filename));
  return `${dispositionType}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
};

/**
 * Get all documents with optional filtering (sanitized — never leaks Cloudinary URLs or crypto metadata)
 * GET /api/documents
 */
const getAllDocuments = async (req, res, next) => {
  try {
    const { profileId, categoryId, status, q } = req.query;
    const userId = req.user?.id;

    let docs = [];

    if (isDbConnected()) {
      const query = { userId };
      if (profileId && profileId !== 'all') query.profileId = profileId;
      if (categoryId && categoryId !== 'all') query.categoryId = categoryId;
      if (status && status !== 'ALL') query.status = status;
      if (q && q.trim()) {
        query.$or = [
          { title: { $regex: q.trim(), $options: 'i' } },
          { docNumber: { $regex: q.trim(), $options: 'i' } },
          { profileName: { $regex: q.trim(), $options: 'i' } }
        ];
      }

      docs = await Document.find(query)
        .select('-ocrText')
        .sort({ updatedAt: -1 })
        .lean();
    } else {
      docs = getDocuments(userId);

      if (profileId && profileId !== 'all') {
        docs = docs.filter(d => d.profileId === profileId);
      }
      if (categoryId && categoryId !== 'all') {
        docs = docs.filter(d => d.categoryId === categoryId);
      }
      if (status && status !== 'ALL') {
        docs = docs.filter(d => d.status === status);
      }
      if (q && q.trim()) {
        const queryTerm = q.toLowerCase().trim();
        docs = docs.filter(
          d =>
            d.title.toLowerCase().includes(queryTerm) ||
            (d.docNumber && d.docNumber.toLowerCase().includes(queryTerm)) ||
            (d.profileName && d.profileName.toLowerCase().includes(queryTerm))
        );
      }
    }

    const sanitizedDocs = (docs || []).map(sanitizeDocumentForClient);

    res.setHeader('Cache-Control', 'no-store, private');
    return res.status(200).json({
      success: true,
      count: sanitizedDocs.length,
      data: sanitizedDocs
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get single document by ID (sanitized — never leaks Cloudinary URLs or crypto metadata)
 * GET /api/documents/:id
 */
const getDocumentById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!id || id === 'undefined' || id === 'null') {
      return res.status(400).json({
        success: false,
        status: 'error',
        code: 'INVALID_DOCUMENT_ID',
        errorCode: 'INVALID_DOCUMENT_ID',
        message: 'A valid document ID is required.'
      });
    }

    const doc = await findOwnedDocumentRaw(id, userId);

    if (!doc) {
      return res.status(404).json({
        success: false,
        status: 'error',
        code: 'DOCUMENT_NOT_FOUND',
        errorCode: 'DOCUMENT_NOT_FOUND',
        message: `Document ${id} not found.`
      });
    }

    return res.status(200).json({
      success: true,
      data: sanitizeDocumentForClient(doc)
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Upload and index a new document.
 * When a file is uploaded, it MUST be protected with a document-specific password:
 *  - Encrypted with AES-256-GCM + scrypt (unique salt & IV)
 *  - Encrypted ciphertext uploaded to Cloudinary (resource_type: raw, authenticated) or local .enc fallback
 *  - Original plaintext file is NEVER stored in Cloudinary and is deleted right after OCR finishes
 * POST /api/documents/upload & POST /api/documents
 */
const uploadDocument = async (req, res, next) => {
  let tempPlainPath = req.file ? req.file.path : null;
  let tempEncLocalPath = null;
  let deletePlainInCatch = true;

  try {
    const userId = req.user?.id;
    let {
      title,
      category = 'Other Documents',
      categoryId = 'other',
      profileId = 'self',
      profileName = 'Personal Vault',
      docNumber = '',
      holderName = '',
      dateOfBirth = '',
      country = '',
      address = '',
      issueDate = '',
      expiryDate = '',
      issuingAuthority = '',
      placeOfIssue = '',
      summary = '',
      documentPassword
    } = req.body;

    // Require document-specific password for real uploaded files
    let isEncrypted = false;
    let encryptionMeta = null;
    let cloudinaryUrl = '';
    let cloudinaryPublicId = '';
    let storageProvider = 'none';
    let storageResourceType = 'raw';
    let storageDeliveryType = 'authenticated';
    let encryptedLocalPath = '';
    let fileName = 'manual_entry.pdf';
    let mimeType = 'application/pdf';
    let fileUrl = '';
    let fileSize = '—';

    if (req.file) {
      const pwdCheck = validateDocumentPassword(documentPassword);
      if (!pwdCheck.valid) {
        safeUnlink(tempPlainPath);
        return res.status(400).json({
          success: false,
          status: 'error',
          code: 'INVALID_DOCUMENT_PASSWORD',
          errorCode: 'INVALID_DOCUMENT_PASSWORD',
          message: pwdCheck.message
        });
      }

      fileName = sanitizeDownloadFilename(req.file.originalname);
      mimeType = resolveMimeType(req.file.mimetype, fileName);
      fileSize = formatFileSize(req.file.size);

      // If title not provided, auto-derive from original filename
      if (!title || !title.trim()) {
        const cleanName = fileName.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');
        title = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);
      }

      // Encrypt original file bytes with AES-256-GCM + scrypt
      const plainBuffer = fs.readFileSync(req.file.path);
      const encryptedResult = await encryptBuffer(plainBuffer, documentPassword, {
        originalFileName: fileName,
        originalMimeType: mimeType
      });

      isEncrypted = true;
      encryptionMeta = encryptedResult.encryption;
      // Clear reference to plaintext buffer promptly
      plainBuffer.fill(0);

      // Store encrypted ciphertext in Cloudinary (internal only) or fallback to encrypted local .enc file
      if (cloudinaryService.isConfigured()) {
        try {
          const encPublicId = `enc_${Date.now()}_${Math.round(Math.random() * 1e9)}.enc`;
          const cloudRes = await cloudinaryService.uploadEncryptedBuffer(encryptedResult.encryptedBuffer, {
            folder: `doctrack/${userId || 'general'}/encrypted`,
            publicId: encPublicId,
            tags: ['doctrack', 'encrypted-vault']
          });
          cloudinaryUrl = cloudRes.url;
          cloudinaryPublicId = cloudRes.publicId;
          storageProvider = 'cloudinary';
          storageResourceType = cloudRes.resourceType || 'raw';
          storageDeliveryType = cloudRes.deliveryType || 'authenticated';
        } catch (cloudErr) {
          console.warn('[DocumentController] Cloudinary encrypted upload failed, falling back to local encrypted vault:', cloudErr.message);
        }
      }

      if (storageProvider !== 'cloudinary') {
        if (!fs.existsSync(uploadsDir)) {
          fs.mkdirSync(uploadsDir, { recursive: true });
        }
        const safeBase = path.parse(fileName).name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50) || 'doc';
        const encFilename = `${safeBase}-${Date.now()}-${Math.round(Math.random() * 1e9)}.enc`;
        tempEncLocalPath = path.resolve(uploadsDir, encFilename);
        fs.writeFileSync(tempEncLocalPath, encryptedResult.encryptedBuffer);
        encryptedLocalPath = encFilename;
        storageProvider = 'local';
        storageResourceType = 'raw';
        storageDeliveryType = 'local';
      }

      // Never expose raw Cloudinary URL or local file path on encrypted documents
      fileUrl = '';
    }

    if (!title || !title.trim()) {
      safeUnlink(tempPlainPath);
      safeUnlink(tempEncLocalPath);
      return res.status(400).json({
        success: false,
        message: 'Document title is required.'
      });
    }

    const isAsync = Boolean(req.file) || Boolean(req.body?.templateId) || req.body?.isAsync === 'true' || req.body?.isAsync === true;

    // Initial date normalization if provided
    const normalizedIssueDate = ocrService.normalizeDate(issueDate) || issueDate || '';
    let normalizedExpiryDate = null;
    if (expiryDate && typeof expiryDate === 'string' && expiryDate.trim()) {
      if (/perpetual|lifetime|never|no expiry/i.test(expiryDate.trim())) {
        normalizedExpiryDate = 'Perpetual';
      } else {
        normalizedExpiryDate = ocrService.normalizeDate(expiryDate.trim()) || expiryDate.trim();
      }
    }

    let status = 'ACTIVE';
    let daysLeft = null;
    if (normalizedExpiryDate && normalizedExpiryDate !== 'Perpetual') {
      const expEval = calculateExpiryStatus(normalizedExpiryDate);
      status = expEval.status;
      daysLeft = expEval.daysLeft;
    }

    const docPayload = {
      userId,
      title: title.trim(),
      category: category.trim(),
      categoryId: categoryId.trim(),
      profileId: profileId.trim(),
      profileName: profileName.trim(),
      docNumber: docNumber.trim(),
      holderName: holderName.trim(),
      dateOfBirth: dateOfBirth.trim(),
      country: country.trim() || 'India',
      address: address.trim(),
      issueDate: normalizedIssueDate,
      expiryDate: normalizedExpiryDate || '',
      status,
      daysLeft,
      issuingAuthority: issuingAuthority.trim(),
      placeOfIssue: placeOfIssue.trim(),
      needsVerification: !normalizedExpiryDate,
      fileName,
      mimeType,
      fileUrl,
      cloudinaryUrl,
      cloudinaryPublicId,
      storageProvider,
      storageResourceType,
      storageDeliveryType,
      encryptedLocalPath,
      isEncrypted,
      ...(isEncrypted && encryptionMeta ? { encryption: encryptionMeta } : {}),
      fileSize,
      uploadedAt: new Date().toISOString(),
      verified: Boolean(normalizedExpiryDate),
      renewalRequired: status === 'EXPIRING_SOON' || status === 'EXPIRED',
      summary: summary.trim() || `Encrypted document stored securely under ${profileName}.`,
      ocrText: req.body.ocrText || '',
      ocrConfidence: req.body.ocrConfidence ? parseFloat(req.body.ocrConfidence) : null,
      ocrProcessed: false,
      processingStatus: isAsync ? 'processing' : 'completed',
      processingStage: isAsync ? 'queued' : 'completed',
      ocrStatus: isAsync ? 'pending' : 'completed',
      metadataStatus: isAsync ? 'pending' : 'completed',
      processingError: '',
      documentType: '',
      classificationConfidence: null,
      sensitivity: req.body.sensitivity || 'STANDARD',
      tags: [],
      classification: null,
      extractedMetadata: {},
      notificationHistory: []
    };

    let savedDoc = null;

    if (isDbConnected()) {
      savedDoc = await Document.create(docPayload);
      await ActivityLog.create({
        userId,
        type: 'UPLOAD',
        title: `Encrypted Document Uploaded: ${docPayload.title}`,
        description: `Encrypted (AES-256-GCM) and stored under ${docPayload.profileName}.`
      });
    } else {
      docPayload.id = `doc-${Date.now()}`;
      savedDoc = addLocalDoc(docPayload);
    }

    const documentId = savedDoc._id ? savedDoc._id.toString() : savedDoc.id;

    // Immediately dispatch upload notification and immediate expiry check
    setImmediate(() => {
      dispatchDocumentUploadedNotification({
        document: savedDoc,
        user: req.user
      }).catch(err => console.warn('[DocumentController] Upload notification warning:', err.message));

      const isPerpetual = !normalizedExpiryDate || normalizedExpiryDate === 'Perpetual' || /perpetual|lifetime|never|no expiry/i.test(normalizedExpiryDate);
      if (!isPerpetual && daysLeft !== null && (daysLeft <= 180 || status === 'EXPIRING_SOON' || status === 'EXPIRED')) {
        checkAndDispatchExpiryNotification({
          document: savedDoc,
          user: req.user,
          thresholdDays: status === 'EXPIRED' ? -1 : 180,
          isImmediate: true
        }).catch(err => console.warn('[DocumentController] Expiry notification warning:', err.message));
      }
    });

    // Trigger background OCR pipeline — temp plaintext file is deleted strictly inside queue finally()
    if (isAsync) {
      deletePlainInCatch = false;
      documentProcessingQueue.enqueue(savedDoc, {
        user: req.user,
        filePath: tempPlainPath,
        deleteTempFileAfterProcessing: Boolean(isEncrypted && tempPlainPath),
        body: req.body
      });
    } else if (isEncrypted && tempPlainPath) {
      safeUnlink(tempPlainPath);
    }

    const safeDoc = sanitizeDocumentForClient(savedDoc);

    return res.status(201).json({
      success: true,
      message: isEncrypted
        ? 'Document encrypted with AES-256-GCM and uploaded securely.'
        : (isAsync ? 'Document uploaded successfully. Processing started.' : 'Document created successfully.'),
      documentId,
      processingStatus: safeDoc.processingStatus,
      data: safeDoc
    });
  } catch (error) {
    if (deletePlainInCatch) safeUnlink(tempPlainPath);
    if (tempEncLocalPath && error.statusCode) safeUnlink(tempEncLocalPath);
    next(error);
  }
};

/**
 * Shared backend decryption & streaming handler for preview (inline) and download (attachment).
 * Never redirects to Cloudinary or returns storage URLs.
 */
const streamDecryptedDocument = async (req, res, next, dispositionType) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const password = req.body?.password;

    if (!id || id === 'undefined' || id === 'null') {
      return res.status(400).json({
        success: false,
        code: 'INVALID_DOCUMENT_ID',
        message: 'A valid document ID is required.'
      });
    }

    const doc = await findOwnedDocumentRaw(id, userId);
    if (!doc) {
      return res.status(404).json({
        success: false,
        code: 'DOCUMENT_NOT_FOUND',
        message: 'Document not found.'
      });
    }

    // Retrieve stored bytes internally from Cloudinary or local disk
    let storedBuffer;
    try {
      storedBuffer = await fetchStoredFileBuffer(doc);
    } catch (fetchErr) {
      return res.status(fetchErr.statusCode || 502).json({
        success: false,
        code: fetchErr.code || 'STORAGE_RETRIEVAL_FAILED',
        message: fetchErr.message || 'Could not retrieve stored file from vault.'
      });
    }

    let outputBuffer = storedBuffer;
    let outputFilename = sanitizeDownloadFilename(doc.encryption?.originalFileName || doc.fileName || `${doc.title || 'document'}.pdf`);
    let outputMime = resolveMimeType(doc.encryption?.originalMimeType || doc.mimeType, outputFilename);

    if (doc.isEncrypted) {
      if (typeof password !== 'string' || password.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'DOCUMENT_PASSWORD_REQUIRED',
          message: 'Please enter the document password to unlock this file.'
        });
      }

      try {
        outputBuffer = await decryptBuffer(storedBuffer, doc.encryption, password);
      } catch (decErr) {
        return res.status(decErr.statusCode || 401).json({
          success: false,
          code: decErr.code || 'INVALID_DOCUMENT_PASSWORD',
          message: decErr.message || 'Incorrect document password. Please try again.'
        });
      } finally {
        storedBuffer.fill(0);
      }
    }

    res.setHeader('Content-Type', outputMime);
    res.setHeader('Content-Disposition', buildContentDisposition(dispositionType, outputFilename));
    res.setHeader('Content-Length', outputBuffer.length);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Document-Filename', encodeURIComponent(outputFilename));
    res.setHeader('X-Document-Mime', outputMime);

    return res.status(200).send(outputBuffer);
  } catch (error) {
    next(error);
  }
};

/**
 * Preview a document inline after password verification & decryption
 * POST /api/documents/:id/preview
 */
const previewDocument = (req, res, next) => streamDecryptedDocument(req, res, next, 'inline');

/**
 * Download the original decrypted document directly as a browser attachment
 * POST /api/documents/:id/download
 */
const downloadDocument = (req, res, next) => streamDecryptedDocument(req, res, next, 'attachment');

/**
 * Get real-time document processing and OCR status (sanitized)
 * GET /api/documents/:id/status
 */
const getDocumentStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!id || id === 'undefined' || id === 'null') {
      return res.status(400).json({
        success: false,
        status: 'error',
        code: 'INVALID_DOCUMENT_ID',
        message: 'A valid document ID is required.'
      });
    }

    const doc = await findOwnedDocumentRaw(id, userId);

    if (!doc) {
      return res.status(404).json({
        success: false,
        status: 'error',
        code: 'DOCUMENT_NOT_FOUND',
        message: `Document ${id} not found.`
      });
    }

    const docId = doc._id ? doc._id.toString() : doc.id;
    return res.status(200).json({
      success: true,
      documentId: docId,
      processingStatus: doc.processingStatus || 'completed',
      processingStage: doc.processingStage || 'completed',
      ocrStatus: doc.ocrStatus || 'completed',
      metadataStatus: doc.metadataStatus || 'completed',
      processingError: doc.processingError || '',
      data: sanitizeDocumentForClient(doc)
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Retry or re-trigger document OCR analysis without re-uploading file.
 * For encrypted documents, password must be provided so the backend can decrypt securely into a short-lived temp file.
 * POST /api/documents/:id/retry-ocr & POST /api/documents/:id/process
 */
const retryDocumentOCR = async (req, res, next) => {
  let tempFilePath = null;
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const password = req.body?.password;

    if (!id || id === 'undefined' || id === 'null') {
      return res.status(400).json({
        success: false,
        status: 'error',
        code: 'INVALID_DOCUMENT_ID',
        message: 'A valid document ID is required.'
      });
    }

    let doc = await findOwnedDocumentRaw(id, userId);

    if (!doc) {
      return res.status(404).json({
        success: false,
        status: 'error',
        code: 'DOCUMENT_NOT_FOUND',
        message: `Document ${id} not found.`
      });
    }

    const docId = doc._id ? doc._id.toString() : doc.id;

    if (documentProcessingQueue.isProcessing(docId)) {
      return res.status(200).json({
        success: true,
        message: 'Document analysis is already currently in progress.',
        documentId: docId,
        processingStatus: 'processing'
      });
    }

    if (doc.isEncrypted) {
      if (typeof password !== 'string' || !password) {
        return res.status(400).json({
          success: false,
          code: 'DOCUMENT_PASSWORD_REQUIRED',
          message: 'Please enter the document password to unlock this file before re-running OCR.'
        });
      }
      const encBuf = await fetchStoredFileBuffer(doc);
      const plainBuf = await decryptBuffer(encBuf, doc.encryption, password);
      encBuf.fill(0);
      const ext = path.extname(doc.encryption?.originalFileName || doc.fileName || '.pdf') || '.pdf';
      tempFilePath = path.resolve(uploadsDir, `tmp_ocr_${Date.now()}_${Math.round(Math.random() * 1e9)}${ext}`);
      fs.writeFileSync(tempFilePath, plainBuf);
      plainBuf.fill(0);
    }

    const resetUpdates = {
      processingStatus: 'processing',
      processingStage: 'queued',
      ocrStatus: 'processing',
      processingError: ''
    };

    if (isDbConnected()) {
      doc = await Document.findByIdAndUpdate(docId, resetUpdates, { new: true });
    } else {
      doc = updateLocalDoc(docId, resetUpdates);
    }

    documentProcessingQueue.enqueue(doc, {
      user: req.user,
      filePath: tempFilePath,
      deleteTempFileAfterProcessing: Boolean(tempFilePath),
      isRetry: true
    });

    return res.status(200).json({
      success: true,
      message: 'Document analysis retry started successfully.',
      documentId: docId,
      processingStatus: 'processing',
      data: sanitizeDocumentForClient(doc)
    });
  } catch (error) {
    safeUnlink(tempFilePath);
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code || 'OCR_RETRY_FAILED',
        message: error.message
      });
    }
    next(error);
  }
};

/**
 * Update an existing document's metadata (never allows overwriting encryption or storage internals)
 * PUT /api/documents/:id
 */
const updateDocument = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const updates = { ...req.body };

    // Prevent changing ownership, encryption metadata, or internal storage pointers
    delete updates.userId;
    delete updates.isEncrypted;
    delete updates.encryption;
    delete updates.cloudinaryUrl;
    delete updates.cloudinaryPublicId;
    delete updates.encryptedLocalPath;
    delete updates.storageProvider;
    delete updates.storageResourceType;
    delete updates.storageDeliveryType;
    delete updates.fileUrl;
    delete updates.documentPassword;
    delete updates.password;

    if (updates.expiryDate) {
      const normalizedExp = ocrService.normalizeDate(updates.expiryDate) || updates.expiryDate;
      updates.expiryDate = normalizedExp;
      const { status, daysLeft } = calculateExpiryStatus(normalizedExp);
      updates.status = status;
      updates.daysLeft = daysLeft;
      updates.renewalRequired = status === 'EXPIRING_SOON' || status === 'EXPIRED';
      updates.needsVerification = false;
      updates.verified = true;
    }

    let updatedDoc = null;

    if (isDbConnected()) {
      const mongoose = require('mongoose');
      const filter = mongoose.Types.ObjectId.isValid(id) ? { _id: id, userId } : { id, userId };
      updatedDoc = await Document.findOneAndUpdate(filter, updates, { new: true });
    } else {
      const existing = getLocalDocById(id, userId);
      if (existing) {
        updatedDoc = updateLocalDoc(id, updates);
      }
    }

    if (!updatedDoc) {
      return res.status(404).json({
        success: false,
        status: 'error',
        code: 'DOCUMENT_NOT_FOUND',
        errorCode: 'DOCUMENT_NOT_FOUND',
        message: `Document ${id} not found.`
      });
    }

    if (updatedDoc.status === 'EXPIRING_SOON' || updatedDoc.status === 'EXPIRED') {
      const thresholdDays = parseInt(process.env.EXPIRY_REMINDER_THRESHOLD_DAYS || '30', 10);
      try {
        await checkAndDispatchExpiryNotification({
          document: updatedDoc,
          user: req.user,
          thresholdDays
        });
      } catch (e) {}
    }

    return res.status(200).json({
      success: true,
      message: 'Document updated successfully.',
      data: sanitizeDocumentForClient(updatedDoc)
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Delete a document securely:
 * - For encrypted documents, verifies ownership AND document-specific password BEFORE deleting anything.
 * - Deletes the stored Cloudinary encrypted asset first to avoid leaving inconsistent database records on failure.
 * DELETE /api/documents/:id
 */
const deleteDocument = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const password = req.body?.password;

    if (!id || id === 'undefined' || id === 'null') {
      return res.status(400).json({
        success: false,
        status: 'error',
        code: 'INVALID_DOCUMENT_ID',
        message: 'A valid document ID is required.'
      });
    }

    const doc = await findOwnedDocumentRaw(id, userId);
    if (!doc) {
      return res.status(404).json({
        success: false,
        status: 'error',
        code: 'DOCUMENT_NOT_FOUND',
        errorCode: 'DOCUMENT_NOT_FOUND',
        message: `Document ${id} not found.`
      });
    }

    // For encrypted documents: verify password via AES-256-GCM decryption BEFORE removing any data
    if (doc.isEncrypted) {
      if (typeof password !== 'string' || password.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'DOCUMENT_PASSWORD_REQUIRED',
          message: 'Please enter the document password to confirm deletion.'
        });
      }

      let storedBuffer = null;
      try {
        storedBuffer = await fetchStoredFileBuffer(doc);
        const checkDecrypted = await decryptBuffer(storedBuffer, doc.encryption, password);
        checkDecrypted.fill(0);
      } catch (verifyErr) {
        // Distinguish wrong password from storage retrieval issue
        if (verifyErr.code === 'INVALID_DOCUMENT_PASSWORD') {
          return res.status(401).json({
            success: false,
            code: 'INVALID_DOCUMENT_PASSWORD',
            message: 'Incorrect document password. Deletion cancelled.'
          });
        }
        return res.status(verifyErr.statusCode || 500).json({
          success: false,
          code: verifyErr.code || 'DELETE_VERIFICATION_FAILED',
          message: verifyErr.message || 'Unable to verify document password for deletion.'
        });
      } finally {
        if (storedBuffer) storedBuffer.fill(0);
      }
    }

    // 1. Delete from Cloudinary FIRST (abort DB deletion if Cloudinary fails on an encrypted cloud asset)
    const cloudTarget = doc.cloudinaryPublicId || (doc.cloudinaryUrl && doc.cloudinaryUrl.includes('cloudinary.com') ? doc.cloudinaryUrl : null) || (doc.fileUrl && doc.fileUrl.includes('cloudinary.com') ? doc.fileUrl : null);
    if (cloudTarget && cloudinaryService.isConfigured()) {
      const cloudDelete = await cloudinaryService.deleteDocumentFile(cloudTarget, {
        resourceType: doc.storageResourceType || (doc.isEncrypted ? 'raw' : undefined),
        deliveryType: doc.storageDeliveryType || (doc.isEncrypted ? 'authenticated' : undefined)
      });
      if (!cloudDelete.success && doc.isEncrypted && cloudDelete.error) {
        return res.status(502).json({
          success: false,
          code: 'STORAGE_DELETE_FAILED',
          message: 'Failed to delete the encrypted file from cloud storage. No records were removed; please retry.'
        });
      }
    }

    // 2. Delete local encrypted .enc file or legacy local file if present
    if (doc.encryptedLocalPath) {
      safeUnlink(path.resolve(uploadsDir, path.basename(doc.encryptedLocalPath)));
    }
    if (doc.fileUrl && doc.fileUrl.startsWith('/uploads/')) {
      safeUnlink(path.resolve(uploadsDir, path.basename(doc.fileUrl.replace('/uploads/', ''))));
    }

    // 3. Delete MongoDB / LocalDB record only after storage cleanup succeeds
    if (isDbConnected()) {
      const mongoose = require('mongoose');
      const filter = mongoose.Types.ObjectId.isValid(id) ? { _id: id, userId } : { id, userId };
      await Document.findOneAndDelete(filter);
    } else {
      deleteLocalDoc(id);
    }

    return res.status(200).json({
      success: true,
      message: 'Document and its stored encrypted file were deleted permanently.'
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getAllDocuments,
  getDocumentById,
  uploadDocument,
  previewDocument,
  downloadDocument,
  updateDocument,
  deleteDocument,
  getDocumentStatus,
  retryDocumentOCR
};
