"use client";

import { useEffect, useState, use } from "react";
import { Upload, Loader2, Trash2, ShieldCheck } from "lucide-react";
import { useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import { api, ApiError } from "../../../../../src/lib/api-client";
import { useToast } from "../../../../../src/components/ui/Toast";
import { WorkspaceCaptchaSettings } from "../../../../../src/components/settings/WorkspaceCaptchaSettings";

type FileSettings = {
  workspaceId: string;
  s3Endpoint: string | null;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  hasSecret: boolean;
  s3UsePathStyle: boolean;
  publicBaseUrl: string | null;
  maxFileSizeBytes: number;
  allowedExtensions: string[];
  scannerUrl: string | null;
  updatedAt: string;
};

const DEFAULT_EXTS = ["pdf", "doc", "docx", "xls", "xlsx", "csv", "txt", "md", "png", "jpg", "jpeg", "gif", "webp"];
const MB = 1024 * 1024;

export default function UploadsSettingsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const { data: workspaces, isLoading: wsLoading } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<FileSettings | null>(null);

  const [s3Endpoint, setS3Endpoint] = useState("");
  const [s3Region, setS3Region] = useState("us-east-1");
  const [s3Bucket, setS3Bucket] = useState("");
  const [s3AccessKeyId, setS3AccessKeyId] = useState("");
  const [s3SecretAccessKey, setS3SecretAccessKey] = useState("");
  const [s3UsePathStyle, setS3UsePathStyle] = useState(false);
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [maxFileSizeMB, setMaxFileSizeMB] = useState(25);
  const [allowedExtensions, setAllowedExtensions] = useState<string>(DEFAULT_EXTS.join(", "));
  const [scannerUrl, setScannerUrl] = useState("");

  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    setLoading(true);
    api
      .get<FileSettings | null>(`/workspaces/${workspace.id}/file-settings`)
      .then((data) => {
        if (cancelled) return;
        setSettings(data);
        if (data) {
          setS3Endpoint(data.s3Endpoint ?? "");
          setS3Region(data.s3Region);
          setS3Bucket(data.s3Bucket);
          setS3AccessKeyId(data.s3AccessKeyId);
          setS3UsePathStyle(data.s3UsePathStyle);
          setPublicBaseUrl(data.publicBaseUrl ?? "");
          setMaxFileSizeMB(Math.round(data.maxFileSizeBytes / MB));
          setAllowedExtensions(data.allowedExtensions.join(", "));
          setScannerUrl(data.scannerUrl ?? "");
        }
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 403) {
          toast("error", "Admin access required");
        } else {
          toast("error", "Failed to load upload settings");
        }
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [workspace, toast]);

  async function handleSave() {
    if (!workspace) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        s3Endpoint: s3Endpoint || null,
        s3Region,
        s3Bucket,
        s3AccessKeyId,
        s3UsePathStyle,
        publicBaseUrl: publicBaseUrl || null,
        maxFileSizeBytes: Math.max(1, maxFileSizeMB) * MB,
        allowedExtensions: allowedExtensions
          .split(",")
          .map((s) => s.trim().replace(/^\./, "").toLowerCase())
          .filter(Boolean),
        scannerUrl: scannerUrl || null,
      };
      if (s3SecretAccessKey.trim().length > 0) {
        body.s3SecretAccessKey = s3SecretAccessKey;
      }
      const data = await api.put<FileSettings>(
        `/workspaces/${workspace.id}/file-settings`,
        body,
      );
      setSettings(data);
      setS3SecretAccessKey("");
      toast("success", "Upload settings saved");
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "Failed to save";
      toast("error", msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    if (!workspace || !confirm("Disable uploads for this workspace? Existing files will remain but new uploads will be blocked.")) return;
    try {
      await api.delete(`/workspaces/${workspace.id}/file-settings`);
      setSettings(null);
      setS3Bucket("");
      setS3AccessKeyId("");
      setS3SecretAccessKey("");
      toast("success", "Upload settings cleared");
    } catch {
      toast("error", "Failed to clear settings");
    }
  }

  if (wsLoading || loading) {
    return (
      <div className="p-8 flex items-center justify-center text-text-muted">
        <Loader2 className="animate-spin mr-2" /> Loading…
      </div>
    );
  }

  return (
    <div className="p-8 max-w-3xl">
      <div className="flex items-center gap-3 mb-6">
        <Upload className="text-accent" />
        <h1 className="text-xl font-semibold">File Uploads & S3 Storage</h1>
      </div>

      <p className="text-sm text-text-muted mb-6">
        Configure where task and comment attachments are stored. Each workspace uses its
        own S3-compatible bucket. Credentials are encrypted at rest.
      </p>

      <div className="space-y-5">
        <Section title="S3-compatible bucket">
          <Field label="Endpoint (optional)" hint="Leave blank to use AWS S3. Example: https://s3.us-east-1.amazonaws.com or https://r2.cloudflarestorage.com">
            <input value={s3Endpoint} onChange={(e) => setS3Endpoint(e.target.value)} className={inputCls} placeholder="https://…" />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Region">
              <input value={s3Region} onChange={(e) => setS3Region(e.target.value)} className={inputCls} />
            </Field>
            <Field label="Bucket">
              <input value={s3Bucket} onChange={(e) => setS3Bucket(e.target.value)} className={inputCls} placeholder="my-axon-attachments" />
            </Field>
          </div>
          <Field label="Access Key ID">
            <input value={s3AccessKeyId} onChange={(e) => setS3AccessKeyId(e.target.value)} className={inputCls} autoComplete="off" />
          </Field>
          <Field label="Secret Access Key" hint={settings?.hasSecret ? "Stored. Leave blank to keep the existing one." : "Required on first save."}>
            <input
              type="password"
              value={s3SecretAccessKey}
              onChange={(e) => setS3SecretAccessKey(e.target.value)}
              className={inputCls}
              autoComplete="off"
              placeholder={settings?.hasSecret ? "••••••••" : ""}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={s3UsePathStyle}
              onChange={(e) => setS3UsePathStyle(e.target.checked)}
            />
            Use path-style URLs (required for MinIO, Backblaze B2)
          </label>
          <Field label="Public base URL (optional)" hint="If your bucket is fronted by a CDN, set the public URL here. Otherwise files are served via signed URLs from the API.">
            <input value={publicBaseUrl} onChange={(e) => setPublicBaseUrl(e.target.value)} className={inputCls} placeholder="https://cdn.example.com/attachments" />
          </Field>
        </Section>

        <Section title="Upload policy">
          <Field label="Maximum file size (MB)">
            <input
              type="number"
              min={1}
              max={500}
              value={maxFileSizeMB}
              onChange={(e) => setMaxFileSizeMB(Number(e.target.value))}
              className={inputCls}
            />
          </Field>
          <Field label="Allowed extensions" hint="Comma-separated, no dots. Files are also content-sniffed against magic bytes — the extension alone is never trusted.">
            <input value={allowedExtensions} onChange={(e) => setAllowedExtensions(e.target.value)} className={inputCls} />
          </Field>
        </Section>

        <Section title="Virus scanning (optional)">
          <Field
            label="Scanner URL"
            hint="If set, every uploaded file is POSTed to this URL as multipart/form-data. The endpoint must return JSON of the form { infected: boolean }. ClamAV-rest is a common choice."
          >
            <input value={scannerUrl} onChange={(e) => setScannerUrl(e.target.value)} className={inputCls} placeholder="http://clamav-rest:8080/scan" />
          </Field>
          {scannerUrl && (
            <div className="flex items-center gap-2 text-xs text-success">
              <ShieldCheck size={14} /> Scanning is active for new uploads.
            </div>
          )}
        </Section>

        <div className="flex items-center gap-3 pt-2">
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 bg-accent hover:bg-accent-hover text-white rounded-md text-sm font-medium disabled:opacity-50 flex items-center gap-2"
          >
            {saving && <Loader2 className="animate-spin" size={14} />}
            Save settings
          </button>
          {settings && (
            <button
              onClick={handleClear}
              className="px-3 py-2 text-sm text-danger hover:bg-danger/10 rounded-md flex items-center gap-2"
            >
              <Trash2 size={14} /> Disable uploads
            </button>
          )}
        </div>
      </div>

      {workspace && (
        <div className="mt-10 pt-8 border-t border-border">
          <WorkspaceCaptchaSettings workspaceId={workspace.id} />
        </div>
      )}
    </div>
  );
}

const inputCls =
  "w-full px-3 py-1.5 bg-surface border border-border rounded-md text-sm focus:outline-none focus:border-accent";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-surface-2 rounded-lg p-5 space-y-3 border border-border">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-text-muted mb-1">{label}</label>
      {children}
      {hint && <p className="text-xs text-text-muted mt-1">{hint}</p>}
    </div>
  );
}
