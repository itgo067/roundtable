/**
 * Minimal, dependency-free Markdown → HTML renderer for chat messages.
 *
 * Escapes HTML first (so model output can't inject markup), then applies a
 * fixed set of Markdown rules. Link hrefs are sanitized to block javascript:,
 * data:, vbscript:, and other dangerous protocols. Pure and synchronous so it
 * can be unit-tested and reused outside React. Colors come from the
 * `.markdown-body` rules in index.css (wrap the output in that class).
 */

/** Protocols allowed in Markdown links. Everything else is replaced with "#". */
const SAFE_PROTOCOLS = /^(https?:|mailto:|#)/i;

/**
 * Repairs historical model responses that put the entire prose answer in a
 * `text`/`markdown` fence. Language-specific fences are real code and stay
 * untouched.
 */
export function unwrapWholePresentationFence(content: string): string {
  const match = content
    .trim()
    .match(
      /^(```|~~~)(?:text|plaintext|plain|markdown|md|mdx)[^\S\r\n]*\r?\n([\s\S]*?)\r?\n?\1\s*$/i
    );

  return match ? match[2].trim() : content;
}

function safeHref(raw: string): string {
  return SAFE_PROTOCOLS.test(raw) ? raw : '#';
}

export function renderMarkdown(text: string): string {
  let html = unwrapWholePresentationFence(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  html = html.replace(
    /```(\w*)\n([\s\S]*?)```/g,
    (_, _lang, code) => `<pre class="my-3 overflow-x-auto"><code>${code.trim()}</code></pre>`
  );
  html = html.replace(/`([^`]+)`/g, '<code class="code-inline">$1</code>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong class="font-bold">$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/^#### (.+)$/gm, '<h4 class="text-base font-semibold mt-4 mb-1">$1</h4>');
  html = html.replace(/^### (.+)$/gm, '<h3 class="text-lg font-semibold mt-4 mb-2">$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2 class="text-xl font-semibold mt-4 mb-2">$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1 class="text-2xl font-bold mt-4 mb-3">$1</h1>');
  html = html.replace(/^&gt; (.+)$/gm, '<blockquote class="pl-4 my-2">$1</blockquote>');
  html = html.replace(/^- (.+)$/gm, '<li class="ml-4 list-disc">$1</li>');
  html = html.replace(/((?:<li[^>]*>.*<\/li>\n?)+)/g, '<ul class="my-2">$1</ul>');
  html = html.replace(/^\d+\. (.+)$/gm, '<li class="ml-4 list-decimal">$1</li>');
  html = html.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_, text, url) => `<a href="${safeHref(url)}" target="_blank" rel="noopener">${text}</a>`
  );
  html = html.replace(/^---$/gm, '<hr class="my-4">');
  html = html.replace(/\n\n+/g, '</p><p class="my-2">');

  return `<p class="my-2">${html}</p>`;
}
