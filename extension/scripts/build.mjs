import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const tscBin = path.join(
  rootDir,
  "node_modules",
  "typescript",
  "bin",
  "tsc",
);
execFileSync(process.execPath, [tscBin, "-p", "tsconfig.build.json"], {
  cwd: rootDir,
  stdio: "inherit",
});

cpSync(path.join(rootDir, "manifest.json"), path.join(distDir, "manifest.json"));
cpSync(path.join(rootDir, "icons"), path.join(distDir, "icons"), {
  recursive: true,
});
cpSync(
  path.join(rootDir, "src", "popup", "popup.html"),
  path.join(distDir, "extension", "src", "popup", "popup.html"),
);
cpSync(
  path.join(rootDir, "src", "popup", "popup.css"),
  path.join(distDir, "extension", "src", "popup", "popup.css"),
);

// Verify required MV3 build output artifacts exist and manifest points to valid built files
const manifest = JSON.parse(
  readFileSync(path.join(distDir, "manifest.json"), "utf8"),
);
const requiredPaths = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
];

for (const relPath of requiredPaths) {
  if (typeof relPath !== "string" || !existsSync(path.join(distDir, relPath))) {
    throw new Error(
      `Missing built extension artifact referenced in manifest: ${String(relPath)}`,
    );
  }
}

if (manifest.manifest_version !== 3) {
  throw new Error("manifest_version must be 3");
}

const allowedPermissions = new Set(["tabs", "storage", "alarms", "sessions"]);
for (const perm of manifest.permissions ?? []) {
  if (!allowedPermissions.has(perm)) {
    throw new Error(`Disallowed or unjustified permission in manifest: ${perm}`);
  }
}

const importPattern = /(?:from|import)\s+["'](\.[^"']+)["']/g;
const cjsPattern = /\bmodule\.exports\b|Object\.defineProperty\(\s*exports\b|\brequire\s*\(/;

function validateEmittedModules(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      validateEmittedModules(full);
    } else if (entry.name.endsWith(".js")) {
      const code = readFileSync(full, "utf8");
      if (
        code.includes("node:") ||
        code.includes("SUPABASE_SERVICE_ROLE_KEY") ||
        /\beval\s*\(/.test(code)
      ) {
        throw new Error(`Forbidden runtime construct detected in ${full}`);
      }
      if (cjsPattern.test(code)) {
        throw new Error(
          `CommonJS syntax detected in ${full}; Chrome MV3 modules require pure ES modules`,
        );
      }
      importPattern.lastIndex = 0;
      let match;
      while ((match = importPattern.exec(code)) !== null) {
        const resolved = path.resolve(path.dirname(full), match[1]);
        if (!resolved.startsWith(distDir) || !existsSync(resolved)) {
          throw new Error(
            `Broken or out-of-dist relative import "${match[1]}" in ${full}`,
          );
        }
      }
    }
  }
}

validateEmittedModules(distDir);

// Verify native V8 ES module linking and named export parity across every emitted JS file.
execFileSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { pathToFileURL } from 'node:url';",
      "const distDir = path.resolve('dist');",
      "const jsFiles = [];",
      "function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) jsFiles.push(p); } }",
      "walk(distDir);",
      "for (const f of jsFiles) {",
      "  const code = fs.readFileSync(f, 'utf8');",
      "  await import(pathToFileURL(f).href);",
      "  const re = /(?:import|export)\\s*\\{([^}]+)\\}\\s*from\\s*[\"']([^\"']+)[\"']/g;",
      "  let m;",
      "  while ((m = re.exec(code)) !== null) {",
      "    const targetMod = await import(pathToFileURL(path.resolve(path.dirname(f), m[2])).href);",
      "    const exportsSet = new Set(Object.keys(targetMod));",
      "    for (const spec of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {",
      "      const orig = spec.split(/\\s+as\\s+/i)[0].trim();",
      "      if (!exportsSet.has(orig)) throw new Error(`Missing ESM export '${orig}' from ${m[2]} in ${path.relative(distDir, f)}`);",
      "    }",
      "  }",
      "}",
      "const ap = await import(pathToFileURL(path.join(distDir, 'features/automatic-preservation/index.js')).href);",
      "if (ap.RELAY_OUTBOX_ALARM_NAME !== 'relay-outbox-retry') throw new Error('Missing RELAY_OUTBOX_ALARM_NAME export');",
      "await import(pathToFileURL(path.join(distDir, 'extension/src/background/service-worker.js')).href);",
      "await import(pathToFileURL(path.join(distDir, 'extension/src/popup/popup.js')).href);",
    ].join("\n"),
  ],
  { cwd: rootDir, stdio: "inherit" },
);

console.log("Built RELAY Chrome MV3 extension + features modules to dist/");
