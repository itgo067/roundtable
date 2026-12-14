import { useState, useCallback, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { PrismLight as SyntaxHighlighter } from 'react-syntax-highlighter';
import type { Components } from 'react-markdown';
import { unwrapWholePresentationFence } from '../lib/markdown';

// Register only the languages we expect to see in AI responses. Using the
// light build avoids bundling all ~200 Prism language definitions
// (~600 KB+ raw) while keeping syntax highlighting for the common cases.
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash';
import c from 'react-syntax-highlighter/dist/esm/languages/prism/c';
import cpp from 'react-syntax-highlighter/dist/esm/languages/prism/cpp';
import csharp from 'react-syntax-highlighter/dist/esm/languages/prism/csharp';
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css';
import go from 'react-syntax-highlighter/dist/esm/languages/prism/go';
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup';
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java';
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json';
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx';
import kotlin from 'react-syntax-highlighter/dist/esm/languages/prism/kotlin';
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown';
import php from 'react-syntax-highlighter/dist/esm/languages/prism/php';
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python';
import ruby from 'react-syntax-highlighter/dist/esm/languages/prism/ruby';
import rust from 'react-syntax-highlighter/dist/esm/languages/prism/rust';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql';
import swift from 'react-syntax-highlighter/dist/esm/languages/prism/swift';
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx';
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript';
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml';

SyntaxHighlighter.registerLanguage('bash', bash);
SyntaxHighlighter.registerLanguage('c', c);
SyntaxHighlighter.registerLanguage('cpp', cpp);
SyntaxHighlighter.registerLanguage('csharp', csharp);
SyntaxHighlighter.registerLanguage('css', css);
SyntaxHighlighter.registerLanguage('go', go);
SyntaxHighlighter.registerLanguage('html', markup);
SyntaxHighlighter.registerLanguage('xml', markup);
SyntaxHighlighter.registerLanguage('java', java);
SyntaxHighlighter.registerLanguage('javascript', javascript);
SyntaxHighlighter.registerLanguage('js', javascript);
SyntaxHighlighter.registerLanguage('json', json);
SyntaxHighlighter.registerLanguage('jsx', jsx);
SyntaxHighlighter.registerLanguage('kotlin', kotlin);
SyntaxHighlighter.registerLanguage('markdown', markdown);
SyntaxHighlighter.registerLanguage('php', php);
SyntaxHighlighter.registerLanguage('python', python);
SyntaxHighlighter.registerLanguage('ruby', ruby);
SyntaxHighlighter.registerLanguage('rust', rust);
SyntaxHighlighter.registerLanguage('sql', sql);
SyntaxHighlighter.registerLanguage('swift', swift);
SyntaxHighlighter.registerLanguage('tsx', tsx);
SyntaxHighlighter.registerLanguage('typescript', typescript);
SyntaxHighlighter.registerLanguage('yaml', yaml);

const SAFE_PROTOCOLS = /^(https?:|mailto:|#)/i;

function safeHref(raw: string): string {
  return SAFE_PROTOCOLS.test(raw) ? raw : '#';
}

/*
 * Syntax theme built on the app's semantic CSS variables, so the same object
 * reads correctly on the light surface and in dark mode (the variables flip
 * with data-theme; no JS theme detection, no re-render). Hues come only from
 * the brand vocabulary: ink for structure, cobalt for keywords, success for
 * strings, warning for literals, ink-3 for comments. All are AA on surface.
 */
const BASE_CODE: CSSProperties = {
  color: 'var(--text-1)',
  background: 'none',
  fontFamily: 'var(--font-mono)',
  fontSize: '0.8125rem',
  lineHeight: 1.6,
  textAlign: 'left',
  whiteSpace: 'pre',
  wordSpacing: 'normal',
  wordBreak: 'normal',
  tabSize: 2,
  hyphens: 'none',
};
const tone = (color: string, extra?: CSSProperties): CSSProperties => ({ color, ...extra });
const CODE_THEME: Record<string, CSSProperties> = {
  'code[class*="language-"]': BASE_CODE,
  'pre[class*="language-"]': {
    ...BASE_CODE,
    margin: 0,
    padding: '0.875rem 1rem',
    overflow: 'auto',
  },
  comment: tone('var(--text-3)', { fontStyle: 'italic' }),
  prolog: tone('var(--text-3)'),
  doctype: tone('var(--text-3)'),
  cdata: tone('var(--text-3)'),
  punctuation: tone('var(--text-2)'),
  operator: tone('var(--text-2)'),
  keyword: tone('var(--accent-text)'),
  atrule: tone('var(--accent-text)'),
  selector: tone('var(--accent-text)'),
  tag: tone('var(--accent-text)'),
  important: tone('var(--accent-text)', { fontWeight: 600 }),
  string: tone('var(--success)'),
  char: tone('var(--success)'),
  'attr-value': tone('var(--success)'),
  regex: tone('var(--success)'),
  url: tone('var(--success)'),
  inserted: tone('var(--success)'),
  number: tone('var(--warning)'),
  boolean: tone('var(--warning)'),
  constant: tone('var(--warning)'),
  symbol: tone('var(--warning)'),
  function: tone('var(--text-1)', { fontWeight: 600 }),
  'class-name': tone('var(--text-1)', { fontWeight: 600 }),
  builtin: tone('var(--text-1)', { fontWeight: 600 }),
  property: tone('var(--text-1)'),
  'attr-name': tone('var(--text-2)'),
  variable: tone('var(--text-1)'),
  entity: tone('var(--text-2)'),
  deleted: tone('var(--danger)'),
  bold: { fontWeight: 600 },
  italic: { fontStyle: 'italic' },
};

function CopyIcon() {
  return (
    <svg
      className="w-4 h-4"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      className="w-4 h-4"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="5 12.5 10 17.5 19 7.5" />
    </svg>
  );
}

interface CodeBlockProps {
  language: string;
  children: string;
}

function CodeBlock({ language, children }: CodeBlockProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(children);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Silently fail if clipboard is unavailable
    }
  }, [children]);

  const copyLabel = copied ? t('common.code.copied') : t('common.code.copy');

  return (
    <div
      className="my-3 overflow-hidden"
      style={{
        border: '1px solid var(--border)',
        borderRadius: 'var(--r-md)',
        backgroundColor: 'var(--bg-surface)',
      }}
    >
      <div
        className="flex items-center justify-between py-1 pl-3 pr-1"
        style={{ borderBottom: '1px solid var(--border)' }}
      >
        <span className="font-mono-ui text-xs" style={{ color: 'var(--text-3)' }}>
          {language}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="icon-btn"
          style={{
            width: 28,
            height: 28,
            color: copied ? 'var(--success)' : undefined,
          }}
          aria-label={copyLabel}
          title={copyLabel}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </button>
      </div>
      <SyntaxHighlighter
        language={language === 'text' ? 'text' : language}
        style={CODE_THEME}
        customStyle={{
          margin: 0,
          border: 'none',
          borderRadius: 0,
          background: 'transparent',
          padding: '0.875rem 1rem',
        }}
      >
        {children}
      </SyntaxHighlighter>
    </div>
  );
}

interface MarkdownContentProps {
  content: string;
}

/**
 * Model output as Markdown. Typography, lists, quotes, tables and links come
 * from `.markdown-body` in index.css (one source of truth); the overrides here
 * only add behaviour: safe links in a new tab, a scroll wrapper for wide
 * tables, and highlighted code blocks with a copy button.
 */
export function MarkdownContent({ content }: MarkdownContentProps) {
  const visibleContent = unwrapWholePresentationFence(content);
  const components: Components = {
    table({ children }) {
      return (
        <div
          className="my-3 overflow-x-auto"
          style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)' }}
        >
          <table className="min-w-full [&_tr:last-child>td]:border-b-0" style={{ margin: 0 }}>
            {children}
          </table>
        </div>
      );
    },
    a({ href, children, ...props }) {
      const safeUrl = href ? safeHref(href) : '#';
      return (
        <a href={safeUrl} target="_blank" rel="noopener noreferrer" {...props}>
          {children}
        </a>
      );
    },
    code({ className, children, ...props }: React.ComponentProps<'code'> & { inline?: boolean }) {
      const match = /language-(\w+)/.exec(className || '');
      // A fence without a language still spans lines: treat it as a block.
      const isInline = !match && !String(children).includes('\n');

      if (isInline) {
        return <code {...props}>{children}</code>;
      }

      const language = match ? match[1] : 'text';
      const codeString = String(children).replace(/\n$/, '');

      return <CodeBlock language={language}>{codeString}</CodeBlock>;
    },
    pre({ children }) {
      // react-markdown wraps block code in <pre><code>; we render the code block
      // inside the custom code component, so we avoid double <pre> wrapping here.
      return <>{children}</>;
    },
  };

  return (
    <div className="markdown-body chat-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {visibleContent}
      </ReactMarkdown>
    </div>
  );
}
