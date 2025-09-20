// 构建: 按 source.toml 的页面映射渲染, 检查映射与资源约定, 生成 public/.
// 一级表是站点顶层页面; 表内 key 是页面 URL, value 是构建机上的 md 绝对路径.
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import type { Token } from "markdown-it";
import { loadConfig, type Config, type PageSource, type Section } from "./config";
import { ARTICLE_CSS, BASE_CSS, HLJS_OVERRIDE, md, parseFrontMatter, renderArticle } from "./render";

const ROOT = resolve(import.meta.dir, "..");
const PUBLIC = join(ROOT, "public");
const CONFIG = loadConfig(ROOT);

type Page = {
  entry: PageSource;
  section: Section;
  text: string;
  title: string;
  theme: "light" | "dark";
  assets: Map<string, string>; // 源绝对路径 -> 相对 md 目录的路径 (assets/...)
};

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

const navControls = `<a href="/search/">[search]</a> <a href="#" id="theme-toggle">[dark]</a>`;

const THEME_SCRIPT = `<script>
(() => {
  const root = document.documentElement;
  const btn = document.getElementById("theme-toggle");
  const dark = document.getElementById("hljs-dark");
  const light = document.getElementById("hljs-light");
  const apply = (theme) => {
    root.dataset.theme = theme;
    if (dark && light) {
      dark.media = theme === "dark" ? "all" : "not all";
      light.media = theme === "light" ? "all" : "not all";
    }
    if (btn) btn.textContent = theme === "dark" ? "[light]" : "[dark]";
    try { localStorage.setItem("site-theme", theme); } catch {}
  };
  let saved = null;
  try { saved = localStorage.getItem("site-theme"); } catch {}
  apply(saved === "dark" || saved === "light" ? saved : root.dataset.theme);
  btn?.addEventListener("click", (event) => {
    event.preventDefault();
    apply(root.dataset.theme === "dark" ? "light" : "dark");
  });
})();
</script>`;

const docShell = (opts: { title: string; left: string; right: string; body: string }) => `<!doctype html>
<html lang="zh-CN" data-theme="${CONFIG.site.theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
<link rel="stylesheet" href="/assets/site.css?v=${SITE_CSS_VER}">
</head>
<body>
<nav class="nav"><span class="nav-left">${opts.left}</span><span class="nav-right">${opts.right}</span></nav>
<hr>
<main>
${opts.body}
</main>
<hr>
<footer class="foot">Think, Act, Again. Nothing more.</footer>
${THEME_SCRIPT}
</body>
</html>
`;

const articleShell = (opts: { title: string; theme: "light" | "dark"; left: string; right: string; body: string }) => `<!doctype html>
<html lang="zh-CN" data-theme="${opts.theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
<link rel="stylesheet" href="/katex/katex.min.css">
<link rel="stylesheet" href="/assets/hljs-light.css" id="hljs-light" media="${opts.theme === "light" ? "all" : "not all"}">
<link rel="stylesheet" href="/assets/hljs-dark.css" id="hljs-dark" media="${opts.theme === "dark" ? "all" : "not all"}">
<link rel="stylesheet" href="/assets/article.css?v=${ARTICLE_CSS_VER}">
</head>
<body>
<nav class="nav"><span class="nav-left">${opts.left}</span><span class="nav-right">${opts.right}</span></nav>
<hr class="sep">
${opts.body}
<hr class="sep">
${THEME_SCRIPT}
</body>
</html>
`;

// 文章页沿用 md-preview 的排版, 只补顶部文档导航的布局.
const ARTICLE_LAYOUT_CSS = `
.nav {
  display: flex; justify-content: space-between; align-items: baseline; gap: 1em;
  max-width: 860px; margin: 0 auto;
  font-family: "JetBrains Mono", "JetBrainsMono Nerd Font", "JetBrainsMonoNL Nerd Font", "Noto Sans Mono CJK SC", monospace;
  font-size: 16px; color: #000;
}
.nav-left, .nav-right { display: block; }
.nav-right { margin-left: auto; text-align: right; }
:root[data-theme="dark"] .nav { color: var(--fg); }
.nav a, .nav a:visited { color: #0000ee; }
:root[data-theme="dark"] .nav a, :root[data-theme="dark"] .nav a:visited { color: #8ab4f8; }
hr.sep { border: 0; border-top: 1px solid #000; max-width: 860px; margin: .5em auto; }
:root[data-theme="dark"] hr.sep { border-top-color: #666; }
`;

// 目录/世界页沿用 sourceware.org 文档的朴素排版.
const DOC_CSS = `
body {
  margin: 0; padding: 24px 28px;
  font-family: "TeX Gyre Pagella", Palatino, "Palatino Linotype", "P052", "Book Antiqua", Georgia, "Noto Serif CJK SC", "Noto Serif", serif;
  line-height: 1.45;
}
@media (max-width: 600px) {
  body { padding: 8px; }
}
.nav, main, .foot, hr { max-width: 860px; margin-left: auto; margin-right: auto; }
hr { border: 0; border-top: 1px solid #000; }
a, a:visited { color: #0000ee; }
.nav {
  display: flex; justify-content: space-between; align-items: baseline; gap: 1em;
  margin-top: 0; margin-bottom: .5em;
  font-family: "JetBrains Mono", "JetBrainsMono Nerd Font", "JetBrainsMonoNL Nerd Font", "Noto Sans Mono CJK SC", monospace;
}
.nav-left, .nav-right { display: block; }
.nav-right { margin-left: auto; text-align: right; }
.nav .sep { padding: 0 .3em; }
.foot { margin-top: 2em; font-style: italic; color: gray; }
.note-list, .note-list ul { list-style: none; }
.note-list {
  font-family: "JetBrains Mono", "JetBrainsMono Nerd Font", "JetBrainsMonoNL Nerd Font", "Noto Sans Mono CJK SC", monospace;
  padding-left: 0;
}
.note-list ul { padding-left: 2ch; }
.note-list ul.wide { padding-left: 1em; }
#query {
  width: 100%; border: 0; padding: 0; background: transparent;
  color: inherit; font: inherit; outline: none;
}
#query::placeholder { color: inherit; opacity: .5; }
:root[data-theme="dark"] { color-scheme: dark; }
:root[data-theme="dark"] body { background: #111; color: #ddd; }
:root[data-theme="dark"] a, :root[data-theme="dark"] a:visited { color: #8ab4f8; }
:root[data-theme="dark"] hr { border-top-color: #666; }
:root[data-theme="dark"] .foot { color: #aaa; }
`;

const FONT_CSS = `
@font-face {
  font-family: "JetBrains Mono";
  font-style: normal; font-weight: 400; font-display: swap;
  src: url("/assets/fonts/JetBrainsMono-Regular.woff2") format("woff2");
}
@font-face {
  font-family: "JetBrains Mono";
  font-style: normal; font-weight: 700; font-display: swap;
  src: url("/assets/fonts/JetBrainsMono-Bold.woff2") format("woff2");
}
@font-face {
  font-family: "JetBrains Mono";
  font-style: italic; font-weight: 400; font-display: swap;
  src: url("/assets/fonts/JetBrainsMono-Italic.woff2") format("woff2");
}
@font-face {
  font-family: "TeX Gyre Pagella";
  font-style: normal; font-weight: 400; font-display: swap;
  src: url("/assets/fonts/TeXGyrePagella-Regular.woff2") format("woff2");
}
@font-face {
  font-family: "TeX Gyre Pagella";
  font-style: normal; font-weight: 700; font-display: swap;
  src: url("/assets/fonts/TeXGyrePagella-Bold.woff2") format("woff2");
}
@font-face {
  font-family: "TeX Gyre Pagella";
  font-style: italic; font-weight: 400; font-display: swap;
  src: url("/assets/fonts/TeXGyrePagella-Italic.woff2") format("woff2");
}
@font-face {
  font-family: "TeX Gyre Pagella";
  font-style: italic; font-weight: 700; font-display: swap;
  src: url("/assets/fonts/TeXGyrePagella-BoldItalic.woff2") format("woff2");
}
`;

const SITE_CSS_TEXT = `${FONT_CSS}${DOC_CSS}`;
const ARTICLE_CSS_TEXT = `${FONT_CSS}${BASE_CSS}${ARTICLE_CSS}${HLJS_OVERRIDE}${ARTICLE_LAYOUT_CSS}`;
const SITE_CSS_VER = Bun.hash(SITE_CSS_TEXT).toString(36);
const ARTICLE_CSS_VER = Bun.hash(ARTICLE_CSS_TEXT).toString(36);

// 从正文里取出所有链接/图片引用; 代码块不参与资源检查.
type Ref = { value: string };

const RAW_REF = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

const refsOf = (text: string): Ref[] => {
  const { body } = parseFrontMatter(text);
  const tokens = md.parse(body, {});
  const refs: Ref[] = [];
  const fromHtml = (raw: string) => {
    for (const match of raw.matchAll(RAW_REF)) refs.push({ value: match[1] ?? match[2] ?? "" });
  };
  for (const token of tokens) {
    if (token.type === "inline") {
      for (const child of token.children ?? []) {
        if (child.type === "image") refs.push({ value: child.attrGet("src") ?? "" });
        else if (child.type === "link_open") refs.push({ value: child.attrGet("href") ?? "" });
        else if (child.type === "html_inline") fromHtml(child.content);
      }
    } else if (token.type === "html_block") {
      fromHtml(token.content);
    }
  }
  return refs;
};

const splitSuffix = (href: string) => {
  const cut = href.search(/[?#]/);
  return cut < 0 ? { path: href, suffix: "" } : { path: href.slice(0, cut), suffix: href.slice(cut) };
};

const mdTargetOf = (target: string) => {
  if (/\.md$/i.test(target)) return target;
  if (!extname(target) && existsSync(`${target}.md`)) return `${target}.md`;
  return null;
};

// 资源约定: 除 .md 链接和绝对 URL 外, 所有引用必须是同目录 assets/ 下的相对路径, 且文件存在.
const checkPage = (page: Page, urlBySource: Map<string, string>) => {
  const problems: string[] = [];
  const assets = new Map<string, string>();
  let missingLinks = 0;
  if (page.entry.sourceUrl || page.entry.externalUrl) return { problems, assets, missingLinks };
  const mdDir = dirname(page.entry.sourceAbs);
  const where = page.entry.sourceAbs;
  for (const ref of refsOf(page.text)) {
    const href = ref.value.trim();
    if (!href || href.startsWith("#") || href.startsWith("//")) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
    const { path: pathPart } = splitSuffix(href);
    if (!pathPart) continue;
    let decoded = pathPart;
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      // 非法百分号编码按原样处理
    }
    if (decoded.startsWith("/")) continue;
    if (decoded.startsWith("~")) {
      problems.push(`${where}: 不要使用 ~ 路径, 资源要用同目录 assets/ 下的相对路径: ${href}`);
      continue;
    }
    const target = resolve(mdDir, decoded);
    const mdTarget = mdTargetOf(target);
    if (mdTarget) {
      if (!urlBySource.has(mdTarget)) missingLinks += 1;
      continue;
    }
    const rel = relative(mdDir, target).split(sep).join("/");
    if (!rel.startsWith("assets/")) {
      problems.push(`${where}: 资源必须放在同目录 assets/ 下并用相对路径: ${href}`);
      continue;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      problems.push(`${where}: 资源不存在: ${target}`);
      continue;
    }
    assets.set(target, rel);
  }
  return { problems, assets, missingLinks };
};

// 相对 .md 链接改写成站内页面 URL; assets/ 引用保持相对, 由页面 URL 解析.
const makeResolver = (urlBySource: Map<string, string>) => (from: string, href: string): string => {
  if (!href || href.startsWith("#") || href.startsWith("//")) return href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  if (/^https?:\/\//i.test(from)) {
    if (href.startsWith("/")) return href;
    try {
      return new URL(href, from).href;
    } catch {
      return href;
    }
  }
  const { path: pathPart, suffix } = splitSuffix(href);
  if (!pathPart) return href;
  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    // 非法百分号编码按原样处理
  }
  if (decoded.startsWith("/") || decoded.startsWith("~")) return href;
  const target = resolve(dirname(from), decoded);
  const mdTarget = mdTargetOf(target);
  const url = mdTarget ? urlBySource.get(mdTarget) : undefined;
  return url ? `${url}${suffix}` : href;
};

const writePage = (file: string, html: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
};

const copyStatic = (pages: Page[]) => {
  rmSync(PUBLIC, { recursive: true, force: true });
  mkdirSync(join(PUBLIC, "assets"), { recursive: true });
  let assetCount = 0;
  for (const page of pages) {
    for (const [target, rel] of page.assets) {
      const dest = join(PUBLIC, page.entry.outputUrl, rel);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(target, dest);
      assetCount += 1;
    }
  }
  const katexDist = join(ROOT, "node_modules", "katex", "dist");
  mkdirSync(join(PUBLIC, "katex"), { recursive: true });
  copyFileSync(join(katexDist, "katex.min.css"), join(PUBLIC, "katex", "katex.min.css"));
  cpSync(join(katexDist, "fonts"), join(PUBLIC, "katex", "fonts"), { recursive: true });
  const hljsStyles = join(ROOT, "node_modules", "highlight.js", "styles");
  copyFileSync(join(hljsStyles, "github.css"), join(PUBLIC, "assets", "hljs-light.css"));
  copyFileSync(join(hljsStyles, "github-dark.css"), join(PUBLIC, "assets", "hljs-dark.css"));
  mkdirSync(join(PUBLIC, "assets", "fonts"), { recursive: true });
  for (const name of [
    "JetBrainsMono-Regular.woff2",
    "JetBrainsMono-Bold.woff2",
    "JetBrainsMono-Italic.woff2",
    "TeXGyrePagella-Regular.woff2",
    "TeXGyrePagella-Bold.woff2",
    "TeXGyrePagella-Italic.woff2",
    "TeXGyrePagella-BoldItalic.woff2",
  ]) {
    copyFileSync(join(ROOT, "fonts", name), join(PUBLIC, "assets", "fonts", name));
  }
  writeFileSync(join(PUBLIC, "assets", "article.css"), ARTICLE_CSS_TEXT);
  writeFileSync(join(PUBLIC, "assets", "site.css"), SITE_CSS_TEXT);
  return assetCount;
};

const worldTitle = (slug: string) => `mixsoul's ${slug}`;
const sectionUrl = (section: Section) => `${section.base}/`;
const mdNameOf = (page: Page) => page.entry.name;

const buildArticlePage = (
  page: Page,
  html: string,
  siblings: Page[],
) => {
  const index = siblings.findIndex((p) => p.entry.outputUrl === page.entry.outputUrl);
  const prev = index > 0 ? siblings[index - 1] : null;
  const next = index >= 0 && index + 1 < siblings.length ? siblings[index + 1] : null;

  const segments = page.entry.urlPath.split("/");
  const upUrl = segments.length > 1
    ? `${page.section.base}/${segments.slice(0, -1).join("/")}/`
    : sectionUrl(page.section);
  const upLabel = segments.length > 1 ? segments[segments.length - 2] : worldTitle(page.section.slug);

  const parts: string[] = [];
  if (next) parts.push(`Next: <a href="${next.entry.outputUrl}">${escapeHtml(mdNameOf(next))}</a>`);
  if (prev) parts.push(`Previous: <a href="${prev.entry.outputUrl}">${escapeHtml(mdNameOf(prev))}</a>`);
  parts.push(`Up: <a href="${upUrl}">${escapeHtml(upLabel)}</a>`);
  parts.push(`<a href="${sectionUrl(page.section)}">Index</a>`);

  return articleShell({
    title: page.title,
    theme: page.theme,
    left: parts.join(" &nbsp; "),
    right: navControls,
    body: `<article id="content">${html}</article>`,
  });
};

type DirNode = { name: string; path: string; dirs: Map<string, DirNode>; page: Page | null };

const buildTree = (pages: Page[]): DirNode => {
  const root: DirNode = { name: "", path: "", dirs: new Map(), page: null };
  for (const page of pages) {
    const segments = page.entry.urlPath.split("/");
    let node = root;
    let path = "";
    for (let i = 0; i < segments.length; i++) {
      const name = segments[i];
      path = path ? `${path}/${name}` : name;
      let child = node.dirs.get(name);
      if (!child) {
        child = { name, path, dirs: new Map(), page: null };
        node.dirs.set(name, child);
      }
      node = child;
      if (i === segments.length - 1) node.page = page;
    }
  }
  return root;
};

const dirUrl = (section: Section, node: DirNode) => `${section.base}/${node.path}/`;
const wideFirst = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const renderTree = (section: Section, node: DirNode): string => {
  const children = [...node.dirs.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return children
    .map((child) => {
      if (child.page?.entry.externalUrl) {
        return `<li><a href="${escapeHtml(child.page.entry.externalUrl)}" target="_blank" rel="noopener">${escapeHtml(mdNameOf(child.page))}</a></li>`;
      }
      if (child.page && child.dirs.size === 0) {
        return `<li><a href="${child.page.entry.outputUrl}">${escapeHtml(mdNameOf(child.page))}</a></li>`;
      }
      const inner = renderTree(section, child);
      const indent = wideFirst.test(child.name) ? ` class="wide"` : "";
      return `<li><a href="${dirUrl(section, child)}">${escapeHtml(child.name)}</a>${inner ? `<ul${indent}>${inner}</ul>` : ""}</li>`;
    })
    .join("");
};

const dirNodes = (node: DirNode, out: DirNode[] = []): DirNode[] => {
  for (const child of node.dirs.values()) {
    if (child.dirs.size > 0) {
      out.push(child);
      dirNodes(child, out);
    }
  }
  return out;
};

const worldNav = (section: Section, activeSections: Section[]) => {
  const otherWorlds = activeSections
    .filter((other) => other.slug !== section.slug)
    .map((other) => `<a href="${sectionUrl(other)}">${escapeHtml(worldTitle(other.slug))}</a>`)
    .join(" ");
  return {
    navLeft: otherWorlds || `<a href="/">mixsoul</a>`,
    navRight: navControls,
  };
};

const buildWorldPage = (section: Section, tree: DirNode, activeSections: Section[]) => {
  const { navLeft, navRight } = worldNav(section, activeSections);
  return docShell({
    title: worldTitle(section.slug),
    left: navLeft,
    right: navRight,
    body: `<h1>${escapeHtml(worldTitle(section.slug))}</h1><ul class="note-list">${renderTree(section, tree)}</ul>`,
  });
};

const buildDirPage = (section: Section, node: DirNode) => {
  const segments = node.path.split("/");
  const upUrl = segments.length > 1
    ? `${section.base}/${segments.slice(0, -1).join("/")}/`
    : sectionUrl(section);
  const upLabel = segments.length > 1 ? segments[segments.length - 2] : worldTitle(section.slug);
  const navLeft = `Up: <a href="${upUrl}">${escapeHtml(upLabel)}</a> &nbsp; <a href="${sectionUrl(section)}">Index</a>`;
  return docShell({
    title: `${node.path} - ${worldTitle(section.slug)}`,
    left: navLeft,
    right: navControls,
    body: `<h1>${escapeHtml(node.path)}</h1><ul class="note-list">${renderTree(section, node)}</ul>`,
  });
};

const buildNotFound = () =>
  docShell({
    title: `404 - ${CONFIG.site.title}`,
    left: `<a href="/">Index</a>`,
    right: navControls,
    body: `<h1>404</h1><p>页面不存在。</p><p><a href="/">回到首页</a></p>`,
  });

const buildSearch = (pages: Page[]) => {
  const data = pages.map((page) => ({
    name: mdNameOf(page),
    path: page.entry.urlPath,
    world: page.section.slug,
    url: page.entry.externalUrl ?? page.entry.outputUrl,
  }));
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const body = `<p><input type="search" id="query" placeholder="search..." autofocus></p>
<hr>
<ul id="results" class="note-list"></ul>
<script>
(() => {
  const data = ${json};
  const input = document.getElementById("query");
  const list = document.getElementById("results");
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    list.textContent = "";
    if (!q) return;
    for (const item of data) {
      if (!(item.name + " " + item.path + " " + item.world).toLowerCase().includes(q)) continue;
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = item.url;
      a.textContent = item.name;
      a.title = item.world + " / " + item.path;
      li.append(a);
      list.append(li);
    }
  });
})();
</script>`;
  return docShell({
    title: `search - ${CONFIG.site.title}`,
    left: `<a href="/">Index</a>`,
    right: navControls,
    body,
  });
};

// 主流程
const fetchText = async (url: string) => {
  const res = await fetch(url, {
    headers: { "user-agent": "mixsoul-site-build" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`读取远程 md 失败 ${res.status}: ${url}`);
  return res.text();
};

const started = performance.now();
const pages: Page[] = [];
let draftCount = 0;
for (const section of CONFIG.sections) {
  for (const entry of section.pages) {
    const text = entry.externalUrl ? "" : entry.sourceUrl ? await fetchText(entry.sourceUrl) : readFileSync(entry.sourceAbs, "utf8");
    const { opts } = parseFrontMatter(text);
    if (opts.draft === "true") {
      draftCount += 1;
      continue;
    }
    pages.push({
      entry,
      section,
      text,
      title: "",
      theme: opts.theme === "dark" ? "dark" : CONFIG.site.theme,
      assets: new Map(),
    });
  }
}

const sectionPages = new Map<string, Page[]>();
for (const page of pages) {
  const list = sectionPages.get(page.section.slug) ?? [];
  list.push(page);
  sectionPages.set(page.section.slug, list);
}
const activeSections = CONFIG.sections.filter((section) => sectionPages.has(section.slug));
const trees = new Map<string, DirNode>();
for (const section of activeSections) {
  const list = sectionPages.get(section.slug)!;
  list.sort((a, b) => (a.entry.urlPath < b.entry.urlPath ? -1 : a.entry.urlPath > b.entry.urlPath ? 1 : 0));
  trees.set(section.slug, buildTree(list));
}

const urlBySource = new Map(pages.map((page) => [page.entry.sourceAbs, page.entry.outputUrl]));

const problems: string[] = [];
const pageUrls = new Set(pages.filter((page) => !page.entry.externalUrl).map((page) => page.entry.outputUrl));
for (const section of activeSections) {
  for (const node of dirNodes(trees.get(section.slug)!)) {
    const url = dirUrl(section, node);
    if (pageUrls.has(url)) problems.push(`${section.slug}/${node.path}: 目录页与文章地址冲突 ${url}`);
  }
}
let missingLinks = 0;
for (const page of pages) {
  const checked = checkPage(page, urlBySource);
  page.assets = checked.assets;
  missingLinks += checked.missingLinks;
  problems.push(...checked.problems);
}
if (problems.length > 0) {
  console.error("构建中止, 资源约定检查未通过:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

const resolveHref = makeResolver(urlBySource);
const htmlByPage = new Map<Page, string>();
for (const page of pages) {
  if (page.entry.externalUrl) {
    page.title = page.entry.name;
    continue;
  }
  const result = renderArticle(page.text, page.entry.sourceAbs, resolveHref);
  page.title = result.title;
  htmlByPage.set(page, result.html);
}

const assetCount = copyStatic(pages);

for (const section of activeSections) {
  const worldPages = sectionPages.get(section.slug)!;
  const localPages = worldPages.filter((page) => !page.entry.externalUrl);
  for (const page of localPages) {
    writePage(
      join(PUBLIC, page.entry.outputUrl, "index.html"),
      buildArticlePage(page, htmlByPage.get(page)!, localPages),
    );
  }
  const tree = trees.get(section.slug)!;
  writePage(join(PUBLIC, section.base, "index.html"), buildWorldPage(section, tree, activeSections));
  for (const node of dirNodes(tree)) {
    writePage(join(PUBLIC, section.base, node.path, "index.html"), buildDirPage(section, node));
  }
}

writePage(join(PUBLIC, "search", "index.html"), buildSearch(pages));
writePage(join(PUBLIC, "404.html"), buildNotFound());
// 让静态托管不跑 Jekyll 预处理; 对非 GitHub 托管无影响
writeFileSync(join(PUBLIC, ".nojekyll"), "");

const wikilinks = pages.reduce((sum, page) => sum + (page.text.match(/!\[\[/g)?.length ?? 0), 0);
const seconds = ((performance.now() - started) / 1000).toFixed(1);
const localCount = pages.filter((page) => !page.entry.externalUrl).length;
console.log(
  `构建完成: 页面 ${localCount}, draft ${draftCount}, 资源 ${assetCount}, ` +
    `missing 链接 ${missingLinks}, ![[ ${wikilinks}, 用时 ${seconds}s`,
);
