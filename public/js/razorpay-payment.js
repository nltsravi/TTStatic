/**
 * ==============================================================================
 * TIRWIN TALENT - MODULAR RAZORPAY PAYMENT LINK & MODAL CLIENT
 * ==============================================================================
 * 
 * Handles full UI lifecycle:
 * 1. FORM STATE         : User info validation (10-digit Indian mobile, email, name)
 * 2. LOADING STATE      : Disables submit, triggers backend doPost with spinner
 * 3. PAYMENT MODAL STATE: Loads secure Razorpay Payment Link (prefilled with email,
 *                         phone, and amount) inside a modal window, polls every 4s
 * 4. SUCCESS STATE      : Automatically closes modal on PAID, refreshes form to
 *                         verified success page
 * 5. EXPIRED/ERROR      : Handles timeout/rejection, offers "Generate New Payment Link"
 * 
 * BACKEND ZERO-SECRET CONTRACT:
 * - Sends Content-Type: text/plain;charset=utf-8 to bypass CORS OPTIONS preflight.
 * - All Razorpay API communication & Sheet writes are secured inside Google Apps Script.
 * ==============================================================================
 */

// ─── CONFIGURATION ─────────────────────────────────────────────────────────────
// Replace with your active Google Apps Script Web App Deployment URL
const GAS_WEB_APP_URL = "https://script.google.com/macros/s/AKfycby6jCb70XkuyzSQ-ZyWREiT35HBt59ROpN6JyuuZbecPPhChxlwZ0h3Vp9tBA6kdM9s/exec";

class TirwinPaymentFlow {
  /**
   * @param {Object} options
   * @param {string|HTMLElement} options.container - Container element or selector
   * @param {string} [options.gasUrl] - Custom Google Apps Script Web App URL
   * @param {number} [options.fixedAmountINR=1] - Fixed amount display (₹1 for test payment verification)
   * @param {string} [options.productName] - Default product / program title
   * @param {function} [options.onSuccess] - Callback when payment succeeds
   */
  constructor(options = {}) {
    this.container = typeof options.container === "string"
      ? document.querySelector(options.container)
      : options.container;

    this.gasUrl = options.gasUrl || GAS_WEB_APP_URL;
    this.fixedAmountINR = options.fixedAmountINR || 1;
    this.productName = options.productName || "Tirwin Talent Logistics Training";
    this.onSuccess = options.onSuccess || null;

    // State Tracking
    this.state = "FORM"; // 'FORM' | 'LOADING' | 'PAYMENT_MODAL' | 'SUCCESS' | 'EXPIRED' | 'ERROR'
    this.pollInterval = null;
    this.timerInterval = null;
    this.isPollInFlight = false;
    this.currentPaymentData = null;
    this.remainingSeconds = 20 * 60; // 20 mins
    this.isManualChecking = false;
    this.mountedAt = Date.now(); // Anti-bot velocity tracking
    this.modalEl = null;

    // Stored Form Data for Retry Preservation
    this.formData = {
      firstName: "",
      lastName: "",
      email: "",
      mobile: "",
      employment: "Corporate",
      jobTitle: "",
      program: this.productName,
      webinarDate: "TBD"
    };

    if (this.container) {
      this.render();
    }
  }

  /**
   * Main render dispatcher
   */
  render() {
    if (!this.container) return;

    this.container.classList.add("rzp-payment-container");

    switch (this.state) {
      case "FORM":
        this.closeModalElement();
        this.renderFormState();
        break;
      case "LOADING":
        this.closeModalElement();
        this.renderLoadingState();
        break;
      case "PAYMENT_MODAL":
        this.renderFormState("", true);
        this.openPaymentModal();
        break;
      case "SUCCESS":
        this.closeModalElement();
        this.renderSuccessState();
        break;
      case "EXPIRED":
      case "ERROR":
        this.closeModalElement();
        this.renderErrorOrExpiredState();
        break;
      default:
        this.closeModalElement();
        this.renderFormState();
    }
  }

  /**
   * 1. FORM STATE
   */
  renderFormState(errorMessage = "", isModalActive = false) {
    if (!isModalActive) {
      this.clearTimers();
    }
    this.container.innerHTML = `
      <div class="rzp-card">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
          <span class="rzp-badge">Secure Payment Link</span>
          <span style="font-size: 0.8125rem; font-weight: 700; color: var(--tt-navy);">Fixed Fee: ₹${this.fixedAmountINR}</span>
        </div>

        <h2 class="rzp-title">Enrollment & Instant Payment</h2>
        <p class="rzp-subtitle">Fill out your registration details and click Pay Now to complete your payment in a secure Razorpay modal window.</p>

        ${errorMessage ? `<div style="background:#FEE2E2; color:#B91C1C; padding:0.75rem 1rem; border-radius:0.5rem; font-size:0.8125rem; margin-bottom:1rem; border:1px solid #FCA5A5;">${errorMessage}</div>` : ""}

        <form id="rzp-native-form" novalidate>
          <!-- Anti-Bot Invisible Honeypot Trap -->
          <div style="position:absolute; left:-9999px; top:-9999px; width:1px; height:1px; opacity:0; pointer-events:none;" aria-hidden="true">
            <input type="text" name="_tt_bot_trap" tabindex="-1" autocomplete="off" />
          </div>

          <div style="display:grid; grid-template-columns: 1fr 1fr; gap:0.75rem;">
            <div class="rzp-form-group">
              <label class="rzp-label">First Name <span class="required">*</span></label>
              <input type="text" name="firstName" class="rzp-input" required value="${this.escapeHtml(this.formData.firstName)}" placeholder="e.g. Rahul" />
              <div class="rzp-error-text" id="err-firstName" style="display:none;"></div>
            </div>

            <div class="rzp-form-group">
              <label class="rzp-label">Last Name <span class="required">*</span></label>
              <input type="text" name="lastName" class="rzp-input" required value="${this.escapeHtml(this.formData.lastName)}" placeholder="e.g. Sharma" />
              <div class="rzp-error-text" id="err-lastName" style="display:none;"></div>
            </div>
          </div>

          <div class="rzp-form-group">
            <label class="rzp-label">Email Address <span class="required">*</span></label>
            <input type="email" name="email" class="rzp-input" required value="${this.escapeHtml(this.formData.email)}" placeholder="rahul@example.com" />
            <div class="rzp-error-text" id="err-email" style="display:none;"></div>
          </div>

          <div class="rzp-form-group">
            <label class="rzp-label">Mobile Number (10-Digit Indian) <span class="required">*</span></label>
            <div style="display:flex; align-items:center;">
              <span style="background:#F3F4F6; border:1px solid #D1D5DB; border-right:none; padding:0.625rem 0.75rem; border-radius:0.5rem 0 0 0.5rem; font-size:0.875rem; color:#4B5563; font-weight:600;">+91</span>
              <input type="tel" name="mobile" class="rzp-input" style="border-radius:0 0.5rem 0.5rem 0;" required maxlength="10" value="${this.escapeHtml(this.formData.mobile)}" placeholder="9876543210" />
            </div>
            <div class="rzp-error-text" id="err-mobile" style="display:none;"></div>
          </div>

          <div style="display:grid; grid-template-columns: 1fr 1fr; gap:0.75rem;">
            <div class="rzp-form-group">
              <label class="rzp-label">Employment Type</label>
              <select name="employment" class="rzp-select">
                <option value="Corporate" ${this.formData.employment === "Corporate" ? "selected" : ""}>Corporate</option>
                <option value="Independent Consultant" ${this.formData.employment === "Independent Consultant" ? "selected" : ""}>Independent Consultant</option>
                <option value="Student / Fresher" ${this.formData.employment === "Student / Fresher" ? "selected" : ""}>Student / Fresher</option>
                <option value="Academic / Faculty" ${this.formData.employment === "Academic / Faculty" ? "selected" : ""}>Academic / Faculty</option>
              </select>
            </div>

            <div class="rzp-form-group">
              <label class="rzp-label">Job Title / Designation</label>
              <input type="text" name="jobTitle" class="rzp-input" value="${this.escapeHtml(this.formData.jobTitle)}" placeholder="e.g. Logistics Executive" />
            </div>
          </div>

          <div class="rzp-form-group">
            <label class="rzp-label">Selected Program</label>
            <input type="text" name="program" class="rzp-input" value="${this.escapeHtml(this.formData.program)}" readonly style="background:#F9FAFB; cursor:not-allowed;" />
          </div>

          <div style="margin: 1.25rem 0; padding-top: 0.75rem; border-top: 1px solid #F3F4F6;">
            <label style="display:flex; align-items:flex-start; gap:0.5rem; cursor:pointer;">
              <input type="checkbox" id="rzp-agree-cb" checked required style="margin-top:0.25rem; accent-color:var(--tt-gold);" />
              <span style="font-size:0.75rem; color:#4B5563; line-height:1.4;">
                I agree to the <a href="/terms-conditions" target="_blank" style="color:var(--tt-navy); font-weight:600;">Terms & Conditions</a>, <a href="/privacy-policy" target="_blank" style="color:var(--tt-navy); font-weight:600;">Privacy Policy</a> & <a href="/pricing-policy" target="_blank" style="color:var(--tt-navy); font-weight:600;">Pricing Policy</a>.
              </span>
            </label>
            <div class="rzp-error-text" id="err-agree" style="display:none;"></div>
          </div>

          <button type="submit" class="rzp-btn-primary" id="rzp-submit-btn" ${isModalActive ? "disabled" : ""}>
            <span>Pay Now (₹${this.fixedAmountINR})</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
          </button>
        </form>
      </div>
    `;

    const form = this.container.querySelector("#rzp-native-form");
    form.addEventListener("submit", (e) => this.handleFormSubmit(e));
  }

  /**
   * Form validation & submission handler (Pay Now)
   */
  async handleFormSubmit(e) {
    e.preventDefault();
    const form = e.target;
    let isValid = true;

    // Clear previous inline errors
    this.container.querySelectorAll(".rzp-error-text").forEach(el => {
      el.style.display = "none";
      el.textContent = "";
    });
    this.container.querySelectorAll(".rzp-input").forEach(el => el.classList.remove("has-error"));

    // Extract form data
    const firstName = form.firstName.value.trim();
    const lastName = form.lastName.value.trim();
    const email = form.email.value.trim();
    const mobile = form.mobile.value.trim().replace(/[^0-9]/g, "");
    const employment = form.employment.value;
    const jobTitle = form.jobTitle.value.trim();
    const program = form.program.value.trim() || this.productName;
    const isAgreed = form.querySelector("#rzp-agree-cb").checked;

    this.formData = { firstName, lastName, email, mobile, employment, jobTitle, program, webinarDate: "TBD" };

    // Anti-Bot Defense Checks
    const botTrap = form._tt_bot_trap ? form._tt_bot_trap.value.trim() : "";
    if (botTrap) {
      this.showFieldError("agree", "Automated submission blocked by security filter.");
      return;
    }

    const elapsedMs = Date.now() - (this.mountedAt || Date.now());
    if (elapsedMs < 2000) {
      this.showFieldError("agree", "Submission received unnaturally fast. Automated submissions are blocked.");
      return;
    }

    // Validations
    if (!firstName) {
      this.showFieldError("firstName", "First name is required.");
      isValid = false;
    }
    if (!lastName) {
      this.showFieldError("lastName", "Last name is required.");
      isValid = false;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || !emailRegex.test(email)) {
      this.showFieldError("email", "Please enter a valid email address.");
      isValid = false;
    }

    const phoneRegex = /^[6-9]\d{9}$/;
    if (!phoneRegex.test(mobile)) {
      this.showFieldError("mobile", "Enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9).");
      isValid = false;
    }

    if (!isAgreed) {
      this.showFieldError("agree", "You must agree to the Terms & Conditions.");
      isValid = false;
    }

    if (!isValid) return;

    // Transition to Loading State
    this.state = "LOADING";
    this.render();

    try {
      // POST to Google Apps Script Web App to generate secure Razorpay Payment Link
      const response = await fetch(this.gasUrl, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify({
          formType: "enroll",
          firstName,
          lastName,
          name: `${firstName} ${lastName}`.trim(),
          email,
          mobile,
          phone: mobile,
          amount: this.fixedAmountINR,
          employment,
          jobTitle,
          program,
          webinarDate: "TBD",
          elapsedMs: elapsedMs,
          honeypot: ""
        })
      });

      const result = await response.json();

      const linkId = result.payment_link_id || result.qr_id;
      const linkUrl = result.payment_url || result.short_url || result.image_url;

      if (!result.success || !linkId || !linkUrl) {
        throw new Error(result.error || "Failed to generate Razorpay payment link.");
      }

      this.currentPaymentData = {
        payment_link_id: linkId,
        payment_url: linkUrl,
        reference_id: result.reference_id || "TT_REF",
        amount: result.amount || this.fixedAmountINR
      };

      // Immediately store user details in the linked Google Sheet via the Enrollment Google Form
      // if the backend script hasn't already recorded it
      if (!result.sheet_recorded && !result.form_recorded) {
        this.submitEnrollmentToGoogleForm(
          `INITIATED (₹${this.currentPaymentData.amount || this.fixedAmountINR} Link Generated)`,
          this.currentPaymentData.reference_id,
          linkId
        );
      }

      this.remainingSeconds = 20 * 60; // 20 mins
      this.state = "PAYMENT_MODAL";
      this.render();
      this.startCountdown();
      this.startPolling(linkId);

    } catch (err) {
      console.error("Payment link init error:", err);
      this.state = "ERROR";
      this.renderErrorOrExpiredState(err.message || "An unexpected error occurred while communicating with the payment gateway.");
    }
  }

  showFieldError(fieldName, message) {
    const errEl = this.container.querySelector(`#err-${fieldName}`);
    const inputEl = this.container.querySelector(`[name="${fieldName}"]`);
    if (errEl) {
      errEl.textContent = message;
      errEl.style.display = "block";
    }
    if (inputEl) {
      inputEl.classList.add("has-error");
    }
  }

  /**
   * 2. LOADING STATE
   */
  renderLoadingState() {
    this.container.innerHTML = `
      <div class="rzp-card" style="text-align:center; padding: 3rem 1.5rem;">
        <div class="rzp-spinner-navy" style="width:2.5rem; height:2.5rem; margin:0 auto 1.5rem auto; border-width:3px;"></div>
        <h3 class="rzp-title" style="font-size:1.25rem;">Generating Secure Razorpay Payment Link...</h3>
        <p class="rzp-subtitle" style="margin-bottom:0;">Connecting securely to Razorpay with your email & phone details. Opening payment modal window...</p>
      </div>
    `;
  }

  /**
   * 3. PAYMENT LINK MODAL WINDOW
   */
  openPaymentModal() {
    this.closeModalElement();

    const pData = this.currentPaymentData || {};
    const refId = pData.reference_id || "TT_REF";
    const amount = pData.amount || this.fixedAmountINR;
    const paymentUrl = pData.payment_url || "";

    const modalOverlay = document.createElement("div");
    modalOverlay.className = "rzp-modal-overlay";
    modalOverlay.id = "rzp-payment-modal-overlay";

    modalOverlay.innerHTML = `
      <div class="rzp-modal-dialog" role="dialog" aria-modal="true">
        <!-- Modal Header -->
        <div class="rzp-modal-header">
          <div>
            <div class="rzp-modal-title">Complete Razorpay Payment — ₹${amount}</div>
            <div class="rzp-modal-subtitle">
              ${this.escapeHtml(this.formData.firstName)} ${this.escapeHtml(this.formData.lastName)} • ${this.escapeHtml(this.formData.email)} • +91 ${this.escapeHtml(this.formData.mobile)}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:0.5rem;">
            <span id="rzp-timer" class="rzp-timer-pill" style="margin-top:0;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              <span id="rzp-timer-text">20:00</span>
            </span>
            <button type="button" class="rzp-modal-close-btn" id="rzp-modal-close" title="Close Modal">&times;</button>
          </div>
        </div>

        <!-- Reference & New Tab Sub-bar -->
        <div class="rzp-modal-subbar">
          <div>
            <span style="color:#6B7280;">Ref:</span>
            <strong style="font-family:monospace; color:var(--tt-navy);">${this.escapeHtml(refId)}</strong>
            <button type="button" class="rzp-copy-btn" id="rzp-copy-ref">Copy</button>
          </div>
          <a href="${this.escapeHtml(paymentUrl)}" target="_blank" rel="noopener noreferrer" class="rzp-modal-ext-link">
            <span>Open Payment Link in New Tab</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </a>
        </div>

        <!-- Razorpay Payment Link Iframe Container -->
        <div class="rzp-modal-body">
          <div class="rzp-modal-loader" id="rzp-iframe-loader">
            <div class="rzp-spinner-navy" style="width:2rem; height:2rem; margin-bottom:0.75rem; border-width:3px;"></div>
            <div style="font-weight:700; color:var(--tt-navy); font-size:0.875rem;">Loading Secure Razorpay Payment Page...</div>
          </div>
          <iframe
            src="${this.escapeHtml(paymentUrl)}"
            id="rzp-payment-iframe"
            class="rzp-modal-iframe"
            title="Razorpay Payment Link"
            allow="payment *"
          ></iframe>
        </div>

        <!-- Modal Footer -->
        <div class="rzp-modal-footer">
          <div style="font-size:0.75rem; color:#4B5563;">
            🔒 Window closes automatically & refreshes to confirmation page once paid.
          </div>
          <div style="display:flex; gap:0.5rem;">
            <button type="button" class="rzp-btn-primary" id="rzp-check-status-btn" style="width:auto; padding:0.5rem 1rem; font-size:0.75rem;">
              <span>I've Paid — Verify Now</span>
            </button>
            <button type="button" class="rzp-btn-secondary" id="rzp-cancel-btn" style="width:auto; padding:0.5rem 0.75rem; font-size:0.75rem;">
              <span>Cancel</span>
            </button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modalOverlay);
    this.modalEl = modalOverlay;

    const iframeEl = modalOverlay.querySelector("#rzp-payment-iframe");
    const loaderEl = modalOverlay.querySelector("#rzp-iframe-loader");
    if (iframeEl && loaderEl) {
      iframeEl.addEventListener("load", () => {
        loaderEl.style.display = "none";
      });
    }

    const copyBtn = modalOverlay.querySelector("#rzp-copy-ref");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => {
        navigator.clipboard.writeText(refId);
        copyBtn.textContent = "Copied!";
        setTimeout(() => { copyBtn.textContent = "Copy"; }, 2000);
      });
    }

    const checkBtn = modalOverlay.querySelector("#rzp-check-status-btn");
    if (checkBtn) {
      checkBtn.addEventListener("click", () => this.manualCheckStatus());
    }

    const handleCancel = () => {
      this.clearTimers();
      this.closeModalElement();
      this.state = "FORM";
      this.render();
    };

    const cancelBtn = modalOverlay.querySelector("#rzp-cancel-btn");
    const closeBtn = modalOverlay.querySelector("#rzp-modal-close");
    if (cancelBtn) cancelBtn.addEventListener("click", handleCancel);
    if (closeBtn) closeBtn.addEventListener("click", handleCancel);
  }

  closeModalElement() {
    if (this.modalEl && this.modalEl.parentNode) {
      this.modalEl.parentNode.removeChild(this.modalEl);
    }
    this.modalEl = null;
  }

  /**
   * Countdown Timer
   */
  startCountdown() {
    if (this.timerInterval) clearInterval(this.timerInterval);

    const updateDisplay = () => {
      const minutes = Math.floor(this.remainingSeconds / 60);
      const seconds = this.remainingSeconds % 60;
      const formatted = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;

      const root = this.modalEl || this.container;
      const currentTimerText = root ? root.querySelector("#rzp-timer-text") : null;
      const currentTimerPill = root ? root.querySelector("#rzp-timer") : null;
      if (currentTimerText) currentTimerText.textContent = formatted;

      if (this.remainingSeconds <= 120 && currentTimerPill) {
        currentTimerPill.classList.add("urgent");
      }

      if (this.remainingSeconds <= 0) {
        this.clearTimers();
        this.closeModalElement();
        this.state = "EXPIRED";
        this.renderErrorOrExpiredState("Your payment session has expired for security. Please generate a fresh payment link.");
      } else {
        this.remainingSeconds--;
      }
    };

    updateDisplay();
    this.timerInterval = setInterval(updateDisplay, 1000);
  }

  /**
   * Automated 4-Second Status Polling
   */
  startPolling(linkId) {
    if (this.pollInterval) clearInterval(this.pollInterval);

    this.pollInterval = setInterval(async () => {
      if (this.state !== "PAYMENT_MODAL") {
        this.clearTimers();
        return;
      }
      await this.checkPaymentStatus(linkId, false);
    }, 4000);
  }

  /**
   * Manual Status Check Trigger
   */
  async manualCheckStatus() {
    if (!this.currentPaymentData || !this.currentPaymentData.payment_link_id || this.isManualChecking) return;

    const root = this.modalEl || this.container;
    const checkBtn = root ? root.querySelector("#rzp-check-status-btn") : null;
    if (!checkBtn) return;

    this.isManualChecking = true;
    const originalHtml = checkBtn.innerHTML;
    checkBtn.innerHTML = `
      <div class="rzp-spinner"></div>
      <span>Verifying...</span>
    `;
    checkBtn.disabled = true;

    try {
      await this.checkPaymentStatus(this.currentPaymentData.payment_link_id, true);
    } finally {
      if (this.state === "PAYMENT_MODAL" && checkBtn) {
        checkBtn.innerHTML = originalHtml;
        checkBtn.disabled = false;
        this.isManualChecking = false;
      }
    }
  }

  /**
   * Polls doGet?payment_link_id=... on Google Apps Script
   */
  async checkPaymentStatus(linkId, isManual = false) {
    if (!isManual && this.isPollInFlight) return;
    this.isPollInFlight = true;
    try {
      const fetchUrl = `${this.gasUrl}?payment_link_id=${encodeURIComponent(linkId)}&qr_id=${encodeURIComponent(linkId)}&_t=${Date.now()}`;
      const response = await fetch(fetchUrl, { cache: "no-store" });
      const result = await response.json();

      if (!result.success) {
        if (isManual) {
          alert("Verification note: " + (result.error || "Payment verification in progress. If paid, please wait a moment."));
        }
        return;
      }

      if (result.status === "PAID") {
        this.clearTimers();
        const paidAmount = result.amount || this.fixedAmountINR;
        // Record verified PAID status to Google Form / Sheet
        this.submitEnrollmentToGoogleForm(
          `PAID (₹${paidAmount} Verified)`,
          result.reference_id || (this.currentPaymentData ? this.currentPaymentData.reference_id : "TT_PAID"),
          result.payment_id ? `${linkId} | PayID: ${result.payment_id}` : linkId
        );
        // Automatically close the modal window and refresh form to success page
        this.closeModalElement();
        this.state = "SUCCESS";
        this.renderSuccessState(result);
        if (typeof this.onSuccess === "function") {
          this.onSuccess(result);
        }
      } else if (result.status === "EXPIRED") {
        this.clearTimers();
        this.closeModalElement();
        this.state = "EXPIRED";
        this.renderErrorOrExpiredState("This payment link has expired or closed. Please generate a new one to complete payment.");
      } else if (isManual) {
        alert("Payment is still pending. Once you complete payment in the Razorpay window, this modal will close automatically.");
      }
    } catch (err) {
      console.warn("Status poll warning:", err);
      if (isManual) {
        alert("Could not reach verification server. We'll continue checking automatically every 4 seconds.");
      }
    } finally {
      this.isPollInFlight = false;
    }
  }

  /**
   * 4. SUCCESS STATE
   */
  renderSuccessState(result = {}) {
    this.closeModalElement();
    const refId = result.reference_id || (this.currentPaymentData ? this.currentPaymentData.reference_id : "TT_CONFIRMED");
    const paymentId = result.payment_id || "";
    const amount = result.amount || this.fixedAmountINR;

    this.container.innerHTML = `
      <div class="rzp-card rzp-success-shell">
        <div class="rzp-success-icon">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </div>

        <span class="rzp-badge" style="background:#D1FAE5; color:#065F46;">Payment Verified & Recorded</span>
        <h2 class="rzp-title" style="margin-top:0.75rem; margin-bottom:0.25rem;">Registration & Payment Successful!</h2>
        <p class="rzp-subtitle">Your payment has been verified via Razorpay and recorded in our system.</p>

        <table class="rzp-detail-table">
          <tr>
            <td class="rzp-detail-label">Participant</td>
            <td class="rzp-detail-val">${this.escapeHtml(this.formData.firstName)} ${this.escapeHtml(this.formData.lastName)}</td>
          </tr>
          <tr>
            <td class="rzp-detail-label">Email</td>
            <td class="rzp-detail-val">${this.escapeHtml(this.formData.email)}</td>
          </tr>
          <tr>
            <td class="rzp-detail-label">Mobile</td>
            <td class="rzp-detail-val">+91 ${this.escapeHtml(this.formData.mobile)}</td>
          </tr>
          <tr>
            <td class="rzp-detail-label">Amount Paid</td>
            <td class="rzp-detail-val">₹${amount}.00</td>
          </tr>
          <tr>
            <td class="rzp-detail-label">Reference ID</td>
            <td class="rzp-detail-val" style="font-family:monospace; font-size:0.875rem;">${this.escapeHtml(refId)}</td>
          </tr>
          ${paymentId ? `
          <tr>
            <td class="rzp-detail-label">Razorpay Payment ID</td>
            <td class="rzp-detail-val" style="font-family:monospace; font-size:0.875rem;">${this.escapeHtml(paymentId)}</td>
          </tr>` : ""}
          <tr>
            <td class="rzp-detail-label">Status</td>
            <td class="rzp-detail-val" style="color:#059669;">PAID (Receipt Emailed)</td>
          </tr>
        </table>

        <p style="font-size:0.8125rem; color:#4B5563; margin-bottom:1.5rem; line-height:1.5;">
          A formal confirmation receipt and onboarding instructions have been dispatched to your email. You will receive Zoom calendar coordinates 24 hours prior to the batch.
        </p>

        <div style="display:flex; flex-direction:column; gap:0.75rem;">
          <a href="/training" class="rzp-btn-primary" style="text-decoration:none;">
            <span>Explore More Programs</span>
          </a>
          <a href="/" class="rzp-btn-secondary" style="text-decoration:none;">
            <span>Back to Home</span>
          </a>
        </div>
      </div>
    `;
  }

  /**
   * 5. EXPIRED / ERROR STATE
   */
  renderErrorOrExpiredState(errorMessage = "") {
    this.clearTimers();
    this.closeModalElement();
    const isExpired = this.state === "EXPIRED";

    this.container.innerHTML = `
      <div class="rzp-card" style="text-align:center; padding: 2.5rem 1.5rem;">
        <div style="width:3.5rem; height:3.5rem; border-radius:9999px; background:#FEE2E2; color:#DC2626; display:flex; align-items:center; justify-content:center; margin:0 auto 1rem auto;">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        </div>

        <h3 class="rzp-title" style="font-size:1.375rem; color:#991B1B;">
          ${isExpired ? "Payment Link Session Expired" : "Payment Request Error"}
        </h3>

        <p class="rzp-subtitle" style="margin-bottom:1.5rem;">
          ${errorMessage || (isExpired
        ? "For security, Razorpay payment links expire after the active window. No funds were debited."
        : "We encountered an issue creating your payment session. Please retry.")}
        </p>

        <button type="button" class="rzp-btn-primary" id="rzp-retry-btn">
          <span>Generate New Payment Link</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
        </button>

        <div style="margin-top:1rem;">
          <button type="button" class="rzp-btn-secondary" id="rzp-edit-info-btn">
            <span>Edit Information</span>
          </button>
        </div>
      </div>
    `;

    const retryBtn = this.container.querySelector("#rzp-retry-btn");
    retryBtn.addEventListener("click", () => {
      this.state = "LOADING";
      this.render();
      this.handleFormSubmit({
        preventDefault: () => { },
        target: {
          firstName: { value: this.formData.firstName },
          lastName: { value: this.formData.lastName },
          email: { value: this.formData.email },
          mobile: { value: this.formData.mobile },
          employment: { value: this.formData.employment },
          jobTitle: { value: this.formData.jobTitle },
          program: { value: this.formData.program },
          querySelector: () => ({ checked: true })
        }
      });
    });

    const editBtn = this.container.querySelector("#rzp-edit-info-btn");
    editBtn.addEventListener("click", () => {
      this.state = "FORM";
      this.render();
    });
  }

  /**
   * Submits user registration details directly to the Enrollment Google Form
   * (1FAIpQLSewPLUL0NJJMrzLmcAVUwzNx7fMfL_7hbfqWI-8jix4Wkjumw) so the linked Google Sheet
   * always stores the user's registration details.
   */
  async submitEnrollmentToGoogleForm(statusLabel, refId, linkId) {
    try {
      const empLower = String(this.formData.employment || "Corporate").toLowerCase();
      let normalizedEmp = "Corporate";
      if (empLower.includes("self") || empLower.includes("independent") || empLower.includes("consultant")) {
        normalizedEmp = "Self Employed";
      } else if (empLower.includes("student") || empLower.includes("fresher")) {
        normalizedEmp = "Student";
      }

      const jobWithProgram = [
        this.formData.jobTitle || "Enrolled Participant",
        this.formData.program ? `[${this.formData.program}]` : ""
      ].filter(Boolean).join(" ");

      const txnSummary = [
        statusLabel || "PENDING",
        refId ? `Ref: ${refId}` : "",
        linkId ? `Link: ${linkId}` : ""
      ].filter(Boolean).join(" | ");

      const enrollFormUrl = "https://docs.google.com/forms/d/e/1FAIpQLSewPLUL0NJJMrzLmcAVUwzNx7fMfL_7hbfqWI-8jix4Wkjumw/formResponse";
      const formBody = new URLSearchParams();
      formBody.append("entry.1722455060", this.formData.firstName);
      formBody.append("entry.83990205", this.formData.lastName);
      formBody.append("entry.1241286254", this.formData.email);
      formBody.append("entry.358208186", this.formData.mobile);
      formBody.append("entry.1175485496", normalizedEmp);
      formBody.append("entry.1964795572", jobWithProgram);
      formBody.append("entry.1514514414", "TBD");
      formBody.append("entry.688307402", txnSummary);
      formBody.append("entry.220571170", "I Agree");

      await fetch(enrollFormUrl, {
        method: "POST",
        mode: "no-cors",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: formBody.toString()
      });
    } catch (err) {
      console.warn("Enrollment Google Form sync notice:", err);
    }
  }

  clearTimers() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
}

// Global exposure for non-module script tag usage
if (typeof window !== "undefined") {
  window.TirwinPaymentFlow = TirwinPaymentFlow;
}

// Module export for ES imports
if (typeof module !== "undefined" && module.exports) {
  module.exports = { TirwinPaymentFlow, GAS_WEB_APP_URL };
}
