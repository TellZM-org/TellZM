"use client";

import { useEditor, EditorContent } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import { useState, useEffect, useCallback, useRef } from "react";
import {
  Bold,
  Italic,
  Strikethrough,
  Code,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Quote,
  Minus,
  Undo,
  Redo,
  Code2,
  ImagePlus,
  Loader2,
} from "lucide-react";
import { MediaNode } from "./MediaNode";
import { uploadWorkspaceFile } from "../../lib/upload";

type TiptapEditorProps = {
  content: unknown;
  onUpdate: (json: unknown) => void;
  placeholder?: string;
  editable?: boolean;
  compact?: boolean;
  /** Enables attaching media. Without it the upload affordances stay hidden —
   *  there's no workspace to bill the storage to or check access against. */
  workspaceId?: string | undefined;
};

export function TiptapEditor({
  content,
  onUpdate,
  placeholder: _placeholder = "Start writing...",
  editable = true,
  compact = false,
  workspaceId,
}: TiptapEditorProps) {
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Read inside editor callbacks, which capture their first-render closure.
  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  const editorRef = useRef<Editor | null>(null);

  const insertFiles = useCallback(async (ed: Editor, files: File[]) => {
    const ws = workspaceIdRef.current;
    if (!ws || files.length === 0) return;
    setUploading(true);
    setUploadError(null);
    for (const file of files) {
      const result = await uploadWorkspaceFile(ws, file);
      if ("error" in result) {
        setUploadError(result.error);
        break;
      }
      ed.chain().focus().setMedia({
        src: result.data.url,
        filename: result.data.filename,
        mimeType: result.data.mimeType,
      }).run();
    }
    setUploading(false);
  }, []);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit,
      MediaNode,
      Markdown.configure({
        html: false,                // don't pass-through raw HTML — keeps content safe
        transformPastedText: true,  // pasting markdown text gets parsed
        transformCopiedText: true,  // copying out produces markdown
        breaks: true,               // treat line breaks as <br> (preserves multi-line plain text)
        linkify: true,              // auto-link bare URLs
        tightLists: true,           // compact list rendering
      }),
    ],
    content: content as Record<string, unknown> | undefined,
    editable,
    editorProps: {
      handlePaste: (_view, event) => {
        if (!workspaceIdRef.current || !editable) return false;
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length === 0) return false; // not a file paste — let text handling run
        event.preventDefault();
        // editorRef is reassigned on every render, so it holds the live editor.
        const ed = editorRef.current;
        if (ed) void insertFiles(ed, files);
        return true;
      },
      handleDrop: (view, event) => {
        if (!workspaceIdRef.current || !editable) return false;
        const dragEvent = event as DragEvent;
        const files = Array.from(dragEvent.dataTransfer?.files ?? []);
        // No files means an internal node drag — leave that to ProseMirror.
        if (files.length === 0) return false;
        event.preventDefault();
        const ed = editorRef.current;
        if (!ed) return true;
        // Drop where the pointer is, not wherever the caret happened to be.
        const at = view.posAtCoords({ left: dragEvent.clientX, top: dragEvent.clientY });
        if (at) ed.commands.setTextSelection(at.pos);
        void insertFiles(ed, files);
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      setSaveStatus("saving");
      onUpdate(ed.getJSON());
    },
  });

  editorRef.current = editor;

  useEffect(() => {
    if (saveStatus === "saving") {
      const timer = setTimeout(() => setSaveStatus("saved"), 500);
      return () => clearTimeout(timer);
    }
    if (saveStatus === "saved") {
      const timer = setTimeout(() => setSaveStatus("idle"), 2000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [saveStatus]);

  if (!editor) return null;

  return (
    <div className="relative border border-border rounded-md overflow-hidden bg-bg">
      {/* Toolbar */}
      {editable && (
        <div className="flex items-center gap-0.5 px-2 py-1.5 border-b border-border bg-surface flex-wrap">
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleBold().run()}
            active={editor.isActive("bold")}
            title="Bold"
          >
            <Bold size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleItalic().run()}
            active={editor.isActive("italic")}
            title="Italic"
          >
            <Italic size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleStrike().run()}
            active={editor.isActive("strike")}
            title="Strikethrough"
          >
            <Strikethrough size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleCode().run()}
            active={editor.isActive("code")}
            title="Inline code"
          >
            <Code size={14} />
          </ToolbarButton>

          <div className="w-px h-4 bg-border mx-1" />

          {!compact && (
            <>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                active={editor.isActive("heading", { level: 1 })}
                title="Heading 1"
              >
                <Heading1 size={14} />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                active={editor.isActive("heading", { level: 2 })}
                title="Heading 2"
              >
                <Heading2 size={14} />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                active={editor.isActive("heading", { level: 3 })}
                title="Heading 3"
              >
                <Heading3 size={14} />
              </ToolbarButton>

              <div className="w-px h-4 bg-border mx-1" />
            </>
          )}

          <ToolbarButton
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            active={editor.isActive("bulletList")}
            title="Bullet list"
          >
            <List size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            active={editor.isActive("orderedList")}
            title="Numbered list"
          >
            <ListOrdered size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            active={editor.isActive("blockquote")}
            title="Quote"
          >
            <Quote size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            active={editor.isActive("codeBlock")}
            title="Code block"
          >
            <Code2 size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().setHorizontalRule().run()}
            title="Horizontal rule"
          >
            <Minus size={14} />
          </ToolbarButton>

          {workspaceId && (
            <>
              <div className="w-px h-4 bg-border mx-1" />
              <ToolbarButton
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                title="Attach image or file"
              >
                {uploading ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
              </ToolbarButton>
            </>
          )}

          <div className="flex-1" />

          <ToolbarButton
            onClick={() => editor.chain().focus().undo().run()}
            disabled={!editor.can().undo()}
            title="Undo"
          >
            <Undo size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().redo().run()}
            disabled={!editor.can().redo()}
            title="Redo"
          >
            <Redo size={14} />
          </ToolbarButton>

          {saveStatus !== "idle" && (
            <span className="text-[10px] text-text-muted ml-2">
              {saveStatus === "saving" ? "Saving..." : "Saved"}
            </span>
          )}
        </div>
      )}

      {/* Hidden picker backing the toolbar button. Paste and drag-drop go
          through the same upload path in editorProps. */}
      {editable && workspaceId && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (editor) void insertFiles(editor, files);
          }}
        />
      )}

      {uploadError && (
        <p className="px-3 py-1 text-[11px] text-danger border-b border-border">{uploadError}</p>
      )}

      {/* Editor content */}
      <EditorContent
        editor={editor}
        className={`prose prose-invert prose-sm max-w-none focus-within:outline-none [&_.ProseMirror]:outline-none [&_.ProseMirror]:px-3 [&_.ProseMirror]:py-2 ${
          compact ? "[&_.ProseMirror]:min-h-[5.5rem] [&_.ProseMirror]:max-h-[12rem] [&_.ProseMirror]:overflow-y-auto" : "[&_.ProseMirror]:min-h-[120px]"
        }`}
      />
    </div>
  );
}

function ToolbarButton({
  onClick,
  active,
  disabled,
  title,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`p-1 rounded transition-colors ${
        active
          ? "bg-accent/20 text-accent"
          : disabled
            ? "text-text-muted/30 cursor-not-allowed"
            : "text-text-muted hover:text-text hover:bg-surface-2"
      }`}
    >
      {children}
    </button>
  );
}
