import { readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
for (const directory of ["server", "public", "tests", "scripts"]) {
  for (const file of await readdir(directory))
    if (/\.(mjs|js)$/.test(file)) {
      const result = spawnSync(
        process.execPath,
        ["--check", `${directory}/${file}`],
        { stdio: "inherit" },
      );
      if (result.status) process.exit(result.status);
    }
}
console.log("JavaScript 语法检查通过");
