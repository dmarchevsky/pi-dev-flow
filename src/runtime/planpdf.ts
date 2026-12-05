/** dev-flow runtime — plan.md printed to a PDF, mockups included, with the headless chromium the plan stage
 *  already renders mockups with. The PDF is what a linked Jira issue gets: an issue cannot show plan.md's
 *  embedded images, a PDF carries them. */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { planHtml } from "../planhtml.ts";

const execFileAsync = promisify(execFile);

/** Test seams: the chromium binary (null: none found), the environment the search reads. */
export const pdfSeams: { chromium?: string | null; env?: NodeJS.ProcessEnv } = {};

const isExe = (f: string) => {
	try {
		return statSync(f).isFile();
	} catch {
		return false;
	}
};

/** The headless chromiums to print with, best first: `DEV_FLOW_CHROMIUM`, then chromium / chrome on PATH, the
 *  macOS app bundles, then playwright's browser cache (newest build first, its headless shell before its full
 *  chrome) — the same search the plan stage's mockup renders use. Empty when there is none. */
export function chromiumCandidates(): string[] {
	if (pdfSeams.chromium !== undefined) return pdfSeams.chromium ? [pdfSeams.chromium] : [];
	const env = pdfSeams.env ?? process.env;
	const out: string[] = [];
	const add = (f: string) => void (isExe(f) && !out.includes(f) && out.push(f));
	if (env.DEV_FLOW_CHROMIUM) add(env.DEV_FLOW_CHROMIUM);
	const dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
	for (const name of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome"]) for (const d of dirs) add(path.join(d, name));
	add("/Applications/Chromium.app/Contents/MacOS/Chromium");
	add("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
	const cache = env.PLAYWRIGHT_BROWSERS_PATH || path.join(env.HOME ?? os.homedir(), ".cache", "ms-playwright");
	if (existsSync(cache)) {
		const rev = (d: string) => Number(d.match(/(\d+)$/)?.[1] ?? 0);
		const builds = readdirSync(cache)
			.filter((d) => /^chromium/.test(d))
			.sort((a, b) => rev(b) - rev(a) || Number(b.includes("headless")) - Number(a.includes("headless")));
		for (const b of builds)
			for (const rel of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-mac-x64/chrome-headless-shell", "chrome-linux64/chrome", "chrome-linux/chrome"]) add(path.join(cache, b, rel));
	}
	return out.slice(0, 4);
}

/** Print `planDir/plan.md` to `out` (a .pdf path). `meta` is the line printed above the plan. Tries each
 *  chromium found until one writes the PDF. */
export async function renderPlanPdf(planDir: string, out: string, o: { title: string; meta?: string }): Promise<{ ok: true } | { ok: false; error: string }> {
	const bins = chromiumCandidates();
	if (!bins.length) return { ok: false, error: "no headless chromium found (chromium / google-chrome on PATH, playwright's cache, or DEV_FLOW_CHROMIUM)" };
	const md = readFileSync(path.join(planDir, "plan.md"), "utf8");
	const tmp = mkdtempSync(path.join(os.tmpdir(), "dev-flow-pdf-"));
	const errors: string[] = [];
	try {
		const html = path.join(tmp, "plan.html");
		writeFileSync(html, planHtml(md, { title: o.title, meta: o.meta, base: `${pathToFileURL(planDir).href}/` }));
		for (const [n, bin] of bins.entries()) {
			rmSync(out, { force: true });
			const args = ["--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${path.join(tmp, `profile-${n}`)}`, "--allow-file-access-from-files", "--no-pdf-header-footer", "--virtual-time-budget=5000", `--print-to-pdf=${out}`, pathToFileURL(html).href];
			try {
				await execFileAsync(bin, args, { timeout: 45_000, maxBuffer: 4 * 1024 * 1024 });
			} catch (e) {
				// chromium can exit non-zero after writing the PDF (a crashpad or dbus complaint): judge by the file
				if (!isPdf(out)) errors.push(`${path.basename(bin)}: ${String((e as { stderr?: string }).stderr || (e as Error).message).trim().split("\n").slice(-1)[0].slice(0, 200)}`);
			}
			if (isPdf(out)) return { ok: true };
			if (errors.length <= n) errors.push(`${path.basename(bin)}: wrote no PDF`);
		}
		return { ok: false, error: `--print-to-pdf failed — ${errors.join("; ")}` };
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

function isPdf(f: string): boolean {
	try {
		return readFileSync(f).subarray(0, 5).toString("latin1") === "%PDF-";
	} catch {
		return false;
	}
}
