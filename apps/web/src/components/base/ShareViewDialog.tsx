"use client";

// 058 US 13 — admin-facing dialog: mint, copy, revoke a public share for a view.
import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState, type RefObject } from "react";
import { X, Share2, Copy, AlertTriangle, Loader2, Trash2, ExternalLink } from "lucide-react";
import { api } from "../../lib/api-client";
import type { BaseViewShareDTO } from "@axon/shared-types";
import { DialogContent } from "../ui/DialogContent";

type Props = {
  viewId: string;
  viewName: string;
  publicBaseUrl: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
};

export function ShareViewDialog({
  viewId,
  viewName,
  publicBaseUrl,
  open,
  onOpenChange,
  restoreFocusFallbackRef,
}: Props) {
  const [share, setShare] = useState<BaseViewShareDTO | null>(null);
  const [fullToken, setFullToken] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const r = await api.get<BaseViewShareDTO | null>(`/base-views/${viewId}/share`);
        setShare(r);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Load failed");
      } finally {
        setLoaded(true);
      }
    })();
  }, [viewId]);

  const mint = async () => {
    setWorking(true);
    setError(null);
    try {
      const r = await api.post<BaseViewShareDTO>(`/base-views/${viewId}/share`, {
        acknowledged: true,
      });
      setShare(r);
      if (r.token) setFullToken(r.token);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mint failed");
    } finally {
      setWorking(false);
    }
  };

  const revoke = async () => {
    if (!confirm("Revoke this share? The URL will return 404 immediately.")) return;
    setWorking(true);
    setError(null);
    try {
      await api.delete(`/base-views/${viewId}/share`);
      setShare(null);
      setFullToken(null);
      setAcknowledged(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Revoke failed");
    } finally {
      setWorking(false);
    }
  };

  const url = fullToken ? `${publicBaseUrl}/v/${fullToken}` : null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/40 backdrop-blur-sm" />
        <DialogContent
          restoreFocusFallbackRef={restoreFocusFallbackRef}
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-[80] w-[min(calc(100%-2rem),520px)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-surface shadow-2xl focus:outline-none"
        >
          <header className="flex items-center justify-between px-4 py-3 border-b border-border">
            <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-text">
              <Share2 size={14} className="text-accent" />
              Share view publicly
            </Dialog.Title>
            <Dialog.Close type="button" className="p-1 rounded hover:bg-surface-2 text-text-muted" aria-label="Close share view dialog">
              <X size={14} />
            </Dialog.Close>
          </header>

          <div className="p-4 space-y-3">
          <p className="text-xs text-text-muted">
            View: <strong className="text-text">{viewName}</strong>
          </p>

          {error && (
            <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2 flex items-start gap-2">
              <AlertTriangle size={12} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!loaded ? (
            <div className="flex items-center gap-2 text-xs text-text-muted">
              <Loader2 size={12} className="animate-spin" /> Loading…
            </div>
          ) : share && share.isEnabled && !share.revokedAt ? (
            <>
              <div className="text-[11px] text-success">
                Active share · created {new Date(share.createdAt).toLocaleDateString()}
              </div>
              {url ? (
                <div className="flex items-center gap-1">
                  <input
                    readOnly
                    value={url}
                    onClick={(e) => (e.target as HTMLInputElement).select()}
                    className="flex-1 px-2 py-1.5 text-xs bg-bg border border-border rounded font-mono text-text"
                  />
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard.writeText(url)}
                    className="p-1.5 rounded hover:bg-surface-2 text-text-muted hover:text-text"
                    title="Copy URL"
                  >
                    <Copy size={12} />
                  </button>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1.5 rounded hover:bg-surface-2 text-text-muted hover:text-text"
                    title="Open in new tab"
                  >
                    <ExternalLink size={12} />
                  </a>
                </div>
              ) : (
                <div className="text-xs text-text-muted bg-surface-2 border border-border rounded p-2">
                  Token preview: <code>{share.tokenPreview}</code>
                  <p className="mt-1 text-[10px] italic">
                    Full token only shown once at mint time. Revoke + remint to get a new URL.
                  </p>
                </div>
              )}
              <button
                type="button"
                onClick={() => void revoke()}
                disabled={working}
                className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded border border-danger/40 text-danger hover:bg-danger/10 disabled:opacity-50"
              >
                <Trash2 size={11} /> Revoke share
              </button>
            </>
          ) : (
            <>
              <div className="border border-warning/40 bg-warning/10 rounded p-3 text-[11px] text-warning space-y-2">
                <p className="font-medium">Read this before sharing:</p>
                <ul className="list-disc pl-4 space-y-1">
                  <li>Anyone with the link can read all rows that match this view's filter — current and future.</li>
                  <li>The link cannot be re-issued — revoking creates a new token.</li>
                  <li>"Current user" filters are not allowed (the link has no user context).</li>
                </ul>
                <label className="inline-flex items-center gap-1.5 text-text">
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                  />
                  I understand and want to share this view publicly.
                </label>
              </div>
              <button
                type="button"
                onClick={() => void mint()}
                disabled={!acknowledged || working}
                className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {working ? <Loader2 size={11} className="animate-spin" /> : <Share2 size={11} />}
                Generate share link
              </button>
            </>
          )}
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
