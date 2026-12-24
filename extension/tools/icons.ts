import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launch } from "puppeteer-core";

const folder = path.join(import.meta.dirname, "..", "icons");
const image = `data:image/svg+xml;base64,${readFileSync(path.join(folder, "icon.svg")).toString("base64")}`;
const browser = await launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  for (const size of [16, 32, 48, 128]) {
    await page.setViewport({ width: size, height: size });
    await page.setContent(`<body style="margin:0"><img src="${image}" width="${size}" height="${size}" style="display:block"></body>`);
    writeFileSync(path.join(folder, `${size}.png`), await page.screenshot({ omitBackground: true }));
  }
} finally {
  await browser.close();
}
