"use client";

import { createContext, useContext, useState, useCallback, useEffect } from "react";
import { X, CheckCircle, AlertCircle, Info } from "lucide-react";
import { onWorkRefusal } from "../../lib/work-refusal";

type ToastType = "success" | "error" | "info";

/** A button shown in the toast, such as "Reload". Optional: most toasts have none. */
export type ToastAction = { label: string; onClick: () => void };

type ToastItem = {
  id: string;
  type: ToastType;
  message: string;
  action?: ToastAction;
};

type ToastContextType = {
  toast: (type: ToastType, message: string, action?: ToastAction) => void;
};

const ToastContext = createContext<ToastContextType>({ toast: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

const icons: Record<ToastType, React.ReactNode> = {
  success: <CheckCircle size={16} className="text-success" />,
  error: <AlertCircle size={16} className="text-danger" />,
  info: <Info size={16} className="text-info" />,
};

const bgClasses: Record<ToastType, string> = {
  success: "border-success/30",
  error: "border-danger/30",
  info: "border-info/30",
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toast = useCallback((type: ToastType, message: string, action?: ToastAction) => {
    const id = Math.random().toString(36).slice(2);
    // The same error twice is one message: a missing right is told here and often by the screen, too.
    setToasts((prev) =>
      type === "error" && prev.some((shown) => shown.type === type && shown.message === message)
        ? prev
        : [...prev.slice(-2), { id, type, message, action }],
    );
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  useEffect(() => onWorkRefusal((message) => toast("error", message)), [toast]);

  const dismiss = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div className="fixed top-4 right-4 z-[100] flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-lg border bg-surface shadow-lg animate-in slide-in-from-right duration-200 ${bgClasses[t.type]}`}
          >
            {icons[t.type]}
            <p className="text-sm text-text flex-1">{t.message}</p>
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  t.action?.onClick();
                  dismiss(t.id);
                }}
                className="text-sm font-medium text-accent hover:text-accent-hover"
              >
                {t.action.label}
              </button>
            )}
            <button type="button" onClick={() => dismiss(t.id)} className="text-text-muted hover:text-text">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
