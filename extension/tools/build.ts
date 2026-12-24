import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

delete process.env.KEEPSAKE_ANDROID_PASSWORD;

const extension = path.join(import.meta.dirname, "..");
const root = path.join(extension, "..");
const generated = path.join(extension, "src", "generated");
const isForTests = process.argv.includes("--local-server");
const isApp = process.argv.includes("--apps");
const isFirefox = process.argv.includes("--firefox");
if (isApp && isFirefox) throw new Error("Choose either --apps or --firefox, not both.");

const output = isApp
  ? path.join(root, "dist", "client")
  : isFirefox
    ? path.join(extension, "dist", isForTests ? "firefox-local" : "firefox")
    : path.join(extension, "dist", isForTests ? "local-server" : "release");

const releaseVersion = (): { version: string; versionName: string } | undefined => {
  const flagIndex = process.argv.indexOf("--version");
  const raw = flagIndex >= 0 ? process.argv[flagIndex + 1] : process.env.KEEPSAKE_VERSION;
  if (raw === undefined || raw.trim() === "") return undefined;
  const cleaned = raw.trim().replace(/^v/i, "");
  const parts = /^(\d+\.\d+\.\d+(?:\.\d+)?)(-[A-Za-z0-9.-]+)?$/.exec(cleaned);
  if (parts?.[1] === undefined) throw new Error(`Invalid release version: ${raw}`);
  const numeric = parts[1];
  for (const segment of numeric.split(".")) {
    const value = Number(segment);
    if (!Number.isInteger(value) || value < 0 || value > 65_535) throw new Error(`Extension version segment out of range: ${raw}`);
  }
  return { version: numeric, versionName: cleaned };
};

const run = (program: string, programArguments: string[]): void => {
  execFileSync(program, programArguments, { cwd: root, stdio: "inherit", windowsHide: true, timeout: 900_000 });
};

run("cargo", ["build", "--release", "--locked", "--package", "keepsake-wasm", "--target", "wasm32-unknown-unknown"]);
run(process.env.WASM_BINDGEN ?? "wasm-bindgen", [
  path.join(root, "target", "wasm32-unknown-unknown", "release", "keepsake_wasm.wasm"),
  "--target",
  "web",
  "--out-dir",
  generated,
]);

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
const browserTarget = isFirefox ? "firefox128" : "chrome123";
await build({
  entryPoints: {
    app: path.join(extension, "src", "app", "main.ts"),
    ...(isApp
      ? { vault: path.join(extension, "src", "platform", "native", "vault.ts") }
      : isFirefox
        ? { background: path.join(extension, "src", "background", "main.ts") }
        : {
            background: path.join(extension, "src", "background", "main.ts"),
            clipboard: path.join(extension, "src", "offscreen", "clipboard.ts"),
          }),
    keys: path.join(extension, "src", "keys", "worker.ts"),
  },
  conditions: isApp ? ["keepsake-app"] : [],
  bundle: true,
  format: "esm",
  target: browserTarget,
  legalComments: "eof",
  outdir: output,
});
if (!isApp) {
  await build({
    entryPoints: {
      autofill: path.join(extension, "src", "content", "autofill.ts"),
      "webauthn-main": path.join(extension, "src", "content", "webauthn-main.ts"),
      "webauthn-bridge": path.join(extension, "src", "content", "webauthn-bridge.ts"),
    },
    bundle: true,
    format: "iife",
    target: browserTarget,
    legalComments: "eof",
    outdir: output,
  });
}
cpSync(path.join(generated, "keepsake_wasm_bg.wasm"), path.join(output, "keepsake.wasm"));
for (const file of ["controls.css", "layout.css", "navigation.css", "entry.css"]) cpSync(path.join(extension, "src", "app", file), path.join(output, file));
cpSync(path.join(extension, "icons"), path.join(output, "icons"), { recursive: true });

cpSync(new URL("LICENSE", import.meta.resolve("lucide/package.json")), path.join(output, "lucide-LICENSE"));
cpSync(path.join(root, "LICENSE"), path.join(output, "LICENSE"));

const html = readFileSync(path.join(extension, "src", "app", "app.html"), "utf8");
if (isApp) {
  const image = readFileSync(path.join(extension, "icons", "128.png"));
  const header = Buffer.from([0, 0, 1, 0, 1, 0, 128, 128, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
  header.writeUInt32LE(image.length, 14);
  writeFileSync(path.join(root, "dist", "keepsake.ico"), Buffer.concat([header, image]));
  const policy =
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
  const protectedPage = html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
  if (protectedPage === html) throw new Error("Couldn’t apply the app content security policy.");
  writeFileSync(path.join(output, "app.html"), protectedPage);
} else {
  writeFileSync(path.join(output, "app.html"), html);
  if (!isFirefox) cpSync(path.join(extension, "src", "offscreen", "clipboard.html"), path.join(output, "clipboard.html"));
  const rawManifest: unknown = JSON.parse(readFileSync(path.join(extension, "manifest.json"), "utf8"));
  if (typeof rawManifest !== "object" || rawManifest === null || Array.isArray(rawManifest)) {
    throw new Error("Invalid manifest.json");
  }
  const stamped = releaseVersion();
  const versionFields = stamped
    ? isFirefox || stamped.version === stamped.versionName
      ? { version: stamped.version }
      : { version: stamped.version, version_name: stamped.versionName }
    : {};
  const localServer = isForTests
    ? {
        host_permissions: ["http://127.0.0.1/*"],
        optional_host_permissions: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"],
        content_scripts: [
          {
            matches: ["https://*/*", "http://127.0.0.1/*", "http://localhost/*"],
            js: ["webauthn-main.js"],
            run_at: "document_start",
            world: "MAIN",
            all_frames: false,
          },
          {
            matches: ["https://*/*", "http://127.0.0.1/*", "http://localhost/*"],
            js: ["webauthn-bridge.js"],
            run_at: "document_start",
            all_frames: false,
          },
          {
            matches: ["https://*/*", "http://127.0.0.1/*", "http://localhost/*"],
            js: ["autofill.js"],
            run_at: "document_idle",
            all_frames: false,
          },
        ],
        content_security_policy: {
          extension_pages:
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      }
    : {};
  const entries = new Map<string, unknown>(Object.entries(Object.assign({}, rawManifest, versionFields, localServer)));
  if (isFirefox) {
    entries.delete("minimum_chrome_version");
    const rawPerms = entries.get("permissions");
    if (Array.isArray(rawPerms)) {
      entries.set(
        "permissions",
        rawPerms.filter((perm) => perm !== "offscreen")
      );
    }
    entries.set("background", { scripts: ["background.js"], type: "module" });
    entries.set("browser_specific_settings", {
      gecko: {
        id: "keepsake@whyknot.dev",
        strict_min_version: "128.0",
      },
    });
  }
  writeFileSync(path.join(output, "manifest.json"), JSON.stringify(Object.fromEntries(entries), null, 2));
}
