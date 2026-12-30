/** Makes the Windows download: a folder with its own Node.js, so nothing has to be installed. Usage: node tools/windows.mjs <output folder> */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? join(root, "dist"));
const folder = join(out, "Pagewise");
const app = join(folder, "app");
rmSync(folder, { recursive: true, force: true });
mkdirSync(app, { recursive: true });

execFileSync("npm run build", { cwd: root, shell: true, stdio: "inherit" });
for (const part of ["package.json", "package-lock.json", "LICENSE", "server", "shared", "web/dist"]) cpSync(join(root, part), join(app, part), { recursive: true });
execFileSync("npm ci --omit=dev --ignore-scripts --no-audit --no-fund", { cwd: app, shell: true, stdio: "inherit" });
// Already inside web/dist, or for other machines. Without the CUDA parts NVIDIA cards run through Vulkan.
for (const part of ["react", "react-dom", "scheduler", "lucide-react", "@fontsource-variable", "@node-llama-cpp/win-arm64", "@node-llama-cpp/win-x64-cuda", "@node-llama-cpp/win-x64-cuda-ext"])
  rmSync(join(app, "node_modules", part), { recursive: true, force: true });
cpSync(join(root, "tests", "docs"), join(folder, "Documents to try"), { recursive: true });

mkdirSync(join(folder, "node"));
cpSync(process.execPath, join(folder, "node", "node.exe"));
const licence = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`);
if (!licence.ok) throw new Error(`Node.js licence: ${licence.status}`);
writeFileSync(join(folder, "node", "LICENSE"), await licence.text());

writeFileSync(join(folder, "Start Pagewise.cmd"), [
  "@echo off", 'cd /d "%~dp0"', "title Pagewise",
  'set "OPEN_BROWSER=1"',
  "echo Pagewise runs as long as this window is open.",
  '"node\\node.exe" "app\\server\\main.ts"',
  "echo.", "pause", "",
].join("\r\n"));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
writeFileSync(join(folder, "READ ME.txt"), [
  `Pagewise ${version}`, "",
  "1. Unpack the whole zip first.",
  "2. Double-click \"Start Pagewise\". Your browser opens.",
  "3. The first time it offers to download the two AI models (3.1 GB). After that it works without internet.",
  "4. Windows may warn about a file from the internet: More info, then Run anyway.", "",
  "Needs 8 GB of memory and about 4 GB of free space. Tested with an NVIDIA graphics card (8 GB).",
  "Without a graphics card it is slow, and I have not tested that.", "",
  "Documents, chats and models are kept in the folder .pagewise in your home folder.",
  "Code: https://github.com/damsarachethiyaa-dev/pagewise", "",
  "Made by Chethiya Rathnasekara. MIT licence.", "",
].join("\r\n"));

const zip = join(out, "Pagewise-Windows.zip");
rmSync(zip, { force: true });
execFileSync(join(process.env.SystemRoot, "System32", "tar.exe"), ["-a", "-cf", zip, "Pagewise"], { cwd: out });
console.log(zip);
