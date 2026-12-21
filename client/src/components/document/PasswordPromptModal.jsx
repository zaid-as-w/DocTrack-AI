import React, { useState, useEffect, useRef } from 'react';
import { Lock, Eye, EyeOff, X, AlertCircle, RefreshCw, Download, Trash2, ShieldCheck } from 'lucide-react';

/**
 * Reusable password verification dialog for encrypted document Preview, Download, and Delete.
 * Also gracefully confirms deletion for legacy unencrypted documents.
 */
export default function PasswordPromptModal({
  isOpen,
  mode = 'preview', // 'preview' | 'download' | 'delete'
  document: doc,
  onClose,
  onSubmit,
  loading = false,
  error = null
}) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [localError, setLocalError] = useState(null);
  const inputRef = useRef(null);

  const isEncrypted = Boolean(doc?.isEncrypted);
  const displayName = doc?.fileName || doc?.title || 'Document';

  useEffect(() => {
    if (isOpen) {
      setPassword('');
      setShowPassword(false);
      setConfirmChecked(false);
      setLocalError(null);
      if (isEncrypted) {
        setTimeout(() => inputRef.current?.focus(), 60);
      }
    }
  }, [isOpen, mode, isEncrypted, doc?.id, doc?._id]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape' && !loading) onClose?.();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, loading, onClose]);

  if (!isOpen || !doc) return null;

  const isDelete = mode === 'delete';
  const isDownload = mode === 'download';

  const titles = {
    preview: 'Unlock Secure File',
    download: 'Unlock to Download',
    delete: isEncrypted ? 'Confirm Secure Deletion' : 'Delete Document'
  };

  const descriptions = {
    preview: 'Please enter the password to preview the protected file:',
    download: 'Enter the document password to decrypt and download the original file:',
    delete: isEncrypted
      ? 'This permanently removes the encrypted file from cloud storage and deletes its vault record. Enter the document password to confirm:'
      : 'Are you sure you want to permanently delete this document from your vault?'
  };

  const submitLabels = {
    preview: loading ? 'Decrypting...' : 'Decrypt & Open',
    download: loading ? 'Decrypting...' : 'Decrypt & Download',
    delete: loading ? 'Deleting...' : 'Delete Permanently'
  };

  const handleFormSubmit = (e) => {
    e.preventDefault();
    setLocalError(null);

    if (isEncrypted && !password) {
      setLocalError('Please enter the password for this document.');
      return;
    }

    if (isDelete && !confirmChecked) {
      setLocalError('Please check the confirmation box to proceed with permanent deletion.');
      return;
    }

    onSubmit?.(password);
  };

  const activeError = error || localError;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="unlock-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) onClose?.();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
        zIndex: 1300
      }}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: '440px',
          padding: '1.65rem 1.75rem',
          borderRadius: 'var(--radius-xl)',
          boxShadow: '0 24px 48px -12px rgba(15, 23, 42, 0.28)',
          backgroundColor: '#FFFFFF'
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: 'var(--radius-md)',
                backgroundColor: isDelete ? '#FEE2E2' : 'var(--brand-light)',
                color: isDelete ? '#DC2626' : 'var(--brand-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0
              }}
            >
              {isDelete ? <Trash2 size={18} /> : <Lock size={18} />}
            </div>
            <h2
              id="unlock-modal-title"
              style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}
            >
              {titles[mode]}
            </h2>
          </div>

          <button
            type="button"
            onClick={() => !loading && onClose?.()}
            aria-label="Close dialog"
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: loading ? 'not-allowed' : 'pointer',
              padding: '0.25rem',
              borderRadius: 'var(--radius-sm)',
              display: 'flex',
              alignItems: 'center'
            }}
          >
            <X size={18} />
          </button>
        </div>

        <p style={{ fontSize: '0.86rem', color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 0.65rem' }}>
          {descriptions[mode]}
        </p>

        {/* File Badge */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            padding: '0.55rem 0.75rem',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--bg-subtle)',
            border: '1px solid var(--border-light)',
            fontSize: '0.84rem',
            fontWeight: 700,
            color: 'var(--text-primary)',
            marginBottom: '1rem',
            wordBreak: 'break-word'
          }}
        >
          <ShieldCheck size={15} color={isEncrypted ? '#059669' : 'var(--text-muted)'} style={{ flexShrink: 0 }} />
          <span>{displayName}</span>
        </div>

        {/* Error Alert */}
        {activeError && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.5rem',
              padding: '0.65rem 0.85rem',
              borderRadius: 'var(--radius-md)',
              backgroundColor: '#FEF2F2',
              border: '1px solid #FECACA',
              color: '#991B1B',
              fontSize: '0.82rem',
              marginBottom: '0.9rem',
              lineHeight: 1.4
            }}
          >
            <AlertCircle size={15} color="#DC2626" style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>{activeError}</span>
          </div>
        )}

        <form onSubmit={handleFormSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Password Field (for encrypted documents) */}
          {isEncrypted && (
            <div>
              <label
                htmlFor="vault-doc-password-input"
                style={{
                  display: 'block',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  color: 'var(--text-primary)',
                  marginBottom: '0.35rem'
                }}
              >
                Document Password
              </label>
              <div
                className="search-container"
                style={{
                  width: '100%',
                  backgroundColor: '#FFFFFF',
                  padding: '0.6rem 0.85rem',
                  border: '1px solid var(--border-light)',
                  borderRadius: 'var(--radius-md)'
                }}
              >
                <Lock size={15} color="var(--text-muted)" />
                <input
                  ref={inputRef}
                  id="vault-doc-password-input"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Enter file password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (localError) setLocalError(null);
                  }}
                  autoComplete="off"
                  disabled={loading}
                  className="search-input"
                  style={{ fontSize: '0.9rem' }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(prev => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--text-muted)',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    padding: 0
                  }}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.35rem', lineHeight: 1.4 }}>
                Passwords are never stored or sent in URLs. If forgotten, an encrypted file cannot be recovered.
              </div>
            </div>
          )}

          {/* Extra confirmation checkbox for permanent deletion */}
          {isDelete && (
            <label
              htmlFor="confirm-delete-checkbox"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.55rem',
                fontSize: '0.8rem',
                color: '#7F1D1D',
                backgroundColor: '#FEF2F2',
                border: '1px solid #FECACA',
                padding: '0.65rem 0.75rem',
                borderRadius: 'var(--radius-md)',
                cursor: 'pointer',
                lineHeight: 1.4
              }}
            >
              <input
                id="confirm-delete-checkbox"
                type="checkbox"
                checked={confirmChecked}
                onChange={(e) => {
                  setConfirmChecked(e.target.checked);
                  if (localError) setLocalError(null);
                }}
                disabled={loading}
                style={{ width: '16px', height: '16px', marginTop: '2px', accentColor: '#DC2626', cursor: 'pointer' }}
              />
              <span>I understand this action is permanent and cannot be undone.</span>
            </label>
          )}

          {/* Buttons */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem', marginTop: '0.25rem' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              disabled={loading}
              style={{ fontWeight: 600 }}
            >
              Cancel
            </button>

            <button
              type="submit"
              className="btn"
              disabled={loading}
              style={{
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                backgroundColor: isDelete ? '#DC2626' : '#2563EB',
                color: '#FFFFFF',
                border: 'none',
                padding: '0.6rem 1.15rem',
                borderRadius: 'var(--radius-md)',
                cursor: loading ? 'not-allowed' : 'pointer',
                opacity: loading ? 0.75 : 1
              }}
            >
              {loading ? (
                <RefreshCw size={15} className="animate-spin" />
              ) : isDelete ? (
                <Trash2 size={15} />
              ) : isDownload ? (
                <Download size={15} />
              ) : (
                <Lock size={15} />
              )}
              <span>{submitLabels[mode]}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
