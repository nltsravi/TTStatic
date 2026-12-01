/**
 * ==============================================================================
 * TIRWIN TALENT - RAZORPAY PAYMENT LINK & GOOGLE SHEET BACKEND
 * ==============================================================================
 * 
 * Features:
 * 1. Generates secure Razorpay Payment Links (/v1/payment_links) prefilled with
 *    customer details (Name, Email, Phone) and fixed backend amount.
 * 2. Hardcoded backend amount (₹1 = 100 paise for test verification) preventing client tampering.
 * 3. 20-minute link expiry (minimum >15 mins required by Razorpay Payment Links API).
 * 4. Dual persistence:
 *    - Submits directly to the Enrollment Google Form (1FAIpQLSewPLUL0NJJMrzLmcAVUwzNx7fMfL_7hbfqWI-8jix4Wkjumw)
 *      or Interest Google Form (1FAIpQLScyXokqpJhx1NGi6Xc-sC_9HFUlc3RN_6laRttKWCcowCqWXw) so responses
 *      are ALWAYS recorded in the linked Google Form & Sheet even if the script is standalone.
 *    - Also writes/updates rich payment tracking columns directly in the bound Google Sheet
 *      (when bound or when SPREADSHEET_ID is configured).
 * 5. Concurrency control via LockService.
 * 6. Polling endpoint for real-time payment link status verification & sheet updates.
 * 7. Zero secret exposure: RZP_KEY_ID & RZP_KEY_SECRET stored in Script Properties.
 * 8. CORS-friendly: responds with application/json headers.
 * ==============================================================================
 */

/**
 * Top-Level Configuration
 */
const CONFIG = {
  // Enrollment Google Form (Public viewform ID)
  ENROLL_FORM_PUBLIC_ID: "1FAIpQLSewPLUL0NJJMrzLmcAVUwzNx7fMfL_7hbfqWI-8jix4Wkjumw",

  // Interest Google Form (Public viewform ID)
  INTEREST_FORM_PUBLIC_ID: "1FAIpQLScyXokqpJhx1NGi6Xc-sC_9HFUlc3RN_6laRttKWCcowCqWXw",

  // Name of the sheet tab where user responses and payments are recorded
  SHEET_NAME: "Form Responses 1",

  // Fixed payment amount: ₹1 in paise for testing/verification (1 INR = 100 paise)
  AMOUNT_PAISE: 100,
  AMOUNT_INR: 1,
  CURRENCY: "INR",

  // Product or Service name appearing on Razorpay payment screen
  PRODUCT_NAME: "Tirwin Talent Registration / Workshop Fee",

  // Payment Link Expiry Time in Minutes (Razorpay requires expire_by > 15 mins in future)
  LINK_EXPIRY_MINUTES: 20,

  // Company / Merchant details shown on official Bill Receipts
  COMPANY: {
    BRAND: "Tirwin Talent",
    LEGAL_NAME: "TIRWIN MANAGEMENT SERVICES PRIVATE LIMITED",
    ADDRESS: "PNO89, DO 12, Thiruppanar Street, Sundaram Colony, Vijayaraghavan Bashyam, Tambaram, Tamil Nadu, India - 600059",
    PHONE: "+91 9361970466",
    EMAIL: "tirwin.communications@tirwin.in",
    WEBSITE: "https://tirwintalent.com"
  },

  // Payment Tracking Columns to guarantee in the Google Sheet (Row 1)
  HEADERS: {
    REFERENCE_ID: "Reference ID",
    PAYMENT_LINK_ID: "Payment Link ID",
    PAYMENT_LINK_URL: "Payment Link URL",
    PAYMENT_ID: "Razorpay Payment ID",
    QR_ID: "QR ID", // Kept for backward compatibility with older rows
    AMOUNT: "Amount (INR)",
    PAYMENT_STATUS: "Payment Status",
    RECEIPT_SENT: "Receipt Sent",
    UPDATED_AT: "Updated At"
  }
};

/**
 * Helper to retrieve Razorpay Credentials from Script Properties
 */
function getRazorpayCredentials() {
  const scriptProperties = PropertiesService.getScriptProperties();
  const keyId = scriptProperties.getProperty("RZP_KEY_ID");
  const keySecret = scriptProperties.getProperty("RZP_KEY_SECRET");

  if (!keyId || !keySecret) {
    throw new Error(
      "Razorpay API credentials (RZP_KEY_ID and RZP_KEY_SECRET) are missing in Google Apps Script Properties. " +
      "Please configure them under Project Settings > Script Properties."
    );
  }

  return { keyId: keyId.trim(), keySecret: keySecret.trim() };
}

/**
 * Basic Auth Header Generator for Razorpay API calls
 */
function getBasicAuthHeader(keyId, keySecret) {
  const combined = keyId + ":" + keySecret;
  return "Basic " + Utilities.base64Encode(combined);
}

/**
 * Ensures required payment tracking columns exist in Row 1 without altering
 * or reordering existing user columns.
 * 
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @returns {Object} Map of header names to 1-based column indices
 */
function ensurePaymentColumns(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headerValues = sheet.getRange(1, 1, 1, lastCol).getValues()[0] || [];

  const headerIndexMap = {};
  for (let i = 0; i < headerValues.length; i++) {
    const title = String(headerValues[i]).trim();
    if (title) {
      headerIndexMap[title] = i + 1; // 1-based index
    }
  }

  const requiredPaymentHeaders = [
    CONFIG.HEADERS.REFERENCE_ID,
    CONFIG.HEADERS.PAYMENT_LINK_ID,
    CONFIG.HEADERS.PAYMENT_LINK_URL,
    CONFIG.HEADERS.PAYMENT_ID,
    CONFIG.HEADERS.AMOUNT,
    CONFIG.HEADERS.PAYMENT_STATUS,
    CONFIG.HEADERS.RECEIPT_SENT,
    CONFIG.HEADERS.UPDATED_AT
  ];

  const missingHeaders = [];
  for (let j = 0; j < requiredPaymentHeaders.length; j++) {
    const requiredHeader = requiredPaymentHeaders[j];
    if (!headerIndexMap[requiredHeader]) {
      missingHeaders.push(requiredHeader);
    }
  }

  // Non-destructive append of missing columns to the far right of Row 1
  if (missingHeaders.length > 0) {
    let currentLastCol = sheet.getLastColumn();
    if (currentLastCol === 0) {
      currentLastCol = 0;
    }
    const startCol = currentLastCol + 1;
    sheet.getRange(1, startCol, 1, missingHeaders.length).setValues([missingHeaders]);

    // Format new header cells with clear bold styling
    const newHeaderRange = sheet.getRange(1, startCol, 1, missingHeaders.length);
    newHeaderRange.setFontWeight("bold");
    newHeaderRange.setBackground("#F3F4F6");

    for (let k = 0; k < missingHeaders.length; k++) {
      headerIndexMap[missingHeaders[k]] = startCol + k;
    }
  }

  return headerIndexMap;
}

/**
 * Finds a row by scanning a column for a specific value (exact or substring match)
 */
function findRowIndexByColumnValue(sheet, colIndex, targetValue) {
  if (!colIndex || colIndex < 1 || !targetValue) return -1;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;

  const values = sheet.getRange(2, colIndex, lastRow - 1, 1).getValues();
  const searchStr = String(targetValue).trim();

  // Search from bottom up for faster match on recent submissions
  for (let r = values.length - 1; r >= 0; r--) {
    const cellVal = String(values[r][0]).trim();
    if (cellVal === searchStr || (searchStr.length > 5 && cellVal.indexOf(searchStr) !== -1)) {
      return r + 2; // Convert array index to 1-based sheet row
    }
  }
  return -1;
}

/**
 * Normalizes employment string to match Google Form radio options:
 * Allowed options on Enrollment Form: "Corporate", "Self Employed", "Student", or custom via __other_option__
 */
function normalizeEmploymentOption(employmentRaw) {
  const emp = String(employmentRaw || "Corporate").trim();
  const lower = emp.toLowerCase();
  if (lower.indexOf("corporate") !== -1) return "Corporate";
  if (lower.indexOf("self") !== -1 || lower.indexOf("independent") !== -1 || lower.indexOf("consultant") !== -1) {
    return "Self Employed";
  }
  if (lower.indexOf("student") !== -1 || lower.indexOf("fresher") !== -1) return "Student";
  return "Corporate";
}

/**
 * Submits user registration details directly to the Google Form `formResponse` endpoint.
 * This guarantees the row is recorded into the Google Form's linked Google Sheet immediately,
 * even if the Apps Script project is standalone without SPREADSHEET_ID configured.
 */
function submitToGoogleFormEndpoint(record) {
  try {
    const isInterest = record.formType === "interest";
    const formPublicId = isInterest ? CONFIG.INTEREST_FORM_PUBLIC_ID : CONFIG.ENROLL_FORM_PUBLIC_ID;
    const formUrl = "https://docs.google.com/forms/d/e/" + formPublicId + "/formResponse";

    const jobAndProgramDetails = [
      record.jobTitle || (isInterest ? "Interested Prospect" : "Enrolled Participant"),
      record.program ? ("[" + record.program + "]") : "",
      (record.webinarDate && record.webinarDate !== "TBD") ? ("[Batch: " + record.webinarDate + "]") : ""
    ].filter(Boolean).join(" ");

    const txnSummary = [
      record.status || "PENDING",
      record.referenceId ? ("Ref: " + record.referenceId) : "",
      record.paymentLinkId ? ("Link: " + record.paymentLinkId) : "",
      record.amount ? ("INR " + record.amount) : ""
    ].filter(Boolean).join(" | ");

    let formPayload = {};

    if (isInterest) {
      formPayload = {
        "entry.1722455060": record.firstName,
        "entry.83990205": record.lastName,
        "entry.1241286254": record.email,
        "entry.358208186": record.phoneClean,
        "entry.1964795572": jobAndProgramDetails,
        "entry.1177480067": "I Agree"
      };
    } else {
      formPayload = {
        "entry.1722455060": record.firstName,
        "entry.83990205": record.lastName,
        "entry.1241286254": record.email,
        "entry.358208186": record.phoneClean,
        "entry.1175485496": normalizeEmploymentOption(record.employment),
        "entry.1964795572": jobAndProgramDetails,
        "entry.1514514414": "TBD",
        "entry.688307402": txnSummary,
        "entry.220571170": "I Agree"
      };
    }

    const res = UrlFetchApp.fetch(formUrl, {
      method: "post",
      payload: formPayload,
      muteHttpExceptions: true
    });

    const code = res.getResponseCode();
    return {
      submitted: code >= 200 && code < 400,
      statusCode: code
    };
  } catch (err) {
    console.warn("Google Form direct POST warning:", err);
    return {
      submitted: false,
      error: err.message || String(err)
    };
  }
}

/**
 * Handles POST requests:
 * 1. Validates user info (Name, Email, 10-digit Phone).
 * 2. Generates unique reference ID.
 * 3. Creates a secure Razorpay Payment Link with user details (name, email, contact) and fixed amount.
 * 4. Records the registration into Google Sheet (or via Google Form fallback) under lock.
 * 5. Returns JSON response containing the payment link URL, payment link ID, and reference ID.
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return createJsonResponse({
        success: false,
        error: "Invalid request payload. Expected JSON body."
      }, 400);
    }

    const payload = JSON.parse(e.postData.contents);

    // ─── RAZORPAY WEBHOOK HANDLER (payment_link.paid / payment.captured) ────────
    // If configured as a Razorpay Webhook endpoint, automatically update sheet & send bill receipt
    if (payload && payload.event && payload.payload) {
      return handleRazorpayWebhook(payload);
    }

    // ─── ANTI-BOT & AUTOMATED SCRIPT SECURITY DEFENSES ──────────────────────────
    const honeypot = String(payload.honeypot || payload._tt_bot_trap || "").trim();
    if (honeypot.length > 0) {
      console.warn("Security Alert: Automated bot honeypot triggered.");
      return createJsonResponse({
        success: false,
        error: "Security validation failed. Automated submissions are blocked."
      }, 403);
    }

    const elapsedMs = Number(payload.elapsedMs || 0);
    if (elapsedMs > 0 && elapsedMs < 2000) {
      console.warn("Security Alert: Superhuman velocity detected (" + elapsedMs + "ms).");
      return createJsonResponse({
        success: false,
        error: "Submission rejected: Form was completed unnaturally fast. Automated bots are blocked."
      }, 403);
    }

    const phoneRaw = String(payload.mobile || payload.phone || "").trim();
    const phoneClean = phoneRaw.replace(/[^0-9]/g, "").slice(-10);
    const email = String(payload.email || "").trim().toLowerCase();

    const cache = CacheService.getScriptCache();
    if (cache && phoneClean) {
      const rateLimitKey = "rl_" + phoneClean;
      const currentAttempts = Number(cache.get(rateLimitKey) || 0);
      if (currentAttempts >= 15) {
        return createJsonResponse({
          success: false,
          error: "Rate limit exceeded. Please wait 10 minutes before submitting again."
        }, 429);
      }
      cache.put(rateLimitKey, String(currentAttempts + 1), 600);
    }
    // ─────────────────────────────────────────────────────────────────────────────

    // Validate fields
    const firstName = String(payload.firstName || "").trim();
    const lastName = String(payload.lastName || "").trim();
    const fullName = String(payload.name || (firstName + " " + lastName)).trim();

    const employment = String(payload.employment || "Corporate").trim();
    const jobTitle = String(payload.jobTitle || payload.companyName || "").trim();
    const program = String(payload.program || "Logistics Training Program").trim();
    const webinarDate = String(payload.webinarDate || "TBD").trim();
    const formType = String(payload.formType || "enroll").trim();

    if (!fullName || !firstName) {
      return createJsonResponse({ success: false, error: "Please enter your name." }, 400);
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || !emailRegex.test(email)) {
      return createJsonResponse({ success: false, error: "Please provide a valid email address." }, 400);
    }

    const phoneRegex = /^[6-9]\d{9}$/;
    if (!phoneRegex.test(phoneClean)) {
      return createJsonResponse({
        success: false,
        error: "Please enter a valid 10-digit Indian mobile number."
      }, 400);
    }

    // Generate unique reference ID (e.g., TT_1732185600123_4821)
    const timestampMs = new Date().getTime();
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const referenceId = String(payload.referenceId || ("TT_" + timestampMs + "_" + randomSuffix)).trim();

    // Handle non-payment "interest" form submissions gracefully
    if (formType === "interest") {
      const interestRecord = {
        formType: "interest",
        firstName: firstName,
        lastName: lastName,
        fullName: fullName,
        email: email,
        phoneClean: phoneClean,
        employment: employment,
        jobTitle: jobTitle,
        program: program,
        webinarDate: webinarDate,
        referenceId: referenceId,
        paymentLinkId: "N/A (Interest)",
        paymentLinkUrl: "",
        amount: 0,
        status: "INTEREST_REGISTERED"
      };

      const sheetWrite = recordSubmissionToSheet(interestRecord);
      return createJsonResponse({
        success: true,
        reference_id: referenceId,
        status: "INTEREST_REGISTERED",
        sheet_recorded: sheetWrite.sheetWritten,
        form_recorded: sheetWrite.formSubmitted
      });
    }

    // Calculate expiry Unix timestamp (in seconds) - Razorpay Payment Links require >15 minutes in the future
    const nowEpochSeconds = Math.floor(timestampMs / 1000);
    const expireByEpochSeconds = nowEpochSeconds + (CONFIG.LINK_EXPIRY_MINUTES * 60);

    // Fetch Razorpay credentials securely from Script Properties
    const { keyId, keySecret } = getRazorpayCredentials();

    // Call Razorpay API to generate a Payment Link with user details & amount
    const rzpUrl = "https://api.razorpay.com/v1/payment_links";
    const rzpPayload = {
      amount: CONFIG.AMOUNT_PAISE, // ₹1 in paise (100) for test verification
      currency: CONFIG.CURRENCY,
      accept_partial: false,
      expire_by: expireByEpochSeconds,
      reference_id: referenceId,
      description: "Registration Fee: " + program + " [Ref: " + referenceId + "]",
      customer: {
        name: fullName,
        contact: "+91" + phoneClean,
        email: email
      },
      notify: {
        sms: false,
        email: false
      },
      reminder_enable: false,
      notes: {
        reference_id: referenceId,
        full_name: fullName,
        email: email,
        phone: phoneClean,
        employment: employment,
        job_title: jobTitle,
        program: program,
        webinar_date: webinarDate
      }
    };

    const rzpOptions = {
      method: "post",
      headers: {
        "Authorization": getBasicAuthHeader(keyId, keySecret),
        "Content-Type": "application/json"
      },
      payload: JSON.stringify(rzpPayload),
      muteHttpExceptions: true
    };

    const rzpResponseRaw = UrlFetchApp.fetch(rzpUrl, rzpOptions);
    const rzpStatusCode = rzpResponseRaw.getResponseCode();
    const rzpResponse = JSON.parse(rzpResponseRaw.getContentText());

    if (rzpStatusCode < 200 || rzpStatusCode >= 300 || !rzpResponse.id || !rzpResponse.short_url) {
      const errorMsg = (rzpResponse.error && rzpResponse.error.description) 
        ? rzpResponse.error.description 
        : "Failed to generate Razorpay payment link.";
      return createJsonResponse({ success: false, error: errorMsg }, 502);
    }

    const paymentLinkId = rzpResponse.id;
    const paymentLinkUrl = rzpResponse.short_url;

    const submissionRecord = {
      formType: "enroll",
      firstName: firstName,
      lastName: lastName,
      fullName: fullName,
      email: email,
      phoneClean: phoneClean,
      employment: employment,
      jobTitle: jobTitle,
      program: program,
      webinarDate: webinarDate,
      referenceId: referenceId,
      paymentLinkId: paymentLinkId,
      paymentLinkUrl: paymentLinkUrl,
      amount: CONFIG.AMOUNT_INR,
      status: "PENDING"
    };

    // Cache user submission details for 60 minutes so doGet can also record or update PAID status
    if (cache) {
      try {
        cache.put("sub_" + paymentLinkId, JSON.stringify(submissionRecord), 3600);
      } catch (cErr) {}
    }

    // Record to Google Sheet (and fallback to Google Form endpoint if sheet is not bound)
    const writeResult = recordSubmissionToSheet(submissionRecord);

    return createJsonResponse({
      success: true,
      mode: String(keyId).indexOf("rzp_test_") === 0 ? "test" : "live",
      payment_link_id: paymentLinkId,
      payment_url: paymentLinkUrl,
      short_url: paymentLinkUrl,
      // Backward compatibility aliases
      qr_id: paymentLinkId,
      image_url: paymentLinkUrl,
      reference_id: referenceId,
      close_by: expireByEpochSeconds,
      expire_by: expireByEpochSeconds,
      amount: CONFIG.AMOUNT_INR,
      product_name: CONFIG.PRODUCT_NAME,
      sheet_recorded: writeResult.sheetWritten,
      form_recorded: writeResult.formSubmitted,
      customer: {
        name: fullName,
        email: email,
        contact: phoneClean
      }
    });

  } catch (err) {
    return createJsonResponse({
      success: false,
      error: "An unexpected error occurred while processing your request: " + (err.message || String(err))
    }, 500);
  }
}

/**
 * Helper to record registration row into Google Sheet safely under ScriptLock.
 * If the script is standalone and no Spreadsheet is bound, falls back to submitting
 * directly to the Google Form `formResponse` endpoint so the linked Google Sheet still receives the row!
 */
function recordSubmissionToSheet(record) {
  let sheetWritten = false;
  let formSubmitted = false;
  let sheetErrorMsg = "";

  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(25000);

  if (hasLock) {
    try {
      const spreadsheet = getTargetSpreadsheet();
      let sheet = spreadsheet.getSheetByName(CONFIG.SHEET_NAME);
      if (!sheet) {
        sheet = spreadsheet.getSheets()[0];
      }

      const colMap = ensurePaymentColumns(sheet);

      const newRowNumber = sheet.getLastRow() + 1;
      const lastCol = sheet.getLastColumn();
      const rowData = new Array(lastCol).fill("");

      const jobDetails = [
        record.jobTitle,
        record.program ? ("[" + record.program + "]") : "",
        (record.webinarDate && record.webinarDate !== "TBD") ? ("[Batch: " + record.webinarDate + "]") : ""
      ].filter(Boolean).join(" ");

      const txnDetails = [
        record.status,
        record.referenceId ? ("Ref: " + record.referenceId) : "",
        record.paymentLinkId ? ("Link: " + record.paymentLinkId) : ""
      ].filter(Boolean).join(" | ");

      // Map standard form fields based on existing header names in the Google Form response sheet
      const headerNames = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      for (let c = 0; c < headerNames.length; c++) {
        const h = String(headerNames[c]).trim().toLowerCase();
        if (h.includes("timestamp")) {
          rowData[c] = new Date();
        } else if (h.includes("first name")) {
          rowData[c] = record.firstName;
        } else if (h.includes("last name")) {
          rowData[c] = record.lastName;
        } else if (h.includes("name") && !h.includes("first") && !h.includes("last")) {
          rowData[c] = record.fullName;
        } else if (h.includes("email")) {
          rowData[c] = record.email;
        } else if (h.includes("mobile") || h.includes("phone")) {
          rowData[c] = record.phoneClean;
        } else if (h.includes("employment")) {
          rowData[c] = normalizeEmploymentOption(record.employment);
        } else if (h.includes("job") || h.includes("title") || h.includes("role") || h.includes("company")) {
          rowData[c] = jobDetails || record.program;
        } else if (h.includes("webinar") || h.includes("session date") || h.includes("batch")) {
          rowData[c] = record.webinarDate || "TBD";
        } else if (h.includes("transaction") || h.includes("scan qr")) {
          rowData[c] = txnDetails;
        } else if (h.includes("terms") || h.includes("submitting this form") || h.includes("agree")) {
          rowData[c] = "I Agree";
        }
      }

      // Write verified payment tracking columns
      const refCol = colMap[CONFIG.HEADERS.REFERENCE_ID];
      const plinkIdCol = colMap[CONFIG.HEADERS.PAYMENT_LINK_ID];
      const plinkUrlCol = colMap[CONFIG.HEADERS.PAYMENT_LINK_URL];
      const qrCol = colMap[CONFIG.HEADERS.QR_ID];
      const amtCol = colMap[CONFIG.HEADERS.AMOUNT];
      const statusCol = colMap[CONFIG.HEADERS.PAYMENT_STATUS];
      const updatedCol = colMap[CONFIG.HEADERS.UPDATED_AT];

      if (refCol) rowData[refCol - 1] = record.referenceId;
      if (plinkIdCol) rowData[plinkIdCol - 1] = record.paymentLinkId;
      if (plinkUrlCol) rowData[plinkUrlCol - 1] = record.paymentLinkUrl;
      if (qrCol) rowData[qrCol - 1] = record.paymentLinkId;
      if (amtCol) rowData[amtCol - 1] = record.amount;
      if (statusCol) rowData[statusCol - 1] = record.status;
      if (updatedCol) rowData[updatedCol - 1] = new Date().toISOString();

      sheet.getRange(newRowNumber, 1, 1, rowData.length).setValues([rowData]);
      SpreadsheetApp.flush();
      sheetWritten = true;
    } catch (sheetErr) {
      sheetErrorMsg = sheetErr.message || String(sheetErr);
      console.warn("Direct SpreadsheetApp write failed, using Google Form endpoint fallback:", sheetErrorMsg);
    } finally {
      lock.releaseLock();
    }
  }

  // Fallback: If direct sheet write wasn't possible (e.g. standalone script without SPREADSHEET_ID),
  // submit directly to the Google Form endpoint so the linked Google Sheet still records the row!
  if (!sheetWritten) {
    const formRes = submitToGoogleFormEndpoint(record);
    formSubmitted = formRes.submitted;
  }

  return {
    success: sheetWritten || formSubmitted,
    sheetWritten: sheetWritten,
    formSubmitted: formSubmitted,
    error: sheetErrorMsg
  };
}

/**
 * Handles GET requests:
 * Polling endpoint for checking payment status by ?payment_link_id=<plink_id> (or ?qr_id=<id>)
 */
function doGet(e) {
  try {
    const linkId = e && e.parameter
      ? (e.parameter.payment_link_id || e.parameter.plink_id || e.parameter.qr_id)
      : null;

    if (!linkId) {
      return createJsonResponse({
        success: false,
        error: "Missing required parameter: payment_link_id"
      }, 400);
    }

    const { keyId, keySecret } = getRazorpayCredentials();

    // Determine whether this ID is a Razorpay Payment Link (plink_...) or legacy QR Code (qr_...)
    const isLegacyQr = String(linkId).indexOf("qr_") === 0;
    const rzpUrl = isLegacyQr
      ? "https://api.razorpay.com/v1/payments/qr_codes/" + encodeURIComponent(linkId)
      : "https://api.razorpay.com/v1/payment_links/" + encodeURIComponent(linkId);

    const rzpOptions = {
      method: "get",
      headers: {
        "Authorization": getBasicAuthHeader(keyId, keySecret),
        "Content-Type": "application/json"
      },
      muteHttpExceptions: true
    };

    const rzpResponseRaw = UrlFetchApp.fetch(rzpUrl, rzpOptions);
    const rzpStatusCode = rzpResponseRaw.getResponseCode();
    const rzpData = JSON.parse(rzpResponseRaw.getContentText());

    if (rzpStatusCode < 200 || rzpStatusCode >= 300) {
      return createJsonResponse({
        success: false,
        error: "Unable to verify payment status with Razorpay gateway."
      }, 502);
    }

    let status = "PENDING";
    let amountPaid = 0;

    if (isLegacyQr) {
      const paymentsCount = rzpData.payments_count_received || 0;
      const rzpStatus = rzpData.status;
      const closeReason = rzpData.close_reason;

      if (paymentsCount > 0 || (rzpStatus === "closed" && closeReason === "paid")) {
        status = "PAID";
      } else if (rzpStatus === "closed") {
        status = "EXPIRED";
      }
    } else {
      // Payment Link status values: 'created', 'partially_paid', 'paid', 'cancelled', 'expired'
      const plinkStatus = String(rzpData.status || "").toLowerCase();
      amountPaid = Number(rzpData.amount_paid || 0);
      const hasCompletedPayment = Array.isArray(rzpData.payments) && rzpData.payments.some(function (p) {
        const ps = String(p && p.status ? p.status : "").toLowerCase();
        return ps === "captured" || ps === "authorized";
      });

      if (plinkStatus === "paid" || hasCompletedPayment || (rzpData.amount && amountPaid >= rzpData.amount)) {
        status = "PAID";
      } else if (plinkStatus === "expired" || plinkStatus === "cancelled") {
        status = "EXPIRED";
      } else {
        const nowEpoch = Math.floor(Date.now() / 1000);
        if (rzpData.expire_by && nowEpoch > rzpData.expire_by) {
          status = "EXPIRED";
        } else {
          status = "PENDING";
        }
      }
    }

    const notes = rzpData.notes || {};
    const referenceId = rzpData.reference_id || notes.reference_id || "";

    // Extract Razorpay payment details (payment_id, method, timestamp) when PAID
    let paymentId = "";
    let paymentMethod = "";
    let paidAtEpoch = Math.floor(Date.now() / 1000);

    if (!isLegacyQr && Array.isArray(rzpData.payments) && rzpData.payments.length > 0) {
      let capturedPayment = rzpData.payments[rzpData.payments.length - 1];
      for (let p = rzpData.payments.length - 1; p >= 0; p--) {
        if (String(rzpData.payments[p].status || "").toLowerCase() === "captured") {
          capturedPayment = rzpData.payments[p];
          break;
        }
      }
      paymentId = capturedPayment.payment_id || capturedPayment.id || "";
      paymentMethod = capturedPayment.method || "";
      if (capturedPayment.created_at) {
        paidAtEpoch = Number(capturedPayment.created_at);
      }
    }

    const customerName = String(notes.full_name || (rzpData.customer && rzpData.customer.name) || "Participant").trim();
    const customerEmail = String(notes.email || (rzpData.customer && rzpData.customer.email) || "").trim();
    const customerPhone = String(notes.phone || (rzpData.customer && rzpData.customer.contact) || "").trim();
    const programName = String(notes.program || CONFIG.PRODUCT_NAME).trim();
    const webinarDate = String(notes.webinar_date || "TBD").trim();
    const employment = String(notes.employment || "Corporate").trim();
    const jobTitle = String(notes.job_title || "").trim();
    const finalAmountINR = amountPaid > 0 ? Math.round(amountPaid / 100) : CONFIG.AMOUNT_INR;

    let receiptSent = false;

    // If status transitioned to PAID or EXPIRED, update the Google Sheet under Lock
    if (status === "PAID" || status === "EXPIRED") {
      let updatedInSheet = false;
      let alreadySentInSheet = false;

      const lock = LockService.getScriptLock();
      if (lock.tryLock(20000)) {
        try {
          const spreadsheet = getTargetSpreadsheet();
          let sheet = spreadsheet.getSheetByName(CONFIG.SHEET_NAME);
          if (!sheet) sheet = spreadsheet.getSheets()[0];

          const colMap = ensurePaymentColumns(sheet);
          const plinkIdCol = colMap[CONFIG.HEADERS.PAYMENT_LINK_ID];
          const qrCol = colMap[CONFIG.HEADERS.QR_ID];
          const refCol = colMap[CONFIG.HEADERS.REFERENCE_ID];
          const paymentIdCol = colMap[CONFIG.HEADERS.PAYMENT_ID];
          const statusCol = colMap[CONFIG.HEADERS.PAYMENT_STATUS];
          const receiptCol = colMap[CONFIG.HEADERS.RECEIPT_SENT];
          const updatedCol = colMap[CONFIG.HEADERS.UPDATED_AT];

          let targetRow = -1;
          if (plinkIdCol) {
            targetRow = findRowIndexByColumnValue(sheet, plinkIdCol, linkId);
          }
          if (targetRow === -1 && qrCol) {
            targetRow = findRowIndexByColumnValue(sheet, qrCol, linkId);
          }
          if (targetRow === -1 && refCol && referenceId) {
            targetRow = findRowIndexByColumnValue(sheet, refCol, referenceId);
          }

          // Also scan the Transaction Number column if the row was created by Google Form
          if (targetRow === -1) {
            const lastCol = sheet.getLastColumn();
            const headerNames = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
            for (let c = 0; c < headerNames.length; c++) {
              const h = String(headerNames[c]).trim().toLowerCase();
              if (h.includes("transaction") || h.includes("scan qr")) {
                targetRow = findRowIndexByColumnValue(sheet, c + 1, referenceId || linkId);
                if (targetRow > 1) break;
              }
            }
          }

          if (targetRow > 1) {
            const currentStatus = statusCol ? String(sheet.getRange(targetRow, statusCol).getValue()).trim() : "";
            const currentReceiptState = receiptCol ? String(sheet.getRange(targetRow, receiptCol).getValue()).trim().toUpperCase() : "";
            alreadySentInSheet = currentReceiptState === "SENT";

            // Don't overwrite PAID with EXPIRED
            if (currentStatus !== "PAID" || status === "PAID") {
              if (statusCol) sheet.getRange(targetRow, statusCol).setValue(status);
              if (updatedCol) sheet.getRange(targetRow, updatedCol).setValue(new Date().toISOString());
              if (refCol && referenceId) sheet.getRange(targetRow, refCol).setValue(referenceId);
              if (plinkIdCol) sheet.getRange(targetRow, plinkIdCol).setValue(linkId);
              if (paymentIdCol && paymentId) sheet.getRange(targetRow, paymentIdCol).setValue(paymentId);
              SpreadsheetApp.flush();
            }
            updatedInSheet = true;

            // Send official Bill Receipt email (with PDF attachment) once on PAID
            if (status === "PAID" && !alreadySentInSheet) {
              const receiptRes = sendPaymentBillReceipt({
                linkId: linkId,
                paymentId: paymentId,
                referenceId: referenceId,
                customerName: customerName,
                customerEmail: customerEmail,
                customerPhone: customerPhone,
                program: programName,
                webinarDate: webinarDate,
                employment: employment,
                jobTitle: jobTitle,
                amountINR: finalAmountINR,
                paymentMethod: paymentMethod,
                paidAtEpoch: paidAtEpoch
              });
              receiptSent = receiptRes.sent;
              if (receiptRes.sent && receiptCol) {
                sheet.getRange(targetRow, receiptCol).setValue("SENT");
                SpreadsheetApp.flush();
              }
            } else if (alreadySentInSheet) {
              receiptSent = true;
            }
          }
        } catch (sheetErr) {
          console.warn("Sheet update warning:", sheetErr);
        } finally {
          lock.releaseLock();
        }
      }

      // If PAID and direct sheet access wasn't available, record PAID confirmation via Google Form once
      // and send the official Bill Receipt PDF email
      if (status === "PAID" && !updatedInSheet) {
        const cache = CacheService.getScriptCache();
        const paidFlagKey = "paid_form_" + linkId;
        if (!cache || !cache.get(paidFlagKey)) {
          const nameParts = customerName.split(" ");
          const firstName = nameParts[0] || "Participant";
          const lastName = nameParts.slice(1).join(" ") || "-";
          submitToGoogleFormEndpoint({
            formType: "enroll",
            firstName: firstName,
            lastName: lastName,
            fullName: customerName,
            email: customerEmail,
            phoneClean: customerPhone.replace(/[^0-9]/g, "").slice(-10),
            employment: employment,
            jobTitle: jobTitle,
            program: programName,
            webinarDate: webinarDate,
            referenceId: referenceId,
            paymentLinkId: paymentId ? (linkId + " | PayID: " + paymentId) : linkId,
            amount: finalAmountINR,
            status: "PAID"
          });
          if (cache) cache.put(paidFlagKey, "1", 86400);
        }

        const receiptRes = sendPaymentBillReceipt({
          linkId: linkId,
          paymentId: paymentId,
          referenceId: referenceId,
          customerName: customerName,
          customerEmail: customerEmail,
          customerPhone: customerPhone,
          program: programName,
          webinarDate: webinarDate,
          employment: employment,
          jobTitle: jobTitle,
          amountINR: finalAmountINR,
          paymentMethod: paymentMethod,
          paidAtEpoch: paidAtEpoch
        });
        receiptSent = receiptRes.sent || receiptRes.alreadySent;
      }
    }

    return createJsonResponse({
      success: true,
      status: status,
      razorpay_status: rzpData.status || "",
      mode: String(keyId).indexOf("rzp_test_") === 0 ? "test" : "live",
      reference_id: referenceId,
      payment_link_id: linkId,
      payment_id: paymentId,
      payment_method: paymentMethod,
      paid_at: paidAtEpoch,
      receipt_sent: receiptSent,
      qr_id: linkId,
      amount: finalAmountINR
    });

  } catch (err) {
    return createJsonResponse({
      success: false,
      error: "Status check failed: " + (err.message || String(err))
    }, 500);
  }
}

/**
 * Handles Razorpay Webhook events (payment_link.paid / payment.captured)
 * Allows sending the bill receipt automatically even if the user closes their browser tab.
 */
function handleRazorpayWebhook(webhookBody) {
  try {
    const eventName = String(webhookBody.event || "").toLowerCase();
    if (eventName !== "payment_link.paid" && eventName !== "payment.captured") {
      return createJsonResponse({ success: true, ignored: true, event: eventName });
    }

    const plinkEntity = (webhookBody.payload && webhookBody.payload.payment_link && webhookBody.payload.payment_link.entity) || {};
    const paymentEntity = (webhookBody.payload && webhookBody.payload.payment && webhookBody.payload.payment.entity) || {};

    const linkId = plinkEntity.id || paymentEntity.id || "";
    const paymentId = paymentEntity.id || "";
    const paymentMethod = paymentEntity.method || "";
    const paidAtEpoch = paymentEntity.created_at || Math.floor(Date.now() / 1000);
    const notes = plinkEntity.notes || paymentEntity.notes || {};
    const referenceId = plinkEntity.reference_id || notes.reference_id || "";

    const customerName = String(
      notes.full_name ||
      (plinkEntity.customer && plinkEntity.customer.name) ||
      "Participant"
    ).trim();
    const customerEmail = String(
      notes.email ||
      (plinkEntity.customer && plinkEntity.customer.email) ||
      paymentEntity.email ||
      ""
    ).trim();
    const customerPhone = String(
      notes.phone ||
      (plinkEntity.customer && plinkEntity.customer.contact) ||
      paymentEntity.contact ||
      ""
    ).trim();
    const amountPaise = Number(paymentEntity.amount || plinkEntity.amount_paid || CONFIG.AMOUNT_PAISE);
    const amountINR = Math.round(amountPaise / 100);

    // Send bill receipt email (idempotently)
    const receiptRes = sendPaymentBillReceipt({
      linkId: linkId,
      paymentId: paymentId,
      referenceId: referenceId,
      customerName: customerName,
      customerEmail: customerEmail,
      customerPhone: customerPhone,
      program: notes.program || CONFIG.PRODUCT_NAME,
      webinarDate: notes.webinar_date || "TBD",
      employment: notes.employment || "Corporate",
      jobTitle: notes.job_title || "",
      amountINR: amountINR,
      paymentMethod: paymentMethod,
      paidAtEpoch: paidAtEpoch
    });

    // Update Google Sheet if bound
    const lock = LockService.getScriptLock();
    if (lock.tryLock(15000)) {
      try {
        const spreadsheet = getTargetSpreadsheet();
        let sheet = spreadsheet.getSheetByName(CONFIG.SHEET_NAME);
        if (!sheet) sheet = spreadsheet.getSheets()[0];
        const colMap = ensurePaymentColumns(sheet);

        let targetRow = -1;
        if (colMap[CONFIG.HEADERS.PAYMENT_LINK_ID] && linkId) {
          targetRow = findRowIndexByColumnValue(sheet, colMap[CONFIG.HEADERS.PAYMENT_LINK_ID], linkId);
        }
        if (targetRow === -1 && colMap[CONFIG.HEADERS.REFERENCE_ID] && referenceId) {
          targetRow = findRowIndexByColumnValue(sheet, colMap[CONFIG.HEADERS.REFERENCE_ID], referenceId);
        }

        if (targetRow > 1) {
          if (colMap[CONFIG.HEADERS.PAYMENT_STATUS]) sheet.getRange(targetRow, colMap[CONFIG.HEADERS.PAYMENT_STATUS]).setValue("PAID");
          if (colMap[CONFIG.HEADERS.PAYMENT_ID] && paymentId) sheet.getRange(targetRow, colMap[CONFIG.HEADERS.PAYMENT_ID]).setValue(paymentId);
          if (colMap[CONFIG.HEADERS.RECEIPT_SENT] && (receiptRes.sent || receiptRes.alreadySent)) {
            sheet.getRange(targetRow, colMap[CONFIG.HEADERS.RECEIPT_SENT]).setValue("SENT");
          }
          if (colMap[CONFIG.HEADERS.UPDATED_AT]) sheet.getRange(targetRow, colMap[CONFIG.HEADERS.UPDATED_AT]).setValue(new Date().toISOString());
          SpreadsheetApp.flush();
        }
      } catch (e) {
        console.warn("Webhook sheet update notice:", e);
      } finally {
        lock.releaseLock();
      }
    }

    return createJsonResponse({
      success: true,
      event: eventName,
      payment_id: paymentId,
      receipt_sent: receiptRes.sent || receiptRes.alreadySent
    });
  } catch (err) {
    return createJsonResponse({
      success: false,
      error: "Webhook processing error: " + (err.message || String(err))
    }, 500);
  }
}

/**
 * Generates and emails a branded PDF + HTML Bill Receipt to the participant strictly once
 * after Razorpay payment succeeds.
 */
function sendPaymentBillReceipt(data) {
  try {
    const email = String(data.customerEmail || "").trim();
    if (!email || email.indexOf("@") === -1) {
      return { sent: false, reason: "Missing customer email" };
    }

    const dedupeId = String(data.linkId || data.paymentId || data.referenceId || "").trim();
    const cacheKey = "rcpt_sent_" + dedupeId;
    const cache = CacheService.getScriptCache();
    const scriptProps = PropertiesService.getScriptProperties();

    // Idempotency guard: prevent duplicate receipt emails across multiple polls
    if (dedupeId) {
      if ((cache && cache.get(cacheKey)) || scriptProps.getProperty(cacheKey) === "1") {
        return { sent: false, alreadySent: true };
      }
    }

    const receiptNumber = "RCPT-" + (data.referenceId || dedupeId || String(Date.now())).replace(/^TT_/, "");
    const paidDate = data.paidAtEpoch ? new Date(Number(data.paidAtEpoch) * 1000) : new Date();
    const formattedDateIST = Utilities.formatDate(paidDate, "Asia/Kolkata", "dd MMM yyyy, hh:mm a 'IST'");
    const paymentMethodLabel = data.paymentMethod
      ? String(data.paymentMethod).toUpperCase()
      : "Razorpay Online";
    const amountFormatted = "₹" + Number(data.amountINR || CONFIG.AMOUNT_INR).toFixed(2);

    const receiptHtml = buildBillReceiptHtml({
      receiptNumber: receiptNumber,
      formattedDateIST: formattedDateIST,
      referenceId: data.referenceId || "-",
      paymentId: data.paymentId || data.linkId || "-",
      paymentLinkId: data.linkId || "-",
      paymentMethod: paymentMethodLabel,
      customerName: data.customerName || "Participant",
      customerEmail: email,
      customerPhone: data.customerPhone || "-",
      program: data.program || CONFIG.PRODUCT_NAME,
      webinarDate: data.webinarDate || "TBD",
      amountFormatted: amountFormatted
    });

    // Convert HTML bill receipt into a downloadable PDF attachment
    const pdfFileName = "Tirwin_Bill_Receipt_" + (data.referenceId || dedupeId || "Paid") + ".pdf";
    const pdfBlob = Utilities.newBlob(receiptHtml, MimeType.HTML, pdfFileName)
      .getAs(MimeType.PDF)
      .setName(pdfFileName);

    const subject = "Payment Bill Receipt (" + receiptNumber + ") — " + CONFIG.COMPANY.BRAND;
    const plainBody =
      "Dear " + (data.customerName || "Participant") + ",\n\n" +
      "Thank you for your payment with " + CONFIG.COMPANY.BRAND + ".\n" +
      "Your payment has been successfully verified via Razorpay.\n\n" +
      "Receipt No: " + receiptNumber + "\n" +
      "Razorpay Payment ID: " + (data.paymentId || data.linkId || "-") + "\n" +
      "Reference ID: " + (data.referenceId || "-") + "\n" +
      "Program: " + (data.program || CONFIG.PRODUCT_NAME) + "\n" +
      "Amount Paid: " + amountFormatted + "\n" +
      "Payment Method: " + paymentMethodLabel + "\n" +
      "Date: " + formattedDateIST + "\n" +
      "Status: PAID\n\n" +
      "Your official PDF bill receipt is attached to this email.\n\n" +
      "Warm regards,\n" +
      CONFIG.COMPANY.BRAND + "\n" +
      CONFIG.COMPANY.LEGAL_NAME + "\n" +
      CONFIG.COMPANY.EMAIL + " | " + CONFIG.COMPANY.PHONE;

    MailApp.sendEmail({
      to: email,
      subject: subject,
      body: plainBody,
      htmlBody: receiptHtml,
      name: CONFIG.COMPANY.BRAND + " Billing",
      replyTo: CONFIG.COMPANY.EMAIL,
      attachments: [pdfBlob]
    });

    // Mark as sent in Cache & Script Properties so future polls never re-send
    if (dedupeId) {
      if (cache) cache.put(cacheKey, "1", 21600); // 6 hours
      try {
        scriptProps.setProperty(cacheKey, "1");
      } catch (propErr) {}
    }

    return { sent: true, receiptNumber: receiptNumber };
  } catch (mailErr) {
    console.error("Bill receipt email error:", mailErr);
    return { sent: false, error: mailErr.message || String(mailErr) };
  }
}

/**
 * Escapes HTML special characters for safe receipt rendering
 */
function escapeReceiptHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Constructs a clean, print-ready HTML Bill Receipt (used for both Email Body & PDF Attachment)
 */
function buildBillReceiptHtml(r) {
  const e = escapeReceiptHtml;
  return (
    '<!DOCTYPE html><html><head><meta charset="UTF-8"><style>' +
    'body{font-family:Arial,Helvetica,sans-serif;color:#1F2937;background:#F7F8FA;margin:0;padding:24px;}' +
    '.sheet{max-width:680px;margin:0 auto;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;}' +
    '.header{background:#0B2046;color:#FFFFFF;padding:24px 28px;}' +
    '.brand{font-size:20px;font-weight:700;letter-spacing:0.5px;margin:0;}' +
    '.legal{font-size:11px;color:#D1D5DB;margin:4px 0 0 0;}' +
    '.badge{display:inline-block;margin-top:12px;background:#10B981;color:#FFFFFF;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;letter-spacing:0.6px;text-transform:uppercase;}' +
    '.body{padding:24px 28px;}' +
    '.meta-table{width:100%;border-collapse:collapse;margin-bottom:20px;font-size:13px;}' +
    '.meta-table td{padding:6px 0;vertical-align:top;}' +
    '.label{color:#6B7280;font-size:11px;text-transform:uppercase;letter-spacing:0.5px;display:block;margin-bottom:2px;}' +
    '.val{color:#0B2046;font-weight:700;font-size:13px;}' +
    '.items{width:100%;border-collapse:collapse;margin:16px 0 20px 0;font-size:13px;}' +
    '.items th{background:#F3F4F6;color:#0B2046;text-align:left;padding:10px 12px;font-size:11px;text-transform:uppercase;border-bottom:2px solid #C8860A;}' +
    '.items td{padding:12px;border-bottom:1px solid #E5E7EB;}' +
    '.right{text-align:right;}' +
    '.total-row td{background:#FDF3DC;font-weight:700;color:#0B2046;font-size:14px;border-top:2px solid #C8860A;border-bottom:none;}' +
    '.footer{background:#F9FAFB;padding:16px 28px;border-top:1px solid #E5E7EB;font-size:11px;color:#6B7280;line-height:1.6;}' +
    '</style></head><body>' +
    '<div class="sheet">' +
      '<div class="header">' +
        '<p class="brand">' + e(CONFIG.COMPANY.BRAND) + ' — OFFICIAL PAYMENT RECEIPT</p>' +
        '<p class="legal">' + e(CONFIG.COMPANY.LEGAL_NAME) + '</p>' +
        '<span class="badge">PAID VIA RAZORPAY</span>' +
      '</div>' +
      '<div class="body">' +
        '<table class="meta-table">' +
          '<tr>' +
            '<td style="width:55%;">' +
              '<span class="label">Billed To</span>' +
              '<div class="val">' + e(r.customerName) + '</div>' +
              '<div style="color:#4B5563;font-size:12px;margin-top:2px;">' + e(r.customerEmail) + '</div>' +
              '<div style="color:#4B5563;font-size:12px;">' + e(r.customerPhone) + '</div>' +
            '</td>' +
            '<td style="width:45%;text-align:right;">' +
              '<span class="label">Receipt Number</span>' +
              '<div class="val" style="font-family:monospace;">' + e(r.receiptNumber) + '</div>' +
              '<span class="label" style="margin-top:8px;">Payment Date</span>' +
              '<div style="color:#111827;font-size:12px;font-weight:600;">' + e(r.formattedDateIST) + '</div>' +
            '</td>' +
          '</tr>' +
        '</table>' +

        '<table class="items">' +
          '<thead><tr>' +
            '<th>Description</th>' +
            '<th class="right">Qty</th>' +
            '<th class="right">Amount (INR)</th>' +
          '</tr></thead>' +
          '<tbody>' +
            '<tr>' +
              '<td>' +
                '<div style="font-weight:700;color:#0B2046;">' + e(r.program) + '</div>' +
                '<div style="font-size:11px;color:#6B7280;margin-top:3px;">Registration / Workshop Enrollment Fee' + (r.webinarDate && r.webinarDate !== "TBD" ? ' • Batch: ' + e(r.webinarDate) : '') + '</div>' +
              '</td>' +
              '<td class="right">1</td>' +
              '<td class="right">' + e(r.amountFormatted) + '</td>' +
            '</tr>' +
            '<tr class="total-row">' +
              '<td colspan="2">Total Amount Paid</td>' +
              '<td class="right">' + e(r.amountFormatted) + '</td>' +
            '</tr>' +
          '</tbody>' +
        '</table>' +

        '<table class="meta-table" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:6px;">' +
          '<tr>' +
            '<td style="padding:10px 12px;"><span class="label">Razorpay Payment ID</span><span class="val" style="font-family:monospace;">' + e(r.paymentId) + '</span></td>' +
            '<td style="padding:10px 12px;"><span class="label">Reference ID</span><span class="val" style="font-family:monospace;">' + e(r.referenceId) + '</span></td>' +
            '<td style="padding:10px 12px;"><span class="label">Payment Method</span><span class="val">' + e(r.paymentMethod) + '</span></td>' +
          '</tr>' +
        '</table>' +
      '</div>' +
      '<div class="footer">' +
        '<strong>' + e(CONFIG.COMPANY.LEGAL_NAME) + '</strong><br>' +
        e(CONFIG.COMPANY.ADDRESS) + '<br>' +
        'Email: ' + e(CONFIG.COMPANY.EMAIL) + ' | Phone: ' + e(CONFIG.COMPANY.PHONE) + ' | Web: ' + e(CONFIG.COMPANY.WEBSITE) + '<br>' +
        '<em>This is a computer-generated payment bill receipt and does not require a physical signature.</em>' +
      '</div>' +
    '</div></body></html>'
  );
}

/**
 * Returns the target Google Spreadsheet:
 * 1. Active bound spreadsheet (if script is created via Extensions > Apps Script inside the Sheet)
 * 2. SPREADSHEET_ID in Script Properties
 * 3. Destination spreadsheet linked to CONFIG.ENROLL_FORM_PUBLIC_ID (if accessible)
 */
function getTargetSpreadsheet() {
  try {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
  } catch (e) {}

  const scriptProps = PropertiesService.getScriptProperties();
  const sheetId = scriptProps.getProperty("SPREADSHEET_ID");
  if (sheetId) {
    return SpreadsheetApp.openById(sheetId.trim());
  }

  throw new Error(
    "No bound Google Spreadsheet found. Either open your Google Sheet -> Extensions -> Apps Script, " +
    "or add SPREADSHEET_ID in Project Settings > Script Properties."
  );
}

/**
 * Helper to construct a clean JSON output with CORS compatibility
 */
function createJsonResponse(data, statusCode) {
  const output = ContentService.createTextOutput(JSON.stringify(data));
  output.setMimeType(ContentService.MimeType.JSON);
  return output;
}
