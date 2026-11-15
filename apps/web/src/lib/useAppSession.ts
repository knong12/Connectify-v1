import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { getApiUrl } from './api';

const tokenKey = 'connectify_app_token';
export type SessionStatus = 'checking' | 'signedIn' | 'signedOut' | 'error';

function initialToken() {
  const url = new URL(window.location.href);
  const callbackToken = url.pathname === '/profile' ? url.searchParams.get('token') : null;
  try { return callbackToken || localStorage.getItem(tokenKey); } catch { return callbackToken; }
}

export function useAppSession() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token, setToken] = useState(initialToken);
  const [status, setStatus] = useState<SessionStatus>(() => token ? 'checking' : 'signedOut');
  const [validatedToken, setValidatedToken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const currentToken = useRef(token);
  currentToken.current = token;

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const incoming = location.pathname === '/profile' ? params.get('token') : null;
    if (!incoming) return;
    try { localStorage.setItem(tokenKey, incoming); } catch { /* The API still validates the in-memory token. */ }
    setToken(incoming);
    params.delete('token');
    params.delete('userId');
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true });
  }, [location.pathname, location.search, location.hash, navigate]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === tokenKey || event.key === null) {
        try { setToken(localStorage.getItem(tokenKey)); } catch { setToken(null); }
      }
    };
    const focus = () => setAttempt(value => value + 1);
    window.addEventListener('storage', sync);
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('focus', focus);
    };
  }, []);

  useEffect(() => {
    if (!token) { setStatus('signedOut'); setValidatedToken(null); return; }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    let cancelled = false;
    setStatus(previous => previous === 'signedIn' ? previous : 'checking');
    async function check() {
      try {
        const response = await fetch(`${getApiUrl()}/api/me`, {
          headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store'
        });
        if (cancelled || currentToken.current !== token) return;
        if (response.status === 401) {
          try { if (localStorage.getItem(tokenKey) === token) localStorage.removeItem(tokenKey); } catch { /* Always clear the active session. */ }
          setToken(null); setStatus('signedOut'); return;
        }
        if (!response.ok) throw new Error('Session check failed');
        setValidatedToken(token); setStatus('signedIn');
      } catch {
        if (!cancelled && currentToken.current === token) setStatus('error');
      } finally { window.clearTimeout(timeout); }
    }
    void check();
    return () => { cancelled = true; window.clearTimeout(timeout); controller.abort(); };
  }, [token, attempt, location.pathname]);

  function logout() {
    try { localStorage.removeItem(tokenKey); } catch { /* Always clear the active session. */ }
    setToken(null); setValidatedToken(null); setStatus('signedOut');
    navigate('/', { replace: true });
  }

  const effectiveStatus = !token ? 'signedOut' : status === 'signedIn' && validatedToken !== token ? 'checking' : status;
  return { token, status: effectiveStatus as SessionStatus, retry: () => setAttempt(value => value + 1), logout };
}
