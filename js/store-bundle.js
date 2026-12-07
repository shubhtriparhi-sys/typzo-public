// =====================================================================
// TYPZO MARKETPLACE - PRODUCTION SUPABASE CLIENT & SECURE CHECKOUT
// Uses ONLY the public publishable key. All totals, order creation, and
// payment verification happen server-side in PostgreSQL / Edge Functions.
// =====================================================================

(function() {
  'use strict';

  const ENV = window.TYPZO_ENV || {
    isDemo: false,
    useLocalStagingSandbox: false,
    supabaseUrl: "https://zqulaksccqnjvvuhalyp.supabase.co",
    supabaseAnonKey: "sb_publishable_pb19CtlaK-3-yiHbHX8dKg_gj0cm1Bx"
  };

  const SUPABASE_URL      = ENV.supabaseUrl;
  const SUPABASE_ANON_KEY = ENV.supabaseAnonKey;

  const supabaseClient = (!ENV.useLocalStagingSandbox && SUPABASE_URL && SUPABASE_ANON_KEY && window.supabase && window.supabase.createClient)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

  // Public safe store configuration cached from Supabase RPC (never secret keys or bank numbers)
  const DEFAULT_PUBLIC_CONFIG = {
    upiId: "typzo@upi",
    supportPhone: "+91 9219741074",
    freeShippingThreshold: 999,
    standardShippingFee: 49,
    razorpayEnabled: false,
    razorpayKeyId: "",
    upiManualEnabled: false,
    codEnabled: false,
    catalogOnlyMode: true
  };

  let publicPaymentConfig = { ...DEFAULT_PUBLIC_CONFIG };

  function getOwnerConfig() {
    return publicPaymentConfig;
  }

  // 2. STORE CONFIGURATION
  const CONFIG = {
    appName: "Typzo",
    tagline: "Upgrade Your Everyday Tech",
    currencySymbol: "₹",
    freeShippingThreshold: 999,
    standardShippingFee: 49,
    coupons: [
      { code: "TYPZO100", discount: 100, minOrder: 999, desc: "₹100 OFF on orders above ₹999" },
      { code: "FIRSTORDER", discount: 50, minOrder: 499, desc: "₹50 OFF on first purchase" },
      { code: "SUPERDEAL", discount: 200, minOrder: 1999, desc: "₹200 OFF on premium accessories" }
    ]
  };

  function formatINR(amount) {
    const num = Number(amount) || 0;
    return "₹" + Math.round(num).toLocaleString("en-IN");
  }

  const CATEGORIES = [
    { id: "all", name: "All Products", icon: "grid" },
    { id: "keyboards", name: "Keyboards", icon: "keyboard" },
    { id: "mice", name: "Computer Mice", icon: "mouse" },
    { id: "mousepads", name: "Mouse Pads & Mats", icon: "square" },
    { id: "laptop-stands", name: "Laptop Stands", icon: "laptop" },
    { id: "cooling-pads", name: "Cooling Pads", icon: "fan" },
    { id: "usb-hubs", name: "USB Hubs & Docks", icon: "cpu" },
    { id: "adapters", name: "Adapters", icon: "shuffle" },
    { id: "cables", name: "Cables", icon: "link" },
    { id: "webcams", name: "Webcams", icon: "video" },
    { id: "gaming-controllers", name: "Gaming Controllers", icon: "gamepad-2" }
  ];

  // 3. SUPABASE STORE LAYER (SERVER-AUTHORITATIVE CATALOG & ORDERS)
  class SupabaseStore {
    constructor() {
      this.products = [];
      this.isLoadingCatalog = true;
      this.loadedFromDb = false;
      this.dbError = null;
    }

    async syncCatalogAndConfig() {
      this.isLoadingCatalog = true;
      this.dbError = null;

      // In isolated Staging Sandbox mode, load [SAMPLE] products & test gateway config
      if (ENV.useLocalStagingSandbox && window.TYPZO_STAGING_SANDBOX) {
        try {
          this.products = window.TYPZO_STAGING_SANDBOX.getPublicCatalog();
          this.loadedFromDb = true;
          const cfg = window.TYPZO_STAGING_SANDBOX.getPublicPaymentConfig();
          publicPaymentConfig = { ...DEFAULT_PUBLIC_CONFIG, ...cfg };
          CONFIG.freeShippingThreshold = Number(publicPaymentConfig.freeShippingThreshold) || 999;
          CONFIG.standardShippingFee = Number(publicPaymentConfig.standardShippingFee) || 49;
        } finally {
          this.isLoadingCatalog = false;
        }
        return;
      }

      if (!supabaseClient) {
        this.isLoadingCatalog = false;
        this.dbError = "Storefront database client failed to initialize. Please refresh.";
        return;
      }

      try {
        // Call get_public_catalog() for live stock + retailer availability (zero private cost exposed)
        let prodsData = null;
        let catalogErr = null;

        const { data: rpcProds, error: rpcErr } = await supabaseClient.rpc("get_public_catalog");
        if (!rpcErr && Array.isArray(rpcProds)) {
          prodsData = rpcProds;
        } else {
          // Graceful transition before incremental migration is run: query live products table directly
          const { data: tblProds, error: tblErr } = await supabaseClient
            .from("products")
            .select("id, title, slug, category_id, brand, description, price_inr, original_price_inr, stock, rating, reviews_count, badge, image_url, specs")
            .eq("is_active", true)
            .order("created_at", { ascending: true });
          if (tblErr) {
            catalogErr = tblErr;
          } else if (Array.isArray(tblProds)) {
            prodsData = tblProds.map(p => ({
              id: p.id,
              title: p.title,
              slug: p.slug,
              category: p.category_id || "all",
              brand: p.brand || "Typzo Select",
              description: p.description || "",
              price: Number(p.price_inr),
              originalPrice: p.original_price_inr ? Number(p.original_price_inr) : null,
              stock: Number(p.stock) || 0,
              rating: Number(p.rating) || 4.5,
              reviewsCount: Number(p.reviews_count) || 0,
              badge: p.badge || null,
              image: p.image_url,
              specs: p.specs || {},
              isPurchasable: Number(p.stock) > 0
            }));
          }
        }

        if (catalogErr) {
          this.products = [];
          this.loadedFromDb = false;
          this.dbError = "Unable to load live store catalogue from Supabase. Please refresh or try again shortly.";
        } else {
          this.products = (prodsData || []).map(p => ({
            id: p.id,
            title: p.title,
            slug: p.slug,
            category: p.category || "all",
            brand: p.brand || "Typzo Select",
            description: p.description || "",
            price: Number(p.price),
            originalPrice: p.originalPrice ? Number(p.originalPrice) : null,
            stock: Number(p.stock) || 0,
            rating: Number(p.rating) || 4.5,
            reviewsCount: Number(p.reviewsCount) || 0,
            badge: p.badge || null,
            image: p.image,
            specs: p.specs || {},
            isPurchasable: p.isPurchasable !== false && Number(p.stock) > 0
          }));
          this.loadedFromDb = true;
        }

        const { data: cfg, error: cErr } = await supabaseClient.rpc("get_public_payment_config");
        if (!cErr && cfg && typeof cfg === "object") {
          // Public catalog launch: keep all checkout/payment methods disabled and strip any bank/UPI fields
          publicPaymentConfig = {
            ...DEFAULT_PUBLIC_CONFIG,
            supportPhone: cfg.supportPhone || DEFAULT_PUBLIC_CONFIG.supportPhone,
            freeShippingThreshold: Number(cfg.freeShippingThreshold) || 999,
            standardShippingFee: Number(cfg.standardShippingFee) || 49,
            razorpayEnabled: false,
            razorpayKeyId: "",
            upiManualEnabled: false,
            codEnabled: false,
            catalogOnlyMode: true
          };
          CONFIG.freeShippingThreshold = publicPaymentConfig.freeShippingThreshold;
          CONFIG.standardShippingFee = publicPaymentConfig.standardShippingFee;
        }
      } catch (err) {
        this.products = [];
        this.loadedFromDb = false;
        this.dbError = "Network error connecting to Typzo product database. Please refresh.";
      } finally {
        this.isLoadingCatalog = false;
      }
    }

    getProducts(filters = {}) {
      let products = [...this.products];

      if (filters.category && filters.category !== "all") {
        products = products.filter(p => p.category === filters.category);
      }
      if (filters.search) {
        const q = filters.search.toLowerCase().trim();
        products = products.filter(p =>
          p.title.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q)
        );
      }
      if (filters.maxPrice) {
        products = products.filter(p => p.price <= Number(filters.maxPrice));
      }
      if (filters.inStockOnly) {
        products = products.filter(p => p.stock > 0);
      }
      if (filters.sortBy) {
        if (filters.sortBy === "price-low") products.sort((a, b) => a.price - b.price);
        else if (filters.sortBy === "price-high") products.sort((a, b) => b.price - a.price);
        else if (filters.sortBy === "rating") products.sort((a, b) => b.rating - a.rating);
        else if (filters.sortBy === "newest") products.reverse();
      }
      return products;
    }

    // Checkout & payment collection disabled during Public Catalog launch.
    async createServerOrder() {
      throw new Error("Online checkout and payment collection are currently disabled in Public Catalog mode.");
    }

    async verifyRazorpayPayment() {
      throw new Error("Online payment collection is disabled in Public Catalog mode.");
    }

    async submitManualUtrClaim() {
      throw new Error("Manual UPI verification is disabled in Public Catalog mode.");
    }

    async trackOrder(orderNumber, accessToken, phone) {
      if (!supabaseClient) throw new Error("Database connection unavailable.");
      const { data, error } = await supabaseClient.rpc("get_order_tracking", {
        p_order_number: String(orderNumber || "").trim().toUpperCase(),
        p_access_token: accessToken || null,
        p_phone: phone || null
      });
      if (error) {
        throw new Error(error.message || "Could not fetch order details.");
      }
      return data;
    }

    validateCoupon(code, subtotal) {
      if (!code) return { valid: false, message: "Please enter a coupon code" };
      const upper = code.trim().toUpperCase();
      const coupon = CONFIG.coupons.find(c => c.code === upper);
      if (!coupon) return { valid: false, message: "Invalid coupon code" };
      if (subtotal < coupon.minOrder) {
        return { valid: false, message: `Cart must be at least ₹${coupon.minOrder} to apply ${coupon.code}` };
      }
      return { valid: true, code: coupon.code, discount: coupon.discount, message: `Coupon applied! You saved ₹${coupon.discount}` };
    }
  }

  const db = new SupabaseStore();

  // 5. CART MANAGER
  class CartStore {
    constructor() {
      const pfx = ENV.isDemo ? "typzo_demo_" : "typzo_";
      this.key = pfx + "cart_items";
      this.wishlistKey = pfx + "wishlist_items";
      this.couponKey = pfx + "active_coupon";
      this.items = this.load(this.key);
      this.wishlist = this.load(this.wishlistKey);
      this.activeCoupon = this.load(this.couponKey);
    }

    load(k) {
      try {
        const d = localStorage.getItem(k);
        return d ? JSON.parse(d) : (k === this.couponKey ? null : []);
      } catch (e) {
        return k === this.couponKey ? null : [];
      }
    }

    save() {
      localStorage.setItem(this.key, JSON.stringify(this.items));
      localStorage.setItem(this.wishlistKey, JSON.stringify(this.wishlist));
      if (this.activeCoupon) {
        localStorage.setItem(this.couponKey, JSON.stringify(this.activeCoupon));
      } else {
        localStorage.removeItem(this.couponKey);
      }
      window.dispatchEvent(new CustomEvent('cart-changed'));
    }

    addItem(product, qty = 1) {
      const existing = this.items.find(i => i.id === product.id);
      if (existing) {
        existing.quantity += qty;
      } else {
        this.items.push({
          id: product.id,
          title: product.title,
          price: product.price,
          originalPrice: product.originalPrice,
          image: product.image,
          brand: product.brand,
          stock: product.stock || 10,
          quantity: qty
        });
      }
      this.save();
    }

    updateQuantity(id, qty) {
      const item = this.items.find(i => i.id === id);
      if (!item) return;
      if (qty <= 0) {
        this.items = this.items.filter(i => i.id !== id);
      } else {
        item.quantity = Math.min(qty, item.stock);
      }
      this.save();
    }

    removeItem(id) {
      this.items = this.items.filter(i => i.id !== id);
      this.save();
    }

    clear() {
      this.items = [];
      this.activeCoupon = null;
      this.save();
    }

    toggleWishlist(product) {
      const idx = this.wishlist.findIndex(w => w.id === product.id);
      if (idx > -1) {
        this.wishlist.splice(idx, 1);
      } else {
        this.wishlist.push({ id: product.id, title: product.title });
      }
      this.save();
    }

    isInWishlist(id) {
      return this.wishlist.some(w => w.id === id);
    }

    getSummary() {
      const subtotal = this.items.reduce((s, i) => s + (i.price * i.quantity), 0);
      const deliveryFee = subtotal >= CONFIG.freeShippingThreshold || subtotal === 0 ? 0 : CONFIG.standardShippingFee;
      let couponDiscount = 0;
      if (this.activeCoupon) {
        const chk = db.validateCoupon(this.activeCoupon.code, subtotal);
        if (chk.valid) couponDiscount = this.activeCoupon.discount;
        else this.activeCoupon = null;
      }
      const total = Math.max(0, subtotal + deliveryFee - couponDiscount);
      const count = this.items.reduce((s, i) => s + i.quantity, 0);

      return {
        items: this.items,
        count,
        subtotal,
        deliveryFee,
        isFreeDelivery: deliveryFee === 0 && subtotal > 0,
        freeDeliveryRemaining: Math.max(0, CONFIG.freeShippingThreshold - subtotal),
        couponDiscount,
        total
      };
    }
  }

  const cart = new CartStore();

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

  // 6. APPLICATION UI
  class App {
    constructor() {
      this.category = "all";
      this.search = "";
      this.maxPrice = 5000;
      this.inStockOnly = false;
      this.sortBy = "featured";
      this.isSubmittingOrder = false;

      this.init();
    }

    async init() {
      this.renderPills();
      this.renderProducts();
      this.updateCart();
      this.bind();
      await db.syncCatalogAndConfig();
      this.renderProducts();
      this.updateCart();
      this._restorePendingCheckoutIfAny();
    }

    _getIdempotencyKey() {
      const summary = cart.getSummary();
      const fingerprint = JSON.stringify({
        items: summary.items.map(i => [i.id, i.quantity]),
        coupon: cart.activeCoupon?.code || ""
      });
      const prevFp = sessionStorage.getItem("typzo_checkout_fp");
      let key = sessionStorage.getItem("typzo_checkout_idem_key");
      if (!key || prevFp !== fingerprint) {
        key = "idem_" + Date.now() + "_" + Math.random().toString(36).slice(2, 10);
        sessionStorage.setItem("typzo_checkout_fp", fingerprint);
        sessionStorage.setItem("typzo_checkout_idem_key", key);
      }
      return key;
    }

    _clearCheckoutState() {
      sessionStorage.removeItem("typzo_checkout_idem_key");
      sessionStorage.removeItem("typzo_checkout_fp");
      sessionStorage.removeItem("typzo_pending_order");
    }

    _saveOrderToken(orderNumber, accessToken) {
      if (!orderNumber || !accessToken) return;
      try {
        const raw = sessionStorage.getItem("typzo_order_tokens");
        const map = raw ? JSON.parse(raw) : {};
        map[String(orderNumber).toUpperCase()] = accessToken;
        sessionStorage.setItem("typzo_order_tokens", JSON.stringify(map));
      } catch (e) {}
    }

    _getOrderToken(orderNumber) {
      try {
        const raw = sessionStorage.getItem("typzo_order_tokens");
        const map = raw ? JSON.parse(raw) : {};
        return map[String(orderNumber || "").toUpperCase()] || null;
      } catch (e) {
        return null;
      }
    }

    async _restorePendingCheckoutIfAny() {
      try {
        const raw = sessionStorage.getItem("typzo_pending_order");
        if (!raw) return;
        const pending = JSON.parse(raw);
        if (!pending || !pending.orderNumber || !pending.accessToken) return;

        // Reconcile pending order with live server status on refresh
        try {
          const live = await db.trackOrder(pending.orderNumber, pending.accessToken, null);
          if (live && live.paymentStatus === "PAID_VERIFIED") {
            cart.clear();
            this._clearCheckoutState();
            this._showOrderStatusModal({
              orderNumber: pending.orderNumber,
              customerName: pending.customerName,
              totalAmount: live.totalAmountInr || pending.totalAmountInr,
              paymentStatus: "PAID_VERIFIED",
              verified: true
            });
            return;
          }
          if (live && live.paymentStatus === "AWAITING_MANUAL_VERIFICATION") {
            cart.clear();
            this._clearCheckoutState();
            this._showOrderStatusModal({
              orderNumber: pending.orderNumber,
              customerName: pending.customerName,
              totalAmount: live.totalAmountInr || pending.totalAmountInr,
              paymentStatus: "AWAITING_MANUAL_VERIFICATION",
              verified: false
            });
            return;
          }
          if (live && (live.paymentStatus === "PAYMENT_FAILED" || live.orderStatus === "cancelled")) {
            sessionStorage.removeItem("typzo_pending_order");
            return;
          }
        } catch (syncErr) {}

        if (pending.paymentMethod === "upi_manual") {
          this._showPendingUpiStep(pending);
        }
      } catch (e) {}
    }

    _showCheckoutError(msg) {
      const el = document.getElementById("checkout-error");
      if (el) {
        el.textContent = msg;
        el.classList.remove("hidden");
      }
    }

    _hideCheckoutError() {
      const el = document.getElementById("checkout-error");
      if (el) el.classList.add("hidden");
    }

    _showOrderStatusModal({ orderNumber, customerName, totalAmount, paymentStatus, verified }) {
      const modal = document.getElementById("success-modal");
      const iconWrap = document.getElementById("success-icon-wrap");
      const titleEl = document.getElementById("success-title");
      const subEl = document.getElementById("success-subtitle");
      const statusEl = document.getElementById("success-pay-status");

      document.getElementById("success-order-id").textContent = orderNumber;
      document.getElementById("success-cust-name").textContent = customerName;
      document.getElementById("success-amount").textContent = formatINR(totalAmount);

      if (verified) {
        if (iconWrap) {
          iconWrap.className = "w-16 h-16 bg-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto border border-emerald-500/30 shadow-[0_0_20px_rgba(16,185,129,0.3)]";
          iconWrap.innerHTML = `<i data-lucide="check-circle" class="w-10 h-10"></i>`;
        }
        if (titleEl) titleEl.textContent = "Order Confirmed & Paid!";
        if (subEl) subEl.textContent = "Your payment was verified securely. Your order is ready for fulfilment.";
        if (statusEl) {
          statusEl.textContent = "PAID_VERIFIED";
          statusEl.className = "font-bold text-emerald-400";
        }
      } else if (paymentStatus === "COD_PENDING") {
        if (iconWrap) {
          iconWrap.className = "w-16 h-16 bg-cyan-500/20 text-cyan-400 rounded-full flex items-center justify-center mx-auto border border-cyan-500/30";
          iconWrap.innerHTML = `<i data-lucide="package-check" class="w-10 h-10"></i>`;
        }
        if (titleEl) titleEl.textContent = "COD Order Recorded";
        if (subEl) subEl.textContent = "Your Cash on Delivery order is saved and awaiting store confirmation before dispatch.";
        if (statusEl) {
          statusEl.textContent = "COD_PENDING";
          statusEl.className = "font-bold text-cyan-300";
        }
      } else if (paymentStatus === "AWAITING_MANUAL_VERIFICATION") {
        if (iconWrap) {
          iconWrap.className = "w-16 h-16 bg-amber-500/20 text-amber-400 rounded-full flex items-center justify-center mx-auto border border-amber-500/30";
          iconWrap.innerHTML = `<i data-lucide="clock" class="w-10 h-10"></i>`;
        }
        if (titleEl) titleEl.textContent = "Order Recorded — Payment Pending Verification";
        if (subEl) subEl.textContent = "Your UTR reference claim was saved. Payment is NOT approved automatically — dispatch starts after Typzo verifies bank receipt.";
        if (statusEl) {
          statusEl.textContent = "AWAITING_MANUAL_VERIFICATION";
          statusEl.className = "font-bold text-amber-300";
        }
      } else {
        if (titleEl) titleEl.textContent = "Order Recorded — Payment Pending";
        if (subEl) subEl.textContent = "Your order is saved with unpaid status until payment completes.";
        if (statusEl) {
          statusEl.textContent = paymentStatus || "PAYMENT_PENDING";
          statusEl.className = "font-bold text-amber-300";
        }
      }

      if (modal) modal.classList.remove("hidden");
      if (window.lucide) window.lucide.createIcons();
    }

    _showPendingUpiStep(orderData) {
      const modal = document.getElementById("checkout-modal");
      const form = document.getElementById("checkout-form");
      const upiBox = document.getElementById("upi-payment-details-box");
      const owner = getOwnerConfig();

      if (form) form.classList.add("hidden");
      if (upiBox) upiBox.classList.remove("hidden");
      if (modal) modal.classList.remove("hidden");

      const numEl = document.getElementById("pending-order-num");
      const amtEl = document.getElementById("pending-pay-amount");
      if (numEl) numEl.textContent = orderData.orderNumber;
      if (amtEl) amtEl.textContent = formatINR(orderData.totalAmountInr);

      const upiEl = document.getElementById("display-upi-id");
      const qrImg = document.getElementById("upi-qr-image");

      if (upiEl) upiEl.textContent = owner.upiId || "typzo@upi";

      if (qrImg) {
        const upiString = `upi://pay?pa=${encodeURIComponent(owner.upiId || "typzo@upi")}&pn=${encodeURIComponent("Typzo Store")}&am=${Number(orderData.totalAmountInr)}&cu=INR&tn=${encodeURIComponent("Typzo " + orderData.orderNumber)}`;
        qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(upiString)}`;
      }
    }

    _openRazorpayModal({ orderRes, customer }) {
      const modal = document.getElementById("checkout-modal");

      // Isolated Staging Sandbox Test Simulator (NEVER active in LIVE mode)
      if (ENV.useLocalStagingSandbox && window.TYPZO_STAGING_SANDBOX) {
        this._openStagingPaymentSimulator({ orderRes, customer });
        return;
      }

      if (!window.Razorpay) {
        this._showCheckoutError("Razorpay checkout script failed to load. Please refresh or choose another method.");
        return;
      }

      const options = {
        key: orderRes.razorpayKeyId,
        amount: Math.round(Number(orderRes.totalAmountInr) * 100),
        currency: "INR",
        name: "Typzo",
        description: `Order ${orderRes.orderNumber}`,
        order_id: orderRes.gatewayOrderId,
        prefill: {
          name: customer.name,
          email: customer.email || "",
          contact: customer.phone
        },
        theme: { color: "#06b6d4" },
        handler: async (rzpResponse) => {
          try {
            await db.verifyRazorpayPayment({
              orderNumber: orderRes.orderNumber,
              accessToken: orderRes.accessToken,
              razorpay_order_id: rzpResponse.razorpay_order_id,
              razorpay_payment_id: rzpResponse.razorpay_payment_id,
              razorpay_signature: rzpResponse.razorpay_signature
            });
            cart.clear();
            this._clearCheckoutState();
            if (modal) modal.classList.add("hidden");
            this._showOrderStatusModal({
              orderNumber: orderRes.orderNumber,
              customerName: customer.name,
              totalAmount: orderRes.totalAmountInr,
              paymentStatus: "PAID_VERIFIED",
              verified: true
            });
          } catch (err) {
            this._showCheckoutError(err.message || "Payment verification failed. Your order stays unpaid.");
          }
        },
        modal: {
          ondismiss: () => {
            this._showCheckoutError(
              `Payment was cancelled for Order ${orderRes.orderNumber}. The order remains unpaid (PAYMENT_PENDING) and has not been released.`
            );
          }
        }
      };

      const rzp = new window.Razorpay(options);
      rzp.on("payment.failed", () => {
        this._showCheckoutError(
          `Payment failed for Order ${orderRes.orderNumber}. Please retry or select another method.`
        );
      });
      rzp.open();
    }

    _openStagingPaymentSimulator({ orderRes, customer }) {
      const boxId = "staging-rzp-simulator";
      document.getElementById(boxId)?.remove();

      const wrap = document.createElement("div");
      wrap.id = boxId;
      wrap.className = "fixed inset-0 modal-backdrop-dark z-[60] flex items-center justify-center p-4";
      wrap.innerHTML = `
        <div class="bg-[#0b0f19] text-white rounded-3xl max-w-md w-full p-6 border border-amber-500/40 shadow-2xl space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-800 pb-3">
            <div>
              <span class="bg-amber-500 text-slate-950 font-black px-2 py-0.5 rounded text-[10px]">DEMO SANDBOX ONLY</span>
              <h3 class="font-black text-base mt-1">Razorpay Test Gateway Simulator</h3>
            </div>
            <button id="sim-close-btn" class="text-slate-400 hover:text-white p-1">✕</button>
          </div>
          <div class="bg-slate-900/90 p-3 rounded-xl border border-slate-800 space-y-1">
            <p>Order: <b class="font-mono text-cyan-400">${escHtml(orderRes.orderNumber)}</b></p>
            <p>Gateway Order ID: <code class="text-slate-300">${escHtml(orderRes.gatewayOrderId)}</code></p>
            <p>Amount: <b class="text-white">${formatINR(orderRes.totalAmountInr)}</b> • Current Status: <b id="sim-curr-status" class="text-amber-300">${escHtml(orderRes.paymentStatus)}</b></p>
          </div>
          <div id="sim-feedback" class="hidden p-2.5 rounded-xl text-[11px] font-semibold"></div>
          <div class="grid grid-cols-1 gap-2">
            <button id="sim-pay-success" class="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-black py-2.5 rounded-xl">Simulate Test Payment Success (Captured)</button>
            <button id="sim-pay-dup" class="w-full bg-blue-600/80 hover:bg-blue-600 text-white font-bold py-2 rounded-xl">Simulate Duplicate Webhook (Idempotency Check)</button>
            <button id="sim-pay-fail" class="w-full bg-rose-600 hover:bg-rose-500 text-white font-bold py-2.5 rounded-xl">Simulate Payment Failed (Release Stock)</button>
            <button id="sim-pay-cancel" class="w-full bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold py-2.5 rounded-xl">Cancel / Keep PAYMENT_PENDING</button>
          </div>
        </div>`;
      document.body.appendChild(wrap);

      const showFb = (ok, txt) => {
        const fb = document.getElementById("sim-feedback");
        if (!fb) return;
        fb.textContent = txt;
        fb.className = ok
          ? "p-2.5 rounded-xl text-[11px] font-semibold bg-emerald-950/60 border border-emerald-500/40 text-emerald-200"
          : "p-2.5 rounded-xl text-[11px] font-semibold bg-rose-950/60 border border-rose-500/40 text-rose-200";
      };

      const finish = (status, verified) => {
        wrap.remove();
        document.getElementById("checkout-modal")?.classList.add("hidden");
        this._showOrderStatusModal({
          orderNumber: orderRes.orderNumber,
          customerName: customer.name,
          totalAmount: orderRes.totalAmountInr,
          paymentStatus: status,
          verified
        });
      };

      document.getElementById("sim-close-btn").onclick = () => wrap.remove();
      document.getElementById("sim-pay-success").onclick = () => {
        const res = window.TYPZO_STAGING_SANDBOX.simulateGatewayEvent({
          orderNumber: orderRes.orderNumber,
          accessToken: orderRes.accessToken,
          outcome: "captured"
        });
        document.getElementById("sim-curr-status").textContent = res.paymentStatus;
        cart.clear();
        this._clearCheckoutState();
        showFb(true, res.duplicate ? "Already captured (idempotent)." : "Captured! Stock committed & Demo Automations logged. Click Duplicate Webhook to test deduplication, or close.");
        setTimeout(() => {
          if (!document.getElementById(boxId)) return;
        }, 100);
        // Add button to view receipt after testing duplicate
        const btn = document.getElementById("sim-pay-success");
        btn.textContent = "Continue to Order Receipt →";
        btn.onclick = () => finish("PAID_VERIFIED", true);
      };
      document.getElementById("sim-pay-dup").onclick = () => {
        const res = window.TYPZO_STAGING_SANDBOX.simulateGatewayEvent({
          orderNumber: orderRes.orderNumber,
          accessToken: orderRes.accessToken,
          outcome: "duplicate_webhook"
        });
        showFb(true, res.duplicate ? "Duplicate webhook safely ignored by idempotency check!" : "Simulate Payment Success first, then test Duplicate Webhook.");
      };
      document.getElementById("sim-pay-fail").onclick = () => {
        window.TYPZO_STAGING_SANDBOX.simulateGatewayEvent({
          orderNumber: orderRes.orderNumber,
          accessToken: orderRes.accessToken,
          outcome: "failed"
        });
        this._clearCheckoutState();
        wrap.remove();
        this._showCheckoutError(`Simulated payment failure for ${orderRes.orderNumber}. Reserved stock was released.`);
      };
      document.getElementById("sim-pay-cancel").onclick = () => {
        window.TYPZO_STAGING_SANDBOX.simulateGatewayEvent({
          orderNumber: orderRes.orderNumber,
          accessToken: orderRes.accessToken,
          outcome: "cancelled"
        });
        wrap.remove();
        this._showCheckoutError(`Payment cancelled for ${orderRes.orderNumber}. Order stays PAYMENT_PENDING.`);
      };
    }

    bind() {
      // Search
      const searchInput = document.getElementById('search-input');
      const searchClear = document.getElementById('search-clear-btn');
      if (searchInput) {
        searchInput.oninput = (e) => {
          this.search = e.target.value.trim();
          if (searchClear) searchClear.classList.toggle('hidden', !this.search);
          this.renderProducts();
        };
      }
      if (searchClear) {
        searchClear.onclick = () => {
          searchInput.value = "";
          this.search = "";
          searchClear.classList.add('hidden');
          this.renderProducts();
        };
      }

      // Sort
      const sortSel = document.getElementById('sort-select');
      if (sortSel) {
        sortSel.onchange = (e) => {
          this.sortBy = e.target.value;
          this.renderProducts();
        };
      }

      // Price slider
      const priceRng = document.getElementById('price-range');
      const priceVal = document.getElementById('price-range-val');
      if (priceRng) {
        priceRng.oninput = (e) => {
          this.maxPrice = Number(e.target.value);
          if (priceVal) priceVal.textContent = formatINR(this.maxPrice);
          this.renderProducts();
        };
      }

      // Stock filter
      const stockChk = document.getElementById('filter-stock-only');
      if (stockChk) {
        stockChk.onchange = (e) => {
          this.inStockOnly = e.target.checked;
          this.renderProducts();
        };
      }

      // Reset filters
      const resetBtn = document.getElementById('reset-filters-btn');
      const emptyReset = document.getElementById('empty-reset-btn');
      const doReset = () => {
        this.category = "all";
        this.search = "";
        if (searchInput) searchInput.value = "";
        if (searchClear) searchClear.classList.add('hidden');
        this.maxPrice = 5000;
        if (priceRng) priceRng.value = 5000;
        if (priceVal) priceVal.textContent = "₹5,000";
        this.inStockOnly = false;
        if (stockChk) stockChk.checked = false;
        this.sortBy = "featured";
        if (sortSel) sortSel.value = "featured";
        this.renderPills();
        this.renderProducts();
      };
      if (resetBtn) resetBtn.onclick = doReset;
      if (emptyReset) emptyReset.onclick = doReset;

      // Cart Drawer
      const toggle = document.getElementById('cart-drawer-toggle');
      const close = document.getElementById('cart-drawer-close');
      const backdrop = document.getElementById('cart-drawer-backdrop');
      if (toggle) toggle.onclick = () => this.openDrawer();
      if (close) close.onclick = () => this.closeDrawer();
      if (backdrop) {
        backdrop.onclick = (e) => {
          if (e.target === backdrop) this.closeDrawer();
        };
      }

      // Apply coupon
      const applyBtn = document.getElementById('apply-coupon-btn');
      const couponIn = document.getElementById('coupon-input');
      const couponMsg = document.getElementById('coupon-message');
      if (applyBtn && couponIn) {
        applyBtn.onclick = () => {
          const summary = cart.getSummary();
          const res = db.validateCoupon(couponIn.value, summary.subtotal);
          if (res.valid) {
            cart.activeCoupon = { code: res.code, discount: res.discount };
            cart.save();
            couponMsg.textContent = res.message;
            couponMsg.className = "text-[11px] font-bold text-emerald-600 block";
          } else {
            couponMsg.textContent = res.message;
            couponMsg.className = "text-[11px] font-bold text-rose-500 block";
          }
          this.updateCart();
        };
      }

      // Checkout Button
      const checkoutBtn = document.getElementById('checkout-btn');
      if (checkoutBtn) {
        checkoutBtn.onclick = () => {
          if (cart.items.length === 0) return;
          this.closeDrawer();
          this.openCheckoutModal();
        };
      }

      // Checkout Close
      const checkoutClose = document.getElementById('checkout-modal-close');
      if (checkoutClose) {
        checkoutClose.onclick = () => {
          document.getElementById('checkout-modal').classList.add('hidden');
        };
      }

      // Payment Method Toggle (visual highlight + button label)
      const updatePayOptionStyles = () => {
        const selected = document.querySelector('input[name="paymethod"]:checked')?.value || 'upi_manual';
        document.querySelectorAll('.pay-method-opt').forEach(lbl => {
          const inp = lbl.querySelector('input[name="paymethod"]');
          const active = inp && inp.value === selected;
          lbl.className = active
            ? "pay-method-opt flex items-center gap-2.5 p-3 rounded-2xl border border-cyan-500 bg-cyan-950/30 cursor-pointer"
            : "pay-method-opt flex items-center gap-2.5 p-3 rounded-2xl border border-slate-800 bg-slate-900/60 hover:border-slate-700 cursor-pointer";
        });
        const lblBtn = document.getElementById('place-order-btn-label');
        if (lblBtn) {
          lblBtn.textContent = selected === 'cod'
            ? "Confirm COD Order"
            : (selected === 'razorpay' ? "Proceed to Online Payment" : "Create Order & Get UPI QR");
        }
      };

      document.querySelectorAll('input[name="paymethod"]').forEach(r => {
        r.onchange = updatePayOptionStyles;
      });

      // Copy UPI ID button
      const copyBtn = document.getElementById('copy-upi-btn');
      if (copyBtn) {
        copyBtn.onclick = () => {
          const upiId = document.getElementById('display-upi-id').textContent;
          navigator.clipboard.writeText(upiId).then(() => {
            copyBtn.textContent = "Copied!";
            setTimeout(() => copyBtn.textContent = "Copy", 2000);
          });
        };
      }

      // Step 1: Checkout Form Submit -> Creates DB Order FIRST (PAYMENT_PENDING / COD_PENDING)
      const checkoutForm = document.getElementById('checkout-form');
      if (checkoutForm) {
        checkoutForm.onsubmit = async (e) => {
          e.preventDefault();
          if (this.isSubmittingOrder) return;
          this._hideCheckoutError();

          const summary = cart.getSummary();
          if (!summary.items.length) {
            this._showCheckoutError("Your cart is empty.");
            return;
          }

          const name = document.getElementById('cust-name').value.trim();
          const phone = document.getElementById('cust-phone').value.trim().replace(/\s+/g, '');
          const email = document.getElementById('cust-email').value.trim();
          const address = document.getElementById('cust-address').value.trim();
          const city = document.getElementById('cust-city').value.trim();
          const state = document.getElementById('cust-state').value.trim();
          const pincode = document.getElementById('cust-pincode').value.trim();
          const payMethod = document.querySelector('input[name="paymethod"]:checked')?.value || 'upi_manual';

          if (name.length < 2) {
            this._showCheckoutError("Please enter your full name.");
            return;
          }
          if (!/^[6-9]\d{9}$/.test(phone)) {
            this._showCheckoutError("Please enter a valid 10-digit Indian mobile number.");
            return;
          }
          if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            this._showCheckoutError("Please enter a valid email address.");
            return;
          }
          if (address.length < 5 || city.length < 2 || state.length < 2) {
            this._showCheckoutError("Please enter your complete delivery address, city, and state.");
            return;
          }
          if (!/^\d{6}$/.test(pincode)) {
            this._showCheckoutError("Please enter a valid 6-digit Indian PIN code.");
            return;
          }

          const submitBtn = document.getElementById('place-order-submit-btn');
          const lblBtn = document.getElementById('place-order-btn-label');
          this.isSubmittingOrder = true;
          if (submitBtn) submitBtn.disabled = true;
          if (lblBtn) lblBtn.textContent = "Saving Order Securely…";

          try {
            const customer = { name, phone, email, address, city, state, pincode };
            const idempotencyKey = this._getIdempotencyKey();

            const orderRes = await db.createServerOrder({
              items: summary.items,
              customer,
              paymentMethod: payMethod,
              couponCode: cart.activeCoupon?.code || null,
              idempotencyKey
            });

            if (orderRes.accessToken) {
              this._saveOrderToken(orderRes.orderNumber, orderRes.accessToken);
            }

            const pendingRecord = {
              orderNumber: orderRes.orderNumber,
              accessToken: orderRes.accessToken || this._getOrderToken(orderRes.orderNumber),
              totalAmountInr: orderRes.totalAmountInr,
              customerName: name,
              paymentMethod: payMethod,
              paymentStatus: orderRes.paymentStatus
            };

            if (payMethod === 'cod') {
              cart.clear();
              this._clearCheckoutState();
              document.getElementById('checkout-modal').classList.add('hidden');
              this._showOrderStatusModal({
                orderNumber: orderRes.orderNumber,
                customerName: name,
                totalAmount: orderRes.totalAmountInr,
                paymentStatus: "COD_PENDING",
                verified: false
              });
            } else if (payMethod === 'razorpay') {
              sessionStorage.setItem("typzo_pending_order", JSON.stringify(pendingRecord));
              this._openRazorpayModal({ orderRes: { ...orderRes, accessToken: pendingRecord.accessToken }, customer });
            } else {
              // Direct UPI Pending Verification (Step 2 shows QR + UTR claim form)
              sessionStorage.setItem("typzo_pending_order", JSON.stringify(pendingRecord));
              this._showPendingUpiStep(pendingRecord);
            }
          } catch (err) {
            this._showCheckoutError(err.message || "Could not save your order. Please try again.");
          } finally {
            this.isSubmittingOrder = false;
            if (submitBtn) submitBtn.disabled = false;
            updatePayOptionStyles();
          }
        };
      }

      // Step 2: Submit Manual UPI UTR Claim (NEVER auto-approves payment)
      const utrForm = document.getElementById('utr-claim-form');
      if (utrForm) {
        let isSubmittingUtr = false;
        utrForm.onsubmit = async (e) => {
          e.preventDefault();
          if (isSubmittingUtr) return;

          const errEl = document.getElementById('utr-claim-error');
          const btnEl = document.getElementById('submit-utr-btn');
          const utrIn = document.getElementById('cust-utr-number');
          if (errEl) errEl.classList.add('hidden');

          const utr = (utrIn?.value || "").trim().replace(/\s+/g, '');
          if (!/^\d{12}$/.test(utr)) {
            if (errEl) {
              errEl.textContent = "Enter a valid 12-digit numeric UPI UTR / Reference number from your UPI app.";
              errEl.classList.remove('hidden');
            }
            if (utrIn) utrIn.focus();
            return;
          }

          let pending = null;
          try {
            pending = JSON.parse(sessionStorage.getItem("typzo_pending_order") || "null");
          } catch (ex) {}

          if (!pending || !pending.orderNumber || !pending.accessToken) {
            if (errEl) {
              errEl.textContent = "Pending order session missing. Please place the order again or track your order.";
              errEl.classList.remove('hidden');
            }
            return;
          }

          isSubmittingUtr = true;
          if (btnEl) { btnEl.disabled = true; btnEl.textContent = "Recording Payment Claim…"; }

          try {
            await db.submitManualUtrClaim({
              orderNumber: pending.orderNumber,
              accessToken: pending.accessToken,
              utrNumber: utr
            });
            cart.clear();
            this._clearCheckoutState();
            if (utrIn) utrIn.value = "";
            document.getElementById('checkout-modal').classList.add('hidden');
            this._showOrderStatusModal({
              orderNumber: pending.orderNumber,
              customerName: pending.customerName,
              totalAmount: pending.totalAmountInr,
              paymentStatus: "AWAITING_MANUAL_VERIFICATION",
              verified: false
            });
          } catch (err) {
            if (errEl) {
              errEl.textContent = err.message || "Could not record UTR claim.";
              errEl.classList.remove('hidden');
            }
          } finally {
            isSubmittingUtr = false;
            if (btnEl) { btnEl.disabled = false; btnEl.textContent = "Submit UTR for Verification"; }
          }
        };
      }

      // Pay later / close pending UPI step (order stays safely saved as PAYMENT_PENDING)
      const cancelUpiBtn = document.getElementById('cancel-pending-upi-btn');
      if (cancelUpiBtn) {
        cancelUpiBtn.onclick = () => {
          let pending = null;
          try { pending = JSON.parse(sessionStorage.getItem("typzo_pending_order") || "null"); } catch (e) {}
          sessionStorage.removeItem("typzo_pending_order");
          document.getElementById('checkout-modal').classList.add('hidden');
          if (pending && pending.orderNumber) {
            cart.clear();
            this._clearCheckoutState();
            this._showOrderStatusModal({
              orderNumber: pending.orderNumber,
              customerName: pending.customerName,
              totalAmount: pending.totalAmountInr,
              paymentStatus: "PAYMENT_PENDING",
              verified: false
            });
          }
        };
      }

      // Success / Status modal buttons
      const succCont = document.getElementById('success-continue-btn');
      if (succCont) {
        succCont.onclick = () => document.getElementById('success-modal').classList.add('hidden');
      }
      const succTrack = document.getElementById('success-track-btn');
      if (succTrack) {
        succTrack.onclick = () => {
          const oid = document.getElementById('success-order-id').textContent;
          document.getElementById('success-modal').classList.add('hidden');
          this.openTracking(oid);
        };
      }

      // Tracking Modal
      const trackNav = document.getElementById('track-order-nav-btn');
      const trackHero = document.getElementById('hero-track-btn');
      const trackClose = document.getElementById('tracking-modal-close');
      const trackSearch = document.getElementById('track-search-btn');
      if (trackNav) trackNav.onclick = () => this.openTracking();
      if (trackHero) trackHero.onclick = () => this.openTracking();
      if (trackClose) trackClose.onclick = () => document.getElementById('tracking-modal').classList.add('hidden');
      if (trackSearch) {
        trackSearch.onclick = () => {
          const id = document.getElementById('track-input-id').value.trim();
          const ph = document.getElementById('track-input-phone')?.value.trim() || "";
          this.doTrack(id, ph);
        };
      }

      // Listen for cart changes
      window.addEventListener('cart-changed', () => {
        this.updateCart();
      });
    }

    openCheckoutModal() {
      const cfg = getOwnerConfig();
      const modal = document.getElementById('checkout-modal');
      const form = document.getElementById('checkout-form');
      const upiBox = document.getElementById('upi-payment-details-box');
      this._hideCheckoutError();

      // Resume pending UPI order if user refreshed before finishing UTR claim
      try {
        const pending = JSON.parse(sessionStorage.getItem("typzo_pending_order") || "null");
        if (pending && pending.orderNumber && pending.paymentMethod === "upi_manual") {
          this._showPendingUpiStep(pending);
          return;
        }
      } catch (e) {}

      if (form) form.classList.remove('hidden');
      if (upiBox) upiBox.classList.add('hidden');

      // Configure online gateway & manual UPI options from server config
      // Priority 2.3: Disable direct manual UPI once online payment gateway is active
      const rzpOpt = document.getElementById('opt-razorpay');
      const rzpInput = rzpOpt?.querySelector('input[type="radio"]');
      const rzpSub = document.getElementById('razorpay-opt-sub');
      const upiOpt = document.getElementById('opt-upi-manual');
      const upiInput = upiOpt?.querySelector('input[type="radio"]');
      const codOpt = document.getElementById('opt-cod');
      const codInput = codOpt?.querySelector('input[type="radio"]');

      const gatewayActive = Boolean(cfg.razorpayEnabled && cfg.razorpayKeyId);

      if (rzpInput && rzpSub) {
        rzpInput.disabled = !gatewayActive;
        if (rzpOpt) rzpOpt.classList.toggle('opacity-50', !gatewayActive);
        rzpSub.textContent = gatewayActive ? "Instant Gateway Verify" : "Gateway setup pending";
      }

      if (upiOpt && upiInput) {
        const manualAllowed = !gatewayActive && cfg.upiManualEnabled !== false;
        upiInput.disabled = !manualAllowed;
        upiOpt.classList.toggle('hidden', gatewayActive);
        upiOpt.classList.toggle('opacity-50', !manualAllowed);
      }

      if (codOpt && codInput) {
        const codAllowed = cfg.codEnabled !== false;
        codInput.disabled = !codAllowed;
        codOpt.classList.toggle('opacity-50', !codAllowed);
      }

      if (gatewayActive && rzpInput) {
        rzpInput.checked = true;
        rzpInput.dispatchEvent(new Event('change'));
      } else if (!gatewayActive && upiInput && !upiInput.disabled) {
        upiInput.checked = true;
        upiInput.dispatchEvent(new Event('change'));
      } else if (codInput && !codInput.disabled) {
        codInput.checked = true;
        codInput.dispatchEvent(new Event('change'));
      }

      const submitBtn = document.getElementById('place-order-submit-btn');
      const submitLbl = document.getElementById('place-order-btn-label');
      const noMethodsActive = !gatewayActive && cfg.upiManualEnabled === false && cfg.codEnabled === false;
      if (submitBtn && submitLbl) {
        submitBtn.disabled = noMethodsActive;
        submitBtn.classList.toggle('opacity-50', noMethodsActive);
        submitBtn.classList.toggle('cursor-not-allowed', noMethodsActive);
        if (noMethodsActive) {
          submitLbl.textContent = "Catalog Launch Preview — Checkout Disabled";
          this._showCheckoutError("Public catalog mode is active. Payment collection and checkout are disabled until retailer onboarding and payment gateway setup are complete.");
        }
      }

      if (modal) modal.classList.remove('hidden');
      if (window.lucide) window.lucide.createIcons();
    }

    renderPills() {
      const container = document.getElementById('category-pills');
      if (!container) return;
      container.innerHTML = CATEGORIES.map(cat => {
        const isActive = this.category === cat.id;
        return `
          <button 
            data-cat="${cat.id}"
            class="pill-btn flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold transition-all ${
              isActive 
                ? 'bg-gradient-to-r from-blue-600 to-cyan-500 text-white shadow-[0_0_15px_rgba(6,182,212,0.4)]' 
                : 'bg-slate-900/80 hover:bg-slate-800 text-slate-300 border border-slate-800 hover:border-slate-700'
            }"
          >
            <span>${cat.name}</span>
          </button>
        `;
      }).join('');

      container.querySelectorAll('.pill-btn').forEach(b => {
        b.onclick = () => {
          this.category = b.dataset.cat;
          this.renderPills();
          this.renderProducts();
        };
      });

      const title = document.getElementById('current-category-title');
      const cur = CATEGORIES.find(c => c.id === this.category);
      if (title) title.textContent = cur ? cur.name : "All Products";
    }

    renderProducts() {
      const grid = document.getElementById('products-grid');
      const empty = document.getElementById('empty-state');
      const countLbl = document.getElementById('products-count-label');
      if (!grid) return;

      if (db.isLoadingCatalog && !db.loadedFromDb) {
        if (countLbl) countLbl.textContent = "Loading live catalogue from database…";
        if (empty) empty.classList.add('hidden');
        grid.innerHTML = `<div class="col-span-full dark-card rounded-2xl p-10 text-center text-xs text-slate-400">Connecting to Typzo live inventory…</div>`;
        return;
      }

      if (db.dbError) {
        if (countLbl) countLbl.textContent = "Database connection error";
        if (empty) empty.classList.add('hidden');
        grid.innerHTML = `
          <div class="col-span-full dark-card rounded-2xl p-10 text-center space-y-2 border border-rose-500/30">
            <h3 class="text-base font-bold text-rose-300">Unable to Load Live Catalogue</h3>
            <p class="text-xs text-slate-300 max-w-md mx-auto">${escHtml(db.dbError)}</p>
          </div>`;
        return;
      }

      const prods = db.getProducts({
        category: this.category,
        search: this.search,
        maxPrice: this.maxPrice,
        inStockOnly: this.inStockOnly,
        sortBy: this.sortBy
      });

      if (countLbl) countLbl.textContent = `Showing ${prods.length} computer accessories`;

      if (prods.length === 0) {
        grid.innerHTML = "";
        if (empty) empty.classList.remove('hidden');
        return;
      }

      if (empty) empty.classList.add('hidden');

      grid.innerHTML = prods.map(p => {
        const disc = p.originalPrice ? Math.round(((p.originalPrice - p.price) / p.originalPrice) * 100) : 0;
        const inW = cart.isInWishlist(p.id);
        const canBuy = p.isPurchasable !== false && Number(p.stock) > 0;

        return `
          <div class="dark-card rounded-2xl overflow-hidden flex flex-col justify-between group">
            <div>
              <div class="relative aspect-square overflow-hidden bg-slate-950 cursor-pointer qv-trig" data-id="${escHtml(p.id)}">
                <img src="${safeImageUrl(p.image)}" alt="${escHtml(p.title)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300">
                <div class="absolute top-2.5 left-2.5 flex flex-col gap-1">
                  ${p.badge ? `<span class="bg-gradient-to-r from-amber-400 to-orange-500 text-slate-950 text-[10px] font-black px-2 py-0.5 rounded shadow">${escHtml(p.badge)}</span>` : ''}
                  ${disc > 0 ? `<span class="bg-gradient-to-r from-emerald-500 to-teal-500 text-white text-[10px] font-black px-2 py-0.5 rounded shadow">${disc}% OFF</span>` : ''}
                </div>
                <button class="wl-btn absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-slate-900/80 hover:bg-slate-900 text-slate-300 hover:text-rose-400 shadow border border-white/10 flex items-center justify-center transition-colors" data-id="${escHtml(p.id)}">
                  <i data-lucide="heart" class="w-4 h-4 ${inW ? 'text-rose-500 fill-rose-500' : ''}"></i>
                </button>
              </div>

              <div class="p-4 space-y-1.5">
                <span class="text-[10px] font-bold text-cyan-400 uppercase tracking-widest">${escHtml(p.brand)}</span>
                <h3 class="font-bold text-xs text-white line-clamp-2 hover:text-cyan-300 cursor-pointer qv-trig transition-colors" data-id="${escHtml(p.id)}">
                  ${escHtml(p.title)}
                </h3>
                <div class="flex items-center gap-1.5 pt-0.5">
                  <span class="inline-flex items-center bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 text-[10px] font-black px-1.5 py-0.5 rounded">
                    ${Number(p.rating).toFixed(1)} ★
                  </span>
                  <span class="text-[11px] text-slate-400">(${Number(p.reviewsCount) || 0})</span>
                </div>
                <div class="flex items-baseline gap-2 pt-1">
                  <span class="text-base font-black text-white">${formatINR(p.price)}</span>
                  ${p.originalPrice ? `<span class="text-xs text-slate-500 line-through">${formatINR(p.originalPrice)}</span>` : ''}
                </div>
              </div>
            </div>

            <div class="p-4 pt-0 grid grid-cols-2 gap-2">
              <button ${canBuy ? '' : 'disabled'} class="btn-add ${canBuy ? 'bg-cyan-950/40 hover:bg-cyan-900/50 text-cyan-300 border-cyan-500/30' : 'bg-slate-900 text-slate-500 border-slate-800 cursor-not-allowed'} border text-xs font-bold py-2 rounded-xl flex items-center justify-center gap-1 transition-all" data-id="${escHtml(p.id)}">
                <i data-lucide="plus" class="w-3.5 h-3.5"></i>
                <span>${canBuy ? 'Add' : 'Unavailable'}</span>
              </button>
              <button ${canBuy ? '' : 'disabled'} class="btn-buy ${canBuy ? 'bg-gradient-to-r from-blue-600 to-cyan-500 hover:from-blue-500 hover:to-cyan-400 text-white shadow-[0_0_15px_rgba(6,182,212,0.3)]' : 'bg-slate-800 text-slate-500 cursor-not-allowed'} text-xs font-black py-2 rounded-xl flex items-center justify-center gap-1 transition-all" data-id="${escHtml(p.id)}">
                <i data-lucide="zap" class="w-3.5 h-3.5"></i>
                <span>Buy Now</span>
              </button>
            </div>
          </div>
        `;
      }).join('');

      if (window.lucide) window.lucide.createIcons();

      // Card Events
      grid.querySelectorAll('.qv-trig').forEach(el => {
        el.onclick = () => {
          const p = prods.find(x => x.id === el.dataset.id);
          if (p) this.openQuickView(p);
        };
      });

      grid.querySelectorAll('.btn-add').forEach(b => {
        b.onclick = (e) => {
          e.stopPropagation();
          const p = prods.find(x => x.id === b.dataset.id);
          if (p) {
            cart.addItem(p, 1);
            this.openDrawer();
          }
        };
      });

      grid.querySelectorAll('.btn-buy').forEach(b => {
        b.onclick = (e) => {
          e.stopPropagation();
          const p = prods.find(x => x.id === b.dataset.id);
          if (p) {
            cart.addItem(p, 1);
            this.openCheckoutModal();
          }
        };
      });

      grid.querySelectorAll('.wl-btn').forEach(b => {
        b.onclick = (e) => {
          e.stopPropagation();
          const p = prods.find(x => x.id === b.dataset.id);
          if (p) {
            cart.toggleWishlist(p);
            this.renderProducts();
          }
        };
      });
    }

    openQuickView(p) {
      const modal = document.getElementById('quickview-modal');
      const content = document.getElementById('quickview-content');
      if (!modal || !content) return;

      const specs = p.specs ? Object.entries(p.specs).map(([k, v]) => `
        <div class="flex justify-between py-1.5 border-b border-slate-800/80 text-xs">
          <span class="text-slate-400 font-medium">${escHtml(k)}</span>
          <span class="text-white font-bold">${escHtml(v)}</span>
        </div>
      `).join('') : '';

      content.innerHTML = `
        <div class="p-6 grid md:grid-cols-2 gap-8 relative text-white">
          <button id="qv-close" class="absolute top-4 right-4 p-1.5 text-slate-400 hover:text-white rounded-lg">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
          <div>
            <div class="aspect-square rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 p-2 shadow-2xl">
              <img src="${safeImageUrl(p.image)}" alt="${escHtml(p.title)}" class="w-full h-full object-cover rounded-xl">
            </div>
          </div>
          <div class="space-y-4">
            <div>
              <span class="text-xs font-bold text-cyan-400 uppercase tracking-widest">${escHtml(p.brand)}</span>
              <h2 class="text-lg font-black text-white mt-1">${escHtml(p.title)}</h2>
              <div class="flex items-center gap-2 mt-2">
                <span class="bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 text-xs font-bold px-2 py-0.5 rounded">${Number(p.rating).toFixed(1)} ★</span>
                <span class="text-xs text-slate-400">${Number(p.reviewsCount) || 0} Ratings</span>
              </div>
            </div>
            <div class="flex items-baseline gap-3 border-y border-slate-800 py-3">
              <span class="text-2xl font-black text-white">${formatINR(p.price)}</span>
              ${p.originalPrice ? `<span class="text-sm text-slate-500 line-through">${formatINR(p.originalPrice)}</span>` : ''}
              <span class="text-xs font-black text-cyan-400">Tax Included</span>
            </div>
            <p class="text-xs text-slate-300 leading-relaxed">${escHtml(p.description)}</p>
            <div class="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800/80">${specs}</div>
            
            <div class="space-y-1">
              <label class="text-[11px] font-bold text-slate-300">Check Delivery Pincode</label>
              <div class="flex gap-2">
                <input id="pin-in" type="text" maxlength="6" placeholder="Enter PIN code" class="px-3 py-1.5 text-xs bg-slate-950 border border-slate-700 rounded-xl text-white outline-none focus:border-cyan-400">
                <button id="pin-btn" class="bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black px-4 py-1.5 rounded-xl">Check</button>
              </div>
              <p id="pin-res" class="text-[11px] font-semibold text-slate-300"></p>
            </div>

            <div class="flex gap-3 pt-2">
              <button id="qv-add" class="flex-1 bg-gradient-to-r from-blue-600 to-cyan-500 hover:from-blue-500 hover:to-cyan-400 text-white font-bold text-xs py-3 rounded-xl shadow-[0_0_20px_rgba(6,182,212,0.3)]">Add to Cart</button>
              <button id="qv-buy" class="flex-1 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs py-3 rounded-xl border border-slate-700">Buy Now</button>
            </div>
          </div>
        </div>
      `;

      modal.classList.remove('hidden');
      if (window.lucide) window.lucide.createIcons();

      document.getElementById('qv-close').onclick = () => modal.classList.add('hidden');
      document.getElementById('qv-add').onclick = () => {
        cart.addItem(p, 1);
        modal.classList.add('hidden');
        this.openDrawer();
      };
      document.getElementById('qv-buy').onclick = () => {
        cart.addItem(p, 1);
        modal.classList.add('hidden');
        this.openCheckoutModal();
      };
      document.getElementById('pin-btn').onclick = () => {
        const val = document.getElementById('pin-in').value.trim();
        const r = document.getElementById('pin-res');
        if (/^\d{6}$/.test(val)) {
          r.innerHTML = `<span class="text-emerald-600">✓ Express Delivery Available</span> • Expected in 2 to 4 business days.`;
        } else {
          r.innerHTML = `<span class="text-rose-500">Invalid PIN Code</span> • Enter 6 digits.`;
        }
      };
    }

    openDrawer() {
      const b = document.getElementById('cart-drawer-backdrop');
      const p = document.getElementById('cart-drawer-panel');
      if (b && p) {
        b.classList.remove('hidden');
        setTimeout(() => p.classList.remove('translate-x-full'), 10);
      }
    }

    closeDrawer() {
      const b = document.getElementById('cart-drawer-backdrop');
      const p = document.getElementById('cart-drawer-panel');
      if (b && p) {
        p.classList.add('translate-x-full');
        setTimeout(() => b.classList.add('hidden'), 300);
      }
    }

    updateCart() {
      const s = cart.getSummary();
      const badge = document.getElementById('cart-badge');
      const pill = document.getElementById('cart-total-pill');
      const drawerCount = document.getElementById('cart-drawer-count');
      const freeBar = document.getElementById('free-delivery-bar');
      const itemsList = document.getElementById('cart-drawer-items');
      const billSub = document.getElementById('bill-subtotal');
      const billDel = document.getElementById('bill-delivery');
      const billTot = document.getElementById('bill-total');
      const chkTot = document.getElementById('checkout-total-val');
      const discRow = document.getElementById('bill-discount-row');
      const billDisc = document.getElementById('bill-discount');

      if (badge) badge.textContent = s.count;
      if (pill) pill.textContent = formatINR(s.total);
      if (drawerCount) drawerCount.textContent = s.count;
      if (billSub) billSub.textContent = formatINR(s.subtotal);
      if (billDel) billDel.textContent = s.deliveryFee === 0 ? "FREE" : formatINR(s.deliveryFee);
      if (billTot) billTot.textContent = formatINR(s.total);
      if (chkTot) chkTot.textContent = formatINR(s.total);

      if (discRow && billDisc) {
        if (s.couponDiscount > 0) {
          discRow.classList.remove('hidden');
          billDisc.textContent = `-${formatINR(s.couponDiscount)}`;
        } else {
          discRow.classList.add('hidden');
        }
      }

      if (freeBar) {
        if (s.isFreeDelivery) {
          freeBar.innerHTML = `<span class="text-emerald-700 font-bold">✓ Free Express Shipping Unlocked!</span>`;
        } else if (s.count > 0) {
          freeBar.innerHTML = `<span class="text-slate-700 font-semibold">Add <b>${formatINR(s.freeDeliveryRemaining)}</b> more for Free Shipping</span>`;
        } else {
          freeBar.innerHTML = `<span class="text-slate-500">Free delivery on orders above ₹999</span>`;
        }
      }

      if (itemsList) {
        if (s.items.length === 0) {
          itemsList.innerHTML = `<div class="p-8 text-center text-slate-400 text-xs">Your cart is empty.</div>`;
        } else {
          itemsList.innerHTML = s.items.map(it => `
            <div class="flex items-center gap-3 p-3 bg-white border border-slate-200 rounded-xl">
              <img src="${safeImageUrl(it.image)}" alt="${escHtml(it.title)}" class="w-14 h-14 object-cover rounded-lg bg-slate-100 flex-shrink-0">
              <div class="flex-1 min-w-0">
                <h4 class="text-xs font-bold text-slate-900 truncate">${escHtml(it.title)}</h4>
                <p class="text-xs font-black text-slate-900">${formatINR(it.price)}</p>
                <div class="flex items-center gap-2 mt-1">
                  <div class="flex items-center border border-slate-200 rounded overflow-hidden">
                    <button class="cart-dec px-2 py-0.5 text-xs font-bold hover:bg-slate-100" data-id="${escHtml(it.id)}">−</button>
                    <span class="px-2 text-xs font-bold">${Number(it.quantity) || 1}</span>
                    <button class="cart-inc px-2 py-0.5 text-xs font-bold hover:bg-slate-100" data-id="${escHtml(it.id)}">+</button>
                  </div>
                  <button class="cart-del text-slate-400 hover:text-rose-500 p-1" data-id="${escHtml(it.id)}">
                    <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                  </button>
                </div>
              </div>
            </div>
          `).join('');

          itemsList.querySelectorAll('.cart-dec').forEach(b => {
            b.onclick = () => {
              const it = s.items.find(x => x.id === b.dataset.id);
              if (it) cart.updateQuantity(it.id, it.quantity - 1);
            };
          });
          itemsList.querySelectorAll('.cart-inc').forEach(b => {
            b.onclick = () => {
              const it = s.items.find(x => x.id === b.dataset.id);
              if (it) cart.updateQuantity(it.id, it.quantity + 1);
            };
          });
          itemsList.querySelectorAll('.cart-del').forEach(b => {
            b.onclick = () => cart.removeItem(b.dataset.id);
          });
        }
      }

      if (window.lucide) window.lucide.createIcons();
    }

    openTracking(prefill = "") {
      const modal = document.getElementById('tracking-modal');
      const inEl = document.getElementById('track-input-id');
      if (inEl && prefill) inEl.value = prefill;
      if (prefill) this.doTrack(prefill);
      if (modal) modal.classList.remove('hidden');
    }

    async doTrack(orderId, phone = "") {
      const box = document.getElementById('tracking-result-box');
      if (!box) return;
      const cleanId = String(orderId || "").trim().toUpperCase();
      if (!cleanId) {
        box.innerHTML = `<p class="text-xs text-rose-400 font-bold">Please enter an Order ID.</p>`;
        return;
      }

      const token = this._getOrderToken(cleanId);
      const cleanPhone = String(phone || document.getElementById('track-input-phone')?.value || "").trim().replace(/\s+/g, '');
      if (!token && !/^[6-9]\d{9}$/.test(cleanPhone)) {
        box.innerHTML = `<p class="text-xs text-amber-300 font-semibold">Enter the 10-digit mobile number used during checkout to view order status.</p>`;
        return;
      }

      box.innerHTML = `<p class="text-xs text-slate-400">Checking order status…</p>`;

      let order = null;
      try {
        order = await db.trackOrder(cleanId, token, cleanPhone);
      } catch (err) {
        box.innerHTML = `<p class="text-xs text-rose-400 font-bold">${escHtml(err.message)}</p>`;
        return;
      }

      if (!order) {
        box.innerHTML = `
          <div class="p-4 bg-rose-950/50 border border-rose-500/30 rounded-xl text-xs text-rose-200">
            <p class="font-bold">Order Not Found (${escHtml(cleanId)})</p>
            <p class="text-rose-300/80 mt-1">Verify your Order ID and 10-digit mobile number.</p>
          </div>
        `;
        return;
      }

      const stages = [
        { key: "payment_pending", label: "Order Created", desc: "Awaiting payment" },
        { key: "awaiting_manual_verification", label: "Payment Claim Submitted", desc: "Awaiting merchant bank verification" },
        { key: "paid_verified", label: "Payment Verified", desc: "Payment independently confirmed" },
        { key: "awaiting_retailer_confirmation", label: "Retailer Confirmation", desc: "Assigned for fulfilment" },
        { key: "processing", label: "Packed & Sealed", desc: "Prepared by fulfilment partner" },
        { key: "shipped", label: "Shipped", desc: "Dispatched with courier" },
        { key: "delivered", label: "Delivered", desc: "Delivered to customer" }
      ];

      const isTerminalAlert = ["payment_failed", "cancelled", "refunded"].includes(order.orderStatus);
      const currentIdx = stages.findIndex(s => s.key === order.orderStatus);
      const activeIdx = currentIdx === -1 ? 0 : currentIdx;

      box.innerHTML = `
        <div class="bg-slate-900/90 p-4 rounded-2xl border border-slate-800 space-y-3 text-slate-100">
          <div class="flex justify-between items-center text-xs">
            <span class="font-bold text-white font-mono">${escHtml(order.orderNumber)}</span>
            <span class="bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-bold px-2 py-0.5 rounded text-[10px] uppercase">${escHtml(order.orderStatus)}</span>
          </div>

          <div class="bg-slate-950/80 p-3 rounded-xl border border-slate-800 text-xs space-y-1">
            <div class="flex justify-between">
              <span class="text-slate-400">Payment Mode: <b class="text-white">${escHtml(order.paymentMethod)}</b></span>
              <span class="${order.paymentStatus === 'PAID_VERIFIED' ? 'text-emerald-400' : 'text-amber-300'} font-bold">${escHtml(order.paymentStatus)}</span>
            </div>
            <div class="flex justify-between text-[11px] text-slate-400">
              <span>Order Total: <b class="text-white">${formatINR(order.totalAmountInr)}</b></span>
              <span>City: ${escHtml(order.city)}, ${escHtml(order.state)}</span>
            </div>
            ${order.submittedUtrMasked ? `
              <div class="text-[11px] text-slate-400">
                <span>Submitted UTR: <b class="font-mono text-slate-200">${escHtml(order.submittedUtrMasked)}</b></span>
              </div>
            ` : ''}
          </div>

          ${order.courierPartner ? `
            <div class="bg-slate-950/80 p-2.5 rounded-xl border border-slate-800 text-xs flex justify-between">
              <span class="text-slate-300">Courier: <b class="text-white">${escHtml(order.courierPartner)}</b></span>
              <span class="text-slate-300">AWB: <b class="font-mono text-cyan-400">${escHtml(order.trackingNumber || 'Pending')}</b></span>
            </div>
          ` : ''}

          ${isTerminalAlert ? `
            <div class="p-3 bg-rose-950/50 border border-rose-500/30 rounded-xl text-xs text-rose-200 font-semibold">
              Current order status: <span class="uppercase">${escHtml(order.orderStatus)}</span>
            </div>
          ` : `
            <div class="space-y-2.5 pt-2">
              ${stages.map((st, i) => `
                <div class="flex items-start gap-2.5">
                  <div class="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${i <= activeIdx ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-500'}">
                    ${i <= activeIdx ? '✓' : i + 1}
                  </div>
                  <div>
                    <p class="text-xs font-bold ${i === activeIdx ? 'text-cyan-400' : 'text-slate-200'}">${st.label}</p>
                    <p class="text-[10px] text-slate-400">${st.desc}</p>
                  </div>
                </div>
              `).join('')}
            </div>
          `}
        </div>
      `;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    window.typzoStore = new App();
    if (window.lucide) window.lucide.createIcons();
  });

})();
