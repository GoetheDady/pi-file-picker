# pi-file-picker

[![npm](https://img.shields.io/npm/v/pi-file-picker.svg)](https://www.npmjs.com/package/pi-file-picker)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**English** | [简体中文](README.zh-CN.md)

![pi-file-picker dialog](https://raw.githubusercontent.com/GoetheDady/pi-file-picker/main/assets/demo.png)

A [pi](https://github.com/earendil-works/pi) extension that opens the **real system file/folder dialog** (macOS / Windows) and inserts what you pick into the editor as `@path` references.

Why: in a fullscreen terminal the only way in is typing `@` paths by hand, and dragging files out of Finder or Explorer is awkward. This extension opens the native dialog instead — click a file or folder and the references land in your prompt.

## Install

```bash
pi install npm:pi-file-picker
```

Or from GitHub:

```bash
pi install git:github.com/GoetheDady/pi-file-picker
```

Restart pi afterwards (or run `/reload`).

## Usage

| Action | What it does |
| --- | --- |
| `/pick` | Open the file dialog |
| `Ctrl+Shift+E` | Same |
| `/pickdir` | Open the folder dialog |
| `Ctrl+Shift+D` (macOS) / `Ctrl+Shift+R` (Windows) | Same |

Picked paths are appended to the current draft as `@` references — relative to the project when the file lives inside it (`@src/a.ts`, same as pi's own `@` completion), absolute otherwise (`@/tmp/other.txt`). Paths containing spaces or East Asian punctuation are quoted (`@"a b.txt"`, `@"计划，最终版.md"`). Your draft is left exactly as you typed it: a single space is added as a separator only when one isn't already there. Only one picker can be open at a time. Cancelling the dialog changes nothing.

### Why these keys

Both are checked against pi's own bindings and the terminal's:

- `Ctrl+Shift+O` was pi's tree-filter key, and `Ctrl+Shift+F` is transcript search — avoided.
- Windows Terminal owns a block of `Ctrl+Shift+<letter>` shortcuts by default, including `Ctrl+Shift+D` (duplicate tab), which is why folders use `Ctrl+Shift+R` on Windows.
- All shortcuts live in `keys` in `extensions/file-picker.ts` if you want different ones.

## Requirements

- macOS or Windows; on Linux `/pick` and `/pickdir` report that the platform is unsupported
- Node ≥ 22.19.0

## How it works

- **macOS**: `osascript -e 'choose file with multiple selections allowed'`, or `choose folder` for `/pickdir`. The folder dialog returns paths with a trailing `/`, which is stripped.
- **Windows**: PowerShell driving the WinForms `OpenFileDialog` (files) or `FolderBrowserDialog` (folders). The script switches stdout to UTF-8 so non-ASCII (e.g. Chinese) paths survive the pipe.
- Both dialogs open in the session's working directory, not in whatever directory was visited last.
- No extra runtime npm dependencies; `pi.exec` starts the dialog program directly.
- PowerShell sends one path per line. On macOS, AppleScript separates paths with a NUL character (which cannot occur in a file name), so an embedded newline cannot split one path into two. Trailing spaces in names are preserved.
- Cancelling is silent. Startup and dialog errors show a notification even when the process provides no error text.
- Paths pi cannot represent, such as names containing tabs or newlines, or names that need surrounding quotes and already contain double quotes, are skipped and reported. If none can be inserted, the draft is unchanged.

## Limitations

- No directory picking on Windows beyond one folder at a time — `FolderBrowserDialog` is single-select and the multi-select folder picker (`IFileDialog`) would need inline C# COM interop. macOS picks multiple folders.
- Linux is not supported yet.
- Not available in RPC mode. There `ctx.hasUI` is true but `getEditorText()` always returns `""` (the client owns the editor), so appending is impossible and `setEditorText()` would replace your draft with nothing but the references — and the dialog would open on the machine running pi, not at the client. `/pick` reports this instead of clobbering. JSON and print modes have no UI at all.

## Development

```bash
npm test
```

`test/file-picker.check.mjs` uses a simulated pi API to check both platforms' commands and shortcuts, path formatting, cancel and failure handling, and draft preservation. It does not open native dialogs. `tsc -p .` type-checks the extension against `@earendil-works/pi-coding-agent`. CI runs the same suite on Ubuntu, macOS, and Windows with Node 22 and 24.

## License

MIT
