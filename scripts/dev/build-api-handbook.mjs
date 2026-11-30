/**
 * Builds docs/API_HANDBOOK.md from docs/API_HANDBOOK.src.md, inlining the real JSON examples and the receiver code,
 * and optionally docs/API_HANDBOOK.pdf.
 *
 *   node scripts/dev/build-api-handbook.mjs          write the Markdown
 *   node scripts/dev/build-api-handbook.mjs --check  fail if the Markdown is out of date (CI)
 *   node scripts/dev/build-api-handbook.mjs --pdf    also write the PDF (pandoc + the bundled Chromium)
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const src = readFileSync("docs/API_HANDBOOK.src.md", "utf8");
const md = src
  .replace(
    /\{\{example:([a-z0-9-]+)\}\}/g,
    (_, n) => "```json\n" + readFileSync(`docs/examples/${n}.json`, "utf8").trimEnd() + "\n```",
  )
  .replace(/\{\{file:([^}]+)\}\}/g, (_, f) => readFileSync(f, "utf8").trimEnd());

if (process.argv.includes("--check")) {
  const current = existsSync("docs/API_HANDBOOK.md")
    ? readFileSync("docs/API_HANDBOOK.md", "utf8")
    : "";
  if (current !== md) {
    console.error("docs/API_HANDBOOK.md is out of date. Run: npm run docs:handbook");
    process.exit(1);
  }
  console.log("API handbook is current.");
} else {
  writeFileSync("docs/API_HANDBOOK.md", md);
  console.log("Wrote docs/API_HANDBOOK.md");
}

if (process.argv.includes("--pdf")) {
  const html = path.join(tmpdir(), "api-handbook.html");
  execFileSync("pandoc", [
    "docs/API_HANDBOOK.md",
    "-f",
    "gfm",
    "-t",
    "html5",
    "-s",
    "--metadata",
    "title=Integration handbook",
    "-o",
    html,
  ]);
  const css = `<style>body{font:13px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:none;margin:0;padding:0;color:#1c1915}
    h1{font-size:24px}h2{font-size:18px;margin-top:28px;border-bottom:1px solid #ddd;padding-bottom:4px}h3{font-size:15px}
    pre{background:#f6f2ec;padding:10px;border-radius:6px;font-size:10.5px;white-space:pre-wrap;word-break:break-word}
    code{font-size:11px}table{border-collapse:collapse;width:100%;font-size:11.5px;margin:10px 0}th,td{border:1px solid #ddd;padding:5px 7px;text-align:left;vertical-align:top}
    th{background:#f6f2ec}header{display:none}</style>`;
  writeFileSync(html, readFileSync(html, "utf8").replace("</head>", css + "</head>"));
  const { chromium } = await import("playwright-core");
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM ?? "/opt/pw-browsers/chromium",
    args: ["--no-sandbox"],
  });
  const p = await b.newPage();
  await p.goto("file://" + html);
  await p.pdf({
    path: "docs/API_HANDBOOK.pdf",
    format: "A4",
    margin: { top: "18mm", bottom: "18mm", left: "16mm", right: "16mm" },
    printBackground: true,
  });
  await b.close();
  console.log("Wrote docs/API_HANDBOOK.pdf");
}
