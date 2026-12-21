"use client";

import { useEffect, useRef, useState } from "react";
import type { CaptchaProvider } from "@axon/shared-types";

export type CaptchaConfig = {
  provider: Exclude<CaptchaProvider, "none">;
  siteKey: string;
};

type Props = {
  config: CaptchaConfig;
  onTokenChange: (token: string | null) => void;
  onExecuteReady?: (execute: () => Promise<string | null>) => void;
  onLoadError?: () => void;
};

const SCRIPT_URLS: Record<CaptchaConfig["provider"], string> = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/api.js",
  hcaptcha: "https://js.hcaptcha.com/1/api.js",
  recaptcha: "", // appended with site key at runtime
};

const loadedScripts = new Set<string>();

function loadScript(src: string): Promise<void> {
  if (typeof document === "undefined") return Promise.resolve();
  if (loadedScripts.has(src) && document.querySelector(`script[src="${src}"]`)) {
    return Promise.resolve();
  }
  const existing = document.querySelector(`script[src="${src}"]`);
  if (existing) {
    loadedScripts.add(src);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      loadedScripts.add(src);
      resolve();
    };
    script.onerror = () => reject(new Error(`Failed to load script: ${src}`));
    document.head.appendChild(script);
  });
}

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
};

type HCaptchaApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
};

type GRecaptchaApi = {
  ready: (cb: () => void) => void;
  execute: (siteKey: string, options: { action: string }) => Promise<string>;
};

function getTurnstile(): TurnstileApi | undefined {
  return (window as Window & { turnstile?: TurnstileApi }).turnstile;
}

function getHCaptcha(): HCaptchaApi | undefined {
  return (window as Window & { hcaptcha?: HCaptchaApi }).hcaptcha;
}

function getGRecaptcha(): GRecaptchaApi | undefined {
  return (window as Window & { grecaptcha?: GRecaptchaApi }).grecaptcha;
}

export function CaptchaWidget({ config, onTokenChange, onExecuteReady, onLoadError }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const onTokenChangeRef = useRef(onTokenChange);
  const onExecuteReadyRef = useRef(onExecuteReady);
  const onLoadErrorRef = useRef(onLoadError);

  useEffect(() => {
    onTokenChangeRef.current = onTokenChange;
    onExecuteReadyRef.current = onExecuteReady;
    onLoadErrorRef.current = onLoadError;
  });

  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    onTokenChangeRef.current(null);

    const mount = async () => {
      try {
        if (config.provider === "recaptcha") {
          const src = `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(config.siteKey)}`;
          await loadScript(src);
          if (cancelled) return;
          const grecaptcha = getGRecaptcha();
          if (!grecaptcha) {
            throw new Error("reCAPTCHA unavailable");
          }
          onExecuteReadyRef.current?.(() =>
            new Promise<string | null>((resolve) => {
              grecaptcha.ready(() => {
                void grecaptcha
                  .execute(config.siteKey, { action: "form_submit" })
                  .then((token) => resolve(token))
                  .catch(() => resolve(null));
              });
            }),
          );
          return;
        }

        const src = SCRIPT_URLS[config.provider];
        await loadScript(src);
        if (cancelled || !containerRef.current) return;

        if (config.provider === "turnstile") {
          const turnstile = getTurnstile();
          if (!turnstile) throw new Error("Turnstile unavailable");
          widgetIdRef.current = turnstile.render(containerRef.current, {
            sitekey: config.siteKey,
            callback: (token) => onTokenChangeRef.current(token),
            "expired-callback": () => onTokenChangeRef.current(null),
            "error-callback": () => onTokenChangeRef.current(null),
          });
          return;
        }

        const hcaptcha = getHCaptcha();
        if (!hcaptcha) throw new Error("hCaptcha unavailable");
        widgetIdRef.current = hcaptcha.render(containerRef.current, {
          sitekey: config.siteKey,
          callback: (token) => onTokenChangeRef.current(token),
          "expired-callback": () => onTokenChangeRef.current(null),
          "error-callback": () => onTokenChangeRef.current(null),
        });
      } catch {
        if (!cancelled) {
          setLoadFailed(true);
          onLoadErrorRef.current?.();
        }
      }
    };

    void mount();

    return () => {
      cancelled = true;
      onTokenChangeRef.current(null);
      if (config.provider === "turnstile" && widgetIdRef.current) {
        getTurnstile()?.reset(widgetIdRef.current);
      } else if (config.provider === "hcaptcha" && widgetIdRef.current) {
        getHCaptcha()?.reset(widgetIdRef.current);
      }
      widgetIdRef.current = null;
    };
  }, [config.provider, config.siteKey]);

  if (config.provider === "recaptcha") {
    return null;
  }

  if (loadFailed) {
    return (
      <p className="text-[11px] text-text-muted">
        CAPTCHA could not be loaded. You can still submit — the server will decide whether to accept it.
      </p>
    );
  }

  return <div ref={containerRef} className="min-h-[65px]" />;
}
