/**
 * Native file/folder picker (macOS / Windows).
 *
 * Opens the OS dialog (AppleScript on macOS, WinForms on Windows) and inserts
 * `@path` references into the editor — handy when a fullscreen terminal makes
 * drag-and-drop awkward.
 *
 *   /pick          command, pick files
 *   /pickdir       command, pick folders
 *   ctrl+shift+e   shortcut, pick files
 *   ctrl+shift+d   shortcut, pick folders (macOS)
 *   ctrl+shift+r   shortcut, pick folders (Windows — see below)
 *
 * Shortcuts avoid pi's own bindings (ctrl+shift+o is "tree filter: cycle
 * backward", ctrl+shift+f is transcript search) and the terminal's: on
 * Windows, Windows Terminal owns ctrl+shift+d (duplicate tab) among others,
 * so folders sit on ctrl+shift+r there.
 */

import { posix, win32 } from "node:path";
import { inspect } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Kind = "files" | "folders";
const windowsCancelCode = 2;
const editorControlCharacters = /\p{Cc}/u;
const eastAsianCharacters = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;
const pathQuoteSeparator = new RegExp(`\\s|(?=\\p{Punctuation})${eastAsianCharacters.source}|[，．：；！？（）［］｛｝“”‘’…—]`, "u");

/** Escape a path for an AppleScript string literal. */
const forAppleScript = (s: string) => s.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

/** Escape a path for a PowerShell single-quoted string literal. */
const forPowerShell = (s: string) => s.replaceAll("'", "''");

/** Build the macOS picker script, ending each path with NUL because file names may contain newlines. */
const applescript = (what: "file" | "folder", cwd: string) =>
	[
		`set fs to choose ${what} with prompt "Pick ${what}s for pi" default location (POSIX file "${forAppleScript(cwd)}") with multiple selections allowed`,
		'set out to ""',
		"repeat with f in fs",
		"  set out to out & POSIX path of f & (character id 0)",
		"end repeat",
		"return out",
	].join("\n");

/** Build the Windows file picker script with UTF-8 output and a dedicated cancel code. */
const powershellFiles = (cwd: string) =>
	[
		"$ErrorActionPreference = 'Stop'",
		"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
		"Add-Type -AssemblyName System.Windows.Forms",
		"$d = New-Object System.Windows.Forms.OpenFileDialog",
		"$d.Multiselect = $true",
		"$d.Title = 'Pick files for pi'",
		`$d.InitialDirectory = '${forPowerShell(cwd)}'`,
		`if ($d.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit ${windowsCancelCode} }`,
		"Write-Output ($d.FileNames -join [char]10)",
	].join("\n");

/** Build the single-select Windows folder picker script with the same failure and cancel behavior. */
const powershellFolders = (cwd: string) =>
	[
		"$ErrorActionPreference = 'Stop'",
		"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
		"Add-Type -AssemblyName System.Windows.Forms",
		"$d = New-Object System.Windows.Forms.FolderBrowserDialog",
		"$d.Description = 'Pick a folder for pi'",
		`$d.SelectedPath = '${forPowerShell(cwd)}'`,
		`if ($d.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit ${windowsCancelCode} }`,
		"Write-Output $d.SelectedPath",
	].join("\n");

/** Pick the right dialog command for this OS; null = unsupported. */
function pickerFor(kind: Kind, cwd: string): { cmd: string; args: string[] } | null {
	if (process.platform === "darwin")
		return { cmd: "osascript", args: ["-e", applescript(kind === "files" ? "file" : "folder", cwd)] };
	if (process.platform === "win32")
		return {
			cmd: "powershell",
			args: [
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				kind === "files" ? powershellFiles(cwd) : powershellFolders(cwd),
			],
		};
	return null;
}

/**
 * Format paths relative to the working directory when possible, absolute otherwise.
 * Quote whitespace and East Asian punctuation the same way as pi's built-in path completion.
 * Return unrepresentable paths separately so the caller can warn instead of inserting
 * references pi would change or misread.
 */
function toRefs(paths: string[], cwd: string) {
	// Explicit posix/win32 instead of the default: node:path binds to the real
	// platform, which would make the Windows branch untestable from macOS CI.
	const api = process.platform === "win32" ? win32 : posix;
	const refs: string[] = [];
	const skipped: string[] = [];
	for (const absolute of paths) {
		const rel = api.relative(cwd, absolute);
		const inside = rel && rel !== ".." && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel);
		const shown = inside ? rel : absolute;
		const needsQuotes = pathQuoteSeparator.test(shown);
		if (editorControlCharacters.test(absolute) || (needsQuotes && shown.includes('"')) || shown.startsWith('"')) {
			skipped.push(shown);
		} else {
			refs.push(needsQuotes ? `@"${shown}"` : `@${shown}`);
		}
	}
	return { refs, skipped };
}

/** Register the file and folder commands and platform-specific shortcuts for pi. */
export default function (pi: ExtensionAPI) {
	let dialogOpen = false;

	/** Open one dialog at a time in terminal mode and append valid references to the existing draft. */
	async function pick(ctx: ExtensionContext, kind: Kind) {
		if (!ctx.hasUI || dialogOpen) return;
		// RPC mode reports hasUI: true, but its getEditorText() always returns ""
		// (the client owns the editor). Appending is therefore impossible, and
		// setEditorText() would replace the user's draft with nothing but the refs;
		// the dialog would also open on the machine running pi, not at the client.
		// pi's docs say to guard terminal-only UI with ctx.mode === "tui".
		if (ctx.mode !== "tui") {
			ctx.ui.notify(
				"File picker needs pi's terminal UI — in RPC mode its editor can't be read, so picked paths would replace your draft",
				"error",
			);
			return;
		}
		const job = pickerFor(kind, ctx.cwd);
		if (!job) {
			ctx.ui.notify("File picker supports macOS and Windows only", "error");
			return;
		}
		let result;
		dialogOpen = true;
		try {
			result = await pi.exec(job.cmd, job.args);
		} finally {
			dialogOpen = false;
		}
		const windows = process.platform === "win32";
		if (result.code !== 0 || result.killed) {
			const stderr = result.stderr.trim();
			const cancelResult = windows
				? result.code === windowsCancelCode && stderr === ""
				: result.code === 1 && /\(-128\)$/.test(stderr);
			const cancelled = !result.killed && result.stdout === "" && cancelResult;
			if (!cancelled) {
				const detail = stderr.split(/\r?\n/)[0] || (result.killed ? `${job.cmd} was stopped` : `${job.cmd} exited with code ${result.code}`);
				ctx.ui.notify(`File picker failed: ${detail}`, "error");
			}
			return;
		}
		const picked = windows ? result.stdout.split(/\r?\n/) : result.stdout.replace(/\r?\n$/, "").split("\0");
		if (!windows && picked.pop() !== "") {
			ctx.ui.notify("File picker failed: incomplete path output from osascript", "error");
			return;
		}
		const paths = picked.filter(Boolean).map((path) => (!windows && path.length > 1 ? path.replace(/\/$/, "") : path));

		const { refs, skipped } = toRefs(paths, ctx.cwd);
		if (refs.length > 0) {
			const current = ctx.ui.getEditorText();
			const sep = current && !/\s$/.test(current) ? " " : "";
			ctx.ui.setEditorText(`${current}${sep}${refs.join(" ")}`);
			ctx.ui.notify(`Inserted ${refs.length} ${kind === "files" ? "file" : "folder"} reference(s)`, "info");
		}
		if (skipped.length > 0) {
			ctx.ui.notify(
				`Skipped ${skipped.length} path(s) that pi cannot represent as @ references: ${inspect(skipped[0])}`,
				"warning",
			);
		}
	}

	pi.registerCommand("pick", {
		description: "Pick file(s) in a native dialog and insert @path references",
		handler: async (_args, ctx) => pick(ctx, "files"),
	});

	pi.registerCommand("pickdir", {
		description: "Pick folder(s) in a native dialog and insert @path references",
		handler: async (_args, ctx) => pick(ctx, "folders"),
	});

	// Windows Terminal swallows ctrl+shift+d (duplicate tab); ctrl+shift+e is
	// free on both platforms. Resolved at registration so tests can stub the OS.
	const keys =
		process.platform === "win32"
			? ({ files: "ctrl+shift+e", folders: "ctrl+shift+r" } as const)
			: ({ files: "ctrl+shift+e", folders: "ctrl+shift+d" } as const);

	pi.registerShortcut(keys.files, {
		description: "Pick file(s) in a native dialog",
		handler: (ctx) => pick(ctx, "files"),
	});

	pi.registerShortcut(keys.folders, {
		description: "Pick folder(s) in a native dialog",
		handler: (ctx) => pick(ctx, "folders"),
	});
}
