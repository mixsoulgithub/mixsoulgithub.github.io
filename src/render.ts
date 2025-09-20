// 文章渲染: 与 ~/dotfile/script/md-preview 的阅读形态同一条管线.
// markdown-it + @vscode/markdown-it-katex + markdown-it-footnote + highlight.js/lib/common.
// 少了 server/watch/SSE/幻灯片, 多了把相对链接改写成站点 URL.
import MarkdownIt, { type Token } from "markdown-it";
import markdownItKatex from "@vscode/markdown-it-katex";
import markdownItFootnote from "markdown-it-footnote";
import hljs from "highlight.js/lib/common";

export type Rendered = {
  html: string;
  title: string;
};

export type ResolveHref = (from: string, href: string) => string;

const inlineText = (token: Token | undefined) =>
  token?.type === "inline"
    ? (token.children ?? []).filter((c) => c.type === "text" || c.type === "code_inline").map((c) => c.content).join("")
    : "";

export const md = new MarkdownIt({ html: true, linkify: true, typographer: false }).use(markdownItKatex, {
  throwOnError: false,
  errorColor: "#f85149",
});
md.use(markdownItFootnote);

// 只按显式标注的语言高亮: 未知语言(wolfram/fish/dot/asm 等)按纯文本输出.
md.renderer.rules.fence = (tokens, idx) => {
  const { content, info } = tokens[idx];
  const lang = info.trim().split(/\s+/)[0];
  const known = lang && hljs.getLanguage(lang);
  const body = known ? hljs.highlight(content, { language: lang, ignoreIllegals: true }).value : md.utils.escapeHtml(content);
  return `<pre><code class="hljs${known ? ` language-${lang}` : ""}">${body}</code></pre>\n`;
};

// 标题带 id, 页内 [x](#anchor) 才有落点. slug 跟 GitHub 对齐: 转小写, 丢标点,
// 空格转 -, 中文原样保留, 同名标题依次加 -1 -2.
md.core.ruler.push("heading_anchor", (state) => {
  const used = new Map();
  for (let i = 0; i < state.tokens.length; i++) {
    const token = state.tokens[i];
    if (token.type !== "heading_open") continue;
    const inline = state.tokens[i + 1];
    const text = inlineText(inline);
    const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s+/g, "-");
    if (!base) continue;
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    token.attrSet("id", n === 0 ? base : `${base}-${n}`);
  }
});

type RenderEnv = { from: string; resolveHref: ResolveHref };

// 正文里的相对链接/图片交给调用方改写; 绝对 URL 和其他协议原样保留.
md.core.ruler.push("resolve_hrefs", (state) => {
  const env = state.env as RenderEnv;
  if (!env.resolveHref) return;
  for (const token of state.tokens) {
    if (token.type !== "inline") continue;
    for (const child of token.children ?? []) {
      if (child.type === "link_open") {
        const href = child.attrGet("href");
        if (href != null) child.attrSet("href", env.resolveHref(env.from, href));
      } else if (child.type === "image") {
        const src = child.attrGet("src");
        if (src != null) child.attrSet("src", env.resolveHref(env.from, src));
      }
    }
  }
});

// front matter 只认文件开头的 --- 块, 只取 title/draft/theme, 其余键忽略.
export type FrontMatter = { body: string; opts: Record<string, string> };

export const parseFrontMatter = (text: string): FrontMatter => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const opts: Record<string, string> = {};
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const hit = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line);
      if (!hit) continue;
      const value = hit[2].trim().replace(/^["'](.*)["']$/, "$1");
      if (value) opts[hit[1]] = value;
    }
  }
  return { body: m ? text.slice(m[0].length) : text, opts };
};

const fileTitle = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.replace(/\.(md|markdown)$/i, "");
};

// 标题优先级: frontmatter.title > 第一个 # 标题 > 文件名(去扩展名).
export const renderArticle = (text: string, sourcePath: string, resolveHref: ResolveHref): Rendered => {
  const { body, opts } = parseFrontMatter(text);
  const env: RenderEnv = { from: sourcePath, resolveHref };
  const tokens = md.parse(body, env);
  let firstH1 = "";
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== "heading_open") continue;
    if (token.tag === "h1" && !firstH1) firstH1 = inlineText(tokens[i + 1]);
  }
  return {
    html: md.renderer.render(tokens, md.options, env),
    title: opts.title || firstH1 || fileTitle(sourcePath),
  };
};

// 文章页样式: 与 md-preview 逐字一致.
export const BASE_CSS = `
:root {
  color-scheme: dark;
  --bg: #0d1117;
  --fg: #e6edf3;
  --muted: #8b949e;
  --border: #30363d;
  --border-soft: #21262d;
  --surface: #161b22;
  --surface-soft: #1c2128;
  --inline-code: #343942;
  --link: #4493f8;
  --danger: #f85149;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #ffffff;
  --fg: #1f2328;
  --muted: #57606a;
  --border: #d8dee4;
  --border-soft: #eaeef2;
  --surface: #f6f8fa;
  --surface-soft: #fbfcfd;
  --inline-code: #f0f1f3;
  --link: #0969da;
  --danger: #cf222e;
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 24px 28px;
  font-family: "TeX Gyre Pagella", Palatino, "Palatino Linotype", "P052", "Book Antiqua", Georgia, "Noto Serif CJK SC", "Noto Serif", serif;
  font-size: 16px; line-height: 1.45; color: var(--fg); background: var(--bg);
}
@media (max-width: 600px) {
  body { padding: 8px; }
}
h1, h2, h3, h4 { line-height: 1.3; margin: 1.4em 0 .6em; font-weight: 600; }
h1 { font-size: 1.7em; border-bottom: 1px solid var(--border); padding-bottom: .3em; }
h2 { font-size: 1.35em; border-bottom: 1px solid var(--border-soft); padding-bottom: .25em; }
h3 { font-size: 1.15em; }
h4 { font-size: 1em; }
p, ul, ol, blockquote { margin: .55em 0; }
pre, table { margin: .7em 0; }
ul, ol { padding-left: 2em; }
li + li { margin-top: .2em; }
code {
  font-family: "JetBrains Mono", "JetBrainsMono Nerd Font", "JetBrainsMonoNL Nerd Font", "Noto Sans Mono CJK SC", monospace;
  font-size: .88em; background: var(--inline-code); padding: .15em .35em; border-radius: 4px;
}
pre {
  font-family: inherit;
  background: var(--surface); padding: 12px 14px; border-radius: 6px;
  overflow-x: auto; border: 1px solid var(--border);
}
pre code { background: none; padding: 0; font-size: .86em; }
blockquote {
  margin-left: 0; padding: 0 1em; color: var(--muted);
  border-left: 4px solid var(--border); background: var(--surface);
}
table { border-collapse: collapse; display: block; overflow-x: auto; width: max-content; max-width: 100%; }
th, td { border: 1px solid var(--border); padding: 6px 12px; }
th { background: var(--surface); font-weight: 600; }
tr:nth-child(2n) td { background: var(--surface-soft); }
hr { border: none; border-top: 1px solid var(--border); margin: 1.6em 0; }
a { color: var(--link); }
img { max-width: 100%; height: auto; }
.katex { font-size: 1.1em; }
.katex-display { overflow-x: auto; overflow-y: hidden; padding: 2px 0; }
/* [^1] 脚注: 上标角标点回文末定义, 回退箭头点回原位. 分隔线由 section 的 border-top 给,
   插件自带的那条 hr 就不重复画了 */
.footnotes-sep { display: none; }
.footnotes { border-top: 1px solid var(--border); margin-top: 2.2em; padding-top: .6em; font-size: .9em; color: var(--muted); }
.footnotes-list { padding-left: 1.6em; }
.footnote-item p { margin: .4em 0; }
.footnote-ref { font-size: .8em; line-height: 1; margin-left: .1em; }
.footnote-ref a { text-decoration: none; }
.footnote-backref { text-decoration: none; margin-left: .3em; }
`;

export const ARTICLE_CSS = `
#content { max-width: 860px; margin: 0 auto; }
`;

// 高亮主题自带 .hljs 的背景色, 这里让代码块沿用页面的底色
export const HLJS_OVERRIDE = `.hljs { background: transparent; padding: 0; }`;
