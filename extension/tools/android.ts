import { execFileSync } from "node:child_process";
import { cpSync, existsSync, globSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const app = path.join(root, "apps/android");
const client = path.join(root, "dist/client");
const isDebug = process.argv.includes("--local-server");
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? path.join(homedir(), "AppData/Local/Android/Sdk");
const tools = path.join(sdk, "build-tools/36.0.0");
const platform = path.join(sdk, "platforms/android-36/android.jar");
const output = path.join(root, "dist/android");
const work = path.join(output, isDebug ? "local" : "release");
const resources = path.join(work, "res");
const classes = path.join(work, "classes");
const unsigned = path.join(work, "unsigned.apk");
const aligned = path.join(work, "aligned.apk");
const apk = path.join(output, isDebug ? "Keepsake-local.apk" : "Keepsake.apk");
const signer = path.join(tools, "lib/apksigner.jar");
const keystore = isDebug ? path.join(homedir(), ".android/debug.keystore") : process.env.KEEPSAKE_ANDROID_KEYSTORE;
const password = isDebug ? "android" : process.env.KEEPSAKE_ANDROID_PASSWORD;
delete process.env.KEEPSAKE_ANDROID_PASSWORD;
if (!keystore || !password || !existsSync(keystore)) throw new Error("Set KEEPSAKE_ANDROID_KEYSTORE and KEEPSAKE_ANDROID_PASSWORD to sign the APK.");
if (!existsSync(platform) || !existsSync(signer)) throw new Error("Install Android SDK Platform 36 and Build Tools 36.0.0.");
if (!existsSync(path.join(client, "vault.js"))) throw new Error("Run npm run build:client first.");

const executable = (name: string): string => (process.platform === "win32" ? name + ".exe" : name);
const run = (program: string, args: string[], isSigning = false): void => {
  const env = { ...process.env };
  if (isSigning) env.KEEPSAKE_ANDROID_PASSWORD = password;
  execFileSync(executable(program), args, { cwd: work, env, stdio: "inherit", windowsHide: true, timeout: 120_000 });
};

rmSync(work, { recursive: true, force: true });
mkdirSync(classes, { recursive: true });
cpSync(path.join(app, "res"), resources, { recursive: true });
mkdirSync(path.join(resources, "mipmap-xxxhdpi"));
cpSync(path.join(root, "extension/icons/128.png"), path.join(resources, "mipmap-xxxhdpi/keepsake.png"));
const manifest = readFileSync(path.join(app, "AndroidManifest.xml"), "utf8");
const androidVersion = (): { code: number; name: string } | undefined => {
  const flagIndex = process.argv.indexOf("--version");
  const raw = flagIndex >= 0 ? process.argv[flagIndex + 1] : process.env.KEEPSAKE_VERSION;
  if (raw === undefined || raw.trim() === "") return undefined;
  const cleaned = raw.trim().replace(/^v/i, "");
  const calver = /^(\d{4})\.(\d{1,2})\.(\d{1,2})\.(\d{1,2})(?:-[A-Za-z0-9.-]+)?$/.exec(cleaned);
  if (calver?.[1] === undefined || calver[2] === undefined || calver[3] === undefined || calver[4] === undefined) {
    throw new Error(`Android release version must use YYYY.M.D.N (optional -suffix), got: ${raw}`);
  }
  const year = Number(calver[1]);
  const month = Number(calver[2]);
  const day = Number(calver[3]);
  const revision = Number(calver[4]);
  if (year < 2000 || year > 2146 || month < 1 || month > 12 || day < 1 || day > 31 || revision < 0 || revision > 99) {
    throw new Error(`Android release version out of range: ${raw}`);
  }
  return { code: year * 1_000_000 + month * 10_000 + day * 100 + revision, name: cleaned };
};
const stampedVersion = androidVersion();
const versionedManifest = stampedVersion
  ? manifest
      .replace('android:versionCode="1"', `android:versionCode="${stampedVersion.code}"`)
      .replace('android:versionName="0.1.0"', `android:versionName="${stampedVersion.name}"`)
  : manifest;
if (
  stampedVersion &&
  (!versionedManifest.includes(`android:versionCode="${stampedVersion.code}"`) || !versionedManifest.includes(`android:versionName="${stampedVersion.name}"`))
) {
  throw new Error("Couldn't apply the Android manifest version.");
}
const local = versionedManifest
  .replace('package="dev.whyknot.keepsake"', 'package="dev.whyknot.keepsake.local"')
  .replace('android:authorities="dev.whyknot.keepsake.documents"', 'android:authorities="dev.whyknot.keepsake.local.documents"')
  .replace('android:label="Keepsake"', 'android:label="Keepsake Local" android:debuggable="true"')
  .replace('android:usesCleartextTraffic="false"', 'android:usesCleartextTraffic="true"');
writeFileSync(path.join(work, "AndroidManifest.xml"), isDebug ? local : versionedManifest);

const pack = path.join(tools, "aapt2");
run(pack, ["compile", "--dir", resources, "-o", "compiled.zip"]);
run(pack, ["link", "-I", platform, "--manifest", "AndroidManifest.xml", "-o", unsigned, "compiled.zip"]);
run("javac", [
  "-encoding",
  "UTF-8",
  "-Xlint:all",
  "-Werror",
  "--release",
  "17",
  "-classpath",
  platform,
  "-d",
  classes,
  ...globSync("**/*.java", { cwd: app }).map((file) => path.join(app, file)),
]);
run("jar", ["--create", "--file", "classes.jar", "-C", classes, "."]);
run("java", [
  "-cp",
  path.join(tools, "lib/d8.jar"),
  "com.android.tools.r8.D8",
  "--release",
  "--min-api",
  "30",
  "--lib",
  platform,
  "--output",
  work,
  "classes.jar",
]);
cpSync(client, path.join(work, "assets"), { recursive: true });
run("jar", ["--update", "--file", unsigned, "classes.dex", "assets"]);
const files = execFileSync(executable("jar"), ["tf", unsigned], { encoding: "utf8", windowsHide: true, timeout: 15_000 }).split(/\r?\n/);
for (const asset of globSync("**/*", { cwd: client, withFileTypes: true })) {
  if (!asset.isFile()) continue;
  const name = path.relative(client, path.join(asset.parentPath, asset.name)).split(path.sep).join("/");
  if (!files.includes("assets/" + name)) throw new Error("Missing APK asset: " + name);
}
run(path.join(tools, "zipalign"), ["-f", "-P", "16", "4", unsigned, aligned]);
run(
  "java",
  [
    "--enable-native-access=ALL-UNNAMED",
    "-jar",
    signer,
    "sign",
    "--ks",
    path.resolve(keystore),
    "--ks-pass",
    "env:KEEPSAKE_ANDROID_PASSWORD",
    "--out",
    "signed.apk",
    aligned,
  ],
  true
);
run("java", ["--enable-native-access=ALL-UNNAMED", "-jar", signer, "verify", "--verbose", "signed.apk"]);
renameSync(path.join(work, "signed.apk"), apk);
process.stdout.write(`Built ${apk}\n`);
