// =====================================================================
// TYPZO ADMIN DASHBOARD - SUPABASE CONNECTED & RETAILER FULFILMENT
// Uses authenticated Supabase Admin JWT via window.typzoAuth.getClient()
// =====================================================================

(function() {
  'use strict';

  function formatINR(amount) {
    const num = Number(amount) || 0;
    return "₹" + Math.round(num).toLocaleString("en-IN");
  }

  function escHtml(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeImageUrl(url) {
    const s = String(url || "").trim();
    if (/^https:\/\//i.test(s) || /^http:\/\//i.test(s) || /^images\//i.test(s)) {
      return escHtml(s);
    }
    return "images/tech-cable.jpg";
  }

  const CONFIG_COUPONS = [
    { code: "TYPZO100", discount: 100, minOrder: 999, desc: "₹100 OFF on orders above ₹999" },
    { code: "FIRSTORDER", discount: 50, minOrder: 499, desc: "₹50 OFF on first purchase" },
    { code: "SUPERDEAL", discount: 200, minOrder: 1999, desc: "₹200 OFF on premium accessories" }
  ];

  const ENV = window.TYPZO_ENV || { mode: "live", isDemo: false, useLocalStagingSandbox: false };

  class AdminSupabaseStore {
    constructor() {
      this.orders = [];
      this.products = [];
      this.retailers = [];
      this.settings = {};
      this.bankAccount = null;
      this.bankVaultMissing = false;
      this.automations = [];
      this.lastError = null;
    }

    _client() {
      return window.typzoAuth && window.typzoAuth.getClient ? window.typzoAuth.getClient() : null;
    }

    _useSandbox() {
      return false;
    }

    async refreshAll() {
      if (this._useSandbox()) {
        const data = window.TYPZO_STAGING_SANDBOX.getAdminDashboardData();
        this.lastError = null;
        this.orders = Array.isArray(data?.orders) ? data.orders : [];
        this.products = Array.isArray(data?.products) ? data.products : [];
        this.retailers = Array.isArray(data?.retailers) ? data.retailers : [];
        this.settings = data?.settings || {};
        this.bankAccount = null;
        this.bankVaultMissing = false;
        this.automations = Array.isArray(data?.automations) ? data.automations : [];
        return data;
      }

      const client = this._client();
      if (!client) throw new Error("Supabase client not ready.");

      const { data, error } = await client.rpc("admin_get_dashboard_data");
      if (error) {
        this.lastError = error.message;
        throw new Error(error.message || "Failed to load admin data from Supabase.");
      }

      this.lastError = null;
      this.orders = Array.isArray(data?.orders) ? data.orders : [];
      this.products = Array.isArray(data?.products) ? data.products : [];
      this.retailers = Array.isArray(data?.retailers) ? data.retailers : [];
      this.settings = data?.settings || {};
      this.automations = Array.isArray(data?.automations) ? data.automations : [];

      // Load private masked bank vault state (Admin-only RPC; never sends full number by default)
      const { data: bankData, error: bankErr } = await client.rpc("admin_get_owner_bank_account", {
        p_reveal_full: false
      });
      if (bankErr) {
        this.bankAccount = null;
        this.bankVaultMissing = true;
      } else {
        this.bankVaultMissing = false;
        this.bankAccount = bankData || null;
      }

      return data;
    }

    async revealOwnerBankAccount() {
      if (this._useSandbox()) throw new Error("Private Bank Vault is unavailable in Demo mode.");
      const client = this._client();
      if (!client) throw new Error("Supabase client not ready.");
      const { data, error } = await client.rpc("admin_get_owner_bank_account", {
        p_reveal_full: true
      });
      if (error) throw new Error(error.message || "Could not decrypt saved bank account number.");
      return data;
    }

    async saveOwnerBankAccount({ accountHolderName, bankName, branch, ifscCode, accountNumber }) {
      if (this._useSandbox()) throw new Error("Private Bank Vault is disabled in Demo mode.");
      const client = this._client();
      if (!client) throw new Error("Supabase client not ready.");
      const { data, error } = await client.rpc("admin_save_owner_bank_account", {
        p_account_holder_name: accountHolderName,
        p_bank_name: bankName,
        p_branch: branch,
        p_ifsc_code: ifscCode,
        p_account_number: accountNumber || null
      });
      if (error) throw new Error(error.message || "Could not save private bank account.");
      this.bankVaultMissing = false;
      this.bankAccount = data;
      return data;
    }

    async verifyPayment(orderId, action, verifiedAmountInr = null, bankRef = null, notes = null) {
      if (this._useSandbox()) {
        const res = window.TYPZO_STAGING_SANDBOX.adminVerifyPayment(orderId, action, verifiedAmountInr, bankRef);
        await this.refreshAll();
        return res;
      }
      const client = this._client();
      const { data, error } = await client.rpc("admin_verify_payment", {
        p_order_id: orderId,
        p_action: action,
        p_verified_amount_inr: verifiedAmountInr,
        p_bank_ref: bankRef,
        p_notes: notes
      });
      if (error) throw new Error(error.message || "Payment update failed.");
      await this.refreshAll();
      return data;
    }

    async manageFulfilment(payload) {
      if (this._useSandbox()) {
        const res = window.TYPZO_STAGING_SANDBOX.adminManageFulfilment(payload);
        await this.refreshAll();
        return res;
      }
      const client = this._client();
      const { data, error } = await client.rpc("admin_manage_fulfilment", payload);
      if (error) throw new Error(error.message || "Fulfilment update failed.");
      await this.refreshAll();
      return data;
    }

    async upsertProduct(payload) {
      if (this._useSandbox()) {
        const res = window.TYPZO_STAGING_SANDBOX.adminUpsertProduct(payload);
        await this.refreshAll();
        return res;
      }
      const client = this._client();
      const { data, error } = await client.rpc("admin_upsert_product", payload);
      if (error) throw new Error(error.message || "Could not save product.");
      await this.refreshAll();
      return data;
    }

    async updateStock(product, delta) {
      return this.upsertProduct({
        p_id: product.id,
        p_title: product.title,
        p_category: product.category,
        p_brand: product.brand,
        p_price: product.price,
        p_original_price: product.originalPrice || null,
        p_stock: Math.max(0, Number(product.stock || 0) + delta),
        p_image: product.image,
        p_description: product.description || "",
        p_retailer_id: product.retailerId || null,
        p_retailer_cost: product.retailerCostInr || 0
      });
    }

    async deleteProduct(id) {
      if (this._useSandbox()) {
        window.TYPZO_STAGING_SANDBOX.adminDeleteProduct(id);
        await this.refreshAll();
        return;
      }
      const client = this._client();
      const { error } = await client.from("products").update({ is_active: false }).eq("id", id);
      if (error) throw new Error(error.message || "Could not deactivate product.");
      await this.refreshAll();
    }

    async upsertRetailer(payload) {
      if (this._useSandbox()) {
        const res = window.TYPZO_STAGING_SANDBOX.adminUpsertRetailer(payload);
        await this.refreshAll();
        return res;
      }
      const client = this._client();
      const { data, error } = await client.rpc("admin_upsert_retailer", payload);
      if (error) throw new Error(error.message || "Could not save retailer.");
      await this.refreshAll();
      return data;
    }

    async saveSettings(settings) {
      if (this._useSandbox()) {
        const res = window.TYPZO_STAGING_SANDBOX.adminSaveSettings(settings);
        await this.refreshAll();
        return res;
      }
      const client = this._client();
      const { data, error } = await client.rpc("admin_save_store_settings", { p_settings: settings });
      if (error) throw new Error(error.message || "Could not save store settings.");
      await this.refreshAll();
      return data;
    }
  }

  const store = new AdminSupabaseStore();

  class AdminApp {
    constructor() {
      this.tab = "overview";
      this.activeModalOrder = null;
      this._bankRevealed = false;
      this._adminEmail = "";
      this.init();
    }

    init() {
      this.bindAuth();
      this.bindNav();
      this.bindActions();
      this.bindSettings();
      this.checkAuth();
    }

    // ----------------------------------------------------------------
    // AUTH: check for a live Supabase session on page load.
    // Also handles password-recovery callbacks and expired link errors.
    // ----------------------------------------------------------------
    async checkAuth() {
      const overlay = document.getElementById('admin-login-overlay');
      const auth = window.typzoAuth;

      if (!auth) {
        this._showLoginError("Authentication system failed to load. Please refresh.");
        if (overlay) overlay.classList.remove('hidden');
        return;
      }

      const urlErr = auth.getUrlAuthError();
      if (urlErr) {
        window.history.replaceState(null, '', window.location.pathname);
        if (overlay) overlay.classList.remove('hidden');
        const msg = urlErr.code === "otp_expired"
          ? "This password reset link has expired or was already used. Please request a new one."
          : "Password reset link is invalid. Please request a new one.";
        this._showLoginError(msg);
        return;
      }

      const recovery = await auth.waitForRecoverySession();
      if (recovery.isRecovery) {
        window.history.replaceState(null, '', window.location.pathname);
        if (recovery.ready) {
          this._showRecoveryForm();
          this._bindRecoveryForm();
        } else {
          if (overlay) overlay.classList.remove('hidden');
          this._showLoginError("Password reset session expired or invalid. Please request a new reset email.");
        }
        return;
      }

      const session = await auth.getSession();
      if (session && auth.isAdmin(session)) {
        this._adminEmail = session.user?.email || "";
        sessionStorage.setItem("typzo_admin_uid", session.user.id);
        await this._showDashboard();
      } else {
        this._adminEmail = "";
        sessionStorage.removeItem("typzo_admin_uid");
        if (overlay) overlay.classList.remove('hidden');
      }
    }

    _showRecoveryForm() {
      const overlay = document.getElementById('admin-login-overlay');
      if (overlay) {
        overlay.classList.remove('hidden');
        overlay.innerHTML = `
          <div class="bg-white rounded-2xl max-w-sm w-full p-8 shadow-2xl border border-slate-200 text-center space-y-5">
            <div class="w-12 h-12 bg-blue-600 rounded-xl flex items-center justify-center text-white font-black text-2xl mx-auto shadow-md">T</div>
            <div>
              <h2 class="text-xl font-black text-slate-900">Set New Password</h2>
              <p class="text-xs text-slate-500 mt-1">Enter a strong new password for your admin account.</p>
            </div>
            <form id="admin-recovery-form" class="space-y-4 text-left">
              <div class="space-y-1">
                <label class="text-xs font-bold text-slate-700">New Password</label>
                <input required id="recovery-password" type="password" placeholder="Minimum 8 characters" autocomplete="new-password"
                  class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg outline-none focus:border-blue-600">
              </div>
              <div class="space-y-1">
                <label class="text-xs font-bold text-slate-700">Confirm New Password</label>
                <input required id="recovery-password-confirm" type="password" placeholder="Repeat password" autocomplete="new-password"
                  class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg outline-none focus:border-blue-600">
              </div>
              <div id="recovery-error" class="hidden bg-rose-50 border border-rose-200 text-rose-700 text-xs px-3 py-2 rounded-lg font-medium"></div>
              <div id="recovery-success" class="hidden bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs px-3 py-2 rounded-lg font-medium"></div>
              <button type="submit" id="recovery-submit-btn"
                class="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-2.5 rounded-xl shadow-md text-sm transition-all">
                Update Password
              </button>
            </form>
          </div>`;
      }
    }

    _bindRecoveryForm() {
      const form = document.getElementById('admin-recovery-form');
      const auth = window.typzoAuth;
      if (!form || !auth) return;

      form.onsubmit = async (e) => {
        e.preventDefault();
        const pw  = document.getElementById('recovery-password').value;
        const pw2 = document.getElementById('recovery-password-confirm').value;
        const btn = document.getElementById('recovery-submit-btn');
        const err = document.getElementById('recovery-error');
        const ok  = document.getElementById('recovery-success');

        err.classList.add('hidden');
        ok.classList.add('hidden');

        if (pw.length < 8) {
          err.textContent = "Password must be at least 8 characters.";
          err.classList.remove('hidden');
          return;
        }
        if (pw !== pw2) {
          err.textContent = "Passwords do not match.";
          err.classList.remove('hidden');
          return;
        }

        btn.disabled = true;
        btn.textContent = "Updating…";

        const { error } = await auth.updatePassword(pw);

        btn.disabled = false;
        btn.textContent = "Update Password";

        if (error) {
          err.textContent = error.code === "same_password"
            ? "New password must be different from your current password."
            : (error.message || "Could not update password. Please request a new reset link.");
          err.classList.remove('hidden');
        } else {
          ok.textContent = "Password updated successfully! Redirecting to login…";
          ok.classList.remove('hidden');
          setTimeout(() => {
            window.history.replaceState(null, '', window.location.pathname);
            window.location.reload();
          }, 2000);
        }
      };
    }

    _setDbBadge(connected, label = null) {
      const badge = document.getElementById('db-status-badge');
      const dot = document.getElementById('db-status-dot');
      const txt = document.getElementById('db-status-text');
      if (!badge || !dot || !txt) return;
      if (connected) {
        badge.className = "inline-flex items-center gap-1.5 bg-emerald-100 text-emerald-800 text-xs font-bold px-3 py-1.5 rounded-full";
        dot.className = "w-2 h-2 rounded-full bg-emerald-500 animate-pulse";
        txt.textContent = label || "Database Connected";
      } else {
        badge.className = "inline-flex items-center gap-1.5 bg-rose-100 text-rose-800 text-xs font-bold px-3 py-1.5 rounded-full";
        dot.className = "w-2 h-2 rounded-full bg-rose-500";
        txt.textContent = label || "Database Disconnected";
      }
    }

    async _showDashboard() {
      const overlay = document.getElementById('admin-login-overlay');
      if (overlay) overlay.classList.add('hidden');
      try {
        await store.refreshAll();
        if (ENV.useLocalStagingSandbox) {
          this._setDbBadge(true, "Staging Sandbox Active");
        } else if (ENV.isDemo) {
          this._setDbBadge(true, "Staging DB Connected");
        } else {
          this._setDbBadge(true, "Database Connected");
        }
      } catch (err) {
        this._setDbBadge(false, "Database Error");
        alert("Database sync error: " + err.message);
      }
      this.render();
    }

    _showLoginError(msg) {
      this._hideLoginSuccess();
      const el = document.getElementById('login-error');
      if (el) {
        el.textContent = msg;
        el.classList.remove('hidden');
      }
    }

    _hideLoginError() {
      const el = document.getElementById('login-error');
      if (el) el.classList.add('hidden');
    }

    _showLoginSuccess(msg) {
      this._hideLoginError();
      const el = document.getElementById('login-success');
      if (el) {
        el.textContent = msg;
        el.classList.remove('hidden');
      }
    }

    _hideLoginSuccess() {
      const el = document.getElementById('login-success');
      if (el) el.classList.add('hidden');
    }

    _formatResetError(error) {
      if (!error) return "Could not send reset email. Please try again.";
      const status = Number(error.status) || 0;
      const code = String(error.code || "").toLowerCase();
      const msg = String(error.message || "").toLowerCase();

      if (code === "invalid_origin") return error.message;
      if (status === 429 || code === "over_email_send_rate_limit" || msg.includes("rate limit") || msg.includes("only request this after")) {
        if (msg.includes("after") && msg.includes("second")) {
          return "Please wait 60 seconds before requesting another password reset email.";
        }
        return "Email rate limit reached. Supabase's default SMTP allows only 2 emails/hour. Wait and try again, or configure Custom SMTP in Supabase.";
      }
      if (status >= 500 || code === "unexpected_failure" || msg.includes("smtp") || msg.includes("error sending")) {
        return "Email service error (SMTP). Check your Supabase Auth SMTP settings and try again.";
      }
      if (status === 0 || msg.includes("fetch") || msg.includes("network")) {
        return "Network error reaching Supabase Auth. Check your connection and try again.";
      }
      return "Could not send reset email. Please verify your email address and try again.";
    }

    bindAuth() {
      const form = document.getElementById('admin-login-form');
      if (form) {
        form.onsubmit = async (e) => {
          e.preventDefault();
          this._hideLoginError();
          this._hideLoginSuccess();

          const email    = document.getElementById('admin-email').value.trim();
          const password = document.getElementById('admin-password').value;
          const btn      = document.getElementById('login-submit-btn');
          const auth     = window.typzoAuth;

          if (!auth) {
            this._showLoginError("Authentication system not ready. Please refresh.");
            return;
          }

          if (btn) { btn.disabled = true; btn.textContent = "Signing in…"; }

          const { session, error } = await auth.signIn(email, password);

          if (btn) { btn.disabled = false; btn.textContent = "Enter Admin Portal"; }

          if (error) {
            this._showLoginError("Invalid credentials. Please check your email and password.");
            console.error("Admin login rejected:", error.code || "auth_error", "HTTP", error.status || 0);
            return;
          }

          if (!auth.isAdmin(session)) {
            await auth.signOut();
            this._showLoginError("Access denied. This account does not have admin privileges.");
            return;
          }

          this._adminEmail = session.user?.email || "";
          sessionStorage.setItem("typzo_admin_uid", session.user.id);
          await this._showDashboard();
        };
      }

      const logout = document.getElementById('admin-logout-btn');
      if (logout) {
        logout.onclick = async () => {
          if (window.typzoAuth) await window.typzoAuth.signOut();
          sessionStorage.removeItem("typzo_admin_uid");
          store.bankAccount = null;
          this._adminEmail = "";
          this._maskAccountInput();
          ['set-account-holder', 'set-bank-name', 'set-branch', 'set-ifsc-code'].forEach(id => {
            const inp = document.getElementById(id);
            if (inp) inp.value = "";
          });
          document.getElementById('admin-login-overlay').classList.remove('hidden');
        };
      }

      const forgot = document.getElementById('forgot-pwd-link');
      if (forgot) {
        let isSendingReset = false;
        forgot.onclick = async (e) => {
          e.preventDefault();
          if (isSendingReset) return;

          const email = document.getElementById('admin-email').value.trim();
          if (!email) {
            this._showLoginError("Enter your admin email first, then click Forgot password.");
            return;
          }
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            this._showLoginError("Please enter a valid email address.");
            return;
          }
          if (!window.typzoAuth) {
            this._showLoginError("Authentication system not ready. Please refresh.");
            return;
          }

          isSendingReset = true;
          const originalText = forgot.textContent;
          forgot.textContent = "Sending…";
          forgot.classList.add("pointer-events-none", "opacity-60");
          this._hideLoginError();
          this._hideLoginSuccess();

          try {
            const { error } = await window.typzoAuth.resetPassword(email);
            if (error) {
              console.error("Password reset rejected:", error.code || "reset_error", "HTTP", error.status || 0);
              this._showLoginError(this._formatResetError(error));
            } else {
              this._showLoginSuccess("Password reset email sent. Check your inbox and spam folder.");
            }
          } finally {
            isSendingReset = false;
            forgot.textContent = originalText;
            forgot.classList.remove("pointer-events-none", "opacity-60");
          }
        };
      }
    }

    bindNav() {
      document.querySelectorAll('.admin-nav-btn').forEach(b => {
        b.onclick = () => this.switchTab(b.dataset.tab);
      });
      document.querySelectorAll('.nav-switch-orders').forEach(b => {
        b.onclick = () => this.switchTab('orders');
      });
    }

    switchTab(tabName) {
      if (this.tab === "settings" && tabName !== "settings") {
        this._maskAccountInput();
      }
      this.tab = tabName;
      document.querySelectorAll('.admin-nav-btn').forEach(b => {
        const isMatch = b.dataset.tab === tabName;
        b.className = isMatch
          ? "admin-nav-btn w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-blue-600 text-white font-bold text-xs"
          : "admin-nav-btn w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors font-bold text-xs";
      });

      document.querySelectorAll('.admin-tab').forEach(t => {
        t.classList.toggle('hidden', t.id !== `tab-${tabName}`);
      });

      const titles = {
        overview: "Dashboard Overview",
        products: "Product Inventory & Retailer Costing",
        orders: "Orders, Payment Verification & Dispatch",
        retailers: "Partner Retailers Network",
        automations: "Automations & Live vs Demo Reports",
        coupons: "Coupons & Discounts",
        settings: "Owner Profile, Gateway & Bank Settings"
      };
      const ttl = document.getElementById('page-title');
      if (ttl) ttl.textContent = titles[tabName] || "Admin Console";

      this.render();
    }

    _maskAccountInput() {
      this._bankRevealed = false;
      const accEl = document.getElementById('set-account-number');
      const toggleBtn = document.getElementById('toggle-bank-reveal-btn');
      if (accEl) {
        accEl.type = 'password';
        accEl.value = '';
      }
      if (toggleBtn) toggleBtn.textContent = 'Show Full';
    }

    _showBankVaultError(msg) {
      const errEl = document.getElementById('bank-vault-error');
      const okEl = document.getElementById('bank-save-feedback');
      if (okEl) okEl.classList.add('hidden');
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
    }

    bindSettings() {
      const saveBtn = document.getElementById('save-settings-btn');
      if (saveBtn) {
        saveBtn.onclick = async () => {
          const upi = (document.getElementById('set-upi-id')?.value || '').trim();
          const phone = (document.getElementById('set-support-phone')?.value || '').trim();
          const rzpEnabled = document.getElementById('set-razorpay-enabled')?.checked || false;
          const rzpKeyId = document.getElementById('set-razorpay-key-id')?.value.trim() || "";
          const upiEnabled = document.getElementById('set-upi-enabled')?.checked || false;
          const codEnabled = document.getElementById('set-cod-enabled')?.checked || false;

          if (rzpEnabled && !rzpKeyId.startsWith("rzp_")) {
            alert("Enter a valid Razorpay Public Key ID (starts with rzp_test_ or rzp_live_).");
            return;
          }

          try {
            await store.saveSettings({
              upiId: upi || "typzo@upi",
              supportPhone: phone,
              razorpayEnabled: rzpEnabled,
              razorpayKeyId: rzpKeyId,
              upiManualEnabled: upiEnabled,
              codEnabled: codEnabled
            });
            const feedback = document.getElementById('settings-save-feedback');
            if (feedback) {
              feedback.classList.remove('hidden');
              setTimeout(() => feedback.classList.add('hidden'), 3500);
            }
          } catch (err) {
            alert("Error saving store settings: " + err.message);
          }
        };
      }

      const revealBtn = document.getElementById('toggle-bank-reveal-btn');
      if (revealBtn) {
        revealBtn.onclick = async () => {
          const accEl = document.getElementById('set-account-number');
          if (!accEl || ENV.useLocalStagingSandbox) return;

          if (this._bankRevealed) {
            this._maskAccountInput();
            return;
          }

          document.getElementById('bank-vault-error')?.classList.add('hidden');
          revealBtn.disabled = true;
          revealBtn.textContent = 'Decrypting…';
          try {
            const data = await store.revealOwnerBankAccount();
            if (!data || !data.fullAccountNumber) {
              this._showBankVaultError("No encrypted full account number is saved yet. Enter it below once and click Save Bank Account Securely.");
              this._maskAccountInput();
              return;
            }
            this._bankRevealed = true;
            accEl.type = 'text';
            accEl.value = data.fullAccountNumber;
            revealBtn.textContent = 'Hide';
          } catch (err) {
            this._showBankVaultError(err.message);
            this._maskAccountInput();
          } finally {
            revealBtn.disabled = false;
          }
        };
      }

      const saveBankBtn = document.getElementById('save-bank-vault-btn');
      if (saveBankBtn) {
        saveBankBtn.onclick = async () => {
          document.getElementById('bank-vault-error')?.classList.add('hidden');
          if (ENV.useLocalStagingSandbox) {
            this._showBankVaultError("Private Bank Vault is disabled in Demo/Staging mode.");
            return;
          }

          const holder = (document.getElementById('set-account-holder')?.value || '').trim();
          const bank   = (document.getElementById('set-bank-name')?.value || '').trim();
          const branch = (document.getElementById('set-branch')?.value || '').trim();
          const ifsc   = (document.getElementById('set-ifsc-code')?.value || '').trim().toUpperCase();
          const rawAcc = (document.getElementById('set-account-number')?.value || '').trim();

          if (holder.length < 2 || bank.length < 2 || branch.length < 2) {
            this._showBankVaultError("Account holder name, bank name, and branch are required.");
            return;
          }
          if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
            this._showBankVaultError("Enter a valid 11-character IFSC code (e.g. BARB0KALPIX).");
            return;
          }

          const hasNewDigits = rawAcc.length > 0 && !/[•\*]/.test(rawAcc);
          const cleanAcc = hasNewDigits ? rawAcc.replace(/[\s-]+/g, '') : '';
          if (hasNewDigits && !/^\d{9,18}$/.test(cleanAcc)) {
            this._showBankVaultError("Bank account number must contain 9 to 18 numeric digits.");
            return;
          }
          if (!hasNewDigits && !store.bankAccount?.hasSavedAccount) {
            this._showBankVaultError("Enter your complete bank account number once to encrypt and save it.");
            return;
          }

          saveBankBtn.disabled = true;
          try {
            await store.saveOwnerBankAccount({
              accountHolderName: holder,
              bankName: bank,
              branch,
              ifscCode: ifsc,
              accountNumber: hasNewDigits ? cleanAcc : null
            });
            this._maskAccountInput();
            this.populateSettingsFields();
            const feedback = document.getElementById('bank-save-feedback');
            if (feedback) {
              feedback.classList.remove('hidden');
              setTimeout(() => feedback.classList.add('hidden'), 4500);
            }
          } catch (err) {
            this._showBankVaultError(err.message);
          } finally {
            saveBankBtn.disabled = false;
          }
        };
      }
    }

    populateSettingsFields() {
      const s = store.settings || {};
      const el = id => document.getElementById(id);

      if (el('set-admin-email')) el('set-admin-email').value = this._adminEmail || "";
      if (el('set-upi-id')) el('set-upi-id').value = s.upi_id && s.upi_id !== 'typzo@upi' ? s.upi_id : "";
      if (el('set-support-phone')) el('set-support-phone').value = s.support_phone || "+91 9219741074";
      if (el('set-razorpay-enabled')) el('set-razorpay-enabled').checked = Boolean(s.razorpay_enabled);
      if (el('set-razorpay-key-id')) el('set-razorpay-key-id').value = s.razorpay_key_id || "";
      if (el('set-upi-enabled')) el('set-upi-enabled').checked = Boolean(s.upi_manual_enabled);
      if (el('set-cod-enabled')) el('set-cod-enabled').checked = Boolean(s.cod_enabled);

      const lockNotice = el('bank-demo-locked-notice');
      const bankFields = el('owner-bank-form-fields');
      const badge = el('bank-vault-status-badge');
      const summary = el('bank-masked-summary');
      const accInput = el('set-account-number');
      const errBox = el('bank-vault-error');

      if (ENV.useLocalStagingSandbox) {
        if (lockNotice) lockNotice.classList.remove('hidden');
        if (bankFields) bankFields.classList.add('hidden');
        if (badge) {
          badge.className = "bg-amber-100 text-amber-800 text-[10px] font-bold px-2.5 py-1 rounded-full";
          badge.textContent = "Disabled in Demo";
        }
        return;
      }

      if (lockNotice) lockNotice.classList.add('hidden');
      if (bankFields) bankFields.classList.remove('hidden');

      if (store.bankVaultMissing) {
        if (badge) {
          badge.className = "bg-rose-100 text-rose-800 text-[10px] font-bold px-2.5 py-1 rounded-full";
          badge.textContent = "Run Private Vault SQL";
        }
        if (errBox) {
          errBox.textContent = "Private bank vault migration (sql/20261207_private_bank_vault.sql) has not been executed in Supabase yet.";
          errBox.classList.remove('hidden');
        }
        return;
      }

      const b = store.bankAccount || {};
      if (el('set-account-holder')) el('set-account-holder').value = b.accountHolderName || "";
      if (el('set-bank-name')) el('set-bank-name').value = b.bankName || "";
      if (el('set-branch')) el('set-branch').value = b.branch || "";
      if (el('set-ifsc-code')) el('set-ifsc-code').value = b.ifscCode || "";

      if (accInput && !this._bankRevealed) {
        accInput.type = 'password';
        accInput.value = '';
        accInput.placeholder = b.hasSavedAccount
          ? `Saved (${b.maskedAccountNumber}) — leave blank or enter new`
          : (b.accountLast4 ? `Enter full account number ending in ${b.accountLast4}` : 'Enter full bank account number');
      }

      if (summary) {
        if (b.hasSavedAccount) {
          summary.textContent = `Saved: ${b.maskedAccountNumber || ('•••• ' + (b.accountLast4 || ''))}`;
          summary.className = "text-[11px] font-mono font-bold text-emerald-700";
        } else if (b.accountLast4) {
          summary.textContent = `Pending full entry (ends in ${b.accountLast4})`;
          summary.className = "text-[11px] font-bold text-amber-700";
        } else {
          summary.textContent = "Not saved yet";
          summary.className = "text-[11px] font-bold text-slate-500";
        }
      }

      if (badge) {
        if (b.hasSavedAccount) {
          badge.className = "bg-emerald-100 text-emerald-800 text-[10px] font-bold px-2.5 py-1 rounded-full";
          badge.textContent = `AES-256 Encrypted (•••• ${b.accountLast4 || ''})`;
        } else {
          badge.className = "bg-amber-100 text-amber-800 text-[10px] font-bold px-2.5 py-1 rounded-full";
          badge.textContent = "Pending Account Number";
        }
      }
    }

    _populateRetailerDropdowns() {
      const optionsHtml = `<option value="">-- Select Retailer --</option>` +
        store.retailers.map(r => `<option value="${escHtml(r.id)}">${escHtml(r.name)}${r.city ? ` (${escHtml(r.city)})` : ''}</option>`).join('');

      const pSel = document.getElementById('p-form-retailer-id');
      const dSel = document.getElementById('d-form-retailer-id');
      if (pSel) pSel.innerHTML = optionsHtml;
      if (dSel) dSel.innerHTML = optionsHtml;
    }

    bindActions() {
      const refreshBtn = document.getElementById('refresh-orders-btn');
      if (refreshBtn) {
        refreshBtn.onclick = async () => {
          try {
            await store.refreshAll();
            this._setDbBadge(true, ENV.useLocalStagingSandbox ? "Staging Sandbox Active" : "Database Connected");
            this.render();
          } catch (e) {
            this._setDbBadge(false, "Database Error");
            alert("Refresh failed: " + e.message);
          }
        };
      }

      const resetSandboxBtn = document.getElementById('reset-demo-sandbox-btn');
      if (resetSandboxBtn) {
        if (ENV.useLocalStagingSandbox && window.TYPZO_STAGING_SANDBOX) {
          resetSandboxBtn.classList.remove('hidden');
          resetSandboxBtn.onclick = async () => {
            if (!confirm("Reset local demo/staging sandbox orders, automation logs & sample stock to initial defaults?")) return;
            window.TYPZO_STAGING_SANDBOX.resetSandbox();
            await store.refreshAll();
            this.render();
          };
        } else {
          resetSandboxBtn.classList.add('hidden');
        }
      }

      // Product modal
      const addBtn = document.getElementById('add-product-btn');
      const pModal = document.getElementById('product-modal');
      const pClose = document.getElementById('product-modal-close');
      const pForm = document.getElementById('product-form');

      if (addBtn) {
        addBtn.onclick = () => {
          this._populateRetailerDropdowns();
          document.getElementById('product-modal-title').textContent = "Add New Product";
          document.getElementById('p-form-id').value = "";
          document.getElementById('p-form-title').value = "";
          document.getElementById('p-form-price').value = "";
          document.getElementById('p-form-original').value = "";
          document.getElementById('p-form-retailer-cost').value = "0";
          document.getElementById('p-form-retailer-id').value = "";
          document.getElementById('p-form-stock').value = "20";
          document.getElementById('p-form-image').value = "";
          document.getElementById('p-form-desc').value = "";
          pModal.classList.remove('hidden');
        };
      }
      if (pClose) pClose.onclick = () => pModal.classList.add('hidden');

      if (pForm) {
        pForm.onsubmit = async (e) => {
          e.preventDefault();
          try {
            await store.upsertProduct({
              p_id: document.getElementById('p-form-id').value || null,
              p_title: document.getElementById('p-form-title').value.trim(),
              p_category: document.getElementById('p-form-category').value,
              p_brand: document.getElementById('p-form-brand').value.trim() || "Typzo Select",
              p_price: Number(document.getElementById('p-form-price').value),
              p_original_price: Number(document.getElementById('p-form-original').value) || null,
              p_stock: Number(document.getElementById('p-form-stock').value),
              p_image: document.getElementById('p-form-image').value.trim(),
              p_description: document.getElementById('p-form-desc').value.trim(),
              p_retailer_id: document.getElementById('p-form-retailer-id').value || null,
              p_retailer_cost: Number(document.getElementById('p-form-retailer-cost').value) || 0
            });
            pModal.classList.add('hidden');
            this.render();
          } catch (err) {
            alert("Could not save product: " + err.message);
          }
        };
      }

      // Retailer modal
      const addRetBtn = document.getElementById('add-retailer-btn');
      const rModal = document.getElementById('retailer-modal');
      const rClose = document.getElementById('retailer-modal-close');
      const rForm = document.getElementById('retailer-form');

      if (addRetBtn) {
        addRetBtn.onclick = () => {
          document.getElementById('retailer-modal-title').textContent = "Add Partner Retailer";
          document.getElementById('r-form-id').value = "";
          document.getElementById('r-form-name').value = "";
          document.getElementById('r-form-contact').value = "";
          document.getElementById('r-form-phone').value = "";
          document.getElementById('r-form-city').value = "";
          document.getElementById('r-form-state').value = "";
          document.getElementById('r-form-email').value = "";
          document.getElementById('r-form-payout').value = "";
          rModal.classList.remove('hidden');
        };
      }
      if (rClose) rClose.onclick = () => rModal.classList.add('hidden');
      if (rForm) {
        rForm.onsubmit = async (e) => {
          e.preventDefault();
          try {
            await store.upsertRetailer({
              p_id: document.getElementById('r-form-id').value || null,
              p_name: document.getElementById('r-form-name').value.trim(),
              p_contact_person: document.getElementById('r-form-contact').value.trim(),
              p_phone: document.getElementById('r-form-phone').value.trim(),
              p_email: document.getElementById('r-form-email').value.trim(),
              p_city: document.getElementById('r-form-city').value.trim(),
              p_state: document.getElementById('r-form-state').value.trim(),
              p_payout: document.getElementById('r-form-payout').value.trim()
            });
            rModal.classList.add('hidden');
            this.render();
          } catch (err) {
            alert("Could not save retailer: " + err.message);
          }
        };
      }

      // Order Manage / Dispatch Modal
      const dModal = document.getElementById('dispatch-modal');
      const dClose = document.getElementById('dispatch-modal-close');
      const dForm = document.getElementById('dispatch-form');
      if (dClose) dClose.onclick = () => dModal.classList.add('hidden');

      const updateLiveMargins = () => {
        if (!this.activeModalOrder) return;
        const o = this.activeModalOrder;
        const cost = Number(document.getElementById('d-form-retailer-cost').value) || 0;
        const exp = Number(document.getElementById('d-form-other-expenses').value) || 0;
        const gross = (Number(o.subtotalInr) - Number(o.discountInr || 0)) - cost;
        const net = gross - exp;
        document.getElementById('d-calc-gross-margin').textContent = formatINR(gross);
        document.getElementById('d-calc-net-profit').textContent = formatINR(net);
      };
      document.getElementById('d-form-retailer-cost')?.addEventListener('input', updateLiveMargins);
      document.getElementById('d-form-other-expenses')?.addEventListener('input', updateLiveMargins);

      // Verification action buttons inside order modal
      const showModalError = (msg) => {
        const el = document.getElementById('d-modal-error');
        if (el) {
          el.textContent = msg;
          el.classList.remove('hidden');
        }
      };

      const runPayAction = async (action) => {
        if (!this.activeModalOrder) return;
        const o = this.activeModalOrder;
        try {
          let verifiedAmt = null;
          let bankRef = null;
          if (action === 'approve_manual_upi') {
            if (o.paymentMethod !== 'upi_manual') {
              showModalError(`Manual UPI approval is only allowed for manual UPI orders (order method: ${o.paymentMethod}).`);
              return;
            }
            const amtStr = prompt(
              `Confirm EXACT amount credited in Typzo bank statement for ${o.orderNumber} (Order Total: ₹${o.totalAmountInr}):`,
              String(o.totalAmountInr)
            );
            if (amtStr === null) return;
            verifiedAmt = Number(amtStr);
            if (!Number.isFinite(verifiedAmt) || verifiedAmt !== Number(o.totalAmountInr)) {
              showModalError(`Entered amount (₹${amtStr}) must match order total ₹${o.totalAmountInr}.`);
              return;
            }
            bankRef = prompt("Enter Bank Statement Reference / UTR confirmed in merchant bank (min 6 chars):", o.submittedUtr || "");
            if (bankRef === null || bankRef.trim().length < 6) {
              showModalError("Verified bank statement UTR/reference (minimum 6 characters) is required.");
              return;
            }
            bankRef = bankRef.trim();
          } else if (action === 'reject_payment') {
            if (!confirm(`Mark payment FAILED for ${o.orderNumber}?`)) return;
          } else if (action === 'mark_refunded') {
            if (!confirm(`Mark order ${o.orderNumber} REFUNDED?`)) return;
          }

          await store.verifyPayment(o.id, action, verifiedAmt, bankRef, null);
          const refreshed = store.orders.find(x => x.id === o.id);
          if (refreshed) this.openOrderModal(refreshed);
          this.render();
        } catch (err) {
          showModalError(err.message);
        }
      };

      document.getElementById('btn-verify-upi-paid')?.addEventListener('click', () => runPayAction('approve_manual_upi'));
      document.getElementById('btn-authorize-cod')?.addEventListener('click', () => runPayAction('authorize_cod'));
      document.getElementById('btn-mark-pay-failed')?.addEventListener('click', () => runPayAction('reject_payment'));
      document.getElementById('btn-mark-refunded')?.addEventListener('click', () => runPayAction('mark_refunded'));

      document.getElementById('btn-copy-handoff-slip')?.addEventListener('click', () => {
        if (!this.activeModalOrder) return;
        const o = this.activeModalOrder;
        if (o.paymentStatus !== 'PAID_VERIFIED' && o.paymentMethod !== 'cod') {
          showModalError("Payment is NOT verified yet. Do NOT hand off unpaid online/UPI orders to a retailer.");
          return;
        }
        const itemsText = (o.items || []).map(i => `- ${i.productTitle} x ${i.quantity}`).join('\n');
        const slip = [
          `TYPZO FULFILMENT HANDOFF — ${o.orderNumber}`,
          `Customer: ${o.customerName}`,
          `Phone: ${o.customerPhone}`,
          `Address: ${o.addressLine}, ${o.city}, ${o.state} - ${o.pincode}`,
          `Payment: ${o.paymentMethod === 'cod' ? `COD — Collect ₹${o.totalAmountInr}` : 'PREPAID (Verified)'}`,
          `Items:`,
          itemsText
        ].join('\n');
        navigator.clipboard.writeText(slip).then(() => {
          alert("Retailer fulfilment slip copied (contains delivery details only — no private margins).");
        });
      });

      if (dForm) {
        dForm.onsubmit = async (e) => {
          e.preventDefault();
          document.getElementById('d-modal-error')?.classList.add('hidden');
          try {
            await store.manageFulfilment({
              p_order_id: document.getElementById('d-form-order-id').value,
              p_retailer_id: document.getElementById('d-form-retailer-id').value || null,
              p_authorize_handoff: document.getElementById('d-form-authorize-handoff').checked,
              p_fulfilment_status: document.getElementById('d-form-fulfilment-status').value,
              p_order_status: document.getElementById('d-form-status').value,
              p_courier_partner: document.getElementById('d-form-courier').value || null,
              p_tracking_number: document.getElementById('d-form-tracking').value.trim() || null,
              p_retailer_cost_total_inr: Number(document.getElementById('d-form-retailer-cost').value),
              p_other_expenses_inr: Number(document.getElementById('d-form-other-expenses').value),
              p_settlement_status: document.getElementById('d-form-settlement-status').value,
              p_settlement_ref: document.getElementById('d-form-settlement-ref').value.trim() || null,
              p_notes: null
            });
            dModal.classList.add('hidden');
            this.render();
          } catch (err) {
            showModalError(err.message);
          }
        };
      }
    }

    openOrderModal(o) {
      this.activeModalOrder = o;
      this._populateRetailerDropdowns();
      document.getElementById('d-modal-error')?.classList.add('hidden');

      document.getElementById('d-modal-order-num').textContent = o.orderNumber;
      document.getElementById('d-modal-cust-summary').textContent = `${o.customerName} (${o.customerPhone}) • ${o.city}, ${o.state} ${o.pincode}`;
      document.getElementById('d-pay-status-badge').textContent = o.paymentStatus;
      document.getElementById('d-pay-order-total').textContent = formatINR(o.totalAmountInr);

      const refParts = [`Method: ${o.paymentMethod}`];
      if (o.submittedUtr) refParts.push(`Submitted UTR Claim: ${o.submittedUtr}`);
      if (o.gatewayPaymentId) refParts.push(`Gateway Payment ID: ${o.gatewayPaymentId}`);
      if (o.gatewayOrderId) refParts.push(`Gateway Order ID: ${o.gatewayOrderId}`);
      document.getElementById('d-pay-ref-info').textContent = refParts.join(" • ");

      document.getElementById('d-form-order-id').value = o.id;
      document.getElementById('d-form-status').value = o.orderStatus || 'payment_pending';
      document.getElementById('d-form-retailer-id').value = o.assignedRetailerId || '';
      const hasCost = o.fulfilment && !o.fulfilment.costMissing && Number(o.fulfilment.retailerCostTotalInr) > 0;
      document.getElementById('d-form-retailer-cost').value = hasCost ? o.fulfilment.retailerCostTotalInr : "";
      document.getElementById('d-form-other-expenses').value = o.fulfilment?.otherExpensesInr ?? 0;
      document.getElementById('d-calc-gross-margin').textContent = hasCost ? formatINR(o.fulfilment.grossMarginInr) : "Cost Missing";
      document.getElementById('d-calc-net-profit').textContent = hasCost ? formatINR(o.fulfilment.netProfitInr) : "Cost Missing";

      const verifyManualBtn = document.getElementById('btn-verify-upi-paid');
      const authCodBtn = document.getElementById('btn-authorize-cod');
      if (verifyManualBtn) {
        const allowManual = o.paymentMethod === 'upi_manual' && o.paymentStatus !== 'PAID_VERIFIED';
        verifyManualBtn.disabled = !allowManual;
        verifyManualBtn.classList.toggle('opacity-40', !allowManual);
        verifyManualBtn.classList.toggle('cursor-not-allowed', !allowManual);
      }
      if (authCodBtn) {
        const allowCod = o.paymentMethod === 'cod';
        authCodBtn.disabled = !allowCod;
        authCodBtn.classList.toggle('opacity-40', !allowCod);
        authCodBtn.classList.toggle('cursor-not-allowed', !allowCod);
      }
      document.getElementById('d-form-fulfilment-status').value = o.retailerFulfilmentStatus || 'unassigned';
      document.getElementById('d-form-settlement-status').value = o.fulfilment?.settlementStatus || 'unpaid';
      document.getElementById('d-form-settlement-ref').value = o.fulfilment?.settlementReference || '';
      document.getElementById('d-form-courier').value = o.courierPartner || '';
      document.getElementById('d-form-tracking').value = o.trackingNumber || '';
      document.getElementById('d-form-authorize-handoff').checked = Boolean(o.fulfilment?.handoffAuthorized);

      const logsEl = document.getElementById('d-modal-audit-logs');
      if (logsEl) {
        const logs = Array.isArray(o.auditLogs) ? o.auditLogs : [];
        logsEl.innerHTML = logs.length === 0
          ? `<p class="text-slate-400">No audit entries yet.</p>`
          : logs.map(l => `
            <div class="flex justify-between gap-2 border-b border-slate-200/70 pb-1 last:border-0">
              <span><b class="text-slate-800">${escHtml(l.action)}</b> (${escHtml(l.actorType)}) ${l.newPaymentStatus ? `→ <code class="text-blue-700">${escHtml(l.newPaymentStatus)}</code>` : ''}</span>
              <span class="text-slate-400 flex-shrink-0">${new Date(l.createdAt).toLocaleString('en-IN')}</span>
            </div>
          `).join('');
      }

      document.getElementById('dispatch-modal').classList.remove('hidden');
    }

    _isVerifiedRevenueOrder(o) {
      return o.paymentStatus === 'PAID_VERIFIED' || (o.paymentMethod === 'cod' && o.orderStatus === 'delivered');
    }

    render() {
      const orders = store.orders || [];
      const prods = store.products || [];
      const retailers = store.retailers || [];

      // Count LIVE verified revenue ONLY (never fake unverified UPI claims, failed orders, or DEMO orders!)
      const liveRev = orders
        .filter(o => !o.isDemo && this._isVerifiedRevenueOrder(o))
        .reduce((s, o) => s + (Number(o.totalAmountInr) || 0), 0);

      const pending = orders.filter(o =>
        ['payment_pending', 'awaiting_manual_verification', 'paid_verified', 'awaiting_retailer_confirmation', 'processing'].includes(o.orderStatus)
      ).length;

      const revEl = document.getElementById('stat-revenue');
      const ordEl = document.getElementById('stat-orders');
      const pendEl = document.getElementById('stat-pending');
      const prodEl = document.getElementById('stat-products');

      if (revEl) revEl.textContent = formatINR(liveRev);
      if (ordEl) ordEl.textContent = orders.filter(o => !o.isDemo).length;
      if (pendEl) pendEl.textContent = pending;
      if (prodEl) prodEl.textContent = prods.length;

      this.renderOverviewTable(orders);
      this.renderProductsTable(prods);
      this.renderOrdersTable(orders);
      this.renderRetailersTable(retailers);
      this.renderAutomationsTab(orders, store.automations || []);
      this.renderCoupons();
      this.populateSettingsFields();

      if (window.lucide) window.lucide.createIcons();
    }

    renderAutomationsTab(orders, automations) {
      const cardsEl = document.getElementById('sales-separation-cards');
      if (cardsEl) {
        const liveOrders = orders.filter(o => !o.isDemo);
        const demoOrders = orders.filter(o => Boolean(o.isDemo));
        const liveVerifiedRev = liveOrders
          .filter(o => this._isVerifiedRevenueOrder(o))
          .reduce((s, o) => s + (Number(o.totalAmountInr) || 0), 0);
        const demoVerifiedRev = demoOrders
          .filter(o => this._isVerifiedRevenueOrder(o))
          .reduce((s, o) => s + (Number(o.totalAmountInr) || 0), 0);
        const unverifiedPendingTotal = orders
          .filter(o => !this._isVerifiedRevenueOrder(o) && o.paymentStatus !== 'PAYMENT_FAILED' && o.paymentStatus !== 'REFUNDED')
          .reduce((s, o) => s + (Number(o.totalAmountInr) || 0), 0);

        cardsEl.innerHTML = `
          <div class="bg-white p-5 rounded-2xl border border-emerald-200 shadow-sm">
            <p class="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Live Verified Revenue</p>
            <p class="text-2xl font-black text-slate-900 mt-1">${formatINR(liveVerifiedRev)}</p>
            <p class="text-[11px] text-slate-500 mt-1">${liveOrders.length} live order(s) — strictly excludes demo/sample data</p>
          </div>
          <div class="bg-amber-50 p-5 rounded-2xl border border-amber-200 shadow-sm">
            <p class="text-[11px] font-bold uppercase tracking-wider text-amber-800">Demo / Staging Verified Revenue</p>
            <p class="text-2xl font-black text-amber-950 mt-1">${formatINR(demoVerifiedRev)}</p>
            <p class="text-[11px] text-amber-800 mt-1">${demoOrders.length} sandbox order(s) — isolated from live reports</p>
          </div>
          <div class="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
            <p class="text-[11px] font-bold uppercase tracking-wider text-slate-500">Pending / Unverified Pipeline</p>
            <p class="text-2xl font-black text-slate-900 mt-1">${formatINR(unverifiedPendingTotal)}</p>
            <p class="text-[11px] text-slate-500 mt-1">Never counted as revenue until verified payment or COD delivery</p>
          </div>
        `;
      }

      const logEl = document.getElementById('automation-logs-list');
      if (logEl) {
        if (!automations || automations.length === 0) {
          logEl.innerHTML = `<div class="p-4 rounded-xl bg-slate-50 text-slate-400 text-center">No automation events logged yet. Place or verify an order in Staging/Demo mode to trigger order confirmation, auto-retailer matching &amp; tracking updates.</div>`;
        } else {
          logEl.innerHTML = automations.map(ev => `
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50 flex flex-wrap items-start justify-between gap-2">
              <div class="space-y-0.5">
                <div class="flex items-center gap-2">
                  <span class="bg-blue-100 text-blue-800 font-bold px-2 py-0.5 rounded text-[10px] uppercase">${escHtml(ev.type || 'EVENT')}</span>
                  ${ev.orderNumber ? `<span class="font-mono font-bold text-slate-700 text-[11px]">${escHtml(ev.orderNumber)}</span>` : ''}
                  <span class="font-bold text-slate-900">${escHtml(ev.title || '')}</span>
                </div>
                <p class="text-slate-600">${escHtml(ev.message || '')}</p>
              </div>
              <span class="text-[10px] text-slate-400 whitespace-nowrap">${ev.createdAt ? new Date(ev.createdAt).toLocaleString('en-IN') : ''}</span>
            </div>
          `).join('');
        }
      }
    }

    _payBadgeClass(status) {
      if (status === 'PAID_VERIFIED') return 'bg-emerald-100 text-emerald-800';
      if (status === 'PAYMENT_FAILED' || status === 'REFUNDED') return 'bg-rose-100 text-rose-800';
      if (status === 'COD_PENDING') return 'bg-cyan-100 text-cyan-800';
      return 'bg-amber-100 text-amber-800';
    }

    renderOverviewTable(orders) {
      const tbody = document.getElementById('overview-orders-tbody');
      if (!tbody) return;
      if (orders.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-slate-400">No orders placed yet.</td></tr>`;
        return;
      }
      tbody.innerHTML = orders.slice(0, 8).map(o => `
        <tr class="hover:bg-slate-50">
          <td class="p-3 font-mono font-bold text-blue-600">
            ${escHtml(o.orderNumber)}
            ${o.isDemo ? `<span class="ml-1 bg-amber-100 text-amber-800 font-sans font-black px-1.5 py-0.5 rounded text-[9px]">DEMO</span>` : ''}
          </td>
          <td class="p-3 font-semibold text-slate-900">${escHtml(o.customerName)}<br><span class="text-[10px] text-slate-400 font-normal">${escHtml(o.customerPhone)}</span></td>
          <td class="p-3 text-slate-600">${(o.items || []).reduce((s, i) => s + Number(i.quantity || 1), 0)} units</td>
          <td class="p-3 font-bold text-slate-900">${formatINR(o.totalAmountInr)}</td>
          <td class="p-3">
            <span class="${this._payBadgeClass(o.paymentStatus)} font-bold px-2 py-0.5 rounded text-[10px]">${escHtml(o.paymentStatus)}</span>
            ${o.submittedUtr ? `<br><span class="text-[10px] font-mono text-slate-500">UTR: ${escHtml(o.submittedUtr)}</span>` : ''}
          </td>
          <td class="p-3"><span class="bg-blue-100 text-blue-800 font-bold px-2 py-0.5 rounded text-[10px] uppercase">${escHtml(o.orderStatus)}</span></td>
          <td class="p-3">
            <button class="open-dispatch text-blue-600 font-bold hover:underline" data-id="${escHtml(o.id)}">Manage</button>
          </td>
        </tr>
      `).join('');

      this.bindDispatchBtns(tbody);
    }

    renderOrdersTable(orders) {
      const tbody = document.getElementById('all-orders-tbody');
      if (!tbody) return;
      if (orders.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" class="p-6 text-center text-slate-400">No customer orders recorded in Supabase yet.</td></tr>`;
        return;
      }
      tbody.innerHTML = orders.map(o => {
        const addr = `${o.addressLine}, ${o.city}, ${o.state} - ${o.pincode}`;
        const itemsSummary = (o.items || []).map(i => `${escHtml(i.productTitle)} x${Number(i.quantity) || 1}`).join('<br>');
        const costMissing = Boolean(o.fulfilment?.costMissing) || o.fulfilment?.retailerCostTotalInr == null;
        const gross = costMissing ? null : Number(o.fulfilment.grossMarginInr);
        const cost = costMissing ? null : Number(o.fulfilment.retailerCostTotalInr);

        return `
          <tr class="hover:bg-slate-50 align-top">
            <td class="p-3 font-mono font-bold text-blue-600">
              ${escHtml(o.orderNumber)}
              ${o.isDemo ? `<span class="ml-1 bg-amber-100 text-amber-800 font-sans font-black px-1.5 py-0.5 rounded text-[9px]">DEMO</span>` : ''}
              <div class="text-[10px] text-slate-400 font-sans font-normal mt-0.5">${new Date(o.createdAt).toLocaleString('en-IN')}</div>
            </td>
            <td class="p-3 font-bold text-slate-900">
              ${escHtml(o.customerName)}
              <div class="text-[10px] text-slate-500 font-normal">${escHtml(o.customerPhone)}</div>
              ${o.customerEmail ? `<div class="text-[10px] text-slate-400 font-normal">${escHtml(o.customerEmail)}</div>` : ''}
            </td>
            <td class="p-3 max-w-[180px] text-slate-600 text-[11px]">${escHtml(addr)}</td>
            <td class="p-3 max-w-[180px] text-[11px] text-slate-700">${itemsSummary || '-'}</td>
            <td class="p-3">
              <div class="font-black text-slate-900">${formatINR(o.totalAmountInr)}</div>
              ${costMissing
                ? `<div class="text-[10px] font-bold text-amber-700">Cost Missing</div><div class="text-[10px] text-slate-400">Profit Unknown</div>`
                : `<div class="text-[10px] text-slate-500">Cost: ${formatINR(cost)}</div><div class="text-[10px] font-bold ${gross >= 0 ? 'text-emerald-700' : 'text-rose-600'}">Margin: ${formatINR(gross)}</div>`
              }
            </td>
            <td class="p-3 space-y-1">
              <span class="font-bold text-slate-800 block uppercase text-[10px]">${escHtml(o.paymentMethod)}</span>
              <span class="${this._payBadgeClass(o.paymentStatus)} font-bold px-1.5 py-0.5 rounded text-[10px] inline-block">${escHtml(o.paymentStatus)}</span>
              ${o.submittedUtr ? `<div class="text-[10px] font-mono text-slate-600">UTR: ${escHtml(o.submittedUtr)}</div>` : ''}
              ${o.gatewayPaymentId ? `<div class="text-[10px] font-mono text-slate-600">PayID: ${escHtml(o.gatewayPaymentId)}</div>` : ''}
            </td>
            <td class="p-3 text-[11px]">
              <div class="font-bold text-slate-800">${escHtml(o.retailerName || 'Unassigned')}</div>
              <div class="text-[10px] text-slate-500">Fulfil: ${escHtml(o.retailerFulfilmentStatus)}</div>
              <div class="text-[10px] text-slate-500">Payout: ${escHtml(o.fulfilment?.settlementStatus || 'unpaid')}</div>
            </td>
            <td class="p-3">
              <span class="bg-blue-100 text-blue-800 font-bold px-2 py-0.5 rounded text-[10px] uppercase block w-fit">${escHtml(o.orderStatus)}</span>
              ${o.courierPartner ? `<div class="text-[10px] text-slate-600 mt-1">${escHtml(o.courierPartner)} • <span class="font-mono">${escHtml(o.trackingNumber || '')}</span></div>` : ''}
            </td>
            <td class="p-3">
              <button class="open-dispatch bg-slate-100 hover:bg-blue-50 text-blue-600 font-bold px-2.5 py-1.5 rounded-lg text-xs" data-id="${escHtml(o.id)}">Manage</button>
            </td>
          </tr>
        `;
      }).join('');

      this.bindDispatchBtns(tbody);
    }

    renderProductsTable(prods) {
      const tbody = document.getElementById('products-tbody');
      if (!tbody) return;
      if (prods.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-slate-400">No products found in Supabase.</td></tr>`;
        return;
      }
      tbody.innerHTML = prods.filter(p => p.isActive !== false).map(p => {
        const hasCost = p.retailerCostInr != null && Number(p.retailerCostInr) > 0;
        const margin = hasCost ? (Number(p.price) - Number(p.retailerCostInr)) : null;
        return `
        <tr class="hover:bg-slate-50">
          <td class="p-3 flex items-center gap-3">
            <img src="${safeImageUrl(p.image)}" alt="${escHtml(p.title)}" class="w-10 h-10 object-cover rounded bg-slate-100 flex-shrink-0">
            <div>
              <p class="font-bold text-slate-900">${escHtml(p.title)}</p>
              <p class="text-[10px] text-slate-400">${escHtml(p.brand)}</p>
            </div>
          </td>
          <td class="p-3 capitalize font-semibold text-slate-600">${escHtml(p.category)}</td>
          <td class="p-3 font-bold text-slate-900">${formatINR(p.price)}</td>
          <td class="p-3 font-semibold ${hasCost ? 'text-slate-700' : 'text-amber-700'}">${hasCost ? formatINR(p.retailerCostInr) : 'Cost Missing'}</td>
          <td class="p-3 font-bold ${hasCost ? 'text-emerald-700' : 'text-amber-700'}">${hasCost ? formatINR(margin) : 'Configure Supplier'}</td>
          <td class="p-3">
            <div class="flex items-center gap-2">
              <span class="font-bold">${Number(p.stock)} units</span>
              <button class="stock-add text-blue-600 hover:bg-blue-50 px-1.5 py-0.5 rounded text-xs font-bold" data-id="${escHtml(p.id)}">+5</button>
            </div>
          </td>
          <td class="p-3 text-right space-x-2">
            <button class="p-edit text-blue-600 font-bold hover:underline" data-id="${escHtml(p.id)}">Edit</button>
            <button class="p-del text-rose-500 font-bold hover:underline" data-id="${escHtml(p.id)}">Delete</button>
          </td>
        </tr>
      `;
      }).join('');

      tbody.querySelectorAll('.stock-add').forEach(b => {
        b.onclick = async () => {
          const p = prods.find(x => x.id === b.dataset.id);
          if (p) {
            await store.updateStock(p, 5);
            this.render();
          }
        };
      });

      tbody.querySelectorAll('.p-edit').forEach(b => {
        b.onclick = () => {
          const p = prods.find(x => x.id === b.dataset.id);
          if (p) {
            this._populateRetailerDropdowns();
            document.getElementById('product-modal-title').textContent = "Edit Product & Retailer Cost";
            document.getElementById('p-form-id').value = p.id;
            document.getElementById('p-form-title').value = p.title;
            document.getElementById('p-form-category').value = p.category;
            document.getElementById('p-form-brand').value = p.brand;
            document.getElementById('p-form-price').value = p.price;
            document.getElementById('p-form-original').value = p.originalPrice || "";
            document.getElementById('p-form-retailer-cost').value = p.retailerCostInr || 0;
            document.getElementById('p-form-retailer-id').value = p.retailerId || "";
            document.getElementById('p-form-stock').value = p.stock;
            document.getElementById('p-form-image').value = p.image;
            document.getElementById('p-form-desc').value = p.description || "";
            document.getElementById('product-modal').classList.remove('hidden');
          }
        };
      });

      tbody.querySelectorAll('.p-del').forEach(b => {
        b.onclick = async () => {
          if (confirm("Deactivate this product from the store?")) {
            await store.deleteProduct(b.dataset.id);
            this.render();
          }
        };
      });
    }

    renderRetailersTable(retailers) {
      const tbody = document.getElementById('retailers-tbody');
      if (!tbody) return;
      if (retailers.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-slate-400">No partner retailers added yet. Add suppliers to assign orders.</td></tr>`;
        return;
      }
      tbody.innerHTML = retailers.map(r => `
        <tr class="hover:bg-slate-50">
          <td class="p-3 font-bold text-slate-900">
            ${escHtml(r.name)}
            ${r.isDemo ? `<span class="ml-1 bg-amber-100 text-amber-800 font-black px-1.5 py-0.5 rounded text-[9px]">DEMO</span>` : ''}
          </td>
          <td class="p-3 text-slate-700">${escHtml(r.contactPerson || '-')}</td>
          <td class="p-3 text-slate-700">${escHtml(r.phone)}<br><span class="text-[10px] text-slate-400">${escHtml(r.email || '')}</span></td>
          <td class="p-3 text-slate-600">${escHtml([r.city, r.state].filter(Boolean).join(', ') || '-')}</td>
          <td class="p-3 font-mono text-[11px] text-slate-700">${escHtml(r.payoutUpiOrBank || '-')}</td>
          <td class="p-3 text-right">
            <button class="r-edit text-blue-600 font-bold hover:underline" data-id="${escHtml(r.id)}">Edit</button>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.r-edit').forEach(b => {
        b.onclick = () => {
          const r = retailers.find(x => x.id === b.dataset.id);
          if (!r) return;
          document.getElementById('retailer-modal-title').textContent = "Edit Partner Retailer";
          document.getElementById('r-form-id').value = r.id;
          document.getElementById('r-form-name').value = r.name || "";
          document.getElementById('r-form-contact').value = r.contactPerson || "";
          document.getElementById('r-form-phone').value = r.phone || "";
          document.getElementById('r-form-city').value = r.city || "";
          document.getElementById('r-form-state').value = r.state || "";
          document.getElementById('r-form-email').value = r.email || "";
          document.getElementById('r-form-payout').value = r.payoutUpiOrBank || "";
          document.getElementById('retailer-modal').classList.remove('hidden');
        };
      });
    }

    renderCoupons() {
      const container = document.getElementById('coupons-container');
      if (!container) return;
      container.innerHTML = CONFIG_COUPONS.map(c => `
        <div class="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
          <div class="flex justify-between items-center">
            <span class="bg-blue-100 text-blue-800 font-black px-2.5 py-1 rounded-lg text-xs font-mono">${c.code}</span>
            <span class="text-xs font-bold text-emerald-600">Active</span>
          </div>
          <p class="text-base font-black text-slate-900">₹${c.discount} OFF</p>
          <p class="text-xs text-slate-500">${c.desc}</p>
        </div>
      `).join('');
    }

    bindDispatchBtns(tbody) {
      tbody.querySelectorAll('.open-dispatch').forEach(b => {
        b.onclick = () => {
          const o = store.orders.find(x => x.id === b.dataset.id);
          if (o) this.openOrderModal(o);
        };
      });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    window.typzoAdminApp = new AdminApp();
    if (window.lucide) window.lucide.createIcons();
  });

})();
