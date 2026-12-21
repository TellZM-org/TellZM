"use client";

import type { AccessMode, BaseField, WriteOperation } from "@axon/shared-types";

/**
 * Shared config sub-components for the Data API create + edit forms
 * (feature 069 CreateApiModal, feature 070 EditApiModal). Pulled out so both
 * forms render the identical access-mode toggle, field-allowlist pickers,
 * and public-acknowledgement checkbox instead of duplicating ~120 lines of
 * markup per copy.
 *
 * Feature 071 US2: write ops (create/update/delete), writable + required
 * field pickers, and a separate anonymous-write acknowledgement.
 */

type AccessModeToggleProps = {
  value: AccessMode;
  onChange: (mode: AccessMode) => void;
};

export function AccessModeToggle({ value, onChange }: AccessModeToggleProps) {
  return (
    <div>
      <span className="block text-sm font-medium text-text mb-1.5">Access mode</span>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onChange("authenticated")}
          className={`px-3 py-1.5 text-sm rounded-md border transition-colors ${
            value === "authenticated"
              ? "bg-accent text-white border-accent"
              : "border-border text-text-muted hover:text-text"
          }`}
        >
          Authenticated
        </button>
        <button
          type="button"
          onClick={() => onChange("public")}
          className={`px-3 py-1.5 text-sm rounded-md border transition-colors ${
            value === "public"
              ? "bg-accent text-white border-accent"
              : "border-border text-text-muted hover:text-text"
          }`}
        >
          Public
        </button>
      </div>
    </div>
  );
}

type FieldAllowlistPickersProps = {
  fields: BaseField[];
  exposedFieldIds: string[];
  queryableFieldIds: string[];
  onToggleExposed: (fieldId: string) => void;
  onToggleQueryable: (fieldId: string) => void;
};

export function FieldAllowlistPickers({
  fields,
  exposedFieldIds,
  queryableFieldIds,
  onToggleExposed,
  onToggleQueryable,
}: FieldAllowlistPickersProps) {
  return (
    <>
      <div>
        <span className="block text-sm font-medium text-text mb-1.5">
          Return allowlist (fields this endpoint may ever return)
        </span>
        <div className="space-y-1 max-h-40 overflow-y-auto border border-border rounded-md p-2">
          {fields.map((f) => (
            <label key={f.id} className="flex items-center gap-2 text-sm text-text">
              <input
                type="checkbox"
                checked={exposedFieldIds.includes(f.id)}
                onChange={() => onToggleExposed(f.id)}
              />
              {f.name}
            </label>
          ))}
        </div>
      </div>

      <div>
        <span className="block text-sm font-medium text-text mb-1.5">
          Queryable fields (callers may filter on these)
        </span>
        <div className="space-y-1 max-h-40 overflow-y-auto border border-border rounded-md p-2">
          {fields.map((f) => (
            <label
              key={f.id}
              className={`flex items-center gap-2 text-sm ${
                exposedFieldIds.includes(f.id) ? "text-text" : "text-text-muted opacity-50"
              }`}
            >
              <input
                type="checkbox"
                disabled={!exposedFieldIds.includes(f.id)}
                checked={queryableFieldIds.includes(f.id)}
                onChange={() => onToggleQueryable(f.id)}
              />
              {f.name}
            </label>
          ))}
        </div>
      </div>
    </>
  );
}

type WritableFieldPickerProps = {
  fields: BaseField[];
  writableFieldIds: string[];
  onToggleWritable: (fieldId: string) => void;
};

/** Multi-select for fields an external caller may set on create/update (071). */
export function WritableFieldPicker({
  fields,
  writableFieldIds,
  onToggleWritable,
}: WritableFieldPickerProps) {
  return (
    <div>
      <span className="block text-sm font-medium text-text mb-1.5">
        Writable fields (callers may set these on create/update)
      </span>
      <div className="space-y-1 max-h-40 overflow-y-auto border border-border rounded-md p-2">
        {fields.map((f) => (
          <label key={f.id} className="flex items-center gap-2 text-sm text-text">
            <input
              type="checkbox"
              checked={writableFieldIds.includes(f.id)}
              onChange={() => onToggleWritable(f.id)}
            />
            {f.name}
          </label>
        ))}
      </div>
    </div>
  );
}

type RequiredWritableFieldPickerProps = {
  fields: BaseField[];
  writableFieldIds: string[];
  requiredWritableFieldIds: string[];
  onToggleRequired: (fieldId: string) => void;
};

/** Required-on-create multi-select constrained to ⊆ writable allowlist (071 US2). */
export function RequiredWritableFieldPicker({
  fields,
  writableFieldIds,
  requiredWritableFieldIds,
  onToggleRequired,
}: RequiredWritableFieldPickerProps) {
  return (
    <div>
      <span className="block text-sm font-medium text-text mb-1.5">
        Required on create (must be in the writable allowlist)
      </span>
      <div className="space-y-1 max-h-40 overflow-y-auto border border-border rounded-md p-2">
        {fields.map((f) => (
          <label
            key={f.id}
            className={`flex items-center gap-2 text-sm ${
              writableFieldIds.includes(f.id) ? "text-text" : "text-text-muted opacity-50"
            }`}
          >
            <input
              type="checkbox"
              disabled={!writableFieldIds.includes(f.id)}
              checked={requiredWritableFieldIds.includes(f.id)}
              onChange={() => onToggleRequired(f.id)}
            />
            {f.name}
          </label>
        ))}
      </div>
    </div>
  );
}

const WRITE_OP_OPTIONS: { op: WriteOperation; label: string }[] = [
  { op: "create", label: "Allow create (POST /records)" },
  { op: "update", label: "Allow update (PATCH /records/:id)" },
  { op: "delete", label: "Allow delete (DELETE /records/:id)" },
];

type WriteOperationsToggleProps = {
  value: WriteOperation[];
  onChange: (ops: WriteOperation[]) => void;
};

/** Toggles for create / update / delete write operations (071 US2). */
export function WriteOperationsToggle({ value, onChange }: WriteOperationsToggleProps) {
  function toggle(op: WriteOperation) {
    onChange(value.includes(op) ? value.filter((o) => o !== op) : [...value, op]);
  }

  return (
    <div>
      <span className="block text-sm font-medium text-text mb-1.5">Write operations</span>
      <div className="space-y-1.5">
        {WRITE_OP_OPTIONS.map(({ op, label }) => (
          <label key={op} className="flex items-center gap-2 text-sm text-text">
            <input
              type="checkbox"
              checked={value.includes(op)}
              onChange={() => toggle(op)}
            />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}

/** Optional daily CREATE cap (empty = unlimited). Shown with write config. */
export function DailyWriteQuotaInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <div>
      <label htmlFor="dta-daily-write-quota" className="block text-sm font-medium text-text mb-1.5">
        Daily write quota
      </label>
      <input
        id="dta-daily-write-quota"
        type="number"
        min={1}
        step={1}
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Unlimited"
        className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
      />
      <p className="mt-1 text-xs text-text-muted">
        Max CREATE requests per UTC day for this endpoint. Leave empty for unlimited.
      </p>
    </div>
  );
}

type PublicAcknowledgeCheckboxProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
};

export function PublicAcknowledgeCheckbox({ checked, onChange }: PublicAcknowledgeCheckboxProps) {
  return (
    <label className="flex items-start gap-2 text-sm text-text bg-warning/10 border border-warning/30 rounded-md p-3">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5"
      />
      <span>
        I understand anyone with the link can read the selected fields — no
        authentication required.
      </span>
    </label>
  );
}

type AnonymousWriteAcknowledgeCheckboxProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
};

/** Separate, stronger ack for anonymous writes on a public endpoint (071 FR-006). */
export function AnonymousWriteAcknowledgeCheckbox({
  checked,
  onChange,
}: AnonymousWriteAcknowledgeCheckboxProps) {
  return (
    <label className="flex items-start gap-2 text-sm text-text bg-danger/10 border border-danger/30 rounded-md p-3">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5"
      />
      <span>
        I understand anyone with the link can write to this table
        (create/update/delete as configured) — no authentication required.
        This is separate from allowing public reads.
      </span>
    </label>
  );
}
