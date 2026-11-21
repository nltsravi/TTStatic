# Razorpay Single-Use UPI QR Code Integration & Google Sheets Guide

This document provides complete instructions for configuring, deploying, testing, and maintaining the **Razorpay Single-Use UPI QR Code** instant payment workflow for **Tirwin Talent** (`tirwintalent.com`).

---

## 1. Architectural Overview

```
[ User Browser / Static Site ]
       │
       ▼ (POST text/plain;charset=utf-8) [Bypasses CORS preflight]
[ Google Apps Script Web App (gas/Code.gs) ]
  ├── 1. Fetches RZP_KEY_ID & RZP_KEY_SECRET from Script Properties (Zero frontend exposure)
  ├── 2. Generates Unique Reference ID (TT_<timestamp>_<random4>)
  ├── 3. Calls Razorpay API: POST https://api.razorpay.com/v1/payments/qr_codes
  │      - type: "upi_qr", usage: "single_use", fixed_amount: true
  │      - payment_amount: 50000 (₹500 hardcoded in paise on backend)
  │      - close_by: 15 minutes from creation
  ├── 4. Acquires LockService.getScriptLock()
  ├── 5. Non-destructively extends Row 1 of Google Sheet:
  │      Appends: [Reference ID, QR ID, Amount (INR), Payment Status="PENDING", Updated At]
  └── 6. Returns JSON: { success: true, qr_id, image_url, reference_id, close_by }

[ Browser in QR_PAYMENT State ]
  ├── Displays dynamic QR code image & 15-minute live countdown timer
  ├── Polls GAS every 5s: GET ?qr_id=<qr_id>
  └── Allows manual click: "I've Paid — Check Status"

[ Payment Verification ]
  ├── User scans & completes payment via GPay / PhonePe / Paytm / BHIM
  ├── GAS calls Razorpay API: GET https://api.razorpay.com/v1/payments/qr_codes/<qr_id>
  ├── Identifies status: PAID (or EXPIRED upon 15-minute close_by)
  ├── Updates Google Sheet row: Payment Status = "PAID"
  └── Browser transitions to SUCCESS state with participant confirmation receipt
```

---

## 2. Prerequisites

1. **Razorpay Merchant Account**: Access to [dashboard.razorpay.com](https://dashboard.razorpay.com).
2. **Linked Google Sheet**: The Google Sheet storing registration responses.
3. **Google Apps Script**: Available directly via **Extensions > Apps Script** in your Google Sheet.

---

## 3. Google Apps Script Setup (`gas/Code.gs`)

### Step 3.1: Open Apps Script
1. Open your Google Sheet that collects registrations.
2. In the top menu, navigate to **Extensions > Apps Script**.
3. Rename the project to **Tirwin Talent Razorpay Payment Engine**.

### Step 3.2: Paste Backend Code
1. Open `Code.gs` in the editor.
2. Replace all existing contents with the full contents of [`gas/Code.gs`](file:///Users/ravij/AntiGravityProjects/TTStatic/gas/Code.gs).

### Step 3.3: Set Script Properties (Secrets)
**Never put your API Key Secret in frontend code or Git.** Apps Script securely manages secrets in **Script Properties**:

1. In the Apps Script left sidebar, click the **Project Settings** (Gear icon ⚙️).
2. Scroll down to **Script Properties** and click **Edit script properties**.
3. Add the following key-value pairs:

| Property | Value | Description |
| :--- | :--- | :--- |
| `RZP_KEY_ID` | `rzp_test_...` or `rzp_live_...` | Razorpay Key ID from Dashboard |
| `RZP_KEY_SECRET` | `your_razorpay_secret` | Razorpay Key Secret from Dashboard |
| `SPREADSHEET_ID` | *(Optional)* | Only needed if running standalone script |

4. Click **Save script properties**.

### Step 3.4: Verify Configuration in `Code.gs`
Review the top-level `CONFIG` object in `Code.gs`:
```javascript
const CONFIG = {
  FORM_ID: "1FAIpQLSewPLUL0NJJMrzLmcAVUwzNx7fMfL_7hbfqWI-8jix4Wkjumw",
  SHEET_NAME: "Form Responses 1", // Tab name in your Google Sheet
  AMOUNT_PAISE: 50000,            // ₹500 in paise (tamper-proof)
  AMOUNT_INR: 500,
  CURRENCY: "INR",
  PRODUCT_NAME: "Tirwin Talent Registration / Workshop Fee",
  QR_EXPIRY_MINUTES: 15,          // Single-use QR expiry
  HEADERS: {
    REFERENCE_ID: "Reference ID",
    QR_ID: "QR ID",
    AMOUNT: "Amount (INR)",
    PAYMENT_STATUS: "Payment Status",
    UPDATED_AT: "Updated At"
  }
};
```

---

## 4. Google Sheet Non-Destructive Extension

You do **not** need to manually alter your existing Google Sheet or form response columns.

`ensurePaymentColumns(sheet)` automatically:
1. Reads all column header names in Row 1.
2. Identifies any missing headers from the required list:
   - `Reference ID`
   - `QR ID`
   - `Amount (INR)`
   - `Payment Status`
   - `Updated At`
3. Dynamically appends any missing columns to the far right of Row 1 with clean background formatting.
4. Preserves all existing columns, form submission orders, timestamps, and row data without modification.

---

## 5. Deploying the Web App

1. In the Apps Script editor, click the blue **Deploy** button at the top right and select **New deployment**.
2. Click the gear icon next to "Select type" and choose **Web app**.
3. Configure the deployment settings:
   - **Description**: `Tirwin Talent Razorpay UPI QR v1`
   - **Execute as**: `Me (<your-google-account>)`
   - **Who has access**: `Anyone` *(Crucial so the website can communicate with it)*
4. Click **Deploy**.
5. If prompted, click **Authorize access**, log in with your Google account, and proceed through the authorization prompt.
6. Copy the **Web App URL** (e.g. `https://script.google.com/macros/s/AKfycb.../exec`).

---

## 6. Frontend Integration

### Step 6.1: Update Environment Variables
In the website repository:
1. Edit `.env.production` and `.env.development`:
   ```bash
   NEXT_PUBLIC_GOOGLE_SCRIPT_URL="https://script.google.com/macros/s/YOUR_DEPLOYED_URL/exec"
   ```

### Step 6.2: Modular Vanilla JS File
The modular client [`public/js/razorpay-payment.js`](file:///Users/ravij/AntiGravityProjects/TTStatic/public/js/razorpay-payment.js) has the URL configuration at the top:
```javascript
const GAS_WEB_APP_URL = "https://script.google.com/macros/s/YOUR_DEPLOYED_URL/exec";
```

### Step 6.3: Standalone HTML Page
A drop-in standalone registration and payment page is provided at [`public/register.html`](file:///Users/ravij/AntiGravityProjects/TTStatic/public/register.html) using scoped styles from [`public/css/razorpay-payment.css`](file:///Users/ravij/AntiGravityProjects/TTStatic/public/css/razorpay-payment.css).

---

## 7. Testing: Test Mode vs. Live Mode

### Testing in Test Mode
1. In Razorpay Dashboard, toggle the switch in the top header to **Test Mode**.
2. Go to **Account & Settings > API Keys** and generate a Test Key (`rzp_test_...`).
3. Set `RZP_KEY_ID` to `rzp_test_...` and `RZP_KEY_SECRET` in Google Apps Script properties.
4. Deploy a new version of the Web App.
5. On the registration page, enter test details:
   - Name: `Rahul Sharma`
   - Email: `rahul@example.com`
   - Phone: `9876543210`
6. Click **Proceed to Pay ₹500 via UPI QR**.
7. Observe the transition through all 5 states:
   - **Form State**: Validates 10-digit Indian mobile and email.
   - **Loading State**: Displays spinner during QR creation.
   - **QR Payment State**: Shows Razorpay QR code, reference ID (`TT_...`), and 15-minute countdown timer.
   - **Status Check**: Click "I've Paid — Check Status" or let the 5-second polling verify payment.
   - **Google Sheet**: Check your sheet to verify the row contains `PENDING` initially.

### Switching to Live Mode
1. In Razorpay Dashboard, toggle to **Live Mode**.
2. Go to **Account & Settings > API Keys** and copy your Live Key (`rzp_live_...`).
3. Update `RZP_KEY_ID` and `RZP_KEY_SECRET` in Google Apps Script **Project Settings > Script Properties**.
4. Real UPI transfers scanned with Google Pay, PhonePe, Paytm, or BHIM will now be automatically recognized and confirmed within 5 seconds!

---

## 8. Verification & Troubleshooting

### Q: Why do we use `Content-Type: text/plain;charset=utf-8` on frontend POST?
**A:** Sending standard `application/json` causes modern browsers to issue an HTTP `OPTIONS` preflight request. Google Apps Script Web Apps do not natively support CORS preflights. Sending `text/plain` bypasses the preflight while Apps Script safely parses the JSON body via `JSON.parse(e.postData.contents)`.

### Q: What happens if a user abandons payment?
**A:** Single-use QR codes automatically expire after 15 minutes (`close_by` Unix timestamp). When queried after expiration, Razorpay returns status `closed`. Apps Script updates the Google Sheet status to `EXPIRED` and the UI invites the user to generate a fresh QR code without losing their entered information.

### Q: Can a client manipulate the ₹500 payment amount?
**A:** No. The amount (`50000` paise = ₹500) is strictly hardcoded in `CONFIG.AMOUNT_PAISE` inside `gas/Code.gs`. The frontend only sends user contact details; Razorpay generates the QR code strictly using the server-side configured fee.
