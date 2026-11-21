/**
 * ==============================================================================
 * TIRWIN TALENT - MODULAR RAZORPAY SINGLE-USE UPI QR CODE PAYMENT CLIENT
 * ==============================================================================
 * 
 * Handles full 5-stage UI lifecycle:
 * 1. FORM STATE      : User info validation (10-digit Indian mobile, email, name)
 * 2. LOADING STATE   : Disables submit, triggers backend doPost with spinner
 * 3. QR PAYMENT STATE: Renders Razorpay UPI QR, 15-minute countdown, 5s polling,
 *                      and manual status check button
 * 4. SUCCESS STATE   : Stops polling on PAID, renders verification & receipt card
 * 5. EXPIRED/ERROR   : Handles timeout/rejection, offers "Generate New QR Code"
 * 
 * BACKEND ZERO-SECRET CONTRACT:
 * - Sends Content-Type: text/plain;charset=utf-8 to bypass CORS OPTIONS preflight.
 * - All Razorpay API communication & Sheet writes are secured inside Google Apps Script.
 * ==============================================================================
 */

// ─── CONFIGURATION ─────────────────────────────────────────────────────────────
// Replace with your active Google Apps Script Web App Deployment URL
const GAS_WEB_APP_URL = "https://script.google.com/macros/s/AKfycbyasZinwwOk-bM_Z_IZx4n1eSAdvn-YpBRGkUoKivY1tAMBAmIacevxzibOghj1VhTB/exec";

class TirwinPaymentFlow {
  /**
   * @param {Object} options
   * @param {string|HTMLElement} options.container - Container element or selector
   * @param {string} [options.gasUrl] - Custom Google Apps Script Web App URL
   * @param {number} [options.fixedAmountINR=500] - Fixed amount display
   * @param {string} [options.productName] - Default product / program title
   * @param {function} [options.onSuccess] - Callback when payment succeeds
   */
  constructor(options = {}) {
    this.container = typeof options.container === "string"
      ? document.querySelector(options.container)
      : options.container;

    this.gasUrl = options.gasUrl || GAS_WEB_APP_URL;
    this.fixedAmountINR = options.fixedAmountINR || 500;
    this.productName = options.productName || "Tirwin Talent Logistics Training";
    this.onSuccess = options.onSuccess || null;

    // State Tracking
    this.state = "FORM"; // 'FORM' | 'LOADING' | 'QR_PAYMENT' | 'SUCCESS' | 'EXPIRED' | 'ERROR'
    this.pollInterval = null;
    this.timerInterval = null;
    this.currentQrData = null;
    this.remainingSeconds = 15 * 60; // 15 mins
    this.isManualChecking = false;
    this.mountedAt = Date.now(); // Anti-bot velocity tracking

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
        this.renderFormState();
        break;
      case "LOADING":
        this.renderLoadingState();
        break;
      case "QR_PAYMENT":
        this.renderQrPaymentState();
        break;
      case "SUCCESS":
        this.renderSuccessState();
        break;
      case "EXPIRED":
      case "ERROR":
        this.renderErrorOrExpiredState();
        break;
      default:
        this.renderFormState();
    }
  }

  /**
   * 1. FORM STATE
   */
  renderFormState(errorMessage = "") {
    this.clearTimers();
    this.container.innerHTML = `
      <div class="rzp-card">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
          <span class="rzp-badge">Single-Use UPI QR</span>
          <span style="font-size: 0.8125rem; font-weight: 700; color: var(--tt-navy);">Fixed Fee: ₹${this.fixedAmountINR}</span>
        </div>

        <h2 class="rzp-title">Enrollment & Instant Payment</h2>
        <p class="rzp-subtitle">Enter your contact details to generate an instant, single-use Razorpay UPI QR code.</p>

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

          <button type="submit" class="rzp-btn-primary" id="rzp-submit-btn">
            <span>Pay ₹${this.fixedAmountINR} via UPI QR</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
          </button>
        </form>
      </div>
    `;

    const form = this.container.querySelector("#rzp-native-form");
    form.addEventListener("submit", (e) => this.handleFormSubmit(e));
  }

  /**
   * Form validation & submission handler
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
      // POST to Google Apps Script Web App
      // Notice: Content-Type: text/plain;charset=utf-8 avoids CORS OPTIONS preflight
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
          employment,
          jobTitle,
          program,
          webinarDate: "TBD",
          elapsedMs: elapsedMs,
          honeypot: ""
        })
      });

      const result = await response.json();

      if (!result.success || !result.qr_id || !result.image_url) {
        throw new Error(result.error || "Failed to generate dynamic Razorpay UPI QR code.");
      }

      this.currentQrData = result;
      this.remainingSeconds = 15 * 60; // 15 mins
      this.state = "QR_PAYMENT";
      this.render();
      this.startCountdown();
      this.startPolling(result.qr_id);

    } catch (err) {
      console.error("Payment init error:", err);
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
        <h3 class="rzp-title" style="font-size:1.25rem;">Generating Instant UPI QR Code...</h3>
        <p class="rzp-subtitle" style="margin-bottom:0;">Connecting securely to Razorpay & reserving your registration seat. This will take just a moment.</p>
      </div>
    `;
  }

  /**
   * 3. QR PAYMENT STATE
   */
  renderQrPaymentState() {
    const qr = this.currentQrData || {};
    const refId = qr.reference_id || "TT_REF";
    const amount = qr.amount || this.fixedAmountINR;

    this.container.innerHTML = `
      <div class="rzp-card">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <span class="rzp-badge">Awaiting Payment</span>
          <span id="rzp-timer" class="rzp-timer-pill">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            <span id="rzp-timer-text">15:00</span>
          </span>
        </div>

        <h2 class="rzp-title" style="margin-top:0.75rem;">Scan & Pay ₹${amount}</h2>
        <p class="rzp-subtitle">Open any UPI app on your phone and scan the QR code below. Valid for a single payment only.</p>

        <!-- QR Display Box -->
        <div class="rzp-qr-wrapper">
          <!-- Standalone Focused QR Code Frame -->
          <div class="rzp-qr-image-box">
            <img src="${qr.image_url}" alt="Razorpay Single-Use UPI QR Code" />
          </div>

          <a href="${qr.image_url}" target="_blank" rel="noopener noreferrer" style="font-size: 0.75rem; color: #6B7280; text-decoration: underline; margin-bottom: 0.75rem; display: inline-flex; align-items: center; gap: 0.25rem;">
            <span>View Full Merchant Standee</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </a>

          <div class="rzp-ref-box">
            <div style="text-align:left;">
              <div class="rzp-ref-label">Reference ID</div>
              <div class="rzp-ref-value">${refId}</div>
            </div>
            <button type="button" class="rzp-copy-btn" id="rzp-copy-ref">Copy Ref</button>
          </div>

          <div class="rzp-upi-apps">
            <span class="rzp-upi-tag">Google Pay</span>
            <span class="rzp-upi-tag">PhonePe</span>
            <span class="rzp-upi-tag">Paytm</span>
            <span class="rzp-upi-tag">BHIM</span>
            <span class="rzp-upi-tag">CRED UPI</span>
            <span class="rzp-upi-tag">Any Banking UPI</span>
          </div>
        </div>

        <!-- Action Buttons -->
        <div style="display:flex; flex-direction:column; gap:0.75rem;">
          <button type="button" class="rzp-btn-primary" id="rzp-check-status-btn">
            <span>I've Paid — Check Status</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
          </button>

          <button type="button" class="rzp-btn-secondary" id="rzp-cancel-btn">
            <span>Cancel / Edit Information</span>
          </button>
        </div>

        <div style="text-align:center; margin-top:1rem; font-size:0.75rem; color:#9CA3AF;">
          🔒 Secured by Razorpay & Google Sheet Integration. Status checks automatically every 5 seconds.
        </div>
      </div>
    `;

    // Event Bindings
    const copyBtn = this.container.querySelector("#rzp-copy-ref");
    copyBtn.addEventListener("click", () => {
      navigator.clipboard.writeText(refId);
      copyBtn.textContent = "Copied!";
      setTimeout(() => { copyBtn.textContent = "Copy Ref"; }, 2000);
    });

    const checkBtn = this.container.querySelector("#rzp-check-status-btn");
    checkBtn.addEventListener("click", () => this.manualCheckStatus());

    const cancelBtn = this.container.querySelector("#rzp-cancel-btn");
    cancelBtn.addEventListener("click", () => {
      this.clearTimers();
      this.state = "FORM";
      this.render();
    });
  }

  /**
   * 15-Minute Countdown Timer
   */
  startCountdown() {
    if (this.timerInterval) clearInterval(this.timerInterval);

    const timerText = this.container.querySelector("#rzp-timer-text");
    const timerPill = this.container.querySelector("#rzp-timer");

    const updateDisplay = () => {
      const minutes = Math.floor(this.remainingSeconds / 60);
      const seconds = this.remainingSeconds % 60;
      const formatted = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;

      const currentTimerText = this.container.querySelector("#rzp-timer-text");
      const currentTimerPill = this.container.querySelector("#rzp-timer");
      if (currentTimerText) currentTimerText.textContent = formatted;

      if (this.remainingSeconds <= 120 && currentTimerPill) {
        currentTimerPill.classList.add("urgent");
      }

      if (this.remainingSeconds <= 0) {
        this.clearTimers();
        this.state = "EXPIRED";
        this.renderErrorOrExpiredState("Your 15-minute UPI QR session has expired for security. Please generate a fresh QR code.");
      } else {
        this.remainingSeconds--;
      }
    };

    updateDisplay();
    this.timerInterval = setInterval(updateDisplay, 1000);
  }

  /**
   * Automated 5-Second Status Polling
   */
  startPolling(qrId) {
    if (this.pollInterval) clearInterval(this.pollInterval);

    this.pollInterval = setInterval(async () => {
      if (this.state !== "QR_PAYMENT") {
        this.clearTimers();
        return;
      }
      await this.checkPaymentStatus(qrId, false);
    }, 5000);
  }

  /**
   * Manual Status Check Trigger
   */
  async manualCheckStatus() {
    if (!this.currentQrData || !this.currentQrData.qr_id || this.isManualChecking) return;

    const checkBtn = this.container.querySelector("#rzp-check-status-btn");
    if (!checkBtn) return;

    this.isManualChecking = true;
    const originalHtml = checkBtn.innerHTML;
    checkBtn.innerHTML = `
      <div class="rzp-spinner"></div>
      <span>Verifying with Bank...</span>
    `;
    checkBtn.disabled = true;

    try {
      await this.checkPaymentStatus(this.currentQrData.qr_id, true);
    } finally {
      if (this.state === "QR_PAYMENT") {
        checkBtn.innerHTML = originalHtml;
        checkBtn.disabled = false;
        this.isManualChecking = false;
      }
    }
  }

  /**
   * Polls doGet?qr_id=... on Google Apps Script
   */
  async checkPaymentStatus(qrId, isManual = false) {
    try {
      const fetchUrl = `${this.gasUrl}?qr_id=${encodeURIComponent(qrId)}`;
      const response = await fetch(fetchUrl);
      const result = await response.json();

      if (!result.success) {
        if (isManual) {
          alert("Verification note: " + (result.error || "Payment verification in progress. If paid, please wait a moment."));
        }
        return;
      }

      if (result.status === "PAID") {
        this.clearTimers();
        this.state = "SUCCESS";
        this.renderSuccessState(result);
        if (typeof this.onSuccess === "function") {
          this.onSuccess(result);
        }
      } else if (result.status === "EXPIRED") {
        this.clearTimers();
        this.state = "EXPIRED";
        this.renderErrorOrExpiredState("This QR code has expired or closed. Please generate a new one to complete payment.");
      } else if (isManual) {
        alert("Payment is still pending. If you just completed the UPI transfer on your phone, please allow 5-10 seconds for bank confirmation.");
      }
    } catch (err) {
      console.warn("Status poll warning:", err);
      if (isManual) {
        alert("Could not reach verification server. We'll continue checking automatically every 5 seconds.");
      }
    }
  }

  /**
   * 4. SUCCESS STATE
   */
  renderSuccessState(result = {}) {
    const refId = result.reference_id || (this.currentQrData ? this.currentQrData.reference_id : "TT_CONFIRMED");
    const amount = result.amount || this.fixedAmountINR;

    this.container.innerHTML = `
      <div class="rzp-card rzp-success-shell">
        <div class="rzp-success-icon">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </div>

        <span class="rzp-badge" style="background:#D1FAE5; color:#065F46;">Payment Verified & Recorded</span>
        <h2 class="rzp-title" style="margin-top:0.75rem; margin-bottom:0.25rem;">Enrollment Confirmed!</h2>
        <p class="rzp-subtitle">Your UPI payment has been verified and registered in our system.</p>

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
            <td class="rzp-detail-label">Amount Paid</td>
            <td class="rzp-detail-val">₹${amount}.00</td>
          </tr>
          <tr>
            <td class="rzp-detail-label">Reference ID</td>
            <td class="rzp-detail-val" style="font-family:monospace; font-size:0.875rem;">${refId}</td>
          </tr>
          <tr>
            <td class="rzp-detail-label">Status</td>
            <td class="rzp-detail-val" style="color:#059669;">PAID (Verified)</td>
          </tr>
        </table>

        <p style="font-size:0.8125rem; color:#4B5563; margin-bottom:1.5rem; line-height:1.5;">
          A formal confirmation receipt and onboarding instructions have been dispatched to your email. You will receive Zoom calendar coordinates 24 hours prior to the batch.
        </p>

        <div style="display:flex; flex-direction:column; sm:flex-row; gap:0.75rem;">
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
    const isExpired = this.state === "EXPIRED";

    this.container.innerHTML = `
      <div class="rzp-card" style="text-align:center; padding: 2.5rem 1.5rem;">
        <div style="width:3.5rem; height:3.5rem; border-radius:9999px; background:#FEE2E2; color:#DC2626; display:flex; align-items:center; justify-content:center; margin:0 auto 1rem auto;">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        </div>

        <h3 class="rzp-title" style="font-size:1.375rem; color:#991B1B;">
          ${isExpired ? "QR Code Session Expired" : "Payment Request Error"}
        </h3>

        <p class="rzp-subtitle" style="margin-bottom:1.5rem;">
          ${errorMessage || (isExpired
        ? "For security, single-use UPI QR codes are valid for 15 minutes only. No funds were debited."
        : "We encountered an issue creating your payment session. Please retry.")}
        </p>

        <button type="button" class="rzp-btn-primary" id="rzp-retry-btn">
          <span>Generate New QR Code</span>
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
      // Re-trigger form submit using preserved formData
      this.state = "LOADING";
      this.render();
      // Re-post to GAS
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
