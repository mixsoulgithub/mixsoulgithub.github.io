// 共享 markdown 核心的加载器.
// 默认读取 ~/dotfile/script/md-preview-core.ts, 可用 MD_CORE 环境变量覆盖.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Hljs = {
  getLanguage(language: string): unknown;
  highlight(code: string, options: { language: string; ignoreIllegals: boolean }): { value: string };
};

type MarkdownItLike = unknown;

type Core = {
  MARKDOWN_OPTIONS: Record<string, unknown>;
  KATEX_OPTIONS: Record<string, unknown>;
  BASE_CSS: string;
  ARTICLE_CSS: string;
  HLJS_OVERRIDE: string;
  parseFrontMatter(text: string): { body: string; opts: Record<string, string> };
  configureMarkdown(md: MarkdownItLike, hljs: Hljs): void;
};

const corePath = process.env.MD_CORE ?? join(homedir(), "dotfile", "script", "md-preview-core.ts");
if (!existsSync(corePath)) {
  throw new Error(`找不到共享 markdown 核心: ${corePath}; 用 MD_CORE 指定路径`);
}

export const core = (await import(pathToFileURL(corePath).href)) as Core; // 路径由 MD_CORE 或本机默认值决定, 静态 import 无法表达
