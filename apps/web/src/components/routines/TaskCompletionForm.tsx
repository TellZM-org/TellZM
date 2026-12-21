"use client";

import { useState } from "react";
import { Check, X, Lock, Send, ClipboardCheck, Eye } from "lucide-react";

type FieldDef = {
  name: string;
  type: "text" | "number" | "date" | "datetime" | "select";
  options?: string[];
};

type CompletionResult = {
  completionData?: Record<string, unknown>;
  completionStatus: string;
};

type Props = {
  taskType: string;
  config: Record<string, unknown> | null;
  onComplete: (data: CompletionResult) => void;
  disabled?: boolean;
};

export function TaskCompletionForm({ taskType, config, onComplete, disabled }: Props) {
  if (disabled) {
    return (
      <div className="flex items-center gap-2 px-3 py-2 bg-surface border border-border rounded-md">
        <Lock size={14} className="text-text-muted" />
        <span className="text-xs text-text-muted">Locked</span>
      </div>
    );
  }

  switch (taskType) {
    case "DATA_COLLECTION":
      return <DataCollectionForm config={config} onComplete={onComplete} />;
    case "CONFIRMATION":
      return <ConfirmationForm onComplete={onComplete} />;
    case "APPROVAL":
      return <ApprovalForm onComplete={onComplete} />;
    case "VALIDATION":
      return <ValidationForm config={config} onComplete={onComplete} />;
    case "REVIEW":
      return <ReviewForm onComplete={onComplete} />;
    case "CALCULATION":
      return <CalculationForm config={config} onComplete={onComplete} />;
    default:
      return (
        <button
          onClick={() => onComplete({ completionStatus: "completed" })}
          className="px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
        >
          Mark Complete
        </button>
      );
  }
}

function DataCollectionForm({
  config,
  onComplete,
}: {
  config: Record<string, unknown> | null;
  onComplete: (data: CompletionResult) => void;
}) {
  const fields = Array.isArray(config?.fields) ? (config.fields as FieldDef[]) : [];
  const [values, setValues] = useState<Record<string, string>>({});

  const handleSubmit = () => {
    onComplete({
      completionData: { ...values },
      completionStatus: "submitted",
    });
  };

  const updateField = (name: string, value: string) => {
    setValues((prev) => ({ ...prev, [name]: value }));
  };

  if (fields.length === 0) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-text-muted">No fields configured.</p>
        <button
          onClick={handleSubmit}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
        >
          <Send size={12} />
          Submit Data
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {fields.map((field) => (
        <div key={field.name}>
          <label className="block text-xs text-text-muted mb-1 capitalize">
            {field.name}
          </label>
          {field.type === "select" && field.options ? (
            <select
              value={values[field.name] ?? ""}
              onChange={(e) => updateField(field.name, e.target.value)}
              className="w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
            >
              <option value="">Select...</option>
              {field.options.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={
                field.type === "number" ? "number" :
                field.type === "date" ? "date" :
                field.type === "datetime" ? "datetime-local" :
                "text"
              }
              value={values[field.name] ?? ""}
              onChange={(e) => updateField(field.name, e.target.value)}
              className="w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50"
              placeholder={field.type === "datetime" ? "Pick date and time" : `Enter ${field.name}...`}
            />
          )}
        </div>
      ))}
      <button
        onClick={handleSubmit}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
      >
        <Send size={12} />
        Submit Data
      </button>
    </div>
  );
}

function ConfirmationForm({
  onComplete,
}: {
  onComplete: (data: CompletionResult) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <button
        onClick={() => onComplete({ completionStatus: "confirmed" })}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-success hover:bg-success/80 rounded-md transition-colors"
      >
        <Check size={12} />
        Confirm
      </button>
      <button
        onClick={() => onComplete({ completionStatus: "rejected" })}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-danger hover:bg-danger/80 rounded-md transition-colors"
      >
        <X size={12} />
        Reject
      </button>
    </div>
  );
}

function ApprovalForm({
  onComplete,
}: {
  onComplete: (data: CompletionResult) => void;
}) {
  const [comment, setComment] = useState("");

  return (
    <div className="space-y-3">
      <p className="text-xs text-text">Review and decide:</p>
      <textarea
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder="Add a comment (optional)..."
        rows={2}
        className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50 resize-none"
      />
      <div className="flex items-center gap-2">
        <button
          onClick={() =>
            onComplete({
              completionData: { comment },
              completionStatus: "approved",
            })
          }
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-success hover:bg-success/80 rounded-md transition-colors"
        >
          <Check size={12} />
          Approve
        </button>
        <button
          onClick={() =>
            onComplete({
              completionData: { comment },
              completionStatus: "rejected",
            })
          }
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-danger hover:bg-danger/80 rounded-md transition-colors"
        >
          <X size={12} />
          Reject
        </button>
      </div>
    </div>
  );
}

function ValidationForm({
  config,
  onComplete,
}: {
  config: Record<string, unknown> | null;
  onComplete: (data: CompletionResult) => void;
}) {
  const criteria = Array.isArray(config?.criteria) ? (config.criteria as string[]) : [];
  const [results, setResults] = useState<Record<number, boolean>>({});

  const allMarked = criteria.length > 0 && criteria.every((_, i) => results[i] !== undefined);
  const anyFailed = Object.values(results).some((v) => v === false);

  const handleSubmit = () => {
    onComplete({
      completionData: {
        criteria: criteria.map((c, i) => ({ criterion: c, passed: results[i] ?? false })),
      },
      completionStatus: anyFailed ? "failed" : "passed",
    });
  };

  if (criteria.length === 0) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-text-muted">No validation criteria configured.</p>
        <div className="flex items-center gap-2">
          <button
            onClick={() => onComplete({ completionStatus: "passed" })}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-success hover:bg-success/80 rounded-md transition-colors"
          >
            <ClipboardCheck size={12} />
            Validated
          </button>
          <button
            onClick={() => onComplete({ completionStatus: "failed" })}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-danger hover:bg-danger/80 rounded-md transition-colors"
          >
            <X size={12} />
            Failed
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {criteria.map((criterion, i) => (
        <div
          key={i}
          className="flex items-center gap-2 px-2 py-1.5 rounded-md bg-bg border border-border"
        >
          <span className="flex-1 text-xs text-text">{criterion}</span>
          <button
            onClick={() => setResults((prev) => ({ ...prev, [i]: true }))}
            className={`p-1 rounded transition-colors ${
              results[i] === true
                ? "bg-success/20 text-success"
                : "text-text-muted hover:text-success"
            }`}
          >
            <Check size={12} />
          </button>
          <button
            onClick={() => setResults((prev) => ({ ...prev, [i]: false }))}
            className={`p-1 rounded transition-colors ${
              results[i] === false
                ? "bg-danger/20 text-danger"
                : "text-text-muted hover:text-danger"
            }`}
          >
            <X size={12} />
          </button>
        </div>
      ))}
      <button
        onClick={handleSubmit}
        disabled={!allMarked}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <ClipboardCheck size={12} />
        Submit Validation
      </button>
    </div>
  );
}

function ReviewForm({
  onComplete,
}: {
  onComplete: (data: CompletionResult) => void;
}) {
  const [comments, setComments] = useState("");

  return (
    <div className="space-y-3">
      <textarea
        value={comments}
        onChange={(e) => setComments(e.target.value)}
        placeholder="Write your review comments..."
        rows={3}
        className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50 resize-none"
      />
      <div className="flex items-center gap-2">
        <button
          onClick={() =>
            onComplete({
              completionData: { comments },
              completionStatus: "reviewed",
            })
          }
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
        >
          <Eye size={12} />
          Mark as Reviewed
        </button>
        <button
          onClick={() =>
            onComplete({
              completionData: { comments },
              completionStatus: "rejected",
            })
          }
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-danger hover:bg-danger/80 rounded-md transition-colors"
        >
          <X size={12} />
          Reject
        </button>
      </div>
    </div>
  );
}

function CalculationForm({
  config,
  onComplete,
}: {
  config: Record<string, unknown> | null;
  onComplete: (data: CompletionResult) => void;
}) {
  const formulaText =
    typeof config?.formula === "string" ? config.formula : null;
  const [result, setResult] = useState<string>("");

  const submit = () => {
    const n = Number(result);
    if (Number.isNaN(n)) return;
    onComplete({
      completionData: { result: n, formula: formulaText },
      completionStatus: "acknowledged",
    });
  };

  return (
    <div className="space-y-3">
      {formulaText && (
        <div className="px-3 py-2 bg-bg border border-border rounded-md">
          <span className="text-xs text-text-muted">Formula:</span>
          <span className="ml-2 text-sm text-text font-mono">{formulaText}</span>
        </div>
      )}
      <div className="flex items-center gap-2">
        <input
          type="number"
          step="any"
          value={result}
          onChange={(e) => setResult(e.target.value)}
          placeholder="Enter computed result"
          className="flex-1 px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50"
        />
        <button
          onClick={submit}
          disabled={result.length === 0 || Number.isNaN(Number(result))}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Check size={12} />
          Submit Result
        </button>
      </div>
    </div>
  );
}
