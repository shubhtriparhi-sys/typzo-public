// =====================================================================
// TYPZO — PUBLIC PRODUCTION ENVIRONMENT CONFIG
// Public Catalog launch configuration. Uses only Supabase public URL and
// publishable key. Demo/Staging sandbox mode is completely disabled here.
// =====================================================================

(function () {
  'use strict';

  const PROD_CONFIG = {
    url: "https://zqulaksccqnjvvuhalyp.supabase.co",
    anonKey: "sb_publishable_pb19CtlaK-3-yiHbHX8dKg_gj0cm1Bx"
  };

  // Ensure any stale demo flag from another tab never affects public visitors
  try {
    sessionStorage.removeItem("typzo_active_env");
  } catch (e) {}

  window.TYPZO_ENV = {
    mode: "live",
    isDemo: false,
    hasRemoteStaging: false,
    useLocalStagingSandbox: false,
    supabaseUrl: PROD_CONFIG.url,
    supabaseAnonKey: PROD_CONFIG.anonKey,
    setMode() {
      // Public site runs strictly in live public catalog mode
    }
  };

  window.TYPZO_STAGING_SANDBOX = null;
})();
