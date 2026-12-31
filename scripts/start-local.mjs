// 一键启动：找到本机的 mysqld → 启动项目专用数据库 → 启动网站 → 打开浏览器。
// 双击项目根目录的 start.bat，或运行 npm run start:local。
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
} from "node:fs";
import { createServer } from "node:net";
import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const windows = process.platform === "win32";
const say = (text) => console.log(`\n[济续用] ${text}`);
function stop(text) {
  console.error(`\n[济续用] ${text}`);
  process.exit(1);
}

if (Number(process.versions.node.split(".")[0]) < 24)
  stop(
    `当前 Node.js 是 v${process.versions.node}，项目需要 24 或更高版本。请到 https://nodejs.org 安装后重试。`,
  );
if (!existsSync(join(root, "node_modules", "mysql2")))
  stop("还没有安装依赖。请先在项目目录运行 npm ci，再重新启动。");
const { default: mysql } = await import("mysql2/promise");
const { LOCAL_DB_URL } = await import("../server/db.mjs");

/* ---------- 找 mysqld ---------- */
const pathNote = join(root, ".local", "mysqld-path.txt");
const run = (command, args) =>
  spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
  });
// 把带一个 * 的路径展开成实际存在的路径。
function expand(pattern) {
  const parts = pattern.split(/[\\/]/);
  let paths = [parts[0] === "" ? "/" : ""];
  if (parts[0] === "") parts.shift();
  for (const part of parts) {
    const next = [];
    for (const base of paths) {
      const prefix =
        base === "" || /[\\/]$/.test(base)
          ? base
          : base + (windows ? "\\" : "/");
      if (!part.includes("*")) {
        next.push(prefix + part);
        continue;
      }
      const matcher = new RegExp(
        "^" +
          part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") +
          "$",
        "i",
      );
      try {
        for (const name of readdirSync(prefix || "/"))
          if (matcher.test(name)) next.push(prefix + name);
      } catch {}
    }
    paths = next;
  }
  return paths.filter((path) => existsSync(path));
}
function candidates() {
  const found = [];
  if (process.env.MYSQLD_BIN) found.push(process.env.MYSQLD_BIN);
  // 手动指定：把 mysqld.exe 的完整路径写进 .local/mysqld-path.txt。
  try {
    const noted = readFileSync(pathNote, "utf8")
      .replace(/^\uFEFF/, "")
      .trim()
      .replace(/^"|"$/g, "");
    // 写的是 bin 目录或安装目录也可以。
    for (const tail of ["", "mysqld.exe", join("bin", "mysqld.exe")])
      if (noted) found.push(tail ? join(noted, tail) : noted);
  } catch {}
  const lookup = run(windows ? "where" : "which", ["mysqld"]);
  if (!lookup.error && lookup.stdout)
    found.push(...lookup.stdout.split(/\r?\n/).map((line) => line.trim()));
  // 之前由本脚本下载到项目里的那一份。
  found.push(
    ...expand(
      join(bundle.home, "*", "bin", windows ? "mysqld.exe" : "mysqld"),
    ),
  );
  if (!windows) return found;
  // 已安装为 Windows 服务或正在运行的 MySQL，路径最可靠。
  const ps = run("powershell", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Service | Where-Object { $_.PathName -match 'mysqld' } | ForEach-Object { $_.PathName }; Get-Process mysqld -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }",
  ]);
  if (!ps.error && ps.stdout)
    for (const line of ps.stdout.split(/\r?\n/)) {
      const match = line.match(/([A-Za-z]:\\[^"<>|?*]*?mysqld(?:-nt)?\.exe)/i);
      if (match) found.push(match[1]);
    }
  // 常见安装位置。
  const drives = [..."CDEFGH"].filter((letter) => existsSync(`${letter}:\\`));
  const patterns = [];
  for (const d of drives)
    patterns.push(
      `${d}:\\Program Files\\MySQL\\*\\bin\\mysqld.exe`,
      `${d}:\\Program Files (x86)\\MySQL\\*\\bin\\mysqld.exe`,
      `${d}:\\mysql*\\bin\\mysqld.exe`,
      `${d}:\\mysql*\\*\\bin\\mysqld.exe`,
      `${d}:\\phpstudy_pro\\Extensions\\MySQL*\\bin\\mysqld.exe`,
      `${d}:\\wamp64\\bin\\mysql\\*\\bin\\mysqld.exe`,
      `${d}:\\laragon\\bin\\mysql\\*\\bin\\mysqld.exe`,
      `${d}:\\tools\\mysql\\current\\bin\\mysqld.exe`,
      `${d}:\\xampp\\mysql\\bin\\mysqld.exe`,
    );
  patterns.push(
    join(homedir(), "scoop", "apps", "mysql", "current", "bin", "mysqld.exe"),
    join(root, ".local", "mysql-server", "bin", "mysqld.exe"),
  );
  for (const pattern of patterns) found.push(...expand(pattern));
  return found;
}
function inspect(path) {
  const result = run(path, ["--no-defaults", "--version"]);
  const text = `${result.stdout || ""}${result.stderr || ""}`;
  const version = text.match(/Ver\s+(\d+)\.(\d+)\.(\d+)/);
  if (result.error || !version) return null;
  return {
    path,
    version: version.slice(1, 4).map(Number),
    label: version.slice(1, 4).join("."),
    mariadb: /mariadb/i.test(text),
  };
}
// 常见位置都没有时，按目录层级在各磁盘里找一遍，限时，跳过系统和缓存目录。
function deepSearch(seconds = 45) {
  const skip =
    /^(windows|\$recycle\.bin|system volume information|recovery|perflogs|config\.msi|appdata|node_modules|\.git|windowsapps|winsxs|xboxgames|steam|steamapps|package cache|softwaredistribution|wudownloadcache|deliveryoptimization)$/i;
  const deadline = Date.now() + seconds * 1000,
    found = [];
  let level = [..."CDEFGH"]
    .map((letter) => `${letter}:\\`)
    .filter((drive) => existsSync(drive));
  for (let depth = 0; depth < 6 && level.length; depth++) {
    const next = [];
    for (const directory of level) {
      if (Date.now() > deadline) return found;
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isFile() && /^mysqld(-nt)?\.exe$/i.test(entry.name))
          found.push(join(directory, entry.name));
        else if (entry.isDirectory() && !skip.test(entry.name))
          next.push(join(directory, entry.name));
      }
    }
    level = next;
  }
  return found;
}
function findMysqld(paths) {
  const seen = new Set(),
    usable = [],
    skipped = [];
  for (const path of paths) {
    const key = path.toLowerCase();
    if (!path || seen.has(key)) continue;
    seen.add(key);
    const info = inspect(path);
    if (!info) continue;
    if (info.mariadb || info.version[0] < 8) skipped.push(info);
    else usable.push(info);
  }
  usable.sort(
    (a, b) =>
      b.version[0] - a.version[0] ||
      b.version[1] - a.version[1] ||
      b.version[2] - a.version[2],
  );
  return { best: usable[0], skipped };
}

/* ---------- 没有 MySQL 时：下载官方压缩包到项目目录 ---------- */
const bundle = {
  version: "8.4.13",
  urls: process.env.JXY_MYSQL_ZIP_URL
    ? [process.env.JXY_MYSQL_ZIP_URL]
    : [
        "https://dev.mysql.com/get/Downloads/MySQL-8.4/mysql-8.4.13-winx64.zip",
        "https://downloads.mysql.com/archives/get/p/23/file/mysql-8.4.13-winx64.zip",
      ],
  md5: process.env.JXY_MYSQL_ZIP_MD5 || "7b94489d5524dea9b27097068bea25a8",
  home: join(root, ".local", "mysql-server"),
};
async function md5Of(path) {
  const hash = createHash("md5");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
async function download(url, target) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body)
    throw new Error(`服务器返回 ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0,
    out = createWriteStream(target),
    mb = (bytes) => (bytes / 1048576).toFixed(0);
  let done = 0,
    shown = 0;
  for await (const chunk of response.body) {
    if (!out.write(chunk)) await once(out, "drain");
    done += chunk.length;
    if (Date.now() - shown > 400) {
      shown = Date.now();
      process.stdout.write(
        `\r         已下载 ${mb(done)} MB${total ? ` / ${mb(total)} MB（${Math.floor((done * 100) / total)}%）` : ""}   `,
      );
    }
  }
  out.end();
  await once(out, "finish");
  process.stdout.write(`\r         下载完成，共 ${mb(done)} MB。            \n`);
}
function unpack(archive, directory) {
  const attempts = windows
    ? [
        ["tar", ["-xf", archive, "-C", directory]],
        [
          "powershell",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${directory}' -Force`,
          ],
        ],
      ]
    : [["unzip", ["-q", "-o", archive, "-d", directory]]];
  return attempts.some(
    ([command, args]) =>
      spawnSync(command, args, { stdio: "inherit", windowsHide: true })
        .status === 0,
  );
}
const bundled = () =>
  findMysqld(
    expand(join(bundle.home, "*", "bin", windows ? "mysqld.exe" : "mysqld")),
  ).best;
async function offerDownload() {
  if (!(windows || process.env.JXY_MYSQL_ZIP_URL) || !process.stdin.isTTY)
    return null;
  console.log(
    [
      "",
      "[济续用] 这台电脑上没有找到 MySQL 的服务端程序 mysqld.exe。",
      "         只装了 Navicat、Workbench 这类客户端，或者 MySQL 在 Docker / WSL 里，",
      "         或者装的是 Microsoft SQL Server，都不能直接用来启动这个项目。",
      "",
      `         可以现在自动下载官方 MySQL ${bundle.version}（约 268MB，解压后约 1GB），`,
      `         放在本项目的 ${bundle.home}`,
      "         不安装服务，不改动系统，以后删掉这个文件夹就算卸载。",
    ].join("\n"),
  );
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await prompt.question(
    "\n         现在下载吗？输入 y 然后回车开始，直接回车取消：",
  );
  prompt.close();
  if (!/^y(es)?$/i.test(answer.trim())) return null;
  mkdirSync(bundle.home, { recursive: true });
  const archive = join(bundle.home, `mysql-${bundle.version}.zip`);
  if (!existsSync(archive) || (await md5Of(archive)) !== bundle.md5) {
    let saved = false;
    for (const url of bundle.urls) {
      say(`正在下载 ${url}`);
      try {
        await download(url, archive + ".part");
        if ((await md5Of(archive + ".part")) !== bundle.md5)
          throw new Error("文件校验值与官网公布的不一致");
        renameSync(archive + ".part", archive);
        saved = true;
        break;
      } catch (error) {
        console.log(`\n         这个地址没有成功：${error.message}`);
      }
    }
    if (!saved) return null;
  }
  say("校验通过，正在解压（需要一两分钟）…");
  if (!unpack(archive, bundle.home)) {
    console.log("         解压失败，请手动把压缩包解压到同一个文件夹。");
    return null;
  }
  return bundled();
}

/* ---------- 小工具 ---------- */
async function databaseReady() {
  try {
    const connection = await mysql.createConnection(LOCAL_DB_URL);
    await connection.end();
    return true;
  } catch {
    return false;
  }
}
async function siteAt(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1500),
    });
    const body = await response.json();
    return body?.data?.status === "ok" && body.data.database === "mysql";
  } catch {
    return false;
  }
}
const portFree = (port) =>
  new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
function openBrowser(url) {
  if (process.env.JXY_NO_BROWSER === "1") return;
  const [command, args] = windows
    ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin"
      ? ["open", [url]]
      : ["xdg-open", [url]];
  spawn(command, args, {
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  })
    .on("error", () => {})
    .unref();
}
const children = [];
function launch(script, env = {}) {
  const child = spawn(process.execPath, [script], {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  children.push(child);
  return child;
}
let closing = false;
function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  for (const child of children) if (child.exitCode === null) child.kill();
  setTimeout(() => process.exit(code), 800);
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    say("正在停止网站和数据库…");
    shutdown(0);
  });

/* ---------- 1. 数据库 ---------- */
if (await databaseReady()) say("项目数据库已经在 127.0.0.1:3317 运行。");
else {
  let { best, skipped } = findMysqld(candidates());
  if (!best && windows) {
    say("常见位置没有找到 MySQL，正在各磁盘里查找（最多一分钟）…");
    const deeper = findMysqld(deepSearch());
    best = deeper.best;
    skipped.push(...deeper.skipped);
  }
  if (!best) best = await offerDownload();
  if (!best)
    stop(
      [
        "还没有可用的 MySQL 服务端程序 mysqld，网站暂时启动不了。",
        ...skipped.map(
          (s) =>
            `  已跳过 ${s.path}（${s.mariadb ? "MariaDB" : "MySQL"} ${s.label}，需要 MySQL 8.0 以上）`,
        ),
        "如果已经装了 MySQL：找到安装目录里的 bin\\mysqld.exe，把它的完整路径写进这个文本文件（没有就新建），",
        `  ${pathNote}`,
        "  例如：D:\\MySQL\\MySQL Server 8.0\\bin\\mysqld.exe",
        "然后重新双击 start.bat。",
        "如果还没有安装：到 https://dev.mysql.com/downloads/mysql/ 下载 8.4 LTS 的 Windows ZIP Archive，",
        `解压到 ${join(root, ".local", "mysql-server")} 后重新双击 start.bat。`,
      ].join("\n"),
    );
  say(`使用 MySQL ${best.label}：${best.path}`);
  if (best.version[0] === 8 && best.version[1] < 4)
    console.log(
      "         项目文档要求 8.4 以上，这个版本一般也能运行；如果启动报错，请升级 MySQL。",
    );
  say("正在启动项目专用数据库（首次初始化可能需要一两分钟）…");
  const database = launch(join("scripts", "local-mysql.mjs"), {
    MYSQLD_BIN: best.path,
  });
  let ready = false;
  for (let i = 0; i < 480 && database.exitCode === null; i++) {
    if ((ready = await databaseReady())) break;
    await delay(500);
  }
  if (!ready) {
    shutdown(1);
    stop(
      "数据库没有启动成功，请查看上面的报错。3317 端口被占用、或 .local\\mysql 目录初始化到一半，都会导致这个问题。",
    );
  }
}

/* ---------- 2. 网站 ---------- */
const wanted = Number(process.env.PORT || 3000);
let port = wanted;
if (await siteAt(wanted)) {
  say(`网站已经在运行：http://127.0.0.1:${wanted}`);
  openBrowser(`http://127.0.0.1:${wanted}`);
} else {
  while (!(await portFree(port)) && port < wanted + 20) port++;
  if (port !== wanted) say(`端口 ${wanted} 被占用，改用 ${port}。`);
  say("正在启动网站…");
  const site = launch(join("server", "index.mjs"), { PORT: String(port) });
  site.on("exit", (code) => {
    if (closing) return;
    say(
      code
        ? "网站进程退出了，请查看上面的报错（常见原因：磁盘可用空间不足 10GB）。"
        : "网站已停止。",
    );
    shutdown(code || 0);
  });
  let up = false;
  for (let i = 0; i < 120 && site.exitCode === null; i++) {
    if ((up = await siteAt(port))) break;
    await delay(500);
  }
  if (up) {
    const url = `http://127.0.0.1:${port}`;
    openBrowser(url);
    say(
      [
        `启动完成，浏览器打开 ${url}`,
        "         演示账号：student / collector / partner / school / admin",
        "         密码都是：JxyDemo2026!",
        "         停止：在这个窗口按 Ctrl+C，或直接关闭窗口。",
      ].join("\n"),
    );
  }
}
