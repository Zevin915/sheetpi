# SheetPi

[简体中文](README.md) | **English**

A simple spreadsheet with AI built in.

Website https://sheetpi.com · Web app https://app.sheetpi.com

![The SheetPi interface](https://sheetpi.com/assets/main-en.webp)

---

## Why I built this

I cannot live without a spreadsheet.

Note a payment. Compare two numbers. Make a list. Understand a pile of data. Every day.

The form is what I love: simple, direct, everything laid out in front of you. I just want opening one to feel light.

So making a spreadsheet should be simpler. No hunting for buttons. Type it, or say it.

Add one [DeepSeek key](https://platform.deepseek.com/api_keys) and the AI is all there, live voice included. Microsoft and Kingsoft are not going anywhere. SheetPi is for people like me: **I cannot live without a spreadsheet, but I do not want to serve one.**

### Office agents can already edit spreadsheets. Why another one?

Because **an agent edits the sheet for you; SheetPi's sheet understands you.**

| | An office agent | SheetPi |
|---|---|---|
| Where the AI is | **Outside** the sheet: you hand the file over, it works in the background, you get a result back | **Inside** the sheet: you say one sentence and it changes in place |
| The process | Invisible. What it did, it has to describe back to you | Right in front of you. It changed, and you watched it change |
| Undo | The result has already overwritten things | One undo and it is back — same as if you had done it yourself |
| The file | Has to be uploaded to its servers | Never leaves your computer |

Handing a sheet to an online agent means uploading it. And the sheets that most need help — payroll, customer lists, unpublished financials — **are exactly the ones that cannot be uploaded.**

---

## Three things define it

### 1. Simple

What you use stays front and centre. The rest gets out of the way.

- **One row of toolbar**: file, data, format — all icons you recognise at a glance. Finding Merge Cells should not mean three levels of menus.
- **The toolbar is yours to edit**: in Settings → Feature visibility you uncheck what you never use and the button is gone, not collapsed. The format bar goes as deep as Merge / Split and Fill colour.
- **54 toggles in all**: no SQL, no charts? Switch them off.
- **Minimal mode** keeps only the title bar and hands the screen to the grid.

### 2. Native AI

The AI is not a plugin bolted onto a sidebar; it is part of the sheet. It knows which sheet you are on and which cells you picked.

> "Only East region, completion below 60%" → sets a filter
> "Summarise sales by province" → writes the summary
> "Chart it as bars, in thousands" → builds the chart, axis title and unit included

**It knows where you are looking**

- The sidebar shows the live focus — sheet, range, rows and columns. Say "here" or "this bit" and it knows where you mean
- Type `@` to pick a sheet, workbook, chart or page. Type `#` to reference a range outright, like `#Sales!A3:F15`. Type `/` to run a skill

**Voice**

- **You can talk over it.** In live mode it does not mute while speaking; start talking and it stops mid-sentence and listens
- **It corrects its own mishearing.** Mishears a column name, fixes it against the header, and tells you what it thought it heard
- **If it cannot make it out, it says so** instead of waiting
- Ask which one it should pick, and just say "the second one"

**Also**

- **69 built-in tasks**: filter, sort, summarise, chart, format, write formulas, SQL queries, pivot tables
- **Batch range operations**: clear, copy (values/formulas/formats/column widths), move blocks/rows/columns, insert/delete cells, pattern autofill
- **Three permission levels**: read-only, ask-before-writing, autonomous. Deleting, clearing and saving always ask, whatever the level
- **Every step undoable**: the AI's changes share one undo stack with yours. ⌘Z is still ⌘Z
- **AI companion**: rest the cursor on data or a button for two seconds and a hint appears — free, because hovering never calls the model
- **Skills and prompts**: save a routine as a skill and call it with `/`; you can append your own instructions too
- **Web search and links**: it searches, reads the pages and writes the results in; paste a URL and it reads that too

### 3. One DeepSeek key, the whole toolkit

No wiring up five services. Add the key once. The whole toolkit is in the sheet:

| Capability | What it is inside SheetPi |
|---|---|
| **Chat and reasoning** | Understands what you said and breaks it into spreadsheet steps |
| **Live voice** | Turn on live conversation, speak naturally; cut in the moment it goes wrong |
| **Spoken replies** | Reads results back to you, and narrates long tasks step by step |
| **Web search** | Ask for current figures — it searches, reads the pages, then writes them in |
| **Read links** | Paste a URL, it reads the page and tidies up what it found |

The key is yours, encrypted and stored on your machine. Everything else works without it.

→ [Get a DeepSeek key](https://platform.deepseek.com/api_keys)

---

## Also worth knowing

| | |
|---|---|
| Files | Open, edit and save `.xlsx` / `.csv`, writing back to the original file rather than a copy |
| Compatibility | 528 Excel-compatible functions; styles, charts, images, comments, filters and data validation survive a round trip |
| Pivot tables | Select your data, drop fields (Filter / Column / Row / Value) and build a real pivot table on a new sheet — or ask the AI in one sentence. Saved files refresh and re-drag fields in Excel / WPS; pivot tables in imported files survive edits and saves; pull values with `=GETPIVOTDATA` |
| Big files | The desktop build opens a million rows in about 3.5 seconds in a native window, without freezing the UI |
| Themes | Six themes (light, dark, spring, summer, autumn, winter) — title bar, toolbar and formula bar all recolour |
| Languages | 简体中文 / English, switched in Settings and applied instantly: interface, engine menus, AI prompts and replies, and speech all follow |
| Assistant API | While the app runs, a loopback HTTP service on `127.0.0.1` lets external programs (scripts, agents) send messages to the built-in assistant and read replies and receipts with the token from the config file; write operations still go through the usual confirmation cards (see `docs/assistant-api.md`) |
| Local-first | No account, no upload, no ads, no subscription. When you use AI, only the selected range is read by default |
| Small conveniences | Session restore, unsaved-work warning, external-change conflict warning, selection sum, auto column width, text-to-number, ⌘D fill down, one-click sheet index… |

## Works with Excel and WPS

It is still an `.xlsx` file. No migration, and no asking colleagues to switch.

| Files from elsewhere | Files you hand back |
|---|---|
| xlsx / csv, header detected automatically | Save writes back to the original file, not a copy |
| 528 functions, written the way Excel writes them | Or save as a new xlsx, or export the current sheet to CSV |
| Styles, charts, images, comments, filters, data validation and frozen panes survive both ways | The desktop app supports Finder's Open With and dragging onto the icon |
| Files with pivot tables open and display; pivot tables survive edits and saves (Excel / WPS refresh them on open) | AI-built summary sheets and charts come out as ordinary cells and charts; AI-built pivot tables are real pivot tables |
| The legacy `.xls` format is not supported | In Excel or WPS, formulas and formatting behave as usual |

## Download

| Platform | Notes |
|---|---|
| **macOS (Apple silicon)** | Get `SheetPi-v0.1.7-macos-arm64.dmg` (23 MB) from the website, or from [Releases](https://github.com/Zevin915/sheetpi/releases/latest). The build is unsigned: on first launch, right-click → Open, or use System Settings → Privacy & Security → Open Anyway |
| **Web app** | https://app.sheetpi.com, nothing to install. Chrome or Edge recommended (they can write back to the original file); other browsers download a new file on save |

The Windows desktop app shipped with 0.1.7: `SheetPi_0.1.7_x64-setup.exe` (15.9 MB). The VC runtime ships inside, so a clean PC works the moment setup finishes.

## Known limits

Better stated up front than explained later:

- Pivot tables use the compact layout v1 (outline / tabular layouts later) and take 1-3 value fields; pivot charts, slicers and timelines are not supported yet; imported pivots that use grouping, calculated fields or value display modes cannot be recalculated in the app (they still refresh in Excel / WPS). For everyday summaries there is also the one-click summary.
- The legacy `.xls` format is not supported.
- No real-time collaboration, printing or macros yet.
- The build is unsigned and not notarised.

## Build it yourself

You need Node.js (20.19+ or 22.12+), pnpm and the Rust toolchain. The desktop build also needs Xcode Command Line Tools.

```bash
pnpm install
pnpm dev                              # dev server at http://localhost:5188
pnpm build                            # web build into dist/
pnpm tauri build --bundles app        # desktop .app
```

The repository does not include the large sample files used for load testing; skip the probes that need them.

## Tests

```bash
pnpm tsx scripts/test-voice.ts          # voice helpers
pnpm tsx scripts/test-regressions.ts    # spreadsheet and conversion regressions
pnpm tsx scripts/test-regress-assistant.ts
(cd src-tauri && cargo test)            # Rust side
```

`audit-tools/probes/` holds end-to-end probes that run in a real browser and a real desktop window.

## Stack

The spreadsheet engine is [Univer](https://github.com/dream-num/univer) (Apache-2.0). The front end is React + TypeScript + Vite, the desktop shell is [Tauri](https://tauri.app), and the native large-data window is Rust + DuckDB.

## Licence

[MIT](LICENSE)
