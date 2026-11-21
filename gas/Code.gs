/**
 * ==============================================================================
 * TIRWIN TALENT - RAZORPAY SINGLE-USE UPI QR CODE PAYMENT & GOOGLE SHEET BACKEND
 * ==============================================================================
 * 
 * Features:
 * 1. Generates single-use dynamic UPI QR codes via Razorpay Payments API.
 * 2. Hardcoded backend amount (₹500 = 50000 paise) preventing client tampering.
 * 3. 15-minute QR expiry with automated single_use close_by enforcement.
 * 4. Non-destructive Google Sheet extension: dynamically detects existing columns
 *    in Row 1 and appends missing payment tracking columns to the right.
 * 5. Concurrency control via LockService.
 * 6. Polling endpoint for real-time payment status verification and sheet updates.
 * 7. Zero secret exposure: RZP_KEY_ID & RZP_KEY_SECRET stored in Script Properties.
 * 8. CORS-friendly: responds with text/plain or application/json headers.
 * 
 * SETUP INSTRUCTIONS:
 * 1. Open Google Sheets -> Extensions -> Apps Script.
 * 2. Paste this entire file into Code.gs.
 * 3. Go to Project Settings (Gear icon) -> Script Properties -> Add:
 *    - RZP_KEY_ID      : Your Razorpay Key ID (rzp_test_... or rzp_live_...)
 *    - RZP_KEY_SECRET  : Your Razorpay Key Secret
 * 4. Click Deploy -> New deployment -> Select type: Web app
 *    - Execute as: Me (your email)
 *    - Who has access: Anyone
 * 5. Copy the generated Web App URL and update it in your frontend configuration.
 * ==============================================================================
 */

/**
 * Top-Level Configuration
 */
const CONFIG = {
  // Existing Google Form ID (Optional). If your sheet is linked to a Google Form,
  // you can provide the Form ID here. If left empty, direct sheet writing is used.
  FORM_ID: "1FAIpQLSewPLUL0NJJMrzLmcAVUwzNx7fMfL_7hbfqWI-8jix4Wkjumw",

  // Name of the sheet tab where user responses and payments are recorded
  SHEET_NAME: "Form Responses 1",

  // Fixed payment amount: ₹500 in paise (1 INR = 100 paise)
  AMOUNT_PAISE: 50000,
  AMOUNT_INR: 500,
  CURRENCY: "INR",

  // Product or Service name appearing on UPI payment screen
  PRODUCT_NAME: "Tirwin Talent Registration / Workshop Fee",

  // QR Code Expiry Time in Minutes
  QR_EXPIRY_MINUTES: 15,

  // Payment Tracking Columns to guarantee in the Google Sheet (Row 1)
  HEADERS: {
    REFERENCE_ID: "Reference ID",
    QR_ID: "QR ID",
    AMOUNT: "Amount (INR)",
    PAYMENT_STATUS: "Payment Status",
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
    CONFIG.HEADERS.QR_ID,
    CONFIG.HEADERS.AMOUNT,
    CONFIG.HEADERS.PAYMENT_STATUS,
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
 * Finds a row by scanning a column for a specific value
 */
function findRowIndexByColumnValue(sheet, colIndex, targetValue) {
  if (!colIndex || colIndex < 1 || !targetValue) return -1;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;

  const values = sheet.getRange(2, colIndex, lastRow - 1, 1).getValues();
  const searchStr = String(targetValue).trim();

  // Search from bottom up for faster match on recent submissions
  for (let r = values.length - 1; r >= 0; r--) {
    if (String(values[r][0]).trim() === searchStr) {
      return r + 2; // Convert array index to 1-based sheet row
    }
  }
  return -1;
}

/**
 * Handles POST requests:
 * 1. Validates user info (Name, Email, 10-digit Phone).
 * 2. Generates unique reference ID.
 * 3. Creates a single-use Razorpay UPI QR code with a 15-minute expiry.
 * 4. Records the registration and pending payment into Google Sheet under lock.
 * 5. Returns JSON response containing QR image URL and reference ID.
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

    // ─── ANTI-BOT & AUTOMATED SCRIPT SECURITY DEFENSES ──────────────────────────
    // 1. Honeypot Trap Check: Bots automatically fill all hidden fields
    const honeypot = String(payload.honeypot || payload._tt_bot_trap || "").trim();
    if (honeypot.length > 0) {
      console.warn("Security Alert: Automated bot honeypot triggered.");
      return createJsonResponse({
        success: false,
        error: "Security validation failed. Automated submissions are blocked."
      }, 403);
    }

    // 2. Human Velocity Verification: Rejects instant bot submissions (< 2000ms)
    const elapsedMs = Number(payload.elapsedMs || 0);
    if (elapsedMs > 0 && elapsedMs < 2000) {
      console.warn("Security Alert: Superhuman velocity detected (" + elapsedMs + "ms).");
      return createJsonResponse({
        success: false,
        error: "Submission rejected: Form was completed unnaturally fast. Automated bots are blocked."
      }, 403);
    }

    // 3. Rate Limiting & Duplicate Flood Throttling
    const phoneRaw = String(payload.mobile || payload.phone || "").trim();
    const phoneClean = phoneRaw.replace(/[^0-9]/g, "").slice(-10);
    const email = String(payload.email || "").trim().toLowerCase();

    const cache = CacheService.getScriptCache();
    if (cache && phoneClean) {
      const rateLimitKey = "rl_" + phoneClean;
      const currentAttempts = Number(cache.get(rateLimitKey) || 0);
      if (currentAttempts >= 5) {
        return createJsonResponse({
          success: false,
          error: "Rate limit exceeded. Please wait 10 minutes before submitting again."
        }, 429);
      }
      cache.put(rateLimitKey, String(currentAttempts + 1), 600); // 10 minutes

      const dupKey = "dup_" + phoneClean;
      if (cache.get(dupKey)) {
        return createJsonResponse({
          success: false,
          error: "Duplicate submission detected. Please wait 2 minutes before submitting again."
        }, 429);
      }
      cache.put(dupKey, "1", 120); // 2 minutes duplicate cooldown
    }
    // ─────────────────────────────────────────────────────────────────────────────

    // Validate fields
    const firstName = String(payload.firstName || "").trim();
    const lastName = String(payload.lastName || "").trim();
    const fullName = String(payload.name || (firstName + " " + lastName)).trim();

    const employment = String(payload.employment || "Corporate").trim();
    const jobTitle = String(payload.jobTitle || "").trim();
    const program = String(payload.program || "Logistics Training Program").trim();
    const webinarDate = String(payload.webinarDate || "TBD").trim();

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
    const referenceId = "TT_" + timestampMs + "_" + randomSuffix;

    // Calculate 15-minute expiry Unix timestamp (in seconds)
    const nowEpochSeconds = Math.floor(timestampMs / 1000);
    const closeByEpochSeconds = nowEpochSeconds + (CONFIG.QR_EXPIRY_MINUTES * 60);

    // Fetch Razorpay credentials
    const { keyId, keySecret } = getRazorpayCredentials();

    // Call Razorpay API to generate Single-Use UPI QR Code
    const rzpUrl = "https://api.razorpay.com/v1/payments/qr_codes";
    const rzpPayload = {
      type: "upi_qr",
      name: CONFIG.PRODUCT_NAME,
      usage: "single_use",
      fixed_amount: true,
      payment_amount: CONFIG.AMOUNT_PAISE, // ₹500 in paise
      description: "Registration Fee: " + program + " [Ref: " + referenceId + "]",
      close_by: closeByEpochSeconds,
      notes: {
        reference_id: referenceId,
        full_name: fullName,
        email: email,
        phone: phoneClean,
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

    if (rzpStatusCode < 200 || rzpStatusCode >= 300 || !rzpResponse.id) {
      const errorMsg = (rzpResponse.error && rzpResponse.error.description) 
        ? rzpResponse.error.description 
        : "Failed to create Razorpay QR code.";
      return createJsonResponse({ success: false, error: errorMsg }, 502);
    }

    const qrId = rzpResponse.id;
    const imageUrl = rzpResponse.image_url;

    // Acquire ScriptLock for safe Google Sheet concurrency
    const lock = LockService.getScriptLock();
    const hasLock = lock.tryLock(30000); // Wait up to 30s
    if (!hasLock) {
      return createJsonResponse({
        success: false,
        error: "System busy. Please try generating the QR code again in a moment."
      }, 503);
    }

    try {
      const spreadsheet = getTargetSpreadsheet();
      let sheet = spreadsheet.getSheetByName(CONFIG.SHEET_NAME);
      if (!sheet) {
        // Fallback to active/first sheet if named tab doesn't exist
        sheet = spreadsheet.getSheets()[0];
      }

      const colMap = ensurePaymentColumns(sheet);

      // Check if native Google Form submission is requested and valid
      let submittedViaForm = false;
      if (CONFIG.FORM_ID && CONFIG.FORM_ID !== "YOUR_EXISTING_FORM_ID") {
        try {
          const form = FormApp.openById(CONFIG.FORM_ID);
          if (form) {
            // Note: If you map specific Form item IDs, FormApp can submit here.
            submittedViaForm = false; // default to safe direct sheet write
          }
        } catch (fErr) {
          // FormApp access error; proceed with direct sheet write
          submittedViaForm = false;
        }
      }

      // Record data directly into the linked sheet
      const newRowNumber = sheet.getLastRow() + 1;
      const lastCol = sheet.getLastColumn();
      const rowData = new Array(lastCol).fill("");

      // Map standard form fields based on existing header names
      const headerNames = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      for (let c = 0; c < headerNames.length; c++) {
        const h = String(headerNames[c]).trim().toLowerCase();
        if (h.includes("timestamp")) {
          rowData[c] = new Date();
        } else if (h.includes("first name")) {
          rowData[c] = firstName;
        } else if (h.includes("last name")) {
          rowData[c] = lastName;
        } else if (h.includes("name") && !h.includes("first") && !h.includes("last")) {
          rowData[c] = fullName;
        } else if (h.includes("email")) {
          rowData[c] = email;
        } else if (h.includes("mobile") || h.includes("phone")) {
          rowData[c] = phoneClean;
        } else if (h.includes("employment")) {
          rowData[c] = employment;
        } else if (h.includes("job") || h.includes("title") || h.includes("role") || h.includes("program")) {
          rowData[c] = jobTitle ? (jobTitle + " [" + program + "]") : program;
        }
      }

      // Write verified payment tracking columns
      const refCol = colMap[CONFIG.HEADERS.REFERENCE_ID];
      const qrCol = colMap[CONFIG.HEADERS.QR_ID];
      const amtCol = colMap[CONFIG.HEADERS.AMOUNT];
      const statusCol = colMap[CONFIG.HEADERS.PAYMENT_STATUS];
      const updatedCol = colMap[CONFIG.HEADERS.UPDATED_AT];

      if (refCol) rowData[refCol - 1] = referenceId;
      if (qrCol) rowData[qrCol - 1] = qrId;
      if (amtCol) rowData[amtCol - 1] = CONFIG.AMOUNT_INR;
      if (statusCol) rowData[statusCol - 1] = "PENDING";
      if (updatedCol) rowData[updatedCol - 1] = new Date().toISOString();

      sheet.getRange(newRowNumber, 1, 1, rowData.length).setValues([rowData]);

    } finally {
      lock.releaseLock();
    }

    return createJsonResponse({
      success: true,
      qr_id: qrId,
      image_url: imageUrl,
      reference_id: referenceId,
      close_by: closeByEpochSeconds,
      amount: CONFIG.AMOUNT_INR,
      product_name: CONFIG.PRODUCT_NAME
    });

  } catch (err) {
    return createJsonResponse({
      success: false,
      error: "An unexpected error occurred while processing your request: " + (err.message || String(err))
    }, 500);
  }
}

/**
 * Handles GET requests:
 * Polling endpoint for checking payment status by ?qr_id=<qr_id>
 */
function doGet(e) {
  try {
    const qrId = e && e.parameter ? e.parameter.qr_id : null;

    if (!qrId) {
      return createJsonResponse({
        success: false,
        error: "Missing required parameter: qr_id"
      }, 400);
    }

    const { keyId, keySecret } = getRazorpayCredentials();

    // Call Razorpay API to fetch current QR Code status
    const rzpUrl = "https://api.razorpay.com/v1/payments/qr_codes/" + encodeURIComponent(qrId);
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
        error: "Unable to verify QR status with payment gateway."
      }, 502);
    }

    let status = "PENDING";
    const paymentsCount = rzpData.payments_count_received || 0;
    const rzpStatus = rzpData.status; // 'active' or 'closed'
    const closeReason = rzpData.close_reason; // 'paid', 'expired', or 'manually_closed'

    if (paymentsCount > 0 || (rzpStatus === "closed" && closeReason === "paid")) {
      status = "PAID";
    } else if (rzpStatus === "closed") {
      status = "EXPIRED";
    } else {
      // Check if past close_by timestamp
      const nowEpoch = Math.floor(Date.now() / 1000);
      if (rzpData.close_by && nowEpoch > rzpData.close_by) {
        status = "EXPIRED";
      } else {
        status = "PENDING";
      }
    }

    const referenceId = (rzpData.notes && rzpData.notes.reference_id) ? rzpData.notes.reference_id : "";

    // If status transitioned to PAID or EXPIRED, update the Google Sheet under Lock
    if (status === "PAID" || status === "EXPIRED") {
      const lock = LockService.getScriptLock();
      if (lock.tryLock(20000)) {
        try {
          const spreadsheet = getTargetSpreadsheet();
          let sheet = spreadsheet.getSheetByName(CONFIG.SHEET_NAME);
          if (!sheet) sheet = spreadsheet.getSheets()[0];

          const colMap = ensurePaymentColumns(sheet);
          const qrCol = colMap[CONFIG.HEADERS.QR_ID];
          const refCol = colMap[CONFIG.HEADERS.REFERENCE_ID];
          const statusCol = colMap[CONFIG.HEADERS.PAYMENT_STATUS];
          const updatedCol = colMap[CONFIG.HEADERS.UPDATED_AT];

          let targetRow = -1;
          if (qrCol) {
            targetRow = findRowIndexByColumnValue(sheet, qrCol, qrId);
          }
          if (targetRow === -1 && refCol && referenceId) {
            targetRow = findRowIndexByColumnValue(sheet, refCol, referenceId);
          }

          if (targetRow > 1) {
            const currentStatus = String(sheet.getRange(targetRow, statusCol).getValue()).trim();
            // Don't overwrite PAID with EXPIRED
            if (currentStatus !== "PAID" || status === "PAID") {
              if (statusCol) sheet.getRange(targetRow, statusCol).setValue(status);
              if (updatedCol) sheet.getRange(targetRow, updatedCol).setValue(new Date().toISOString());
            }
          }
        } catch (sheetErr) {
          // Log sheet update error internally, but do not fail the user's status poll
          console.error("Sheet update error:", sheetErr);
        } finally {
          lock.releaseLock();
        }
      }
    }

    return createJsonResponse({
      success: true,
      status: status,
      reference_id: referenceId,
      qr_id: qrId,
      payments_count: paymentsCount,
      amount: CONFIG.AMOUNT_INR
    });

  } catch (err) {
    return createJsonResponse({
      success: false,
      error: "Status check failed: " + (err.message || String(err))
    }, 500);
  }
}

/**
 * Returns the target Google Spreadsheet
 */
function getTargetSpreadsheet() {
  try {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
  } catch (e) {}

  // If running as standalone script, check for SPREADSHEET_ID in Script Properties
  const sheetId = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  if (sheetId) {
    return SpreadsheetApp.openById(sheetId);
  }

  throw new Error("No active Google Spreadsheet found. Ensure the script is bound to your sheet or set SPREADSHEET_ID in Script Properties.");
}

/**
 * Helper to construct a clean JSON output with CORS compatibility
 */
function createJsonResponse(data, statusCode) {
  const output = ContentService.createTextOutput(JSON.stringify(data));
  output.setMimeType(ContentService.MimeType.JSON);
  return output;
}
