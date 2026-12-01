"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  CheckCircle2,
  Loader2,
  AlertCircle,
  BookOpen,
  Calendar,
  Clock,
  Copy,
  Check,
  RotateCcw,
  ShieldCheck,
  ArrowRight,
  ExternalLink,
  Lock,
  X,
  CreditCard
} from "lucide-react";
import { initializeBotProtection, validateHumanSubmission } from "@/lib/bot-security";

const PROGRAM_DETAILS: Record<string, { title: string; fee?: string }> = {
  "operational-logistics-fast-track": {
    title: "Operational Logistics Fast-Track Certificate",
    fee: "₹3,499"
  },
  "logistics-career-compass": {
    title: "Logistics Career Compass",
    fee: "From ₹15,950"
  },
  "mastering-conflict-negotiation": {
    title: "Mastering Conflict & Negotiation",
    fee: "From ₹25,000 + GST"
  },
  "conflict-negotiation": {
    title: "Mastering Conflict and Negotiation",
    fee: "₹999"
  }
};

// Fallback Google Apps Script URL if environment variable is not defined
const DEFAULT_GAS_URL = "https://script.google.com/macros/s/AKfycby6jCb70XkuyzSQ-ZyWREiT35HBt59ROpN6JyuuZbecPPhChxlwZ0h3Vp9tBA6kdM9s/exec";

// Payment amount in INR (₹1 for test payment verification)
const PAYMENT_AMOUNT_INR = 1;

type UIState = "FORM" | "LOADING" | "PAYMENT_MODAL" | "SUCCESS" | "EXPIRED" | "ERROR";

interface PaymentLinkData {
  payment_link_id: string;
  payment_url: string;
  reference_id: string;
  payment_id?: string;
  payment_method?: string;
  receipt_sent?: boolean;
  expire_by?: number;
  amount?: number;
  product_name?: string;
}

export default function RegistrationForm() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const formParam = searchParams.get("form");
  const isInterestForm = formParam === "interested";
  const programId = searchParams.get("program") || "";
  const batchParam = searchParams.get("batch") || "";

  const programInfo = useMemo(
    () => (programId ? PROGRAM_DETAILS[programId] || { title: programId.replace(/-/g, " ") } : null),
    [programId]
  );
  const gasUrl = process.env.NEXT_PUBLIC_GOOGLE_SCRIPT_URL || DEFAULT_GAS_URL;

  // State Management
  const [uiState, setUiState] = useState<UIState>("FORM");
  const [error, setError] = useState("");
  const [paymentData, setPaymentData] = useState<PaymentLinkData | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isIframeLoading, setIsIframeLoading] = useState(true);
  const [remainingSeconds, setRemainingSeconds] = useState(20 * 60); // 20 mins
  const [isCopied, setIsCopied] = useState(false);
  const [isManualChecking, setIsManualChecking] = useState(false);

  // Anti-Bot Security State & Interaction Tracking
  const mountedAtRef = useRef<number>(0);
  const interactionCountRef = useRef<number>(0);
  const [botTrap, setBotTrap] = useState("");

  useEffect(() => {
    mountedAtRef.current = Date.now();
    const cleanup = initializeBotProtection(() => {
      interactionCountRef.current += 1;
    });
    return cleanup;
  }, []);

  // Form Fields
  const [formData, setFormData] = useState({
    firstName: "",
    lastName: "",
    email: "",
    mobile: "",
    companyName: "",
    employment: "Corporate",
    jobTitle: "",
    webinarDate: batchParam || (programId === "operational-logistics-fast-track" ? "Option A: Nov 18 & Nov 19 (4:00 PM – 7:00 PM IST)" : "TBD"),
    expectations: "",
    interestedIn: programId || "",
    iAgree: true
  });

  // Polling & Timer Refs
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const timerIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const isPollInFlightRef = useRef<boolean>(false);
  const activePaymentRef = useRef<{ linkId: string; referenceId: string } | null>(null);

  useEffect(() => {
    if (batchParam) {
      setFormData(prev => ({ ...prev, webinarDate: batchParam }));
    }
  }, [batchParam]);

  // Clean up all intervals on unmount
  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    };
  }, []);

  const clearTimers = useCallback(() => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    isPollInFlightRef.current = false;
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value, type } = e.target;
    const checked = (e.target as HTMLInputElement).checked;
    setFormData(prev => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value
    }));
  };

  const handleTabSwitch = (type: "enroll" | "interested") => {
    clearTimers();
    setIsModalOpen(false);
    setUiState("FORM");
    setError("");
    const params = new URLSearchParams(searchParams.toString());
    params.set("form", type);
    router.replace(`/user-registration?${params.toString()}`);
  };

  /**
   * Normalize employment status to match the Enrollment Google Form's allowed radio options:
   * ("Corporate", "Self Employed", "Student")
   */
  const normalizeEmploymentForGoogleForm = (empRaw: string) => {
    const lower = (empRaw || "Corporate").toLowerCase();
    if (lower.includes("corporate")) return "Corporate";
    if (lower.includes("self") || lower.includes("independent") || lower.includes("consultant")) {
      return "Self Employed";
    }
    if (lower.includes("student") || lower.includes("fresher")) return "Student";
    return "Corporate";
  };

  /**
   * Submit User Details directly to the Enrollment Google Form (1FAIpQLSewPLUL0NJJMrzLmcAVUwzNx7fMfL_7hbfqWI-8jix4Wkjumw)
   * so that the linked Google Sheet ("Form Responses 1") always receives the user's details immediately.
   */
  const submitEnrollmentToGoogleForm = useCallback(async (statusLabel: string, refId: string, linkId?: string) => {
    const programDisplayName = programInfo?.title || formData.interestedIn || programId || "Logistics Training Program";
    const cleanedMobile = formData.mobile.replace(/[^0-9]/g, "");

    const jobWithProgram = [
      formData.jobTitle || "Enrolled Participant",
      programDisplayName ? `[${programDisplayName}]` : "",
      formData.webinarDate && formData.webinarDate !== "TBD" ? `[${formData.webinarDate}]` : ""
    ].filter(Boolean).join(" ");

    const transactionField = [
      statusLabel,
      refId ? `Ref: ${refId}` : "",
      linkId ? `Link: ${linkId}` : ""
    ].filter(Boolean).join(" | ");

    // Enrollment Google Form Endpoint (linked to Form Responses 1 sheet)
    const enrollGoogleFormUrl = "https://docs.google.com/forms/d/e/1FAIpQLSewPLUL0NJJMrzLmcAVUwzNx7fMfL_7hbfqWI-8jix4Wkjumw/formResponse";
    const enrollGFormData = new URLSearchParams();
    enrollGFormData.append("entry.1722455060", formData.firstName.trim());
    enrollGFormData.append("entry.83990205", formData.lastName.trim());
    enrollGFormData.append("entry.1241286254", formData.email.trim());
    enrollGFormData.append("entry.358208186", cleanedMobile);
    enrollGFormData.append("entry.1175485496", normalizeEmploymentForGoogleForm(formData.employment));
    enrollGFormData.append("entry.1964795572", jobWithProgram);
    // Required radio field on Enrollment Form: Webinar Session Date must be "TBD"
    enrollGFormData.append("entry.1514514414", "TBD");
    // Required text field on Enrollment Form: Transaction number / payment reference
    enrollGFormData.append("entry.688307402", transactionField);
    // Required checkbox field on Enrollment Form: Terms & Conditions agreement
    enrollGFormData.append("entry.220571170", "I Agree");

    try {
      await fetch(enrollGoogleFormUrl, {
        method: "POST",
        mode: "no-cors",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: enrollGFormData.toString()
      });
    } catch (err) {
      console.warn("Google Form enrollment sync notice:", err);
    }
  }, [formData, programId, programInfo]);

  /**
   * Status Polling logic (doGet?payment_link_id=...)
   */
  const checkStatus = useCallback(async (linkId: string, isManual = false) => {
    if (!isManual && isPollInFlightRef.current) return;
    isPollInFlightRef.current = true;

    try {
      const response = await fetch(
        `${gasUrl}?payment_link_id=${encodeURIComponent(linkId)}&qr_id=${encodeURIComponent(linkId)}&_t=${Date.now()}`,
        { cache: "no-store" }
      );
      const data = await response.json();

      if (!data.success) {
        if (isManual) {
          alert(data.error || "Verification in progress. If paid, please allow a few seconds for bank clearing.");
        }
        return;
      }

      if (data.status === "PAID") {
        clearTimers();
        const paidAmount = data.amount || PAYMENT_AMOUNT_INR;
        const verifiedRefId = data.reference_id || activePaymentRef.current?.referenceId || "TT_PAID";
        activePaymentRef.current = null;
        // Save Razorpay payment_id, method & receipt_sent flag for display on the success screen
        setPaymentData(prev => prev ? {
          ...prev,
          amount: paidAmount,
          payment_id: data.payment_id || prev.payment_id,
          payment_method: data.payment_method || prev.payment_method,
          receipt_sent: Boolean(data.receipt_sent)
        } : prev);
        // Automatically close the modal window and refresh form view to success page
        setIsModalOpen(false);
        setUiState("SUCCESS");
        submitEnrollmentToGoogleForm(
          `PAID (₹${paidAmount} Verified)`,
          verifiedRefId,
          data.payment_id ? `${linkId} | PayID: ${data.payment_id}` : linkId
        );
      } else if (data.status === "EXPIRED") {
        clearTimers();
        activePaymentRef.current = null;
        setIsModalOpen(false);
        setUiState("EXPIRED");
        setError("This Razorpay payment link has expired. Please generate a new payment link.");
      } else if (isManual) {
        alert("Payment is still pending. Once you complete the payment in the Razorpay window, this modal will automatically close and take you to the confirmation page.");
      }
    } catch (err) {
      console.warn("Status check poll error:", err);
      if (isManual) {
        alert("Unable to reach verification service right now. Auto-check is running every 4 seconds.");
      }
    } finally {
      isPollInFlightRef.current = false;
    }
  }, [gasUrl, clearTimers, submitEnrollmentToGoogleForm]);

  // Immediately re-verify status when user returns to this tab after completing payment in UPI app / bank popup
  useEffect(() => {
    if (!isModalOpen) return;
    const handleReturnFocus = () => {
      if (document.visibilityState === "visible" && activePaymentRef.current?.linkId) {
        checkStatus(activePaymentRef.current.linkId, false);
      }
    };
    window.addEventListener("focus", handleReturnFocus);
    document.addEventListener("visibilitychange", handleReturnFocus);
    return () => {
      window.removeEventListener("focus", handleReturnFocus);
      document.removeEventListener("visibilitychange", handleReturnFocus);
    };
  }, [isModalOpen, checkStatus]);

  /**
   * Start Countdown Timer
   */
  const startCountdown = useCallback((expirySeconds = 20 * 60) => {
    setRemainingSeconds(expirySeconds);
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);

    timerIntervalRef.current = setInterval(() => {
      setRemainingSeconds(prev => {
        if (prev <= 1) {
          clearTimers();
          setIsModalOpen(false);
          setUiState("EXPIRED");
          setError("Your payment session has expired. No funds were deducted.");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, [clearTimers]);

  /**
   * Start 4-second automatic polling
   */
  const startPolling = useCallback((linkId: string) => {
    if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    pollIntervalRef.current = setInterval(() => {
      checkStatus(linkId, false);
    }, 4000);
  }, [checkStatus]);

  /**
   * Main Submit Handler (Pay Now)
   */
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    // ─── ANTI-BOT SECURITY VERIFICATION ──────────────────────────────────────────
    const securityCheck = validateHumanSubmission({
      mountedAt: mountedAtRef.current,
      firstInteractionAt: null,
      interactionCount: interactionCountRef.current,
      honeypotValue: botTrap
    });

    if (!securityCheck.isValid) {
      setError(securityCheck.error || "Automated submission blocked by anti-bot security filter.");
      return;
    }

    const securityPayload = securityCheck.payload || {
      securityToken: "HUMAN_VERIFIED",
      elapsedMs: Date.now() - mountedAtRef.current,
      interactionCount: interactionCountRef.current,
      timestamp: Date.now(),
      honeypot: ""
    };
    // ─────────────────────────────────────────────────────────────────────────────

    // Validate T&C
    if (!formData.iAgree) {
      setError("You must agree to the Terms & Conditions, Privacy Policy & Pricing Policy.");
      return;
    }

    // Validate 10-digit Indian Mobile Number
    const cleanedMobile = formData.mobile.replace(/[^0-9]/g, "");
    const indianMobileRegex = /^[6-9]\d{9}$/;
    if (!indianMobileRegex.test(cleanedMobile)) {
      setError("Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9).");
      return;
    }

    // Validate Email
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(formData.email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }

    const programDisplayName = programInfo?.title || formData.interestedIn || programId || "Logistics Training Program";

    // ─── INTEREST FORM (NON-PAYMENT) FLOW ──────────────────────────────────────────
    if (isInterestForm) {
      setUiState("LOADING");
      const companyAndProgramDetails = [
        formData.companyName,
        programDisplayName ? `[Program: ${programDisplayName}]` : "",
        formData.webinarDate && formData.webinarDate !== "TBD" ? `[Batch: ${formData.webinarDate}]` : ""
      ].filter(Boolean).join(" ");

      // 1. Google Form direct submit
      const googleFormActionUrl = "https://docs.google.com/forms/d/e/1FAIpQLScyXokqpJhx1NGi6Xc-sC_9HFUlc3RN_6laRttKWCcowCqWXw/formResponse";
      const gformData = new URLSearchParams();
      gformData.append("entry.1722455060", formData.firstName);
      gformData.append("entry.83990205", formData.lastName);
      gformData.append("entry.1241286254", formData.email);
      gformData.append("entry.358208186", cleanedMobile);
      gformData.append("entry.1964795572", companyAndProgramDetails || programDisplayName || "Interested Prospect");
      gformData.append("entry.1177480067", "I Agree");

      try {
        await fetch(googleFormActionUrl, {
          method: "POST",
          mode: "no-cors",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: gformData.toString()
        });
      } catch (err) {
        console.warn("Interest Google Form post error:", err);
      }

      // 2. Google Apps Script backup
      if (gasUrl) {
        try {
          await fetch(gasUrl, {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify({
              formType: "interest",
              firstName: formData.firstName,
              lastName: formData.lastName,
              email: formData.email,
              mobile: cleanedMobile,
              companyName: companyAndProgramDetails,
              program: programDisplayName,
              webinarDate: formData.webinarDate,
              iAgree: true,
              elapsedMs: securityPayload.elapsedMs,
              securityToken: securityPayload.securityToken,
              honeypot: securityPayload.honeypot
            })
          });
        } catch (err) {
          console.warn("Apps script backup notice:", err);
        }
      }

      setUiState("SUCCESS");
      return;
    }

    // ─── ENROLLMENT FLOW (RAZORPAY PAYMENT LINK IN MODAL) ────────────────────────
    setUiState("LOADING");

    try {
      // POST user details to Google Apps Script Web App to generate secure Razorpay Payment Link
      const response = await fetch(gasUrl, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify({
          formType: "enroll",
          firstName: formData.firstName.trim(),
          lastName: formData.lastName.trim(),
          name: `${formData.firstName} ${formData.lastName}`.trim(),
          email: formData.email.trim(),
          mobile: cleanedMobile,
          phone: cleanedMobile,
          amount: PAYMENT_AMOUNT_INR,
          employment: formData.employment,
          jobTitle: formData.jobTitle,
          program: programDisplayName,
          webinarDate: formData.webinarDate,
          elapsedMs: securityPayload.elapsedMs,
          securityToken: securityPayload.securityToken,
          honeypot: securityPayload.honeypot
        })
      });

      const result = await response.json();

      const linkId = result.payment_link_id || result.qr_id;
      const linkUrl = result.payment_url || result.short_url || result.image_url;

      if (!result.success || !linkId || !linkUrl) {
        throw new Error(result.error || "Failed to generate Razorpay payment link.");
      }

      const normalizedData: PaymentLinkData = {
        payment_link_id: linkId,
        payment_url: linkUrl,
        reference_id: result.reference_id || "TT_REF",
        expire_by: result.expire_by || result.close_by,
        amount: result.amount || PAYMENT_AMOUNT_INR,
        product_name: result.product_name
      };

      activePaymentRef.current = { linkId, referenceId: normalizedData.reference_id };

      // Immediately store the user registration details into the linked Google Sheet via Google Form
      // if the backend script hasn't already written directly to the sheet
      if (!result.sheet_recorded && !result.form_recorded) {
        submitEnrollmentToGoogleForm(
          `INITIATED (₹${normalizedData.amount || PAYMENT_AMOUNT_INR} Link Generated)`,
          normalizedData.reference_id,
          linkId
        );
      }

      setPaymentData(normalizedData);
      setIsIframeLoading(true);
      setIsModalOpen(true);
      setUiState("PAYMENT_MODAL");
      startCountdown(20 * 60);
      startPolling(linkId);

    } catch (err: unknown) {
      console.error("Payment Link Generation Error:", err);
      setIsModalOpen(false);
      setUiState("ERROR");
      const errMessage = err instanceof Error ? err.message : "Unable to initiate payment link with payment gateway. Please try again.";
      setError(errMessage);
    }
  };

  /**
   * Manual Status Verification Button Click
   */
  const handleManualCheck = async () => {
    if (!paymentData?.payment_link_id || isManualChecking) return;
    setIsManualChecking(true);
    try {
      await checkStatus(paymentData.payment_link_id, true);
    } finally {
      setIsManualChecking(false);
    }
  };

  /**
   * Close Modal Handler (Cancel / Edit Info)
   */
  const handleCloseModal = () => {
    clearTimers();
    setIsModalOpen(false);
    setUiState("FORM");
  };

  /**
   * Copy Reference ID to Clipboard
   */
  const handleCopyRef = () => {
    if (paymentData?.reference_id) {
      navigator.clipboard.writeText(paymentData.reference_id);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    }
  };

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // 4. SUCCESS STATE UI (Auto-refreshed after modal closes on PAID)
  // ─────────────────────────────────────────────────────────────────────────────
  if (uiState === "SUCCESS") {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center p-6 md:p-10 text-center animate-fade-up">
        <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mb-4 shadow-sm">
          <CheckCircle2 className="w-10 h-10" />
        </div>
        <span className="inline-block text-[11px] font-bold uppercase tracking-wider px-3 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full mb-3">
          {isInterestForm ? "Interest Captured" : "Payment Successful & Registration Confirmed"}
        </span>
        <h2 className="text-2xl md:text-3xl font-extrabold text-[var(--navy)] mb-2">
          {isInterestForm ? "Interest Registered Successfully!" : "Registration & Payment Successful!"}
        </h2>
        <p className="text-gray-600 text-sm max-w-md mb-6 leading-relaxed">
          {isInterestForm 
            ? "Thank you for expressing interest. Our academic counseling team has received your submission and will contact you shortly with cohort schedules."
            : `Your payment of ₹${paymentData?.amount || PAYMENT_AMOUNT_INR} has been verified via Razorpay and your registration form has been recorded. Your official PDF bill receipt has been sent to your email.`}
        </p>

        {!isInterestForm && paymentData?.reference_id && (
          <div className="w-full max-w-sm bg-gray-50 border border-gray-200 rounded-xl p-4 mb-6 text-left text-xs space-y-2">
            <div className="flex justify-between py-1 border-b border-gray-200">
              <span className="text-gray-500 font-medium">Participant</span>
              <span className="font-bold text-[var(--navy)]">{formData.firstName} {formData.lastName}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-gray-200">
              <span className="text-gray-500 font-medium">Email</span>
              <span className="font-bold text-[var(--navy)]">{formData.email}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-gray-200">
              <span className="text-gray-500 font-medium">Mobile</span>
              <span className="font-bold text-[var(--navy)]">+91 {formData.mobile}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-gray-200">
              <span className="text-gray-500 font-medium">Amount Paid</span>
              <span className="font-bold text-emerald-700">₹{paymentData.amount || PAYMENT_AMOUNT_INR}.00</span>
            </div>
            <div className="flex justify-between py-1 border-b border-gray-200">
              <span className="text-gray-500 font-medium">Reference ID</span>
              <span className="font-mono font-bold text-[var(--navy)]">{paymentData.reference_id}</span>
            </div>
            {paymentData.payment_id && (
              <div className="flex justify-between py-1 border-b border-gray-200">
                <span className="text-gray-500 font-medium">Razorpay Payment ID</span>
                <span className="font-mono font-bold text-[var(--navy)]">{paymentData.payment_id}</span>
              </div>
            )}
            <div className="flex justify-between py-1">
              <span className="text-gray-500 font-medium">Status</span>
              <span className="font-bold text-emerald-600 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" /> PAID (Receipt Emailed)
              </span>
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-3">
          <Link href="/training" className="px-6 py-2.5 bg-[var(--navy)] text-white text-sm font-bold rounded-lg hover:bg-[#1a2744] transition-all">
            Explore Training Programs
          </Link>
          <Link href="/" className="px-6 py-2.5 border border-gray-300 text-gray-700 text-sm font-medium rounded-lg hover:bg-gray-50 transition-all">
            Back to Home
          </Link>
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 5. EXPIRED / ERROR STATE UI
  // ─────────────────────────────────────────────────────────────────────────────
  if (uiState === "EXPIRED" || uiState === "ERROR") {
    const isExpired = uiState === "EXPIRED";
    return (
      <div className="w-full h-full flex flex-col items-center justify-center p-6 md:p-10 text-center animate-fade-up">
        <div className="w-14 h-14 bg-red-100 text-red-600 rounded-full flex items-center justify-center mb-4 shadow-sm">
          <AlertCircle className="w-8 h-8" />
        </div>
        <h3 className="text-xl md:text-2xl font-bold text-[var(--navy)] mb-2">
          {isExpired ? "Payment Link Expired" : "Payment Request Error"}
        </h3>
        <p className="text-gray-600 text-xs md:text-sm max-w-md mb-6 leading-relaxed">
          {error || (isExpired 
            ? "For your security, Razorpay payment links expire after the session window. No funds were debited. Click below to generate a fresh payment link."
            : "An unexpected error occurred while communicating with the payment gateway. Please retry.")}
        </p>

        <div className="flex flex-col sm:flex-row gap-3 w-full max-w-xs">
          <button
            type="button"
            onClick={(e) => handleSubmit(e)}
            className="w-full py-2.5 bg-[var(--navy)] hover:bg-[#1a2744] text-white text-xs font-bold rounded-lg shadow-md transition-all flex items-center justify-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Generate New Payment Link</span>
          </button>
          <button
            type="button"
            onClick={() => {
              clearTimers();
              setIsModalOpen(false);
              setUiState("FORM");
              setError("");
            }}
            className="w-full py-2.5 border border-gray-300 text-gray-700 text-xs font-semibold rounded-lg hover:bg-gray-50 transition-all"
          >
            Edit Information
          </button>
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 1. FORM STATE, 2. LOADING STATE & 3. RAZORPAY PAYMENT LINK MODAL WINDOW
  // ─────────────────────────────────────────────────────────────────────────────
  const isUrgent = remainingSeconds <= 120;

  return (
    <div className="w-full p-4 md:p-8 relative">
      {/* Switcher Tabs */}
      <div className="flex border-b border-gray-200 mb-6 gap-2">
        <button
          type="button"
          onClick={() => handleTabSwitch("enroll")}
          className={`pb-3 px-3 text-sm font-bold transition-all border-b-2 flex items-center gap-1.5 ${
            !isInterestForm
              ? "border-[var(--gold)] text-[var(--navy)]"
              : "border-transparent text-gray-400 hover:text-gray-600"
          }`}
        >
          <span>Enroll & Pay</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--gold)]/20 text-[var(--navy)] font-bold">
            ₹{PAYMENT_AMOUNT_INR} Pay Now
          </span>
        </button>
        <button
          type="button"
          onClick={() => handleTabSwitch("interested")}
          className={`pb-3 px-3 text-sm font-bold transition-all border-b-2 flex items-center gap-1.5 ${
            isInterestForm
              ? "border-[var(--gold)] text-[var(--navy)]"
              : "border-transparent text-gray-400 hover:text-gray-600"
          }`}
        >
          <span>I am Interested</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 font-medium">Inquiry</span>
        </button>
      </div>

      {/* Program Context Banner */}
      {programInfo && (
        <div className="mb-6 p-4 rounded-xl bg-[var(--cool-grey)] border border-[var(--gold)]/30 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-[var(--gold)] flex-shrink-0" />
              <span className="text-[11px] font-bold text-[var(--gold)] uppercase tracking-wider">
                {isInterestForm ? "Selected Program Interest" : "Confirming Enrollment For"}
              </span>
            </div>
            <h4 className="text-base font-bold text-[var(--navy)] leading-snug">
              {programInfo.title}
            </h4>
            {formData.webinarDate && formData.webinarDate !== "TBD" && (
              <p className="text-xs text-gray-600 flex items-center gap-1.5 mt-1">
                <Calendar className="w-3.5 h-3.5 text-[var(--gold)]" />
                <span>Batch: <strong>{formData.webinarDate}</strong></span>
              </p>
            )}
          </div>
          <div className="flex-shrink-0 text-right">
            <span className="text-[10px] text-gray-500 uppercase block">Fixed Fee</span>
            <span className="text-base font-extrabold text-[var(--navy)] bg-white px-2.5 py-1 rounded-md border border-gray-200 shadow-sm inline-block">
              ₹{PAYMENT_AMOUNT_INR}
            </span>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="mb-6 border-b border-gray-100 pb-4">
        <span className="text-[11px] font-bold text-[var(--gold)] uppercase tracking-wider">
          {isInterestForm ? "Program Interest" : "Secure Online Registration"}
        </span>
        <h2 className="text-xl md:text-2xl font-extrabold text-[var(--navy)]">
          {isInterestForm ? "Express Interest Registration" : "User Registration & Payment"}
        </h2>
        <p className="text-xs md:text-sm text-gray-500 mt-1">
          {isInterestForm 
            ? "Fill out your details below to register interest for upcoming cohorts." 
            : "Fill out your registration details and click Pay Now to complete your payment in a secure Razorpay modal window."}
        </p>
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-center gap-2 text-red-700 text-xs">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Anti-Bot Honeypot Field (Hidden from humans; bots filling this are dropped immediately) */}
        <div
          style={{
            position: "absolute",
            left: "-9999px",
            top: "-9999px",
            width: "1px",
            height: "1px",
            overflow: "hidden",
            opacity: 0,
            pointerEvents: "none",
          }}
          aria-hidden="true"
        >
          <label htmlFor="_tt_bot_trap">Do not fill this field</label>
          <input
            type="text"
            id="_tt_bot_trap"
            name="_tt_bot_trap"
            value={botTrap}
            onChange={(e) => setBotTrap(e.target.value)}
            tabIndex={-1}
            autoComplete="off"
          />
        </div>

        {/* Name Fields */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-gray-700">First Name *</label>
            <input
              required
              type="text"
              name="firstName"
              value={formData.firstName}
              onChange={handleChange}
              disabled={uiState === "LOADING" || isModalOpen}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:ring-1 focus:ring-[var(--gold)] focus:border-transparent transition-all outline-none disabled:bg-gray-100"
              placeholder="e.g. Rahul"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-gray-700">Last Name *</label>
            <input
              required
              type="text"
              name="lastName"
              value={formData.lastName}
              onChange={handleChange}
              disabled={uiState === "LOADING" || isModalOpen}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:ring-1 focus:ring-[var(--gold)] focus:border-transparent transition-all outline-none disabled:bg-gray-100"
              placeholder="e.g. Sharma"
            />
          </div>
        </div>

        {/* Contact Fields */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-gray-700">Email Address *</label>
            <input
              required
              type="email"
              name="email"
              value={formData.email}
              onChange={handleChange}
              disabled={uiState === "LOADING" || isModalOpen}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:ring-1 focus:ring-[var(--gold)] focus:border-transparent transition-all outline-none disabled:bg-gray-100"
              placeholder="rahul@example.com"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-gray-700">Mobile (10-Digit Indian) *</label>
            <div className="flex items-center">
              <span className="px-2.5 py-2 text-xs font-bold text-gray-500 bg-gray-100 border border-r-0 border-gray-300 rounded-l-lg select-none">
                +91
              </span>
              <input
                required
                type="tel"
                maxLength={10}
                name="mobile"
                value={formData.mobile}
                onChange={handleChange}
                disabled={uiState === "LOADING" || isModalOpen}
                className="w-full px-3 py-2 text-sm rounded-r-lg border border-gray-300 focus:ring-1 focus:ring-[var(--gold)] focus:border-transparent transition-all outline-none disabled:bg-gray-100 font-mono"
                placeholder="9876543210"
              />
            </div>
          </div>
        </div>

        {/* Professional Details */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-gray-700">Employment Status</label>
            <select
              name="employment"
              value={formData.employment}
              onChange={handleChange}
              disabled={uiState === "LOADING" || isModalOpen}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:ring-1 focus:ring-[var(--gold)] focus:border-transparent transition-all outline-none bg-white disabled:bg-gray-100"
            >
              <option value="Corporate">Corporate Professional</option>
              <option value="Independent Consultant">Independent Consultant</option>
              <option value="Student / Fresher">Student / Fresher</option>
              <option value="Academic / Faculty">Academic / Faculty</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-gray-700">
              {isInterestForm ? "Company / College Name" : "Job Title / Role"}
            </label>
            <input
              type="text"
              name={isInterestForm ? "companyName" : "jobTitle"}
              value={isInterestForm ? formData.companyName : formData.jobTitle}
              onChange={handleChange}
              disabled={uiState === "LOADING" || isModalOpen}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:ring-1 focus:ring-[var(--gold)] focus:border-transparent transition-all outline-none disabled:bg-gray-100"
              placeholder={isInterestForm ? "e.g. Acme Logistics Pvt Ltd" : "e.g. Operations Executive"}
            />
          </div>
        </div>

        {/* Batch Selection */}
        <div className="space-y-1">
          <label className="text-xs font-semibold text-gray-700">Preferred Batch / Date</label>
          <select
            name="webinarDate"
            value={formData.webinarDate}
            onChange={handleChange}
            disabled={uiState === "LOADING" || isModalOpen}
            className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:ring-1 focus:ring-[var(--gold)] focus:border-transparent transition-all outline-none bg-white font-medium text-[var(--navy)] disabled:bg-gray-100"
          >
            <option value="Option A: Nov 18 & Nov 19 (4:00 PM – 7:00 PM IST)">
              Option A: Nov 18 & Nov 19 (4:00 PM – 7:00 PM IST)
            </option>
            <option value="Option B: Nov 25 & Nov 26 (4:00 PM – 7:00 PM IST)">
              Option B: Nov 25 & Nov 26 (4:00 PM – 7:00 PM IST)
            </option>
            <option value="TBD">TBD / Flexible Future Batch</option>
          </select>
        </div>

        {/* T&C Agreement */}
        <div className="pt-3 border-t border-gray-100">
          <label className="flex items-start gap-2 cursor-pointer group">
            <div className="relative flex items-center mt-0.5">
              <input
                type="checkbox"
                name="iAgree"
                checked={formData.iAgree}
                onChange={handleChange}
                disabled={uiState === "LOADING" || isModalOpen}
                className="w-4 h-4 border-2 border-gray-300 rounded text-[var(--gold)] focus:ring-[var(--gold)] transition-colors cursor-pointer"
              />
            </div>
            <span className="text-xs text-gray-600 leading-snug">
              By submitting this form, I agree to the{" "}
              <a href="/terms-conditions" target="_blank" className="text-[var(--navy)] font-semibold hover:underline">
                Terms & Conditions
              </a>
              ,{" "}
              <a href="/privacy-policy" target="_blank" className="text-[var(--navy)] font-semibold hover:underline">
                Privacy Policy
              </a>{" "}
              &{" "}
              <a href="/pricing-policy" target="_blank" className="text-[var(--navy)] font-semibold hover:underline">
                Pricing Policy
              </a>
              .
            </span>
          </label>
        </div>

        {/* Submit / Pay Now Button */}
        <div className="pt-3">
          <button
            type="submit"
            disabled={uiState === "LOADING" || isModalOpen}
            className="w-full py-3.5 bg-[var(--navy)] hover:bg-[#1a2744] text-white text-sm font-bold rounded-lg shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-75 disabled:cursor-not-allowed cursor-pointer"
          >
            {uiState === "LOADING" ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  {isInterestForm ? "Submitting Inquiry..." : "Generating Secure Razorpay Payment Link..."}
                </span>
              </>
            ) : (
              <>
                <CreditCard className="w-4 h-4 text-[var(--gold-light)]" />
                <span>
                  {isInterestForm ? "Submit Interest" : `Pay Now (₹${PAYMENT_AMOUNT_INR})`}
                </span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </div>
      </form>

      {/* ─── RAZORPAY PAYMENT LINK MODAL WINDOW ────────────────────────────────── */}
      {isModalOpen && paymentData && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/70 backdrop-blur-xs animate-fade-up"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rzp-modal-title"
        >
          <div className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[92vh]">
            {/* Modal Header */}
            <div className="bg-[var(--navy)] text-white px-4 py-3.5 sm:px-6 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[var(--gold)]/20 text-[var(--gold-light)] flex items-center justify-center">
                  <Lock className="w-4 h-4" />
                </div>
                <div>
                  <h3 id="rzp-modal-title" className="text-sm sm:text-base font-bold text-white leading-tight">
                    Complete Razorpay Payment — ₹{paymentData.amount || PAYMENT_AMOUNT_INR}
                  </h3>
                  <p className="text-[11px] text-gray-300">
                    {formData.firstName} {formData.lastName} • {formData.email} • +91 {formData.mobile}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-full font-mono text-xs font-bold ${
                    isUrgent ? "bg-red-500/20 text-red-200 animate-pulse" : "bg-white/10 text-amber-300"
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>{formatTimer(remainingSeconds)}</span>
                </div>

                <button
                  type="button"
                  onClick={handleCloseModal}
                  title="Close Payment Modal"
                  className="p-1.5 rounded-lg text-gray-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Reference & External Link Sub-bar */}
            <div className="bg-gray-50 px-4 py-2 sm:px-6 border-b border-gray-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-gray-500 font-medium">Ref:</span>
                <span className="font-mono font-bold text-[var(--navy)]">{paymentData.reference_id}</span>
                <button
                  type="button"
                  onClick={handleCopyRef}
                  className="text-[var(--gold)] hover:underline inline-flex items-center gap-1 font-medium cursor-pointer"
                >
                  {isCopied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{isCopied ? "Copied" : "Copy"}</span>
                </button>
              </div>

              <a
                href={paymentData.payment_url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--navy)] hover:text-[var(--gold)] font-semibold inline-flex items-center gap-1 transition-colors"
              >
                <span>Open Payment Link in New Tab</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>

            {/* Embedded Razorpay Payment Link Iframe Container */}
            <div className="relative flex-1 bg-white min-h-[460px] sm:min-h-[520px] w-full overflow-hidden">
              {isIframeLoading && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-white z-10 p-6 text-center">
                  <Loader2 className="w-9 h-9 text-[var(--gold)] animate-spin mb-3" />
                  <p className="text-sm font-bold text-[var(--navy)]">
                    Loading Secure Razorpay Payment Page...
                  </p>
                  <p className="text-xs text-gray-500 mt-1 max-w-xs">
                    Prefilling your email ({formData.email}) and phone (+91 {formData.mobile}) for instant checkout.
                  </p>
                </div>
              )}

              <iframe
                src={paymentData.payment_url}
                title="Razorpay Secure Payment Link"
                className="w-full h-full min-h-[460px] sm:min-h-[520px] border-0"
                allow="payment *"
                onLoad={() => setIsIframeLoading(false)}
              />
            </div>

            {/* Modal Footer: Auto-close status & manual check button */}
            <div className="bg-gray-50 px-4 py-3 sm:px-6 border-t border-gray-200 flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-gray-600">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping flex-shrink-0" />
                <span>
                  This window will <strong>close automatically</strong> once your payment succeeds.
                </span>
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={handleManualCheck}
                  disabled={isManualChecking}
                  className="flex-1 sm:flex-initial px-4 py-2 bg-[var(--navy)] hover:bg-[#1a2744] text-white text-xs font-bold rounded-lg shadow-xs transition-all flex items-center justify-center gap-1.5 disabled:opacity-75 cursor-pointer"
                >
                  {isManualChecking ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Verifying...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>I&apos;ve Paid — Verify Now</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="px-3 py-2 border border-gray-300 hover:bg-gray-100 text-gray-700 text-xs font-semibold rounded-lg transition-all cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
