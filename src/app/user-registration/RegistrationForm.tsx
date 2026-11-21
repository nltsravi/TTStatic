"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Image from "next/image";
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
  Lock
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
const DEFAULT_GAS_URL = "https://script.google.com/macros/s/AKfycbxsuDwRvDnCmBN3LxoxL50iFaCypSqlPqxjhjUUNkvSzoEzvowIYj4v8sSIsJaSBt70LA/exec";

type UIState = "FORM" | "LOADING" | "QR_PAYMENT" | "SUCCESS" | "EXPIRED" | "ERROR";

interface QrPaymentData {
  qr_id: string;
  image_url: string;
  reference_id: string;
  close_by?: number;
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

  const programInfo = programId ? PROGRAM_DETAILS[programId] || { title: programId.replace(/-/g, " ") } : null;
  const gasUrl = process.env.NEXT_PUBLIC_GOOGLE_SCRIPT_URL || DEFAULT_GAS_URL;

  // State Management
  const [uiState, setUiState] = useState<UIState>("FORM");
  const [error, setError] = useState("");
  const [qrData, setQrData] = useState<QrPaymentData | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(15 * 60); // 15 mins
  const [isCopied, setIsCopied] = useState(false);
  const [isManualChecking, setIsManualChecking] = useState(false);

  // Anti-Bot Security State & Interaction Tracking
  const mountedAtRef = useRef<number>(Date.now());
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
    setUiState("FORM");
    setError("");
    const params = new URLSearchParams(searchParams.toString());
    params.set("form", type);
    router.replace(`/user-registration?${params.toString()}`);
  };

  /**
   * Status Polling logic (doGet?qr_id=...)
   */
  const checkStatus = useCallback(async (qrId: string, isManual = false) => {
    try {
      const response = await fetch(`${gasUrl}?qr_id=${encodeURIComponent(qrId)}`);
      const data = await response.json();

      if (!data.success) {
        if (isManual) {
          alert(data.error || "Verification in progress. If paid, please allow a few seconds for bank clearing.");
        }
        return;
      }

      if (data.status === "PAID") {
        clearTimers();
        setUiState("SUCCESS");
      } else if (data.status === "EXPIRED") {
        clearTimers();
        setUiState("EXPIRED");
        setError("This single-use UPI QR code has expired. Please generate a new QR code.");
      } else if (isManual) {
        alert("Payment is still pending. If you just authorized the UPI PIN in your banking app, please allow 5-10 seconds for confirmation.");
      }
    } catch (err) {
      console.warn("Status check poll error:", err);
      if (isManual) {
        alert("Unable to reach verification service right now. Auto-check is running every 5 seconds.");
      }
    }
  }, [gasUrl, clearTimers]);

  /**
   * Start 15-Minute Countdown
   */
  const startCountdown = useCallback((expirySeconds = 15 * 60) => {
    setRemainingSeconds(expirySeconds);
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);

    timerIntervalRef.current = setInterval(() => {
      setRemainingSeconds(prev => {
        if (prev <= 1) {
          clearTimers();
          setUiState("EXPIRED");
          setError("Your 15-minute payment session has expired. No funds were deducted.");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, [clearTimers]);

  /**
   * Start 5-second automatic polling
   */
  const startPolling = useCallback((qrId: string) => {
    if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    pollIntervalRef.current = setInterval(() => {
      checkStatus(qrId, false);
    }, 5000);
  }, [checkStatus]);

  /**
   * Main Submit Handler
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

    // ─── ENROLLMENT FLOW (RAZORPAY INSTANT SINGLE-USE UPI QR) ────────────────────
    setUiState("LOADING");

    try {
      // POST to Google Apps Script Web App (Content-Type: text/plain;charset=utf-8 bypasses CORS preflight)
      const response = await fetch(gasUrl, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify({
          formType: "enroll",
          firstName: formData.firstName,
          lastName: formData.lastName,
          name: `${formData.firstName} ${formData.lastName}`.trim(),
          email: formData.email.trim(),
          mobile: cleanedMobile,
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

      if (!result.success || !result.qr_id || !result.image_url) {
        throw new Error(result.error || "Failed to generate dynamic Razorpay UPI QR code.");
      }

      setQrData(result);
      setUiState("QR_PAYMENT");
      startCountdown(15 * 60);
      startPolling(result.qr_id);

    } catch (err: any) {
      console.error("QR Generation Error:", err);
      setUiState("ERROR");
      setError(err?.message || "Unable to initiate payment with payment gateway. Please try again.");
    }
  };

  /**
   * Manual Status Verification Button Click
   */
  const handleManualCheck = async () => {
    if (!qrData?.qr_id || isManualChecking) return;
    setIsManualChecking(true);
    try {
      await checkStatus(qrData.qr_id, true);
    } finally {
      setIsManualChecking(false);
    }
  };

  /**
   * Copy Reference ID to Clipboard
   */
  const handleCopyRef = () => {
    if (qrData?.reference_id) {
      navigator.clipboard.writeText(qrData.reference_id);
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
  // 4. SUCCESS STATE UI
  // ─────────────────────────────────────────────────────────────────────────────
  if (uiState === "SUCCESS") {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center p-6 md:p-10 text-center animate-fade-up">
        <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mb-4 shadow-sm">
          <CheckCircle2 className="w-10 h-10" />
        </div>
        <span className="inline-block text-[11px] font-bold uppercase tracking-wider px-3 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full mb-3">
          {isInterestForm ? "Interest Captured" : "Payment Verified & Seat Confirmed"}
        </span>
        <h2 className="text-2xl md:text-3xl font-extrabold text-[var(--navy)] mb-2">
          {isInterestForm ? "Interest Registered Successfully!" : "Enrollment Confirmed!"}
        </h2>
        <p className="text-gray-600 text-sm max-w-md mb-6 leading-relaxed">
          {isInterestForm 
            ? "Thank you for expressing interest. Our academic counseling team has received your submission and will contact you shortly with cohort schedules."
            : "Your ₹500 fee has been successfully verified via Razorpay UPI and recorded in our official roster. A confirmation receipt with cohort onboarding details has been sent to your email."}
        </p>

        {!isInterestForm && qrData?.reference_id && (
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
              <span className="text-gray-500 font-medium">Amount Paid</span>
              <span className="font-bold text-emerald-700">₹{qrData.amount || 500}.00</span>
            </div>
            <div className="flex justify-between py-1 border-b border-gray-200">
              <span className="text-gray-500 font-medium">Reference ID</span>
              <span className="font-mono font-bold text-[var(--navy)]">{qrData.reference_id}</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-gray-500 font-medium">Status</span>
              <span className="font-bold text-emerald-600 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" /> PAID (Automated)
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
  // 3. QR PAYMENT STATE UI
  // ─────────────────────────────────────────────────────────────────────────────
  if (uiState === "QR_PAYMENT" && qrData) {
    const isUrgent = remainingSeconds <= 120;
    return (
      <div className="w-full p-4 md:p-8 animate-fade-up">
        {/* Top Header */}
        <div className="flex items-center justify-between border-b border-gray-100 pb-4 mb-4">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[var(--gold-pale)] text-[var(--navy)]">
              Single-Use UPI QR
            </span>
            <h2 className="text-xl md:text-2xl font-extrabold text-[var(--navy)] mt-1">
              Scan & Pay ₹{qrData.amount || 500}
            </h2>
          </div>
          <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full font-mono text-xs font-bold ${
            isUrgent ? "bg-red-100 text-red-700 animate-pulse" : "bg-amber-100 text-amber-800"
          }`}>
            <Clock className="w-3.5 h-3.5" />
            <span>{formatTimer(remainingSeconds)}</span>
          </div>
        </div>

        <p className="text-xs text-gray-600 mb-4">
          Open Google Pay, PhonePe, Paytm, BHIM, or any banking app on your phone and scan the single-use QR code below to complete your enrollment.
        </p>

        {/* QR Code Presentation Box */}
        <div className="bg-gradient-to-b from-white to-gray-50 border border-gray-200 rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col items-center text-center mb-5">
          {/* Focused Standalone QR Code Frame - displays ONLY the QR code matrix at large scale */}
          <div className="relative w-[260px] h-[260px] sm:w-[280px] sm:h-[280px] bg-white rounded-2xl border-2 border-gray-200 shadow-md overflow-hidden flex items-center justify-center mb-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrData.image_url}
              alt="Razorpay Dynamic UPI QR Code"
              className="absolute w-[390px] sm:w-[420px] max-w-none h-auto select-none pointer-events-none"
              style={{
                top: "50%",
                left: "50%",
                transform: "translate(-50%, -51.2%)",
              }}
            />
          </div>

          <a
            href={qrData.image_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] text-gray-500 hover:text-[var(--gold)] inline-flex items-center gap-1 mb-3 transition-colors underline decoration-dotted"
          >
            <span>View Full Merchant Standee</span>
            <ExternalLink className="w-3 h-3" />
          </a>

          <div className="w-full max-w-xs bg-white border border-gray-200 rounded-lg p-2.5 flex items-center justify-between text-xs mb-3 shadow-2xs">
            <div className="text-left">
              <span className="text-[10px] text-gray-400 block uppercase font-semibold">Reference ID</span>
              <span className="font-mono font-bold text-[var(--navy)]">{qrData.reference_id}</span>
            </div>
            <button
              type="button"
              onClick={handleCopyRef}
              className="px-2 py-1 text-xs text-[var(--gold)] font-medium hover:bg-[var(--gold-pale)] rounded transition-colors flex items-center gap-1"
            >
              {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{isCopied ? "Copied" : "Copy"}</span>
            </button>
          </div>

          {/* Supported UPI Apps */}
          <div className="flex flex-wrap items-center justify-center gap-1.5 text-[10px] font-semibold text-gray-500">
            <span className="px-2 py-0.5 bg-white border border-gray-200 rounded">GPay</span>
            <span className="px-2 py-0.5 bg-white border border-gray-200 rounded">PhonePe</span>
            <span className="px-2 py-0.5 bg-white border border-gray-200 rounded">Paytm</span>
            <span className="px-2 py-0.5 bg-white border border-gray-200 rounded">BHIM</span>
            <span className="px-2 py-0.5 bg-white border border-gray-200 rounded">CRED</span>
            <span className="px-2 py-0.5 bg-white border border-gray-200 rounded">Any UPI</span>
          </div>
        </div>

        {/* Action Controls */}
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={handleManualCheck}
            disabled={isManualChecking}
            className="w-full py-3 bg-[var(--navy)] hover:bg-[#1a2744] text-white text-sm font-bold rounded-lg shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-75"
          >
            {isManualChecking ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Checking Bank Status...</span>
              </>
            ) : (
              <>
                <Check className="w-4 h-4" />
                <span>I have Paid — Check Status</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              clearTimers();
              setUiState("FORM");
            }}
            className="w-full py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold rounded-lg transition-all"
          >
            Cancel / Edit Registration Details
          </button>
        </div>

        <p className="text-[11px] text-gray-400 text-center mt-4">
          🔒 Automated verification runs in background every 5 seconds. Do not close this window until confirmed.
        </p>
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
          {isExpired ? "Payment QR Code Expired" : "Payment Request Error"}
        </h3>
        <p className="text-gray-600 text-xs md:text-sm max-w-md mb-6 leading-relaxed">
          {error || (isExpired 
            ? "For your security, single-use Razorpay UPI QR codes expire after 15 minutes. No funds were debited. Click below to generate a fresh QR code."
            : "An unexpected error occurred while communicating with the payment gateway. Please retry.")}
        </p>

        <div className="flex flex-col sm:flex-row gap-3 w-full max-w-xs">
          <button
            type="button"
            onClick={(e) => handleSubmit(e)}
            className="w-full py-2.5 bg-[var(--navy)] hover:bg-[#1a2744] text-white text-xs font-bold rounded-lg shadow-md transition-all flex items-center justify-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Generate New QR Code</span>
          </button>
          <button
            type="button"
            onClick={() => {
              clearTimers();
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
  // 1. FORM STATE & 2. LOADING STATE UI
  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div className="w-full p-4 md:p-8">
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
            ₹500 Instant UPI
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
              ₹500
            </span>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="mb-6 border-b border-gray-100 pb-4">
        <span className="text-[11px] font-bold text-[var(--gold)] uppercase tracking-wider">
          {isInterestForm ? "Program Interest" : "Instant UPI Enrollment"}
        </span>
        <h2 className="text-xl md:text-2xl font-extrabold text-[var(--navy)]">
          {isInterestForm ? "Express Interest Registration" : "User Registration & Payment"}
        </h2>
        <p className="text-xs md:text-sm text-gray-500 mt-1">
          {isInterestForm 
            ? "Fill out your details below to register interest for upcoming cohorts." 
            : "Enter your contact details to generate an instant, single-use Razorpay UPI QR code."}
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
              disabled={uiState === "LOADING"}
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
              disabled={uiState === "LOADING"}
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
              disabled={uiState === "LOADING"}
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
                disabled={uiState === "LOADING"}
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
              disabled={uiState === "LOADING"}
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
              disabled={uiState === "LOADING"}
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
            disabled={uiState === "LOADING"}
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
                disabled={uiState === "LOADING"}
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

        {/* Submit Button */}
        <div className="pt-3">
          <button
            type="submit"
            disabled={uiState === "LOADING"}
            className="w-full py-3.5 bg-[var(--navy)] hover:bg-[#1a2744] text-white text-sm font-bold rounded-lg shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-75 disabled:cursor-not-allowed"
          >
            {uiState === "LOADING" ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  {isInterestForm ? "Submitting Inquiry..." : "Generating Single-Use Razorpay UPI QR..."}
                </span>
              </>
            ) : (
              <>
                <span>
                  {isInterestForm ? "Submit Interest" : "Proceed to Pay ₹500 via UPI QR"}
                </span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
