#!/usr/bin/env python3
"""修复验收：一条命令跑完报告里各条问题对应的检查，逐条列出通过还是没通过。

用法（在 sheetpi 目录下；需要 dev server 已启动；不调用模型、不消耗额度、不出声）：
    .venv/bin/python3 audit-tools/probes/verify_fixes.py               # 全部
    .venv/bin/python3 audit-tools/probes/verify_fixes.py 1.1 1.2 2.4   # 只跑这些条目（按条目号前缀匹配）
    .venv/bin/python3 audit-tools/probes/verify_fixes.py --list        # 只列出有哪些检查，不运行

检查分五类：
  1. Node 侧纯逻辑检查：audit-tools/node/verify_fixes.ts（直接调用项目模块）；
  2. 项目自带的 Node 测试：scripts/test-convert.ts、scripts/test-regressions.ts，以及本轮修复新增的 scripts/test-regress-*.ts(x)；
  3. OOXML 架构校验：导出的图表文件是否合规（audit-tools/schema/validate_xlsx.py）；
  4. 浏览器探针：audit-tools/probes/ 下现成的探针，预期值写在下面的 PROBES 里；
  5. 界面走查截图：audit-tools/probes/shots.py 的溢出数字和深色主题截图的对比度。
标了“可暂缓”的检查没通过时只提示，不计入未通过的总数。
"""
import json, os, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent          # audit-tools
PROJ = ROOT.parent                                     # sheetpi
PY = str(PROJ / ".venv/bin/python3")
OUT = ROOT / ".work" / "out" / "verify"
DEFERRED = {"2.2", "2.20", "5.5", "5.7"}               # 本轮明确暂缓的条目（原因见报告的修复记录）；对应的检查不计入
# “修N”是修复过程中新发现、并已在同一轮修掉的问题（编号见 audit-tools/README.md）
MAY_DEFER = {"2.17", "3.17"}                           # 可以暂缓的条目：没通过只提示
ROWS = []                                              # (条目, 检查名, 状态, 说明)
CJK = re.compile(r"[\u4e00-\u9fff]")


def add(item, name, ok, detail=""):
    status = "通过" if ok else ("可暂缓" if item in MAY_DEFER and not ok else "未通过")
    ROWS.append((item, name, status, str(detail)[:330]))
    return ok


def run(cmd, env=None, timeout=420):
    e = dict(os.environ); e.update(env or {}); e.setdefault("PROBE_WS_TIMEOUT", "90")
    try:
        r = subprocess.run(cmd, cwd=PROJ, env=e, capture_output=True, text=True, timeout=timeout)
        return r.returncode, (r.stdout or "") + "\n" + (r.stderr or "")
    except subprocess.TimeoutExpired as x:
        out = x.stdout if isinstance(x.stdout, str) else (x.stdout or b"").decode("utf-8", "replace")
        return 124, f"超时（{timeout} 秒）\n{out[-1500:]}"


def tail(text, n=200):
    lines = [l for l in text.strip().splitlines() if l.strip()]
    return lines[-1][:n] if lines else ""


# ---------------------------------------------------------------- 1. Node 侧纯逻辑检查
def node_checks(selected):
    code, out = run(["pnpm", "tsx", "audit-tools/node/verify_fixes.ts"], timeout=180)
    line = next((l for l in out.splitlines() if l.startswith("VERIFY_JSON:")), None)
    if not line:
        add("?", "Node 侧检查脚本能运行", False, tail(out)); return
    for c in json.loads(line[len("VERIFY_JSON:"):]):
        if selected and not any(c["item"].startswith(s) for s in selected):
            continue
        add(c["item"], c["name"], c["ok"], c["detail"])


# ---------------------------------------------------------------- 2. 项目自带的 Node 测试
SUITES = [
    ("scripts/test-convert.ts", "回归", "xlsx 转换回环测试全过"),
    ("scripts/test-regressions.ts", "回归", "回归测试（test-regressions.ts）全过"),
    ("scripts/test-regress-markdown.tsx", "1.10", "Markdown 渲染的半截输入测试全过"),
    ("scripts/test-regress-assistant.ts", "1.7", "助手侧栏的纯逻辑测试（权限、确认词等）全过"),
    ("scripts/test-regress-files-summary.ts", "1.9", "文件读写与汇总的 Node 测试全过"),
]


def node_suites(selected):
    for f, item, name in SUITES:
        if selected and not any(item.startswith(s) or s in ("回归", "修6") for s in selected):
            continue
        if not (PROJ / f).exists():
            if item != "回归":
                add(item, name, False, f"没有找到 {f}（修复代理应当新增这个测试文件）")
            continue
        code, out = run(["pnpm", "tsx", f], timeout=240)
        add(item, name, code == 0, f"退出码 {code}；最后一行: {tail(out)}")
        if f == "scripts/test-regressions.ts":
            lines = out.splitlines()
            need = ("多目录导出：4 张目录/查找表各写 1 个超链接", "重新导入后 __tocs 有 2 张表", "重新导入后第一张目录表指向数据一", "重新导入后第二张目录表指向数据二")
            missing = [n for n in need if not any(l.startswith("ok:") and n in l for l in lines)]
            add("修6", "多张目录表 / 查找结果表导出后重新导入，仍各自指向原来的工作表", code == 0 and not missing,
                "全部通过" if not missing else "没有看到这些断言通过：" + "；".join(missing))


# ---------------------------------------------------------------- 3. OOXML 架构校验
def schema_checks(selected):
    if selected and not any(s.startswith("2.1") for s in selected):
        return
    if not (ROOT / ".work/schema/sml.libxml.xsd").exists():
        add("2.1", "导出的图表文件通过 OOXML 架构校验", False, "缺少架构文件，先运行 python3 audit-tools/schema/prepare_schemas.py"); return
    for gen in ("audit-tools/node/mk-office-fixtures.ts", "audit-tools/node/pkgcheck.ts"):
        run(["pnpm", "tsx", gen], timeout=120)
    files = [ROOT / ".work/office/in/T1_SheetPi新建图表.xlsx", ROOT / ".work/pkg/Typical.xlsx"]
    code, out = run([PY, "audit-tools/schema/validate_xlsx.py", *map(str, files)], timeout=180)
    summary = next((l for l in reversed(out.splitlines()) if l.startswith("汇总")), tail(out))
    add("2.1", "导出的图表文件通过 OOXML 架构校验", code == 0, summary)
    for l in out.splitlines():
        if l.strip().startswith("❌"):
            ROWS.append(("2.1", "不合规的部件", "未通过", l.strip()[:200]))


# ---------------------------------------------------------------- 4. 浏览器探针
def grid(r, row, col):
    try:
        return r["grid"][row][col]
    except Exception:
        return None


def all_hex_color(obj):
    s = json.dumps(obj, ensure_ascii=False)
    return all(re.fullmatch(r"#?[0-9A-Fa-f]{6,8}", x) for x in re.findall(r'"rgb":\s*"([^"]+)"', s))


def hex_style_ok(s):
    return bool(re.fullmatch(r"#?[0-9A-Fa-f]{6,8}", s or ""))


PROBES = [  # (条目, 检查名, 探针文件, 探针名, 判定函数)
    ("1.1", "导入真实 Excel 日期后显示与数值都不偏移", "probe_round1", "P1_date_in_univer",
     lambda r: r["display"]["A2"] == "2024-01-01 13:30" and abs(r["importRaw"]["A2"] - 45292.5625) < 1e-6, lambda r: f"显示 {r['display']}；序列号 {r['importRaw']}"),
    ("1.3", "关闭有未保存内容的活动标签时弹确认", "probe_round1", "P3a_close_active_new_doc_with_content",
     lambda r: r["confirms"] >= 1 and r["stillOpen"], lambda r: json.dumps(r, ensure_ascii=False)),
    ("1.3", "关闭有未保存修改的后台标签时弹确认", "probe_round1", "P3b_close_background_dirty_tab",
     lambda r: (not r["closedWithoutConfirm"]) and r["confirms"] >= 1, lambda r: json.dumps(r, ensure_ascii=False)),
    ("1.3", "启动后的第一个标签输入内容后关闭要确认", "probe_round2", "Q01_initial_blank_tab_close_no_confirm",
     lambda r: r["confirms"] >= 1, lambda r: json.dumps(r, ensure_ascii=False)),
    ("1.5", "大选区时公式栏显示左上角单元格，回车不会把它写满选区", "probe_round2", "Q03_formula_bar_shows_stale_cell",
     lambda r: r["whenOnA1H100"]["formulaBar"] == r["whenOnA1H100"]["topLeftCellActual"] and not r["afterEnter"]["all800CellsIdentical"], lambda r: json.dumps(r, ensure_ascii=False)),
    ("2.3", "⌘Enter 填充会平移相对引用", "probe_round1", "P5_cmdenter_fill_no_relative_shift",
     lambda r: r["B2"] == "=A2*10" and r["B3"] == "=A3*10", lambda r: json.dumps(r, ensure_ascii=False)),
    ("2.4", "AI 任务 formula-write 会平移相对引用", "probe_round1", "P6_formula_write_task",
     lambda r: r["C3"] == "=SUM(A3:B3)" and r["C3display"] == "30", lambda r: json.dumps(r, ensure_ascii=False)),
    ("1.4", "AI 新建图表后标记未保存，切换标签页不丢", "probe_round1", "P7a_chart_create_dirty_and_tab_switch",
     lambda r: bool(r["afterCreate"]["dirty"]) and r["afterSwitchBack"]["charts"] == 1, lambda r: json.dumps(r.get("afterCreate")) + " → " + json.dumps(r.get("afterSwitchBack"))),
    ("1.4", "工具栏新建图表后标记未保存，切换标签页不丢", "probe_round1", "P7b_chart_create_via_toolbar",
     lambda r: bool(r["afterCreate"]["dirty"]) and r["afterSwitchBack"]["charts"] == 1, lambda r: json.dumps(r.get("afterCreate")) + " → " + json.dumps(r.get("afterSwitchBack"))),
    ("1.4", "新建动画后标记未保存，切换标签页不丢", "probe_round1", "P7c_animate_create_tab_switch",
     lambda r: bool(r["afterCreate"]["dirty"]) and r["afterSwitchBack"]["anims"] == 1, lambda r: json.dumps(r.get("afterCreate")) + " → " + json.dumps(r.get("afterSwitchBack"))),
    ("2.7", "汇总表的值列里有文本时不出 #VALUE!", "probe_round1", "P9_summary_text_in_value_column",
     lambda r: grid(r, 1, 1) == "100.00" and grid(r, 2, 1) == "200.00", lambda r: json.dumps(r.get("grid"), ensure_ascii=False)),
    ("1.9", "按带日期格式的列汇总，结果正确", "probe_round2", "Q04b_summary_date_formatted_key",
     lambda r: grid(r, 1, 1) == "15.00" and grid(r, 2, 1) == "20.00", lambda r: json.dumps(r.get("grid"), ensure_ascii=False)),
    ("1.9", "对照：按数字列、按文本日期列汇总仍然正确", "probe_round2", "Q04a_summary_plain_numeric_key",
     lambda r: grid(r, 1, 1) == "15.00" and grid(r, 2, 1) == "20.00", lambda r: json.dumps(r.get("grid"), ensure_ascii=False)),
    ("1.9", "对照：按文本日期列汇总仍然正确", "probe_round2", "Q04c_summary_text_date_key",
     lambda r: grid(r, 1, 1) == "15.00" and grid(r, 2, 1) == "20.00", lambda r: json.dumps(r.get("grid"), ensure_ascii=False)),
    ("2.21", "标记重复值不把空行互相判成重复", "probe_round1", "P11_mark_duplicates_multicol",
     lambda r: r["row4_empty"] is None and r["row5_empty"] is None, lambda r: json.dumps(r, ensure_ascii=False)),
    ("2.11", "AI 传入颜色名时不产生非法的颜色值", "probe_round1", "P13_format_set_unvalidated_color",
     lambda r: (r.get("error") is not None) or (all_hex_color(r.get("styles")) and all(hex_style_ok((v.get("bg") or v.get("cl") or {}).get("rgb")) for v in (r.get("styles") or {}).values())), lambda r: json.dumps(r, ensure_ascii=False)),
    ("1.6", "页面沙箱：页面脚本读不到主应用的存储和单元格", "probe_round1", "P14_page_iframe_same_origin",
     lambda r: "allow-same-origin" not in r["sandboxAttr"] and "iconSize" not in str((r.get("pageScriptCouldReachParent") or {}).get("readParentLocalStorage")) and "本机数据" not in str((r.get("pageScriptCouldReachParent") or {}).get("readCellA1")), lambda r: "sandbox=" + str(r.get("sandboxAttr")) + "；页面脚本能读到主应用的内容: " + json.dumps(r.get("pageScriptCouldReachParent"), ensure_ascii=False)[:200] + "（空表示读不到）"),
    ("1.7", "旧工具名 delete_sheet 不能绕过确认删表", "probe_round1", "P15_permission_bypass_legacy_tool",
     lambda r: bool(r["task: delete-sheet（danger，应弹确认）"]["confirmShown"]) and len(r["旧工具名 delete_sheet（同样的破坏性操作）"]["sheetsAfter"]) == 3, lambda r: json.dumps({k: v for k, v in r.items() if k != "permissionMode"}, ensure_ascii=False)[:300]),
    ("1.7", "自主模式下删除类操作都要确认，旧工具名不再执行", "probe_round4", "S01_permission_model_matrix",
     lambda r: all(r[k]["结果"] == "confirm" for k in r if "标为" in k and any(x in k for x in ("delete", "dedup", "rows-cols", "save"))) and all(not r[k]["执行了"] for k in r if "旧工具名" in k), lambda r: json.dumps({k: (v["结果"], v["执行了"], v["文档被改动"]) if isinstance(v, dict) and "结果" in v else v for k, v in r.items() if k != "steps"}, ensure_ascii=False)[:330]),
    ("2.13", "带否定的请求不会被本地快速指令截走（P16）", "probe_round1", "P16_fast_rule_unanchored",
     lambda r: (not r["headerWasBeautifiedDespiteNegation"]) and r["modelWasCalled"] >= 1, lambda r: json.dumps(r, ensure_ascii=False)),
    ("2.13", "带否定的请求不会被本地快速指令截走（Q07）", "probe_round2", "Q07_fast_rule_unanchored",
     lambda r: not r["headerWasBeautifiedDespiteNegation"], lambda r: json.dumps({k: v for k, v in r.items() if k != "messages"}, ensure_ascii=False)),
    ("2.18", "切回未修改的标签页时保留滚动位置", "probe_round1", "P17_scroll_position_after_tab_switch",
     lambda r: abs(r["scrollAfter"]["vsy"] - r["scrollBefore"]["vsy"]) < 2000, lambda r: json.dumps(r, ensure_ascii=False)),
    ("2.6", "AI 的 SQL 任务不截断大表", "probe_round1", "P18_sql_task_silent_truncation",
     lambda r: r["result"]["rows"][0] == [6000, 6000], lambda r: json.dumps(r.get("result"), ensure_ascii=False)),
    ("3.15", "打开加密文件时给出中文提示", "probe_round1", "P24_encrypted_xlsx_error",
     lambda r: bool(CJK.search(r["errorShownToUser"] or "")) and "jszip" not in (r["errorShownToUser"] or ""), lambda r: r.get("errorShownToUser")),
    ("3.5", "AI 的公式验证不污染撤销栈", "probe_round1", "P37_formula_evaluate_undo_pollution",
     lambda r: r["afterFirstUndo"]["scratch"] == "", lambda r: json.dumps(r, ensure_ascii=False)),
    ("2.16", "应用内复制粘贴保留公式和格式（真实剪贴板）", "probe_round2", "Q16_real_clipboard_copy_paste",
     lambda r: r["pasted"]["A8formula"] == "=A7*10" and bool(r["pasted"]["A8bold"]) and r["pasted"]["A7"] == "1", lambda r: json.dumps(r.get("pasted"), ensure_ascii=False)),
    ("修2", "页面整页截图可用（不是只截第一张图），页面沙箱仍只有脚本权限", "probe_round1", "P38_page_capture_full_page",
     lambda r: r["sandbox"] == "allow-scripts" and r["imageSize"].get("w", 0) > 400 and not r["note"], lambda r: json.dumps(r, ensure_ascii=False)),
    ("修1", "只改变选区、滚动、切换工作表不会把文档标成“未保存”", "probe_round2", "Q17_selection_does_not_mark_dirty",
     lambda r: not any(r[k] for k in ("刚打开", "点选B2后", "点选A1后", "滚动后", "切换工作表再切回")) and r["改列宽后"], lambda r: json.dumps(r, ensure_ascii=False)),
    ("2.17", "文本转数值可以一步撤销", "probe_round2", "Q08_text2num_undo_granularity",
     lambda r: bool(r["undoneInOneStep"]), lambda r: json.dumps(r, ensure_ascii=False)),
    ("2.19", "分组范围随插入行调整", "probe_round2", "Q10_group_not_shifted_by_insert_rows",
     lambda r: r["groupAfterInsert"][0]["start"] == 3, lambda r: json.dumps(r.get("groupAfterInsert"), ensure_ascii=False)),
    ("2.15", "查找能匹配显示值（百分比、日期、千分位）", "probe_round2", "Q11_search_uses_raw_not_displayed_value",
     lambda r: all(s["found"] for s in r["searches"]), lambda r: "；".join(f"{s['q']}→{'找到' if s['found'] else '未找到'}" for s in r["searches"])),
    ("3.7", "页面按文档归属，不按文档名", "probe_round2", "Q13_pages_leak_across_same_named_workbook",
     lambda r: r["pagesSeenByNewSameNamedDoc"] == [], lambda r: json.dumps(r, ensure_ascii=False)),
    ("1.2", "排序不改坏 Q1 这类表名的引用（Q14）", "probe_round2", "Q14_sort_corrupts_unquoted_sheet_refs",
     lambda r: r["afterSort"]["B2"] == "=Q1!A2*10" and r["afterSort"]["B3"] == "=Q1!A3*10", lambda r: "排序后的公式 " + json.dumps({k: r["afterSort"][k] for k in ("B2", "B3")}, ensure_ascii=False) + "（这个探针的 A 列是文本，结果是 #VALUE! 属正常；数值是否正确见 V01）"),
    ("1.2", "对照：带引号的表名排序后仍然正确（Q15）", "probe_round2", "Q15_same_sort_with_quoted_sheet_refs",
     lambda r: "#REF!" not in json.dumps(r) and "#NAME?" not in json.dumps(r), lambda r: json.dumps(r, ensure_ascii=False)[:200]),
    ("1.2", "升序排序后公式随行正确平移（V01）", "probe_round7", "V01_sort_asc_rows_actually_move",
     lambda r: r["表名 Q1，整表升序后"]["C2显示"] == "100" and r["表名 Q1，整表升序后"]["C3显示"] == "200", lambda r: json.dumps(r["表名 Q1，整表升序后"], ensure_ascii=False)),
    ("2.5", "建图表：列名、列字母、1 基序号、0 基序号都能用", "probe_round6", "U02_ai_chart_params",
     lambda r: all(r[k]["ok"] for k in r if isinstance(r[k], dict) and "ok" in r[k] and "valueCols" in k), lambda r: "；".join(f"{k[:16]}→{'成功' if r[k]['ok'] else '失败'}" for k in r if isinstance(r[k], dict) and "ok" in r[k])),
    ("2.5", "不指定数值列时也能画出图，而不是空图", "probe_round7", "V02_chart_without_valueCols_blank",
     lambda r: r["不传 valueCols"]["系列蓝色像素数"] > 0, lambda r: f"不传 valueCols 时系列像素数 {r['不传 valueCols']['系列蓝色像素数']}"),
    ("2.6", "SQL 任务：6000 行的表统计出 6000 行", "probe_big_table_tasks", "T02_sql_query",
     lambda r: r["result"]["totalRows"] == 6000 and all(row[1] == 2000 for row in r["result"]["rows"]), lambda r: json.dumps(r.get("result"), ensure_ascii=False)),
    ("3.23", "设置格式接受整列写法 A:B", "probe_big_table_tasks", "T27_format_style_whole_columns",
     lambda r: isinstance(r.get("result"), dict) and bool(r["result"].get("ok")), lambda r: json.dumps(r.get("result"), ensure_ascii=False)),
    ("2.17", "删除重复行之后按一次 ⌘Z 就能完全恢复", "probe_real_model", "RM13_dedup_remove_undo_steps",
     lambda r: r.get("undosNeededToFullyRestore") == 1, lambda r: json.dumps(r.get("undoSteps"), ensure_ascii=False)),
    # ---- QA 复核发现的问题（修3–修8；见 probe_fix_qa.py 的说明）----
    ("修4", "会话恢复点：只跳过放不下的那个大标签，其余标签照常保存，提示里写明是哪一个", "probe_fix_qa", "Fix1_session_partial_save",
     lambda r: r["smallDirtyAllSaved"] and r["bigSkippedOnly"] and "BigDirty.xlsx" in (r.get("toast") or "") and "其余 4 个" in (r.get("toast") or ""),
     lambda r: "会话里的标签 " + json.dumps(r.get("sessionNames"), ensure_ascii=False) + f"；提示：{r.get('toast')}"),
    ("修5", "页面找回：改单元格并保存后，关闭标签再重开同一个文件，页面还在（标签 key 已变）", "probe_fix_qa", "Fix2_pages_survive_save_reopen",
     lambda r: r["sizeChanged"] and not r["sameKey"] and r["confirmsOnClose"] == 0 and r["pagesAfterReopen"] == ["保存前建的页面"] and r["identityRowsAfterSave"] == 1 and r["sheetNames1"] == r["savedNames"],
     lambda r: f"文件大小 {r.get('sizeBefore')}→{r.get('sizeAfter')}，关闭时确认 {r.get('confirmsOnClose')} 次，重开后页面 {json.dumps(r.get('pagesAfterReopen'), ensure_ascii=False)}，身份索引 {r.get('identityRowsBeforeSave')}→{r.get('identityRowsAfterSave')} 条，重开后 B2={r.get('valueAfterReopen')} B20={r.get('formulaAfterReopen')}"),
    ("修5", "页面找回：同名但内容不同的另一份文件不会认领页面", "probe_fix_qa", "Fix3_pages_same_name_no_mix",
     lambda r: r["pagesSeenByOtherFileWithSameName"] == [] and r["pagesSeenWhenReopeningFirstFile"] == ["A 的页面"], lambda r: json.dumps(r, ensure_ascii=False)),
    ("修5", "页面找回：读不到文件身份时，关闭带页面改动的标签要弹确认（不静默丢）", "probe_fix_qa", "Fix4_no_identity_close_confirms",
     lambda r: r["confirms"] >= 1 and r["stillOpen"] and r["pagesStillThere"] == ["找不回的页面"], lambda r: json.dumps(r, ensure_ascii=False)),
    ("修5", "对照：桌面端按路径打开的文档，标签 key 稳定，重开后页面还在", "probe_fix_qa", "Fix5_pages_reopen_path_doc",
     lambda r: r["sameKey"] and r["pagesAfterReopen"] == ["路径文档的页面"], lambda r: json.dumps(r, ensure_ascii=False)),
    ("修5", "页面找回：工具栏“另存为”之后，打开另存为出来的文件页面还在，原文件不再带这些页面", "probe_fix_qa", "Fix7_pages_survive_save_as",
     lambda r: r["renamed"] and not r["sameKey"] and r["confirmsOnClose"] == 0 and r["pagesOfSavedAsFile"] == ["另存为前建的页面"] and r["pagesOfOriginalFile"] == [] and r["identityRowsAfterSaveAs"] == r["identityRowsBeforeSaveAs"],
     lambda r: f"另存为的文件页面 {json.dumps(r.get('pagesOfSavedAsFile'), ensure_ascii=False)}；原文件页面 {json.dumps(r.get('pagesOfOriginalFile'), ensure_ascii=False)}；身份索引 {r.get('identityRowsBeforeSaveAs')}→{r.get('identityRowsAfterSaveAs')} 条"),
    ("修5", "页面找回：桌面端文件换了目录后重开，页面还在；别的文件看不到", "probe_fix_qa", "Fix8_pages_follow_moved_path_doc",
     lambda r: not r["sameKey"] and r["pagesOfMovedPath"] == ["换了目录的路径文档的页面"] and r["pagesOfOtherPath"] == [], lambda r: json.dumps(r, ensure_ascii=False)),
    ("修7", "连续建图不重叠：AI 建 3 张、工具栏建 3 张，两两不相交", "probe_fix_qa", "Fix6_chart_no_overlap",
     lambda r: len(r["aiCharts"]) == 3 and not r["aiOverlaps"] and len(r["uiCharts"]) == 3 and not r["uiOverlaps"],
     lambda r: f"AI 重叠：{r.get('aiOverlaps')}；工具栏重叠：{r.get('uiOverlaps')}"),
    ("修7", "对照：别的表上的图表不会被这张表的图表挤走", "probe_fix_qa", "Fix6_chart_no_overlap",
     lambda r: r["otherSheetAtBasePosition"], lambda r: json.dumps(r.get("chartOnOtherSheet"), ensure_ascii=False)),
    ("修8", "恢复点写入失败时给出提示，不再静默", "probe_fix_qa", "Fix2_pages_survive_save_reopen",
     lambda r: "恢复点保存失败" in (r.get("sessionSaveFailToast") or ""), lambda r: str(r.get("sessionSaveFailToast"))),
    ("修9", "只改了页面的标签：连续两次页面操作（建第二张、建完改名）后关闭不弹确认，页面都在", "probe_fix_qa", "Fix9_no_false_confirm_after_page_ops",
     lambda r: all(r[k]["confirms"] == 0 and r[k]["closed"] for k in ("onePageOp", "twoPageOps", "createThenRename")) and r["pagesAfterTwoOpsReopen"] == ["页面一", "页面二"] and r["pagesAfterRenameReopen"] == ["改过名"],
     lambda r: json.dumps({k: r.get(k) for k in ("onePageOp", "twoPageOps", "createThenRename", "pagesAfterTwoOpsReopen", "pagesAfterRenameReopen")}, ensure_ascii=False)),
    ("修9", "对照：先改单元格再建页面，关闭时要弹确认", "probe_fix_qa", "Fix9_no_false_confirm_after_page_ops",
     lambda r: r["cellEditPlusPage"]["confirms"] == 1 and not r["cellEditPlusPage"]["closed"], lambda r: json.dumps(r.get("cellEditPlusPage"), ensure_ascii=False)),
    ("修10", "只改了页面、快照被内存回收之后关闭，不弹确认，页面能找回", "probe_fix_qa", "Fix10_evicted_page_only_close",
     lambda r: r["evicted"] and r["confirms"] == 0 and not r["stillOpen"] and r["pagesAfterReopen"] == ["被释放前的页面"], lambda r: json.dumps(r, ensure_ascii=False)),
    ("修11", "只改了页面、刷新页面（会话恢复）之后关闭不弹确认（没被打开过的后台标签），页面能找回", "probe_fix_qa", "Fix11_no_false_confirm_after_refresh",
     lambda r: r["afterRefresh"]["backgroundNeverOpened"]["found"] and r["afterRefresh"]["backgroundNeverOpened"]["confirms"] == 0 and r["afterRefresh"]["backgroundNeverOpened"]["closed"] and r["afterRefresh"]["pagesOfFirst"] == ["刷新前的页面一"],
     lambda r: json.dumps({k: r["afterRefresh"].get(k) for k in ("backgroundNeverOpened", "pagesOfFirst")}, ensure_ascii=False) if "afterRefresh" in r else json.dumps(r, ensure_ascii=False)),
    ("修11", "只改了页面、刷新后先被内存回收再关闭，不弹确认，页面能找回", "probe_fix_qa", "Fix11_no_false_confirm_after_refresh",
     lambda r: r["afterRefresh"]["evicted"] and r["afterRefresh"]["evictedThenClosed"]["found"] and r["afterRefresh"]["evictedThenClosed"]["confirms"] == 0 and r["afterRefresh"]["evictedThenClosed"]["closed"] and r["afterRefresh"]["pagesOfSecond"] == ["刷新前的页面二"],
     lambda r: json.dumps({k: r["afterRefresh"].get(k) for k in ("evicted", "evictedThenClosed", "pagesOfSecond")}, ensure_ascii=False) if "afterRefresh" in r else json.dumps(r, ensure_ascii=False)),
    ("修11", "对照：只改了单元格的标签刷新后关闭仍然要弹确认", "probe_fix_qa", "Fix11_no_false_confirm_after_refresh",
     lambda r: "afterRefresh" in r and r["afterRefresh"]["cellsOnly"]["found"] and r["afterRefresh"]["cellsOnly"]["confirms"] == 1, lambda r: json.dumps((r.get("afterRefresh") or {}).get("cellsOnly"), ensure_ascii=False)),
]


def probe_checks(selected):
    by_file = {}
    for item, name, f, probe, okf, detailf in PROBES:
        if item in DEFERRED or (selected and not any(item.startswith(s) for s in selected)):
            continue
        by_file.setdefault((f, item == "2.6" and f == "probe_big_table_tasks"), []).append((item, name, probe, okf, detailf))
    for (f, single), checks in by_file.items():
        out_dir = OUT / f
        results = {}
        groups = [[c] for c in checks] if f == "probe_big_table_tasks" else [checks]      # 大表任务每个单独一次运行（页面一旦卡死会连累后面的）
        for group in groups:
            names = [c[2] for c in group]
            code, out = run([PY, f"audit-tools/probes/{f}.py", *names], env={"PROBE_OUT": str(out_dir)}, timeout=600)
            try:
                results.update(json.loads((out_dir / "results.json").read_text(encoding="utf-8")))
            except Exception as e:
                for item, name, probe, _, _ in group:
                    add(item, name, False, f"探针没有产出结果（退出码 {code}）：{tail(out)}")
                continue
            for item, name, probe, okf, detailf in group:
                r = results.get(probe)
                if not isinstance(r, dict) or "PROBE_ERROR" in r:
                    add(item, name, False, f"探针出错或无结果：{json.dumps(r, ensure_ascii=False)[:200]}"); continue
                try:
                    add(item, name, bool(okf(r)), detailf(r))
                except Exception as e:
                    add(item, name, False, f"判定时出错 {type(e).__name__}: {e}；原始结果 {json.dumps(r, ensure_ascii=False)[:200]}")


def stream_checks(selected):
    if selected and not any(s.startswith("1.10") for s in selected):
        return
    names = ["S12_table_one_row", "S13_orphan_pipe_line_one_chunk", "S1_table_40_rows", "S14_bullet_list_40"]
    code, out = run([PY, "audit-tools/probes/probe_stream_crash.py", *names], env={"PROBE_WS_TIMEOUT": "25"}, timeout=900)
    res = {}
    for n in names:
        try:
            res[n] = json.loads((ROOT / ".work/out/probe_stream_crash" / n / "result.json").read_text(encoding="utf-8"))
        except Exception:
            res[n] = {}
    crash_fixed = all(res[n].get("outcome") == "completed" for n in names[:3])
    add("1.10", "AI 回复里出现 Markdown 表格时页面不再崩溃（三个会触发崩溃的剧本）", crash_fixed, "；".join(f"{n.split('_')[0]}={res[n].get('outcome', '无结果')}" for n in names[:3]))
    add("1.10", "对照：项目列表、普通段落的流式回复仍然正常", res[names[3]].get("outcome") == "completed", f"{names[3].split('_')[0]}={res[names[3]].get('outcome', '无结果')}")


def screenshot_checks(selected):
    if selected and not any(s.startswith(("2.30", "2.31")) for s in selected):
        return
    code, out = run([PY, "audit-tools/probes/probe_screenshot.py"], timeout=180)
    try:
        r = json.loads((ROOT / ".work/out/probe_screenshot/result.json").read_text(encoding="utf-8"))
    except Exception:
        add("2.30", "AI 截图工具给出的图不是黑的", False, f"探针没有产出结果（退出码 {code}）：{tail(out)}"); return
    st = (r.get("imageStats") or {}).get("viewport") or {}
    add("2.30", "AI 截图工具给出的图不是黑的", st.get("blackRatioInGridArea", 1) < 0.5 and st.get("meanLuminance", 0) > 120, f"表格区域里近黑像素占比 {st.get('blackRatioInGridArea')}，平均亮度 {st.get('meanLuminance')}（修之前约 0.95 和 20）")
    add("2.31", "“截取图表”在有图表时能截到图表", r.get("shotChart", {}).get("actual") == "chart", json.dumps(r.get("shotChart"), ensure_ascii=False) + f"；页面上图表叠加层的画布数 {r.get('chartOverlayCanvasCount')}")


def visual_checks(selected):
    """视觉走查（2026-11-25 新增）：文字对比度。只跑浅色和深色两个主题、不截图，约 3 分钟；全部主题用 visual_audit.py 单独跑。"""
    if selected and not any(s.startswith("视觉") for s in selected):
        return
    code, out = run([PY, "audit-tools/probes/visual_audit.py", "--themes", "light", "dark", "--no-shots"], timeout=900)
    line = next((l for l in out.splitlines() if l.startswith("量了 ")), "")
    try:
        res = json.loads((ROOT / ".work/out/visual_audit/results.json").read_text(encoding="utf-8"))
        live = sum(1 for f in res["contrast"] if not f.get("disabled"))
    except Exception:
        live = None
    add("视觉", "浅色、深色主题下，正常状态的文字对比度都达到 4.5:1（大字 3:1）", code == 0 and live == 0, line or tail(out))


def formula_checks(selected):
    if selected and not any(s.startswith("2.32") for s in selected):
        return
    code, out = run([PY, "audit-tools/probes/probe_formulas.py", "F01_whole_column_formulas"], timeout=180)
    try:
        r = json.loads((OUT / "probe_formulas/results.json").read_text(encoding="utf-8")) if (OUT / "probe_formulas/results.json").exists() else json.loads((ROOT / ".work/out/probe_formulas/results.json").read_text(encoding="utf-8"))
        rows = r["F01_whole_column_formulas"]["results"]
    except Exception:
        add("2.32", "“公式验证”任务与写进单元格的结果一致（含整列引用）", False, f"探针没有产出结果（退出码 {code}）：{tail(out)}"); return
    bad = [x for x in rows if x["evaluated"] != x["written"]]
    add("2.32", "“公式验证”任务与写进单元格的结果一致（含整列引用）", not bad, "全部一致" if not bad else "不一致: " + "；".join(f"{x['f']} 验证任务={x['evaluated']} 单元格={x['written']}" for x in bad))


# ---------------------------------------------------------------- 5. 界面走查截图
def luminance(p):
    r, g, b = [v / 255 for v in p[:3]]
    f = lambda c: c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)


def contrast_in(image, box):
    """文字对背景的对比度。背景取区域里出现最多的亮度（中位数附近），文字取离背景最远的那 0.5% 像素。
    深底浅字、浅底深字都适用；区域里没有可见文字时（例如白底白字），离背景最远的只剩很淡的网格线，比值会很低。"""
    px = sorted(luminance(p) for p in image.crop(box).convert("RGB").getdata())
    n = len(px); w = max(1, n // 100)
    bg = sum(px[n // 2 - w:n // 2 + w]) / (2 * w)
    k = max(1, n // 200)
    far = px[:k] if abs(px[0] - bg) >= abs(px[-1] - bg) else px[-k:]
    fg = sum(far) / len(far)
    return (max(bg, fg) + 0.05) / (min(bg, fg) + 0.05)


def ui_checks(selected):
    want_dark = (not selected) or any(s.startswith("2.22") for s in selected)
    want_bar = (not selected) or any(s.startswith("2.23") for s in selected)
    if not (want_dark or want_bar):
        return
    code, out = run([PY, "audit-tools/probes/shots.py"], timeout=300)
    if want_bar:
        over = [l.strip() for l in out.splitlines() if "溢出" in l]
        nums = [int(x) for x in re.findall(r"溢出[^\d]{0,12}(\d+)", out)]
        add("2.23", "工具栏在 1280 和 960 宽度下都不溢出", code == 0 and bool(nums) and all(n == 0 for n in nums[:2]), "；".join(over)[:300] or tail(out))
    if want_dark:
        try:
            from PIL import Image
            dark = contrast_in(Image.open(ROOT / ".work/shots/25_dark_unselected.png"), (60, 140, 1000, 560))
            light = contrast_in(Image.open(ROOT / ".work/shots/01_main.png"), (60, 140, 1000, 560))
            add("2.22", "深色主题下表格文字与背景的对比度达到 4.5:1（浅色主题不受影响）", dark >= 4.5 and light >= 4.5, f"深色主题约 {dark:.1f}:1，浅色主题约 {light:.1f}:1（修之前深色约 2:1）")
        except Exception as e:
            add("2.22", "深色主题下表格文字与背景的对比度达到 4.5:1", False, f"没能分析截图：{type(e).__name__}: {e}")


def main():
    args = [a for a in sys.argv[1:]]
    if "--list" in args:
        print("条目   检查名")
        for item, name, *_ in PROBES:
            print(f"{item:5s}  {name}")
        for f, item, name in SUITES:
            print(f"{item:5s}  {name}（{f}）")
        print("1.1 / 1.2 / 2.9 / 2.10 / 2.11 / 3.4 / 3.13 / 修3：Node 侧纯逻辑检查，见 audit-tools/node/verify_fixes.ts")
        print("修6：在 scripts/test-regressions.ts 里检查")
        print("视觉：文字对比度，见 probes/visual_audit.py")
        return
    selected = [a for a in args if not a.startswith("--")]
    OUT.mkdir(parents=True, exist_ok=True)
    node_checks(selected); node_suites(selected); schema_checks(selected)
    probe_checks(selected); stream_checks(selected); screenshot_checks(selected); formula_checks(selected); visual_checks(selected); ui_checks(selected)
    if not selected:
        for d in sorted(DEFERRED):
            ROWS.append((d, "本轮暂缓", "暂缓", "原因见报告的修复记录"))
    def order(x):
        """条目号排序：数字条目按数值，“修N”（修复轮新发现）排在其后，其它标签（回归 等）最后。"""
        label = x[0]
        if label[0].isdigit():
            return [int(n) for n in label.split(".") if n.isdigit()]
        return [100 + int(label[1:])] if label.startswith("修") and label[1:].isdigit() else [999]
    print(f"\n{'条目':5s} {'状态':4s} 检查名 → 说明")
    for item, name, status, detail in sorted(ROWS, key=order):
        print(f"{item:5s} {status:4s} {name}" + (f" → {detail}" if status != "通过" or item in ("1.1", "2.22", "修3") else ""))
    passed = sum(1 for r in ROWS if r[2] == "通过"); failed = [r for r in ROWS if r[2] == "未通过"]; deferred = [r for r in ROWS if r[2] == "可暂缓"]
    print(f"\n合计：通过 {passed}，未通过 {len(failed)}，可暂缓 {len(deferred)}，明确暂缓 {sum(1 for r in ROWS if r[2] == '暂缓')}")
    if failed:
        print("未通过的条目：" + "、".join(sorted({r[0] for r in failed}, key=lambda x: [int(n) for n in x.split('.') if n.isdigit()])))
    (OUT / "last_run.json").write_text(json.dumps(ROWS, ensure_ascii=False, indent=1), encoding="utf-8")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
