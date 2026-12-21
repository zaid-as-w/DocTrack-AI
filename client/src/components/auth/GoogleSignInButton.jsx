import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

const GOOGLE_GSI_SRC = 'https://accounts.google.com/gsi/client';

// Module-level promise so the GIS script loads only once across mounts
let gsiScriptPromise = null;
function loadGoogleIdentityScript() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No browser window'));
  if (window.google?.accounts?.id) return Promise.resolve();
  if (gsiScriptPromise) return gsiScriptPromise;

  gsiScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GOOGLE_GSI_SRC}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Sign-In script.')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = GOOGLE_GSI_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gsiScriptPromise = null;
      reject(new Error('Failed to load Google Identity Services. Please check your connection or ad blocker.'));
    };
    document.head.appendChild(script);
  });

  return gsiScriptPromise;
}

const GoogleGlyph = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0 }}>
    <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
    <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z" />
    <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z" />
    <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z" />
  </svg>
);

export default function GoogleSignInButton({ onCredential, onError, disabled = false, label = 'Sign in with Google' }) {
  const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  const isConfigured = Boolean(clientId && !clientId.startsWith('your-'));
  const gsiContainerRef = useRef(null);
  const onCredentialRef = useRef(onCredential);
  const onErrorRef = useRef(onError);
  const [gsiReady, setGsiReady] = useState(false);
  const [initializing, setInitializing] = useState(false);

  onCredentialRef.current = onCredential;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!isConfigured) return;

    let cancelled = false;
    setInitializing(true);

    loadGoogleIdentityScript()
      .then(() => {
        if (cancelled || !window.google?.accounts?.id || !gsiContainerRef.current) return;

        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => {
            if (response?.credential) {
              onCredentialRef.current?.(response.credential);
            } else {
              onErrorRef.current?.('Google sign-in was cancelled or did not return a credential.');
            }
          },
          cancel_on_tap_outside: true
        });

        gsiContainerRef.current.innerHTML = '';
        const containerWidth = Math.min(Math.max(gsiContainerRef.current.offsetWidth || 360, 220), 400);
        window.google.accounts.id.renderButton(gsiContainerRef.current, {
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: label.toLowerCase().includes('up') ? 'signup_with' : 'signin_with',
          width: containerWidth,
          logo_alignment: 'center'
        });

        setGsiReady(true);
      })
      .catch((err) => {
        if (!cancelled) {
          onErrorRef.current?.(err.message || 'Could not initialize Google Sign-In.');
        }
      })
      .finally(() => {
        if (!cancelled) setInitializing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [clientId, isConfigured, label]);

  const handleFallbackClick = () => {
    if (!isConfigured) {
      onErrorRef.current?.(
        'Google Sign-In is not configured yet. Please set VITE_GOOGLE_CLIENT_ID (frontend) and GOOGLE_OAUTH_CLIENT_ID (backend) with your Google OAuth 2.0 Web Client ID.'
      );
      return;
    }
    if (window.google?.accounts?.id) {
      window.google.accounts.id.prompt((notification) => {
        if (notification.isNotDisplayed() || notification.isSkippedMoment()) {
          onErrorRef.current?.('Google Sign-In prompt could not be displayed. Please check browser popup/third-party cookie settings and Authorized JavaScript Origins.');
        }
      });
    }
  };

  return (
    <div style={{ width: '100%' }}>
      {/* Official Google Identity Services rendered button */}
      {isConfigured && (
        <div
          ref={gsiContainerRef}
          style={{
            width: '100%',
            display: gsiReady ? 'flex' : 'none',
            justifyContent: 'center',
            minHeight: '44px',
            pointerEvents: disabled ? 'none' : 'auto',
            opacity: disabled ? 0.65 : 1
          }}
        />
      )}

      {/* Clean fallback / loading button when GIS isn't configured yet or is loading */}
      {(!isConfigured || !gsiReady) && (
        <button
          type="button"
          onClick={handleFallbackClick}
          disabled={disabled || initializing}
          aria-label={label}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0.65rem',
            padding: '0.72rem 1rem',
            borderRadius: '9999px',
            border: '1px solid var(--border-light, #CBD5E1)',
            backgroundColor: '#FFFFFF',
            color: 'var(--text-primary, #1E293B)',
            fontSize: '0.9rem',
            fontWeight: 600,
            cursor: disabled || initializing ? 'not-allowed' : 'pointer',
            transition: 'all 0.15s ease',
            boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)'
          }}
        >
          {initializing ? <RefreshCw size={16} className="animate-spin" /> : <GoogleGlyph />}
          <span>{initializing ? 'Loading Google Sign-In...' : label}</span>
        </button>
      )}
    </div>
  );
}
