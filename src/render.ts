// 文章渲染: Markdown 配置与样式来自 ~/dotfile/script/md-preview-core.ts.
// 站点只保留相对链接改写、标题/摘要收集和站点特有的排版覆盖.
import MarkdownIt, { type Token } from "markdown-it";
import markdownItKatex from "@vscode/markdown-it-katex";
import markdownItFootnote from "markdown-it-footnote";
import hljs from "highlight.js/lib/common";
import { core } from "./md-core";

export type Rendered = {
  html: string;
  title: string;
};

export type ResolveHref = (from: string, href: string) => string;

const inlineText = (token: Token | undefined) =>
  token?.type === "inline"
    ? (token.children ?? []).filter((c) => c.type === "text" || c.type === "code_inline").map((c) => c.content).join("")
    : "";

export const md = new MarkdownIt(core.MARKDOWN_OPTIONS).use(markdownItKatex, core.KATEX_OPTIONS);
md.use(markdownItFootnote);
core.configureMarkdown(md, hljs);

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
export const parseFrontMatter = core.parseFrontMatter;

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

// 字体、字号、密度、正文宽度全部来自共享核心.
export const BASE_CSS = core.BASE_CSS;
export const ARTICLE_CSS = core.ARTICLE_CSS;

export const HLJS_OVERRIDE = core.HLJS_OVERRIDE;
