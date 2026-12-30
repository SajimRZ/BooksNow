"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";

type GoogleCredentialResponse = {
  credential?: string;
};

type GoogleAccountsId = {
  initialize: (options: {
    client_id: string;
    callback: (response: GoogleCredentialResponse) => void;
    auto_select?: boolean;
  }) => void;
  renderButton: (
    parent: HTMLElement,
    options: {
      theme?: "outline" | "filled_blue" | "filled_black";
      size?: "large" | "medium" | "small";
      text?: "signin_with" | "signup_with" | "continue_with" | "signin";
      shape?: "rectangular" | "pill" | "circle" | "square";
      width?: number;
    },
  ) => void;
};

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsId;
      };
    };
  }
}

export function GoogleSignInButton({
  text = "continue_with",
}: {
  text?: "signin_with" | "signup_with" | "continue_with" | "signin";
}) {
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim() ?? "";
  const buttonRef = useRef<HTMLDivElement | null>(null);
  const initializedRef = useRef(false);
  const [scriptLoaded, setScriptLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleCredential = useCallback(async (response: GoogleCredentialResponse) => {
    if (!response.credential) {
      setError("Google did not return a credential token.");
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: response.credential }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; redirectTo?: string };
      if (!res.ok) {
        setError(data.error ?? "Google sign-in failed.");
        setSubmitting(false);
        return;
      }
      window.location.assign(data.redirectTo ?? "/dashboard");
    } catch {
      setError("Could not reach the server to verify Google sign-in.");
      setSubmitting(false);
    }
  }, []);

  useEffect(() => {
    if (!clientId || !buttonRef.current) return;
    const gsi = window.google?.accounts?.id;
    if (!gsi || initializedRef.current) return;

    gsi.initialize({
      client_id: clientId,
      callback: (res) => {
        void handleCredential(res);
      },
    });
    buttonRef.current.innerHTML = "";
    gsi.renderButton(buttonRef.current, {
      theme: "outline",
      size: "large",
      text,
      shape: "rectangular",
      width: 320,
    });
    initializedRef.current = true;
  }, [clientId, handleCredential, scriptLoaded, text]);

  if (!clientId) return null;

  return (
    <div className="grid gap-2">
      <div className="relative my-1">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-card px-2 text-muted-foreground">or</span>
        </div>
      </div>
      <Script
        src="https://accounts.google.com/gsi/client"
        strategy="afterInteractive"
        onLoad={() => setScriptLoaded(true)}
        onError={() => setError("Failed to load Google Sign-In script.")}
      />
      <div
        ref={buttonRef}
        className={`flex min-h-[40px] justify-center ${submitting ? "pointer-events-none opacity-60" : ""}`}
      />
      {error && (
        <p className="text-center text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
