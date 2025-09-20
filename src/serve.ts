// 静态服务 public/: 本地预览, 也可以直接部署在自有服务器上.
// 默认只监听本机; HOST=0.0.0.0 PORT=80 bun run serve 即可对外.
// 开发时监听仓库文件和映射的笔记 md, 变化后自动重建并通过 SSE 让浏览器刷新.
import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { loadConfig, type Config } from "./config";

const ROOT = resolve(import.meta.dir, "..");
const PUBLIC = join(ROOT, "public");
const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 4324);

const encoder = new TextEncoder();
const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();

const broadcast = (message: string) => {
  const data = encoder.encode(`data: ${message}\n\n`);
  for (const controller of clients) {
    try {
      controller.enqueue(data);
    } catch {
      clients.delete(controller);
    }
  }
};

// 注释行心跳, 防止连接被中间层或 Bun 的空闲超时掐断.
setInterval(() => {
  for (const controller of clients) {
    try {
      controller.enqueue(encoder.encode(": ping\n\n"));
    } catch {
      clients.delete(controller);
    }
  }
}, 20000);

let building = false;
let queued = false;
let needWatchRefresh = false;
let buildVersion = 0;
let lastBuildAt = 0;

// 重新构建: 成功才让浏览器刷新, 失败时保留当前页面并让浏览器输出错误.
const rebuild = async (): Promise<boolean> => {
  if (building) {
    queued = true;
    return false;
  }
  building = true;
  const started = performance.now();
  const proc = Bun.spawn([process.execPath, join(ROOT, "src", "build.ts")], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  building = false;
  lastBuildAt = Date.now();
  if (code === 0) {
    buildVersion += 1;
    const summary = stdout.trim().split("\n").pop() ?? "";
    console.log(`[watch] 重建 ${(performance.now() - started).toFixed(0)}ms ${summary}`);
    if (needWatchRefresh) {
      needWatchRefresh = false;
      watchNotes();
    }
    broadcast("reload");
  } else {
    console.error(`[watch] 构建失败\n${stderr.trim()}`);
    broadcast("error");
  }
  if (queued) {
    queued = false;
    void rebuild();
  }
  return code === 0;
};

let scheduled = false;
let pendingReason = "";
const schedule = (reason: string) => {
  pendingReason = reason;
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    console.log(`[watch] ${pendingReason}`);
    void rebuild();
  }, 300);
};

// 直接改 public/ 下的产物: 只刷新, 不重建, 避免立刻被构建覆盖.
// 这是开发便利; 下一次任何构建仍会重写 public/.
let publicReloadScheduled = false;
function schedulePublicReload(reason: string) {
  if (publicReloadScheduled) return;
  publicReloadScheduled = true;
  setTimeout(() => {
    publicReloadScheduled = false;
    if (building) return;
    buildVersion += 1;
    console.log(`[watch] ${reason} (直接改产物, 只刷新不重建)`);
    broadcast("reload");
  }, 200);
}

const IGNORED = ["node_modules", ".git", "local", ".cache", ".nvim"];
const IGNORED_NAME = /(?:^\.#|~$|\.sw[px]$|\.tmp$|^4913$)/;

// 仓库内文件: 代码、source.toml、package.json 等.
// public/ 是构建产物: 直接改它只刷新, 不重建; 构建期间的写入忽略.
watch(ROOT, { recursive: true }, (_event, filename) => {
  if (!filename) {
    schedule("仓库文件变化");
    return;
  }
  const rel = filename.toString().split("\\").join("/");
  if (rel === "public") return;
  if (rel.startsWith("public/")) {
    if (building || Date.now() - lastBuildAt < 1200) return;
    schedulePublicReload(`变化 ${rel}`);
    return;
  }
  if (IGNORED.some((dir) => rel === dir || rel.startsWith(`${dir}/`))) return;
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  if (IGNORED_NAME.test(name)) return;
  if (rel === "source.toml") needWatchRefresh = true;
  schedule(`变化 ${rel}`);
});

// 映射的笔记 md 不在本仓库, 单独监听它们所在目录和 assets/.
// source.toml 改变后重建一次并重新安装这些监听.
const assetWatchers = new Set<string>();
let noteWatchers: FSWatcher[] = [];

function watchNotes() {
  for (const watcher of noteWatchers) watcher.close();
  noteWatchers = [];
  assetWatchers.clear();

  let config: Config | null = null;
  try {
    config = loadConfig(ROOT);
  } catch (error) {
    console.error(`[watch] 读取 source.toml 失败: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  const noteDirs = new Map<string, Set<string>>();
  for (const section of config.sections) {
    for (const page of section.pages) {
      const dir = dirname(page.sourceAbs);
      const names = noteDirs.get(dir) ?? new Set<string>();
      names.add(basename(page.sourceAbs));
      noteDirs.set(dir, names);
    }
  }

  const watchAssets = (dir: string) => {
    const assets = join(dir, "assets");
    if (assetWatchers.has(assets) || !existsSync(assets)) return;
    assetWatchers.add(assets);
    noteWatchers.push(watch(assets, { recursive: true }, () => schedule(`资源变化 ${assets}`)));
  };

  for (const [dir, names] of noteDirs) {
    try {
      noteWatchers.push(
        watch(dir, (_event, filename) => {
          const name = filename?.toString();
          if (!name) {
            schedule(`笔记目录变化 ${dir}`);
            return;
          }
          if (name === "assets") {
            watchAssets(dir);
            schedule(`资源目录变化 ${dir}`);
          }
          if (names.has(name)) schedule(`笔记变化 ${name}`);
        }),
      );
    } catch (error) {
      console.error(`[watch] 无法监听 ${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
    watchAssets(dir);
  }
}

watchNotes();

const notFound = () => {
  const file = join(PUBLIC, "404.html");
  if (existsSync(file)) return new Response(Bun.file(file), { status: 404 });
  return new Response("not found", { status: 404 });
};

const reloadScript = () => `<script>
(() => {
  const version = String(${buildVersion});
  let reloading = false;
  const reload = () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  };
  const check = async () => {
    try {
      const res = await fetch("/__version", { cache: "no-store" });
      if (!res.ok) return;
      if ((await res.text()).trim() !== version) reload();
    } catch {
      // 服务暂时不可达, 下次再试
    }
  };
  const es = new EventSource("/__events");
  es.onmessage = (event) => {
    const data = event.data;
    if (data === "reload") reload();
    else if (data === "error") console.error("构建失败, 详见 serve 终端");
    else if (data.startsWith("version ") && data !== "version " + version) reload();
  };
  setInterval(check, 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) check();
  });
})();
</script>`;

const htmlResponse = async (file: string) => {
  const html = await Bun.file(file).text();
  return new Response(html.replace("</body>", `${reloadScript()}</body>`), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
};

if (!(await rebuild())) {
  console.error("初始构建失败, 退出");
  process.exit(1);
}

const server = Bun.serve({
  hostname: HOST,
  port: PORT,
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === "/__version") {
      return new Response(String(buildVersion), {
        headers: { "content-type": "text/plain", "cache-control": "no-store" },
      });
    }

    if (url.pathname === "/__events") {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          clients.add(controller);
          console.log(`[sse] 连接, 当前 ${clients.size}`);
          controller.enqueue(encoder.encode(`data: version ${buildVersion}\n\n`));
          req.signal.addEventListener("abort", () => {
            clients.delete(controller);
            console.log(`[sse] 断开, 当前 ${clients.size}`);
            try {
              controller.close();
            } catch {
              // 已关闭
            }
          });
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
          connection: "keep-alive",
        },
      });
    }

    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response("bad request", { status: 400 });
    }
    const full = normalize(join(PUBLIC, pathname));
    if (full !== PUBLIC && !full.startsWith(PUBLIC + "/")) return notFound();
    const file = existsSync(full) && statSync(full).isDirectory() ? join(full, "index.html") : full;
    if (!existsSync(file) || !statSync(file).isFile()) return notFound();
    if (file.endsWith(".html")) return htmlResponse(file);
    const body = Bun.file(file);
    return new Response(body, { headers: { "cache-control": "no-store", "content-type": body.type } });
  },
});

console.log(`http://${HOST}:${server.port}/`);
