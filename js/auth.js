// =====================================================================
// TYPZO — SUPABASE AUTH HELPER
// Uses only the public publishable key. Never put service_role key here.
// Never log access tokens, passwords, or secret keys.
// =====================================================================

(function () {
  'use strict';

  const _env = window.TYPZO_ENV || {};
  const SUPABASE_URL      = _env.supabaseUrl || "https://zqulaksccqnjvvuhalyp.supabase.co";
  const SUPABASE_ANON_KEY = _env.supabaseAnonKey || "sb_publishable_pb19CtlaK-3-yiHbHX8dKg_gj0cm1Bx";

  // Capture URL recovery/error parameters synchronously BEFORE createClient()
  // processes and potentially clears window.location.hash / search.
  const _rawHash   = window.location.hash ? window.location.hash.substring(1) : "";
  const _rawSearch = window.location.search ? window.location.search.substring(1) : "";
  const _hashParams   = new URLSearchParams(_rawHash);
  const _searchParams = new URLSearchParams(_rawSearch);

  const _initialRecoveryInUrl =
    _hashParams.get("type") === "recovery" ||
    _searchParams.get("type") === "recovery" ||
    _rawHash.includes("type=recovery");

  const _urlAuthError = (function extractUrlError() {
    const code = _hashParams.get("error_code") || _searchParams.get("error_code") ||
                 _hashParams.get("error") || _searchParams.get("error") || "";
    const desc = _hashParams.get("error_description") || _searchParams.get("error_description") || "";
    if (!code && !desc) return null;
    return { code, description: desc };
  })();

  let _recoveryEventFired = false;
  const _recoveryWaiters  = [];

  // The Supabase CDN exposes createClient on window.supabase (skipped in local demo sandbox)
  const _client = (!_env.useLocalStagingSandbox && SUPABASE_URL && SUPABASE_ANON_KEY && window.supabase && window.supabase.createClient)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: true
        }
      })
    : null;

  if (!_client && !_env.useLocalStagingSandbox) {
    console.error("Typzo Auth: Supabase SDK not loaded. Check the CDN script tag.");
  } else if (_client) {
    // Subscribe immediately so PASSWORD_RECOVERY is never missed before DOMContentLoaded
    _client.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        _recoveryEventFired = true;
        while (_recoveryWaiters.length) {
          const resolve = _recoveryWaiters.shift();
          resolve(true);
        }
      }
    });
  }

  function _sanitizeError(err) {
    if (!err) return null;
    return {
      status: err.status || err.code || 0,
      code: err.code || err.error_code || err.name || "unknown_error",
      message: err.message || "Authentication request failed."
    };
  }

  // ------------------------------------------------------------------
  // signIn — returns { user, session, error }
  // ------------------------------------------------------------------
  async function signIn(email, password) {
    if (!_client) return { user: null, session: null, error: { message: "Auth client not ready." } };
    const { data, error } = await _client.auth.signInWithPassword({ email, password });
    return { user: data?.user ?? null, session: data?.session ?? null, error: _sanitizeError(error) };
  }

  // ------------------------------------------------------------------
  // signOut — clears session
  // ------------------------------------------------------------------
  async function signOut() {
    if (!_client) return;
    await _client.auth.signOut();
    sessionStorage.removeItem("typzo_admin_uid");
  }

  // ------------------------------------------------------------------
  // resetPassword — sends password recovery email via Supabase Auth
  // ------------------------------------------------------------------
  async function resetPassword(email) {
    if (!_client) {
      return { error: { status: 0, code: "client_not_ready", message: "Auth client not ready." } };
    }
    if (!window.location.protocol.startsWith("http")) {
      return {
        error: {
          status: 0,
          code: "invalid_origin",
          message: "Open the admin page over http://127.0.0.1:8080 or http://localhost:8080 (not file://)."
        }
      };
    }

    const redirectTo = window.location.origin + window.location.pathname;
    const { error } = await _client.auth.resetPasswordForEmail(email, { redirectTo });
    return { error: _sanitizeError(error) };
  }

  // ------------------------------------------------------------------
  // getSession — returns live session or null
  // ------------------------------------------------------------------
  async function getSession() {
    if (!_client) return null;
    const { data } = await _client.auth.getSession();
    return data?.session ?? null;
  }

  // ------------------------------------------------------------------
  // isAdmin — verifies app_metadata.role === 'admin'
  // ------------------------------------------------------------------
  function isAdmin(session) {
    if (!session) return false;
    const appMeta = session.user?.app_metadata;
    if (appMeta && appMeta.role === "admin") return true;

    try {
      if (!session.access_token) return false;
      const payload = JSON.parse(atob(session.access_token.split(".")[1]));
      if (payload.app_metadata?.role === "admin") return true;
    } catch (e) {
      console.error("Admin role verification error.");
    }
    return false;
  }

  // ------------------------------------------------------------------
  // getUrlAuthError — returns error parsed from redirect URL (e.g. otp_expired)
  // ------------------------------------------------------------------
  function getUrlAuthError() {
    return _urlAuthError;
  }

  // ------------------------------------------------------------------
  // waitForRecoverySession — detects whether the page was opened via a
  // password-recovery link and ensures a valid session is ready.
  // Eliminates race conditions between createClient() and DOMContentLoaded.
  // Returns: { isRecovery: boolean, ready: boolean }
  // ------------------------------------------------------------------
  async function waitForRecoverySession() {
    if (!_client) return { isRecovery: false, ready: false };

    const isRecovery = _recoveryEventFired || _initialRecoveryInUrl;
    if (!isRecovery) return { isRecovery: false, ready: false };

    // Wait briefly if PASSWORD_RECOVERY hasn't settled into a session yet
    let session = await getSession();
    if (!session && !_recoveryEventFired) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 3500);
        _recoveryWaiters.push((ok) => {
          clearTimeout(timer);
          resolve(ok);
        });
      });
      session = await getSession();
    }

    return { isRecovery: true, ready: Boolean(session) };
  }

  // ------------------------------------------------------------------
  // updatePassword — updates password for the active recovery session,
  // then signs out cleanly so the admin can log in with the new password.
  // ------------------------------------------------------------------
  async function updatePassword(newPassword) {
    if (!_client) {
      return { error: { status: 0, code: "client_not_ready", message: "Auth client not ready." } };
    }
    const session = await getSession();
    if (!session) {
      return {
        error: {
          status: 401,
          code: "session_missing",
          message: "Recovery session expired or missing. Please request a new reset link."
        }
      };
    }
    const { error } = await _client.auth.updateUser({ password: newPassword });
    if (error) {
      return { error: _sanitizeError(error) };
    }
    await signOut();
    return { error: null };
  }

  // Expose safe public API (no token/JWT debug logger exposed)
  window.typzoAuth = {
    getClient: () => _client,
    signIn,
    signOut,
    resetPassword,
    getSession,
    isAdmin,
    getUrlAuthError,
    waitForRecoverySession,
    updatePassword
  };
})();
