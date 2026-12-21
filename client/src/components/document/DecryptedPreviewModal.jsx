import React, { useEffect, useState } from 'react';
import { X, Download, FileText, ShieldCheck } from 'lucide-react';
import { triggerBlobDownload } from '../../services/api';

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
};

/**
 * In-memory decrypted document viewer modal.
 * Creates an ephemeral Blob URL strictly for the active modal session and revokes it on close.
 * Never loads or exposes any Cloudinary URL.
 */
export default function DecryptedPreviewModal({ isOpen, previewData, onClose }) {
  const [objectUrl, setObjectUrl] = useState(null);

  useEffect(() => {
    if (!isOpen || !previewData?.blob) {
      setObjectUrl(null);
      return;
    }
    const url = window.URL.createObjectURL(previewData.blob);
    setObjectUrl(url);

    return () => {
      window.URL.revokeObjectURL(url);
    };
  }, [isOpen, previewData]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen || !previewData) return null;

  const mime = (previewData.mimeType || '').toLowerCase();
  const isPdf = mime === 'application/pdf' || (previewData.fileName || '').toLowerCase().endsWith('.pdf');
  const isImage = mime.startsWith('image/') || /\.(jpg|jpeg|png)$/i.test(previewData.fileName || '');

  const handleDownload = () => {
    if (previewData.blob) {
      triggerBlobDownload(previewData.blob, previewData.fileName || 'document');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Decrypted preview of ${previewData.fileName || 'document'}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.25rem',
        zIndex: 1400
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '980px',
          maxHeight: '90vh',
          backgroundColor: '#FFFFFF',
          borderRadius: 'var(--radius-xl)',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.4)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '1rem 1.35rem',
            borderBottom: '1px solid var(--border-light)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1rem',
            backgroundColor: '#FFFFFF'
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <ShieldCheck size={17} color="#059669" style={{ flexShrink: 0 }} />
              <span
                style={{
                  fontWeight: 800,
                  fontSize: '0.98rem',
                  color: 'var(--text-primary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap'
                }}
              >
                Decrypted Preview: {previewData.fileName || 'Document'}
              </span>
            </div>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: '2px', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
              Type: {mime || 'BINARY'} • Size: {formatBytes(previewData.size || previewData.blob?.size)}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexShrink: 0 }}>
            <button
              type="button"
              onClick={handleDownload}
              className="btn btn-secondary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontWeight: 700 }}
            >
              <Download size={14} />
              <span>Download</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                padding: '0.35rem',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                alignItems: 'center'
              }}
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Viewer Body */}
        <div
          style={{
            flex: 1,
            backgroundColor: '#F1F5F9',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'auto',
            minHeight: '420px',
            padding: '1rem'
          }}
        >
          {objectUrl && isImage && (
            <img
              src={objectUrl}
              alt={previewData.fileName || 'Decrypted document preview'}
              style={{
                maxWidth: '100%',
                maxHeight: '72vh',
                borderRadius: 'var(--radius-md)',
                boxShadow: '0 8px 24px rgba(15, 23, 42, 0.14)',
                objectFit: 'contain',
                backgroundColor: '#FFFFFF'
              }}
            />
          )}

          {objectUrl && isPdf && (
            <iframe
              src={objectUrl}
              title={previewData.fileName || 'Decrypted PDF Preview'}
              style={{
                width: '100%',
                height: '72vh',
                border: 'none',
                borderRadius: 'var(--radius-md)',
                backgroundColor: '#FFFFFF'
              }}
            />
          )}

          {objectUrl && !isImage && !isPdf && (
            <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
              <FileText size={40} style={{ margin: '0 auto 0.75rem', opacity: 0.6 }} />
              <p style={{ fontWeight: 600, marginBottom: '0.75rem' }}>
                Preview is not available for this format. Use Download to open the decrypted file.
              </p>
              <button type="button" onClick={handleDownload} className="btn btn-primary btn-sm">
                <Download size={15} />
                <span>Download {previewData.fileName}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
