// Builds a deployable zip for Azure Functions: dist/ + host.json + package.json + production node_modules.
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".package");
const zip = join(root, "api.zip");

execSync("npx tsc -p tsconfig.json", { cwd: root, stdio: "inherit" });
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of ["dist", "host.json", "package.json", "package-lock.json"]) {
    if (existsSync(join(root, f))) cpSync(join(root, f), join(out, f), { recursive: true });
}
execSync("npm ci --omit=dev --no-audit --no-fund", { cwd: out, stdio: "inherit" });
rmSync(zip, { force: true });
// tar on Windows 10+ can write zip files.
execSync(`tar -a -c -f "${zip}" *`, { cwd: out, stdio: "inherit", shell: process.platform === "win32" ? "cmd.exe" : "/bin/sh" });
console.log(`Package: ${zip}`);
