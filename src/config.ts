// source.toml: 顶层表是站点的一级页面 (可互相切换), 表内每条映射是一个页面.
// key = 页面 URL 路径, value = 构建机上的 md 绝对路径; key 以 / 结尾时用 md 文件名补最后一段.
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

export type Site = { title: string; intro?: string; theme: "light" | "dark" };

export type PageSource = {
  section: string;
  urlPath: string; // section 内路径, 无首尾 /
  name: string; // 树/导航里显示的名字: key 最后一段, 自动命名时取 md 文件名
  outputUrl: string; // /<section>/<urlPath>/
  sourceAbs: string;
  sourceUrl?: string; // 远程 md 时是原始 http(s) URL
  externalUrl?: string; // 非 md 的 http(s) 链接, 不生成页面, 只做外链
};

export type Section = { slug: string; base: string; pages: PageSource[] };
export type Config = { site: Site; sections: Section[] };

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const expandHome = (path: string) =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

const sectionSlugOk = (slug: string) => /^[\p{L}\p{N}_-]+$/u.test(slug);
const pageKeyBad = /[\\?#%\u0000-\u001f]/;

// key -> section 内 URL 路径; 末尾 / 表示用 md 文件名补最后一段.
const keyToPath = (key: string, sourceAbs: string): string | { error: string } => {
  if (!key.trim()) return { error: "key 不能为空" };
  if (key !== key.trim()) return { error: "key 首尾不能有空白" };
  if (key.startsWith("/")) return { error: "key 不能以 / 开头" };
  if (pageKeyBad.test(key)) return { error: "key 不能包含 \\ ? # % 或控制字符" };
  if (key.includes("//")) return { error: "key 不能包含连续 /" };
  const auto = key.endsWith("/");
  const trimmed = auto ? key.slice(0, -1) : key;
  const segments = trimmed.split("/");
  if (segments.some((part) => part === "" || part === "." || part === "..")) {
    return { error: "key 不能包含空段、. 或 .." };
  }
  if (!auto) return trimmed;
  const name = basename(sourceAbs).replace(/\.md$/i, "");
  if (!name) return { error: "无法从 md 文件名推导最后一段" };
  return `${trimmed}/${name}`;
};

export const loadConfig = (root: string): Config => {
  const file = join(root, "source.toml");
  const text = readFileSync(file, "utf8");
  const parsed = Bun.TOML.parse(text) as unknown;
  if (!isTable(parsed)) throw new Error("source.toml: 顶层必须是表");

  const problems: string[] = [];

  // [site] 是保留表, 其余顶层表都是可切换的一级页面.
  const siteTable = parsed.site === undefined ? {} : parsed.site;
  if (!isTable(siteTable)) problems.push("[site] 必须是表");
  const siteRaw = isTable(siteTable) ? siteTable : {};
  const title = typeof siteRaw.title === "string" && siteRaw.title.trim() ? siteRaw.title.trim() : "mixsoul";
  const intro = typeof siteRaw.intro === "string" && siteRaw.intro.trim() ? siteRaw.intro.trim() : undefined;
  const theme = siteRaw.theme === "dark" ? "dark" : siteRaw.theme === "light" || siteRaw.theme === undefined ? "light" : null;
  if (theme === null) problems.push("[site].theme 只能是 light 或 dark");
  const site: Site = { title, intro, theme: theme ?? "light" };

  const sections: Section[] = [];
  const seenUrls = new Map<string, string>(); // outputUrl -> source
  for (const [slug, table] of Object.entries(parsed)) {
    if (slug === "site") continue;
    if (!isTable(table)) {
      problems.push(`[${slug}] 必须是表`);
      continue;
    }
    if (!sectionSlugOk(slug)) {
      problems.push(`[${slug}] 表名只能包含字母、数字、下划线、连字符`);
      continue;
    }
    const section: Section = { slug, base: sections.length === 0 ? "" : `/${slug}`, pages: [] };
    for (const [key, rawValue] of Object.entries(table)) {
      const values = Array.isArray(rawValue) ? rawValue : [rawValue];
      if (!Array.isArray(rawValue) && typeof rawValue !== "string") {
        problems.push(`[${slug}] ${JSON.stringify(key)}: 值必须是字符串或字符串数组`);
        continue;
      }
      if (values.length === 0) {
        problems.push(`[${slug}] ${JSON.stringify(key)}: 数组不能为空`);
        continue;
      }
      if (Array.isArray(rawValue) && !key.endsWith("/")) {
        problems.push(`[${slug}] ${JSON.stringify(key)}: 列表只能用于以 / 结尾的 key`);
        continue;
      }
      for (const value of values) {
        if (typeof value !== "string") {
          problems.push(`[${slug}] ${JSON.stringify(key)}: 列表元素必须是字符串`);
          continue;
        }
        const raw = value.trim();
        if (!raw) {
          problems.push(`[${slug}] ${JSON.stringify(key)}: 路径不能为空`);
          continue;
        }
        const isRemote = /^https?:\/\//i.test(raw);
        let sourceAbs = raw;
        let sourceName = raw;
        let sourceUrl: string | undefined;
        let externalUrl: string | undefined;
        if (isRemote) {
          try {
            const parsed = new URL(raw);
            sourceName = decodeURIComponent(parsed.pathname);
            if (/\.(md|markdown)$/i.test(parsed.pathname)) sourceUrl = raw;
            else externalUrl = raw;
          } catch {
            problems.push(`[${slug}] ${JSON.stringify(key)}: 非法 URL: ${raw}`);
            continue;
          }
        } else {
          if (!raw.startsWith("~/") && !isAbsolute(raw)) {
            problems.push(`[${slug}] ${JSON.stringify(key)}: 必须写构建机上的绝对路径或 http(s) URL: ${raw}`);
            continue;
          }
          sourceAbs = expandHome(raw);
          if (!existsSync(sourceAbs) || !statSync(sourceAbs).isFile()) {
            problems.push(`[${slug}] ${JSON.stringify(key)}: 源文件不存在: ${sourceAbs}`);
            continue;
          }
          if (!/\.md$/i.test(sourceAbs)) {
            problems.push(`[${slug}] ${JSON.stringify(key)}: 源文件必须是 .md: ${sourceAbs}`);
            continue;
          }
          sourceName = sourceAbs;
        }
        const path = keyToPath(key, sourceName);
        if (typeof path !== "string") {
          problems.push(`[${slug}] ${JSON.stringify(key)}: ${path.error}`);
          continue;
        }
        const outputUrl = `${section.base}/${path}/`;
        const previous = seenUrls.get(outputUrl);
        if (previous) {
          problems.push(`[${slug}] ${JSON.stringify(key)}: 页面地址重复 ${outputUrl}, 已被 ${previous} 使用`);
          continue;
        }
        seenUrls.set(outputUrl, sourceAbs);
        section.pages.push({
          section: slug,
          urlPath: path,
          name: path.slice(path.lastIndexOf("/") + 1),
          outputUrl,
          sourceAbs,
          sourceUrl,
          externalUrl,
        });
      }
    }
    sections.push(section);
  }

  if (sections.length === 0) problems.push("至少需要一个顶层表作为一级页面");
  if (problems.length > 0) {
    throw new Error(`source.toml 检查失败:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
  }
  return { site, sections };
};
