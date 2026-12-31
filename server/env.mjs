// 本机设置文件（项目根目录的 .env）：一行一个 KEY=值，# 开头是注释。
// 已经在环境变量里的值不会被覆盖，所以命令行和部署平台的设置优先。
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LOCAL_ENV_FILE = fileURLToPath(new URL("../.env", import.meta.url));

export function parseEnv(text) {
  const values = {};
  for (const raw of String(text).replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const at = line.indexOf("=");
    if (at < 1) continue;
    const key = line.slice(0, at).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(at + 1).trim();
    const quoted = value.match(/^(["'])(.*)\1$/);
    if (quoted) value = quoted[2];
    values[key] = value;
  }
  return values;
}

export function loadLocalEnv(file = LOCAL_ENV_FILE, env = process.env) {
  if (!existsSync(file)) return [];
  const loaded = [];
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8"))))
    if (env[key] === undefined) {
      env[key] = value;
      loaded.push(key);
    }
  return loaded;
}
