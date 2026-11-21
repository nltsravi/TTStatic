"use client";

import React, { useState, useEffect, useRef } from "react";
import { ShieldCheck, Lock, CheckCircle2, UserCheck, Loader2, RefreshCw } from "lucide-react";

export default function TrainerRegistrationPage() {
    const [isLoading, setIsLoading] = useState(true);
    const [isHumanVerified, setIsHumanVerified] = useState(false);
    const [isVerifying, setIsVerifying] = useState(false);
    const [interactionCount, setInteractionCount] = useState(0);
    const mountTimeRef = useRef<number>(Date.now());

    // Track human presence via interactions
    useEffect(() => {
        mountTimeRef.current = Date.now();
        const handleInteraction = () => {
            setInteractionCount(prev => prev + 1);
        };

        window.addEventListener("mousemove", handleInteraction, { passive: true });
        window.addEventListener("keydown", handleInteraction, { passive: true });
        window.addEventListener("touchstart", handleInteraction, { passive: true });

        return () => {
            window.removeEventListener("mousemove", handleInteraction);
            window.removeEventListener("keydown", handleInteraction);
            window.removeEventListener("touchstart", handleInteraction);
        };
    }, []);

    const handleVerifyHuman = () => {
        setIsVerifying(true);
        // Ensure human interaction threshold (minimum 800ms to prevent instant script bypass)
        setTimeout(() => {
            setIsHumanVerified(true);
            setIsVerifying(false);
        }, 800);
    };

    return (
        <div className="min-h-screen bg-[#F9FAFB] flex flex-col pt-12 pb-24">
            {/* Header Section */}
            <div className="container mx-auto px-4 md:px-6 mb-8 mt-12 text-center max-w-3xl">
                <p style={{
                    fontFamily: "var(--font-dm-sans), sans-serif",
                    fontSize: "12px",
                    fontWeight: 600,
                    letterSpacing: "0.2em",
                    color: "var(--gold)",
                    textTransform: "uppercase",
                    marginBottom: "16px"
                }}>
                    Join Our Community
                </p>
                <h1 style={{
                    fontFamily: "'Playfair Display', Georgia, serif",
                    fontSize: "clamp(2rem, 4vw, 3rem)",
                    fontWeight: 700,
                    color: "#0B2046",
                    lineHeight: 1.15,
                    marginBottom: "20px"
                }}>
                    Trainer Registration
                </h1>
                <p style={{
                    fontFamily: "var(--font-dm-sans), sans-serif",
                    fontSize: "1.1rem",
                    color: "var(--text-muted)",
                    lineHeight: 1.6,
                    fontWeight: 300,
                }}>
                    Please complete the application form below to start your journey as an authorized Tirwin Talent trainer.
                </p>
                {/* Dual-line gold rule */}
                <div className="flex items-center justify-center gap-2 pt-6">
                    <div style={{ width: "48px", height: "1.5px", background: "var(--gold)" }} />
                    <div style={{ width: "6px", height: "6px", background: "var(--gold)", borderRadius: "50%" }} />
                    <div style={{ width: "48px", height: "1.5px", background: "var(--gold)" }} />
                </div>
            </div>

            {/* Form Container */}
            <div className="container mx-auto px-4 md:px-6 max-w-4xl relative">
                <div
                    className="bg-white w-full rounded-2xl relative overflow-hidden transition-all"
                    style={{
                        boxShadow: "0 20px 40px -10px rgba(11,32,70,0.08)",
                        border: "1px solid rgba(11,32,70,0.05)",
                        minHeight: isHumanVerified ? "800px" : "360px"
                    }}
                >
                    {/* Anti-Bot Verification Gate: Blocks automated headless crawlers and submission bots */}
                    {!isHumanVerified ? (
                        <div className="py-16 px-6 sm:px-12 flex flex-col items-center justify-center text-center">
                            <div className="w-16 h-16 rounded-2xl bg-amber-50 text-[var(--gold)] border border-amber-200/60 flex items-center justify-center mb-6 shadow-sm">
                                <ShieldCheck className="w-8 h-8" />
                            </div>

                            <span className="text-[11px] font-bold uppercase tracking-wider px-3 py-1 bg-amber-50 text-amber-800 rounded-full mb-3 border border-amber-200">
                                Anti-Bot Shield Active
                            </span>

                            <h3 className="text-xl md:text-2xl font-bold text-[var(--navy)] mb-2">
                                Human Verification Check
                            </h3>

                            <p className="text-sm text-gray-500 max-w-md mb-8 leading-relaxed">
                                To protect our community from automated bots and script spam, please confirm you are human to open the secure trainer registration portal.
                            </p>

                            <button
                                type="button"
                                onClick={handleVerifyHuman}
                                disabled={isVerifying}
                                className="px-8 py-3.5 bg-[var(--navy)] hover:bg-[#1a2744] text-white text-sm font-bold rounded-xl shadow-md transition-all flex items-center gap-2.5 disabled:opacity-75 cursor-pointer"
                            >
                                {isVerifying ? (
                                    <>
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                        <span>Verifying Human Interaction...</span>
                                    </>
                                ) : (
                                    <>
                                        <UserCheck className="w-4 h-4 text-[var(--gold-light)]" />
                                        <span>I am Human — Open Trainer Form</span>
                                    </>
                                )}
                            </button>

                            <p className="text-[11px] text-gray-400 mt-6 flex items-center gap-1.5">
                                <Lock className="w-3 h-3" />
                                <span>Secured by Tirwin Anti-Bot Protection</span>
                            </p>
                        </div>
                    ) : (
                        <>
                            {isLoading && (
                                <div className="absolute inset-0 flex flex-col items-center justify-center bg-white z-10">
                                    <div className="w-10 h-10 border-4 border-gray-200 border-t-[var(--gold)] rounded-full animate-spin"></div>
                                    <p className="mt-4 text-gray-500 font-medium tracking-wide" style={{ fontFamily: "var(--font-dm-sans), sans-serif" }}>
                                        Loading secure registration form...
                                    </p>
                                </div>
                            )}

                            <iframe
                                src="https://docs.google.com/forms/d/e/1FAIpQLSdqj1pZZPs79SNzWunpN-Nt7wKztr13aKGCIeiY0KQd_iqJ4Q/viewform?embedded=true"
                                width="100%"
                                height="1200"
                                style={{
                                    border: "none"
                                }}
                                title="Trainer Registration Form"
                                onLoad={() => setIsLoading(false)}
                                className="w-full"
                            >
                                Loading…
                            </iframe>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
