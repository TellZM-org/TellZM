import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import {
  ALL_DOC_PAGES,
  findDocPage,
  siblingPages,
} from "../../../content/docs/manifest";
import { readDocsPage } from "../../../src/lib/docs-text";
import { MobileNav } from "../_components/MobileNav";
import { DocsTOC } from "../_components/DocsTOC";
import { PrevNext } from "../_components/PrevNext";
import { CodeBlock } from "../_components/CodeBlock";
import { AnchorHeading } from "../_components/AnchorHeading";
import { Callout, parseCalloutFromBlockquote } from "../_components/Callout";

type Params = { slug: string[] };

export async function generateStaticParams(): Promise<Params[]> {
  return ALL_DOC_PAGES.map((p) => ({ slug: p.slug.split("/") }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = findDocPage(slug.join("/"));
  if (!page) return {};
  return {
    title: page.title,
    description: page.summary,
    alternates: {
      canonical: `/docs/${page.slug}`,
    },
  };
}

export default async function DocPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const slugString = slug.join("/");
  const page = findDocPage(slugString);
  if (!page) notFound();

  const markdown = await readDocsPage(page);

  // Strip a leading H1 — the layout renders it from the manifest title so we
  // avoid duplicate display.
  const stripped = stripLeadingH1(markdown);
  const { prev, next } = siblingPages(slugString);

  return (
    <div className="flex gap-10">
      <article className="flex-1 min-w-0 max-w-3xl">
        <MobileNav />

        {/* Breadcrumb */}
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-1.5 text-[12px] text-text-muted mb-4"
        >
          <Link href="/docs" className="hover:text-text transition-colors">
            Docs
          </Link>
          <ChevronRight size={12} />
          <Link
            href={`/docs/${page.sectionFirstSlug}`}
            className="hover:text-text transition-colors"
          >
            {page.sectionTitle}
          </Link>
          {page.slug !== page.sectionSlug && (
            <>
              <ChevronRight size={12} />
              <span className="text-text">{page.title}</span>
            </>
          )}
        </nav>

        {/* Title + lead */}
        <header className="mb-10">
          <h1 className="text-4xl font-semibold tracking-tight text-text mb-3">
            {page.title}
          </h1>
          {page.summary && (
            <p className="text-lg text-text-muted leading-relaxed">{page.summary}</p>
          )}
        </header>

        {/* Body */}
        <div className="docs-content text-text leading-relaxed [&>p]:my-5 [&>ul]:my-5 [&>ol]:my-5 [&>p]:text-[15px] [&_li]:text-[15px] [&_li]:my-1.5 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_a:not(.no-underline)]:text-accent [&_a:not(.no-underline)]:no-underline hover:[&_a:not(.no-underline)]:underline [&_strong]:font-semibold [&_strong]:text-text [&_table]:my-6 [&_table]:w-full [&_table]:text-[14px] [&_th]:text-left [&_th]:font-semibold [&_th]:text-text [&_th]:border-b [&_th]:border-border [&_th]:py-2 [&_th]:px-3 [&_td]:border-b [&_td]:border-border/50 [&_td]:py-2 [&_td]:px-3 [&_:not(pre)>code]:bg-surface-2 [&_:not(pre)>code]:text-[13px] [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:rounded [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-text">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeHighlight]}
            components={{
              h1: () => null, // body H1s collapsed into header above
              h2: ({ children }) => <AnchorHeading level={2}>{children}</AnchorHeading>,
              h3: ({ children }) => <AnchorHeading level={3}>{children}</AnchorHeading>,
              blockquote: ({ children }) => {
                const callout = parseCalloutFromBlockquote(children);
                if (callout) {
                  return <Callout type={callout.type}>{callout.body}</Callout>;
                }
                return (
                  <blockquote className="my-6 pl-4 border-l-2 border-border text-text-muted italic">
                    {children}
                  </blockquote>
                );
              },
              pre: ({ children }) => {
                // react-markdown wraps the <code> as the single child of <pre>.
                // Pull the language class + raw text so the CodeBlock wrapper
                // can drive the chip + copy button.
                const codeEl = Array.isArray(children) ? children[0] : children;
                const props =
                  codeEl && typeof codeEl === "object" && "props" in codeEl
                    ? (codeEl as { props: { className?: string; children?: React.ReactNode } })
                        .props
                    : { className: "", children: "" };
                const lang = props.className?.match(/language-([\w-]+)/)?.[1];
                const raw = extractText(props.children);
                return (
                  <CodeBlock language={lang} raw={raw}>
                    {children}
                  </CodeBlock>
                );
              },
              hr: () => <hr className="my-10 border-border" />,
            }}
          >
            {stripped}
          </ReactMarkdown>
        </div>

        <PrevNext prev={prev} next={next} />
      </article>

      {/* TOC (xl+) */}
      <aside className="hidden xl:block w-48 shrink-0">
        <DocsTOC />
      </aside>
    </div>
  );
}

function stripLeadingH1(md: string): string {
  // If the file starts with an H1, drop it. This is the standard pattern in
  // our content files — the manifest already provides the title.
  return md.replace(/^\s*#\s+.+\n+/, "");
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: React.ReactNode } }).props;
    return extractText(props?.children ?? "");
  }
  return "";
}
