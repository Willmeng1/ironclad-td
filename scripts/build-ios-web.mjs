import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { runtimeMedia } from "./runtime-assets.mjs";

const root = new URL("../", import.meta.url);
const output = new URL("www/", root);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const name of ["privacy.html", "styles.css", "mobile-layout.css", "game.js", "stage-maps-v3.js", "simulation-rules.js", ...runtimeMedia(fileURLToPath(root))]) {
  await cp(new URL(name, root), new URL(name, output), { recursive: true });
}
let html = await readFile(new URL("index.html", root), "utf8");
// Bundle the client so an unavailable server never blocks offline solo startup.
await cp(new URL("node_modules/socket.io/client-dist/socket.io.min.js", root), new URL("socket.io.min.js", output));
await cp(new URL("node_modules/socket.io/LICENSE", root), new URL("socket.io.LICENSE.txt", output));
const loader = html.indexOf("    <script>\n      (() => {");
const end = html.indexOf("</script>", loader);
if (loader < 0 || end < 0 || !html.slice(loader, end).includes("/socket.io/socket.io.js")) {
  throw new Error("Review iOS socket startup");
}
html = html.slice(0, loader) + `    <script src="./socket.io.min.js"></script>
    <script src="./game.js"></script>` + html.slice(end + "</script>".length);
html = html.replace("<body>", '<body data-account-origin="https://ironclad-td.onrender.com">')
  .replace("Guest progress is saved in this browser.", "Guest progress stays on this device.");
await writeFile(new URL("index.html", output), html);
console.log(`iOS web assets ready: ${fileURLToPath(output)}`);
