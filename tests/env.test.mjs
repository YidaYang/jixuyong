import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLocalEnv, parseEnv } from "../server/env.mjs";

test("本机设置文件：注释、空行、引号、记事本的 BOM 和回车都能读", () => {
  assert.deepEqual(
    parseEnv('﻿# 注释\r\n\r\nSMTP_URL=smtps://a%40163.com@smtp.163.com:465\r\nSMTP_PASSWORD =  ABCD  \r\nNAME="济续用"\r\n坏的一行\r\n=x\r\n1BAD=x\r\nEMPTY=\r\n'),
    { SMTP_URL: "smtps://a%40163.com@smtp.163.com:465", SMTP_PASSWORD: "ABCD", NAME: "济续用", EMPTY: "" },
  );
});

test("本机设置文件：不覆盖已有的环境变量；文件不存在时什么也不做", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jxy-env-"));
  const file = join(dir, ".env");
  assert.deepEqual(loadLocalEnv(file, {}), []);
  await writeFile(file, "PORT=4000\nSMTP_PASSWORD=fromfile\n");
  const env = { PORT: "3000" };
  assert.deepEqual(loadLocalEnv(file, env), ["SMTP_PASSWORD"]);
  assert.deepEqual(env, { PORT: "3000", SMTP_PASSWORD: "fromfile" });
});
