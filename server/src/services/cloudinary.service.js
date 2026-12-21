const cloudinary = require('cloudinary').v2;
const path = require('path');
const fs = require('fs');
const config = require('../config/env');

// Initialize Cloudinary SDK if credentials exist
const rawCloudUrl = process.env.CLOUDINARY_URL || '';
const hasCloudinaryUrl = Boolean(
  rawCloudUrl &&
  !rawCloudUrl.includes('<your_api_key>') &&
  !rawCloudUrl.includes('YOUR_API_KEY') &&
  rawCloudUrl.startsWith('cloudinary://')
);

const isCloudinaryConfigured = Boolean(
  hasCloudinaryUrl ||
  (config.cloudinary.cloudName && config.cloudinary.apiKey && config.cloudinary.apiSecret)
);

if (isCloudinaryConfigured) {
  if (!hasCloudinaryUrl) {
    cloudinary.config({
      cloud_name: config.cloudinary.cloudName,
      api_key: config.cloudinary.apiKey,
      api_secret: config.cloudinary.apiSecret,
      secure: true
    });
  }
}

/**
 * Upload a local document or image to Cloudinary
 * 
 * @param {string} filePath - Absolute path to local file on disk
 * @param {Object} options - Custom upload options (folder, tags, etc.)
 * @returns {Promise<{ success: boolean, url: string, publicId: string, format: string, bytes: number }>}
 */
const uploadDocumentFile = async (filePath, options = {}) => {
  if (!isCloudinaryConfigured) {
    throw new Error('Cloudinary is not configured. Please set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.');
  }

  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`File not found at path: ${filePath}`);
  }

  const ext = path.extname(filePath).toLowerCase();
  const isPdf = ext === '.pdf';

  try {
    const uploadOptions = {
      folder: options.folder || 'doctrack/documents',
      resource_type: isPdf ? 'raw' : 'auto',
      use_filename: true,
      unique_filename: true,
      tags: options.tags || ['doctrack', 'document']
    };

    const result = await cloudinary.uploader.upload(filePath, uploadOptions);

    return {
      success: true,
      url: result.secure_url,
      publicId: result.public_id,
      format: result.format || (isPdf ? 'pdf' : ext.replace('.', '')),
      bytes: result.bytes
    };
  } catch (error) {
    console.error('[Cloudinary Upload Error]', error.message);
    throw new Error(`Cloudinary upload failed: ${error.message}`);
  }
};

/**
 * Upload an encrypted raw binary buffer directly to Cloudinary.
 * Plaintext is NEVER uploaded. No URL is returned to clients.
 *
 * @param {Buffer} buffer - AES-256-GCM encrypted ciphertext buffer
 * @param {Object} options - { folder, publicId, tags }
 * @returns {Promise<{ success: boolean, url: string, publicId: string, resourceType: string, deliveryType: string, bytes: number }>}
 */
const uploadEncryptedBuffer = (buffer, options = {}) => {
  return new Promise((resolve, reject) => {
    if (!isCloudinaryConfigured) {
      return reject(new Error('Cloudinary is not configured.'));
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return reject(new Error('Encrypted buffer is empty.'));
    }

    const folder = options.folder || 'doctrack/encrypted';
    const publicId = options.publicId || `enc_${Date.now()}_${Math.round(Math.random() * 1e9)}.enc`;

    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder,
        public_id: publicId,
        resource_type: 'raw',
        type: 'authenticated',
        overwrite: false,
        tags: options.tags || ['doctrack', 'encrypted-vault']
      },
      (error, result) => {
        if (error) {
          console.error('[Cloudinary Encrypted Upload Error]', error.message);
          return reject(new Error(`Cloudinary encrypted upload failed: ${error.message}`));
        }
        resolve({
          success: true,
          url: result.secure_url,
          publicId: result.public_id,
          resourceType: 'raw',
          deliveryType: 'authenticated',
          bytes: result.bytes
        });
      }
    );

    uploadStream.end(buffer);
  });
};

/**
 * Retrieve a stored file (encrypted raw or legacy image/raw) from Cloudinary strictly on the backend.
 * Returns raw Buffer bytes. Never sends Cloudinary URLs to browsers.
 *
 * @param {Object} target - { publicId, url, resourceType, deliveryType }
 * @returns {Promise<Buffer>}
 */
const downloadFileBuffer = async ({ publicId, url, resourceType = 'raw', deliveryType = 'authenticated' }) => {
  if (!isCloudinaryConfigured) {
    throw new Error('Cloudinary is not configured.');
  }

  let fetchUrl = '';
  if (publicId) {
    try {
      // Generate short-lived signed backend download URL
      fetchUrl = cloudinary.utils.private_download_url(publicId, '', {
        resource_type: resourceType || 'raw',
        type: deliveryType || 'authenticated',
        expires_at: Math.floor(Date.now() / 1000) + 120
      });
    } catch {
      fetchUrl = cloudinary.url(publicId, {
        resource_type: resourceType || 'raw',
        type: deliveryType || 'upload',
        sign_url: deliveryType !== 'upload',
        secure: true
      });
    }
  } else if (url && url.startsWith('https://res.cloudinary.com')) {
    fetchUrl = url;
  }

  if (!fetchUrl) {
    throw new Error('No valid Cloudinary storage identifier found.');
  }

  let response = await fetch(fetchUrl);
  // Fallback: if private_download_url returned 404/401 for an upload-type asset, try direct signed URL
  if (!response.ok && publicId) {
    const fallbackUrl = cloudinary.url(publicId, {
      resource_type: resourceType || 'raw',
      type: deliveryType || 'upload',
      sign_url: true,
      secure: true
    });
    response = await fetch(fallbackUrl);
  }
  // Fallback: legacy stored secure_url
  if (!response.ok && url && url.startsWith('https://res.cloudinary.com')) {
    response = await fetch(url);
  }

  if (!response.ok) {
    throw new Error(`Failed to retrieve stored file from Cloudinary (HTTP ${response.status}).`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
};

/**
 * Delete a file from Cloudinary given its publicId or secure_url, supporting raw/authenticated assets.
 *
 * @param {string} publicIdOrUrl
 * @param {Object} options - { resourceType, deliveryType }
 * @returns {Promise<{ success: boolean, result: string }>}
 */
const deleteDocumentFile = async (publicIdOrUrl, options = {}) => {
  if (!isCloudinaryConfigured || !publicIdOrUrl) {
    return { success: false, reason: 'Cloudinary not configured or empty target' };
  }

  try {
    let publicId = publicIdOrUrl;

    // If a full Cloudinary URL is provided, extract the publicId
    if (publicIdOrUrl.startsWith('http://') || publicIdOrUrl.startsWith('https://')) {
      if (!publicIdOrUrl.includes('cloudinary.com')) {
        // Not a Cloudinary file (e.g. local /uploads/ URL)
        return { success: false, reason: 'Not a Cloudinary URL' };
      }
      // Extract segment between /upload/ or /authenticated/ and extension
      const splitToken = publicIdOrUrl.includes('/authenticated/') ? '/authenticated/' : '/upload/';
      const urlParts = publicIdOrUrl.split(splitToken);
      if (urlParts.length > 1) {
        let postUpload = urlParts[1];
        // Strip optional signature s--xxx--/ and version prefix v1726000000/
        postUpload = postUpload.replace(/^s--[^/]+--\//, '').replace(/^v\d+\//, '');
        const extIdx = postUpload.lastIndexOf('.');
        if (extIdx !== -1 && !postUpload.endsWith('.pdf') && !postUpload.endsWith('.enc')) {
          publicId = postUpload.substring(0, extIdx);
        } else {
          publicId = postUpload;
        }
      }
    }

    const isRaw = options.resourceType === 'raw' || publicId.endsWith('.pdf') || publicId.includes('.pdf') || publicId.endsWith('.enc');
    const destroyOpts = {
      resource_type: isRaw ? 'raw' : (options.resourceType || 'image'),
      invalidate: true
    };
    if (options.deliveryType) {
      destroyOpts.type = options.deliveryType;
    }

    const result = await cloudinary.uploader.destroy(publicId, destroyOpts);

    return {
      success: result.result === 'ok' || result.result === 'not found',
      result: result.result
    };
  } catch (error) {
    console.warn('[Cloudinary Delete Warning]', error.message);
    return { success: false, error: error.message };
  }
};

module.exports = {
  isConfigured: () => isCloudinaryConfigured,
  uploadDocumentFile,
  uploadEncryptedBuffer,
  downloadFileBuffer,
  deleteDocumentFile
};
