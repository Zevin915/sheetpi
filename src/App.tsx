import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { initUniver, getAPI } from "./univer";
import { TB_BTN_DWELL_MS, TB_ANIM_MS, easeOutCubic, targetScroll, isOverflowing, reduceTbHover, type TbHoverState, type TbHoverEvent, type TbHoverAction } from "./toolbarHoverScroll";
import { IUndoRedoService } from "@univerjs/presets";
import { darkBlueTheme, defaultTheme } from "@univerjs/themes";
import {
  openFile, openRecent, writeFileRef, saveAsNew, openDroppedFilesAll, canWriteBack, openTauriPath,
  listRecents, addRecent, removeRecent, type RecentEntry, type FileRef,
  saveBackup, getBackup, clearBackup, saveSession, loadSession, isCsvRef, isTauri, type SessionDoc,
  cacheSnapshot, loadCachedSnapshot, dropCachedSnapshot, SESSION_MAX_DOCS, FILE_CHANGED_CODE,
  sheetToCsv, exportCsvFile, exportHtmlFile, autoSumTargets, sessionSnapshotTooLarge,
} from "./files";
import { loadSearchOptions, saveSearchOptions, type SearchOptions, type ReplacementPlan } from "./search";
import { installAssistantApi, type AgentApiBus } from "./assistantApi";
import { setCloseToTray } from "./native";
import { runAgentToolWith, type AgentToolCtx } from "./agent/toolRunner";
import { appConfirm, setConfirmHost, type AppConfirmRequest } from "./appConfirm";
import { setPromptHost, type AppPromptRequest } from "./appPrompt";
import { aiCreateChartWith, aiUpdateChartWith, collectChartsWith, computeExpandedChartRangeWith, insertChartWith, insertQueryResultWith, onBuildSummaryWith, onOpenSummaryWith, openChartModalWith, openDataQueryWith, openEditChartWith, placeChartAnchorWith, readChartFieldsWith, type ChartWizardCtx } from "./features/chartWizard";
import { onBuildPivotWith, onOpenPivotWith, pivotFieldNumFlags, EMPTY_PIVOT_CFG, type PivotCfg, type PivotSourceState, type PivotWizardCtx } from "./features/pivotWizard";
import { PIVOT_AUTO_REFRESH_DEBOUNCE_MS, PIVOT_AUTO_VALUE_MUTATION_RX, collectAutoRefreshTargets, type AutoRefreshTargetSet } from "./features/pivotAutoRefresh";
import { runTaskWith, type TaskRunnerCtx } from "./features/taskRunner";
import { captureSheetFilters, restoreSheetFilters } from "./features/sheetFilter";
import { applySnapshotReplacementWith, armReplaceUndoWith, collectSearchHitsWith, jumpToHitLightWith, jumpToHitWith, makeSearchSheetWith, nextHitIndexWith, readLiveCellWith, replaceAllHitsWith, replaceOneWith, runSearchWith, searchLinkJumpWith, snapshotCellOfWith, snapshotCellWriteWith, writeLiveReplacementWith, nextSearchWith, type SearchFeatureCtx } from "./features/searchFeature";
import { agentContextInfoWith, applyCanvasTextToneWith, applyFormulaTextWith, applyPainterWith, beautifyHeaderWith, buildTocWith, clearColorScaleWith, colorScaleWith, describeSelectionWith, extractDateColumnWith, markDuplicatesWith, refreshFmtWith, savePagesNowWith, sheetMgrWith, shiftGroupsForMutationWith, updateUiPrefsWith, type OpsCtx } from "./features/ops";
import { buildCmdCtx } from "./features/cmdCtx";
import { textToNumbers } from "./text2num";
import { numbersToTextWith } from "./numToText";
import { sortSelection } from "./sort";
import { scanMergeDiscards } from "./mergeDiscard";
import type { DateExtractResult } from "./features/ops";
import { shiftFormula } from "./formula";
import { normalizeFormulaWithIssues } from "./formulaNormalize";

import { ChartOverlay } from "./ChartOverlay";
import { AnimationOverlay } from "./AnimationOverlay";
import { type AnimSpec } from "./animations";
import { PageOverlay } from "./PageOverlay";
import { createPage, type PageDoc } from "./pages";
import { loadPagesForDoc, savePagesForDoc, loadPagesForIdentity, deletePagesByIdentity, rebindPagesForSavedFile } from "./pageStore";

import { SkillCenter } from "./SkillCenter";
import { loadSkills, saveSkills, type Skill } from "./skillStore";
import { ImageOverlay } from "./ImageOverlay";
import { buildChartModel } from "./charts";
import { chartSizePx, chartSheetBox } from "./chartGeometry";
import { IconDatabase, IconRobot, IconHandStop, IconSettings, IconArrowBarUp, IconChevronUp, IconChevronDown, IconSparkles, IconLayoutDashboard, IconMicrophone } from "@tabler/icons-react";
import { forceUniverRepaint, viewportScrollDebug, getViewportScroll, setViewportScroll } from "./repaint";
import { IRenderManagerService } from "@univerjs/engine-render";
import { CHART_PALETTES } from "./chartView";
import logoMark from "./assets/logo-mark.svg";
import type { ChartStyle, ChartValueFormat } from "./charts";
import { DataQueryModal, type InsertOptions } from "./DataQueryModal";
import { NativeDataModal } from "./NativeDataModal";
import { NativeSummaryModal } from "./NativeSummaryModal";
import { AgentSidebar, type AgentContextInfo } from "./AgentSidebar";
import { MetaPanel } from "./MetaPanel";
import { loadApiKey, saveApiKey, clearApiKey } from "./keystore";
import { loadAiPrefs, saveAiPrefs, prefsPrompt, DEFAULT_AI_PREFS, type AiPrefs } from "./aiPrefs";
import { DEEPSEEK_BASE_URL, type AiProviderConfig } from "./provider";
import { logEvent, logFeature, setLogEnabled, pruneLogs, getRecentLogs } from "./logger";
import { getMeta, invalidateMeta, resolveSheet, resolveColumn, sheetMetaByName, describeSheet } from "./meta";
import {
  registerCommand, executeCommand, resolveTarget, resolveColumnIndex, targetA1, targetCells, getAudit,
  type CommandCtx,
} from "./commands";
import { HELP_ENTRIES, helpById, helpForElement, helpButton, type HelpEntry } from "./help";
import { buildSummary, summaryFields, type Agg } from "./summary";
import { LIMITS } from "./limits";
import { CompanionLayer, probeTarget, companionLayout, type CompanionHost } from "./CompanionLayer";
import { cellAtPoint, type CompanionAction } from "./companion";
import { Icon } from "./ui/icons";
import { RowOutlineOverlay, ColOutlineOverlay } from "./ui/OutlineOverlays";
import { FooterSum } from "./ui/FooterSum";
import { DirectionBall } from "./ui/DirectionBall";
import {
  ICON_SIZES,
  type UiPrefs, DEFAULT_UI, loadUiPrefs,
} from "./uiPrefs";
import { blankName, parseA1Range, type ChartField, validateSheetName, requireColor, expandWholeRange, runUndoGrouped, dropImportedChartRaw, colLetter, blankSnapshot, snapshotHasContent, FONT_OPTIONS, SIZE_OPTIONS, NUMFMT_OPTIONS, type FeatureKey, ALL_ON, loadFeatures, type SearchHit, snapshotFingerprint, type Doc, isLargeDoc, docKeyFor, activeSelectionInfo, retightenProtectedSheets, sheetWriteBlocked, withDialogTimeout } from "./appHelpers";
import { Popover, HOVER_DELAYS, setHoverCloseDelay } from "./ui/Popover";
import { ChartModal, type ChartModalCtx } from "./modals/ChartModal";
import { SettingsModal, type SettingsModalCtx } from "./modals/SettingsModal";
import { SummaryModal, type SummaryModalCtx } from "./modals/SummaryModal";
import { PivotInfoModal } from "./modals/PivotInfoModal";
import { PivotModal, type PivotModalCtx } from "./modals/PivotModal";
import { PivotFieldPanel, type PivotFieldPanelData } from "./modals/PivotFieldPanel";
import { PivotLabelFilter } from "./modals/PivotLabelFilter";
import { SearchModal, type SearchModalCtx } from "./modals/SearchModal";
import { PagesPanel, type PagesPanelCtx } from "./modals/PagesPanel";
import { HelpCenter, type HelpCenterCtx } from "./modals/HelpCenter";
import { SizeDialog, type SizeDialogCtx } from "./modals/SizeDialog";
import { FormulaConfirmModal, type FormulaConfirmModalCtx } from "./modals/FormulaConfirmModal";
import { FieldMenu, type FieldMenuCtx } from "./popovers/FieldMenu";
import { SheetsManagerPopover, type SheetsManagerPopoverCtx } from "./popovers/SheetsManagerPopover";
import "./App.css";
import { useT, getLang, IS_MAC, t as tr, tf as trf } from "./i18n";
// Windows 自绘窗口三钮（0.2.1）：minimize/toggleMaximize/close；模块只在浏览器里被 import 不触发内部访问
import { getCurrentWindow } from "@tauri-apps/api/window";
import { decidePivotPreservation, patchPivotRaw, consumePivotSaveReport, type PreservationDecision } from "./pivot/preserve";
import { parsePivotsFromRaw, pivotListFromRaw, parseA1Span, type ParsedPivot } from "./pivot/parse";
import { clearPivotDefs, consumePivotSaveOutput, dropReplacedImportedTables, getPivotDefs, getPivotDefsForSnapshot, readPivotSourceGrid, readPivotSourceGridTyped, refreshPivot, registerPivotDef, applyPivotRespec, withPivotWriteLock, type ImportedOriginInfo } from "./pivot/pivotStore";
import { convertImportedPivot, importedSpecIssueTexts, resolvePageFieldSelection } from "./pivot/importedSpec";
import { parseCellRef, pivotFieldNames, pivotSharedItemText, type PivotDateOrder, type PivotGrid, type PivotSpec } from "./pivot/model";
import { pivotAxisLabels } from "./pivot/compute";

export default function App() {
  // i18n：组件里用 tr / trf（本文件有大量局部变量叫 t，不能直接用 t 这个名字）
  useT();                       // 订阅语言变化，切换语言时整个界面重渲染
  const containerRef = useRef<HTMLDivElement>(null);
  const initedRef = useRef(false);

  const firstNameRef = useRef(blankName());
  const firstName = firstNameRef.current;
  const firstDoc: Doc = { key: docKeyFor(null), name: firstName, ref: null, snapshot: blankSnapshot(), dirty: false };

  const docsRef = useRef<Doc[]>([firstDoc]);
  const activeKeyRef = useRef(firstDoc.key);
  const dirtyRef = useRef(false);
  const loadingRef = useRef(false); // 加载/切换文档期间的初始化 mutation 不算用户编辑
  const userEditRef = useRef(false); // 加载窗口内是否发生了真实用户输入
  const guardTimerRef = useRef<number | undefined>(undefined);
  /** 只改了“页面”的标签：页面已单独存进 IndexedDB（pageStore），关闭标签不需要再弹“未保存”确认 */
  const pagesOnlyDirtyRef = useRef<Set<string>>(new Set());
  /** 标记当前文档有未保存的修改。
   *  加载窗口内的真实用户输入靠 userEditRef 保住 dirty（见 markLoading），
   *  加载窗口外的调用（建图表/动画、改图表等）也必须置脏，否则切标签时会沿用旧快照而丢掉这些改动。 */
  const markUserEdited = () => {
    pagesOnlyDirtyRef.current.delete(activeKeyRef.current);
    userEditRef.current = true;
    editSeqRef.current++;
    dirtyRef.current = true;
    setDirty(true);
    setStatus("k:app.status.unsaved");
    const key = activeKeyRef.current;
    docsRef.current = docsRef.current.map((d) => (d.key === key ? { ...d, dirty: true } : d));
    setDocs(docsRef.current);
  };
  /** 页面改动：照样置脏（会话/备份会带上页面），但页面已经单独落盘，关闭标签时不必因此弹确认。
   *  如果文档本来就有别的未保存修改，仍按普通修改处理。
   *  “本来就有”指的是页面之外的修改：连续建第二张页面、或建完再改名时，文档只是因为上一次页面改动才带脏，
   *  这时仍然算“只改了页面”，否则关闭标签会多弹一次确认。 */
  const markPagesEdited = () => {
    const key = activeKeyRef.current;
    const wasDirty = dirtyRef.current || !!docsRef.current.find((d) => d.key === key)?.dirty;
    const hadOtherEdits = wasDirty && !pagesOnlyDirtyRef.current.has(key);
    markUserEdited();
    if (!hadOtherEdits) pagesOnlyDirtyRef.current.add(key);
  };
  /** 进入加载态：加载引发的 mutation 会不断续期，静默 600ms 后自动结束。
   *  reset=true 表示开始一次新加载；加载窗口内的真实键盘/粘贴输入不能被清 dirty。 */
  const markLoading = (reset = false) => {
    if (reset) userEditRef.current = false;
    loadingRef.current = true;
    window.clearTimeout(guardTimerRef.current);
    guardTimerRef.current = window.setTimeout(() => {
      loadingRef.current = false;
      const key = activeKeyRef.current;
      const hadUserEdit = userEditRef.current || dirtyRef.current;
      if (hadUserEdit) {
        dirtyRef.current = true;
        setDirty(true);
        setStatus("k:app.status.unsaved");
        docsRef.current = docsRef.current.map((d) => (d.key === key ? { ...d, dirty: true } : d));
        setDocs(docsRef.current);
        return;
      }
      // 加载态的 mutation 不算修改：把激活标签恢复为“未修改”
      dirtyRef.current = false;
      setDirty(false);
      setStatus("k:app.status.ready");
      docsRef.current = docsRef.current.map((d) => (d.key === key ? { ...d, dirty: false } : d));
      setDocs(docsRef.current);
    }, 600);
  };
  const nameRef = useRef(firstName);
  const autoSaveRef = useRef(true);
  const saveLocksRef = useRef<Set<string>>(new Set());
  /** 编辑序号：保存在途时用户/AI 又改了内容（序号前进），写完后不能把文档标成已保存 */
  const editSeqRef = useRef(0);
  const doSaveRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});
  /** 写回时发现文件被外部改过、用户还没决定是否覆盖的文档：暂停它的自动保存，避免每 15 秒静默重试失败 */
  const saveBlockedRef = useRef<Set<string>>(new Set());
  /** 自动保存失败已提示过一次的文档：避免每 15 秒重复弹同一条失败提示；保存成功或关闭标签时清除 */
  const autoSaveFailWarnedRef = useRef<Set<string>>(new Set());
  const sessionWarnedRef = useRef(false);
  const sessionSizeWarnedRef = useRef(false);
  /** 恢复点写入失败（配额、内容无法序列化等）只提示一次 */
  const sessionSaveFailWarnedRef = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!loadingRef.current) return;
      if (e.key === "Backspace" || e.key === "Delete" || e.key === "Enter" ||
          (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey)) markUserEdited();
    };
    const onPaste = () => { if (loadingRef.current) markUserEdited(); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("paste", onPaste, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("paste", onPaste, true);
    };
  }, []);

  const [docs, setDocs] = useState<Doc[]>([firstDoc]);
  const [chartVersion, setChartVersion] = useState(0);
  const [showChart, setShowChart] = useState(false);
  const [chartKind, setChartKind] = useState<"bar" | "line" | "pie" | "doughnut" | "area" | "combo" | "heatmap" | "bubble">("bar");
  const [chartGrouping, setChartGrouping] = useState<"clustered" | "stacked" | "percentStacked" | "standard">("clustered");
  const [chartHorizontal, setChartHorizontal] = useState(false);
  const [chartTitle, setChartTitle] = useState("");
  const [chartSubtitle, setChartSubtitle] = useState("");
  const [chartSeriesLabels, setChartSeriesLabels] = useState<string[]>([]);
  const [editingChartId, setEditingChartId] = useState<string | null>(null);
  const [chartPalette, setChartPalette] = useState<keyof typeof CHART_PALETTES>("office");
  const [chartLegend, setChartLegend] = useState<"top" | "bottom" | "right" | "leftTop" | "rightTop" | "none">("right");
  const [chartDataLabels, setChartDataLabels] = useState(false);
  const [chartDataLabelPos, setChartDataLabelPos] = useState<"center" | "top">("top");
  const [chartLabelDecimals, setChartLabelDecimals] = useState(2);
  const [chartLabelFormat, setChartLabelFormat] = useState<ChartValueFormat>("raw");
  const [chartBarDataLabels, setChartBarDataLabels] = useState(false);
  const [chartBarLabelPos, setChartBarLabelPos] = useState<"center" | "top">("top");
  const [chartBarLabelDecimals, setChartBarLabelDecimals] = useState(2);
  const [chartBarLabelFormat, setChartBarLabelFormat] = useState<ChartValueFormat>("raw");
  const [chartLineDataLabels, setChartLineDataLabels] = useState(false);
  const [chartLineLabelPos, setChartLineLabelPos] = useState<"center" | "top">("top");
  const [chartLineLabelDecimals, setChartLineLabelDecimals] = useState(2);
  const [chartLineLabelFormat, setChartLineLabelFormat] = useState<ChartValueFormat>("raw");
  const [chartAxisFormat, setChartAxisFormat] = useState<ChartValueFormat>("raw");
  const [chartAxisDecimals, setChartAxisDecimals] = useState(2);
  const [chartAxis2Format, setChartAxis2Format] = useState<ChartValueFormat>("raw");
  const [chartAxis2Decimals, setChartAxis2Decimals] = useState(2);
  const [chartShowAxisX, setChartShowAxisX] = useState(true);
  const [chartShowAxisY, setChartShowAxisY] = useState(true);
  const [chartShowAxisY2, setChartShowAxisY2] = useState(true);
  const [chartShowAxisTitles, setChartShowAxisTitles] = useState(true);
  const [chartLinkFormat, setChartLinkFormat] = useState(true);
  const [chartShowAxisXTitle, setChartShowAxisXTitle] = useState(true);
  const [chartShowAxisYTitle, setChartShowAxisYTitle] = useState(true);
  const [chartShowAxisY2Title, setChartShowAxisY2Title] = useState(true);
  const [chartLegendBorder, setChartLegendBorder] = useState(false);
  const [chartComboSwap, setChartComboSwap] = useState(false);
  const [chartTab, setChartTab] = useState<"data" | "labels" | "axes" | "legend">("data");
  const [chartAxisX, setChartAxisX] = useState("");
  const [chartAxisY, setChartAxisY] = useState("");
  const [chartAxisY2, setChartAxisY2] = useState("");
  const [chartRangeText, setChartRangeText] = useState("");
  const [chartRangeObj, setChartRangeObj] = useState<{ row: number; col: number; rows: number; cols: number } | null>(null);
  const [chartFields, setChartFields] = useState<ChartField[]>([]);
  const [chartCategoryCol, setChartCategoryCol] = useState<number | null>(null);
  const [chartValueCols, setChartValueCols] = useState<number[]>([]);
  const [chartAggregate, setChartAggregate] = useState(true);
  const [chartSeparateSheet, setChartSeparateSheet] = useState(false);
  const [chartSourceSheetName, setChartSourceSheetName] = useState("");
  const [activeKey, setActiveKey] = useState(firstDoc.key);
  // 状态栏文字：存**键**（形如 "k:app.status.ready"）而不是存翻译结果——
  // 存结果的话切换语言后状态栏还是旧语言（2026-12-04 双语实测抓到）。
  const [status, setStatus] = useState("k:app.status.ready");
  const [dirty, setDirty] = useState(false);
  /* 标签多到溢出时，把当前激活的标签滚进标签栏可视区（切换/新建标签后都会触发） */
  useEffect(() => {
    const bar = document.querySelector(".doc-tabs") as HTMLElement | null;
    const tab = bar?.querySelector(".doc-tab.active") as HTMLElement | null;
    if (!bar || !tab) return;
    const br = bar.getBoundingClientRect(), tr = tab.getBoundingClientRect();
    if (tr.right > br.right) bar.scrollLeft += tr.right - br.right + 8;
    else if (tr.left < br.left) bar.scrollLeft -= br.left - tr.left + 8;
  }, [activeKey, docs.length]);
  /* 页签溢出标记（0.2.1 工作簿列表按钮）：doc-tabs 放不下全部页签时按钮显示小圆点角标。
     条宽变化（窗口缩放/侧栏开合）走 ResizeObserver；页签增删改名走 docs 依赖 */
  const [docTabsOverflow, setDocTabsOverflow] = useState(false);
  useEffect(() => {
    const bar = document.querySelector(".doc-tabs") as HTMLElement | null;
    if (!bar) return;
    const check = () => setDocTabsOverflow(bar.scrollWidth > bar.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(bar);
    window.addEventListener("resize", check);
    return () => { ro.disconnect(); window.removeEventListener("resize", check); };
  }, [docs]);
  const [autoSave, setAutoSave] = useState(() => {
    try { const v = localStorage.getItem("sheetpi.autosave"); return v === null ? canWriteBack : v === "1"; }
    catch { return canWriteBack; }
  });
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  type PopKind = "recents" | "color" | "bg" | "freeze" | "clear" | "dataTools" | "valign" | "numfmt" | "align" | "group" | "sheets" | "dateTools" | "docList";
  const [pop, setPop] = useState<{ kind: PopKind; anchor: HTMLElement } | null>(null);
  const openPop = (kind: PopKind, anchor: HTMLElement) => setPop({ kind, anchor });
  const closePop = () => { setPop(null); setSheetSel([]); };
  // 工具栏溢出（2026-12-23）：折叠模式下从左侧起能放下多少个条目 + 容器尺寸抖动 tick
  const titlebarRef = useRef<HTMLDivElement>(null);
  const actionbarRef = useRef<HTMLDivElement>(null);

  const sheetMgr = () => sheetMgrWith(opsCtx);
  const painterRef = useRef<any>(null);
  const suspendFmtRef = useRef(false);
  const groupsRef = useRef<Record<string, { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean; sheetId?: string; level?: number }[]>>({});
  const [groupVersion, setGroupVersion] = useState(0);
  const [sheetSel, setSheetSel] = useState<string[]>([]);
  const [sheetTick, setSheetTick] = useState(0);
  // 目录 / 查找结果表按“表自己的 sheetId”记录，每个文档可以有多张，互不覆盖
  type TocLink = { sheetId: string; rows: Record<number, string> };
  type SearchLinkRow = { docKey: string; docName: string; sheetId: string; row: number; col: number };
  const tocRef = useRef<Record<string, Record<string, TocLink>>>({});
  const searchLinkRef = useRef<Record<string, Record<string, { sheetId: string; rows: Record<number, SearchLinkRow> }>>>({});
  const searchRestoreRef = useRef<Record<string, { groups: Record<string, boolean>; sheets: Record<string, number> }>>({});
  const chartsRef = useRef<Record<string, any[]>>({});
  const animationsRef = useRef<Record<string, AnimSpec[]>>({});
  const [animVersion, setAnimVersion] = useState(0);
  const pagesRef = useRef<Record<string, PageDoc[]>>({});
  const [pagesVersion, setPagesVersion] = useState(0);
  const [showPages, setShowPages] = useState(false);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const prevMinimalRef = useRef<boolean | null>(null);
  const chartRawRef = useRef<Record<string, any[]>>({});
  const imagesRef = useRef<Record<string, any[]>>({});
  const chartSheetsRef = useRef<Record<string, any[]>>({});
  const [showSearch, setShowSearch] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchScope, setSearchScope] = useState<"sheet" | "book" | "all">("book");
  const [searchFormula, setSearchFormula] = useState(false);
  const [searchReplace, setSearchReplace] = useState("");
  const [searchOpts, setSearchOpts] = useState<SearchOptions>(() => loadSearchOptions());
  /** 「全部替换」跨文档时的撤销联动入口：Univer 的撤销只覆盖活动工作簿，其余文档的快照改动
   *  要在下一次撤销（univer.command.undo）时由这里联动恢复（见 armReplaceUndo）。
   *  restore 返回实际恢复的文档份数。 */
  const replaceUndoRef = useRef<{ restore: () => Promise<number> } | null>(null);
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);
  const [searchPos, setSearchPos] = useState(-1);
  const [searchActive, setSearchActive] = useState(false);
  const [sumInfo, setSumInfo] = useState<{ sum: number; count: number } | null>(null);
  /* 撤销/重做按钮状态（跟随引擎 UndoRedoService 的状态流，见下方订阅） */
  const [undoRedoCount, setUndoRedoCount] = useState({ undos: 0, redos: 0 });
  /* 行高 / 列宽对话框（target: 作用于选中的行还是列；value 单位像素；range: 交给 resize 任务的区间文本） */
  const [sizeDlg, setSizeDlg] = useState<null | { target: "row" | "col"; value: number; range: string }>(null);
  const editBufferRef = useRef("");
  const [painterOn, setPainterOn] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showVoice, setShowVoice] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<"idle" | "working" | "asking" | "speaking">("idle");

  useEffect(() => {
    document.body.classList.toggle("voice-open", showVoice);
    return () => { document.body.classList.remove("voice-open"); };
  }, [showVoice]);
  const [skills, setSkills] = useState<Skill[]>(() => loadSkills());
  const [showHelp, setShowHelp] = useState(false);
  const [showAgent, setShowAgent] = useState(false);
  const [showMeta, setShowMeta] = useState(false);

  /* 助手本地 API（桌面端）：127.0.0.1 的回环 HTTP 服务在 Rust 侧（src-tauri/src/assistant_api.rs），
   * 请求经事件转到这里，由桥驱动面板发消息/读快照。apiBus 由 AgentSidebar 挂载期间填（见其 props）。
   * 浏览器 dev 页没有这个服务，installAssistantApi 内部 no-op。 */
  const agentApiBusRef = useRef<AgentApiBus>({ send: null, answerAsk: null, snapshot: null });
  useEffect(() => {
    return installAssistantApi({
      getBus: () => agentApiBusRef.current,
      ensureAgentPanel: () => { setShowVoice(false); setShowAgent(true); },
      getActiveDoc: () => {
        try {
          const wb = (getAPI() as any).getActiveWorkbook?.();
          const id = String(wb?.getId?.() ?? "");
          if (!id) return null;
          const doc = docsRef.current.find((d) => d.key === activeKeyRef.current);
          return { id, name: String(doc?.name ?? wb?.getName?.() ?? "") };
        } catch { return null; }
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const agentUndoRef = useRef<(() => void) | null>(null);
  const [agentKey, setAgentKey] = useState("");
  const [aiPrefs, setAiPrefs] = useState<AiPrefs>(() => loadAiPrefs());
  const updateAiPrefs = useCallback((patch: Partial<AiPrefs>) => {
    setAiPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveAiPrefs(next);
      return next;
    });
  }, []);
  // AI 伴随：浮条点了建议后替用户投递到侧栏的动作（按 seq 去重）
  const [companionAction, setCompanionAction] = useState<CompanionAction | null>(null);
  const companionCtlRef = useRef<CompanionHost["ctl"]>({});
  const companionHostRef = useRef<CompanionHost | null>(null);
  const [opening, setOpening] = useState<{ title: string } | null>(null);
  const [helpEntryId, setHelpEntryId] = useState("intro");
  const [helpQuery, setHelpQuery] = useState("");
  const [helpMode, setHelpMode] = useState(false);
  const [helpHover, setHelpHover] = useState<HelpEntry | null>(null);
  const [helpRing, setHelpRing] = useState<null | { left: number; top: number; width: number; height: number }>(null);
  const [helpFloatPos, setHelpFloatPos] = useState<null | { left: number; top: number }>(null);
  const helpTargetRef = useRef<HTMLElement | null>(null);
  const helpFloatRef = useRef<HTMLElement | null>(null);
  const lastUsedRef = useRef<Record<string, number>>({});
  const sparseRef = useRef<Record<string, {
    path: string; sheet: string; rows: number; cols: number; loading: boolean;
    loaded?: { row: number; col: number; rows: number; cols: number };
    original?: (string | null)[][];
    journal: Map<string, string | null>;
    headers?: (string | null)[];
    wheelRow?: number; wheelCol?: number; wheelMoved?: boolean;
  }>>({});
  const [pivotNotice, setPivotNotice] = useState<{ name: string; count: number; sheets: string[]; extras?: string[] } | null>(null);
  const [pivotInfo, setPivotInfo] = useState<{ name: string; pivots: ParsedPivot[] } | null>(null);
  const [largeFileNotice, setLargeFileNotice] = useState<{ name: string; cells: number; rows: number; cols: number; sparse?: boolean } | null>(null);
  const [dataQuery, setDataQuery] = useState<null | {
    headers: any[]; totalRows: number; getChunk: (start: number, count: number) => Promise<any[][]>;
    sourceSheetName: string;
    sheets: { id: string; name: string; active?: boolean }[];
    getSheetPreview: (id: string, name: string) => Promise<{ rows: any[][]; totalRows: number; totalCols: number }>;
    onInsert: (columns: string[], rows: any[][], opts: InsertOptions) => Promise<string | void>;
  }>(null);
  const [nativePath, setNativePath] = useState<string | null>(null);
  const [nativeSummary, setNativeSummary] = useState<null | { headers: (string | null)[]; path: string; sheet: string; sourceName: string }>(null);
  const [settingsTab, setSettingsTab] = useState<"features" | "appearance" | "general" | "ai" | "shortcuts">("features");
  const [features, setFeatures] = useState<Record<string, boolean>>(loadFeatures);
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef<number | undefined>(undefined);
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>(loadUiPrefs);
  const helpFiltered = useMemo(() => {
    const q = helpQuery.trim().toLowerCase();
    if (!q) return HELP_ENTRIES;
    return HELP_ENTRIES.filter((e) =>
      [e.title, e.summary, e.detail, e.category, ...(e.keywords ?? [])].join(" ").toLowerCase().includes(q)
    );
  }, [helpQuery]);
  const helpSelected = helpById(helpEntryId);

  const updateUiPrefs = (patch: Partial<UiPrefs>) => updateUiPrefsWith(opsCtx, patch);
  const [dragOver, setDragOver] = useState(false);
  const [backupOffer, setBackupOffer] = useState<{ name: string; ts: number } | null>(null);
  // 关窗/关标签的三选确认（保存 / 不保存 / 取消）。Windows WebView2 的 window.confirm 不弹窗
  // 直接返回 true，未保存内容会被静默丢掉（Windows 测试 F15），所以用应用内弹窗 + Promise。
  const [closeGate, setCloseGate] = useState<null | { names: string[]; resolve: (choice: "save" | "discard" | "cancel") => void }>(null);
  const askCloseGate = (names: string[]) => new Promise<"save" | "discard" | "cancel">((resolve) => setCloseGate({ names, resolve }));
  // 通用确认弹窗宿主（appConfirm，Windows 测试 ⑨）：window.confirm 被 Tauri dialog 插件
  // 垫成 async 函数，同步调用点拿到 Promise 恒真值等于自动点确定。所有确认改走这里。
  // 弹窗同一时刻只显示一个，并发的请求排队（先来先答），避免先挂起的 Promise 永远等不到 resolve。
  const confirmQueueRef = useRef<AppConfirmRequest[]>([]);
  const [confirmGate, setConfirmGate] = useState<AppConfirmRequest | null>(null);
  useEffect(() => {
    setConfirmHost((req) => {
      confirmQueueRef.current.push(req);
      setConfirmGate(confirmQueueRef.current[0] ?? null);
    });
    return () => setConfirmHost(null);
  }, []);
  const settleConfirm = (ok: boolean) => {
    const cur = confirmQueueRef.current.shift();
    if (!cur) return;
    setConfirmGate(confirmQueueRef.current[0] ?? null);
    cur.resolve(ok);
  };
  // 应用内输入弹窗宿主（appPrompt，Windows 第二批 ③）：WebView2 不支持 window.prompt
  // （调用直接返回 null 且无界面），需要用户输入的流程（ops 改名、页面改名）改走这里。
  // 队列语义与确认弹窗一致：同一时刻只显示一个，并发的请求排队（先来先答）。
  const promptQueueRef = useRef<AppPromptRequest[]>([]);
  const [promptGate, setPromptGate] = useState<AppPromptRequest | null>(null);
  const promptInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    setPromptHost((req) => {
      promptQueueRef.current.push(req);
      setPromptGate(promptQueueRef.current[0] ?? null);
    });
    return () => setPromptHost(null);
  }, []);
  const settlePrompt = (value: string | null) => {
    const cur = promptQueueRef.current.shift();
    if (!cur) return;
    setPromptGate(promptQueueRef.current[0] ?? null);
    cur.resolve(value);
  };
  const [showSummary, setShowSummary] = useState(false);
  const [summarySourceData, setSummarySourceData] = useState<any[][]>([]);
  const [addr, setAddr] = useState("A1");
  const [formulaText, setFormulaText] = useState("");
  const [formulaConfirm, setFormulaConfirm] = useState<null | {
    original: string; corrected: string; warnings: string[];
    apply: (value: string, writeValues: boolean) => void;
  }>(null);
  const [formulaWriteValues, setFormulaWriteValues] = useState(false);
  const [formulaFocus, setFormulaFocus] = useState(false);
  const [formulaExpanded, setFormulaExpanded] = useState(false);
  const [fmt, setFmt] = useState({
    bold: false, italic: false, underline: false,
    fontFamily: "Arial", fontSize: 11,
    color: "#1a1d21", bg: "#ffffff",
    hAlign: "general", vAlign: "bottom", wrap: false,
  });
  const [summaryFieldsState, setSummaryFieldsState] = useState<string[] | null>(null);
  const [summaryHeaderLooksData, setSummaryHeaderLooksData] = useState(false);
  const [summaryFieldTypes, setSummaryFieldTypes] = useState<boolean[]>([]);
  const [fieldMenu, setFieldMenu] = useState<{ anchor: HTMLElement; index: number } | null>(null);
  const [typeOverrides, setTypeOverrides] = useState<Record<number, boolean>>({});
  const [sumCfg, setSumCfg] = useState<{
    rowFields: number[]; colFields: number[];
    values: { field: number; agg: Agg }[];
    unit: "yuan" | "wan" | "yi"; decimals: number; split: boolean;
  }>({ rowFields: [0], colFields: [], values: [], unit: "yuan", decimals: 2, split: false });

  /* 透视表创建弹窗（PB-4）：状态与上下文，照 summary 一组 */
  const [showPivot, setShowPivot] = useState(false);
  const [pivotCfg, setPivotCfg] = useState<PivotCfg>(EMPTY_PIVOT_CFG);
  const [pivotFieldsState, setPivotFieldsState] = useState<string[] | null>(null);
  const [pivotFieldTypes, setPivotFieldTypes] = useState<boolean[]>([]);
  const [pivotSource, setPivotSource] = useState<PivotSourceState | null>(null);
  /* 透视 v2 PV2-3：字段面板（会话表改档，草稿 + 应用）与选中工具条。
   * panel 携带打开那一刻的快照（def / 源网格 / 字段表），面板内部持草稿。 */
  const [pivotPanel, setPivotPanel] = useState<PivotFieldPanelData | null>(null);
  const [pivotBar, setPivotBar] = useState<{
    name: string;
    origin: "created" | "imported";
    convertible: boolean;
    /** PV2-5：选中的是页字段值格时，带上该字段的下拉元数据（当前选中 + 选项清单） */
    page?: { field: string; sel: string | string[] | null; options: string[] };
    /**
     * ④ 画布原生排序/筛选（2026-12-18）：选中的是行/列标签格时，带上目标字段。
     * zone="row" 靠 def.layout.body 的层级映射（任何深度都认）；zone="col" 只在单列字段时给
     * （多列字段的表头是「A / B」连写格，v1 不猜字段）。
     */
    label?: { zone: "row" | "col"; field: string };
  } | null>(null);
  /** ④2 值清单筛选弹层（工具条「筛选」点开；OK 走 onPivotBarLabelFilter 写回 spec.fieldFilters；点名固定在打开那一刻） */
  const [pivotLabelFilter, setPivotLabelFilter] = useState<{ pivot: string; field: string; options: string[]; selected: string[] | null; anchor: HTMLElement } | null>(null);
  /** ② 动态刷新的防抖定时器（提前声明：手动刷新入口要先取消它，见 onPivotNoticeRefresh） */
  const pivotAutoTimerRef = useRef<number | null>(null);

  const summaryColEstimate = useMemo(() => {
    if (!showSummary || !summarySourceData.length || !sumCfg.colFields.length) return 0;
    const body = summarySourceData.slice(1);
    const fields = sumCfg.colFields;
    const seen = new Set<string>();
    const val = (cell: any) => cell && typeof cell === "object" ? (cell.v ?? cell.text ?? "") : cell;
    for (const row of body) {
      seen.add(fields.map((f) => String(val(row[f]) ?? "")).join("\u0001"));
      if (seen.size > 50) break;
    }
    return seen.size;
  }, [showSummary, summarySourceData, sumCfg.colFields]);

  const has = (k: FeatureKey) => features[k] !== false;
  const toggleFeature = (k: FeatureKey) => {
    const next = { ...features, [k]: !features[k] };
    setFeatures(next);
    try { localStorage.setItem("sheetpi.features", JSON.stringify(next)); }
    catch { /* 配额/隐私模式失败不影响当前界面状态 */ }
  };
  const updateAutoSave = (next: boolean) => {
    setAutoSave(next);
    try { localStorage.setItem("sheetpi.autosave", next ? "1" : "0"); } catch { /* ignore */ }
  };
  const resetFeatures = () => {
    setFeatures({ ...ALL_ON });
    localStorage.removeItem("sheetpi.features");
  };
  const resetAllSettings = () => {
    resetFeatures();
    setUiPrefs({ ...DEFAULT_UI });
    try { localStorage.removeItem("sheetpi.ui"); localStorage.removeItem("sheetpi.autosave"); } catch { /* ignore */ }
    updateAutoSave(canWriteBack);
    setAiPrefs({ ...DEFAULT_AI_PREFS });
    saveAiPrefs({ ...DEFAULT_AI_PREFS });
  };

  const extractDateColumn = (format: "year" | "ym", pos: "right" | "end"): DateExtractResult => extractDateColumnWith(opsCtx, format, pos);

  const buildToc = async (): Promise<{ sheet: string; count: number } | null> => buildTocWith(opsCtx);

  const tocJump = () => {
    try {
      const api = getAPI() as any;
      const wb = api.getActiveWorkbook();
      const sheet = wb?.getActiveSheet?.();
      if (!sheet || !String(sheet.getSheetName?.() ?? "").startsWith(tr("app.sheet.toc"))) return;
      const toc = tocRef.current[activeKeyRef.current]?.[String(sheet.getSheetId?.() ?? "")];
      if (!toc) return;
      const sel = sheet.getSelection?.();
      const range = sel?.getActiveRange?.();
      if (!range) return;
      const row = range.getRow();
      const col = range.getColumn();
      if (col !== 2) return;
      const targetId = toc.rows[row];
      if (!targetId) return;
      const target = wb.getSheetBySheetId?.(targetId);
      if (target) { wb.setActiveSheet(target); showToast(trf("app.toast.jumped", { name: target.getSheetName() })); }
    } catch { /* ignore */ }
  };

  const collectSearchHits = async (): Promise<SearchHit[]> => collectSearchHitsWith(searchCtx);

  const jumpToHit = async (hit: SearchHit) => jumpToHitWith(searchCtx, hit);

  const runSearch = async (all: boolean) => runSearchWith(searchCtx, all);

  const nextSearch = async () => nextSearchWith(searchCtx);

  const prevSearch = async () => {
    if (!searchResults.length) { await runSearch(false); return; }
    const next = (searchPos - 1 + searchResults.length) % searchResults.length;
    setSearchPos(next);
    void jumpToHit(searchResults[next]);
  };

  /* ---------- 查找替换 ---------- */

  const readLiveCell = (sheetId: string, row: number, col: number): any => readLiveCellWith(searchCtx, sheetId, row, col);

  const snapshotCellOf = (snap: any, sheetId: string, row: number, col: number): any => snapshotCellOfWith(searchCtx, snap, sheetId, row, col);

  const snapshotCellWrite = (snap: any, sheetId: string, row: number, col: number, cell: any) => snapshotCellWriteWith(searchCtx, snap, sheetId, row, col, cell);

  const applySnapshotReplacement = (snap: any, hit: SearchHit, next: ReplacementPlan) => applySnapshotReplacementWith(searchCtx, snap, hit, next);

  const writeLiveReplacement = (sheetId: string, row: number, col: number, next: ReplacementPlan): boolean => writeLiveReplacementWith(searchCtx, sheetId, row, col, next);

  const nextHitIndex = (fresh: SearchHit[], replaced: SearchHit): number => nextHitIndexWith(searchCtx, fresh, replaced);

  const jumpToHitLight = async (hit: SearchHit) => jumpToHitLightWith(searchCtx, hit);

  const replaceOne = async () => replaceOneWith(searchCtx);

  const armReplaceUndo = (restore: () => Promise<number>, armKey: string): boolean => armReplaceUndoWith(searchCtx, restore, armKey);

  const replaceAllHits = async () => replaceAllHitsWith(searchCtx);

  const cancelSearch = () => {
    setSearchActive(false);
    setSearchResults([]);
    setSearchPos(-1);
    // 恢复本次查找跳转临时展开的隐藏工作表/折叠分组
    const key = activeKeyRef.current;
    const restore = searchRestoreRef.current[key];
    if (!restore) return;
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const list = groupsRef.current[key] ?? [];
      let changed = false;
      for (const g of list) {
        if (!restore.groups[g.id] || g.collapsed) continue;
        g.collapsed = true;
        const gs = g.sheetId ? wb?.getSheetBySheetId?.(g.sheetId) : wb?.getActiveSheet?.();
        try {
          if (g.kind === "row") gs?.hideRows?.(g.start, g.count);
          else gs?.hideColumns?.(g.start, g.count);
        } catch { /* ignore */ }
        changed = true;
      }
      if (changed) {
        groupsRef.current[key] = [...list];
        setGroupVersion((v) => v + 1);
      }
      for (const [sid, hidden] of Object.entries(restore.sheets)) {
        void wb?.executeCommand?.("sheet.mutation.set-worksheet-hidden", { unitId: wb.getId(), subUnitId: sid, hidden });
      }
    } catch { /* ignore */ }
    delete searchRestoreRef.current[key];
  };

  const makeSearchSheet = async () => makeSearchSheetWith(searchCtx);

  useEffect(() => {
    if (!searchActive) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") cancelSearch(); };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [searchActive]);

  /* 模态统一 Esc 关闭（Popover 已有自己的 Esc）；透视字段面板是非模态浮层，也接一档（蓝本 §5.2） */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showSettings) { e.preventDefault(); setShowSettings(false); }
      else if (showSummary) { e.preventDefault(); setShowSummary(false); }
      else if (showPivot) { e.preventDefault(); setShowPivot(false); }
      else if (pivotPanel) { e.preventDefault(); setPivotPanel(null); }
      else if (showSearch) { e.preventDefault(); setShowSearch(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showSettings, showSummary, showPivot, pivotPanel, showSearch]);

  /* 查找选项持久化（sheetpi.search.opts.v1，刷新后保持）；选项变了旧结果不再可靠，清空 */
  useEffect(() => {
    saveSearchOptions(searchOpts);
    setSearchResults([]);
    setSearchPos(-1);
  }, [searchOpts]);

  const searchLinkJump = () => searchLinkJumpWith(searchCtx);

  // 启动时恢复加密保存的 API Key（只在这台设备；失败静默）
  useEffect(() => {
    let alive = true;
    loadApiKey().then((k) => { if (alive && k) setAgentKey(k); }).catch(() => { /* ignore */ });
    return () => { alive = false; };
  }, []);

  // 记住此设备：加密保存（debounce）；取消勾选或清空输入立即清除已存密文。
  // 首次挂载只记录不动作：启动恢复（上面的 loadApiKey）还没返回，输入框这时是空的，抢先清会把正要恢复的 Key 误删。
  const agentKeyEffectRanRef = useRef(false);
  useEffect(() => {
    if (!agentKeyEffectRanRef.current) { agentKeyEffectRanRef.current = true; return; }
    if (!aiPrefs.rememberKey) { void clearApiKey().catch(() => {}); return; }
    const text = agentKey.trim();
    if (!text) { void clearApiKey().catch(() => {}); return; }
    const t = window.setTimeout(() => {
      void saveApiKey(text).then((ok) => { if (!ok) showToast(tr("app.toast.keySaveFailed")); });
    }, 500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentKey, aiPrefs.rememberKey]);



  // 使用日志：启动/关闭 + 开关同步
  useEffect(() => {
    setLogEnabled(uiPrefs.logEnabled);
    void pruneLogs();
    logEvent({ type: "app.start", actor: "system", action: tr("app.log.start"), detail: `${isTauri ? "tauri" : "web"} ${navigator.language}` });
    const onUnload = () => logEvent({ type: "app.close", actor: "system", action: tr("app.tip.close") });
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { setLogEnabled(uiPrefs.logEnabled); }, [uiPrefs.logEnabled]);

  useEffect(() => {
    document.body.classList.toggle("agent-open", showAgent);
    document.body.classList.toggle("meta-open", showMeta);
    // 修复 2026-12-23：--agent-w 同步到 body——portal 到 body 的导航元素取不到 .app 根上的内联变量。
    // F1：只在侧栏打开时挂载，关闭时清掉，不在 body 上留无主残值
    if (showAgent) document.body.style.setProperty("--agent-w", `${aiPrefs.agentWidthPx}px`);
    else document.body.style.removeProperty("--agent-w");
    return () => {
      document.body.classList.remove("agent-open");
      document.body.classList.remove("meta-open");
      document.body.style.removeProperty("--agent-w");
    };
  }, [showAgent, showMeta, aiPrefs.agentWidthPx]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 2500);
  }, []);

  /** Y5（验收 2026-12-17）：保存收尾 toast 组装——丢弃原因并进保存那条（showToast 单槽，
   *  分两条弹会被同批次的「已下载 / 已保存」顶掉，前一条从未渲染）。base 为空时只弹原因。 */
  const composeSaveToast = (base: string, notes: string[]): string =>
    notes.length ? (base ? `${base}；${notes.join("；")}` : notes.join("；")) : base;

  const forgetAgentKey = useCallback(() => {
    void clearApiKey();
    setAgentKey("");
    showToast(tr("app.toast.keyCleared"));
  }, [showToast]);

  const syncDocs = (next: Doc[]) => {
    docsRef.current = next;
    setDocs(next);
  };

  const patchDoc = (key: string, patch: Partial<Doc>) => {
    syncDocs(docsRef.current.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  };

  const snapshotSheetCount = (snap: any) =>
    Array.isArray(snap?.sheets) ? snap.sheets.length : Object.keys(snap?.sheets ?? {}).length;

  /** 当前选中区域（多选时取第一个） */
  const activeRange = useCallback((): any => {
    try {
      const api = getAPI() as any;
      const wb = api.getActiveWorkbook?.();
      const sheet = wb?.getActiveSheet?.();
      const sel = sheet?.getSelection?.();
      const list = sel?.getActiveRangeList?.();
      const ranges = list?.getRanges?.() ?? [];
      return ranges[0] ?? sel?.getActiveRange?.() ?? null;
    } catch {
      return null; // Univer 尚未初始化
    }
  }, []);

  const agentContextInfo = useCallback((): AgentContextInfo => agentContextInfoWith(opsCtx), [activeRange, activeKey, activePageId, pagesVersion, aiPrefs.companion.tellAi]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "a") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (document.querySelector(".modal-mask")) return;
      try {
        const r = activeRange();
        const ir = r?.getRange?.();
        if (!ir || (ir.endRow - ir.startRow + 1) * (ir.endColumn - ir.startColumn + 1) !== 1) return;
        const sheet = (getAPI() as any).getActiveWorkbook?.()?.getActiveSheet?.();
        const data = sheet?.getDataRange?.();
        const dr = data?.getRange?.();
        if (!dr) return;
        const rows = dr.endRow - dr.startRow + 1;
        const cols = dr.endColumn - dr.startColumn + 1;
        if (rows * cols <= 1) return;
        e.preventDefault();
        e.stopPropagation();
        sheet.setActiveRange(data);
        showToast(trf("app.toast.dataRangeExpanded", { rows: rows, cols: cols }));
      } catch { /* ignore */ }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [activeRange]);

  const refreshFmt = useCallback(() => refreshFmtWith(opsCtx), [activeRange, formulaFocus]);

  /** 对选中区域应用样式；无选区时提示。fn 允许返回 Promise（async 操作里会 await
   *  应用内确认弹窗，如合并丢弃确认）：Promise 的异常走 catch 提示，不吞错。 */
  const withRange = (fn: (r: any) => void | Promise<void>) => {
    const r = activeRange();
    if (!r) { showToast(tr("app.err.selectCellFirst")); return; }
    try {
      const p = fn(r);
      if (p && typeof (p as Promise<void>).catch === "function") {
        (p as Promise<void>).catch((e: any) => showToast(tr("app.err.opFailed") + (e?.message ?? e)));
      }
    } catch (e: any) { showToast(tr("app.err.opFailed") + (e?.message ?? e)); }
  };


  const applyBold = () => withRange((r) => r.setFontWeight(fmt.bold ? "normal" : "bold"));
  const applyItalic = () => withRange((r) => r.setFontStyle(fmt.italic ? "normal" : "italic"));
  const applyUnderline = () => withRange((r) => r.setFontLine(fmt.underline ? "none" : "underline"));
  const applyFont = (ff: string) => withRange((r) => r.setFontFamily(ff));
  const applySize = (fs: number) => withRange((r) => r.setFontSize(fs));
  const applyColor = (c: string) => withRange((r) => r.setFontColor(c || null));
  const applyBg = (c: string) => withRange((r) => r.setBackgroundColor(c || null));
  const applyHAlign = (a: "left" | "center" | "right") => withRange((r) => r.setHorizontalAlignment(a));
  const applyVAlign = (a: string) => withRange((r) => r.setVerticalAlignment(a));
  const applyWrap = () => withRange((r) => r.setWrap(!fmt.wrap));
  /** 合并 / 拆分 切换（async：合并会丢非左上角内容时要先过应用内确认弹窗，⑨） */
  const toggleMerge = () => withRange(async (r) => {
    const api = getAPI() as any;
    suspendFmtRef.current = true;
    window.setTimeout(() => { suspendFmtRef.current = false; }, 800);
    const sheet = api.getActiveWorkbook().getActiveSheet();
    const ir = r.getRange();
    const sheetId = sheet.getSheetId();
    const wbId = api.getActiveWorkbook().getId();
    const merged = sheet.getCellMergeData?.(ir.startRow, ir.startColumn);
    if (merged) {
      api.executeCommand("sheet.command.remove-worksheet-merge", {
        unitId: wbId, subUnitId: sheetId, ranges: [ir],
      });
      showToast(tr("app.toast.unmerged"));
    } else {
      // QA 03：丢弃计数抽成共用扫描（src/mergeDiscard.ts），与 AI 合并回执、侧栏确认卡同一口径
      let lost = 0;
      try {
        lost = scanMergeDiscards(sheet, ir.startRow, ir.startColumn, ir.endRow - ir.startRow + 1, ir.endColumn - ir.startColumn + 1).length;
      } catch { /* ignore */ }
      if (lost > 0 && !(await appConfirm(trf("app.confirm.mergeDrops", { n: lost }), { danger: true }))) return;
      r.merge({ isForceMerge: true });
      showToast(lost > 0 ? trf("app.toast.mergedDropped", { n: lost }) : tr("app.toast.merged"));
    }
  });

  /** 边框：有边框 → 清除；无边框 → 加全边框 */
  const hasBorder = (r: any) => {
    try {
      const st = r.getCellStyle?.();
      const bd = st?.border ?? {};
      return Object.keys(bd).length > 0;
    } catch { return false; }
  };
  const toggleBorder = () => withRange((r) => {
    const api = getAPI() as any;
    if (hasBorder(r)) {
      api.executeCommand("sheet.command.set-border-basic", {
        unitId: api.getActiveWorkbook().getId(),
        subUnitId: api.getActiveWorkbook().getActiveSheet().getSheetId(),
        ranges: [r.getRange()],
        value: { type: "none", style: "none", color: "#000000" },
      });
      showToast(tr("app.toast.borderCleared"));
    } else {
      r.setBorder(api.Enum.BorderType.ALL, api.Enum.BorderStyleTypes.THIN, "#333333");
      showToast(tr("app.toast.borderAdded"));
    }
  });

  /** 冻结：首行/首列/到当前行/取消 */
  const freeze = (kind: "row" | "col" | "here" | "colHere" | "bothHere" | "none") => {
    closePop();
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
    if (!sheet) return;
    try {
      if (kind === "row") { sheet.setFrozenRows?.(1); showToast(tr("app.toast.frozeFirstRow")); }
      else if (kind === "col") { sheet.setFrozenColumns?.(1); showToast(tr("app.toast.frozeFirstCol")); }
      else if (kind === "here") {
        const ir = activeRange()?.getRange?.();
        const row = ir?.startRow ?? 0;
        sheet.setFrozenRows?.(row);
        showToast(row > 0 ? trf("app.toast.frozeRows", { n: row }) : tr("app.toast.freezeNoopRow"));
      } else if (kind === "colHere") {
        const ir = activeRange()?.getRange?.();
        const col = ir?.startColumn ?? 0;
        sheet.setFrozenColumns?.(col);
        showToast(col > 0 ? trf("app.toast.frozeCols", { n: col }) : tr("app.toast.freezeNoopCol"));
      } else if (kind === "bothHere") {
        const ir = activeRange()?.getRange?.();
        const row = ir?.startRow ?? 0;
        const col = ir?.startColumn ?? 0;
        sheet.setFrozenRows?.(row);
        sheet.setFrozenColumns?.(col);
        showToast(trf("app.toast.frozeRowsCols", { rows: row, cols: col }));
      } else {
        sheet.setFrozenRows?.(0);
        sheet.setFrozenColumns?.(0);
        showToast(tr("app.toast.unfroze"));
      }
    } catch (e: any) { showToast(tr("app.err.freezeFailed") + (e?.message ?? e)); }
  };

  const headerPrevRef = useRef<null | {
    docKey: string; sheetId: string;
    startRow: number; startCol: number; endCol: number;
    bg: string | null; color: string | null; bold: boolean; frozenRows: number;
  }>(null);

  const beautifyHeader = () => beautifyHeaderWith(opsCtx);

  /** 清除：内容 / 格式 / 全部 */
  const clearSelection = async (kind: "content" | "format" | "all") => {
    closePop();
    const api = getAPI() as any;
    const cmd = kind === "content"
      ? "sheet.command.clear-selection-content"
      : kind === "format"
        ? "sheet.command.clear-selection-format"
        : "sheet.command.clear-selection-all";
    try {
      await api.executeCommand(cmd);
      editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
      showToast(kind === "content" ? tr("app.toast.contentCleared") : kind === "format" ? tr("app.toast.formatCleared") : tr("app.toast.allCleared"));
    } catch (e: any) { showToast(tr("app.err.clearFailed") + (e?.message ?? e)); }
  };

  /** 选区数值矩阵（返回每列数值数组 + 每格数值） */
  const selectionNumeric = () => {
    const r = activeRange();
    if (!r) return null;
    const vals = r.getValues?.() ?? [];
    const nums = vals.map((row: any[]) => row.map((c) => {
      const v = c && typeof c === "object" ? c.v : c;
      return typeof v === "number" ? v : (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)) ? Number(v) : null);
    }));
    return { r, nums };
  };

  /** 色阶涂过的单元格：docKey → "sheetId|row:col" → 当时实际写入的底色；清除时只清这些，保留手工底色 */
  const colorScaleMarkRef = useRef<Map<string, Map<string, string>>>(new Map());
  const colorScale = (dir: "highRed" | "highGreen") => colorScaleWith(opsCtx, dir);

  const clearColorScale = () => clearColorScaleWith(opsCtx);

  const markDuplicates = (): { duplicates: number } | null => markDuplicatesWith(opsCtx);

  const describeSelection = (): { sheetName: string; columns: number; range: string } | null => describeSelectionWith(opsCtx);

  /** 格式刷 */
  const copyFormat = () => {
    const r = activeRange();
    if (!r) return showToast(tr("app.err.selectSourceCell"));
    try {
      painterRef.current = r.getCellStyle?.() ?? null;
      setPainterOn(true);
      showToast(tr("app.toast.painterOn"));
    } catch { showToast(tr("app.err.readFormatFailed")); }
  };
  const applyPainter = () => applyPainterWith(opsCtx);

  /** 数据分组：分组定义持久保存，可反复折叠/展开（折叠期间该组行/列不显示） */
  type Group = { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean; sheetId?: string; level?: number };
  const groupsOf = (): Group[] => groupsRef.current[activeKeyRef.current] ?? [];
  const groupsForActiveSheet = (): Group[] => {
    const sid = activeSheetId();
    return groupsOf().filter((g) => !g.sheetId || g.sheetId === sid);
  };
  const saveGroups = (list: Group[]) => {
    groupsRef.current[activeKeyRef.current] = list;
    setGroupVersion((v) => v + 1);
    pagesOnlyDirtyRef.current.delete(activeKeyRef.current);
    editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
  };
  const applyGroupVisibility = (g: Group, collapsed: boolean) => {
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook();
    // 必须操作分组所属工作表；用当前活动表会把别的表的分组折叠到错表
    const sheet = (g.sheetId && wb?.getSheetBySheetId?.(g.sheetId)) || wb?.getActiveSheet?.();
    if (!sheet) return;
    if (g.kind === "row") {
      if (collapsed) sheet.hideRows(g.start, g.count); else sheet.showRows(g.start, g.count);
    } else {
      if (collapsed) sheet.hideColumns(g.start, g.count); else sheet.showColumns(g.start, g.count);
    }
  };
  const createGroup = (kind: "row" | "col") => {
    closePop();
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
    const ir = activeRange()?.getRange?.();
    if (!sheet || !ir) return showToast(tr("app.err.selectRowOrCol"));
    try {
      const list = [...groupsOf()];
      if (kind === "row") {
        const count = ir.endRow - ir.startRow + 1;
        const g: Group = { id: `r${Date.now()}`, kind, start: ir.startRow, count,
          label: trf("app.group.rows", { from: ir.startRow + 1, to: ir.endRow + 1 }), collapsed: true, sheetId: sheet.getSheetId(), level: 1 };
        sheet.hideRows(g.start, g.count);
        list.push(g);
        showToast(trf("app.toast.groupedCollapsed", { label: g.label }));
      } else {
        const count = ir.endColumn - ir.startColumn + 1;
        const g: Group = { id: `c${Date.now()}`, kind, start: ir.startColumn, count,
          label: trf("app.group.cols", { from: colLetter(ir.startColumn), to: colLetter(ir.endColumn) }), collapsed: true, sheetId: sheet.getSheetId(), level: 1 };
        sheet.hideColumns(g.start, g.count);
        list.push(g);
        showToast(trf("app.toast.groupedCollapsed", { label: g.label }));
      }
      saveGroups(list);
    } catch (e: any) { showToast(tr("app.err.groupFailed") + (e?.message ?? e)); }
  };
  const toggleGroup = (id: string) => {
    closePop();
    const list = groupsOf();
    const g = list.find((x) => x.id === id);
    if (!g) return;
    try {
      applyGroupVisibility(g, !g.collapsed);
      g.collapsed = !g.collapsed;
      saveGroups([...list]);
      showToast(g.collapsed ? trf("app.toast.collapsed", { label: g.label }) : trf("app.toast.expanded", { label: g.label }));
    } catch (e: any) { showToast(tr("app.err.opFailed") + (e?.message ?? e)); }
  };
  const removeGroup = (id: string) => {
    closePop();
    const list = groupsOf();
    const g = list.find((x) => x.id === id);
    if (!g) return;
    try {
      if (g.collapsed) applyGroupVisibility(g, false);
      saveGroups(list.filter((x) => x.id !== id));
      showToast(trf("app.toast.groupDeleted", { label: g.label }));
    } catch (e: any) { showToast(tr("app.err.deleteFailed") + (e?.message ?? e)); }
  };
  const expandAllGroups = () => {
    closePop();
    try {
      // 按钮写的是“展开当前表分组”，只展开当前活动工作表上的分组
      groupsForActiveSheet().forEach((g) => { if (g.collapsed) { applyGroupVisibility(g, false); g.collapsed = false; } });
      saveGroups([...groupsOf()]);
      showToast(tr("app.toast.expandedAllGroups"));
    } catch (e: any) { showToast(tr("app.err.expandFailed") + (e?.message ?? e)); }
  };
  /** 分组的范围显示文本（插入/删除行后跟着更新） */
  const groupRangeLabel = (g: Group, start: number, count: number) =>
    g.kind === "row" ? trf("app.group.rows", { from: start + 1, to: start + count }) : trf("app.group.cols", { from: colLetter(start), to: colLetter(start + count - 1) });
  /* 工作表改名后，把附属数据里缓存的表名按 sheetId 对齐到当前名字。覆盖三类按 id 存的记录：
   *  · 图表 chartsRef（sheetName；sourceSheetName 优先按 sourceSheetId，老记录没有 id 时按“旧名字等于被改名的表”兜底）
   *  · 导入图表原始部件 chartRawRef（__chartRaw）
   *  · 图片 imagesRef（__images）
   * 动画/目录/查找链接/分组都只存 sheetId（或文档级），不用对齐；__unsupportedCharts 只有名字没有 id，对齐不了、只影响展示。
   * 只改“sheetId 还在当前工作簿”的记录；已被删除的表的记录不动，复制出来的新表没有记录也不会凭空造。
   * change 传本次改名 { sheetId, from, to }（来自 set-worksheet-name mutation 的参数），供无 id 记录兜底。 */
  const alignAttachedSheetNames = (change?: { sheetId?: string; from?: string; to?: string }) => {
    const key = activeKeyRef.current;
    let currentNames: Map<string, string> | null = null;
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      if (wb) {
        currentNames = new Map();
        for (const sh of wb.getSheets?.() ?? []) {
          const id = sh?.getSheetId?.();
          if (id) currentNames!.set(String(id), String(sh.getSheetName?.() ?? ""));
        }
      }
    } catch { /* ignore */ }
    if (!currentNames) return;
    let touched = false;
    const fix = (rec: any) => {
      if (!rec || typeof rec !== "object") return;
      const byId = rec.sheetId ? currentNames!.get(String(rec.sheetId)) : undefined;
      if (byId !== undefined && rec.sheetName !== byId) { rec.sheetName = byId; touched = true; }
      if (rec.sourceSheetName !== undefined) {
        const bySrcId = rec.sourceSheetId ? currentNames!.get(String(rec.sourceSheetId)) : undefined;
        if (bySrcId !== undefined) {
          if (rec.sourceSheetName !== bySrcId) { rec.sourceSheetName = bySrcId; touched = true; }
        } else if (change?.from && rec.sourceSheetName === change.from) {
          // 老记录：来源表只存了名字；旧名字等于这次被改的表 → 跟着改成新名字
          rec.sourceSheetName = change.to ?? change.from;
          touched = true;
        }
      }
    };
    for (const c of chartsRef.current[key] ?? []) fix(c);
    for (const r of chartRawRef.current[key] ?? []) fix(r);
    for (const im of imagesRef.current[key] ?? []) fix(im);
    if (touched) setChartVersion((v) => v + 1);
  };
  const shiftGroupsForMutation = (commandInfo: any) => shiftGroupsForMutationWith(opsCtx, commandInfo);

  /** 预设色板 */
  const PALETTE = [
    "#000000", "#434343", "#666666", "#999999", "#cccccc", "#ffffff",
    "#e5484d", "#f76b15", "#f5a524", "#f7d154", "#7fd962", "#22c55e",
    "#0ea5e9", "#2f6bff", "#6366f1", "#a855f7", "#ec4899", "#f43f5e",
    "#fff1f0", "#fff7e6", "#f6ffed", "#e6f4ff", "#f9f0ff", "#f5f5f5",
  ];
  const applyPalette = (c: string) => {
    if (!pop || (pop.kind !== "color" && pop.kind !== "bg")) return;
    if (pop.kind === "color") applyColor(c || "#000000");
    else applyBg(c || "");
    closePop();
  };
  const applyNumFmt = (pattern: string) => withRange((r) => {
    const api = getAPI() as any;
    const ranges = [r];
    const values: any[] = [];
    for (const rg of ranges) {
      const a1 = rg.getRange?.();
      const sr = a1?.startRow ?? 0, sc = a1?.startColumn ?? 0;
      const er = a1?.endRow ?? sr, ec = a1?.endColumn ?? sc;
      for (let row = sr; row <= er; row++) for (let col = sc; col <= ec; col++) {
        values.push(pattern ? { row, col, pattern } : { row, col });
      }
    }
    api.executeCommand("sheet.command.numfmt.set.numfmt", { values });
  });
  /** 选区变化时同步格式栏状态（轻量轮询，兼容切换文档） */
  useEffect(() => {
    refreshFmt();
    const t = setInterval(refreshFmt, 1200);
    return () => clearInterval(t);
  }, [refreshFmt, activeKey]);

  const applyFormulaText = (r: any, text: string, fillAll: boolean, writeValues = false) => applyFormulaTextWith(opsCtx, r, text, fillAll, writeValues);

  const commitFormula = (fillAll = false) => {
    const r = activeRange();
    if (!r) return;
    const raw = formulaText;
    if (!raw.trim().startsWith("=")) {
      applyFormulaText(r, raw, fillAll);
      return;
    }
    const fix = normalizeFormulaWithIssues(raw);
    const apply = (value: string, writeValues: boolean) => applyFormulaText(r, value, fillAll, writeValues);
    const custom = /^=\s*(PIVOT|WHERE)\s*\(/i.test(raw.trim());
    if (fix.formula !== raw || fix.warnings.length || custom) {
      setFormulaWriteValues(false);
      setFormulaConfirm({ original: raw, corrected: fix.formula, warnings: fix.warnings, apply });
      return;
    }
    apply(raw, false);
  };

  /* ---------- 页面归属：标签 key + 文件身份两层查找 ---------- */
  /** 标签当前对应的文件身份（保存后内容变了要清旧身份、记新身份） */
  const pagesIdentityRef = useRef<Map<string, string>>(new Map());
  const docIdentityRef = useRef<Map<string, string>>(new Map());

  /** 句柄打开的文件从 File 上取大小/时间（拖入/input 路径在打开时已带 stamp） */
  const ensureFileStamp = async (ref: FileRef | null | undefined): Promise<{ mtime: number; size: number } | null> => {
    if (!ref) return null;
    if (ref.stamp) return ref.stamp;
    try {
      if (ref.handle) {
        const f = await ref.handle.getFile();
        ref.stamp = { mtime: f.lastModified, size: f.size };
        return ref.stamp;
      }
    } catch { /* 读不到身份就不认领 */ }
    return null;
  };
  const identityOfSnapshot = (ref: FileRef | null | undefined, snap: any): string | null => {
    // 必须有真实身份戳（文件大小）：读不到就不认领，关闭时照常提示，不能把“没有身份”当成能找回
    if (!ref?.stamp || !snap) return null;
    const size = Number(ref.stamp.size ?? 0);
    return `file:${JSON.stringify([ref.name, size, snapshotFingerprint(snap)])}`;
  };
  /** 文档的文件身份：句柄/拖入/input 打开的标签 key 每次都变，靠它找回页面；没有 ref 的内存文档返回 null。
   *  快照被 LRU 释放后 snapshot 为空，这时用之前算好缓存的身份（关闭标签时还要靠它判断“重开能不能找回”） */
  const identityForDoc = async (doc: Doc | undefined | null): Promise<string | null> => {
    if (!doc?.ref) return null;
    const cached = docIdentityRef.current.get(doc.key);
    if (cached) return cached;
    if (!doc.snapshot) return null;
    await ensureFileStamp(doc.ref);
    const id = identityOfSnapshot(doc.ref, doc.snapshot);
    if (id) docIdentityRef.current.set(doc.key, id);
    return id;
  };
  /** 页面落盘：按 key 写，同时按文件身份建索引；返回是否真的写成功 */
  const persistPages = async (key: string, pages: PageDoc[]): Promise<boolean> => {
    const doc = docsRef.current.find((d) => d.key === key);
    const identity = await identityForDoc(doc);
    const ok = await savePagesForDoc(key, pages, identity);
    if (ok && identity) pagesIdentityRef.current.set(key, identity);
    return ok;
  };
  /** 文件在 SheetPi 里保存后大小/内容变了：把页面索引换到新身份上，并清掉旧身份。
   *  QA 02 加固：换绑规则抽到 src/pageStore.ts（可单测），带两条防丢护栏（内存空时从
   *  旧身份取回、新索引写失败不删旧索引），护栏触发记 pages.guard 事件 */
  const indexPagesForSavedFile = async (key: string, snap: any, oldIdentity: string | null) => {
    try {
      const doc = docsRef.current.find((d) => d.key === key);
      if (!doc?.ref || !snap) return;
      await ensureFileStamp(doc.ref);
      const identity = identityOfSnapshot(doc.ref, snap);
      if (!identity) return;
      const prev = oldIdentity ?? pagesIdentityRef.current.get(key) ?? null;
      const res = await rebindPagesForSavedFile(
        {
          loadByIdentity: loadPagesForIdentity,
          save: (k, pages, ident) => savePagesForDoc(k, pages, ident ?? undefined),
          deleteIdentity: deletePagesByIdentity,
          onGuard: (kind, detail) => {
            logEvent({ type: "pages.guard", actor: "system", action: kind, detail: `n=${detail.n ?? "-"} prev=${detail.prevIdentity ?? "-"} new=${detail.newIdentity ?? identity}` });
          },
        },
        key, pagesRef.current[key] ?? [], identity, prev,
      );
      if (res.restored) {
        pagesRef.current[key] = res.pages;
        setPagesVersion((v) => v + 1);
      }
      docIdentityRef.current.set(key, identity);
      pagesIdentityRef.current.set(key, identity);
    } catch { /* ignore */ }
  };

  const savePagesNow = () => savePagesNowWith(opsCtx);

  /** 打开页面：自动极简 + 打开智能侧栏；返回表格时恢复之前的极简状态 */
  // 在表格区域粘贴截图：Univer 精简版不支持单元格内嵌图片，保存为“图片页面”并打开
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (t && t.closest?.(".agent-sidebar")) return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const img = items.find((it) => it.type.startsWith("image/"));
      const file = img?.getAsFile?.();
      if (!file) return;
      e.preventDefault();
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        const title = trf("app.page.screenshotTitle", { time: new Date().toLocaleString(getLang(), { hour12: false }) });
        const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#0f172a}body{display:flex;align-items:center;justify-content:center}img{max-width:96vw;max-height:96vh;border-radius:8px;box-shadow:0 10px 40px rgba(0,0,0,.45)}</style></head><body><img src="${dataUrl}" alt="截图"></body></html>`;
        const pg = createPage(title, html);
        pagesRef.current[activeKey] = [...(pagesRef.current[activeKey] ?? []), pg];
        setPagesVersion((v) => v + 1);
        markPagesEdited();
        savePagesNow();
        setActivePageId(pg.id);
        showToast(tr("app.toast.screenshotAsPage"));
        logEvent({ type: "page.create", actor: "user", action: tr("app.btn.pasteScreenshot"), detail: title });
      };
      reader.readAsDataURL(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  const openPage = (id: string | null) => {
    if (id) {
      if (prevMinimalRef.current === null) prevMinimalRef.current = uiPrefs.minimal;
      updateUiPrefs({ minimal: true });
      setShowAgent(true);
      setActivePageId(id);
    } else {
      setActivePageId(null);
      if (prevMinimalRef.current !== null) {
        updateUiPrefs({ minimal: prevMinimalRef.current });
        prevMinimalRef.current = null;
      }
    }
  };

  const activeSheetId = () => {
    try { return getAPI().getActiveWorkbook()?.getActiveSheet()?.getSheetId?.() ?? ""; } catch { return ""; }
  };

  const getSnapshot = useCallback(async () => {
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook();
    if (!wb) return null;
    // 先捕获 key：wb.save() 期间用户可能切换标签，附件必须归属发起时的文档
    const key = activeKeyRef.current;
    try {
      const snap = await wb.save();
      // 筛选条件只在引擎内存里，快照里没有：保存前序列化进 sheet.autoFilter（2026-12-03 之前保存后筛选条件全丢）
      captureSheetFilters(api, snap);
      // 把应用内的分组写进快照，保存时由转换层写入 Excel outline
      snap.__groups = groupsRef.current[key] ?? [];
      // 目录 / 查找结果表的跳转映射也随会话快照保存，刷新后可继续点击
      // __tocs / __searchLinksAll 保存全部表（多张互不覆盖）；__toc / __searchLinks 保留最新一张，兼容导出层
      const tocs = tocRef.current[key] ?? {};
      const links = searchLinkRef.current[key] ?? {};
      snap.__tocs = Object.keys(tocs).length ? tocs : null;
      snap.__toc = Object.values(tocs).pop() ?? null;
      snap.__searchLinksAll = Object.keys(links).length ? links : null;
      snap.__searchLinks = Object.values(links).pop() ?? null;
      snap.__charts = chartsRef.current[key] ?? [];
      snap.__animations = animationsRef.current[key] ?? [];
      snap.__pages = pagesRef.current[key] ?? [];
      snap.__chartRaw = chartRawRef.current[key] ?? [];
      snap.__images = imagesRef.current[key] ?? [];
      snap.__chartsheets = chartSheetsRef.current[key] ?? [];
      // 本次会话创建的透视表定义（按工作簿 unit id 记）：保存时 snapshotToXlsx 据此写真透视表
      try {
        const unitId = String((wb as any).getId?.() ?? "");
        const defs = unitId ? getPivotDefsForSnapshot(unitId) : [];
        if (defs.length) {
          snap.__pivotDefs = defs;
          snap.__pivotUnitId = unitId;
        }
      } catch { /* 拿不到会话记录不影响快照 */ }
      return snap;
    } catch { return null; }
  }, []);

  /** 把当前 Univer 里的内容存回发起时的标签快照（不跟随 await 后的活动标签） */
  const captureActive = async () => {
    const key = activeKeyRef.current;
    const dirty = dirtyRef.current;
    const prev = docsRef.current.find((d) => d.key === key);
    if (!prev?.sparse) captureScrollPos(key);
    // 稀疏文档只有视口窗口；离开前把当前窗口的编辑收进 journal
    if (prev?.sparse) {
      const ctx = sparseRef.current[key];
      if (ctx) captureSparseWindow(ctx);
      return prev.snapshot;
    }
    // 无修改时不需要重建整本快照；大文件切标签的主要卡顿来源之一
    if (!dirty && prev?.snapshot) return prev.snapshot;
    const snap = await getSnapshot();
    if (snap) {
      if (prev?.pivotRaw) snap.__pivotRaw = prev.pivotRaw;
      if (prev?.snapshot?.__stats && !snap.__stats) snap.__stats = prev.snapshot.__stats;
      patchDoc(key, { snapshot: snap, dirty });
    }
    return snap;
  };

  /** 每个标签上次离开时的滚动位置（像素，含所在工作表名）和选区；切回来时恢复，未修改的文档也一样。
   *  选区：切换标签走快照重载，不记的话切回来光标总在 A1（2026-11-30 多标签探针发现；Excel 是保留的）。 */
  const scrollPosRef = useRef<Map<string, { sheet: string; x: number; y: number; sel?: string | null }>>(new Map());
  const captureScrollPos = (key: string) => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook?.()?.getActiveSheet?.();
      const p = getViewportScroll(getAPI() as any);
      if (!sheet || !p) return;
      let sel: string | null = null;
      try { sel = sheet.getSelection?.()?.getActiveRange?.()?.getA1Notation?.() ?? null; } catch { sel = null; }
      scrollPosRef.current.set(key, { sheet: String(sheet.getSheetName?.() ?? ""), x: p.x, y: p.y, sel });
    } catch { /* ignore */ }
  };
  const restoreScrollPos = (key: string) => {
    const p = scrollPosRef.current.get(key);
    if (!p || (!p.x && !p.y && !p.sel)) return;
    const tryScroll = () => {
      try {
        const api = getAPI() as any;
        const wb = api.getActiveWorkbook?.();
        const sheet = wb?.getActiveSheet?.();
        if (!sheet || String(sheet.getSheetName?.() ?? "") !== p.sheet) return; // 活动工作表变了就不强求原位
        if (p.sel) {
          try {
            const r = sheet.getRange?.(p.sel);
            if (r) sheet.setActiveRange?.(r);
          } catch { /* 选区恢复失败不影响滚动 */ }
        }
        if (p.x || p.y) {
          const rm = api._injector?.get?.(IRenderManagerService);
          const render = rm?.getRenderUnitById?.(wb.getId?.());
          const vp = render?.scene?.getViewport?.("viewMain");
          if (vp?.scrollToViewportPos) vp.scrollToViewportPos({ viewportScrollX: p.x, viewportScrollY: p.y });
          forceUniverRepaint(api);
        }
      } catch { /* ignore */ }
    };
    // 等内核完成建表/布局、滚动条可用之后再恢复
    window.requestAnimationFrame(() => window.setTimeout(tryScroll, 60));
  };

  /** 深色主题下画布里“没有设置字色”的单元格用的文字颜色（验收脚本按截图取样，对比度约 8:1） */
  const DARK_CANVAS_TEXT = "#E6E8EB";
  const themeRef = useRef(uiPrefs.theme);
  themeRef.current = uiPrefs.theme;
  /** 正在写“主题默认字色”时置位：内核会发 MUTATION，但这不算用户的文档修改 */
  const themeStyleApplyingRef = useRef(false);
  /** 每张表进入深色前的默认样式（按 unitId → sheetId 记录），切回浅色时还原 */
  const canvasTextOriginalsRef = useRef<Map<string, Map<string, any>>>(new Map());

  const isDarkCanvasText = (style: any) =>
    !!style && typeof style === "object" && String(style?.cl?.rgb ?? "").toUpperCase() === DARK_CANVAS_TEXT;

  const applyCanvasTextTone = (dark: boolean) => applyCanvasTextToneWith(opsCtx, dark);

  /** 把某个标签的快照装载进 Univer */
  const applyDoc = (doc: Doc) => {
    const api = getAPI() as any;
    const cur = api.getActiveWorkbook();
    if (cur) api.disposeUnit(cur.getId());
    const normalized = Array.isArray(doc.snapshot.sheets)
      ? { ...doc.snapshot, sheets: Object.fromEntries(doc.snapshot.sheets.map((s: any) => [s.id, s])) }
      : doc.snapshot;
    // 会话恢复点里可能带着本次会话创建的透视表定义（__pivotDefs）：重新登记到 pivotStore，
    // 否则刷新页面后第一次保存会因为注册表为空而丢掉透视定义
    try {
      const defs = Array.isArray((doc.snapshot as any)?.__pivotDefs) ? ((doc.snapshot as any).__pivotDefs as any[]) : [];
      const uid = String((normalized as any)?.id ?? (doc.snapshot as any)?.id ?? "");
      if (uid && defs.length) for (const def of defs) registerPivotDef(uid, def);
    } catch { /* ignore */ }
    // 从快照恢复分组（xlsx outline 或上次会话保存的 __groups）
    const incoming = (doc.snapshot?.__groups ?? []).filter((g: any) => g && g.kind && typeof g.start === "number");
    groupsRef.current[doc.key] = incoming;
    chartsRef.current[doc.key] = doc.snapshot?.__charts ?? [];
    animationsRef.current[doc.key] = doc.snapshot?.__animations ?? [];
    pagesRef.current[doc.key] = doc.snapshot?.__pages ?? [];
    void (async () => {
      const identity = await identityForDoc(doc);
      let pages = await loadPagesForDoc(doc.key);
      // 标签 key 会变的文件（句柄/拖入打开，或桌面端另存为后路径变了）：按文件身份找回同一个文件的页面。
      // 内容完全相同的副本会看到同样的页面；认领之后各按自己的 key 保存，互不影响。
      if (!pages.length && identity) pages = await loadPagesForIdentity(identity);
      if (!pages.length) return;
      if (!(pagesRef.current[doc.key]?.length)) {
        pagesRef.current[doc.key] = pages;
        setPagesVersion((v) => v + 1);
      }
      if (identity) pagesIdentityRef.current.set(doc.key, identity);
      // 认领到新 key：本次会话按 key 也能找到，同时保持身份索引最新
      await savePagesForDoc(doc.key, pagesRef.current[doc.key] ?? pages, identity);
    })();
    chartRawRef.current[doc.key] = doc.snapshot?.__chartRaw ?? [];
    imagesRef.current[doc.key] = doc.snapshot?.__images ?? [];
    chartSheetsRef.current[doc.key] = doc.snapshot?.__chartsheets ?? [];
    if (doc.snapshot?.__chartsheets?.length) {
      window.setTimeout(() => showToast(trf("app.toast.chartsheetsDetected", { n: doc.snapshot.__chartsheets.length })), 900);
    }
    // 散点/雷达等暂不支持解析的图表：导入时给提示，而不是悄悄不显示（清单由 convert/charts 解析时给出）
    const unsupportedCharts = (doc.snapshot?.__unsupportedCharts ?? []) as { sheetName?: string; type?: string }[];
    if (unsupportedCharts.length) {
      const typeLabel: Record<string, string> = {
        scatterChart: tr("app.chartType.scatter"), radarChart: tr("app.chartType.radar"), bubbleChart: tr("app.chartType.bubble"), surfaceChart: tr("app.chartType.surface"),
        stockChart: tr("app.chartType.stock"), ofPieChart: tr("app.chartType.pieOfPie"), bar3DChart: tr("app.chartType.bar3d"), pie3DChart: tr("app.chartType.pie3d"), line3DChart: tr("app.chartType.line3d"),
      };
      const types = [...new Set(unsupportedCharts.map((u) => typeLabel[String(u?.type ?? "")] ?? String(u?.type ?? "")))].filter(Boolean).join(tr("common.listSeparator"));
      window.setTimeout(() => showToast(trf("app.toast.unsupportedCharts", { n: unsupportedCharts.length, extra: types ? trf("app.toast.typesInParens", { types }) : "" })), 1400);
    }
    const piv = doc.snapshot?.__pivots;
    const pcount = Number(doc.pivotCount ?? piv?.count ?? 0);
    setPivotNotice(pcount ? { name: doc.name, count: pcount, sheets: doc.pivotSheets ?? piv?.sheets ?? [], extras: Array.isArray(piv?.extras) ? piv.extras : [] } : null);
    if (pcount) {
      window.setTimeout(() => showToast(trf("app.toast.pivotsDetected", { n: pcount })), 1100);
    }
    const stats = doc.snapshot?.__stats;
    const cells = Number(stats?.cells ?? 0);
    setLargeFileNotice(cells >= LIMITS.noticeCells ? { name: doc.name, cells, rows: Number(stats.rows ?? 0), cols: Number(stats.cols ?? 0), sparse: !!doc.snapshot?.__sparse } : null);
    if (doc.snapshot?.__sparse) {
      // 切回同一标签时保留还没写回文件的 journal，否则窗口重载会丢掉这些编辑
      sparseRef.current[doc.key] = { ...doc.snapshot.__sparse, loading: false, journal: sparseRef.current[doc.key]?.journal ?? new Map() };
      window.setTimeout(() => { void loadSparseWindow(doc.key, 0, 0, true); }, 120);
    } else {
      delete sparseRef.current[doc.key];
    }
    setChartVersion((v) => v + 1);
    {
      // __tocs / __searchLinksAll 是新格式（多张表）；旧会话里只有单张的 __toc / __searchLinks，按表 id 包一层
      const snap: any = doc.snapshot;
      const tocs: Record<string, TocLink> = snap?.__tocs && typeof snap.__tocs === "object"
        ? snap.__tocs
        : (snap?.__toc?.sheetId ? { [String(snap.__toc.sheetId)]: snap.__toc } : {});
      if (Object.keys(tocs).length) tocRef.current[doc.key] = tocs;
      const linksAll = snap?.__searchLinksAll && typeof snap.__searchLinksAll === "object"
        ? snap.__searchLinksAll
        : (snap?.__searchLinks?.sheetId ? { [String(snap.__searchLinks.sheetId)]: snap.__searchLinks } : {});
      if (Object.keys(linksAll).length) {
        for (const link of Object.values(linksAll) as { sheetId: string; rows: Record<number, SearchLinkRow> }[]) {
          Object.values(link.rows ?? {}).forEach((h: any) => {
            if (!h.docKey) h.docKey = doc.key;
            if (!h.docName) h.docName = doc.name;
          });
        }
        searchLinkRef.current[doc.key] = linksAll;
      }
    }
    setGroupVersion((v) => v + 1);
    markLoading(true);
    api.createWorkbook(normalized);
    // 从快照还原筛选条件（createWorkbook 不会还原筛选；用户自己建的筛选和从 xlsx 读进来的都在 sheet.autoFilter 里）
    try { restoreSheetFilters(api, doc.snapshot); } catch { /* 还原失败不影响打开 */ }
    // round 8：切簿会 disposeUnit + createWorkbook（同一 unitId）——disposeUnit 清掉规则与权限点
    // 模型，规则靠保存链路的快照资源（snapshot.resources）在重建时回灌，而权限点在 unit 重加时用
    // 默认值（放行）重建 → 重载后「规则在、点已放行」。这里对有保护规则的表重新收紧权限点，
    // 恢复「规则在 ⇒ 写入被拒」的会话内一致状态。
    retightenProtectedSheets(api);
    // 深色主题下新建/导入/恢复的文档也要用浅色字（浅色主题下会清掉快照里残留的深色默认字）
    applyCanvasTextTone(themeRef.current === "dark");
    restoreScrollPos(doc.key);
    invalidateMeta();
    agentUndoRef.current = null;
    activeKeyRef.current = doc.key;
    setActiveKey(doc.key);
    nameRef.current = doc.name;
    dirtyRef.current = doc.dirty;
    setDirty(doc.dirty);
    setStatus(doc.dirty ? tr("app.status.unsaved") : tr("app.status.ready"));
    lastUsedRef.current[doc.key] = Date.now();
    if (doc.snapshot) window.setTimeout(() => { void evictInactive(doc.key); }, 0);
  };

  const ensureDocLoaded = async (key: string): Promise<Doc | null> => {
    let fresh = docsRef.current.find((d) => d.key === key) ?? null;
    if (!fresh) return null;
    if (!fresh.snapshot) {
      let snap: any = null;
      try { snap = await loadCachedSnapshot(key); } catch { /* 缓存读不到就走下面的磁盘重开 */ }
      if (snap) {
        fresh = { ...fresh, snapshot: snap, evicted: false };
        patchDoc(key, { snapshot: snap, evicted: false });
        return fresh;
      }
      if (fresh.ref?.path) {
        try {
          const opened = await openTauriPath(fresh.ref.path);
          if (opened?.snapshot) {
            fresh = { ...fresh, snapshot: opened.snapshot, ref: opened.ref ?? fresh.ref, evicted: false };
            patchDoc(key, { snapshot: opened.snapshot, ref: fresh.ref, evicted: false });
            return fresh;
          }
        } catch { /* 文件被移动/删除：走统一的失败提示 */ }
        showToast(tr("app.err.reopenFailed"));
        return null;
      }
      showToast(tr("app.err.snapshotExpired"));
      return null;
    }
    return fresh;
  };

  const evictInactive = async (activeKey: string) => {
    const candidates = docsRef.current
      .filter((d) => d.key !== activeKey && !!d.snapshot && !d.evicted && !isLargeDoc(d))
      .sort((a, b) => (lastUsedRef.current[a.key] ?? 0) - (lastUsedRef.current[b.key] ?? 0));
    let loadedInactive = candidates.length;
    for (const d of candidates) {
      if (loadedInactive < LIMITS.maxLoadedSnapshots) break;
      try {
        await cacheSnapshot(d.key, d.snapshot);
        patchDoc(d.key, { snapshot: null, evicted: true });
        loadedInactive--;
      } catch { /* 缓存失败时保留内存，不丢文档 */ }
    }
  };

  const switchDoc = async (key: string) => {
    if (key === activeKeyRef.current) return;
    await captureActive();
    const fresh = await ensureDocLoaded(key);
    if (!fresh) return;
    applyDoc(fresh);
    logEvent({ type: "file.switch", actor: "user", action: tr("app.tip.switchWorkbook"), doc: fresh.name });
  };

  const closeDoc = async (key: string) => {
    const list = docsRef.current;
    const idx = list.findIndex((d) => d.key === key);
    if (idx < 0) return;
    const isActive = key === activeKeyRef.current;
    // 是否提示只看这个文档有没有未保存的修改：活动标签看实时状态，后台标签看文档自己的标记。
    // 不再用“快照是不是空白”来豁免——首个标签的快照和表格引擎里的对象不是同一个，会把真实修改也免掉。
    const docDirty = (isActive && dirtyRef.current) || !!list[idx]?.dirty;
    // 只是页面改动时，只有“已成功落盘 + 重开时能找回”才跳过确认：
    // 句柄/拖入打开的文件 key 每次都会变，必须有文件身份才能真正找回；读不到身份就照常提示，避免静默丢页面。
    let skipConfirm = !docDirty;
    if (docDirty && pagesOnlyDirtyRef.current.has(key)) {
      const docRef = list[idx]?.ref ?? null;
      if (!docRef) {
        // 内存文档没有可重开的物理文件；页面保存在会话快照里，保持原有“不提示”行为（3.7/Q13 依赖）
        skipConfirm = true;
      } else {
        // 后台标签（例如刷新恢复后还没被打开过）的页面只在自己的快照里；快照被内存回收了就先取回来。
        // 拿不到页面列表时不要写：写一个空列表会把已经存好的页面盖掉。这时页面在上次改动时已经落盘，直接认为已保存。
        if (!pagesRef.current[key] && !list[idx]?.snapshot) await ensureDocLoaded(key);
        const doc = docsRef.current.find((d) => d.key === key) ?? list[idx];
        const pages = pagesRef.current[key] ?? doc?.snapshot?.__pages ?? null;
        const ok = pages ? await persistPages(key, pages) : true;
        const identity = ok ? await identityForDoc(doc) : null;
        skipConfirm = ok && (!!docRef.path || !!identity);
      }
    }
    if (!skipConfirm) {
      // 关闭标签也走三选弹窗（Windows 上 window.confirm 不弹窗直接返回 true，等于静默丢修改）：
      // 保存 → 存完再关标签；不保存 → 直接关；取消 → 留在编辑器
      const choice = await askCloseGate([list[idx]?.name ?? ""]);
      if (choice === "cancel") return;
      if (choice === "save") {
        if (!isActive) {
          const fresh = await ensureDocLoaded(key);
          if (!fresh) return;
          applyDoc(fresh);
        }
        await doSave(false);
        if (docsRef.current.find((x) => x.key === key)?.dirty) return; // 保存取消/失败：不关标签
      }
    }
    pagesOnlyDirtyRef.current.delete(key);
    docIdentityRef.current.delete(key);
    pagesIdentityRef.current.delete(key);
    saveBlockedRef.current.delete(key); // 关闭后重新打开同一文件时恢复自动保存
    autoSaveFailWarnedRef.current.delete(key);
    logEvent({ type: "file.close", actor: "user", action: tr("app.tip.closeWorkbook"), doc: list[idx]?.name });
    const nextList = list.filter((d) => d.key !== key);
    void dropCachedSnapshot(key);
    if (nextList.length === 0) {
      // 关闭最后一个标签：新空白工作簿从 工作簿1 开始，避免在 1/2 之间来回跳
      const n = blankName([]);
      const doc: Doc = { key: docKeyFor(null), name: n, ref: null, snapshot: blankSnapshot(), dirty: false, pivotCount: 0, pivotSheets: [] };
      syncDocs([doc]);
      applyDoc(doc);
      return;
    }
    syncDocs(nextList);
    if (isActive) {
      const neighborKey = nextList[Math.min(idx, nextList.length - 1)]?.key;
      const neighbor = neighborKey ? await ensureDocLoaded(neighborKey) : null;
      if (neighbor) applyDoc(neighbor);
    }
  };

  const dedupeName = (fileName: string, ref: FileRef | null) => {
    const same = docsRef.current.find((d) => {
      if (ref?.path && d.ref?.path === ref.path) return true;
      return d.name === fileName;
    });
    if (!same) return fileName;
    // 同一文件（同一路径）直接复用；不同来源同名则编号区分
    if (ref?.path && same.ref?.path === ref.path) return fileName;
    if (ref?.handle && same.ref?.handle === ref.handle) return fileName;
    const base = fileName.replace(/\.(xlsx|csv)$/i, "");
    let n = 2;
    while (docsRef.current.some((d) => d.name === `${base} (${n}).xlsx`)) n++;
    return `${base} (${n}).xlsx`;
  };

  const openSparseFile = async (r: any) => {
    try {
      await beginOpening(tr("app.status.buildingSparseIndex"));
      const { sparseOpen } = await import("./native");
      const info = await sparseOpen(r.ref.path);
      const first = info.sheets[0];
      if (!first) throw new Error(tr("app.err.noSheets"));
      const sid = "sparse";
      const snap: any = {
        id: sid, name: sid, sheetOrder: [sid],
        sheets: [{
          id: sid, name: first.name, rowCount: first.rows, columnCount: first.cols,
          cellData: {}, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 },
          defaultColumnWidth: 88, defaultRowHeight: 24,
        }],
        styles: {},
        __stats: { cells: first.rows * first.cols, rows: first.rows, cols: first.cols },
        __sparse: { path: r.ref.path, sheet: first.name, rows: first.rows, cols: first.cols },
        ...(Number(info.pivots ?? 0) > 0 ? { __pivots: { count: Number(info.pivots), sheets: [] } } : {}),
      };
      await addDoc(snap, r.name, r.ref);
      showToast(trf("app.toast.openedSparse", { rows: first.rows.toLocaleString(), cols: first.cols }));
    } catch (e: any) {
      showToast(tr("app.err.sparseOpenFailed") + (e?.message ?? e));
    } finally {
      setOpening(null);
    }
  };

  const captureSparseWindow = (ctx: any) => {
    const old = ctx.loaded;
    if (!old) return;
    const wb = (getAPI() as any).getActiveWorkbook?.();
    const sheet = wb?.getSheetByName?.(ctx.sheet);
    if (!sheet) return;
    try {
      const values = sheet.getRange(old.row, old.col, old.rows, old.cols).getValues?.() ?? [];
      for (let i = 0; i < values.length; i++) {
        for (let j = 0; j < (values[i]?.length ?? 0); j++) {
          const cell = values[i][j];
          const raw = cell && typeof cell === "object" ? cell.v ?? null : cell ?? null;
          const orig = ctx.original?.[i]?.[j] ?? null;
          if (String(raw ?? "") !== String(orig ?? "")) {
            ctx.journal.set(`${old.row + i},${old.col + j}`, raw === null || raw === undefined ? null : String(raw));
          }
        }
      }
    } catch { /* ignore */ }
  };

  const saveSparseDoc = async (doc: Doc, silent = false): Promise<void> => {
    const ctx = sparseRef.current[doc.key];
    if (!ctx) return;
    const seq0 = editSeqRef.current;
    captureSparseWindow(ctx);
    const edits = [...ctx.journal.entries()].map(([k, value]) => {
      const [row, col] = k.split(",").map(Number);
      return { row: row + 1, col, value };
    });
    if (!edits.length) {
      // 没有待写回的编辑 = 内容已经和文件一致：清掉脏标记，避免关窗流程反复要求保存
      patchDoc(doc.key, { dirty: false });
      if (doc.key === activeKeyRef.current) { dirtyRef.current = false; setDirty(false); setStatus("k:app.status.saved"); }
      if (!silent) showToast(tr("app.toast.nothingToSave"));
      return;
    }
    if (!doc.ref?.path) { showToast(tr("app.err.sparseLocalOnly")); return; }
    const output = doc.ref.path;
    try {
      const { sparseSave } = await import("./native");
      await sparseSave(output, ctx.sheet, edits, output);
      if (editSeqRef.current !== seq0) {
        // 写文件期间又有新编辑：journal 不清（已写回的项重复写回无害），继续标记未保存
        patchDoc(doc.key, { dirty: true, snapshot: { ...doc.snapshot, __sparseDirty: true } });
        if (doc.key === activeKeyRef.current) { dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved"); }
        if (silent) window.setTimeout(() => { void doSaveRef.current(true); }, 1500);
        return;
      }
      ctx.journal.clear();
      patchDoc(doc.key, { dirty: false, snapshot: { ...doc.snapshot, __sparseDirty: false } });
      if (doc.key === activeKeyRef.current) { dirtyRef.current = false; setDirty(false); setStatus("k:app.status.saved"); }
      showToast(trf("app.toast.wroteBackCells", { n: edits.length }));
    } catch (e: any) {
      showToast(tr("app.err.sparseSaveFailed") + (e?.message ?? e));
    }
  };

  const loadSparseWindow = async (key: string, requestedRow: number, _requestedCol: number, force = false) => {
    const ctx = sparseRef.current[key];
    if (!ctx || ctx.loading) return;
    if (key !== activeKeyRef.current) return;
    const wb = (getAPI() as any).getActiveWorkbook?.();
    const sheet = wb?.getSheetByName?.(ctx.sheet);
    if (!sheet) return;
    // 横向一次装下整行，纵向用较大窗口；避免左右窗口造成的横向跳变
    const startRow = Math.max(0, Math.min(ctx.rows - 1, Math.floor(requestedRow)));
    const startCol = 0;
    const rows = Math.min(400, ctx.rows - startRow);
    const cols = ctx.cols;
    const old = ctx.loaded;
    if (!force && old && startRow >= old.row && startRow + rows <= old.row + old.rows) return;
    ctx.loading = true;
    try {
      const { sparseRange } = await import("./native");
      const r = await sparseRange(ctx.path, ctx.sheet, startRow, startCol, rows, cols);
      if (key !== activeKeyRef.current) return;
      captureSparseWindow(ctx);
      const vals = (r.values ?? []).map((row) => row.map((v) => (v === null || v === undefined || v === "" ? null : v)));
      const padded = Array.from({ length: rows }, (_, i) => {
        const row = vals[i] ?? [];
        return Array.from({ length: cols }, (_, j) => row[j] ?? null);
      });
      // 先写新窗口，再清旧窗口的非重叠部分，避免滚动时短暂空白
      sheet.getRange(startRow, startCol, rows, cols).setValues(padded);
      if (old) {
        const oldEnd = old.row + old.rows;
        const newEnd = startRow + rows;
        if (old.row < startRow) {
          const n = Math.min(oldEnd, startRow) - old.row;
          if (n > 0) {
            const blank = Array.from({ length: n }, () => Array(old.cols).fill(null));
            try { sheet.getRange(old.row, 0, n, old.cols).setValues(blank); } catch { /* ignore */ }
          }
        }
        if (oldEnd > newEnd) {
          const from = Math.max(old.row, newEnd);
          const n = oldEnd - from;
          if (n > 0) {
            const blank = Array.from({ length: n }, () => Array(old.cols).fill(null));
            try { sheet.getRange(from, 0, n, old.cols).setValues(blank); } catch { /* ignore */ }
          }
        }
      }
      // 窗口里还没写回文件的编辑（journal 键为 0 基 "行,列"）重新叠到刚载入的文件值上
      const winEndRow = startRow + rows;
      for (const [k, v] of ctx.journal) {
        const [jr, jc] = k.split(",").map(Number);
        if (!(jr >= startRow && jr < winEndRow && jc >= startCol && jc < startCol + cols)) continue;
        try { sheet.getRange(jr, jc).setValue?.(v === null ? null : v); } catch { /* ignore */ }
      }
      if (startRow === 0) ctx.headers = (r.values?.[0] ?? []).map((v) => (v === null || v === undefined ? null : String(v)));
      ctx.original = padded;
      ctx.loaded = { row: startRow, col: startCol, rows, cols };
      forceUniverRepaint(getAPI() as any);
    } catch (e: any) {
      showToast(tr("app.err.loadViewportFailed") + (e?.message ?? e));
    } finally {
      ctx.loading = false;
    }
  };

  const handleLargeOpen = async (r: any): Promise<boolean> => {
    if (!r?.large) return false;
    const { cells, rows, cols } = r.large;
    const canSparse = isTauri && !!r.ref?.path;
    const msg = trf("app.confirm.largeFile", { rows: rows.toLocaleString(), cols: cols, cells: cells.toLocaleString() });
    if (canSparse && (await appConfirm(msg))) { void openSparseFile(r); return true; }
    showToast(canSparse ? tr("app.toast.largeFileCancelled") : tr("app.err.tooLargeForBrowser"));
    return true;
  };

  const pivotCountOf = (doc: Doc) => Number(doc.pivotCount ?? doc.snapshot?.__pivots?.count ?? 0);
  const confirmPivotLoss = async (doc: Doc, silent = false, preserve = false, dropReasons: string[] = []): Promise<boolean> => {
    const count = pivotCountOf(doc);
    if (!count) return true;
    if (preserve && !dropReasons.length) return true;
    if (silent) return false;
    const drops = dropReasons.map((r) => `· ${r}`).join("\n");
    return appConfirm(trf("app.confirm.pivotSave", { n: count, drops }), { danger: true });
  };
  /** 保存成功后的透视状态收尾（规划 §4.2.1）：自检失败整包清零并报错；否则按计划收缩并写入粘性 raw */
  const applyPivotSaveResult = (key: string, doc: Doc, decision: PreservationDecision, snapWithoutPivot: any, snapForSave: any, extra: Partial<Doc>) => {
    const report = consumePivotSaveReport();
    if (report?.selfCheckFailed?.length) {
      patchDoc(key, { ...extra, snapshot: snapWithoutPivot, pivotCount: 0, pivotSheets: [], pivotRaw: undefined });
      showToast(trf("app.toast.pivotSelfCheckFailed", { reasons: report.selfCheckFailed.slice(0, 3).join("；") }));
      return { cleared: true, kept: false, selfCheckFailed: true };
    }
    if (!decision.preserve || decision.keptCount === 0) {
      patchDoc(key, { ...extra, snapshot: snapWithoutPivot, pivotCount: 0, pivotSheets: [], pivotRaw: undefined });
      return { cleared: true, kept: false, selfCheckFailed: false };
    }
    const newRaw = decision.plan ? patchPivotRaw(doc.pivotRaw, decision.plan) : doc.pivotRaw;
    const { __pivotRaw: _oldRaw, __pivotEdited: _editedFlag, ...snapBase } = snapForSave;
    const snapPatched = { ...snapBase, __pivotRaw: newRaw };
    patchDoc(key, { ...extra, snapshot: snapPatched, pivotCount: decision.keptCount, pivotSheets: decision.keptSheets, pivotRaw: newRaw });
    return { cleared: false, kept: true, selfCheckFailed: false };
  };
  /** 保存成功后刷新提示条：有保留项时按保留集合更新，全剔除时收起 */
  const refreshPivotNoticeAfterSave = (name: string, doc: Doc, out: { cleared: boolean; kept: boolean }, decision: PreservationDecision) => {
    if (out.cleared) setPivotNotice(null);
    else if (out.kept) setPivotNotice((prev) => ({
      name,
      count: decision.keptCount,
      sheets: decision.keptSheets,
      extras: prev?.extras ?? (Array.isArray(doc.snapshot?.__pivots?.extras) ? doc.snapshot.__pivots.extras : []),
    }));
  };
  /** 提示条「查看」：从当前文档的 __pivotRaw 解析只读结构，打开 PivotInfoModal（PB-2） */
  const openPivotInfo = () => {
    const doc = docsRef.current.find((d) => d.key === activeKeyRef.current);
    const raw = doc?.pivotRaw ?? doc?.snapshot?.__pivotRaw ?? null;
    setPivotInfo({
      name: doc?.name ?? pivotNotice?.name ?? "",
      pivots: parsePivotsFromRaw(raw),
    });
  };
  const closePivotInfo = () => setPivotInfo(null);
  /** 提示条「刷新」（透视 v2 PV2-1，已裁决策＝全部刷新）：本会话创建的透视表走 refreshPivot 既有链路
   *  重算静态区（pivotStore → compute/render，一个撤销批次，静态值可撤销）；导入透视表自 PV2-2 起
   *  过转换判定（importedSpec 12 条）后同样应用内刷新，不可转换的保持原样并在提示里给出逐条原因。 */
  const onPivotNoticeRefresh = async () => {
    // 手动刷新取代挂起的自动刷新：否则自动批排在手动批之后，Ctrl+Z 要撤两步
    if (pivotAutoTimerRef.current !== null) {
      window.clearTimeout(pivotAutoTimerRef.current);
      pivotAutoTimerRef.current = null;
    }
    const doc = docsRef.current.find((d) => d.key === activeKeyRef.current);
    if (!doc) return;
    if (doc.sparse) { showToast(tr("pivot.toast.refreshSparse")); return; }
    try {
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      const unitId = String(wb?.getId?.() ?? "");
      const raw = doc.pivotRaw ?? doc.snapshot?.__pivotRaw ?? null;
      const importedNames = pivotListFromRaw(raw).map((p) => p.name).filter(Boolean);
      const res = await refreshPivot({ unitId, importedNames, importedRaw: raw });
      if (res.refreshed.length) {
        dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
      }
      const parts: string[] = [];
      if (res.refreshed.length) parts.push(trf("pivot.toast.refreshed", { n: res.refreshed.length }));
      for (const u of res.unsupported.slice(0, 3)) parts.push(u.name ? `${u.name}：${u.reason}` : u.reason);
      showToast(parts.length ? parts.join("\n") : (res.reason ?? tr("pivot.refresh.noneCreated")));
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
  };
  /** 选中工具条「字段面板」（透视 v2 PV2-3 / PV2-4）：会话创建的透视表直接打开；导入透视表
   *  先过蓝本 §2.1 判定表（importedSpec 12 条 + 源表按 sheetIds 解析 + 源表头对账）再放行同一面板，
   *  任一条不满足给逐条原因不开面板（蓝本 §5.1-B「只在可转换时给编辑入口」）。
   *  打开时按源表头反解四区回填（cfgFromSpec 在面板内做）；源表头变了（字段名对不上）
   *  判不可改档并提示（蓝本 §5.2，与 §2.1 第 12 条同口径）。 */
  /** PV2-5：导入表（未过户）的编辑准备——判定表 + 源解析 + 表头对账 + importedOrigin 登记。
   *  字段面板与选中工具条的页字段下拉共用；全部通过返回准备数据，任一不过 toast 后返回 null。 */
  const prepareImportedPivotEdit = (defName: string, defs: { spec?: { name?: string } }[]): {
    parsed: ParsedPivot; spec: PivotSpec; grid: PivotGrid; typedGrid: PivotGrid; dateFields: boolean[]; dateOrders: Record<number, PivotDateOrder>; importedOrigin: ImportedOriginInfo; srcName: string; unitId: string;
  } | null => {
    const doc = docsRef.current.find((d) => d.key === activeKeyRef.current);
    if (!doc || doc.sparse) { showToast(tr("pivot.toast.refreshSparse")); return null; }
    try {
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      const unitId = String(wb?.getId?.() ?? "");
      const lang = getLang();
      const raw = doc.pivotRaw ?? doc.snapshot?.__pivotRaw ?? null;
      const parsed: ParsedPivot | undefined = raw
        ? parsePivotsFromRaw(raw).find((p) => p.name === defName && !defs.some((d) => d.spec?.name === p.name))
        : undefined;
      if (!parsed) return null;
      const headText = (v: any): string => {
        if (v === null || v === undefined || v === "") return "";
        if (typeof v === "object") return String((v as any).error ?? (v as any).v ?? "");
        return String(v);
      };
      // 判定表 1-11（只读部件文本，便宜且原因最具体）
      const converted = convertImportedPivot(parsed, { lang });
      if (!converted.ok) {
        showToast(`${defName}：${importedSpecIssueTexts(converted.issues, lang)}`);
        return null;
      }
      // 源表：workbook 当前表名（sheetIds 跟随改名，refreshPivot 导入分支同口径）
      const srcId = (raw as any)?.sheetIds?.[parsed.source.sheet];
      let srcSheet: any = null;
      try { if (srcId) srcSheet = wb.getSheetBySheetId?.(String(srcId)) ?? null; } catch { /* ignore */ }
      if (!srcSheet) srcSheet = wb.getSheetByName?.(parsed.source.sheet) ?? null;
      if (!srcSheet) {
        showToast(trf("pivot.refresh.pv2.reason.sourceSheetMissing", { sheet: parsed.source.sheet }));
        return null;
      }
      const srcName = String(srcSheet.getSheetName?.() ?? parsed.source.sheet);
      // 补修④：读源按列回报月/日读序；补修⑤（Z8）：dateOrders 带进面板预览（不再只留在应用链路）
      const importedSrc = readPivotSourceGrid(wb, { sheet: srcName, ref: parsed.source.ref }, lang);
      const grid = importedSrc.grid;
      const importedDateOrders = importedSrc.dateOrders;
      // PV2-8c：类型化网格与日期列标记（改档加日期分组的预览/应用同通道；已有分组的导入表进不了这里）
      let typedGrid: PivotGrid = grid;
      let dateFields: boolean[] = (grid[0] ?? []).map(() => false);
      try {
        const typed = readPivotSourceGridTyped(wb, { sheet: srcName, ref: parsed.source.ref }, lang);
        typedGrid = typed.grid;
        dateFields = (grid[0] ?? []).map((_, i) => typed.dateCols.includes(i));
      } catch { /* 退回普通网格 */ }
      // 判定表第 12 条余项：源表头与缓存字段名对账
      const full = convertImportedPivot(parsed, { sourceHeader: (grid[0] ?? []).map(headText), lang });
      if (!full.ok) {
        showToast(`${defName}：${importedSpecIssueTexts(full.issues, lang)}`);
        return null;
      }
      const spec = full.spec;
      spec.source.sheet = srcName;
      // 宿主表：id 跟随改名（def.hostSheetId 记当前 id，摘旧接新/工具条都靠它）
      const hostId = parsed.hostSheetId ?? (raw as any)?.sheetIds?.[parsed.hostSheet];
      let hostSheet: any = null;
      try { if (hostId) hostSheet = wb.getSheetBySheetId?.(String(hostId)) ?? null; } catch { /* ignore */ }
      if (!hostSheet) hostSheet = wb.getSheetByName?.(parsed.hostSheet) ?? null;
      const hostName = String(hostSheet?.getSheetName?.() ?? parsed.hostSheet);
      spec.host.sheet = hostName;
      const span = parsed.locationRef ? parseA1Span(parsed.locationRef) : null;
      return {
        parsed,
        spec,
        grid,
        typedGrid,
        dateFields,
        dateOrders: importedDateOrders,
        srcName,
        unitId,
        importedOrigin: {
          partPath: String(parsed.partPath ?? ""),
          // Y1：原表（改档前）的等价 spec 一并登记——applyPivotRespec 合成基座 def 的「旧」属性取自它
          baseSpec: spec,
          ...(parsed.styleInfo ? { styleTag: parsed.styleInfo } : {}),
          ...(parsed.dataCaption ? { dataCaption: parsed.dataCaption } : {}),
          ...(hostSheet?.getSheetId ? { hostSheetId: String(hostSheet.getSheetId()) } : {}),
          ...(span ? { spanRows: span.row2 - span.row1 + 1, spanCols: span.col2 - span.col1 + 1 } : {}),
        },
      };
    } catch (e: any) {
      showToast(e?.message ?? String(e));
      return null;
    }
  };
  const openPivotFieldPanel = (defName: string) => {
    const doc = docsRef.current.find((d) => d.key === activeKeyRef.current);
    if (!doc) return;
    if (doc.sparse) { showToast(tr("pivot.toast.refreshSparse")); return; }
    try {
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      const unitId = String(wb?.getId?.() ?? "");
      const defs = getPivotDefs(unitId);
      const def = defs.find((d) => d.spec?.name === defName);
      if (!def) {
        // PV2-4/PV2-5：导入表（还没过户成会话 def）——判定表 + 源解析 + 表头对账，全过才开同一面板
        const prepared = prepareImportedPivotEdit(defName, defs);
        if (!prepared) return;
        setPivotPanel({
          name: prepared.spec.name,
          baseSpec: prepared.spec,
          fields: pivotFieldNames(prepared.grid),
          fieldTypes: pivotFieldNumFlags(prepared.grid),
          grid: prepared.grid,
          typedGrid: prepared.typedGrid,
          dateFields: prepared.dateFields,
          dateOrders: prepared.dateOrders,
          sourceLine: `${prepared.srcName}!${prepared.parsed.source.ref}`,
          unitId: prepared.unitId,
          importedOrigin: prepared.importedOrigin,
        });
        return;
      }
      // 补修⑤（Z8）：会话表同样把读源列口径带进面板预览
      const sessionSrc = readPivotSourceGrid(wb, def.spec.source);
      const grid = sessionSrc.grid;
      const sessionDateOrders = sessionSrc.dateOrders;
      const fields = pivotFieldNames(grid);
      // PV2-7：计算字段不在源表头里（spec.calcFields），字段缺失检查放行它们
      const calcNames = (def.spec.calcFields ?? []).map((c) => c.name);
      const used = [...def.spec.filters, ...def.spec.rows, ...def.spec.cols, ...def.spec.values.map((v) => v.field)];
      const gone = used.find((n) => !fields.includes(n) && !calcNames.includes(n));
      if (gone !== undefined) {
        showToast(trf("pivot.pv2.fieldGone", { field: gone }));
        return;
      }
      // PV2-8c：再读一份类型化网格（日期列保留 ISO 日期）——「日期分组」入口与草稿日期分组预览用；
      // 无日期列时 typedGrid 与 grid 同值，开销只多一次源读取（面板打开是低频操作）
      let typedGrid: PivotGrid = grid;
      let dateFields: boolean[] = fields.map(() => false);
      try {
        const typed = readPivotSourceGridTyped(wb, def.spec.source, getLang());
        typedGrid = typed.grid;
        dateFields = fields.map((_, i) => typed.dateCols.includes(i));
      } catch { /* 类型化读源失败就退回普通网格（分组入口按无日期列处理） */ }
      setPivotPanel({
        name: def.spec.name,
        baseSpec: def.spec,
        fields,
        fieldTypes: pivotFieldNumFlags(grid),
        grid,
        typedGrid,
        dateFields,
        dateOrders: sessionDateOrders,
        sourceLine: `${def.spec.source.sheet}!${def.spec.source.ref}`,
        unitId,
      });
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
  };
  const closePivotPanel = useCallback(() => setPivotPanel(null), []);
  const markPivotPanelDirty = useCallback(() => {
    dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
  }, [dirtyRef, setDirty, setStatus]);
  /** ③ 嵌入式字段面板跟着文档走：切标签时收起——面板的数据（def / 源网格 / unitId）
   *  是打开那一刻的快照，宿主换了还开着会拿旧数据实时应用、写进别的文档里。
   *  （关文档最终也会落在这里：关闭后 activeKey 换成剩余标签或新空白簿。） */
  useEffect(() => {
    setPivotPanel(null);
  }, [activeKeyRef.current]);
  /** 选中工具条「刷新」：只刷当前选中的这张（单张语义，与提示条的「全部刷新」区分）。
   *  PV2-4：目标可能是导入表——带上 raw 让 refreshPivot 的导入分支跑转换判定。 */
  const onPivotBarRefresh = async (defName: string) => {
    if (pivotAutoTimerRef.current !== null) {
      window.clearTimeout(pivotAutoTimerRef.current);
      pivotAutoTimerRef.current = null;
    }
    try {
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      const unitId = String(wb?.getId?.() ?? "");
      const doc = docsRef.current.find((d) => d.key === activeKeyRef.current);
      const raw = doc?.pivotRaw ?? doc?.snapshot?.__pivotRaw ?? null;
      const importedNames = raw ? pivotListFromRaw(raw).map((p) => p.name).filter(Boolean) : [];
      const res = await refreshPivot({ unitId, name: defName, importedNames, importedRaw: raw });
      if (res.refreshed.length) markPivotPanelDirty();
      const parts: string[] = [];
      if (res.refreshed.length) parts.push(trf("pivot.toast.refreshed", { n: res.refreshed.length }));
      for (const u of res.unsupported.slice(0, 3)) parts.push(u.name ? `${u.name}：${u.reason}` : u.reason);
      showToast(parts.length ? parts.join("\n") : (res.reason ?? tr("pivot.refresh.noneCreated")));
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
  };
  /** 选中工具条页字段下拉（PV2-5，蓝本 §5.4 画布基础下拉）：改选即应用——
   *  走 applyPivotRespec 既有通道（一个撤销批次）；导入表先过 prepareImportedPivotEdit 的判定表再过户。
   *  多选状态的导入表从这里改选会塌缩成单选编码（写回 pageField@item），Excel 刷新结果一致。 */
  const onPivotBarPageSelect = async (pivotName: string, field: string, value: string) => {
    try {
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      const unitId = String(wb?.getId?.() ?? "");
      const lang = getLang();
      const defs = getPivotDefs(unitId);
      const sel: string | null = value === "" ? null : value;
      let nextSpec: PivotSpec;
      let importedOrigin: ImportedOriginInfo | undefined;
      const def = defs.find((d) => d.spec?.name === pivotName);
      if (def) {
        const sels = { ...(def.spec.filterSelections ?? {}) };
        if (sel === null) delete sels[field];
        else sels[field] = sel;
        nextSpec = { ...def.spec, filterSelections: sels };
      } else {
        const prepared = prepareImportedPivotEdit(pivotName, defs);
        if (!prepared) return;
        const sels = { ...(prepared.spec.filterSelections ?? {}) };
        if (sel === null) delete sels[field];
        else sels[field] = sel;
        nextSpec = { ...prepared.spec, filterSelections: sels };
        importedOrigin = prepared.importedOrigin;
      }
      const r = await withPivotWriteLock(() => applyPivotRespec({ unitId, name: pivotName, nextSpec, lang, ...(importedOrigin ? { importedOrigin } : {}) }));
      if (r.ok) {
        markPivotPanelDirty();
        syncPivotPanelBaseSpec(pivotName);
        showToast(trf("pivot.pv2.applied", { name: r.sheet ?? pivotName, rows: r.rows ?? 0, cols: r.cols ?? 0 }));
      } else {
        showToast(r.reason ?? tr("pivot.modal.errSpec"));
      }
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
  };
  /** ④ 面板数据同步：画布原生操作（排序/筛选）改了登记表 spec 后，把新 spec 推给开着的那张
   *  字段面板做 base——面板下一次实时应用才不会拿旧 base 把画布操作回退掉。 */
  const syncPivotPanelBaseSpec = (pivotName: string) => {
    setPivotPanel((prev) => {
      if (!prev || prev.name !== pivotName) return prev;
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      const unitId = String(wb?.getId?.() ?? "");
      const fresh = getPivotDefs(unitId).find((d) => d.spec?.name === pivotName)?.spec;
      if (!fresh || fresh === prev.baseSpec) return prev;
      return { ...prev, baseSpec: fresh };
    });
  };
  /** ④1 画布排序（2026-12-18）：选中行/列标签格 → 工具条「升序/降序」→ spec.sorts 换档 →
   *  applyPivotRespec 同一重算管线（与②动态刷新、③实时面板共用；一个撤销批次，Ctrl+Z 回一拍）。
   *  已是该方向的排序再点 = 取消回缺省升序（Excel 的切换语义反过来更常要「回到升序」）。 */
  const onPivotBarSort = async (defName: string, field: string, dir: "asc" | "desc") => {
    try {
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      const unitId = String(wb?.getId?.() ?? "");
      const lang = getLang();
      const def = getPivotDefs(unitId).find((d) => d.spec?.name === defName);
      if (!def) return;
      const cur = (def.spec.sorts ?? []).find((s) => s.field === field);
      const nextSorts = [
        ...(def.spec.sorts ?? []).filter((s) => s.field !== field),
        ...(cur?.dir === dir ? [] : [{ field, dir }]),
      ];
      const nextSpec: PivotSpec = { ...def.spec, sorts: nextSorts.length ? nextSorts : undefined };
      const r = await withPivotWriteLock(() => applyPivotRespec({ unitId, name: defName, nextSpec, lang }));
      if (r.ok) {
        markPivotPanelDirty();
        syncPivotPanelBaseSpec(defName);
        showToast(cur?.dir === dir ? trf("pivot.pv2.sortToggleOff", { field }) : dir === "asc" ? trf("pivot.pv2.sortAppliedAsc", { field }) : trf("pivot.pv2.sortAppliedDesc", { field }));
      } else {
        showToast(r.reason ?? tr("pivot.modal.errSpec"));
      }
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
  };
  /** ④2 画布项筛选（2026-12-18）：选中行/列标签格 → 工具条「筛选」→ 值清单勾选 →
   *  spec.fieldFilters[field] 写回 → 同一重算管线。全选 = 删键（无筛选）；至少保留一项。 */
  const onPivotBarLabelFilter = async (defName: string, field: string, selected: string[]) => {
    try {
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      const unitId = String(wb?.getId?.() ?? "");
      const lang = getLang();
      const def = getPivotDefs(unitId).find((d) => d.spec?.name === defName);
      if (!def) return;
      const nextFilters = { ...(def.spec.fieldFilters ?? {}) };
      if (selected.length) nextFilters[field] = selected;
      else delete nextFilters[field];
      const nextSpec: PivotSpec = { ...def.spec, fieldFilters: Object.keys(nextFilters).length ? nextFilters : undefined };
      const r = await withPivotWriteLock(() => applyPivotRespec({ unitId, name: defName, nextSpec, lang }));
      if (r.ok) {
        markPivotPanelDirty();
        syncPivotPanelBaseSpec(defName);
        showToast(trf("pivot.pv2.applied", { name: r.sheet ?? defName, rows: r.rows ?? 0, cols: r.cols ?? 0 }));
      } else {
        showToast(r.reason ?? tr("pivot.modal.errSpec"));
      }
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
  };
  /** 选中工具条注册表（透视 v2 PV2-3 / PV2-4，蓝本 §5.1-B）：透视注册表 =
   *  会话 defs（含导入改档过户的）+ parsePivotsFromRaw(raw) 里 partPath 未被 def 替换的导入表，
   *  与当前选区做 O(表数) 跨度相交判断。800ms 轮询（App 没有选区变化订阅，蓝本 R7 的最省接法，
   *  并入状态栏求和的节拍口径）；导入表的 raw 解析按 raw 对象身份缓存，不每拍重跑。
   *  PV2-5（§5.4）：页字段值格也算这张表的范围——选中的是某个页字段的值格（锚点上方第 1 行、
   *  每字段隔两列）时，工具条上出现该字段的原生下拉（选项：会话表按当前源网格；导入表按缓存共享项）。 */
  const hasSummaryRef = useRef(has("summary"));
  hasSummaryRef.current = has("summary");
  const importedBarCacheRef = useRef<{ raw: any; entries: { name: string; sheetName: string; sheetId: string; r1: number; c1: number; r2: number; c2: number; convertible: boolean; parsed: ParsedPivot }[] }>({ raw: null, entries: [] });
  const pageOptionsCacheRef = useRef<Map<string, { field: string; sel: string | string[] | null; options: string[] }>>(new Map());

  /* ---------- ② 动态刷新（2026-12-18）：源表变更 → 防抖 → 按名单重算（与手动刷新同一管线） ----------
   * 三个闸：
   *  - 值相关 mutation 白名单（列宽/样式/改名等外观变更不触发，大表重算节流）；
   *  - pivotAutoWriteRef：我们自己的透视写链（refreshPivot / 实时面板 / 画布排序筛选）写出的
   *    静态区不再排队下一轮——宿主表与源表同表时会连环自激；
   *  - 稀疏大文件没有透视，直接跳过。
   * 成功静默（数字当场变，不弹提示）；失败只落状态栏一拍，手动入口（工具条/提示条）保持。 */
  const pivotAutoBusyRef = useRef(false);
  const pivotAutoAttachedUnitRef = useRef<string | null>(null);
  const pivotAutoWriteRef = useRef(false);
  // dev-only 调试观测（自动化集成测试用；正式包不读）
  const pivotAutoDebugRef = useRef<{ scheduled: number; runs: number; done: number; errors: string[]; lastTargets: AutoRefreshTargetSet | null; lastSkip?: Record<string, unknown>; busy: boolean }>({ scheduled: 0, runs: 0, done: 0, errors: [], lastTargets: null, busy: false });
  const runPivotAutoRefresh = async (unitId: string, targets: AutoRefreshTargetSet, raw: any) => {
    if (pivotAutoBusyRef.current) return;
    // 调度期间用户切了文档：这次重算作废（names/unitId 是旧文档的，写进当前工作簿会串档）
    const wbNow = (getAPI() as any)?.getActiveWorkbook?.();
    if (!wbNow || String(wbNow.getId?.() ?? "") !== unitId) return;
    pivotAutoBusyRef.current = true;
    pivotAutoWriteRef.current = true;
    pivotAutoDebugRef.current.runs += 1;
    pivotAutoDebugRef.current.busy = true;
    try {
      const importedNames = raw ? pivotListFromRaw(raw).map((p) => p.name).filter(Boolean) : [];
      const res = await refreshPivot({
        unitId,
        names: [...targets.defNames, ...targets.importedNames],
        ...(importedNames.length ? { importedNames } : {}),
        importedRaw: raw,
      });
      if (!res.ok && (res.refreshed.length || res.unsupported.length) && res.reason) {
        setStatus(trf("pivot.autoRefresh.failedStatus", { reason: res.reason }));
      }
    } catch (e: any) {
      pivotAutoDebugRef.current.errors.push(String(e?.message ?? e).slice(0, 200));
    } finally {
      pivotAutoBusyRef.current = false;
      pivotAutoDebugRef.current.busy = false;
      pivotAutoDebugRef.current.done += 1;
      // 写完留一小拍再放开闸，等引擎把这次写的 mutation 回调吐完
      window.setTimeout(() => { pivotAutoWriteRef.current = false; }, 60);
    }
  };
  const schedulePivotAutoRefresh = (subUnitId: string, commandId: string) => {
    const dbg = pivotAutoDebugRef.current;
    const skip = (why: string): void => {
      dbg.lastSkip = { commandId, why, writeRef: pivotAutoWriteRef.current, busy: pivotAutoBusyRef.current };
    };
    if (!PIVOT_AUTO_VALUE_MUTATION_RX.test(commandId)) { skip("whitelist"); return; }
    if (pivotAutoWriteRef.current || pivotAutoBusyRef.current) { skip("writing"); return; }
    const doc = docsRef.current.find((d) => d.key === activeKeyRef.current);
    if (!doc || doc.sparse || !hasSummaryRef.current) { skip(`doc:${!!doc}/sparse:${!!doc?.sparse}/summary:${hasSummaryRef.current}`); return; }
    try {
      const wb = (getAPI() as any)?.getActiveWorkbook?.();
      if (!wb) { skip("no-wb"); return; }
      const sheet = subUnitId ? wb.getSheetBySheetId?.(subUnitId) : wb.getActiveSheet?.();
      const sheetName = String(sheet?.getSheetName?.() ?? "");
      if (!sheetName) { skip("no-sheet"); return; }
      const unitId = String(wb.getId?.() ?? "");
      const defs = unitId ? getPivotDefs(unitId) : [];
      const raw = doc.pivotRaw ?? doc.snapshot?.__pivotRaw ?? null;
      const sessionNames = new Set(defs.map((d) => d.spec?.name ?? ""));
      const sheetIds = (raw as { sheetIds?: Record<string, string> } | null | undefined)?.sheetIds ?? {};
      const importedEntries = raw
        ? parsePivotsFromRaw(raw)
            .filter((p) => p.name && !sessionNames.has(p.name))
            .map((p) => ({ name: p.name, sourceSheet: p.source?.sheet ?? "", sourceSheetId: String(sheetIds[p.source?.sheet ?? ""] ?? "") }))
        : [];
      const targets = collectAutoRefreshTargets(subUnitId, sheetName, defs, importedEntries);
      if (!targets.defNames.length && !targets.importedNames.length) {
        skip(`no-targets:defs=${defs.length} sheet="${sheetName}" srcs=${defs.map((d) => `${d.spec?.name}@${d.spec?.source?.sheet}`).join(",")}`);
        return;
      }
      pivotAutoDebugRef.current.scheduled += 1;
      pivotAutoDebugRef.current.lastTargets = targets;
      if (pivotAutoTimerRef.current !== null) window.clearTimeout(pivotAutoTimerRef.current);
      const rawSnapshot = raw;
      pivotAutoTimerRef.current = window.setTimeout(() => {
        pivotAutoTimerRef.current = null;
        void runPivotAutoRefresh(unitId, targets, rawSnapshot);
      }, PIVOT_AUTO_REFRESH_DEBOUNCE_MS);
    } catch { /* 引擎未就绪：本轮不排 */ }
  };

  useEffect(() => {
    const tick = () => {
      try {
        const doc = docsRef.current.find((d) => d.key === activeKeyRef.current);
        const wb = (getAPI() as any)?.getActiveWorkbook?.();
        // ② 动态刷新的第二条挂载线：app 级命令服务在连续多文档（disposeUnit/createWorkbook）
        // 之后会漏派发新 unit 的 mutation（e2e 实测），unit 级 commandService 是可靠派发点——
        // 活动 workbook 换人时补挂一个（每 unit 一次；重复调度被防抖定时器天然合并）。
        const wbUnitId = String(wb?.getId?.() ?? "");
        if (wb && wbUnitId && pivotAutoAttachedUnitRef.current !== wbUnitId) {
          const wbSvc = (wb as any)._commandService;
          if (wbSvc?.onCommandExecuted) {
            pivotAutoAttachedUnitRef.current = wbUnitId;
            try {
              wbSvc.onCommandExecuted((commandInfo: any) => {
                if (commandInfo?.type === 2) schedulePivotAutoRefresh(String(commandInfo?.params?.subUnitId ?? ""), String(commandInfo?.id ?? ""));
              });
            } catch { /* 挂不上就靠 app 级监听 */ }
          }
        }
        const sheet = wb?.getActiveSheet?.();
        let hit: string | null = null;
        let hitOrigin: "created" | "imported" = "created";
        let hitConvertible = false;
        let hitPage: { field: string; sel: string | string[] | null; options: string[] } | undefined;
        let hitLabel: { zone: "row" | "col"; field: string } | undefined;
        if (hasSummaryRef.current && doc && !doc.sparse && wb && sheet) {
          const unitId = String(wb.getId?.() ?? "");
          const defs = unitId ? getPivotDefs(unitId) : [];
          const sheetName = String(sheet.getSheetName?.() ?? "");
          const sheetId = String(sheet.getSheetId?.() ?? "");
          const rr = sheet.getSelection?.()?.getActiveRange?.()?.getRange?.() ?? null;
          if (rr) {
            const selR1 = Number(rr.startRow), selR2 = Number(rr.endRow);
            const selC1 = Number(rr.startColumn), selC2 = Number(rr.endColumn);
            const hitTest = (r1: number, c1: number, r2: number, c2: number) => selR1 <= r2 && selR2 >= r1 && selC1 <= c2 && selC2 >= c1;
            // 会话 defs（含导入改档的——过户后按 spec 走会话形态）。
            // PV2-5（§5.4）：带页字段的表，锚点上方两行（页字段行+空行）也算这张表的范围——
            // 选区落进页行同样浮现工具条；下拉只在选中的是页字段「值格」时出现。
            for (const def of defs) {
              const spec = def?.spec;
              if (!spec?.host?.cell || !(def.rows && def.cols)) continue;
              if (sheetName !== spec.host.sheet && (!def.hostSheetId || sheetId !== def.hostSheetId)) continue;
              try {
                const anchor = parseCellRef(spec.host.cell);
                const r1 = anchor.row - 1, c1 = anchor.col - 1;
                const r2 = r1 + def.rows - 1, c2 = c1 + def.cols - 1;
                const filters = spec.filters ?? [];
                // 页字段值格（页行那排的偶数格）
                let pageIdx = -1;
                for (let i = 0; i < filters.length; i++) {
                  const pr = r1 - 2, pc = c1 + 1 + 2 * i;
                  if (hitTest(pr, pc, pr, pc)) { pageIdx = i; break; }
                }
                const inTable = hitTest(r1, c1, r2, c2);
                const inPageStrip = filters.length > 0 && selR1 >= r1 - 2 && selR1 <= r1 - 1;
                if (!inTable && !inPageStrip) continue;
                hit = spec.name;
                hitOrigin = "created";
                // ④ 行/列标签格 → 排序/筛选目标字段：行标签靠 def.layout.body 的层级映射
                //（缩进列合并布局，列位置对不上字段；层级在 def 里每次渲染都更新着），
                // 列标签只在单列字段时给（多列字段表头是「A / B」连写格，不猜）。
                const ly = def.layout;
                if (ly && ly.rows === def.rows && ly.cols === def.cols) {
                  const rr = selR1 - r1;
                  const cc = selC1 - c1;
                  if (cc === 0 && rr >= ly.headerRows && rr < ly.rows) {
                    const b = ly.body[rr - ly.headerRows];
                    if (b && b.kind !== "grandTotal" && spec.rows[b.level]) {
                      hitLabel = { zone: "row", field: spec.rows[b.level] };
                    }
                  } else if (spec.cols.length === 1 && ly.headerRows >= 2 && rr === 1 && cc >= 1 && (ly.colLabels[cc - 1]?.length ?? 0) > 0) {
                    hitLabel = { zone: "col", field: spec.cols[0] };
                  }
                }
                if (pageIdx >= 0) {
                  const f = filters[pageIdx];
                  const cacheKey = `${unitId}|${spec.name}|${f}`;
                  let meta = pageOptionsCacheRef.current.get(cacheKey);
                  if (!meta || JSON.stringify(meta.sel) !== JSON.stringify(spec.filterSelections?.[f] ?? null)) {
                    let options: string[] = [];
                    try {
                      const grid = readPivotSourceGrid(wb, spec.source, getLang()).grid;
                      const col = pivotFieldNames(grid).indexOf(f);
                      options = col >= 0 ? pivotAxisLabels(grid, col, { lang: getLang() }) : [];
                    } catch { options = []; }
                    meta = { field: f, sel: spec.filterSelections?.[f] ?? null, options };
                    pageOptionsCacheRef.current.set(cacheKey, meta);
                  }
                  hitPage = meta;
                }
                break;
              } catch { /* 非法锚点跳过 */ }
            }
            // 导入表（PV2-4，蓝本 §5.1-B）：partPath 未被 def 替换的才进注册表（过户的不重复出现）
            if (!hit) {
              const raw = doc.pivotRaw ?? doc.snapshot?.__pivotRaw ?? null;
              const cache = importedBarCacheRef.current;
              if (cache.raw !== raw) {
                const sessionNames = new Set(defs.map((d) => d.spec?.name ?? ""));
                const entries: typeof cache.entries = [];
                for (const p of raw ? parsePivotsFromRaw(raw) : []) {
                  if (!p.name || sessionNames.has(p.name)) continue;
                  const span = p.locationRef ? parseA1Span(p.locationRef) : null;
                  if (!span) continue;
                  const hid = p.hostSheetId ?? (raw as any)?.sheetIds?.[p.hostSheet];
                  entries.push({
                    name: p.name,
                    sheetName: p.hostSheet,
                    sheetId: String(hid ?? ""),
                    r1: span.row1 - 1, c1: span.col1 - 1,
                    r2: span.row2 - 1, c2: span.col2 - 1,
                    convertible: convertImportedPivot(p, { lang: getLang() }).ok,
                    parsed: p,
                  });
                }
                importedBarCacheRef.current = { raw, entries };
              }
              for (const e of importedBarCacheRef.current.entries) {
                if (sheetName !== e.sheetName && (!e.sheetId || sheetId !== e.sheetId)) continue;
                const p = e.parsed;
                const hasPage = (p.filters ?? []).length > 0;
                const inPageStrip = hasPage && selR1 >= e.r1 - 2 && selR1 <= e.r1 - 1;
                if (!hitTest(e.r1, e.c1, e.r2, e.c2) && !inPageStrip) continue;
                hit = e.name;
                hitOrigin = "imported";
                hitConvertible = e.convertible;
                // PV2-5：选中的是页字段值格（页行那排的偶数格）→ 下拉（选项来自缓存共享项，探针口径）
                const blank = tr("pivot.blankLabel");
                for (let i = 0; i < (p.filters ?? []).length; i++) {
                  const pr = e.r1 - 2, pc = e.c1 + 1 + 2 * i;
                  if (!hitTest(pr, pc, pr, pc)) continue;
                  const info = p.filterFields[i];
                  if (!info) break;
                  const labels = (p.cacheSharedItems?.[info.index] ?? []).map((it) => pivotSharedItemText(it, blank));
                  const resolved = resolvePageFieldSelection(p, info, i, blank);
                  hitPage = {
                    field: p.filters[i],
                    sel: "sel" in resolved ? resolved.sel : null,
                    options: labels,
                  };
                  break;
                }
                break;
              }
            }
          }
        }
        const pageKey = hitPage ? `${hitPage.field}|${JSON.stringify(hitPage.sel)}|${hitPage.options.length}` : "";
        const labelKey = hitLabel ? `${hitLabel.zone}|${hitLabel.field}` : "";
        setPivotBar((prev) => {
          const prevKey = prev?.page ? `${prev.page.field}|${JSON.stringify(prev.page.sel)}|${prev.page.options.length}` : "";
          const prevLabelKey = prev?.label ? `${prev.label.zone}|${prev.label.field}` : "";
          const same = prev && hit && prev.name === hit && prev.origin === hitOrigin && prev.convertible === hitConvertible && prevKey === pageKey && prevLabelKey === labelKey;
          if (same) return prev;
          return hit ? { name: hit, origin: hitOrigin, convertible: hitConvertible, ...(hitPage ? { page: hitPage } : {}), ...(hitLabel ? { label: hitLabel } : {}) } : null;
        });
      } catch { /* 引擎未就绪：本轮不更新 */ }
    };
    tick();
    const iv = setInterval(tick, 800);
    return () => clearInterval(iv);
  }, [activeKeyRef, docsRef]);
  /** 本次保存包含会话内创建的透视表：保存成功后用输出文件重新提取的透视元数据收尾，并清掉对应的会话定义。
   *  PV2-4（蓝本 §3.2 R17）：保存时被丢弃的定义（撤销联动 / 源变化）经回执透出，不再静默。
   *  Y5（验收 2026-12-17）：丢弃原因不再在这里直接 toast——showToast 单槽，同一次保存的收尾
   *  toast（已下载 / 已保存）在同一同步块里紧跟而来会把它顶掉；改为随回执带出，由调用方并进
   *  收尾那条（或在中止路径单独弹）。attach-failed / self-check-failed 带引擎原因文本。 */
  const applyCreatedPivotSaveResult = (key: string, snapForSave: any, extra: Partial<Doc>) => {
    const defs: any[] = Array.isArray(snapForSave?.__pivotDefs) ? snapForSave.__pivotDefs : [];
    if (!defs.length) return { applied: false, count: 0, sheets: [] as string[], pivotsInfo: null as any, dropMessages: [] as string[] };
    const unitId = String(snapForSave.__pivotUnitId ?? snapForSave.id ?? "");
    const out = consumePivotSaveOutput(unitId);
    const names = defs.map((d) => d?.spec?.name).filter((n: any): n is string => typeof n === "string" && n.length > 0);
    if (unitId) clearPivotDefs(unitId, names.length ? names : undefined);
    const dropMessages: string[] = [];
    for (const d of (out?.droppedDefs ?? []).slice(0, 3)) {
      const detail = d.reason.includes(":") ? d.reason.slice(d.reason.indexOf(":") + 1).trim() : "";
      dropMessages.push(d.origin === "imported"
        ? trf("pivot.pv2.dropRespec", { name: d.name })
        : detail
          ? trf("pivot.pv2.dropDefReason", { name: d.name, reason: detail })
          : trf("pivot.pv2.dropDef", { name: d.name }));
    }
    const { __pivotDefs: _pd, __pivotUnitId: _pu, __pivotRaw: _pr, __pivotEdited: _pe, ...snapBase } = snapForSave;
    if (out && out.raw && out.count > 0) {
      const pivotsInfo: any = { count: out.count, sheets: out.sheets, ...(out.extras?.length ? { extras: out.extras } : {}) };
      patchDoc(key, {
        ...extra,
        snapshot: { ...snapBase, __pivots: pivotsInfo, __pivotRaw: out.raw },
        pivotCount: out.count,
        pivotSheets: out.sheets,
        pivotRaw: out.raw,
      });
      return { applied: true, count: out.count, sheets: out.sheets as string[], pivotsInfo, dropMessages };
    }
    // 输出里没有透视表（例如定义因撤销联动被静默丢弃 / 无可用源表）：清掉文档透视状态
    patchDoc(key, { ...extra, snapshot: snapBase, pivotCount: 0, pivotSheets: [], pivotRaw: undefined });
    return { applied: true, count: 0, sheets: [] as string[], pivotsInfo: null as any, dropMessages };
  };
  const addDoc = async (snap: any, fileName: string, ref: FileRef | null) => {
    logEvent({ type: "file.open", actor: "user", action: tr("app.tip.openWorkbook"), doc: fileName, detail: ref?.path ? "path" : ref ? "handle" : "memory" });
    let existing: Doc | undefined;
    for (const d of docsRef.current) {
      if (ref?.path && d.ref?.path === ref.path) { existing = d; break; }
      if (ref?.handle && d.ref?.handle) {
        try {
          const same = await (ref.handle as any).isSameEntry?.(d.ref.handle);
          if (same) { existing = d; break; }
        } catch { /* 某些句柄不支持比较，继续 */ }
      }
    }
    if (existing) { await captureActive(); await switchDoc(existing.key); return; }
    await captureActive();
    const uniqueName = dedupeName(fileName, ref);
    const pivotCount = Number(snap?.__pivots?.count ?? 0);
    const doc: Doc = { key: docKeyFor(ref), name: uniqueName, ref, snapshot: snap, dirty: false, pivotCount, pivotSheets: snap?.__pivots?.sheets ?? [], pivotRaw: snap?.__pivotRaw, sparse: snap?.__sparse };
    syncDocs([...docsRef.current, doc]);
    applyDoc(doc);
  };

  /** 写回时发现文件被别的程序改过：暂停该文档的自动保存，醒目提示一次，并询问是否覆盖。
   *  返回 "written" 表示用户确认后已强制写入（调用方继续把它当成保存成功）；"cancelled" 表示不覆盖。 */
  const resolveFileChanged = async (key: string, ref: FileRef, snap: any, err: any): Promise<"written" | "cancelled"> => {
    saveBlockedRef.current.add(key);
    const reason = err?.message ?? tr("app.err.fileChangedExternally");
    showToast(trf("app.toast.saveCancelled", { msg: reason }));
    if (!(await appConfirm(trf("app.confirm.overwriteFile", { msg: reason }), { danger: true }))) {
      setStatus("k:app.status.unsaved");
      return "cancelled";
    }
    await writeFileRef(ref, snap, { force: true });
    saveBlockedRef.current.delete(key);
    return "written";
  };

  /** 保存前先结束单元格编辑，把正在输入的文字提交进表格（Univer 1.4 FWorkbook.endEditingAsync） */
  const commitEditorForSave = async () => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook?.();
      if (!wb?.isCellEditing?.()) return;
      await wb.endEditingAsync?.(true);
      await new Promise((r) => window.setTimeout(r, 50));
    } catch { /* 没有编辑器服务时按原流程保存 */ }
  };

  const doSave = useCallback(async (silent = false) => {
    logEvent({ type: "file.save", actor: "system", action: silent ? tr("app.status.autosaving") : tr("app.status.saving") });
    const key = activeKeyRef.current;
    const doc = docsRef.current.find((d) => d.key === key);
    if (!doc) return;
    const oldIdentity = docIdentityRef.current.get(key) ?? null;
    // 只在手动保存时提交编辑器：自动保存每 15 秒一次，强制 endEditing 会把正在输入（尤其输入法拼写中）的文字
    // 半截提交并打断编辑；自动保存跳过编辑器里的未提交内容，等用户回车后按普通编辑再存
    if (!silent) await commitEditorForSave();
    if (doc.sparse) { await saveSparseDoc(doc, silent); return; }
    // 文件被外部改过且用户还没决定：先停掉自动保存；手动保存允许再试一次
    if (silent && saveBlockedRef.current.has(key)) return;
    if (!silent) saveBlockedRef.current.delete(key);
    if (saveLocksRef.current.has(key)) {
      if (!silent) showToast(tr("app.toast.saveInProgress"));
      return; // 同一文档不并发写
    }
    saveLocksRef.current.add(key);
    try {
      const seq0 = editSeqRef.current;
      const snap = await getSnapshot();
      if (!snap) {
        setStatus("k:app.status.saveFailed");
        if (!silent) showToast(tr("app.err.saveFailedNoSnapshot"));
        else if (!autoSaveFailWarnedRef.current.has(key)) {
          autoSaveFailWarnedRef.current.add(key);
          showToast(trf("app.toast.autoSaveFailed", { msg: tr("app.err.saveFailedNoSnapshot") }));
        }
        return;
      }
      const edited = !!doc.dirty;
      // PV2-4 摘旧接新（蓝本 §3.4）：导入表改档的 def 先做预检并把旧部件从 raw 里摘掉（不可变新对象）；
      // 预检过的计划在摘旧后的集合上算，确认框不会把被替换的旧表算进剔除清单。
      // 预检不过的 def（如改档后撤销了静态区）：不摘旧表、从注册表移除、透出原因——文件保留原表。
      const saveUnitId = String((getAPI() as any)?.getActiveWorkbook?.()?.getId?.() ?? snap.__pivotUnitId ?? snap.id ?? "");
      const droppedImported = dropReplacedImportedTables(snap, doc.pivotRaw, getPivotDefs(saveUnitId));
      // Y5：摘旧预检不过的原因不再立即 toast（会被后面的收尾 toast 顶掉）——攒起来并进收尾
      // 那条；确认框取消 / 静默中止的路径在 abort 处单独弹。
      const dropNotes: string[] = [];
      if (droppedImported.failed.length && saveUnitId) {
        clearPivotDefs(saveUnitId, droppedImported.failed.map((f) => f.name));
        // 保存快照里也摘掉（getSnapshot 注入的 __pivotDefs 是注册表的深克隆）：attach 不再重试、回执不重复报
        const failedNames = new Set(droppedImported.failed.map((f) => f.name));
        if (Array.isArray(snap.__pivotDefs)) snap.__pivotDefs = snap.__pivotDefs.filter((d: any) => !failedNames.has(d?.spec?.name ?? ""));
        for (const f of droppedImported.failed.slice(0, 3)) {
          dropNotes.push(f.reason === "host-header-mismatch" || f.reason === "area-mismatch" || f.reason === "invalid-def" || f.reason.startsWith("render-failed:")
            ? trf("pivot.pv2.dropRespec", { name: f.name })
            : trf("pivot.pv2.dropRespecKeep", { name: f.name }));
        }
      }
      const decision = decidePivotPreservation(doc, snap, edited, droppedImported.raw);
      const preservePivot = decision.preserve;
      if (!(await confirmPivotLoss(doc, silent, preservePivot, decision.dropReasons))) {
        if (dropNotes.length && key === activeKeyRef.current) showToast(dropNotes.join("；"));
        if (!silent) setStatus("k:app.status.unsaved");
        return;
      }
      const { __pivotRaw: _ignoredPivotRaw, ...snapWithoutPivot } = snap;
      const snapForSave = preservePivot
        ? { ...snapWithoutPivot, __pivotRaw: droppedImported.replaced.length ? droppedImported.raw : doc.pivotRaw, __pivotEdited: edited }
        : snapWithoutPivot;
      const ref = doc.ref;
      // CSV 只能承载一张表；多表时静默自动保存会每 15s 报错，直接跳过
      if (ref && isCsvRef(ref) && snapshotSheetCount(snap) > 1) {
        if (!silent) showToast(tr("app.err.csvSingleSheet"));
        else saveBackup(snap, doc.name).catch(() => {});
        return;
      }
      if (ref && (ref.path || ref.handle)) {
        try {
          await writeFileRef(ref, snapForSave);
        } catch (e: any) {
          if (e?.code !== FILE_CHANGED_CODE) throw e;
          if (await resolveFileChanged(key, ref, snapForSave, e) === "cancelled") return;
        }
        // 写盘期间又有新编辑：不能标成已保存，也不清崩溃备份；静默自动保存稍后再写一次
        const newEdits = editSeqRef.current !== seq0;
        const pv = applyPivotSaveResult(key, doc, decision, snapWithoutPivot, snapForSave, { dirty: newEdits });
        const created = applyCreatedPivotSaveResult(key, snapForSave, { dirty: newEdits });
        autoSaveFailWarnedRef.current.delete(key);
        void indexPagesForSavedFile(key, snap, oldIdentity);
        if (key === activeKeyRef.current) {
          refreshPivotNoticeAfterSave(doc.name, doc, pv, decision);
          if (created.applied) {
            if (!created.count || !created.pivotsInfo) setPivotNotice(null);
            else setPivotNotice({ name: doc.name, count: created.count, sheets: created.sheets, extras: created.pivotsInfo.extras ?? [] });
          }
          if (newEdits) {
            dirtyRef.current = true; setDirty(true);
            setStatus("k:app.status.unsaved");
            if (silent) window.setTimeout(() => { void doSaveRef.current(true); }, 1500);
          } else {
            dirtyRef.current = false; setDirty(false);
            clearBackup().catch(() => {});
            setStatus(trf("app.status.savedAt", { time: new Date().toLocaleTimeString(getLang(), { hour12: false }) }));
            const keptAny = pv.kept || (created.applied && created.count > 0);
            // Y5：丢弃原因并进收尾 toast（单槽，分开弹会被顶掉）；没有原因时静默自动保存不弹
            if (!pv.selfCheckFailed) {
              const notes = [...dropNotes, ...(created.dropMessages ?? [])];
              if (notes.length) showToast(composeSaveToast(keptAny ? tr("app.toast.savedPivotKept") : tr("app.status.saved"), notes));
              else if (!silent) showToast(keptAny ? tr("app.toast.savedPivotKept") : tr("app.status.saved"));
            }
          }
        }
      } else {
        const r = await saveAsNew(snapForSave, doc.name);
        if (r?.kind === "saved") {
          const newEdits = editSeqRef.current !== seq0;
          const pv = applyPivotSaveResult(key, doc, decision, snapWithoutPivot, snapForSave, { name: r.name, ref: r.ref, dirty: newEdits });
          const created = applyCreatedPivotSaveResult(key, snapForSave, { name: r.name, ref: r.ref, dirty: newEdits });
          autoSaveFailWarnedRef.current.delete(key);
          void indexPagesForSavedFile(key, snap, oldIdentity);
          if (key === activeKeyRef.current) {
            nameRef.current = r.name;
            refreshPivotNoticeAfterSave(r.name, doc, pv, decision);
            if (created.applied) {
              if (!created.count || !created.pivotsInfo) setPivotNotice(null);
              else setPivotNotice({ name: r.name, count: created.count, sheets: created.sheets, extras: created.pivotsInfo.extras ?? [] });
            }
            if (newEdits) {
              dirtyRef.current = true; setDirty(true);
              setStatus("k:app.status.unsaved");
              if (silent) window.setTimeout(() => { void doSaveRef.current(true); }, 1500);
            } else {
              dirtyRef.current = false; setDirty(false);
              setStatus("k:app.toast.savedAs");
              clearBackup().catch(() => {});
              // Y5：另存分支本没有收尾 toast——丢弃原因单独弹（此前在这里弹了也不会被顶，保持可见）
              const notes = [...dropNotes, ...(created.dropMessages ?? [])];
              if (notes.length && key === activeKeyRef.current) showToast(notes.join("；"));
            }
          }
          await addRecent(r.name, r.ref);
          refreshRecents();
        } else if (r?.kind === "downloaded") {
          const report = consumePivotSaveReport();
          const created = applyCreatedPivotSaveResult(key, snapForSave, {});
          const notes = [...dropNotes, ...(created.dropMessages ?? [])];
          if (report?.selfCheckFailed?.length) {
            patchDoc(key, { snapshot: snapWithoutPivot, pivotCount: 0, pivotSheets: [], pivotRaw: undefined });
            if (key === activeKeyRef.current) setPivotNotice(null);
            showToast(trf("app.toast.pivotSelfCheckFailed", { reasons: report.selfCheckFailed.slice(0, 3).join("；") }));
          } else if (created.applied && created.count > 0) {
            if (key === activeKeyRef.current && created.pivotsInfo) setPivotNotice({ name: doc.name, count: created.count, sheets: created.sheets, extras: created.pivotsInfo.extras ?? [] });
            // Y5：丢弃原因并进「已下载」那条（单槽，分开弹会被顶掉）
            if (notes.length) showToast(composeSaveToast(tr("app.toast.savedPivotKept"), notes));
            else if (!silent) showToast(tr("app.toast.savedPivotKept"));
          } else if (notes.length) {
            showToast(composeSaveToast(trf("app.toast.downloadedOne", { name: r.name }), notes));
          } else if (!silent) showToast(trf("app.toast.downloadedOne", { name: r.name }));
        }
      }
    } catch (e: any) {
      setStatus("k:app.status.saveFailed");
      if (!silent) showToast(tr("app.err.saveFailed") + (e?.message ?? e));
      else if (!autoSaveFailWarnedRef.current.has(key)) {
        autoSaveFailWarnedRef.current.add(key);
        showToast(trf("app.toast.autoSaveFailed", { msg: e?.message ?? String(e) }));
      }
    } finally {
      saveLocksRef.current.delete(key);
    }
  }, [getSnapshot, showToast]);
  doSaveRef.current = doSave;

  const refreshRecents = useCallback(() => { listRecents().then(setRecents).catch(() => {}); }, []);

  /** 会话恢复点写入的序号：慢的一次可能在新的一次之后才提交，用序号丢弃过期结果 */
  const sessionSeqRef = useRef(0);
  /** 把当前打开的标签保存到 IndexedDB，刷新后恢复 */
  const persistSession = useCallback(async () => {
    try {
      const seq = ++sessionSeqRef.current;
      if (!sessionReadyRef.current) return;
      if (!docsRef.current.length) return;
      const activeKey = activeKeyRef.current;
      const activeDoc = docsRef.current.find((d) => d.key === activeKey);
      // 大文档 / 稀疏文档本身不写进会话恢复点（快照太大），但不再因此丢掉其它标签的会话；
      // 它们也不会被 LRU 释放，直接跳过即可，同时避免为它重建整本快照。
      const activeSnap = activeDoc && !activeDoc.sparse && !isLargeDoc(activeDoc) ? await getSnapshot() : null;
      if (seq !== sessionSeqRef.current) return; // 期间又发起了新的一次：这次的结果已过期
      const list: SessionDoc[] = [];
      for (let i = 0; i < docsRef.current.length; i++) {
        const d = docsRef.current[i];
        let raw = d.key === activeKey && activeSnap ? activeSnap : d.snapshot;
        // 被 LRU 释放的快照从缓存取回；上限与会话恢复保留的标签数一致
        if (!raw && d.evicted && i < SESSION_MAX_DOCS) raw = await loadCachedSnapshot(d.key);
        const pcount = d.pivotCount ?? d.snapshot?.__pivots?.count ?? 0;
        const snap = raw && (pcount || d.pivotRaw)
          ? { ...raw, ...(pcount ? { __pivots: d.snapshot?.__pivots ?? { count: pcount, sheets: d.pivotSheets ?? [] } } : {}), ...(d.pivotRaw ? { __pivotRaw: d.pivotRaw } : {}) }
          : raw;
        // 大文档/稀疏文档也交给 saveSession 规划：它只跳过放不下的那一个，并通过 skippedKeys 告诉我们
        const docDirty = d.key === activeKey ? dirtyRef.current : d.dirty;
        // 快照太大但文件在磁盘上、且没有未保存修改：不存快照，只记路径，恢复时重新打开
        const keepByPath = !docDirty && !d.evicted && !d.sparse && !isLargeDoc(d) && !!d.ref?.path
          && !pcount && !d.pivotRaw
          && (!snap || sessionSnapshotTooLarge(snap));
        if (keepByPath) {
          list.push({ name: d.name, ref: d.ref, snapshot: null, dirty: false, key: d.key, reopen: "path" });
          continue;
        }
        // 只改了页面这件事也记进恢复点：刷新后 pagesOnlyDirtyRef 是空的，不记的话关闭标签会多弹一次确认
        list.push({ name: d.name, ref: d.ref, snapshot: snap, dirty: docDirty, key: d.key, pagesOnly: !!docDirty && pagesOnlyDirtyRef.current.has(d.key) });
      }
      if (seq !== sessionSeqRef.current) return; // 构造 list 时可能又 await 过缓存读取
      const activeName = docsRef.current.find((d) => d.key === activeKey)?.name;
      // 快照过大时跳过（避免拖慢 IndexedDB）
      try {
        const saved = await saveSession(list, activeName);
        const skippedKeys = Array.isArray(saved.skippedKeys) ? saved.skippedKeys : [];
        if (saved.skipped && !sessionSizeWarnedRef.current) {
          sessionSizeWarnedRef.current = true;
          showToast(trf("app.toast.snapshotTooLarge", { extra: saved.saved > 0 ? trf("app.toast.restSaved", { n: saved.saved }) : "" }));
        } else if (skippedKeys.length) {
          if (!sessionSizeWarnedRef.current) {
            sessionSizeWarnedRef.current = true;
            const names = skippedKeys.map((k) => docsRef.current.find((d) => d.key === k)?.name).filter(Boolean) as string[];
            const label = names.length ? trf("app.label.namesInParens", { names: names.slice(0, 3).join(tr("common.listSeparator")), more: names.length > 3 ? tr("app.label.andMore") : "" }) : "";
            showToast(trf("app.toast.someSnapshotsTooLarge", { bad: skippedKeys.length, extra: label, good: saved.saved }));
          }
        } else if (saved.total > saved.saved && !sessionWarnedRef.current) {
          sessionWarnedRef.current = true;
          showToast(trf("app.toast.sessionTabLimit", { max: saved.saved, rest: saved.total - saved.saved }));
        }
      } catch {
        // 恢复点没写进去：上一次的恢复点还在，但刷新后恢复的不是现在的标签，要让人知道
        if (!sessionSaveFailWarnedRef.current) {
          sessionSaveFailWarnedRef.current = true;
          showToast(tr("app.toast.restorePointFailed"));
        }
      }
    } catch { /* ignore */ }
  }, [getSnapshot, showToast]);

  /** 给关闭流程用的稳定引用：关窗时要强制写一次恢复点，不能依赖 effect 防抖 */
  const persistSessionRef = useRef<() => Promise<void>>(async () => {});
  persistSessionRef.current = persistSession;

  const sessionReadyRef = useRef(false);
  useEffect(() => {
    if (!initedRef.current) return;
    // 防抖落盘；不做长节流，避免关闭/新开标签后最后一次变更丢失
    const t = window.setTimeout(() => { void persistSession(); }, 1200);
    return () => window.clearTimeout(t);
  }, [docs, activeKey, groupVersion, persistSession]);

  /* 桌面版：系统交来的文件（访达「打开方式」/ 双击关联文件 / 拖到应用图标上）。路径在 Rust 里排队（src-tauri/src/lib.rs 的 OpenQueue），
   *  这里只负责取：启动恢复完成后取一次（冷启动时 Rust 的事件发得早，前端还没在听），之后每收到一次 sheetpi://open-requested 再取一次。
   *  恢复完成之前不取——那时加进来的标签会被恢复出来的标签覆盖。 */
  const openFromSystemRef = useRef<(paths: string[]) => Promise<void>>(async () => {});
  const openingChainRef = useRef<Promise<void>>(Promise.resolve());
  const takeSystemOpenFiles = useCallback(async () => {
    if (!sessionReadyRef.current) return;
    let paths: string[] = [];
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      paths = await invoke<string[]>("sheetpi_take_open_paths");
    } catch {
      return; // 非桌面环境或接口不可用
    }
    if (!paths.length) return;
    // 排队执行：启动时的那一次和事件触发的另一次撞在一起时，不交错打开
    openingChainRef.current = openingChainRef.current.then(() => openFromSystemRef.current(paths)).catch(() => {});
  }, []);

  /* 初始化 Univer */
  useEffect(() => {
    if (initedRef.current || !containerRef.current) return;
    initedRef.current = true;
    const api = initUniver(containerRef.current);
    markLoading(true);
    api.createWorkbook(blankSnapshot());

    // 刷新后恢复上次打开的标签
    loadSession().then(async (sess) => {
      sessionReadyRef.current = true;
      if (!sess?.docs?.length) return;
      const restored: Doc[] = sess.docs
        // 大表只存了路径（reopen: "path"）：先建一个空标签，恢复时按路径重新打开，不读整表快照
        .filter((x) => x?.snapshot || (x?.reopen === "path" && x.ref?.path))
        .map((x) => {
          const key = docKeyFor(x.ref);
          // 上次刷新前只改了页面：页面已经单独落盘，恢复后仍然算“只改了页面”
          if (x.dirty && x.pagesOnly) pagesOnlyDirtyRef.current.add(key);
          return {
            key,
            name: x.name,
            ref: x.ref ?? null,
            snapshot: x.snapshot ?? null,
            dirty: !!x.dirty,
            pivotCount: Number(x.snapshot?.__pivots?.count ?? 0),
            pivotSheets: x.snapshot?.__pivots?.sheets ?? [],
            pivotRaw: x.snapshot?.__pivotRaw,
          };
        });
      if (!restored.length) return;
      syncDocs(restored);
      const target = restored.find((d) => d.name === sess.activeName) ?? restored[0];
      const loaded = target.snapshot ? target : await ensureDocLoaded(target.key);
      if (loaded) applyDoc(loaded);
      else {
        // 当前标签按路径也打不开（文件被移走、过大等）：退到第一个有快照的标签，别把界面停在空白工作簿
        const fallback = docsRef.current.find((d) => !!d.snapshot);
        if (fallback) applyDoc(fallback);
      }
      showToast(trf("app.toast.restoredTabs", { n: restored.length }));
    }).catch(() => { sessionReadyRef.current = true; })
      // 上次的标签都恢复完了，再打开系统这次交来的文件（冷启动时它们已经在 Rust 里排着队）
      .finally(() => { void takeSystemOpenFiles(); });
    refreshRecents();
    getBackup().then((b) => {
      if (!b) return;
      // 旧版本可能在空白工作簿上留下备份；空白备份不再打扰用户
      if (!snapshotHasContent(b.snapshot)) { void clearBackup().catch(() => {}); return; }
      setBackupOffer({ name: b.name, ts: b.ts });
    }).catch(() => {});

    const cmdService = (api as any)._commandService;
    if (cmdService?.onCommandExecuted) {
      cmdService.onCommandExecuted((commandInfo: any) => {
        // 主题切换时给每张表写的默认字色不是用户的文档修改
        if (themeStyleApplyingRef.current) return;
        // 下面两种变更不是对文档内容的修改：
        //  · doc.mutation.rich-text-editing 是单元格编辑器同步内容，点选单元格、切换工作表都会触发；
        //  · formula.mutation.set-formula-calculation-* 是重算通知，可能晚于真正的修改单独出现。
        // 真正的修改（设值、改样式、插删行列、改列宽、隐藏工作表等）各有自己的 sheet.mutation.*，不受影响。
        const commandId = String(commandInfo?.id ?? "");
        if (commandId === "doc.mutation.rich-text-editing" || commandId.startsWith("formula.mutation.set-formula-calculation-")) return;
        if (themeStyleApplyingRef.current) return;
        if (commandInfo?.type === 2 /* MUTATION */ && loadingRef.current) {
          if (userEditRef.current) markUserEdited();
          markLoading();
          return;
        }
        if (commandInfo?.type === 2 /* MUTATION */) {
          pagesOnlyDirtyRef.current.delete(activeKeyRef.current);
          editSeqRef.current++;
          dirtyRef.current = true; setDirty(true);
          setStatus("k:app.status.unsaved");
          const key = activeKeyRef.current;
          docsRef.current = docsRef.current.map((d) => (d.key === key ? { ...d, dirty: true } : d));
          setDocs(docsRef.current);
          // 插入/删除行列后，分组范围跟着平移/收缩
          shiftGroupsForMutation(commandInfo);
          // 工作表改名/复制/删除/排序后，图表等附属数据里缓存的表名按 sheetId 对齐
          // （右键菜单、管理面板、AI 改名最终都走 sheet.mutation.set-worksheet-name，在这里统一接管）
          if (commandId === "sheet.mutation.set-worksheet-name") {
            const p: any = commandInfo?.params ?? {};
            alignAttachedSheetNames({ sheetId: p?.subUnitId, from: p?.oldName, to: p?.name });
          } else if (commandId === "sheet.mutation.insert-sheet" || commandId === "sheet.mutation.remove-sheet" || commandId === "sheet.mutation.set-worksheet-order") {
            alignAttachedSheetNames();
          }
          // ② 动态刷新：值相关变更落在某张透视表的源表上时，防抖排队按名单重算（见上方三个闸）
          schedulePivotAutoRefresh(String(commandInfo?.params?.subUnitId ?? ""), commandId);
          // 深色主题下新增的工作表也要有浅色默认字
          if (themeRef.current === "dark") applyCanvasTextTone(true);
        }
      });
    }

    // dev-only 调试钩子（自动化集成测试用）。桌面测试包构建时带 VITE_SHEETPI_TEST_HOOKS=1 也会创建：
    // 那个包在真实的应用窗口里跑同一批测试脚本。产品代码不得依赖它（正式包里没有；scripts/test-voice.ts 有源码断言）
    if (import.meta.env.DEV || import.meta.env.VITE_SHEETPI_TEST_HOOKS === "1") {
      (window as any).__SHEETPI__ = {
        api, getSnapshot, textToNumbers: () => runUndoGrouped(() => textToNumbers()), numbersToText: () => runUndoGrouped(() => cmdFxRef.current.numbersToText()), saveBackup, getBackup, clearBackup, listRecents, forceRepaint: () => forceUniverRepaint(getAPI() as any), vp: () => viewportScrollDebug(getAPI() as any),
        setScroll: (x: number, y: number) => setViewportScroll(getAPI() as any, x, y),
        loadSnapshot: (snap: any, name: string, ref: FileRef | null) => addDoc(snap, name, ref),
        docs: () => docsRef.current.map((d) => ({ key: d.key, name: d.name, dirty: d.dirty, loaded: !!d.snapshot, evicted: !!d.evicted })),
        charts: () => (chartsRef.current[activeKeyRef.current] ?? []).map((c: any) => ({ id: c.id, title: c.title })),
        pages: () => (pagesRef.current[activeKeyRef.current] ?? []).map((p: any) => ({ title: p.title })),
        agentRun: (name: string, args: any) => runAgentToolRef.current ? runAgentToolRef.current(name, args) : Promise.reject(new Error(tr("app.err.toolLayerNotReady"))),
        runTask: (id: string, params: any) => runTaskRef.current ? runTaskRef.current(id, params) : Promise.reject(new Error(tr("app.err.taskLayerNotReady"))),
        pivotAutoDebug: () => ({ ...pivotAutoDebugRef.current }),
        meta: (force?: boolean) => {
          const m = getMeta(!!force);
          return m ? { ...m, sheets: m.sheets.map((s) => ({ ...s, desc: describeSheet(s) })) } : null;
        },
        metaInvalidate: () => invalidateMeta(),
        resolveSheet: (q: string) => resolveSheet(getMeta(), q),
        resolveColumn: (sheetName: string, q: string) => resolveColumn(sheetMetaByName(getMeta(), sheetName), q),
        runCommand: (id: string, params: any) => executeCommand(id, params ?? {}, cmdCtxRef.current as CommandCtx),
        agentUndo: () => agentUndo(),
        // 撤销栈诊断（⑧ 排查 / 自动化测试用）：栈顶条目和焦点单元的 undo/redo 计数
        undoProbe: () => {
          try {
            const api2 = getAPI() as any;
            const svc = api2?._injector?.get?.(IUndoRedoService);
            const unitId = api2.getActiveWorkbook()?.getId?.() ?? "";
            const top = svc?.pitchTopUndoElement?.();
            const topOfUnit = top && top.unitID === unitId ? top : null;
            return {
              status: svc?.getUndoRedoStatus?.(unitId) ?? null,
              focusedUnitId: top?.unitID ?? null,
              topUndo: topOfUnit ? {
                id: topOfUnit.id ?? null,
                undoCount: topOfUnit.undoMutations?.length ?? 0,
                redoCount: topOfUnit.redoMutations?.length ?? 0,
                undoIds: (topOfUnit.undoMutations ?? []).map((m: any) => m.id),
                redoIds: (topOfUnit.redoMutations ?? []).map((m: any) => m.id),
              } : null,
            };
          } catch (e: any) { return { error: String(e?.message ?? e) }; }
        },
        logs: (n?: number) => getRecentLogs(n ?? 100),
        audit: () => getAudit(),
        switchDoc,
        closeDoc,
        // AI 伴随调试：探针用（只识别不显示 / 命中校准 / 冷却状态）
        companion: {
          state: () => companionCtlRef.current.state?.() ?? null,
          focus: () => companionCtlRef.current.focusText?.() ?? null,
          cellAt: (x: number, y: number) => {
            const layout = companionLayout(getAPI() as any);
            return layout ? cellAtPoint(layout, x, y) : null;
          },
          probe: (x: number, y: number) =>
            companionHostRef.current ? probeTarget(companionHostRef.current, x, y) : Promise.resolve(null),
          cooldown: () => companionCtlRef.current.cooldownKeys?.() ?? [],
          reset: () => companionCtlRef.current.reset?.(),
        },
      };
      import("./convert").then((m) => { (window as any).__SHEETPI__.xlsxToSnapshot = m.xlsxToSnapshot; });
      import("./sort").then((m) => { (window as any).__SHEETPI__.sortSelection = m.sortSelection; });
      import("./summary").then((m) => { (window as any).__SHEETPI__.buildSummary = m.buildSummary; });
      // 透视探针 / e2e 用：浏览器内解包输出并跑整包自检（页面级 import('/@id/jszip') 依赖优化器状态不可靠，走模块图）
      import("jszip").then((m) => { (window as any).__SHEETPI__.JSZip = m.default; });
      import("./pivot/packageCheck").then((m) => { (window as any).__SHEETPI__.checkPivotPackage = m.checkPivotPackage; });
    }

    // daily 功能调试钩子（自动化探针用；独立对象，不动现有 __SHEETPI__）
    if (import.meta.env.DEV) {
      (window as any).__SHEETPI_DAILY__ = {
        /** 当前工作簿的撤销/重做步数（引擎 UndoRedoService，与工具栏按钮同源） */
        undoRedoStatus: () => {
          try {
            const api2 = getAPI() as any;
            const svc = api2?._injector?.get?.(IUndoRedoService);
            const unitId = api2.getActiveWorkbook()?.getId?.() ?? "";
            return svc?.getUndoRedoStatus?.(unitId) ?? null;
          } catch { return null; }
        },
      };
    }
    // 图表 / 汇总向导的探针调试钩子（独立于 __SHEETPI__，浏览器探针 audit-tools/probes/chart_wizards_probe.py 用）
    if (import.meta.env.DEV) {
      (window as any).__SHEETPI_CHART__ = {
        // 汇总向导弹层里显示的字段名（summaryFields 的实时结果）
        summaryFields: () => summaryFields(),
        // 当前工作表所有图表的完整模型数据（标题 / 分类 / 系列），供探针读模型核对
        chartsDetail: () => (chartsRef.current[activeKeyRef.current] ?? []).map((c: any) => ({
          id: c.id, title: c.title, kind: c.kind,
          categories: c.series?.[0]?.categories ?? [],
          series: (c.series ?? []).map((s: any) => ({ name: s.name, type: s.type, values: s.values })),
        })),
      };
    }
  }, [refreshRecents, addDoc]);

  /* 自动保存：活动标签有可写文件 → 写回；否则本地快照备份 */
  useEffect(() => { autoSaveRef.current = autoSave; }, [autoSave]);
  useEffect(() => {
    const t = setInterval(() => {
      if (!dirtyRef.current) return;
      const activeDoc = docsRef.current.find((d) => d.key === activeKeyRef.current);
      if (activeDoc?.sparse || isLargeDoc(activeDoc)) return; // 稀疏/大文档不在后台反复 getSnapshot 备份
      const ref = activeDoc?.ref ?? null;
      if (autoSaveRef.current && ref && (ref.path || ref.handle)) {
        doSave(true);
      } else {
        getSnapshot().then((snap) => {
          if (snap && snapshotHasContent(snap)) return saveBackup(snap, nameRef.current);
          return undefined;
        }).catch(() => {});
      }
    }, 15000);
    return () => clearInterval(t);
  }, [doSave, getSnapshot]);

  /* 桌面端：关闭窗口 / 退出应用前处理未保存内容（Rust 侧拦截后发 sheetpi://close-requested）。
   * 交互用应用内三选弹窗（保存 / 不保存 / 取消）——Windows WebView2 上 window.confirm 不弹窗
   * 直接返回 true（Windows 测试 F15：未保存关窗直接进了另存为），不能用系统 confirm。 */
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const [{ listen }, { invoke }] = await Promise.all([
          import("@tauri-apps/api/event"),
          import("@tauri-apps/api/core"),
        ]);
        unlisten = await listen("sheetpi://close-requested", async () => {
          // 先把表格引擎里的当前内容存回文档快照，避免只留在内存里
          await captureActive();
          const dirtyDocs = docsRef.current.filter((d) => !!d.dirty);
          if (dirtyDocs.length) {
            // 三选：保存 → 逐个保存成功后关窗；不保存 → 直接关窗；取消 → 留在编辑器
            const choice = await new Promise<"save" | "discard" | "cancel">((resolve) => {
              setCloseGate({ names: dirtyDocs.map((d) => d.name), resolve });
            });
            if (choice === "cancel") return;
            if (choice === "save") {
              for (const d of dirtyDocs) {
                if (d.key !== activeKeyRef.current) {
                  const fresh = await ensureDocLoaded(d.key);
                  if (!fresh) return; // 快照取不回来：保持窗口打开，避免丢数据
                  applyDoc(fresh);
                }
                await doSave(false);
                if (docsRef.current.find((x) => x.key === d.key)?.dirty) return; // 保存取消/失败：不关窗
              }
            }
          }
          // 退出前最后一次强制写入会话恢复点：effect 的防抖可能还没触发
          try { await persistSessionRef.current?.(); } catch { /* 写不进去也不阻止关闭 */ }
          // 已保存或用户确认放弃：让 Rust 真正销毁窗口 / 退出应用（窗口会在命令执行中销毁，吞掉错误）
          await invoke("sheetpi_confirm_close").catch(() => {});
        });
        if (disposed) { unlisten?.(); return; }
        // 监听成功后才注册关闭前检查；注册失败时保持旧行为
        await invoke("sheetpi_close_guard", { armed: true });
      } catch { /* 非桌面环境或接口不可用时保持旧行为 */ }
    })();
    return () => { disposed = true; unlisten?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 桌面版：应用已经在运行时又用「打开方式」/ 双击交来文件，Rust 发 sheetpi://open-requested（路径在 Rust 里排队，见 takeSystemOpenFiles） */
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        unlisten = await listen("sheetpi://open-requested", () => { void takeSystemOpenFiles(); });
        if (disposed) unlisten();
      } catch { /* 非桌面环境或接口不可用时忽略 */ }
    })();
    return () => { disposed = true; unlisten?.(); };
  }, [takeSystemOpenFiles]);

  /* 剪贴板兜底：Univer 在 iframe/无权限环境下 navigator.clipboard 不可用，
     这里用 copy/cut/paste 事件里的 clipboardData 直接读写（用户手势内一定可用） */
  useEffect(() => {
    const isTextInput = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    const toTSV = (rows: any[][]) =>
      rows.map((row) => row.map((c) => {
        const v = c && typeof c === "object" ? (c.f !== undefined ? c.f : c.v) : c;
        return v === null || v === undefined ? "" : String(v);
      }).join("\t")).join("\n");

    const onCopy = (e: ClipboardEvent) => {
      if (isTextInput(e.target) || e.defaultPrevented) return;
      const r = activeRange();
      if (!r) return;
      try {
        // 兜底只输出显示值；公式复制交给 Univer 原生路径（如果它已处理则 defaultPrevented）
        const vals = r.getDisplayValues?.() ?? r.getValues?.() ?? [];
        const text = toTSV(vals || []);
        if (!text) return;
        e.clipboardData?.setData("text/plain", text);
        e.preventDefault();
      } catch { /* 交给 Univer 原生处理 */ }
    };
    const onCut = (e: ClipboardEvent) => {
      if (isTextInput(e.target) || e.defaultPrevented) return;
      const r = activeRange();
      if (!r) return;
      try {
        const vals = r.getDisplayValues?.() ?? r.getValues?.() ?? [];
        const text = toTSV(vals);
        if (!text) return;
        e.clipboardData?.setData("text/plain", text);
        r.setValues(vals.map((row: any[]) => row.map(() => null)));
        e.preventDefault();
        editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
      } catch { /* ignore */ }
    };
    const parseTSV = (text: string): string[][] => {
      const out: string[][] = [];
      let row: string[] = [], cur = "", q = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (q) {
          if (ch === '"') {
            if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
          } else cur += ch;
        } else if (ch === '"') q = true;
        else if (ch === "\t") { row.push(cur); cur = ""; }
        else if (ch === "\n") { row.push(cur); out.push(row); row = []; cur = ""; }
        else if (ch !== "\r") cur += ch;
      }
      if (cur !== "" || row.length) { row.push(cur); out.push(row); }
      return out;
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isTextInput(e.target) || e.defaultPrevented) return;
      const text = e.clipboardData?.getData("text/plain");
      if (!text) return;
      const r = activeRange();
      if (!r) return;
      const grid = parseTSV(text);
      if (!grid.length) return;
      try {
        const api = getAPI() as any;
        const sheet = api.getActiveWorkbook().getActiveSheet();
        const ir = r.getRange();
        let numCols = 0;
        for (const g of grid) if (g.length > numCols) numCols = g.length;
        const target = sheet.getRange(ir.startRow, ir.startColumn, grid.length, numCols);
        target.setValues(grid.map((row) => row.map((v) => {
          if (v === "") return null;
          if (v.startsWith("=")) return v; // setValues 会按公式处理
          const n = Number(v);
          return v.trim() !== "" && !isNaN(n) && /^-?\d+(\.\d+)?$/.test(v.trim()) ? n : v;
        })));
        e.preventDefault();
        editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
      } catch { /* 交给 Univer 原生处理 */ }
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    };
  }, [activeRange]);

  /* 单元格编辑缓冲：Univer 编辑器的文本不在 DOM 里，按键阶段自行累积，
     供 ⌘Enter 一次填满选区使用（支持中文 composition） */
  useEffect(() => {
    const isEditing = () => {
      const ae = document.activeElement as HTMLElement | null;
      return !!ae && (ae.isContentEditable || ae.getAttribute?.("contenteditable") === "true");
    };
    const onKey = (e: KeyboardEvent) => {
      if (!isEditing()) { editBufferRef.current = ""; return; }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") return;
      if (e.key === "Backspace") { editBufferRef.current = editBufferRef.current.slice(0, -1); return; }
      if (e.key === "Enter" || e.key === "Tab") { editBufferRef.current = ""; return; }
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) editBufferRef.current += e.key;
    };
    const onCompositionEnd = (e: CompositionEvent) => {
      if (isEditing() && e.data) editBufferRef.current += e.data;
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("compositionend", onCompositionEnd, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("compositionend", onCompositionEnd, true);
    };
  }, []);

  /* 选区填充快捷键：Cmd/Ctrl+Enter 用输入值填满选区；Cmd/Ctrl+D 向下复制填充 */
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const inInput = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      if (meta && e.key === "Enter") {
        if (inInput) return;
        const r = activeRange();
        if (!r) return;
        e.preventDefault();
        try {
          const api = getAPI() as any;
          const sheet = api.getActiveWorkbook().getActiveSheet();
          const ir = r.getRange();
          const topLeft = sheet.getRange(ir.startRow, ir.startColumn);
          let raw = topLeft.getFormula?.() || topLeft.getValue?.();
          // 编辑态：Univer 编辑器内容不在 DOM 里，用按键缓冲；没缓冲才退回已提交值
          try {
            const ae = document.activeElement as HTMLElement | null;
            if (ae && (ae.isContentEditable || ae.getAttribute?.("contenteditable") === "true") && editBufferRef.current) {
              raw = editBufferRef.current;
            }
          } catch { /* ignore */ }
          const values = Array.from({ length: ir.endRow - ir.startRow + 1 }, (_, ri) =>
            Array.from({ length: ir.endColumn - ir.startColumn + 1 }, (_, ci) =>
              typeof raw === "string" && raw.startsWith("=") ? shiftFormula(raw, ri, ci) : raw));
          if (typeof raw === "string" && raw.startsWith("=")) {
            r.setFormulas?.(values);
          } else {
            r.setValues(values);
          }
          editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
          showToast(tr("app.toast.filledSelection"));
        } catch { /* ignore */ }
      }
      // 多选区域直接敲字：把输入接到公式栏，回车/Cmd+Enter 填满选区
      if (!meta && !e.altKey && !inInput) {
        const printable = e.key.length === 1 && !e.ctrlKey;
        const decimal = e.key === "Backspace";
        if (printable || decimal) {
          const r = activeRange();
          const ir = r?.getRange?.();
          const area = ir ? (ir.endRow - ir.startRow + 1) * (ir.endColumn - ir.startColumn + 1) : 1;
          if (area > 1) {
            e.preventDefault();
            const input = document.querySelector(".fb-formula-input") as HTMLTextAreaElement | null;
            if (input) {
              // 公式栏未聚焦时，第一次按键直接覆盖（不拼接单元格原值）
              const base = formulaFocus ? formulaText : "";
              const next = decimal ? base.slice(0, -1) : base + e.key;
              setFormulaText(next);
              setFormulaFocus(true);
              input.focus();
            }
            return;
          }
        }
      }
      if (meta && !e.shiftKey && (e.key === "d" || e.key === "D")) {
        if (inInput) return;
        const r = activeRange();
        if (!r) return;
        try {
          const api = getAPI() as any;
          const sheet = api.getActiveWorkbook().getActiveSheet();
          const ir = r.getRange();
          if (ir.endRow <= ir.startRow) return;
          e.preventDefault();
          const width = ir.endColumn - ir.startColumn + 1;
          const topVals = sheet.getRange(ir.startRow, ir.startColumn, 1, width).getValues()[0];
          const topFormulas = sheet.getRange(ir.startRow, ir.startColumn, 1, width).getFormulas?.()[0] ?? [];
          runUndoGrouped(() => {
            for (let i = 1; i <= ir.endRow - ir.startRow; i++) {
              for (let ci = 0; ci < width; ci++) {
                const target = sheet.getRange(ir.startRow + i, ir.startColumn + ci);
                const f = topFormulas[ci];
                if (typeof f === "string" && f.startsWith("=")) target.setFormula(shiftFormula(f, i, 0));
                else target.setValue(topVals[ci] ?? null);
              }
            }
          });
          editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
          showToast(tr("app.toast.fillDown"));
        } catch { /* ignore */ }
      }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [activeRange, showToast, formulaText, formulaFocus]);

  /* 撤销/重做快捷键（Windows 测试 ⑧）：网格里 Cmd/Ctrl+Z（重做 Ctrl+Y / Cmd/Ctrl+Shift+Z）
   * 不能依赖 Univer 自己的 shortcut 注册——它的 undo/redo 快捷键要求焦点在编辑器元素上
   * （data-u-comp="editor"，见 @univerjs/ui 的 getFocusingUniverEditorStatus），而表格画布
   * 交互后焦点落在 body/canvas，按键被前置条件拦下静默无效：Windows 上实测表现为
   * 「填充后第 1 次 Ctrl+Z 无可见效果」。这里和工具栏撤销按钮走同一条路（facade
   * undo/redo），保证网格里每次按键恰好回退一步；Ctrl+D 填充是一个撤销分组，一次整组回退。
   * 焦点在输入框/单元格编辑器/公式栏时不接管（编辑器内撤销走引擎自己的路径）；
   * Univer 已处理过（defaultPrevented，如焦点在它自己的工具栏按钮上）也不重复撤销。 */
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (!meta) return;
      const key = e.key.toLowerCase();
      const isUndo = key === "z" && !e.shiftKey;
      const isRedo = key === "y" || (key === "z" && e.shiftKey);
      if (!isUndo && !isRedo) return;
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable || target.dataset?.uComp === "editor")) return;
      if (document.querySelector(".modal-mask")) return; // 弹窗打开时不操作底下的表格
      try {
        const api = getAPI() as any;
        if (api.getActiveWorkbook()?.isCellEditing?.()) return; // 单元格编辑中：交给编辑器
      } catch { /* 引擎未就绪，继续也无害 */ }
      e.preventDefault();
      try {
        if (isUndo) void getAPI().undo();
        else void getAPI().redo();
      } catch { /* 引擎未就绪 */ }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, []);

  /* 应用界面偏好：图标尺寸 / 主题 */
  useEffect(() => {
    const size = ICON_SIZES.find((x) => x.key === uiPrefs.iconSize) ?? ICON_SIZES[1];
    document.documentElement.style.setProperty("--icon-size", `${size.icon}px`);
    document.documentElement.style.setProperty("--btn-size", `${size.btn}px`);
    document.documentElement.dataset.theme = uiPrefs.theme;
  }, [uiPrefs.iconSize, uiPrefs.theme]);

  useEffect(() => { setHoverCloseDelay(HOVER_DELAYS[uiPrefs.hoverSpeed]); }, [uiPrefs.hoverSpeed]);

  /* 关闭按钮最小化到系统托盘（2026-12-24）：把 uiPrefs.closeToTray 推给 Rust——启动与每次变更都推，改动即时生效；
     Web 版无 Tauri，native.setCloseToTray 直接忽略。localStorage 的 uiPrefs 仍是唯一真源 */
  useEffect(() => {
    void setCloseToTray(uiPrefs.closeToTray);
  }, [uiPrefs.closeToTray]);

  /* 深色主题同步 Univer 画布；其他主题保持默认画布 */
  useEffect(() => {
    try {
      const api = getAPI() as any;
      api.setTheme?.(uiPrefs.theme === "dark" ? darkBlueTheme : defaultTheme);
      applyCanvasTextTone(uiPrefs.theme === "dark");
    } catch { /* Univer 尚未初始化 */ }
  }, [uiPrefs.theme]);

  /* 选区求和（自动 元/万元/亿元，2 位小数 + 千分位） */
  useEffect(() => {
    const calc = () => {
      try {
        const r = activeRange();
        const ir = r?.getRange?.();
        let area = ir ? (ir.endRow - ir.startRow + 1) * (ir.endColumn - ir.startColumn + 1) : 1;
        // 整列/整行选区包含上百万空行：只扫已用区域与选区的交集，否则 P:P 这种选区会被当成超大选区而不显示求和
        let src = r;
        let used: any = null;
        try {
          const sh = (getAPI() as any)?.getActiveWorkbook?.()?.getActiveSheet?.();
          used = sh?.getDataRange?.()?.getRange?.() ?? null;
          if (ir && used) {
            const r1 = Math.max(Number(ir.startRow), Number(used.startRow));
            const r2 = Math.min(Number(ir.endRow), Number(used.endRow));
            const c1 = Math.max(Number(ir.startColumn), Number(used.startColumn));
            const c2 = Math.min(Number(ir.endColumn), Number(used.endColumn));
            if (r2 < r1 || c2 < c1) { setSumInfo(null); return; }
            const clipped = (r2 - r1 + 1) * (c2 - c1 + 1);
            if (clipped !== area) {
              area = clipped;
              src = sh.getRange(r1, c1, r2 - r1 + 1, c2 - c1 + 1);
            }
          }
        } catch { /* 拿不到已用区域就按原选区算 */ }
        if (area > 50000) { setSumInfo(null); return; } // 大选区不自己遍历；FooterSum 会读 Univer 原生求和并补上单位
        // 公式格用 getValues 拿不到结果，改用显示值（与界面/Excel 一致）
        let vals: any = [];
        try { vals = src?.getDisplayValues?.() ?? []; } catch { vals = []; }
        if (!Array.isArray(vals) || !vals.length) { vals = src?.getValues?.() ?? []; }
        let sum = 0, count = 0;
        for (const row of vals) for (const cell of row) {
          const v = cell && typeof cell === "object" ? (cell.v ?? cell.text ?? cell) : cell;
          let n: number | null = null;
          if (typeof v === "number") n = v;
          else if (typeof v === "string") {
            const pct = /%\s*$/.test(v.trim());
            const t = v.trim().replace(/[,\s¥￥$€£]/g, "").replace(/%$/, "");
            if (t !== "" && !isNaN(Number(t))) n = Number(t) / (pct ? 100 : 1);
          }
          if (n !== null && isFinite(n)) { sum += n; count++; }
        }
        setSumInfo((prev) => {
          if (count < 2) return null; // 单格不显示求和
          return prev && prev.sum === sum && prev.count === count ? prev : { sum, count };
        });
      } catch { setSumInfo(null); }
    };
    calc();
    const t = setInterval(calc, 800);
    return () => clearInterval(t);
  }, [activeRange, activeKey]);

  /* 撤销/重做按钮：订阅引擎 UndoRedoService.undoRedoStatus$（push/pop/切换焦点都会推新值），
     不轮询；Univer 初始化前拿不到服务，600ms 重试直到订阅成功。 */
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let sub: { unsubscribe: () => void } | null = null;
    const trySub = () => {
      if (stopped || sub) return;
      try {
        const svc = (getAPI() as any)?._injector?.get?.(IUndoRedoService);
        if (svc?.undoRedoStatus$?.subscribe) {
          sub = svc.undoRedoStatus$.subscribe((s: any) => {
            const undos = Math.max(0, Number(s?.undos ?? 0));
            const redos = Math.max(0, Number(s?.redos ?? 0));
            setUndoRedoCount((prev) => (prev.undos === undos && prev.redos === redos ? prev : { undos, redos }));
          });
          return;
        }
      } catch { /* Univer 尚未初始化 */ }
      timer = window.setTimeout(trySub, 600);
    };
    trySub();
    return () => { stopped = true; window.clearTimeout(timer); sub?.unsubscribe?.(); };
  }, []);

  /* 滚动停止后强制重绘，清掉 Univer 画布残留的横线/竖线 */
  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => forceUniverRepaint(getAPI() as any), 140);
    };
    const onKey = (e: KeyboardEvent) => {
      if (["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(e.key)) schedule();
    };
    window.addEventListener("wheel", schedule, { passive: true, capture: true });
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("wheel", schedule, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  /* 修复 2026-12-23（问题3）：助手宽度变化后画布跟随——宽度走 CSS 变量即时生效，
     但 Univer 画布尺寸只在自身容器 resize 事件里重算；侧栏宽度变化不触发 window resize，
     补发一次 resize 事件让引擎重排 viewport，再强制重绘一次，消除画布与侧栏之间的残留缝隙。
     只在宽度真的变了且侧栏可见时触发（拖拽过程中每像素一次，代价与滚动重绘同量级） */
  const prevAgentWRef = useRef(aiPrefs.agentWidthPx);
  useEffect(() => {
    const prev = prevAgentWRef.current;
    prevAgentWRef.current = aiPrefs.agentWidthPx;
    if (prev === aiPrefs.agentWidthPx || !showAgent) return;
    // 拖拽时每像素都会进来一次：尾缘防抖 120ms 合并，停下来才真正重排+重绘
    const timer = window.setTimeout(() => {
      // F4：带 agentWidth 标记——引擎照常收到 resize，Popover 等据此跳过关闭逻辑
      window.dispatchEvent(new CustomEvent("resize", { detail: { agentWidth: true } }));
      forceUniverRepaint(getAPI() as any);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [aiPrefs.agentWidthPx, showAgent]);

  /* 切换配置标签时左栏回到顶部，避免沿用上一种布局的滚动位置 */
  useEffect(() => {
    const el = document.querySelector(".chart-scroll-body");
    if (el) el.scrollTop = 0;
  }, [chartTab, showChart]);

  /* 图标按钮 title 同步为 aria-label，改善读屏可达性（仅挂载时补一次） */
  useEffect(() => {
    document.querySelectorAll<HTMLElement>("button[title]").forEach((b) => {
      if (!b.getAttribute("aria-label") && b.title) b.setAttribute("aria-label", b.title);
    });
  }, []);

  /* 离开提醒 */
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirtyRef.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, []);

  /* 快捷键 */
  const onNewRef = useRef<() => void>(() => {});
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase(); // 大写锁定开启时 e.key 是 "S"，统一转小写再比较
      if ((e.metaKey || e.ctrlKey) && k === "s") { e.preventDefault(); doSave(); }
      if ((e.metaKey || e.ctrlKey) && k === "o") { e.preventDefault(); onOpenRef.current?.(); }
      if ((e.metaKey || e.ctrlKey) && k === "n") { e.preventDefault(); onNewRef.current?.(); }
      if ((e.metaKey || e.ctrlKey) && k === "f") {
        // 拦掉浏览器自带的查找，打开应用内查找
        e.preventDefault();
        setSearchActive(false);
        setShowSearch(true);
      }
      if ((e.metaKey || e.ctrlKey) && k === "j") {
        // 打开智能侧栏（不进入语音模式）
        e.preventDefault();
        setShowVoice(false);
        logFeature(showAgent ? "ai.close" : "ai.open");
        setShowAgent((v) => !v);
        setShowMeta(false);
      }
      if (e.key === "Escape" && painterOn) { setPainterOn(false); painterRef.current = null; showToast(tr("app.toast.painterOff")); }
    };
    // 捕获阶段：Univer 的单元格编辑器会吃掉 keydown，冒泡阶段收不到 ⌘S 等
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [doSave, painterOn, showAgent]);

  useEffect(() => {
    document.title = trf("app.windowTitle", { doc: dirty ? "● " : "", dirty: docs.find((d) => d.key === activeKey)?.name ?? "" });
  }, [docs, activeKey, dirty]);

  const beginOpening = async (title: string) => {
    setOpening({ title });
    // 先让 spinner 完成一帧绘制，再进入同步较重的解析。
    // 窗口被完全挡住或最小化时浏览器不触发动画帧（系统交来的文件可能就是这样打开的），所以最多等一小会儿就继续
    await Promise.race([
      new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30))),
      new Promise<void>((resolve) => setTimeout(resolve, 300)),
    ]);
  };

  const onOpen = async () => {
    logEvent({ type: "file.open", actor: "user", action: tr("app.btn.open") });
    await beginOpening(tr("app.status.opening"));
    try {
      const r = await openFile();
      if (!r) return;
      if (await handleLargeOpen(r)) return;
      await addDoc(r.snapshot, r.name, r.ref);
      // 无论是否拿到可写句柄都记录最近打开（input 兜底打开的也能在列表里看到）
      await addRecent(r.name, r.ref);
      refreshRecents();
      if (!canWriteBack || (!r.ref.path && !r.ref.handle)) {
        showToast(tr("app.toast.openedNoHandle"));
      }
    } catch (e: any) {
      if (e?.name !== "AbortError") showToast(tr("app.err.openFailed") + (e?.message ?? e));
    } finally {
      setOpening(null);
    }
  };
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  /* 系统交来的文件（桌面版：访达「打开方式」/ 双击关联文件 / 拖到应用图标上）：和 onOpen 是同一套打开流程，只是路径由系统给 */
  const openFromSystem = async (paths: string[]) => {
    await beginOpening(tr("app.status.opening"));
    try {
      for (const path of paths) {
        try {
          const r = await openTauriPath(path);
          if (await handleLargeOpen(r)) continue;
          await addDoc(r.snapshot, r.name, r.ref);
          await addRecent(r.name, r.ref);
        } catch (e: any) {
          showToast(trf("app.err.openFailedDetail", { name: path.split(/[\\/]/).pop() || path, msg: e?.message ?? e }));
        }
      }
      refreshRecents();
    } finally {
      setOpening(null);
    }
  };
  openFromSystemRef.current = openFromSystem;

  /* 桌面拖入 .xlsx/.csv：宿主窗口派发 sheetpi:open-paths，复用系统打开流程（逐个打开、同路径去重） */
  useEffect(() => {
    const onOpenPaths = (e: Event) => {
      const paths = (e as CustomEvent)?.detail;
      if (!Array.isArray(paths)) return;
      const list = paths.filter((p: any) => typeof p === "string" && p.trim() !== "");
      if (!list.length) return;
      void openFromSystemRef.current(list);
    };
    window.addEventListener("sheetpi:open-paths", onOpenPaths);
    return () => window.removeEventListener("sheetpi:open-paths", onOpenPaths);
  }, []);

  /* 拖拽打开 */
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      setDragOver(true);
    };
    const onDragLeave = (e: DragEvent) => { if (!e.relatedTarget) setDragOver(false); };
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const files = e.dataTransfer?.files;
      if (!files?.length) return;
      await beginOpening(tr("app.status.readingDrop"));
      try {
        const list = await openDroppedFilesAll(files);
        if (!list.length) { showToast(tr("app.err.onlyXlsxCsv")); return; }
        let opened = 0;
        for (const r of list) {
          if (r.error) { showToast(trf("app.err.openFailedDetail", { name: r.name, msg: r.error })); continue; }
          // 拖入的文件没有路径/句柄：用 File 的大小和修改时间给页面归属一个身份，重开同一文件才能找回页面
          if (!r.ref.stamp) {
            const f = Array.from(files).find((x) => x.name === r.name);
            if (f) r.ref.stamp = { mtime: f.lastModified, size: f.size };
          }
          await addDoc(r.snapshot, r.name, r.ref);
          await addRecent(r.name, r.ref);
          opened += 1;
        }
        refreshRecents();
        if (list.length === 1 && opened === 1) showToast(trf("app.toast.openedOne", { name: list[0].name }));
        else if (opened > 0) showToast(trf("app.toast.openedMany", { n: opened }));
      } catch (e: any) {
        showToast(tr("app.err.openFailed") + (e?.message ?? e));
      } finally {
        setOpening(null);
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [addDoc, showToast, refreshRecents]);

  const onRecent = async (entry: RecentEntry) => {
    closePop();
    const r = await openRecent(entry);
    if (r) {
      if (await handleLargeOpen(r)) return;
      await addDoc(r.snapshot, r.name, r.ref);
      await addRecent(r.name, r.ref);
      refreshRecents();
    } else {
      showToast(tr("app.err.fileAccessLost"));
      await onOpen();
    }
  };

  const onSaveAs = async (): Promise<Record<string, any> | null> => {
    logEvent({ type: "file.saveAs", actor: "user", action: tr("app.status.savingAs") });
    const key = activeKeyRef.current;
    const doc = docsRef.current.find((d) => d.key === key);
    if (!doc) return null;
    if (saveLocksRef.current.has(key)) { showToast(tr("app.toast.saveInProgress")); return { savedAs: null, note: tr("app.toast.saveInProgress") }; } // 同一文档不并发写
    if (doc.sparse) { showToast(tr("app.err.sparseNoSaveAs")); return { savedAs: null, note: tr("app.err.sparseNoSaveAs") }; }
    const oldIdentity = docIdentityRef.current.get(key) ?? null;
    saveLocksRef.current.add(key);
    try {
      await commitEditorForSave();
      const seq0 = editSeqRef.current;
      const snap = await getSnapshot();
      if (!snap) { showToast(tr("app.err.saveAsFailedNoSnapshot")); return null; }
      const edited = !!doc.dirty;
      // PV2-4 摘旧接新（同 doSave 主路径）：预检 + 摘旧，计划按摘旧后的集合算
      const saveUnitId = String((getAPI() as any)?.getActiveWorkbook?.()?.getId?.() ?? snap.__pivotUnitId ?? snap.id ?? "");
      const droppedImported = dropReplacedImportedTables(snap, doc.pivotRaw, getPivotDefs(saveUnitId));
      // Y5：摘旧预检不过的原因攒起来并进收尾 toast（另存没有收尾 toast，就在收尾处单独弹）
      const dropNotes: string[] = [];
      if (droppedImported.failed.length && saveUnitId) {
        clearPivotDefs(saveUnitId, droppedImported.failed.map((f) => f.name));
        const failedNames = new Set(droppedImported.failed.map((f) => f.name));
        if (Array.isArray(snap.__pivotDefs)) snap.__pivotDefs = snap.__pivotDefs.filter((d: any) => !failedNames.has(d?.spec?.name ?? ""));
        for (const f of droppedImported.failed.slice(0, 3)) {
          dropNotes.push(f.reason === "host-header-mismatch" || f.reason === "area-mismatch" || f.reason === "invalid-def" || f.reason.startsWith("render-failed:")
            ? trf("pivot.pv2.dropRespec", { name: f.name })
            : trf("pivot.pv2.dropRespecKeep", { name: f.name }));
        }
      }
      const decision = decidePivotPreservation(doc, snap, edited, droppedImported.raw);
      const preservePivot = decision.preserve;
      if (!(await confirmPivotLoss(doc, false, preservePivot, decision.dropReasons))) {
        if (dropNotes.length) showToast(dropNotes.join("；"));
        return null;
      }
      const { __pivotRaw: _ignoredPivotRaw, ...snapWithoutPivot } = snap;
      const snapForSave = preservePivot
        ? { ...snapWithoutPivot, __pivotRaw: droppedImported.replaced.length ? droppedImported.raw : doc.pivotRaw, __pivotEdited: edited }
        : snapWithoutPivot;
      const r = await saveAsNew(snapForSave, doc.name);
      if (!r) return null;   // I6：用户取消了保存对话框——如实返回
      if (r?.kind === "saved") {
        const newEdits = editSeqRef.current !== seq0;
        const pv = applyPivotSaveResult(key, doc, decision, snapWithoutPivot, snapForSave, { name: r.name, ref: r.ref, dirty: newEdits });
        const created = applyCreatedPivotSaveResult(key, snapForSave, { name: r.name, ref: r.ref, dirty: newEdits });
        autoSaveFailWarnedRef.current.delete(key);
        // 文件换成了另一个：页面要跟着走到新文件的身份上，否则以后打开另存为的文件找不到页面
        void indexPagesForSavedFile(key, snap, oldIdentity);
        if (key === activeKeyRef.current) {
          nameRef.current = r.name;
          refreshPivotNoticeAfterSave(r.name, doc, pv, decision);
          if (created.applied) {
            if (!created.count || !created.pivotsInfo) setPivotNotice(null);
            else setPivotNotice({ name: r.name, count: created.count, sheets: created.sheets, extras: created.pivotsInfo.extras ?? [] });
          }
          if (newEdits) {
            // 另存期间又有新编辑：新文件里没有这些内容，保持未保存
            dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
          } else {
            dirtyRef.current = false; setDirty(false); setStatus("k:app.toast.savedAs");
            clearBackup().catch(() => {});
            const keptAny = pv.kept || (created.applied && created.count > 0);
            // Y5：丢弃原因并进收尾 toast（另存分支没有常态收尾 toast，有原因就单独弹）
            const notes = [...dropNotes, ...(created.dropMessages ?? [])];
            if (keptAny && !pv.selfCheckFailed && !notes.length) showToast(tr("app.toast.savedPivotKept"));
            else if (notes.length) showToast(composeSaveToast(keptAny && !pv.selfCheckFailed ? tr("app.toast.savedPivotKept") : "", notes));
          }
        }
        await addRecent(r.name, r.ref); refreshRecents();
        return { savedAs: r.name };
      } else if (r?.kind === "downloaded") {
        const report = consumePivotSaveReport();
        const created = applyCreatedPivotSaveResult(key, snapForSave, {});
        const notes = [...dropNotes, ...(created.dropMessages ?? [])];
        if (report?.selfCheckFailed?.length) {
          patchDoc(key, { snapshot: snapWithoutPivot, pivotCount: 0, pivotSheets: [], pivotRaw: undefined });
          if (key === activeKeyRef.current) setPivotNotice(null);
          showToast(trf("app.toast.pivotSelfCheckFailed", { reasons: report.selfCheckFailed.slice(0, 3).join("；") }));
        } else if (created.applied && created.count > 0) {
          if (key === activeKeyRef.current && created.pivotsInfo) setPivotNotice({ name: doc.name, count: created.count, sheets: created.sheets, extras: created.pivotsInfo.extras ?? [] });
          if (notes.length) showToast(composeSaveToast(tr("app.toast.savedPivotKept"), notes));
          else showToast(tr("app.toast.savedPivotKept"));
        } else {
          setStatus("k:app.toast.downloaded");
          showToast(composeSaveToast(trf("app.toast.downloadedOneFind", { name: r.name }), notes));
        }
        return { savedAs: r.name, downloaded: true };
      }
      return { savedAs: null, note: tr("app.err.saveAsFailed") };
    } catch (e: any) {
      return { savedAs: null, note: tr("app.err.saveAsFailed") + (e?.message ?? e) };
    } finally {
      saveLocksRef.current.delete(key);
    }
  };

  /* 导出 CSV：先 getSnapshot 把当前内容收进快照（编辑中的也一样），再按当前工作表摘取导出 */
  const onExportCsv = async () => {
    logEvent({ type: "file.exportCsv", actor: "user", action: tr("app.btn.exportCsv") });
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const sheetName = String(sheet?.getSheetName?.() ?? "");
      const snap = await getSnapshot();
      if (!snap) { showToast(tr("app.err.exportNoSnapshot")); return; }
      const sheetCount = snapshotSheetCount(snap);
      const csv = sheetToCsv(snap, sheetName || undefined);
      const base = (docsRef.current.find((d) => d.key === activeKeyRef.current)?.name ?? tr("app.fallback.sheet")).replace(/\.(csv|xlsx)$/i, "");
      const suggested = sheetCount > 1 ? `${base}-${sheetName || tr("app.fallback.currentSheet")}.csv` : `${base}.csv`;
      const r = await exportCsvFile(csv, suggested);
      if (!r) return; // 用户取消
      const done = r.kind === "saved" ? trf("app.toast.exported", { name: r.name }) : trf("app.toast.downloadedCsv", { name: r.name });
      showToast(sheetCount > 1 ? trf("app.toast.exportedOnlyCurrent", { sheet: sheetName, n: done }) : done);
    } catch (e: any) {
      showToast(tr("app.err.exportCsvFailed") + (e?.message ?? e));
    }
  };

  /* 底栏 Σ：把选区求和写成 =SUM 公式（位置推断见 files.autoSumTargets），一步撤销 */
  const autoSumFromSelection = useCallback(() => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const ir = activeRange()?.getRange?.();
      if (!sheet || !ir) { showToast(tr("app.err.selectSumRange")); return; }
      const occupied = (row: number, col: number) => {
        try {
          const v = sheet.getRange(row, col)?.getValue?.();
          return v !== null && v !== undefined && v !== "";
        } catch { return true; }
      };
      const targets = autoSumTargets(ir, occupied);
      if (!targets || !targets.length) { showToast(tr("app.err.noRoomForSum")); return; }
      runUndoGrouped(() => {
        for (const t of targets) sheet.getRange(t.row, t.col)?.setFormula?.(t.formula);
      });
      editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
      showToast(targets.length > 1 ? trf("app.toast.sumWrittenN", { n: targets.length }) : tr("app.toast.sumWritten"));
    } catch (e: any) {
      showToast(tr("app.err.autoSumFailed") + (e?.message ?? e));
    }
  }, [activeRange, showToast]);

  /* ---------- 2026-12-03 第一批：接给 AI 的几个已有能力（不弹提示，返回结构化结果） ---------- */
  /** 导出当前表为 CSV：走同一个保存对话框（位置由用户选，AI 不替用户决定往哪写） */
  const exportCsvForAI = useCallback(async (): Promise<{ name: string } | null> => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const sheetName = String(sheet?.getSheetName?.() ?? "");
      const snap = await getSnapshot();
      if (!snap) throw new Error(tr("app.err.noSnapshot"));
      const base = (docsRef.current.find((d) => d.key === activeKeyRef.current)?.name ?? tr("app.fallback.sheet")).replace(/\.(csv|xlsx)$/i, "");
      // round 13：导出对话框挂 gate 守卫（saveAs 同款）——45s 无响应如实超时，不再永久挂死
      const r = await withDialogTimeout(exportCsvFile(sheetToCsv(snap, sheetName || undefined), snapshotSheetCount(snap) > 1 ? `${base}-${sheetName || tr("app.fallback.currentSheet")}.csv` : `${base}.csv`), "导出超时");
      if (!r) return null;
      logEvent({ type: "file.exportCsv", actor: "ai", action: tr("app.btn.exportCsv") });
      return { name: r.name };
    } catch (e: any) { throw new Error(trf("app.err.exportCsvFailedDetail", { msg: e?.message ?? e })); }
  }, [getSnapshot]);

  /** 自动求和（AI 版）：同 autoSumFromSelection，但不弹提示，返回写了哪些格子 */
  const autoSumForAI = useCallback((): { written: number; cells: string[] } | { written: 0 } => {
    const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
    const ir = activeRange()?.getRange?.();
    if (!sheet || !ir) return { written: 0 };
    const occupied = (row: number, col: number) => { try { const v = sheet.getRange(row, col)?.getValue?.(); return v !== null && v !== undefined && v !== ""; } catch { return true; } };
    const targets = autoSumTargets(ir, occupied);
    if (!targets || !targets.length) return { written: 0 };
    runUndoGrouped(() => { for (const t of targets) sheet.getRange(t.row, t.col)?.setFormula?.(t.formula); });
    editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
    const cl = (n: number) => { let s = ""; n += 1; while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); } return s; };
    return { written: targets.length, cells: targets.map((t) => `${cl(t.col)}${t.row + 1}`) };
  }, [activeRange]);

  /** 缩放到选区：按选区尺寸算一个让它刚好装进可视区域的比例（0.5–3），设上去并滚到位 */
  const zoomToSelectionForAI = useCallback((): { ratio: number } | null => {
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
    const ir = activeRange()?.getRange?.();
    if (!sheet || !ir) return null;
    const rows = ir.endRow - ir.startRow + 1, cols = ir.endColumn - ir.startColumn + 1;
    if (rows * cols <= 1) return null;
    // Univer 默认行高 20 / 列宽 88；可视区域按窗口估算（去掉工具栏等约 260px 高、侧栏约 360px 宽）
    const vh = Math.max(240, (window.innerHeight || 800) - 260), vw = Math.max(320, (window.innerWidth || 1280) - 360);
    const fit = Math.min(vh / (rows * 20), vw / (cols * 88));
    const ratio = Math.max(0.5, Math.min(3, Math.round(fit * 100) / 100));
    sheet.zoom?.(ratio);
    const a1 = `${String.fromCharCode(65 + (ir.startColumn % 26))}${ir.startRow + 1}`;
    void runTaskRef.current?.("scroll-to", { range: a1 }).catch(() => {});
    return { ratio };
  }, [activeRange]);

  /* ---------- 行高 / 列宽对话框（走 resize 任务的同一条实现，见 runTask 的 "resize"） ---------- */

  /** 从当前选区推断行/列模式、区间文本和当前尺寸。
   *  target 省略时按选区形态自动判断：整列选中 → 列模式，其余 → 行模式；对话框里切 行/列 时传入显式值。 */
  const sizeDialogFor = useCallback((target?: "row" | "col"): { target: "row" | "col"; value: number; range: string } | null => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const ir = activeRange()?.getRange?.();
      if (!sheet || !ir) return null;
      const maxRows = Number(sheet.getMaxRows?.() ?? 0);
      const maxCols = Number(sheet.getMaxColumns?.() ?? 0);
      // 整行选中（列向铺满）→ 行模式；整列选中（行向铺满）→ 列模式；普通区域默认行模式，对话框里可切
      const fullRows = ir.startColumn === 0 && ir.endColumn >= maxCols - 1;
      const fullCols = ir.startRow === 0 && ir.endRow >= maxRows - 1;
      const mode: "row" | "col" = target ?? (fullCols && !fullRows ? "col" : "row");
      const t = mode === "row"
        ? { value: Math.round(Number(sheet.getRowHeight?.(ir.startRow) ?? 24)), range: `${ir.startRow + 1}:${ir.endRow + 1}` }
        : { value: Math.round(Number(sheet.getColumnWidth?.(ir.startColumn) ?? 88)), range: `${colLetter(ir.startColumn)}:${colLetter(ir.endColumn)}` };
      return { target: mode, value: t.value, range: t.range };
    } catch { return null; }
  }, [activeRange]);

  const openSizeDialog = useCallback(() => {
    const dlg = sizeDialogFor();
    if (!dlg) { showToast(tr("app.err.selectResizeTarget")); return; }
    setSizeDlg(dlg);
  }, [sizeDialogFor, showToast]);

  const applySizeDialog = async () => {
    if (!sizeDlg) return;
    const { target, value, range } = sizeDlg;
    if (!Number.isFinite(value) || value <= 0) { showToast(tr("app.err.positiveNumber")); return; }
    const min = target === "row" ? 10 : 20;
    const max = target === "row" ? 400 : 800;
    const clamped = Math.max(min, Math.min(max, Math.round(value)));
    try {
      if (!runTaskRef.current) { showToast(tr("app.err.appNotReady")); return; }
      await runTaskRef.current("resize", { target, range, size: clamped });
      showToast(trf("app.toast.sizeSet", { target: target === "row" ? tr("size.rowTab") : tr("size.colTab"), px: clamped, kind: range }));
      setSizeDlg(null);
    } catch (e: any) {
      showToast(tr("app.err.setFailed") + (e?.message ?? e));
    }
  };

  /* ---------- 命令层：UI 与 AI 共用的操作入口（AI能力设计.md §8） ---------- */
  const cmdCtxRef = useRef<CommandCtx | null>(null);
  const cmdDeps = { activeRange, dirtyRef, setDirty, setStatus, showToast };
  cmdCtxRef.current = buildCmdCtx(cmdDeps);
  /** 字符转文字：把活动表的当前选区数字格批量转成文本存储（text2num 的反向；QA 字符转文字 2026-12-15） */
  const numbersToText = () => {
    const wb = getAPI()?.getActiveWorkbook?.();
    return numbersToTextWith(wb?.getActiveSheet());
  };
  const cmdFxRef = useRef({ beautifyHeader, textToNumbers, numbersToText, sortSelection, buildSummary, doSave, onSaveAs });
  cmdFxRef.current = { beautifyHeader, textToNumbers, numbersToText, sortSelection, buildSummary, doSave, onSaveAs };
  const cmdCtx = () => cmdCtxRef.current as CommandCtx;

  useEffect(() => {
    const ctx = () => cmdCtx();
    const metaCtx = () => {
      invalidateMeta();
      return getMeta();
    };

    registerCommand({
      id: "range.select", title: "选中区域", category: "range", risk: "read",
      params: { sheet: { type: "string", description: "工作表名，省略=活动表" }, range: { type: "string", description: "A1 区域", required: true } },
      run: (p) => {
        const t = resolveTarget(p, ctx());
        const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
        t.sheet.setActiveRange?.(r);
        return { ok: true, message: trf("app.toast.selectedRange", { sheet: t.sheetMeta?.name ?? "", range: targetA1(t) }) };
      },
    });

    registerCommand({
      id: "range.expandToData", title: "扩展到数据区域", category: "range", risk: "read",
      run: () => {
        const t = resolveTarget({ useSelection: false }, ctx());
        const dr = t.sheet.getDataRange?.();
        if (!dr) throw new Error(tr("app.err.noDataInSheet"));
        t.sheet.setActiveRange?.(dr);
        const ir = dr.getRange?.();
        return { ok: true, message: trf("app.toast.expandedRange", { fromCol: colLetter(ir.startColumn), fromRow: ir.startRow + 1, toCol: colLetter(ir.endColumn), toRow: ir.endRow + 1 }) };
      },
    });

    registerCommand({
      id: "range.write", title: "写入区域", category: "range", risk: "write",
      params: {
        sheet: { type: "string", description: "工作表名" },
        startRow: { type: "number", description: "0 基起始行", required: true },
        startCol: { type: "number", description: "0 基起始列", required: true },
        values: { type: "array", description: "二维数组", required: true },
      },
      preview: (p, c) => {
        const t = resolveTarget({ sheet: p.sheet, range: `${colLetter(Number(p.startCol ?? 0))}${Number(p.startRow ?? 0) + 1}` }, c);
        const rows = Array.isArray(p.values) ? p.values.length : 0;
        const cols = rows ? (p.values[0]?.length ?? 0) : 0;
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: trf("app.tool.writeRange", { rows: rows, cols: cols }), affectedCells: rows * cols };
      },
      run: (p) => {
        const t = resolveTarget({ sheet: p.sheet, range: `${colLetter(Number(p.startCol ?? 0))}${Number(p.startRow ?? 0) + 1}` }, ctx());
        const values = Array.isArray(p.values) ? p.values : [];
        if (!values.length || !values[0]?.length) throw new Error(tr("app.err.valuesEmpty"));
        if (values.length * values[0].length > 20000) throw new Error(tr("app.err.writeTooLarge"));
        t.sheet.getRange(t.bounds.r1, t.bounds.c1, values.length, values[0].length).setValues(values);
        ctx().markDirty(); metaCtx();
        return { ok: true, message: trf("app.toast.wrote", { rows: values.length, cols: values[0].length }) };
      },
    });

    registerCommand({
      id: "range.clear", title: "清空区域内容", category: "range", risk: "destructive",
      params: { sheet: { type: "string", description: "工作表名" }, range: { type: "string", description: "A1 区域，省略=当前选区" } },
      preview: (p, c) => {
        const t = resolveTarget(p, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: trf("app.tool.clearRange", { range: targetA1(t) }), affectedCells: targetCells(t) };
      },
      run: (p) => {
        const t = resolveTarget(p, ctx());
        const rows = t.bounds.r2 - t.bounds.r1 + 1;
        const cols = t.bounds.c2 - t.bounds.c1 + 1;
        t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols).setValues(Array.from({ length: rows }, () => Array(cols).fill(null)));
        ctx().markDirty(); metaCtx();
        return { ok: true, message: trf("app.toast.cleared", { range: targetA1(t) }) };
      },
    });

    registerCommand({
      id: "format.set", title: "设置格式", category: "format", risk: "write",
      params: {
        sheet: { type: "string", description: "工作表名" },
        range: { type: "string", description: "A1 区域，省略=当前选区" },
        style: { type: "object", description: "bold/italic/underline/fontSize/color/bg/align/valign/wrap" },
      },
      preview: (p, c) => {
        const wbPv = c.getAPI()?.getActiveWorkbook?.();
        const shPv = p.sheet ? wbPv?.getSheetByName?.(String(p.sheet)) : wbPv?.getActiveSheet?.();
        const t = resolveTarget({ ...p, range: p.range ? expandWholeRange(String(p.range), shPv) : p.range }, c);
        const names = Object.keys(p.style ?? {}).join(tr("common.listSeparator"));
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: trf("app.tool.formatRange", { range: targetA1(t), what: names }), affectedCells: targetCells(t) };
      },
      run: (p) => {
        const wbFmt = ctx().getAPI()?.getActiveWorkbook?.();
        const shFmt = p.sheet ? wbFmt?.getSheetByName?.(String(p.sheet)) : wbFmt?.getActiveSheet?.();
        const t = resolveTarget({ ...p, range: p.range ? expandWholeRange(String(p.range), shFmt) : p.range }, ctx());
        const rows = t.bounds.r2 - t.bounds.r1 + 1;
        const cols = t.bounds.c2 - t.bounds.c1 + 1;
        const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols);
        const s = p.style ?? {};
        if (typeof s.bold === "boolean") r.setFontWeight?.(s.bold ? "bold" : "normal");
        if (typeof s.italic === "boolean") r.setFontStyle?.(s.italic ? "italic" : "normal");
        if (typeof s.underline === "boolean") r.setFontLine?.(s.underline ? "underline" : "none");
        if (s.fontSize) r.setFontSize?.(Number(s.fontSize));
        if (s.color) r.setFontColor?.(requireColor(s.color, "color"));
        if (s.bg) r.setBackgroundColor?.(requireColor(s.bg, "bg"));
        if (s.align) r.setHorizontalAlignment?.(String(s.align));
        if (s.valign) r.setVerticalAlignment?.(String(s.valign));
        if (typeof s.wrap === "boolean") r.setWrap?.(s.wrap);
        ctx().markDirty(); metaCtx();
        return { ok: true, message: trf("app.toast.formatApplied", { range: targetA1(t) }) };
      },
    });

    registerCommand({
      id: "format.merge", title: "合并/拆分单元格", category: "format", risk: "write",
      params: { sheet: { type: "string", description: "工作表名" }, range: { type: "string", description: "A1 区域" }, merge: { type: "boolean", description: "true 合并，false 拆分；省略=切换" } },
      preview: (p, c) => {
        const t = resolveTarget(p, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: `${p.merge === false ? tr("app.toast.unmergedShort") : tr("app.toast.mergedShort")} ${targetA1(t)}`, affectedCells: targetCells(t) };
      },
      run: (p) => {
        const t = resolveTarget(p, ctx());
        const api = ctx().getAPI() as any;
        const ir = { startRow: t.bounds.r1, startColumn: t.bounds.c1, endRow: t.bounds.r2, endColumn: t.bounds.c2 };
        const merged = t.sheet.getCellMergeData?.(t.bounds.r1, t.bounds.c1);
        const wantMerge = typeof p.merge === "boolean" ? p.merge : !merged;
        if (wantMerge) {
          if (merged) throw new Error(tr("app.err.alreadyMerged"));
          const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
          r.merge?.({ isForceMerge: true });
        } else {
          api.executeCommand("sheet.command.remove-worksheet-merge", { unitId: api.getActiveWorkbook().getId(), subUnitId: t.sheet.getSheetId(), ranges: [ir] });
        }
        ctx().markDirty(); metaCtx();
        return { ok: true, message: wantMerge ? tr("app.toast.mergedShort") : tr("app.toast.unmergedShort") };
      },
    });

    registerCommand({
      id: "format.beautifyHeader", title: "一键美化表头", category: "format", risk: "write",
      params: { sheet: { type: "string", description: "工作表名" } },
      preview: (p, c) => {
        const t = resolveTarget({ sheet: p.sheet }, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: tr("app.tool.beautify"), affectedCells: targetCells(t) };
      },
      run: (p) => {
        if (p.sheet) {
          const t = resolveTarget({ sheet: p.sheet }, ctx());
          t.sheet.setActiveRange?.(t.sheet.getRange(t.bounds.r1, t.bounds.c1, 1, t.bounds.c2 - t.bounds.c1 + 1));
        }
        cmdFxRef.current.beautifyHeader();
        metaCtx();
        return { ok: true, message: tr("app.toast.beautified") };
      },
    });

    registerCommand({
      id: "data.sort", title: "排序", category: "data", risk: "write",
      params: { sheet: { type: "string", description: "工作表名" }, range: { type: "string", description: "A1 区域，省略=当前选区" }, direction: { type: "string", description: "asc / desc", required: true, enum: ["asc", "desc"] } },
      preview: (p, c) => {
        const t = resolveTarget(p, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: trf("app.tool.sortByFirstCol", { dir: p.direction === "desc" ? "降序" : "升序" }), affectedCells: targetCells(t) };
      },
      run: async (p) => {
        const t = resolveTarget(p, ctx());
        const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
        t.sheet.setActiveRange?.(r);
        const res = await cmdFxRef.current.sortSelection(p.direction === "desc" ? "desc" : "asc");
        if (res.sorted) { ctx().markDirty(); metaCtx(); }
        return { ok: !!res.sorted, message: res.message ?? (res.sorted ? trf("app.toast.sortedRows", { n: res.rows }) : tr("app.toast.notSorted")), data: res };
      },
    });

    registerCommand({
      id: "data.text2num", title: "文本转数值", category: "data", risk: "write",
      run: () => {
        const { changed } = runUndoGrouped(() => cmdFxRef.current.textToNumbers());
        if (changed > 0) { ctx().markDirty(); metaCtx(); }
        return { ok: changed > 0, message: changed > 0 ? trf("app.toast.convertedTexts", { n: changed }) : tr("app.toast.nothingToConvert") };
      },
    });

    registerCommand({
      id: "data.num2text", title: "字符转文字", category: "data", risk: "write",
      run: () => {
        const res = runUndoGrouped(() => cmdFxRef.current.numbersToText());
        if (res.changed > 0) { ctx().markDirty(); metaCtx(); }
        return { ok: res.changed > 0, message: res.changed > 0 ? trf("app.toast.convertedNums", { n: res.changed }) : tr("app.toast.nothingToConvertNums") };
      },
    });

    registerCommand({
      id: "sheet.activate", title: "切换工作表", category: "sheet", risk: "read",
      params: { name: { type: "string", description: "工作表名", required: true } },
      run: (p) => {
        const wb = ctx().getAPI().getActiveWorkbook?.();
        if (!wb) throw new Error(tr("app.err.noWorkbook"));
        const hit = resolveSheet(getMeta(), String(p.name ?? ""));
        if (!hit.value) {
          if (hit.candidates.length) throw new Error(trf("app.err.sheetAmbiguous", { name: p.name, list: hit.candidates.map((c) => c.name).join(tr("common.listSeparator")) }));
          throw new Error(trf("app.err.sheetNotFound", { name: p.name }));
        }
        const sh = wb.getSheetByName?.(hit.value.name);
        if (!sh) throw new Error(tr("app.err.sheetMissing"));
        wb.setActiveSheet?.(sh);
        invalidateMeta();
        return { ok: true, message: trf("app.toast.switchedSheet", { name: hit.value.name }) };
      },
    });

    registerCommand({
      id: "sheet.create", title: "新建工作表", category: "sheet", risk: "write",
      params: { name: { type: "string", description: "工作表名", required: true }, rows: { type: "number", description: "行数" }, cols: { type: "number", description: "列数" } },
      run: (p) => {
        const wb = ctx().getAPI().getActiveWorkbook?.();
        if (!wb) throw new Error(tr("app.err.noWorkbook"));
        const name = validateSheetName(p.name, (wb.getSheets?.() ?? []).map((s: any) => String(s.getSheetName?.() ?? "")));
        const sh = wb.create(name, Math.max(20, Number(p.rows ?? 200)), Math.max(2, Number(p.cols ?? 26)));
        wb.setActiveSheet?.(sh);
        ctx().markDirty(); metaCtx();
        return { ok: true, message: trf("app.toast.sheetCreated", { name: name }) };
      },
    });

    registerCommand({
      id: "sheet.delete", title: "删除工作表", category: "sheet", risk: "irreversible",
      params: { name: { type: "string", description: "工作表名", required: true } },
      preview: (p, c) => {
        const t = resolveTarget({ sheet: p.name }, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: trf("app.confirm.deleteSheet", { name: t.sheetMeta?.name ?? "" }), affectedCells: targetCells(t) };
      },
      run: (p) => {
        const wb = ctx().getAPI().getActiveWorkbook?.();
        if (!wb) throw new Error(tr("app.err.noWorkbook"));
        const hit = resolveSheet(getMeta(), String(p.name ?? ""));
        if (!hit.value) throw new Error(trf("app.err.sheetNotFound", { name: p.name }));
        const sheets = wb.getSheets?.() ?? [];
        if (sheets.length <= 1) throw new Error(tr("app.err.keepOneSheet"));
        const sh = wb.getSheetByName?.(hit.value.name);
        if (!sh || typeof wb.deleteSheet !== "function") throw new Error(tr("app.err.deleteSheetUnsupported"));
        wb.deleteSheet(sh);
        ctx().markDirty(); metaCtx();
        return { ok: true, message: trf("app.toast.sheetDeleted", { name: hit.value.name }) };
      },
    });

    registerCommand({
      id: "summary.create", title: "生成汇总表", category: "summary", risk: "write",
      params: {
        sheet: { type: "string", description: "源工作表名" },
        range: { type: "string", description: "源数据区域（含表头），省略=当前选区" },
        rowFields: { type: "array", description: "行字段（列名或字母）", required: true },
        colFields: { type: "array", description: "列字段（可选）" },
        values: { type: "array", description: "[{field, agg}]，field 为列名/字母", required: true },
        unit: { type: "string", description: "元/万元/亿元" },
        decimals: { type: "number", description: "小数位" },
      },
      preview: (p, c) => {
        const t = resolveTarget(p, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: trf("app.tool.summary", { by: (p.rowFields ?? []).join(tr("common.listSeparator")), values: (p.values ?? []).map((v: any) => v.field).join(tr("common.listSeparator")) }), affectedCells: targetCells(t) };
      },
      run: (p) => {
        const t = resolveTarget(p, ctx());
        t.sheet.setActiveRange?.(t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1));
        const baseCol = t.bounds.c1;
        const sheetMeta = t.sheetMeta;
        const toRel = (ref: any): number => {
          if (typeof ref === "number") return ref;
          const abs = resolveColumnIndex(sheetMeta, String(ref));
          return abs - baseCol;
        };
        const rowFields = (Array.isArray(p.rowFields) ? p.rowFields : []).map(toRel);
        const colFields = (Array.isArray(p.colFields) ? p.colFields : []).map(toRel);
        const values = (Array.isArray(p.values) ? p.values : []).map((v: any) => ({ field: toRel(v.field), agg: String(v.agg ?? "sum") }));
        if (!rowFields.length) throw new Error(tr("app.err.needRowField"));
        if (!values.length) throw new Error(tr("app.err.needValueField"));
        // 英文包里 app.unit.wan 是“万”，模型按中文习惯传“万元”：三种写法都归一成万元
        const unitRaw = String(p.unit ?? "").trim().toLowerCase();
        const wanUnit = [String(tr("app.unit.wan") ?? "").trim().toLowerCase(), "万元", "万"];
        const result = cmdFxRef.current.buildSummary({
          rowFields,
          colFields,
          values,
          unit: wanUnit.includes(unitRaw) ? "wan" : p.unit === tr("app.unit.yi") ? "yi" : "yuan",
          decimals: Number.isFinite(Number(p.decimals)) ? Number(p.decimals) : 2,
          split: !!p.split,
        });
        ctx().markDirty(); metaCtx();
        return { ok: true, message: trf("app.toast.generated", { name: result.sheetName }), data: result };
      },
    });

    registerCommand({
      id: "file.save", title: tr("app.status.saving"), category: "file", risk: "irreversible",
      run: async () => {
        await cmdFxRef.current.doSave();
        return { ok: true, message: tr("app.status.saved") };
      },
    });

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runAgentTool = async (name: string, args: any): Promise<any> => runAgentToolWith(agentToolCtx, name, args);

  /** 撤销最近一次 AI 写操作：优先命令级 before 快照，其次 Univer undo */
  const agentUndo = useCallback(() => {
    if (agentUndoRef.current) {
      agentUndoRef.current();
      agentUndoRef.current = null;
      showToast(tr("app.toast.undidAiOp"));
      invalidateMeta();
      return;
    }
    const api = getAPI() as any;
    void api.undo?.();
    showToast(tr("app.toast.undidStep"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showToast]);

  const runTaskRef = useRef<((id: string, p: any) => Promise<any>) | null>(null);
  const runAgentToolRef = useRef<((name: string, args: any) => Promise<any>) | null>(null);

  const placeChartAnchor = (sheet: any, base: { col: number; row: number }, width: number, height: number) => placeChartAnchorWith(chartWizardCtx, sheet, base, width, height);

  /** 图框在网格可视区域里的占比（0–100）。图不在当前页面上时返回 null。
   *  只看锚点那一格在不在可视范围内是不够的：锚点刚进屏幕右缘时，图本身可能只有一小截露出来 */
  const chartVisiblePercent = (id: string) => {
    const el = document.querySelector(`.chart-box[data-chart-id="${String(id).replace(/"/g, "")}"]`);
    const g = document.querySelector("#univer-container")?.getBoundingClientRect();
    if (!el || !g) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return 0;
    const w = Math.max(0, Math.min(r.right, g.right) - Math.max(r.left, g.left));
    const h = Math.max(0, Math.min(r.bottom, g.bottom) - Math.max(r.top, g.top));
    return Math.round((w * h) / (r.width * r.height) * 100);
  };

  /** 滚动视野到区域/单元格（不改数据） */
  const aiScrollTo = async (params: any) => {
    const wb = (getAPI() as any).getActiveWorkbook();
    if (!wb) throw new Error(tr("app.err.noWorkbook"));
    const sh = params.sheet ? wb.getSheetByName?.(String(params.sheet)) : wb.getActiveSheet?.();
    if (!sh) throw new Error(trf("app.err.sheetNotFound", { name: params.sheet ?? "" }));
    if (params.sheet) wb.setActiveSheet?.(sh);
    let row = Number(params.row ?? NaN);
    let col = Number(params.col ?? NaN);
    if (params.range) {
      const rg = parseA1Range(expandWholeRange(String(params.range), sh));
      if (!rg) throw new Error(tr("app.err.badRangeFormat"));
      row = rg.row; col = rg.col;
      try { sh.setActiveRange?.(sh.getRange(rg.row, rg.col, rg.rows, rg.cols)); } catch { /* ignore */ }
    }
    if (!Number.isFinite(row)) row = 0;
    if (!Number.isFinite(col)) col = 0;
    sh.scrollToCell?.(row, col);
    await new Promise((r) => setTimeout(r, 300));
    const vr = sh.getVisibleRange?.();
    return {
      sheet: sh.getSheetName?.(),
      row, col,
      visible: vr ? `${colLetter(vr.startColumn)}${vr.startRow + 1}:${colLetter(vr.endColumn)}${vr.endRow + 1}` : null,
    };
  };

  /** AI 建图后：切到图所在的表、让图完整落在可视范围内，并把“现在看得到多少”如实告诉模型。
   *  以前既不切表也不滚动：图建在别的表上、或落在屏幕范围之外时，视口截图里没有它，
   *  模型会以为没建成，于是删了重建、反复循环 */
  const aiCreateChart = async (params: any) => {
    const created = aiCreateChartWith(chartWizardCtx, params);
    const shown = await revealChart(created.id, created.sheet, created.anchorRow, created.anchorCol);
    const fully = (shown.visiblePercent ?? 0) >= 95;
    return {
      ...created,
      placement: created.placement === "below" ? "below" : "right",
      ...shown,
      visibleInViewport: fully,
      rendered: shown.visiblePercent !== null,
      hint: fully
        ? tr("app.tool.chartCreatedVisible")
          + (created.placement === "below" ? tr("app.tool.chartPlacedBelow") : "")
        : trf("app.tool.chartPartiallyVisible", { pct: shown.visiblePercent ?? 0, id: created.id }),
    };
  };

  /** AI 建完图 / 改完图后：切到图所在的表、让图完整落在可视范围内（已经完整可见就不动），并把“现在看得到多少”如实告诉模型 */
  const revealChart = async (chartId: string, sheetName: string, anchorRow: number, anchorCol: number) => {
    const wb = (getAPI() as any).getActiveWorkbook();
    const sh = wb?.getSheetByName?.(sheetName);
    const wasActive = !!sh && String(activeSheetId()) === String(sh.getSheetId?.() ?? "");
    if (sh && !wasActive) {
      wb.setActiveSheet?.(sh);
      await new Promise((r) => setTimeout(r, 250)); // 刚切过去时新表的可见范围还没更新，立刻判断会失真
    }
    // 等页面把图框画出来（通常一两帧）
    for (let i = 0; i < 20 && chartVisiblePercent(chartId) === null; i++) await new Promise((r) => setTimeout(r, 50));
    let visiblePercent = chartVisiblePercent(chartId);
    // 图的位置在不在屏幕里（只用来告诉模型“有没有为你滚动过”；这时还没滚动）
    const anchorWasVisible = (() => {
      try {
        const vr = sh?.getVisibleRange?.();
        return !!vr && anchorCol >= vr.startColumn && anchorCol <= vr.endColumn && anchorRow >= vr.startRow && anchorRow <= vr.endRow;
      } catch { return false; }
    })();
    if (sh && (visiblePercent === null || visiblePercent < 95)) {
      // 让整张图露出来：把图的左上角对齐到可视区域左上角（门面的 scrollToCell 就是对齐到左上角）。
      // 只调一次：再调“右下角”会把图整个顶到屏幕外面。
      // sheet.command.scroll-to-cell 等滚动命令在这个应用里没有生效（调了不报错也不动）
      try { sh.scrollToCell?.(anchorRow, anchorCol, 0); } catch { /* 滚不动就如实报告可见占比 */ }
      await new Promise((r) => setTimeout(r, 450)); // 图层跟随滚动有几帧的缓动
      visiblePercent = chartVisiblePercent(chartId);
    }
    return { activeSheet: sh?.getSheetName?.() ?? sheetName, switchedToSheet: sh ? !wasActive : false, scrolledIntoView: !anchorWasVisible, visiblePercent };
  };
  const aiUpdateChart = async (params: any) => {
    const updated = aiUpdateChartWith(chartWizardCtx, params);
    // 位置 / 大小刚改过：先等图层按新锚点重画。React 还没提交时图框还在旧位置，旧位置正好完整可见就不会滚动，
    // 回执还会按旧位置报「100% 可见」——实测移到 A16、放大到 900×500 后图有一半在屏幕外，回执却说完整可见
    if (updated.geometryChanged) await new Promise((r) => setTimeout(r, 100));
    const shown = await revealChart(updated.id, updated.sheet, updated.anchorRow, updated.anchorCol);
    return { ...updated, ...shown, visibleInViewport: (shown.visiblePercent ?? 0) >= 95 };
  };

  /** 给模型看的图表清单：除了 id / 标题 / 类型，还带“在哪张表、锚在哪、多大（表上像素）、现在是否在当前表且落在可视范围内、页面上画出来没有”。
   *  模型据此判断图在不在，不必靠视口截图 */
  const aiListCharts = () => {
    const wb = (getAPI() as any).getActiveWorkbook();
    const active = wb?.getActiveSheet?.();
    const activeId = String(active?.getSheetId?.() ?? "");
    const charts = (chartsRef.current[activeKey] ?? []).map((c: any) => {
      const row = Number(c?.anchor?.row), col = Number(c?.anchor?.col);
      const hasPos = Number.isFinite(row) && Number.isFinite(col);
      const sheetId = String(c?.sheetId ?? "");
      const onActive = sheetId ? sheetId === activeId : String(c?.sheetName ?? "") === String(active?.getSheetName?.() ?? "");
      // 可见与否按“图框有多少落在屏幕里”算，和建图时的口径一致（只看锚点会把只露一小截的图也算成可见）
      const pct = onActive ? chartVisiblePercent(c?.id) : 0;
      // 图现在的表上大小（整数像素）。导入的「从哪格到哪格」的图没有记大小，按它所在表的行列量——
      // 模型改尺寸之前得知道现在多大，改完之后才核对得了（2026-12 QA 13）
      const size = chartSizePx(c?.anchor, chartSheetBox(wb, c));
      return {
        id: c.id, title: c.title, kind: c.kind, sheet: c.sheetName,
        range: c.range ? `${colLetter(c.range.startCol)}${c.range.startRow + 1}:${colLetter(c.range.endCol)}${c.range.endRow + 1}` : null,
        anchor: hasPos ? `${colLetter(col)}${row + 1}` : null,
        width: size.width, height: size.height,
        onActiveSheet: onActive,
        visiblePercent: pct,
        visibleInViewport: (pct ?? 0) >= 95,
        rendered: pct !== null,
      };
    });
    const hidden = charts.filter((c) => !c.visibleInViewport);
    return {
      activeSheet: String(active?.getSheetName?.() ?? ""),
      charts,
      ...(hidden.length ? {
        notVisible: hidden.map((c) => ({ id: c.id, sheet: c.sheet, anchor: c.anchor, onActiveSheet: c.onActiveSheet })),
        note: trf("app.tool.chartsOffscreen", { n: hidden.length })
          + tr("app.tool.howToSeeOffscreen"),
      } : { note: tr("app.tool.allChartsVisible") }),
    };
  };

  const aiDeleteChart = (id: string) => {
    const list = chartsRef.current[activeKey] ?? [];
    const doomed = list.find((c: any) => c.id === id);
    if (!doomed) throw new Error(trf("app.err.chartNotFound", { id: id }));
    if (doomed.source === "imported" && doomed.rawPath) {
      chartRawRef.current[activeKey] = dropImportedChartRaw(chartRawRef.current[activeKey] ?? [], String(doomed.rawPath));
    }
    chartsRef.current[activeKey] = list.filter((c: any) => c.id !== id);
    setChartVersion((v) => v + 1);
    markUserEdited();
    return { deleted: id, remaining: chartsRef.current[activeKey].length };
  };

  const runTask = async (taskId: string, params: any): Promise<any> => runTaskWith(taskCtx, taskId, params);

  runTaskRef.current = runTask;
  runAgentToolRef.current = runAgentTool;

  const onNew = async () => {
    await captureActive();
    const n = blankName(docsRef.current.map((d) => d.name));
    const doc: Doc = { key: docKeyFor(null), name: n, ref: null, snapshot: blankSnapshot(), dirty: false, pivotCount: 0, pivotSheets: [] };
    syncDocs([...docsRef.current, doc]);
    applyDoc(doc);
    logEvent({ type: "file.new", actor: "user", action: tr("app.tip.newWorkbook"), doc: n });
  };
  onNewRef.current = onNew;

  const onText2Num = () => {
    const { changed } = runUndoGrouped(() => textToNumbers());
    if (changed > 0) { editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved"); showToast(trf("app.toast.convertedTexts", { n: changed })); }
    else showToast(tr("app.toast.nothingToConvertInSelection"));
  };

  const onToggleFilter = async () => {
    const api = getAPI() as any;
    try {
      const ok = await api.executeCommand("sheet.command.smart-toggle-filter");
      if (!ok) showToast(tr("app.err.selectDataWithHeader"));
    } catch {
      showToast(tr("app.err.filterUnavailable"));
    }
  };

  const onSort = async (dir: "asc" | "desc") => {
    const r = await sortSelection(dir);
    if (r.message) showToast(r.message);
    else if (r.sorted) {
      editSeqRef.current++; dirtyRef.current = true; setDirty(true); setStatus("k:app.status.unsaved");
      // QA 07：toast 带上实际排序的范围（扩展后可能比选区大）和数据块之外的说明
      const extraBits = [
        r.skippedHeader ? tr("app.toast.headerUntouched") : "",
        r.sortedRange ? trf("app.toast.sortRange", { range: r.sortedRange }) : "",
        r.note ?? "",
      ].filter(Boolean);
      showToast(trf("app.toast.sortedByColumn", { dir: dir === "asc" ? tr("app.sortWord.asc") : tr("app.sortWord.desc"), n: r.rows, extra: extraBits.length ? `（${extraBits.join("，")}）` : "" }));
    }
  };

  const chartStyle = (): ChartStyle => ({
    palette: chartPalette, colors: CHART_PALETTES[chartPalette],
    legend: chartLegend, legendInside: chartLegend === "leftTop" || chartLegend === "rightTop",
    legendBorder: chartLegendBorder,
    dataLabels: chartDataLabels, dataLabelPosition: chartDataLabelPos,
    dataLabelDecimals: chartLabelDecimals, dataLabelFormat: chartLabelFormat,
    barDataLabels: chartBarDataLabels, barDataLabelPosition: chartBarLabelPos,
    barDataLabelDecimals: chartBarLabelDecimals, barDataLabelFormat: chartBarLabelFormat,
    lineDataLabels: chartLineDataLabels, lineDataLabelPosition: chartLineLabelPos,
    lineDataLabelDecimals: chartLineLabelDecimals, lineDataLabelFormat: chartLineLabelFormat,
    axisFormat: chartAxisFormat, axisDecimals: chartAxisDecimals,
    axis2Format: chartAxis2Format, axis2Decimals: chartAxis2Decimals,
    showAxisXValues: chartShowAxisX, showAxisYValues: chartShowAxisY, showAxisY2Values: chartShowAxisY2,
    showAxisTitles: chartShowAxisTitles, linkLabelAxisFormat: chartLinkFormat,
    showAxisXTitle: chartShowAxisXTitle, showAxisYTitle: chartShowAxisYTitle, showAxisY2Title: chartShowAxisY2Title,
    axisX: chartAxisX.trim() || undefined, axisY: chartAxisY.trim() || undefined,
    axisY2: chartAxisY2.trim() || undefined,
    seriesNames: chartSeriesLabels.length ? chartSeriesLabels : undefined,
    subtitle: chartSubtitle.trim() || undefined,
  });



  const toggleComboAxes = () => {
    // 左右轴连同标题/数值格式/小数位一起交换，切换后配置跟着系列走
    const y = chartAxisY, y2 = chartAxisY2;
    const f = chartAxisFormat, f2 = chartAxis2Format;
    const d = chartAxisDecimals, d2 = chartAxis2Decimals;
    const showY = chartShowAxisY, showY2 = chartShowAxisY2;
    const titleY = chartShowAxisYTitle, titleY2 = chartShowAxisY2Title;
    setChartComboSwap((v) => !v);
    setChartAxisY(y2);
    setChartAxisY2(y);
    setChartAxisFormat(f2);
    setChartAxis2Format(f);
    setChartAxisDecimals(d2);
    setChartAxis2Decimals(d);
    setChartShowAxisY(showY2);
    setChartShowAxisY2(showY);
    setChartShowAxisYTitle(titleY2);
    setChartShowAxisY2Title(titleY);
  };

  const readChartFields = (text: string, sourceName?: string, autoSelect = true) => readChartFieldsWith(chartWizardCtx, text, sourceName, autoSelect);

  const computeExpandedChartRange = (): string | null => computeExpandedChartRangeWith(chartWizardCtx);

  const expandChartRange = () => {
    const text = computeExpandedChartRange();
    if (!text) { showToast(tr("app.err.nothingToExpand")); return; }
    readChartFields(text, undefined, false);
    setChartCategoryCol(null);
    setChartValueCols([]);
    setChartComboSwap(false);
    showToast(trf("app.tool.expandedPickSeries", { range: text }));
  };


  const insertChart = () => insertChartWith(chartWizardCtx);

  const openChartModal = () => openChartModalWith(chartWizardCtx);

  const openEditChart = (chart: any) => openEditChartWith(chartWizardCtx, chart);

  const collectCharts = () => collectChartsWith(chartWizardCtx);

  /** 汇总表入口：单格/单行选区自动扩到连续数据区；已有 2 行以上选区则原样使用 */
  const ensureSummarySelection = () => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      if (!sheet) return false;
      const sel = sheet.getSelection?.();
      let rng = sel?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sel?.getActiveRange?.();
      if (!rng) {
        const data = sheet.getDataRange?.();
        if (data && data.getHeight?.() >= 2) {
          sheet.setActiveRange(data);
          return true;
        }
        return false;
      }
      if ((rng.getHeight?.() ?? 1) >= 2) return true;
      const text = computeExpandedChartRange();
      const rg = text ? parseA1Range(text) : null;
      if (!rg) return false;
      sheet.setActiveRange(sheet.getRange(rg.row, rg.col, rg.rows, rg.cols));
      return true;
    } catch { return false; }
  };

  const activeDocIsSparse = () => {
    const d = docsRef.current.find((x) => x.key === activeKeyRef.current);
    return !!d?.sparse;
  };

  const onOpenSummary = () => onOpenSummaryWith(chartWizardCtx);

  /* 透视表入口（PB-4）：下一个透视表名取导入表名 + 会话记录之外未用的 PivotTable{n}，
   * createPivotTable 内部还会对会话记录再去重一次 */
  const nextPivotName = () => {
    const used = new Set<string>();
    try {
      const doc = docsRef.current.find((x) => x.key === activeKeyRef.current);
      const raw = doc?.pivotRaw ?? doc?.snapshot?.__pivotRaw ?? null;
      if (raw) for (const p of parsePivotsFromRaw(raw)) used.add(p.name);
    } catch { /* ignore */ }
    try {
      const uid = String((getAPI() as any).getActiveWorkbook()?.getId?.() ?? "");
      if (uid) for (const d of getPivotDefs(uid)) used.add(d.spec?.name ?? "");
    } catch { /* ignore */ }
    for (let i = 1; ; i++) { const n = `PivotTable${i}`; if (!used.has(n)) return n; }
  };

  const onOpenPivot = () => onOpenPivotWith(pivotWizardCtx);
  const onBuildPivot = () => onBuildPivotWith(pivotWizardCtx);

  const moveField = (kind: "row" | "col" | "value", index: number, dir: -1 | 1) => {
    setSumCfg((p) => {
      if (kind === "value") {
        const arr = [...p.values];
        const j = index + dir;
        if (j < 0 || j >= arr.length) return p;
        [arr[index], arr[j]] = [arr[j], arr[index]];
        return { ...p, values: arr };
      }
      const key = kind === "row" ? "rowFields" : "colFields";
      const arr = [...p[key]];
      const j = index + dir;
      if (j < 0 || j >= arr.length) return p;
      [arr[index], arr[j]] = [arr[j], arr[index]];
      return { ...p, [key]: arr };
    });
  };

  const openNativeData = async () => {
    if (!isTauri) { showToast(tr("app.err.nativeDesktopOnly")); return; }
    try {
      const dialog = await import("@tauri-apps/plugin-dialog");
      const path = await dialog.open({ multiple: false, filters: [{ name: tr("app.filter.spreadsheet"), extensions: ["xlsx"] }] });
      if (path) setNativePath(String(path));
    } catch (e: any) { showToast(tr("app.err.pickFileFailed") + (e?.message ?? e)); }
  };

  const createNativeSummaryDoc = async (title: string, table: (string | number | null)[][]) => {
    const rows = table.length;
    const cols = Math.max(1, ...table.map((r) => r.length));
    const cellData: Record<number, Record<number, any>> = {};
    table.forEach((row, r) => row.forEach((v, c) => {
      if (v === null || v === undefined || v === "") return;
      cellData[r] ??= {};
      cellData[r][c] = { v };
    }));
    const sid = "summary";
    const snap: any = {
      id: sid, name: sid, sheetOrder: [sid],
      sheets: [{ id: sid, name: tr("app.menu.summaryShort"), rowCount: Math.max(rows + 20, 200), columnCount: Math.max(cols + 2, 12), cellData, freeze: { xSplit: 0, ySplit: 1, startRow: 0, startColumn: 0 } }],
      styles: {}, __stats: { cells: rows * cols, rows, cols },
    };
    setNativeSummary(null);
    await addDoc(snap, title, null);
    showToast(trf("app.toast.nativeSummary", { rows: rows, cols: cols }));
  };

  const insertQueryResult = async (columns: string[], rows: any[][], opts: InsertOptions): Promise<string> => insertQueryResultWith(chartWizardCtx, columns, rows, opts);

  const openDataQuery = () => openDataQueryWith(chartWizardCtx);

  const onBuildSummary = () => onBuildSummaryWith(chartWizardCtx);

  useEffect(() => {
    if (!helpMode) {
      helpTargetRef.current?.classList.remove("help-target");
      helpTargetRef.current = null;
      setHelpHover(null);
      return;
    }
    const isHelpUi = (el: Element | null) => !!el?.closest(".help-modal,.help-mode-bar,.help-float,.help-btn");
    const markTarget = (target: HTMLElement) => {
      helpTargetRef.current = target;
      const r = target.getBoundingClientRect();
      setHelpRing({ left: r.left - 4, top: r.top - 4, width: r.width + 8, height: r.height + 8 });
    };
    const onOver = (e: PointerEvent) => {
      const target = (e.target as HTMLElement | null)?.closest("button,[role=button],label,input,select,textarea") as HTMLElement | null;
      if (!target || isHelpUi(target)) return;
      if (helpTargetRef.current !== target) {
        helpTargetRef.current?.classList.remove("help-target");
        target.classList.add("help-target");
        markTarget(target);
      }
      const title = target.getAttribute("title") || target.getAttribute("aria-label") || target.textContent?.trim() || "";
      setHelpHover(helpForElement(title, target.textContent?.trim() || "", target.dataset.helpId));
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (isHelpUi(target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (target) {
        const btn = target.closest("button,[role=button],label,input,select,textarea") as HTMLElement | null;
        if (btn) {
          const title = btn.getAttribute("title") || btn.getAttribute("aria-label") || btn.textContent?.trim() || "";
          btn.classList.add("help-target");
          markTarget(btn);
          setHelpHover(helpForElement(title, btn.textContent?.trim() || "", btn.dataset.helpId));
        }
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setHelpMode(false); } };
    window.addEventListener("pointerover", onOver, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerover", onOver, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey);
      helpTargetRef.current?.classList.remove("help-target");
      helpTargetRef.current = null;
      setHelpRing(null);
    };
  }, [helpMode]);

  // 帮助选中框用 fixed 覆盖层，避免被工具栏 overflow 裁掉
  useEffect(() => {
    if (!helpMode) return;
    const sync = () => {
      const el = helpTargetRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setHelpRing({ left: r.left - 4, top: r.top - 4, width: r.width + 8, height: r.height + 8 });
    };
    window.addEventListener("scroll", sync, true);
    window.addEventListener("resize", sync);
    return () => { window.removeEventListener("scroll", sync, true); window.removeEventListener("resize", sync); };
  }, [helpMode]);

  // 帮助浮层居中；若与已打开的菜单/弹窗重叠，自动换到其左/右/上/下
  useLayoutEffect(() => {
    if (!helpMode || !helpHover) { setHelpFloatPos(null); return; }
    const place = () => {
      const el = helpFloatRef.current;
      if (!el) return;
      const w = el.offsetWidth || 440;
      const h = el.offsetHeight || 420;
      const margin = 16;
      const vw = window.innerWidth, vh = window.innerHeight;
      const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
      let left = (vw - w) / 2;
      let top = (vh - h) / 2;
      const blockers = Array.from(document.querySelectorAll(".popover,.modal,.help-mode-bar"))
        .filter((node) => node !== el && !el.contains(node))
        .map((node) => ({ node, r: (node as HTMLElement).getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && r.height > 0);
      const overlaps = (a: any, b: any) => a.left < b.right + 8 && a.right + 8 > b.left && a.top < b.bottom + 8 && a.bottom + 8 > b.top;
      for (const { r } of blockers) {
        const panel = { left, top, right: left + w, bottom: top + h };
        if (!overlaps(panel, r)) continue;
        const candidates = [
          { left: r.right + margin, top: clamp(r.top, 80, vh - h - 20) },
          { left: r.left - w - margin, top: clamp(r.top, 80, vh - h - 20) },
          { left: clamp((vw - w) / 2, margin, vw - w - margin), top: r.bottom + margin },
          { left: clamp((vw - w) / 2, margin, vw - w - margin), top: r.top - h - margin },
        ].filter((p) => p.left >= margin && p.left + w <= vw - margin && p.top >= 70 && p.top + h <= vh - margin);
        if (candidates.length) { left = candidates[0].left; top = candidates[0].top; break; }
        left = margin; top = Math.max(80, vh - h - margin);
      }
      setHelpFloatPos({ left, top });
    };
    place();
    const ro = new ResizeObserver(place);
    if (helpFloatRef.current) ro.observe(helpFloatRef.current);
    window.addEventListener("resize", place);
    return () => { ro.disconnect(); window.removeEventListener("resize", place); };
  }, [helpMode, helpHover]);

  useEffect(() => {
    if (!showHelp) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShowHelp(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showHelp]);

  useEffect(() => {
    const t = window.setInterval(() => {
      const key = activeKeyRef.current;
      const ctx = sparseRef.current[key];
      if (!ctx || ctx.loading) return;
      const sc = getViewportScroll(getAPI() as any);
      if (!sc) return;
      const row = Math.max(0, Math.floor(sc.y / 24) - 12);
      const loaded = ctx.loaded;
      // 在窗口尾部前 40 行预取下一段，避免滚到边界才加载造成空白
      const need = !loaded || row < loaded.row + 4 || row + 32 > loaded.row + loaded.rows - 40;
      if (need) void loadSparseWindow(key, Math.max(0, row - 20), 0);
    }, 300);
    return () => window.clearInterval(t);
  }, []);

  // 预览模型按「文档 + 选区 + 图表版本」缓存：大选区下每次渲染都重读整片数据会卡死
  const chartPreviewModel: any = useMemo(() => {
    if (!showChart || !chartRangeObj || !chartValueCols.length) return null;
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sh = (chartSourceSheetName ? wb?.getSheetByName?.(chartSourceSheetName) : null) ?? wb?.getActiveSheet?.();
      const m = buildChartModel(sh, {
        kind: chartKind,
        grouping: chartKind === "line" && chartGrouping === "clustered" ? "standard" : chartGrouping,
        horizontal: chartKind === "bar" ? chartHorizontal : false,
        // 标题留空 = 用户没给标题：默认名（“图表”或标题行文字）由 buildChartModel 决定
        title: chartTitle.trim() || undefined,
        range: chartRangeObj,
        categoryCol: chartCategoryCol,
        valueCols: chartKind === "combo" ? chartValueCols.slice(0, 2) : chartValueCols,
        aggregate: chartAggregate,
        secondaryAxis: chartKind === "combo" && chartValueCols.length > 1,
        comboSwap: chartKind === "combo" ? chartComboSwap : undefined,
      });
      if (!m) return null;
      m.style = chartStyle();
      return m;
    } catch { return null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    showChart, activeKey, chartSourceSheetName, chartRangeText,
    chartRangeObj?.row, chartRangeObj?.col, chartRangeObj?.rows, chartRangeObj?.cols, chartVersion,
    chartKind, chartGrouping, chartHorizontal, chartTitle, chartCategoryCol, chartValueCols, chartAggregate, chartComboSwap,
    // chartStyle() 读的全部状态
    chartPalette, chartLegend, chartLegendBorder, chartDataLabels, chartDataLabelPos, chartLabelDecimals, chartLabelFormat,
    chartBarDataLabels, chartBarLabelPos, chartBarLabelDecimals, chartBarLabelFormat,
    chartLineDataLabels, chartLineLabelPos, chartLineLabelDecimals, chartLineLabelFormat,
    chartAxisFormat, chartAxisDecimals, chartAxis2Format, chartAxis2Decimals,
    chartShowAxisX, chartShowAxisY, chartShowAxisY2, chartShowAxisTitles, chartLinkFormat,
    chartShowAxisXTitle, chartShowAxisYTitle, chartShowAxisY2Title,
    chartAxisX, chartAxisY, chartAxisY2, chartSeriesLabels, chartSubtitle,
  ]);

  /* ---------- AI 伴随（鼠标停留浮条）宿主：引用稳定，内容每次渲染更新 ---------- */
  companionHostRef.current = {
    prefs: aiPrefs.companion,
    blocked: () => {
      // 帮助模式 / 各类弹窗与下拉 / AI 正在工作或等待确认时不出浮条
      const why = (r: string) => { (window as any).__companionBlockedWhy = r; return true; };
      if (helpMode || showHelp || showSettings || showSkills || showSummary || showPivot || dataQuery || showVoice) return why(`state:${helpMode},${showHelp},${showSettings},${showSkills},${showSummary},${showPivot},${dataQuery},${showVoice}`);
      if (voiceStatus !== "idle") return why(`voice:${voiceStatus}`);
      if (typeof document === "undefined") return why("nodoc");
      // .modal-mask 一查即中；Univer 的 .univer-popup 常驻 DOM（闲置时定位在 -9997），
      // 只有真的出现在视口内且有尺寸才算“菜单/下拉打开”（右键菜单也是它）
      if (document.querySelector(".modal-mask, .popover, .capture-overlay, .skill-overlay, .page-list-overlay, .help-float")) return why("mask");
      for (const el of document.querySelectorAll(".univer-popup")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.left < window.innerWidth && r.right > 0 && r.top < window.innerHeight && r.bottom > 0) return why("popup");
      }
      (window as any).__companionBlockedWhy = "no";
      return false;
    },
    docKey: () => activeKey,
    charts: () => (chartsRef.current[activeKey] ?? []).map((c: any) => ({ id: String(c.id ?? ""), title: String(c.title ?? "") })),
    pages: () => pagesRef.current[activeKey] ?? [],
    activePageId: () => activePageId,
    meta: (force?: boolean) => getMeta(force),
    dispatch: (action: CompanionAction) => {
      // 侧栏只有 showAgent || showVoice 时才挂载：先把它打开再投递动作
      setShowVoice(false);
      setShowAgent(true);
      setCompanionAction(action);
    },
    ctl: companionCtlRef.current,
  };

  /* AI 工具分发（runAgentTool）的依赖：每次渲染重建，等价于原来的闭包捕获 */
  const agentToolCtx: AgentToolCtx = {
    activeKey,
    activeKeyRef,
    activePageId,
    agentUndoRef,
    aiPrefs,
    closeDoc,
    cmdCtxRef,
    cmdFxRef,
    companionCtlRef,
    describeSelection,
    dirtyRef,
    doSave,
    docsRef,
    extractDateColumn,
    markDuplicates,
    nameRef,
    onNewRef,
    pagesOnlyDirtyRef,
    pagesRef,
    setDirty,
    setStatus,
    switchDoc,
    updateUiPrefs,
  };

  const chartWizardCtx: ChartWizardCtx = { activeDocIsSparse, activeKey, activeKeyRef, aiCreateChart, chartAggregate, chartCategoryCol, chartComboSwap, chartGrouping, chartHorizontal, chartKind, chartRangeObj, chartRangeText, chartSeparateSheet, chartSeriesLabels, chartSourceSheetName, chartStyle, chartTitle, chartValueCols, chartsRef, computeExpandedChartRange, dirtyRef, docsRef, editingChartId, ensureSummarySelection, insertQueryResult, markUserEdited, placeChartAnchor, readChartFields, setChartAggregate, setChartAxis2Decimals, setChartAxis2Format, setChartAxisDecimals, setChartAxisFormat, setChartAxisX, setChartAxisY, setChartAxisY2, setChartBarDataLabels, setChartBarLabelDecimals, setChartBarLabelFormat, setChartBarLabelPos, setChartCategoryCol, setChartComboSwap, setChartDataLabelPos, setChartDataLabels, setChartFields, setChartGrouping, setChartHorizontal, setChartKind, setChartLabelDecimals, setChartLabelFormat, setChartLegend, setChartLegendBorder, setChartLineDataLabels, setChartLineLabelDecimals, setChartLineLabelFormat, setChartLineLabelPos, setChartLinkFormat, setChartPalette, setChartRangeObj, setChartRangeText, setChartSeparateSheet, setChartSeriesLabels, setChartShowAxisTitles, setChartShowAxisX, setChartShowAxisXTitle, setChartShowAxisY, setChartShowAxisY2, setChartShowAxisY2Title, setChartShowAxisYTitle, setChartSourceSheetName, setChartSubtitle, setChartTab, setChartTitle, setChartValueCols, setChartVersion, setDataQuery, setDirty, setEditingChartId, setNativeSummary, setShowChart, setShowSummary, setStatus, setSumCfg, setSummaryFieldTypes, setSummaryFieldsState, setSummaryHeaderLooksData, setSummarySourceData, setTypeOverrides, showToast, sparseRef, sumCfg, summaryColEstimate };
  // 页面导出（Ask 2026-12-24）：task(page-export) 弹系统保存对话框，把页面自包含 html 写成 .html 文件；取消返回 null
  const exportPageForAI = useCallback(async (page: PageDoc): Promise<{ name: string } | null> => {
    const safeBase = (page.title || "页面").replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
    try {
      // round 13：导出对话框挂 gate 守卫（saveAs 同款）——45s 无响应如实超时，不再永久挂死
      const r = await withDialogTimeout(exportHtmlFile(page.html, safeBase + ".html"), "导出超时");
      if (!r) return null;
      logEvent({ type: "page.export", actor: "ai", action: "page-export" });
      return { name: r.name };
    } catch (e: any) {
      showToast(trf("overlay.exportFailed", { msg: String(e?.message ?? e) }));
      throw e;   // ⑦：让 task 回执区分「用户取消」（null）与真实失败（NotAllowedError 等）
    }
  }, []);


  const searchCtx: SearchFeatureCtx = { activeKeyRef, applySnapshotReplacement, armReplaceUndo, captureActive, collectSearchHits, docsRef, groupsRef, jumpToHit, jumpToHitLight, loadingRef, markUserEdited, nextHitIndex, patchDoc, readLiveCell, replaceUndoRef, runSearch, searchFormula, searchLinkRef, searchOpts, searchPos, searchQ, searchReplace, searchRestoreRef, searchResults, searchScope, setGroupVersion, setSearchActive, setSearchPos, setSearchResults, setShowSearch, setStatus, showToast, snapshotCellOf, snapshotCellWrite, switchDoc, writeLiveReplacement };
  // 查找替换（Ask 2026-12-24，R3；2026-12-24 第二轮修 B2/I2/NEW-1/NEW-3）：
  //  - tmpCtx.collectSearchHits 直连本函数的 collectSearchHitsWith——且**选区过滤在收集内部**，
  //    所以 replace-all 的二次收集也拿到过滤后的命中（NEW-1：此前只在本地列表过滤，替换全表）；
  //  - 计数器只计成功写入（writeLiveReplacement 返回 false 不计）；
  //  - showToast 拦截 noAutoReplaceableHits 提示 → nothingToReplace（NEW-3a：与用户取消区分开）；
  //  - 无可替换命中时不弹确认卡直接如实回执（reason=nothing-to-replace）；
  //  - 用户在确认卡取消 → cancelled:true。
  // scope 语义（I2）：selection=当前选区内；sheet=活动表；workbook=活动工作簿全部表（不跨簿）。
  const findReplaceForAI = useCallback(async (params: { find: string; replace?: string; all?: boolean; scope?: string; case?: boolean; wholeCell?: boolean; wildcard?: boolean }): Promise<Record<string, any>> => {
    const find = String(params.find ?? "").trim();
    if (!find) throw new Error(tr("search.enterKeywordFirst"));
    const scope = params.scope === "workbook" ? "book" : "sheet";   // I2：workbook=活动工作簿；selection 在收集内部后过滤
    const opts = { ...searchOpts, caseSensitive: params.case === true, wholeCell: params.wholeCell === true, wildcard: params.wildcard === true };
    // I2：选区边界先取好（收集与写入共用同一判定）
    let selBounds: { row: number; col: number; rows: number; cols: number } | null = null;
    let selInfo: { range: any; count: number } | null = null;
    if (params.scope === "selection") {
      try {
        // round 7：改读应用统一姿势 activeSelectionInfo()（getActiveRangeList/getActiveRange，
        // summary/sort/get_context 同款）。直取选区的旧写法（getSelection 上调 getRange）在该
        // Univer 版本不存在（e2e R2 实测根因）→ 恒 undefined → selBounds 恒 null → 永远按整表执行。
        selInfo = activeSelectionInfo();
        const r = selInfo?.range;
        if (r) {
          const rows = Number(r.getHeight?.() ?? 0), cols = Number(r.getWidth?.() ?? 0);
          if (rows > 0 && cols > 0) selBounds = { row: Number(r.getRow?.() ?? 0), col: Number(r.getColumn?.() ?? 0), rows, cols };
        }
      } catch { /* 取不到选区：selBounds 保持 null，此时 selection 退化为整表并在回执里如实标注 */ }
    }
    const inSelection = (h: { row: number; col: number }) =>
      !selBounds || (h.row >= selBounds.row && h.row < selBounds.row + selBounds.rows && h.col >= selBounds.col && h.col < selBounds.col + selBounds.cols);
    const tmpCtx: SearchFeatureCtx = { ...searchCtx, searchQ: find, searchReplace: String(params.replace ?? ""), searchOpts: opts, searchScope: scope } as SearchFeatureCtx;
    tmpCtx.collectSearchHits = async () => {
      const collected = await collectSearchHitsWith(tmpCtx);
      return collected.filter(inSelection);
    };
    const hits = await tmpCtx.collectSearchHits();
    // 回执 note 合并（round 7 nit）：两条 note 统一进 notes 按序拼接——capNote 永远不可能覆盖
    // fallback note（旧写法 { ...fallbackNote, ...capNote } 的覆盖顺序隐患在此根除）
    // sheet-fallback 标注（第三轮修）：选区不可读时按整表执行——无论有无命中，回执都要如实标注
    // e2e bug #3：selBounds 读取失败 → 按整表执行，note 必须在所有分支出现且写明「按整表」
    // ②（2026-12-25 第三轮）：专用键说明「选区不可读，按整表执行」——不再复用求和文案
    const notes: string[] = [];
    if (params.scope === "selection" && !selBounds) notes.push(tr("search.selectionFallback"));
    // round 8 nit a：多段选区只处理第一段——回执里如实说明，不静默收窄
    if (params.scope === "selection" && selInfo && selInfo.count > 1) notes.push(tr("search.selectionMultiRangeNote"));
    if (hits.length >= 2000) notes.push(trf("search.replaceAll.capNote", { n: 2000 }));
    const noteField: Record<string, any> = notes.length ? { note: notes.join(" ") } : {};
    // round 9→10：命中按所在表分级——可写表照常替换（一次撤销），受保护/状态不可读表跳过并如实回执；
    // 只有**全部**命中表都不可写时才整单中止（回执 all blocked）。不再像 round 9 那样在第一张
    // 受保护表上整单抛错（复审 finding 1：工作簿级替换会连可写表的命中一起被拦）。
    const sheetStates = new Map<string, { blocked: boolean; unreadable: boolean; name: string }>();
    if (hits.length) {
      const seen = new Set<string>();
      for (const h of hits as any[]) {
        const sid = String(h.sheetId ?? "");
        if (!sid || seen.has(sid)) continue;
        seen.add(sid);
        const shHit = (getAPI() as any).getActiveWorkbook()?.getSheetBySheetId?.(sid);
        if (!shHit) {
          // 表解析不到＝状态不可读：按拦下处理并如实标注
          sheetStates.set(sid, { blocked: true, unreadable: true, name: sid });
          continue;
        }
        const st = sheetWriteBlocked(shHit, { row: 0, col: 0, rows: 1, cols: 1 });   // true=拒 / false=可写 / null=不可读
        sheetStates.set(sid, { blocked: st !== false, unreadable: st === null, name: String(shHit.getSheetName?.() ?? sid) });
      }
    }
    const writableSids = new Set([...sheetStates.entries()].filter(([, s]) => !s.blocked).map(([sid]) => sid));
    const blockedSheets = [...sheetStates.entries()]
      .filter(([, s]) => s.blocked)
      .map(([sid, s]) => ({ sheet: s.name, hits: (hits as any[]).filter((h) => String(h.sheetId ?? "") === sid).length, reason: s.unreadable ? "unreadable" : "protected" }));
    if (hits.length && writableSids.size === 0) {
      // 全部命中表都不可写：整单中止，回执如实「全部被拦」
      const names = blockedSheets.map((b) => b.sheet).join("、");
      return {
        found: hits.length, replaced: 0, scope: params.scope ?? "sheet", all: params.all !== false,
        allBlocked: true, blockedSheets,
        note: [...blockedSheets.filter((b) => b.reason === "protected").length ? [trf("tr.sheetProtectedWriteBlocked", { sheet: names })] : [], ...blockedSheets.filter((b) => b.reason === "unreadable").map((b) => trf("tr.sheetUnreadableBlocked", { sheet: b.sheet })), ...notes].join(" "),
      };
    }
    if (!hits.length) return { replaced: 0, found: 0, scope: params.scope ?? "sheet", ...noteField };
    // 可写表的命中才进入替换：二次收集（replace-all 内部）同样按 writableSids 过滤
    tmpCtx.collectSearchHits = async () => {
      const collected = await collectSearchHitsWith(tmpCtx);
      return collected.filter(inSelection).filter((h: any) => writableSids.has(String(h.sheetId ?? "")));
    };
    let replaced = 0;
    let nothingToReplace = false;
    const replacedBySheetId = new Map<string, number>();
    const noAutoToast = tr("search.noAutoReplaceableHits");
    const countingCtx: SearchFeatureCtx = {
      ...tmpCtx,
      writeLiveReplacement: (sheetId: string, row: number, col: number, next: any) => {
        const ok = tmpCtx.writeLiveReplacement(sheetId, row, col, next);
        if (ok) {
          replaced += 1;   // NEW-3b：只计成功写入
          replacedBySheetId.set(sheetId, (replacedBySheetId.get(sheetId) ?? 0) + 1);
        }
        return ok;
      },
      applySnapshotReplacement: (snap: any, hit: any, next: any) => {
        replaced += 1;
        const sid = String(hit?.sheetId ?? "");
        if (sid) replacedBySheetId.set(sid, (replacedBySheetId.get(sid) ?? 0) + 1);
        tmpCtx.applySnapshotReplacement(snap, hit, next);
      },
      showToast: (msg: string) => {
        if (String(msg) === noAutoToast) nothingToReplace = true;   // NEW-3a：区分无可替换与用户取消
        tmpCtx.showToast?.(msg);
      },
    } as SearchFeatureCtx;
    if (params.all !== false) {
      await replaceAllHitsWith(countingCtx);
    } else {
      // 2026-12-24 第三轮修：注入刚收集的新鲜命中——否则搜索面板里残留的旧结果列表会让
      // replaceOneWith 改到旧列表上的格子（错格或 no-op 被误标 cancelled）
      // round 10：只注入可写表的命中（单处替换也不会落在受保护表上）
      const replaceable = (hits as any[]).filter((h) => writableSids.has(String(h.sheetId ?? "")));
      await replaceOneWith({ ...countingCtx, searchResults: replaceable, searchPos: 0 });
    }
    const nameOfSheetId = (sid: string) => sheetStates.get(sid)?.name ?? sid;
    const replacedPerSheet = [...replacedBySheetId.entries()].map(([sid, n]) => ({ sheet: nameOfSheetId(sid), replaced: n }));
    const receipt: Record<string, any> = {
      found: hits.length,
      replaced,
      scope: params.scope ?? "sheet",
      all: params.all !== false,
      ...(replacedPerSheet.length > 1 ? { perSheet: replacedPerSheet } : {}),
      ...(blockedSheets.length ? { blockedSheets } : {}),
      ...(blockedSheets.length ? {
        note: [
          ...blockedSheets.filter((b) => b.reason === "protected").length ? [trf("tr.sheetProtectedWriteBlocked", { sheet: blockedSheets.filter((b) => b.reason === "protected").map((b) => b.sheet).join("、") })] : [],
          ...blockedSheets.filter((b) => b.reason === "unreadable").map((b) => trf("tr.sheetUnreadableBlocked", { sheet: b.sheet })),
          ...notes,
        ].join(" "),
      } : noteField),
    };
    if (nothingToReplace) receipt.reason = "nothing-to-replace";
    // round 11（复审 finding 2）：混合 blocked/writable 下用户取消确认卡也要保留 cancelled 标记——
    // 只看「没写成」这一事实（blockedSheets 解释受拦部分），模型才能区分「用户拒绝」和静默中止
    else if (replaced === 0) receipt.cancelled = true;   // 确认卡被用户取消（或管线中止）——没有写入发生
    // round 11（复审 finding 3）：替换管线的面板刷新用了 writable 过滤的收集，会把受保护表的命中从面板
    // 悄悄丢掉——它们没被替换、仍然匹配。这里**直接调 collectSearchHitsWith**（round 12 修正：
    // 上一版调 tmpCtx.collectSearchHits，拿到的是已被 writable 过滤的覆盖版，等于没修）——
    // blocked-sheet 命中保留在面板列表，被替换的命中自然不再命中。
    if (blockedSheets.length) {
      try {
        const freshAll = (await collectSearchHitsWith(tmpCtx)).filter(inSelection);
        tmpCtx.setSearchResults?.(freshAll);
        tmpCtx.setSearchPos?.(freshAll.length ? 0 : -1);
      } catch { /* 面板刷新失败不影响回执 */ }
    }
    return receipt;
  }, [searchCtx, searchOpts, activeKeyRef]);

  const openRecentFromAI = useCallback(async (ref: string | number): Promise<Record<string, any>> => {
    const list = recents;
    if (!list.length) throw new Error(tr("app.recents.empty1"));
    let hit: RecentEntry | null = null;
    const num = Math.trunc(Number(ref));
    if (Number.isFinite(num) && num >= 1) hit = list[num - 1] ?? null;
    if (!hit) {
      const q = String(ref ?? "").trim().toLowerCase();
      hit = list.find((r) => r.name.toLowerCase().includes(q)) ?? null;
    }
    if (!hit) throw new Error(trf("app.recents.notFound", { ref: String(ref) }));
    const before = docsRef.current.map((d) => d.name).join("|");
    await onRecent(hit);
    return { opened: hit.name, docsBefore: before };
  }, [recents, onRecent]);

  // 另存为（R3；2026-12-24 修 I6）：onSaveAs 返回结构化结果——取消/守卫返回 null 或带 note 的对象，回执如实
  const saveAsForAI = useCallback(async (): Promise<Record<string, any>> => {
    const withTimeout = async <T,>(p: Promise<T>): Promise<T> => {
      let timer: number | undefined;
      const timeout = new Promise<never>((_, rej) => { timer = window.setTimeout(() => rej(new Error("另存为超时（45 秒无响应）")), 45000); });
      try { return await Promise.race([p, timeout]); } finally { if (timer) window.clearTimeout(timer); }
    };
    const r = await withTimeout(onSaveAs()).catch((e: any) => ({ savedAs: null, note: String(e?.message ?? e) }));
    if (r === null) return { savedAs: null, cancelled: true };
    if (r.savedAs === null) return { savedAs: null, note: r.note ?? tr("app.toast.saveInProgress") };
    return r;
  }, []);

  // 关闭当前工作簿（R3；2026-12-24 第二轮修 I5）：**单一 gate**——closeDoc 自带「保存/放弃/取消」三选，
  // 这里不再预弹一次（上一版双弹且 closed:true 无条件）。回执：closeDoc 之后工作簿仍在 docsRef
  // = 用户取消或保存中止 → {closed:false, cancelled:true}；真正关掉 → {closed:true, wasDirty}。
  const closeWorkbookForAI = useCallback(async (): Promise<Record<string, any>> => {
    const key = activeKeyRef.current;
    const doc = docsRef.current.find((d) => d.key === key);
    const name = doc?.name ?? "";
    const wasDirty = dirtyRef.current || !!doc?.dirty;
    // ④ hang guard（2026-12-25 第三轮）：closeGate 弹窗不渲染时 closeDoc 的 gate promise 永不 resolve——
    // 与 saveAsForAI 同款 45s 超时兜底，保证助手通路永远有回执
    let timer: number | undefined;
    const gateTimeout = new Promise<never>((_, rej) => {
      timer = window.setTimeout(() => rej(new Error("关闭工作簿超时（45 秒无响应）")), 45000);
    });
    const guarded = (p: Promise<any>) => Promise.race([p, gateTimeout]);
    const done = () => { if (timer) window.clearTimeout(timer); };
    try {
      await guarded(closeDoc(key));
      done();
    } catch (e: any) {
      done();
      const msg = String(e?.message ?? e);
      if (/超时/.test(msg)) return { closed: false, workbook: name, wasDirty, error: msg };
      throw e;
    }
    const stillThere = docsRef.current.some((d) => d.key === key);
    if (stillThere) return { closed: false, workbook: name, wasDirty, cancelled: true };
    return { closed: true, workbook: name, wasDirty };
  }, []);
  const taskCtx: TaskRunnerCtx = { activeKey, activePageId, activeSheetId, aiCreateChart, aiDeleteChart, aiListCharts, aiScrollTo, aiUpdateChart, animationsRef, buildToc, clearColorScale, colorScale, groupsOf, markPagesEdited, markUserEdited, onNewRef, openPage, setShowPages, pagesRef, removeGroup, runAgentTool, saveGroups, savePagesNow, selectionNumeric, setAnimVersion, setPagesVersion, toggleGroup,
    findReplace: findReplaceForAI, openRecent: openRecentFromAI, saveAs: saveAsForAI, closeActiveWorkbook: closeWorkbookForAI,
    exportCsv: exportCsvForAI, exportPage: exportPageForAI, collectCharts, autoSum: autoSumForAI, zoomToSelection: zoomToSelectionForAI };

  const opsCtx: OpsCtx = { DARK_CANVAS_TEXT, activeKey, activeKeyRef, activePageId, activeRange, aiPrefs, canvasTextOriginalsRef, closePop, colorScaleMarkRef, companionCtlRef, dirtyRef, docsRef, formulaFocus, groupRangeLabel, groupsRef, headerPrevRef, isDarkCanvasText, pagesRef, painterOn, painterRef, persistPages, persistSession, selectionNumeric, setAddr, setDirty, setFmt, setFormulaText, setGroupVersion, setPainterOn, setSheetSel, setSheetTick, setStatus, setUiPrefs, sheetSel, showToast, suspendFmtRef, themeStyleApplyingRef, tocRef, uiPrefs };
  // AI 提供方：DeepSeek 云端（Key 必填、支持服务端联网搜索）或 OpenAI 兼容本地服务（Key 可空、无服务端工具）
  const aiProvider: AiProviderConfig = aiPrefs.provider === "openai"
    ? {
        kind: "openai",
        baseUrl: aiPrefs.localBaseUrl.trim(),
        apiKey: agentKey.trim(),
        model: aiPrefs.localModel.trim() || DEFAULT_AI_PREFS.localModel,
        vision: aiPrefs.localVision !== false,
        serverWebSearch: false,
      }
    : {
        kind: "deepseek",
        baseUrl: DEEPSEEK_BASE_URL,
        apiKey: agentKey.trim(),
        model: aiPrefs.model,
        vision: true,
        serverWebSearch: true,
      };
  // 可连接：本地只要地址和模型名非空（不要求 Key）；DeepSeek 看 Key
  const aiConnected = aiProvider.kind === "openai"
    ? !!aiProvider.baseUrl && !!aiProvider.model
    : !!aiProvider.apiKey;
  /* 各弹窗 / 面板的依赖：每次渲染重建，等价于原来的闭包捕获 */
  const chartModalCtx: ChartModalCtx = { chartAggregate, chartAxis2Decimals, chartAxis2Format, chartAxisDecimals, chartAxisFormat, chartAxisX, chartAxisY, chartAxisY2, chartBarDataLabels, chartBarLabelDecimals, chartBarLabelFormat, chartBarLabelPos, chartCategoryCol, chartComboSwap, chartDataLabelPos, chartDataLabels, chartFields, chartGrouping, chartHorizontal, chartKind, chartLabelDecimals, chartLabelFormat, chartLegend, chartLegendBorder, chartLineDataLabels, chartLineLabelDecimals, chartLineLabelFormat, chartLineLabelPos, chartLinkFormat, chartPalette, chartPreviewModel, chartRangeText, chartSeparateSheet, chartSeriesLabels, chartShowAxisTitles, chartShowAxisX, chartShowAxisXTitle, chartShowAxisY, chartShowAxisY2, chartShowAxisY2Title, chartShowAxisYTitle, chartSubtitle, chartTab, chartTitle, chartValueCols, editingChartId, expandChartRange, insertChart, readChartFields, setChartAggregate, setChartAxis2Decimals, setChartAxis2Format, setChartAxisDecimals, setChartAxisFormat, setChartAxisX, setChartAxisY, setChartAxisY2, setChartBarDataLabels, setChartBarLabelDecimals, setChartBarLabelFormat, setChartBarLabelPos, setChartCategoryCol, setChartComboSwap, setChartDataLabelPos, setChartDataLabels, setChartGrouping, setChartHorizontal, setChartKind, setChartLabelDecimals, setChartLabelFormat, setChartLegend, setChartLegendBorder, setChartLineDataLabels, setChartLineLabelDecimals, setChartLineLabelFormat, setChartLineLabelPos, setChartLinkFormat, setChartPalette, setChartRangeText, setChartSeparateSheet, setChartSeriesLabels, setChartShowAxisTitles, setChartShowAxisX, setChartShowAxisXTitle, setChartShowAxisY, setChartShowAxisY2, setChartShowAxisY2Title, setChartShowAxisYTitle, setChartSubtitle, setChartTab, setChartTitle, setChartValueCols, setEditingChartId, setShowChart, showToast, toggleComboAxes };
  const settingsModalCtx: SettingsModalCtx = { agentKey, aiPrefs, autoSave, forgetAgentKey, has, resetAllSettings, setAgentKey, setSettingsTab, setShowSettings, settingsTab, showToast, toggleFeature, uiPrefs, updateAiPrefs, updateAutoSave, updateUiPrefs };
  const summaryModalCtx: SummaryModalCtx = { fieldMenu, moveField, onBuildSummary, setFieldMenu, setShowSummary, setSumCfg, sumCfg, summaryColEstimate, summaryFieldsState: summaryFieldsState!, summaryFieldTypes, summaryHeaderLooksData, typeOverrides };

  /* 透视表（PB-4）：向导上下文 + 弹窗上下文（照 summary 一组） */
  const pivotWizardCtx: PivotWizardCtx = {
    activeDocIsSparse, activeKeyRef, dirtyRef, docsRef, ensureSummarySelection,
    nextPivotName, onOpenSummary, pivotCfg, pivotFieldTypes,
    pivotFieldsState, pivotSource, setDirty, setPivotCfg,
    setPivotFieldTypes, setPivotFieldsState, setPivotSource, setShowPivot, setStatus, showToast,
  };
  const pivotModalCtx: PivotModalCtx = {
    pivotCfg, pivotFieldTypes, pivotFieldsState: pivotFieldsState ?? [], pivotSource,
    setPivotCfg, setShowPivot, onBuildPivot,
  };
  const searchModalCtx: SearchModalCtx = { jumpToHit, makeSearchSheet, nextSearch, replaceAllHits, replaceOne, runSearch, searchFormula, searchOpts, searchPos, searchQ, searchReplace, searchResults, searchScope, setSearchFormula, setSearchOpts, setSearchPos, setSearchQ, setSearchReplace, setSearchResults, setSearchScope, setShowSearch };
  const pagesPanelCtx: PagesPanelCtx = { activeKey, activePageId, markPagesEdited, openPage, pagesRef, pagesVersion, savePagesNow, setActivePageId, setPagesVersion, setShowPages };
  const fieldMenuCtx: FieldMenuCtx = { fieldMenu: fieldMenu!, setFieldMenu, setSumCfg, setTypeOverrides, sumCfg, summaryFieldsState, summaryFieldTypes, typeOverrides };
  const helpCenterCtx: HelpCenterCtx = { helpFiltered, helpQuery, helpSelected, setHelpEntryId, setHelpMode, setHelpQuery, setShowHelp };
  const sizeDialogCtx: SizeDialogCtx = { applySizeDialog, setSizeDlg, sizeDialogFor, sizeDlg: sizeDlg! };
  const formulaConfirmModalCtx: FormulaConfirmModalCtx = { formulaConfirm: formulaConfirm!, formulaWriteValues, setFormulaConfirm, setFormulaWriteValues, showToast };
  const sheetsManagerPopoverCtx: SheetsManagerPopoverCtx = { closePop, pop: pop!, setSheetSel, setSheetTick, sheetMgr, sheetSel, sheetTick };
  /* ---------- 工具栏钉住式「更多按钮」（2026-12-24 主人定稿，替代右缘热区悬停）----------
     布局：[可滚内行 overflow hidden 无滚动条] + [钉在最右的更多按钮（在滚动内容之外，永不被裁）]，按钮只在溢出时出现。
     悬停按钮 TB_BTN_DWELL_MS 平滑滚到最右（TB_ANIM_MS ease-out）；点击在 最右/最左 间切换；
     指针离开整条工具栏无条件平滑回 0（滚轮滚过的也一样）；工具栏弹窗开着时冻结自动滚动（关掉后补回位）。
     判定与迁移逻辑在 src/toolbarHoverScroll.ts（纯函数，Node 可测）。 */
  const tbWrapRef = useRef<HTMLDivElement>(null);
  const tbHoverRef = useRef<TbHoverState>({ overflowing: false, popoverOpen: false, inside: false, right: false });
  const tbDwellRef = useRef(0);
  const tbAnimRef = useRef(0);
  const [tbOverflowing, setTbOverflowing] = useState(false);
  const [tbRight, setTbRight] = useState(false);
  function tbCancelDwell() { if (tbDwellRef.current) { window.clearTimeout(tbDwellRef.current); tbDwellRef.current = 0; } }
  function tbCancelAnim() { if (tbAnimRef.current) { cancelAnimationFrame(tbAnimRef.current); tbAnimRef.current = 0; } }
  function tbAnimateTo(to: "end" | "start") {
    const bar = actionbarRef.current;
    if (!bar) return;
    tbCancelAnim();
    const from = bar.scrollLeft;
    const toPx = targetScroll(to, bar.scrollWidth, bar.clientWidth);
    if (Math.abs(toPx - from) < 1) return;
    const t0 = performance.now();
    const step = (now: number) => {
      const el = actionbarRef.current;
      if (!el) return;
      const t = Math.min(1, (now - t0) / TB_ANIM_MS);
      el.scrollLeft = from + (toPx - from) * easeOutCubic(t);
      tbAnimRef.current = t < 1 ? requestAnimationFrame(step) : 0;
    };
    tbAnimRef.current = requestAnimationFrame(step);
  }
  function tbDispatch(e: TbHoverEvent) {
    const prev = tbHoverRef.current;
    const r = reduceTbHover(prev, e);
    tbHoverRef.current = r.state;
    if (r.state.overflowing !== prev.overflowing) setTbOverflowing(r.state.overflowing);
    if (r.state.right !== prev.right) setTbRight(r.state.right);
    tbApply(r.action);
  }
  function tbApply(a: TbHoverAction) {
    if (a.dwell === "cancel") tbCancelDwell();
    if (a.dwell === "start") {
      tbCancelDwell();
      tbDwellRef.current = window.setTimeout(() => { tbDwellRef.current = 0; tbDispatch({ type: "dwellDone" }); }, TB_BTN_DWELL_MS);
    }
    if (a.anim === "cancel") tbCancelAnim();
    if (a.anim === "end") tbAnimateTo("end");
    if (a.anim === "start") tbAnimateTo("start");
  }
  function tbSyncOverflow() {
    const bar = actionbarRef.current;
    if (!bar) return;
    const ov = isOverflowing(bar.scrollWidth, bar.clientWidth);
    if (tbHoverRef.current.overflowing !== ov) tbDispatch({ type: "overflow", value: ov });
  }
  const tbOnEnter = () => { tbSyncOverflow(); tbDispatch({ type: "enter" }); };
  const tbOnLeave = () => tbDispatch({ type: "leave" });
  const tbOnBtnEnter = () => tbDispatch({ type: "btnHover" });
  const tbOnBtnLeave = () => tbDispatch({ type: "btnLeave" });
  const tbOnBtnClick = () => tbDispatch({ type: "btnClick" });
  // 弹层开/关：开着时冻结自动滚动（取消停留与进行中的动画），关掉后若指针已离开则补一次回位
  useEffect(() => {
    tbDispatch({ type: "popover", open: !!pop });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pop]);
  // 滚轮转横向滚动（preventDefault 需要非 passive 监听）；窗口尺寸变化时同步溢出标记
  useEffect(() => {
    const bar = actionbarRef.current;
    if (!bar) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (!isOverflowing(bar.scrollWidth, bar.clientWidth)) return;
      e.preventDefault();
      bar.scrollLeft += e.deltaY;
      tbDispatch({ type: "wheel" });
    };
    const onResize = () => tbSyncOverflow();
    bar.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", onResize);
    return () => {
      bar.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", onResize);
      tbCancelDwell();
      tbCancelAnim();
    };
  }, []);
  // 溢出标记跟随 功能开关/语言/图标大小：这些变化只改内行内容宽度、不改条盒尺寸，ResizeObserver 不触发
  const tbSig = `${getLang()}|${uiPrefs.iconSize}|${Object.keys(ALL_ON).map((k) => (features[k] !== false ? "1" : "0")).join("")}`;
  useEffect(() => {
    tbSyncOverflow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tbSig]);

  // 顶栏真实底边 → --agent-top（侧栏/元数据面板的 fixed top 跟随实际标题栏+工具栏高度；极简模式无工具栏时自动落到标题栏底）
  useLayoutEffect(() => {
    const root = document.documentElement;
    const titleEl = titlebarRef.current;
    const barEl = tbWrapRef.current;
    const sync = () => {
      const a = barEl?.getBoundingClientRect();
      const t = titleEl?.getBoundingClientRect();
      const bottom = a && a.height > 0 ? a.bottom : (t ? t.bottom : 0);
      if (bottom > 0) root.style.setProperty("--agent-top", `${Math.round(bottom)}px`);
    };
    sync();
    const ro = new ResizeObserver(sync);
    if (titleEl) ro.observe(titleEl);
    if (barEl) ro.observe(barEl);
    window.addEventListener("resize", sync);
    return () => { ro.disconnect(); window.removeEventListener("resize", sync); };
  }, [uiPrefs.minimal, uiPrefs.iconSize]);


  return (
    // zoomCtl / gridlineBtn 控制的是 Univer 自己渲染的底栏控件（缩放滑块、网格线切换按钮），不是我们的 JSX，
    // 所以用根节点类 + CSS 隐藏（选择器见 App.css 的 .hide-zoom-ctl / .hide-gridline-btn）
    <div className={"app" + (isTauri && IS_MAC ? " mac" : "") + (uiPrefs.minimal ? " minimal" : "") + (showAgent ? " agent-open" : "") + (showMeta ? " meta-open" : "") + (!has("zoomCtl") ? " hide-zoom-ctl" : "") + (!has("gridlineBtn") ? " hide-gridline-btn" : "")}
      style={{ "--agent-w": `${aiPrefs.agentWidthPx}px` } as React.CSSProperties}>
      {/* ---------- 第一行：标题（Logo + 工作簿标签 + 状态） ----------
          0.2.1 桌面端这行就是窗口的标题栏：整行 data-tauri-drag-region="deep" 可拖动窗口
          （拖拽脚本自动放行行内按钮/输入类交互元素，双击空白区切换最大化，见 tauri 注入的 drag.js）。
          macOS 用系统红绿灯（overlay 标题栏，行左 80px 让位，.mac .titlebar）；
          Windows 去掉原生边框后行右自绘 最小化/最大化/关闭 三钮。 */}
      <div className="topbar titlebar" ref={titlebarRef} data-tauri-drag-region="deep">
        {has("fullscreenBtn") && (
          <button
            className="logo"
            title={tr("app.tip.fullscreenToggle")}
            onClick={() => {
              if (document.fullscreenElement) document.exitFullscreen?.();
              else document.documentElement.requestFullscreen?.().catch(() => showToast(tr("app.err.noFullscreen")));
            }}
          >
            {/* 标志和应用图标是同一个图形（scripts/make-logo.py 生成）；名字在旁边，图片不重复读出来 */}
            <img className="logo-badge" src={logoMark} alt="" draggable={false} />
            <span className="logo-name">SheetPi</span>
          </button>
        )}
        {/* 工作簿列表按钮（0.2.1 主人定稿）：SheetPi 图标之后、第一个页签之前。
            悬停弹出全部打开的工作簿列表（沿用工具栏悬停弹层参数：enter 立即弹出，移出按钮与列表经
            hoverCloseDelay 收起，Esc/点外部收起）；页签被挤出视野时显示小圆点角标；
            点击按钮本身开合（兜底，触屏/键盘可达）。 */}
        <button
          className={"icon-btn doc-list-btn" + (docTabsOverflow ? " has-more" : "") + (pop?.kind === "docList" ? " on" : "")}
          title={tr("app.tip.docList")}
          aria-label={tr("app.tip.docList")}
          onMouseEnter={(e) => openPop("docList", e.currentTarget)}
          onClick={(e) => (pop?.kind === "docList" ? closePop() : openPop("docList", e.currentTarget))}
        ><Icon name="toc" /></button>
        <div className="doc-tabs">
          {docs.map((d) => (
            <div key={d.key} className={"doc-tab" + (d.key === activeKey ? " active" : "")} title={d.name}>
              <button className="doc-tab-name" onClick={() => switchDoc(d.key)}>
                {(d.key === activeKey ? dirty : d.dirty) && <span className="doc-dot">●</span>}
                <span className="doc-name">{d.name}</span>
              </button>
              <button className="doc-close" title={tr("app.tip.close")} onClick={(e) => { e.stopPropagation(); closeDoc(d.key); }}>×</button>
            </div>
          ))}
          <button className="tab-add" title={tr("app.tip.newSheet")} onClick={onNew}>＋</button>
        </div>
        <span className="grow" />
        {has("autosave") && (
          <label className="autosave" title={tr("app.tip.autoSave")}>
            <input type="checkbox" checked={autoSave} onChange={(e) => updateAutoSave(e.target.checked)} />
            <span className="switch" />
          </label>
        )}
        {has("status") && <span className={"status" + (dirty ? " dirty" : "")}>{status.startsWith("k:") ? tr(status.slice(2) as never) : status}</span>}
        {has("minimalBtn") && (
          <button className="icon-btn minimal-btn"
            title={uiPrefs.minimal ? tr("app.tip.exitFocusMode") : tr("app.tip.focusMode")}
            onClick={() => updateUiPrefs({ minimal: !uiPrefs.minimal })}>
            <IconArrowBarUp size={18} stroke={1.7} />
          </button>
        )}
        {isTauri && has("native") && (
          <button className="icon-btn native-btn" title={tr("app.tip.nativeWindow")} onClick={() => void openNativeData()}>{tr("app.btn.native")}</button>
        )}
        {/* meta/skills/pages 与 ai 同排：细分开关与 ai 取与，老用户关掉 ai 时整排仍然消失（行为不变） */}
        {has("ai") && has("meta") && (
          <button className={"icon-btn meta-btn" + (showMeta ? " on" : "")} title={tr("app.tip.meta")}
            aria-label={tr("app.tip.openMeta")} onClick={() => { logFeature(showMeta ? "meta.close" : "meta.open"); setShowMeta((v) => !v); setShowAgent(false); }}>
            <IconDatabase size={17} stroke={1.7} />
          </button>
        )}
        {has("ai") && (
          <button className={"icon-btn" + (showAgent ? " on" : "")} title={tr("app.tip.assistant")}
            aria-label={tr("app.tip.openAssistant")} onClick={() => { logFeature(showAgent ? "ai.close" : "ai.open"); setShowVoice(false); setShowAgent((v) => !v); setShowMeta(false); }}>
            <IconRobot size={18} stroke={1.7} />
          </button>
        )}
        {has("ai") && has("skills") && (
          <button className="icon-btn" title={tr("app.tip.skills")} aria-label={tr("app.tip.openSkills")}
            onClick={() => { logFeature("skills.open"); setShowSkills(true); }}>
            <IconSparkles size={17} stroke={1.7} />
          </button>
        )}
        {has("ai") && has("pages") && (
          <button className="icon-btn" title={tr("app.tip.pages")} aria-label={tr("app.tip.openPages")}
            onClick={() => { logFeature("pages.open"); setShowPages(true); }}>
            <IconLayoutDashboard size={17} stroke={1.7} />
          </button>
        )}
        {has("helpBtn") && (
          <button className={"icon-btn help-btn" + (helpMode ? " on" : "")}
            title={helpMode ? tr("app.tip.exitHelpMode") : tr("app.tip.helpCenter")}
            aria-label={helpMode ? tr("app.tip.exitHelpMode") : tr("app.tip.openHelpCenter")}
            onClick={() => {
              logFeature(helpMode ? "help.mode.close" : "help.open");
              if (helpMode) { setHelpMode(false); setHelpHover(null); }
              else setShowHelp(true);
            }}><IconHandStop size={17} stroke={1.7} /></button>
        )}
        <button className="icon-btn settings-gear" title={tr("app.tip.settings")} onClick={() => { logFeature("settings.open"); setShowSettings(true); }}>
          <IconSettings size={18} stroke={1.7} />
        </button>
        {/* Windows 端自绘窗口三钮（0.2.1：原生标题栏已并入页签行）。macOS 用系统红绿灯，不渲染。
            关闭钮走 close() → Rust CloseRequested：与原生 X 完全同一条路（关到托盘 / 未保存握手都复用） */}
        {isTauri && !IS_MAC && (
          <div className="win-controls">
            <button className="win-btn" title={tr("app.tip.minimize")} onClick={() => void getCurrentWindow().minimize()}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5h10" stroke="currentColor" fill="none" /></svg>
            </button>
            <button className="win-btn" title={tr("app.tip.maximizeRestore")} onClick={() => void getCurrentWindow().toggleMaximize()}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" fill="none" /></svg>
            </button>
            <button className="win-btn win-close" title={tr("app.tip.close")} onClick={() => void getCurrentWindow().close()}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" fill="none" /></svg>
            </button>
          </div>
        )}
      </div>

      {largeFileNotice && (
        <div className="large-file-notice">
          <span>{largeFileNotice.sparse ? trf("app.notice.sparseMode", { rows: largeFileNotice.rows.toLocaleString(), cols: largeFileNotice.cols }) : trf("app.notice.largeFile", { cells: largeFileNotice.cells.toLocaleString(), rows: largeFileNotice.rows.toLocaleString(), cols: largeFileNotice.cols })}</span>
          {!largeFileNotice.sparse && <button className="large-file-open" onClick={openDataQuery}>{tr("app.btn.sqlWindow")}</button>}
          <button onClick={() => setLargeFileNotice(null)} title={tr("app.tip.closeNotice")}>×</button>
        </div>
      )}
      {pivotNotice && (
        <div className="pivot-notice">
          <span>{trf("app.notice.pivotDetail", { n: pivotNotice.count, sheets: pivotNotice.sheets.length ? trf("app.label.sheetsInParens", { list: pivotNotice.sheets.join(tr("common.listSeparator")) }) : "" })}{(pivotNotice.extras?.length ?? 0) > 0 ? ` ${tr("app.notice.pivotExtras")}` : ""}</span>
          {/* 关闭按钮必须保持 DOM 第一位（e2e 15.7c 依赖）：靠 order:2 排到最右；新按钮放它后面、同样 order:1（与「查看」同排） */}
          <button onClick={() => setPivotNotice(null)} title={tr("app.tip.closeNotice")} style={{ order: 2 }}>×</button>
          {has("summary") && !activeDocIsSparse() && (
            <button
              className="pivot-refresh-btn"
              title={tr("pivot.refreshTip")}
              aria-label={tr("pivot.refreshTip")}
              onClick={() => void onPivotNoticeRefresh()}
              style={{
                order: 1, fontSize: 11.5, lineHeight: 1.3, padding: "3px 9px", border: "1px solid rgba(138,75,0,0.3)",
                borderRadius: 6, background: "transparent", color: "inherit", cursor: "pointer", whiteSpace: "nowrap",
              }}
            >{tr("pivot.refreshBtn")}</button>
          )}
          <button
            className="pivot-view-btn"
            onClick={openPivotInfo}
            style={{
              order: 1, fontSize: 11.5, lineHeight: 1.3, padding: "3px 9px", border: "1px solid rgba(138,75,0,0.3)",
              borderRadius: 6, background: "transparent", color: "inherit", cursor: "pointer", whiteSpace: "nowrap",
            }}
          >{tr("pivot.view")}</button>
        </div>
      )}

      {/* 透视选中工具条（PV2-3/PV2-4，蓝本 §5.1-B 完整三按钮形态）：选区落进某张透视表的
          location 时浮现。画布上方悬浮，非模态。会话表（含导入改档过户的）：刷新｜字段面板｜信息；
          导入表只在「可转换」时给编辑入口，不可转换的给 信息（只读视图 + 逐条原因）。
          PV2-5：选中页字段值格时，条上多一个该页字段的原生下拉（改选即应用，蓝本 §5.4 已裁口径）
      {/* 面板浮窗开着时工具条隐藏（0.1.12 既有口径）；面板关掉后排序/筛选照常可用 */}
      {pivotBar && !activeDocIsSparse() && has("summary") && !pivotPanel && (
        <div className="pivot-sel-bar" role="toolbar" aria-label={tr("pivot.pv2.toolbar")} data-pivot={pivotBar.name}>
          <span className="pivot-sel-bar-name">{pivotBar.name}</span>
          {pivotBar.page && (() => {
            const sel = pivotBar.page.sel;
            const value = sel === undefined || sel === null ? "" : Array.isArray(sel) ? "__multi__" : sel;
            return (
              <select
                className="pivot-page-select"
                data-pivot-page={pivotBar.page.field}
                title={`${tr("pivot.pv2.pageField")}: ${pivotBar.page.field}`}
                aria-label={`${tr("pivot.pv2.pageField")}: ${pivotBar.page.field}`}
                value={value}
                onChange={(e) => void onPivotBarPageSelect(pivotBar.name, pivotBar.page!.field, e.target.value)}
              >
                <option value="">{tr("pivot.pageAll")}</option>
                {pivotBar.page.options.map((o) => <option key={o} value={o}>{o}</option>)}
                {value === "__multi__" && <option value="__multi__" disabled>{tr("pivot.pageMulti")}</option>}
              </select>
            );
          })()}
          <button className="pivot-sel-bar-btn" title={tr("pivot.refreshTip")} aria-label={tr("pivot.refreshTip")}
            onClick={() => void onPivotBarRefresh(pivotBar.name)}>{tr("pivot.refreshBtn")}</button>
          {/* ④ 行/列标签格上的原生排序/筛选（同一重算管线；升降序按当前档切换，筛选弹值清单） */}
          {pivotBar.label && (() => {
            const wb2 = (getAPI() as any)?.getActiveWorkbook?.();
            const unit2 = String(wb2?.getId?.() ?? "");
            const barDef = getPivotDefs(unit2).find((d) => d.spec?.name === pivotBar.name);
            const sortDir = barDef?.spec?.sorts?.find((s) => s.field === pivotBar.label!.field)?.dir;
            return (
              <span className="pivot-bar-label-ops" role="group" aria-label={pivotBar.label.field}>
                <button className="pivot-sel-bar-btn" data-pivot-sort={sortDir === "asc" ? "on" : "off"} title={trf("pivot.pv2.sortAsc", { field: pivotBar.label.field })}
                  onClick={() => void onPivotBarSort(pivotBar.name, pivotBar.label!.field, "asc")}>{tr("pivot.sortAsc")}</button>
                <button className="pivot-sel-bar-btn" data-pivot-sort={sortDir === "desc" ? "on" : "off"} title={trf("pivot.pv2.sortDesc", { field: pivotBar.label.field })}
                  onClick={() => void onPivotBarSort(pivotBar.name, pivotBar.label!.field, "desc")}>{tr("pivot.sortDesc")}</button>
                <button className="pivot-sel-bar-btn pivot-bar-filter-entry" data-pivot-filter={barDef?.spec?.fieldFilters?.[pivotBar.label.field]?.length ? "on" : "off"}
                  title={trf("pivot.pv2.labelFilter", { field: pivotBar.label.field })}
                  onClick={(e) => {
                    const def3 = getPivotDefs(unit2).find((d) => d.spec?.name === pivotBar.name);
                    if (!def3) return;
                    let options: string[] = [];
                    try {
                      const grid = readPivotSourceGrid(wb2, def3.spec.source, getLang()).grid;
                      const colIdx = pivotFieldNames(grid).indexOf(pivotBar.label!.field);
                      if (colIdx >= 0) options = pivotAxisLabels(grid, colIdx, { lang: getLang() });
                    } catch { options = []; }
                    setPivotLabelFilter({ pivot: pivotBar.name, field: pivotBar.label!.field, options, selected: def3.spec.fieldFilters?.[pivotBar.label!.field] ?? null, anchor: e.currentTarget });
                  }}>{tr("pivot.filter")}</button>
              </span>
            );
          })()}
          {(pivotBar.origin === "created" || pivotBar.convertible) && (
            <button className="pivot-sel-bar-btn pivot-panel-entry" title={tr("pivot.pv2.panelTitle")}
              onClick={() => openPivotFieldPanel(pivotBar.name)}>{tr("pivot.pv2.editFields")}</button>
          )}
          <button className="pivot-sel-bar-btn pivot-info-entry" title={tr("pivot.view")} aria-label={tr("pivot.view")}
            onClick={() => openPivotInfo()}>{tr("pivot.view")}</button>
        </div>
      )}

      {/* ④2 值清单筛选弹层（mask 的兄弟节点位置；OK/清除走 onPivotBarLabelFilter 写回重算） */}
      {pivotLabelFilter && (
        <PivotLabelFilter
          anchor={pivotLabelFilter.anchor}
          field={pivotLabelFilter.field}
          selected={pivotLabelFilter.selected}
          options={pivotLabelFilter.options}
          onApply={(sel) => void onPivotBarLabelFilter(pivotLabelFilter.pivot, pivotLabelFilter.field, sel)}
          onClose={() => setPivotLabelFilter(null)}
        />
      )}

      {/* ---------- 第二行：全部功能按钮 ---------- */}
      {/* 2026-12-24：单行永不换行；溢出时右侧钉住「更多按钮」（在滚动内容外不被裁）：悬停/点击平滑滚动，离开回最左，见 toolbarHoverScroll.ts */}
      <div className="tb-wrap" ref={tbWrapRef} onPointerEnter={tbOnEnter} onPointerLeave={tbOnLeave}>
        <div className="formatbar actionbar" ref={actionbarRef}>

        {has("new") && <button className="icon-btn" title={tr("app.menu.new")} onClick={onNew}><Icon name="new" /></button>}
        {has("open") && <button className="icon-btn" title={tr("app.menu.open")} onClick={onOpen}><Icon name="open" /></button>}
        {has("save") && <button className="icon-btn" title={tr("app.menu.save")} onClick={() => doSave()}><Icon name="save" /></button>}
        {has("saveAs") && <button className="icon-btn" title={tr("app.status.savingAs")} onClick={onSaveAs}><Icon name="saveAs" /></button>}
        {/* 导出 CSV 有自己独立的开关。以前它嵌在“另存为”的判断里、跟着另存为显隐，那是代码位置造成的，不是设计：
            设置里它显示成独立开关，开关开着按钮却不出现会让人摸不着头脑 */}
        {has("exportCsv") && (
          <button className="icon-btn txt-btn" title={tr("app.menu.exportCsv")} aria-label={tr("app.btn.exportCsv")} onClick={() => void onExportCsv()}>
            <span className="txt-icon">CSV</span>
          </button>
        )}
        {has("undo") && (
          <button className="icon-btn daily-undo" title={tr("app.menu.undo")} aria-label={tr("app.menu.undoShort")}
            disabled={undoRedoCount.undos <= 0}
            onClick={() => { try { void getAPI().undo(); } catch { /* 引擎未就绪 */ } }}><Icon name="undo" /></button>
        )}
        {has("redo") && (
          <button className="icon-btn daily-redo" title={tr("app.menu.redo")} aria-label={tr("app.menu.redoShort")}
            disabled={undoRedoCount.redos <= 0}
            onClick={() => { try { void getAPI().redo(); } catch { /* 引擎未就绪 */ } }}><Icon name="redo" /></button>
        )}
        {has("recents") && (
          <button className="icon-btn" title={tr("app.menu.recents")}
            onMouseEnter={(e) => openPop("recents", e.currentTarget)}
            onClick={(e) => (pop?.kind === "recents" ? closePop() : openPop("recents", e.currentTarget))}>
            <Icon name="clock" />
          </button>
        )}
        <span className="sep" />
        {has("beautify") && (
          <button className="icon-btn" title={tr("app.menu.beautify")} onClick={beautifyHeader}><Icon name="beautify" /></button>
        )}
        {has("filter") && (
          <button className="icon-btn" title={tr("app.menu.filter")} onClick={onToggleFilter}><Icon name="filter" /></button>
        )}
        {has("text2num") && (
          <button className="icon-btn txt-btn" title={tr("app.menu.text2num")} onClick={onText2Num}>
            <span className="txt-icon">123</span>
          </button>
        )}
        {has("sort") && (
          <>
            <button className="icon-btn" title={tr("app.menu.sortAsc")} onClick={() => void onSort("asc")}><Icon name="asc" /></button>
            <button className="icon-btn" title={tr("app.menu.sortDesc")} onClick={() => void onSort("desc")}><Icon name="desc" /></button>
          </>
        )}
        {has("summary") && (
          <button className="icon-btn txt-btn" title={tr("app.menu.summary")} onClick={onOpenSummary}>
            <span className="txt-icon">Σ</span>
          </button>
        )}
        {/* 数据透视表：复用 summary 开关（规划 §5.2.4 不新增功能开关），按钮放在 Σ 旁边 */}
        {has("summary") && (
          <button className="icon-btn" title={tr("app.menu.pivot")} onClick={onOpenPivot}>
            <Icon name="pivotGrid" />
          </button>
        )}
        {has("sql") && (
          <button className="icon-btn txt-btn" title={tr("app.menu.dataWindow")} onClick={openDataQuery}>
            <span className="txt-icon">SQL</span>
          </button>
        )}
        {has("chart") && (
          <button className="icon-btn" title={tr("app.menu.chart")} onClick={openChartModal}>
            <Icon name="chart" />
          </button>
        )}
        {has("chartCollection") && (
          <button className="icon-btn" title={tr("app.menu.chartCollection")} onClick={collectCharts}>
            <Icon name="chartCollection" />
          </button>
        )}
        {has("dataTools") && (
          <button className="icon-btn" title={tr("app.menu.dataTools")}
            onMouseEnter={(e) => openPop("dataTools", e.currentTarget)}
            onClick={(e) => (pop?.kind === "dataTools" ? closePop() : openPop("dataTools", e.currentTarget))}><Icon name="tools" /></button>
        )}
        {has("dateTools") && (
          <button className="icon-btn" title={tr("app.menu.dateExtract")}
            onMouseEnter={(e) => openPop("dateTools", e.currentTarget)}
            onClick={(e) => (pop?.kind === "dateTools" ? closePop() : openPop("dateTools", e.currentTarget))}><Icon name="calendar" /></button>
        )}
        {/* 格式栏：formatbar 是整条的总开关；里面再按视觉上独立的按钮组细分（fb* 开关）。
            每个分组按钮只挂自己的 fb* 开关，同一按钮不出现在两个开关里；组间分隔线跟着后面的组走 */}
        {has("formatbar") && (<>
        {has("fbFont") && (<>
        <span className="sep" />
        <select className="fb-select fb-font" title={tr("app.format.font")} value={fmt.fontFamily}
          onChange={(e) => { applyFont(e.target.value); setFmt((p) => ({ ...p, fontFamily: e.target.value })); }}>
          {FONT_OPTIONS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select className="fb-select fb-size" title={tr("app.format.size")} value={fmt.fontSize}
          onChange={(e) => { const n = Number(e.target.value); applySize(n); setFmt((p) => ({ ...p, fontSize: n })); }}>
          {SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        </>)}
        {has("fbStyles") && (<>
        <span className="fb-sep" />
        <button className={"fb-btn" + (fmt.bold ? " on" : "")} title={tr("app.format.bold")} onClick={() => { applyBold(); setFmt((p) => ({ ...p, bold: !p.bold })); }}><span className="glyph glyph-b">B</span></button>
        <button className={"fb-btn" + (fmt.italic ? " on" : "")} title={tr("app.format.italic")} onClick={() => { applyItalic(); setFmt((p) => ({ ...p, italic: !p.italic })); }}><span className="glyph glyph-i">I</span></button>
        <button className={"fb-btn" + (fmt.underline ? " on" : "")} title={tr("app.format.underline")} onClick={() => { applyUnderline(); setFmt((p) => ({ ...p, underline: !p.underline })); }}><span className="glyph glyph-u">U</span></button>
        </>)}
        {has("fbPainter") && (
          <button className={"fb-btn" + (painterOn ? " on" : "")} title={tr("app.format.painter")} onClick={copyFormat}><Icon name="painter" /></button>
        )}
        {has("fbTextColor") && (
          <button className="fb-color" title={tr("app.format.fontColor")}
            onMouseEnter={(e) => openPop("color", e.currentTarget)}
            onClick={(e) => (pop?.kind === "color" ? closePop() : openPop("color", e.currentTarget))}>
            <span className="fb-color-a">A</span>
            <span className="fb-color-bar" style={{ background: fmt.color }} />
          </button>
        )}
        {has("fbBgColor") && (
          <button className="fb-color" title={tr("app.format.fillColor")}
            onMouseEnter={(e) => openPop("bg", e.currentTarget)}
            onClick={(e) => (pop?.kind === "bg" ? closePop() : openPop("bg", e.currentTarget))}>
            <Icon name="bgfill" />
            <span className="fb-color-bar" style={{ background: fmt.bg }} />
          </button>
        )}
        {has("fbHAlign") && (<>
        <span className="fb-sep" />
        <button className="fb-btn"
          title={trf("app.format.hAlign", { cur: fmt.hAlign === "center" ? tr("app.align.center") : fmt.hAlign === "right" ? tr("app.align.right") : tr("app.align.left") })}
          onMouseEnter={(e) => openPop("align", e.currentTarget)}
          onClick={(e) => (pop?.kind === "align" ? closePop() : openPop("align", e.currentTarget))}>
          <Icon name={fmt.hAlign === "center" ? "alignCenter" : fmt.hAlign === "right" ? "alignRight" : "alignLeft"} />
        </button>
        </>)}
        {has("fbVAlign") && (
          <button className="fb-btn" title={trf("app.format.vAlign", { cur: fmt.vAlign === "top" ? tr("app.align.top") : fmt.vAlign === "middle" ? tr("app.align.center") : tr("app.align.bottom") })}
            onMouseEnter={(e) => openPop("valign", e.currentTarget)}
            onClick={(e) => (pop?.kind === "valign" ? closePop() : openPop("valign", e.currentTarget))}>
            <Icon name={fmt.vAlign === "top" ? "valignTop" : fmt.vAlign === "middle" ? "valignMiddle" : "valignBottom"} />
          </button>
        )}
        {has("fbWrap") && (
          <button className={"fb-btn" + (fmt.wrap ? " on" : "")} title={tr("app.format.wrap")} onClick={() => { applyWrap(); setFmt((p) => ({ ...p, wrap: !p.wrap })); }}><Icon name="wrap" /></button>
        )}
        {has("fbMerge") && (
          <button className="fb-btn" title={tr("app.format.merge")} onClick={toggleMerge}><Icon name="merge" /></button>
        )}
        {has("fbBorder") && (
          <button className="fb-btn" title={tr("app.format.border")} onClick={toggleBorder}><Icon name="border" /></button>
        )}
        {has("fbClear") && (
          <button className="fb-btn" title={tr("app.format.clear")}
            onMouseEnter={(e) => openPop("clear", e.currentTarget)}
            onClick={(e) => (pop?.kind === "clear" ? closePop() : openPop("clear", e.currentTarget))}><Icon name="eraser" /></button>
        )}
        {has("fbNumFmt") && (
          <button className="fb-btn" title={tr("app.format.numberFormat")}
            onMouseEnter={(e) => openPop("numfmt", e.currentTarget)}
            onClick={(e) => (pop?.kind === "numfmt" ? closePop() : openPop("numfmt", e.currentTarget))}>
            <span className="fb-numfmt-icon">0.0</span>
          </button>
        )}
        </>)}
        {has("freeze") && (
          <button className="fb-btn" title={tr("app.format.freeze")}
            onMouseEnter={(e) => openPop("freeze", e.currentTarget)}
            onClick={(e) => (pop?.kind === "freeze" ? closePop() : openPop("freeze", e.currentTarget))}><Icon name="freeze" /></button>
        )}
        {has("group") && (
          <button className="fb-btn" title={tr("app.format.group")}
            onMouseEnter={(e) => openPop("group", e.currentTarget)}
            onClick={(e) => (pop?.kind === "group" ? closePop() : openPop("group", e.currentTarget))}><Icon name="group" /></button>
        )}
        {has("rowColSize") && (
          <button className="fb-btn daily-size-btn" title={tr("app.format.resize")} onClick={openSizeDialog}><Icon name="rowcolsize" /></button>
        )}
        {has("sheets") && (
          <button className="fb-btn" title={tr("app.menu.sheets")}
            onMouseEnter={(e) => openPop("sheets", e.currentTarget)}
            onClick={(e) => (pop?.kind === "sheets" ? closePop() : openPop("sheets", e.currentTarget))}><Icon name="sheets" /></button>
        )}
        {has("toc") && (
          <button className="fb-btn" title={tr("app.menu.toc")} onClick={() => void buildToc()}><Icon name="toc" /></button>
        )}
        {has("search") && (
          <button className="fb-btn" title={tr("app.menu.find")} onClick={() => { setSearchActive(false); setShowSearch(true); }}><Icon name="search" /></button>
        )}
        </div>
        {tbOverflowing && (
          <button className="tb-more-btn" title={tr("app.toolbar.more")} aria-label={tr("app.toolbar.more")}
            onPointerEnter={tbOnBtnEnter} onPointerLeave={tbOnBtnLeave} onClick={tbOnBtnClick}>{tbRight ? "«" : "»"}</button>
        )}
      </div>

      {/* ---------- 第三行：公式栏（可展开；formulaBar 开关关掉时隐藏，单元格内仍可直接输入） ---------- */}
      {has("formulaBar") && (
        <div className={"formulabar" + (formulaExpanded ? " expanded" : "")}>
          <span className="fb-addr" title={tr("app.formula.currentCell")}>{addr}</span>
          <span className="fb-fx">fx</span>
          <textarea
            className="fb-formula-input"
            rows={formulaExpanded ? Math.min(12, Math.max(2, formulaText.split("\n").length + 1)) : 1}
            value={formulaText}
            placeholder={tr("app.formula.placeholder")}
            onFocus={() => setFormulaFocus(true)}
            onBlur={() => setFormulaFocus(false)}
            onChange={(e) => setFormulaText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !(e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                // 回车只提交到活动单元格（选区左上角），并让内核移动选区；填满整个选区只留给 ⌘Enter
                commitFormula(false);
                (e.target as HTMLTextAreaElement).blur(); return;
              }
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                commitFormula(true);
                showToast(tr("app.status.fillingAll"));
                return;
              }
              if (e.key === "Escape") { setFormulaFocus(false); refreshFmt(); }
            }}
          />
          <button className="fb-expand" title={formulaExpanded ? tr("app.formula.collapse") : tr("app.formula.expand")}
            onClick={() => setFormulaExpanded((v) => !v)}>
            {formulaExpanded ? <IconChevronUp size={14} stroke={1.9} /> : <IconChevronDown size={14} stroke={1.9} />}
          </button>
        </div>
      )}

      {backupOffer && (
        <div className="backup-banner">
          {trf("app.backup.detected", { name: backupOffer.name, time: new Date(backupOffer.ts).toLocaleString(getLang(), { hour12: false }) })}
          <button className="primary" onClick={async () => {
            const b = await getBackup();
            if (b?.snapshot) {
              await addDoc(b.snapshot, b.name, null);
              dirtyRef.current = true; setDirty(true); setStatus("k:app.toast.backupRestored");
            }
            setBackupOffer(null);
          }}>{tr("app.backup.restore")}</button>
          <button onClick={async () => { await clearBackup(); setBackupOffer(null); }}>{tr("app.backup.discard")}</button>
        </div>
      )}

      {/* 关窗 / 关标签的「保存 / 不保存 / 取消」三选（Windows 上 window.confirm 不可用，见 closeGate 状态处说明） */}
      {closeGate && (
        <div className="modal-mask" onClick={() => { closeGate.resolve("cancel"); setCloseGate(null); }}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{tr("app.confirm.closeUnsavedTitle")}</div>
            <div className="modal-hint">{trf("app.confirm.closeUnsavedHint", { names: closeGate.names.join(tr("common.listSeparator")) })}</div>
            <div className="modal-actions">
              <button onClick={() => { closeGate.resolve("cancel"); setCloseGate(null); }}>{tr("common.cancel")}</button>
              <button onClick={() => { closeGate.resolve("discard"); setCloseGate(null); }}>{tr("app.confirm.closeUnsavedBtnDiscard")}</button>
              <button className="primary" onClick={() => { closeGate.resolve("save"); setCloseGate(null); }}>{tr("app.confirm.closeUnsavedBtnSave")}</button>
            </div>
          </div>
        </div>
      )}

      {/* 通用确认弹窗（appConfirm，Windows 测试 ⑨）：window.confirm 被 Tauri dialog 插件垫成
          async 函数，同步调用点拿到 Promise 恒真值等于自动点「确定」。点遮罩 = 取消。 */}
      {confirmGate && (
        <div className="modal-mask" data-app-confirm="1" onClick={() => settleConfirm(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            {confirmGate.opts.title ? <div className="modal-title">{confirmGate.opts.title}</div> : null}
            <div className="modal-hint">{confirmGate.message}</div>
            <div className="modal-actions">
              <button onClick={() => settleConfirm(false)}>{confirmGate.opts.cancelText ?? tr("common.cancel")}</button>
              <button className={confirmGate.opts.danger ? "danger" : "primary"} onClick={() => settleConfirm(true)}>{confirmGate.opts.okText ?? tr("common.confirm")}</button>
            </div>
          </div>
        </div>
      )}

      {/* 应用内输入弹窗（appPrompt，Windows 第二批 ③）：WebView2 不支持 window.prompt（无界面、
          直接返回 null），需要用户输入的流程改走这里。点遮罩 = 取消（resolve(null)）；
          回车 = 确认、Esc = 取消（中文输入法选词回车不当确认）。 */}
      {promptGate && (
        <div className="modal-mask" onClick={() => settlePrompt(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            {promptGate.opts.title ? <div className="modal-title">{promptGate.opts.title}</div> : null}
            <div className="modal-hint">{promptGate.message}</div>
            <input
              ref={promptInputRef}
              className="modal-input"
              defaultValue={promptGate.opts.defaultValue ?? ""}
              placeholder={promptGate.opts.placeholder}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") { e.preventDefault(); settlePrompt(promptInputRef.current?.value ?? ""); }
                else if (e.key === "Escape") { e.preventDefault(); settlePrompt(null); }
              }}
            />
            <div className="modal-actions">
              <button onClick={() => settlePrompt(null)}>{promptGate.opts.cancelText ?? tr("common.cancel")}</button>
              <button className="primary" onClick={() => settlePrompt(promptInputRef.current?.value ?? "")}>{promptGate.opts.okText ?? tr("common.confirm")}</button>
            </div>
          </div>
        </div>
      )}

      <div className="grid-wrap">
        <div
          ref={containerRef}
          className="univer-container"
          id="univer-container"
          onMouseUp={(e) => {
            if (painterOn) { applyPainter(); return; }
            // 只有点在表格画布上才触发“打开”跳转；sheet 标签栏也在容器内，不能误触发
            const target = e.target as HTMLElement;
            if (!target.closest("canvas")) return;
            tocJump();
            searchLinkJump();
          }}
        />
        <ImageOverlay images={imagesRef.current[activeKey] ?? []} version={chartVersion} />
        <ChartOverlay charts={chartsRef.current[activeKey] ?? []} version={chartVersion} onEdit={openEditChart} onMove={(id, at) => {
          const list = chartsRef.current[activeKey] ?? [];
          const old = list.find((c) => c.id === id);
          if (!old) return;
          // 拖动后记住格子 + 格内偏移：自动对齐到别的图表的边 / 中线时，位置是精确到像素的
          const col = Math.max(0, at.col);
          const row = Math.max(0, at.row);
          const offX = at.offX ?? 0, offY = at.offY ?? 0;
          if (col === old.anchor.col && row === old.anchor.row && offX === (old.anchor.offX ?? 0) && offY === (old.anchor.offY ?? 0)) return;
          const anchor: any = { ...old.anchor, col, row, offX, offY };
          // 导入的“从哪格到哪格”的图：挪动后改按大小记，不然大小会随起点变
          if (at.size && (old.anchor.toCol != null || old.anchor.toRow != null)) {
            anchor.width = at.size.width; anchor.height = at.size.height;
            delete anchor.toCol; delete anchor.toRow;
          }
          chartsRef.current[activeKey] = list.map((c) => c.id === id
            ? { ...c, anchor, anchorMoved: true }
            : c);
          setChartVersion((v) => v + 1);
          markUserEdited();
        }} onResize={(id, at) => {
          const list = chartsRef.current[activeKey] ?? [];
          const old = list.find((c) => c.id === id);
          if (!old) return;
          // 缩放后的位置：拖左 / 上边或角时左上角挪了格子，照拖动一样换成「格子 + 格内偏移」
          const col = Math.max(0, at.col);
          const row = Math.max(0, at.row);
          const offX = at.offX ?? 0, offY = at.offY ?? 0;
          const w = Math.max(1, Math.round(at.size?.width ?? 0));
          const h = Math.max(1, Math.round(at.size?.height ?? 0));
          const same = col === old.anchor.col && row === old.anchor.row
            && offX === (old.anchor.offX ?? 0) && offY === (old.anchor.offY ?? 0)
            && old.anchor.toCol == null && old.anchor.toRow == null
            && w === Math.round(Number(old.anchor.width) || 0) && h === Math.round(Number(old.anchor.height) || 0);
          if (same) return;
          // 宽高写进模型；导入的「从哪格到哪格」的图改成按大小记（同挪动），不然存盘后会弹回旧尺寸
          const anchor: any = { ...old.anchor, col, row, offX, offY, width: w, height: h };
          delete anchor.toCol;
          delete anchor.toRow;
          chartsRef.current[activeKey] = list.map((c) => c.id === id
            ? { ...c, anchor, anchorMoved: true }
            : c);
          setChartVersion((v) => v + 1);
          markUserEdited();
        }} onDelete={async (id) => {
          if (!(await appConfirm(tr("app.confirm.deleteChart"), { danger: true }))) return;
          const doomed = (chartsRef.current[activeKey] ?? []).find((c: any) => c.id === id);
          if (doomed?.source === "imported" && doomed.rawPath) {
            chartRawRef.current[activeKey] = dropImportedChartRaw(chartRawRef.current[activeKey] ?? [], String(doomed.rawPath));
          }
          chartsRef.current[activeKey] = (chartsRef.current[activeKey] ?? []).filter((c) => c.id !== id);
          setChartVersion((v) => v + 1);
          markUserEdited();
          showToast(tr("app.toast.chartDeleted"));
        }} />
        <AnimationOverlay animations={animationsRef.current[activeKey] ?? []} version={animVersion} onDelete={(id) => {
          animationsRef.current[activeKey] = (animationsRef.current[activeKey] ?? []).filter((a) => a.id !== id);
          setAnimVersion((v) => v + 1);
          markUserEdited();
        }} />
        {(() => {
          const list = pagesRef.current[activeKey] ?? [];
          const page = activePageId ? list.find((p) => p.id === activePageId) : null;
          return page ? (
            <PageOverlay
              page={page}
              pages={list}
              onSwitch={(id) => openPage(id)}
              getSelection={() => {
                try {
                  const sh = getAPI().getActiveWorkbook()?.getActiveSheet?.();
                  if (!sh) return null;
                  const rng = sh.getSelection?.()?.getActiveRange?.();
                  if (!rng) return null;
                  const ir = rng.getRange?.();
                  return {
                    sheet: sh.getSheetName?.(),
                    range: `${colLetter(ir.startColumn)}${ir.startRow + 1}:${colLetter(ir.endColumn)}${ir.endRow + 1}`,
                    values: rng.getValues?.() ?? [],
                  };
                } catch { return null; }
              }}
              setRange={(a1, values) => {
                try {
                  const rg = parseA1Range(String(a1));
                  if (!rg || !values.length) return null;
                  const sh = getAPI().getActiveWorkbook()?.getActiveSheet?.();
                  if (!sh) return null;
                  sh.getRange(rg.row, rg.col, values.length, values[0]?.length ?? 0).setValues(values);
                  markUserEdited();
                  return { written: values.length };
                } catch { return null; }
              }}
              getRange={(a1) => {
                try {
                  const rg = parseA1Range(String(a1));
                  if (!rg) return null;
                  const sh = getAPI().getActiveWorkbook()?.getActiveSheet?.();
                  if (!sh) return null;
                  return { sheet: sh.getSheetName?.(), range: a1, values: sh.getRange(rg.row, rg.col, rg.rows, rg.cols).getValues?.() ?? [] };
                } catch { return null; }
              }}
              onClose={() => openPage(null)}
              onDelete={() => {
                pagesRef.current[activeKey] = list.filter((p) => p.id !== page.id);
                openPage(null);
                setPagesVersion((v) => v + 1);
                markPagesEdited();
                savePagesNow();
              }}
            />
          ) : null;
        })()}
        <RowOutlineOverlay
          key={`row-${activeKey}-${groupVersion}`}
          groups={(groupsRef.current[activeKey] ?? []).filter((g) => g.kind === "row" && (!g.sheetId || g.sheetId === activeSheetId()))}
          onToggle={toggleGroup}
        />
        {has("footerSum") && <FooterSum info={sumInfo} onAutoSum={autoSumFromSelection} />}
        {!uiPrefs.minimal && (
          <DirectionBall
            showEdge={has("edgeNav")}
            showBall={has("navBall")}
            hidden={uiPrefs.hideNavWhenAgent && (showAgent || showMeta)}
          />
        )}
        <ColOutlineOverlay
          key={`col-${activeKey}-${groupVersion}`}
          groups={(groupsRef.current[activeKey] ?? []).filter((g) => g.kind === "col" && (!g.sheetId || g.sheetId === activeSheetId()))}
          onToggle={toggleGroup}
        />
      </div>

      {dragOver && (
        <div className="drop-overlay">
          <div className="drop-card">
            <div className="drop-icon">📄</div>
            <div>{tr("app.drop.release")}</div>
          </div>
        </div>
      )}

      {showSummary && summaryFieldsState && <SummaryModal ctx={summaryModalCtx} />}

      {showPivot && pivotFieldsState && pivotSource && <PivotModal ctx={pivotModalCtx} />}
      {pivotPanel && (
        <PivotFieldPanel
          key={`${pivotPanel.unitId}:${pivotPanel.name}`}
          data={pivotPanel}
          onClose={closePivotPanel}
          onDirty={markPivotPanelDirty}
          showToast={showToast}
        />
      )}

      {pivotInfo && (
        <PivotInfoModal ctx={{ pivots: pivotInfo.pivots, docName: pivotInfo.name, onClose: closePivotInfo }} />
      )}

      {fieldMenu && <FieldMenu ctx={fieldMenuCtx} />}

      {searchActive && !showSearch && (
        <div className="search-nav">
          <span className="search-nav-query">{trf("app.find.barQuery", { q: searchQ.trim() })}</span>
          <span className="search-nav-count">{searchPos + 1}/{searchResults.length}</span>
          <button onClick={() => void prevSearch()} title={tr("app.find.prev")}>{tr("app.find.prevShort")}</button>
          <button onClick={() => void nextSearch()} title={tr("app.find.next")}>{tr("app.find.nextShort")}</button>
          <button className="search-nav-cancel" onClick={cancelSearch} title={tr("app.find.exit")}>{tr("common.cancel")}</button>
        </div>
      )}

      {showSearch && <SearchModal ctx={searchModalCtx} />}

      {showChart && <ChartModal ctx={chartModalCtx} />}

      {helpMode && (
        <div className="help-mode-bar">
          <span>{tr("app.helpBar.hint")}</span>
          <button onClick={() => setHelpMode(false)}>{tr("app.helpBar.exit")}</button>
        </div>
      )}
      {helpMode && helpRing && (
        <div className="help-target-ring" style={{ left: helpRing.left, top: helpRing.top, width: helpRing.width, height: helpRing.height }} />
      )}
      {helpMode && helpHover && (
        <aside ref={helpFloatRef} className="help-float"
          style={helpFloatPos ? ({ left: helpFloatPos.left, top: helpFloatPos.top, transform: "none" } as CSSProperties) : undefined}>
          <div className="help-float-cat">{helpHover.category}</div>
          <div className="help-float-title">{helpHover.title}</div>
          {(() => { const b = helpButton(helpHover.id); return b ? (
            <div className="help-button-preview float">
              <span className="help-button-icon">{b.text ? <b className="help-button-text">{b.text}</b> : b.icon ? <Icon name={b.icon} /> : "?"}</span>
              <span className="help-button-label">{b.label}</span>
              <span className="help-button-tag">{tr("hc.buttonTag")}</span>
            </div>
          ) : null; })()}
          <div className="help-float-summary">{helpHover.summary}</div>
          <div className="help-float-detail">{helpHover.detail}</div>
          {helpHover.example && <div className="help-float-note">{trf("app.helpFloat.example", { v: helpHover.example })}</div>}
          {helpHover.shortcut && <div className="help-float-note">{trf("hc.shortcut", { v: helpHover.shortcut })}</div>}
          {helpHover.docs && <div className="help-float-note">{trf("app.helpFloat.docs", { v: helpHover.docs })}</div>}
        </aside>
      )}

      {opening && (
        <div className="opening-overlay" role="status" aria-live="polite">
          <div className="opening-card">
            <div className="opening-spinner" />
            <div className="opening-title">{opening.title}</div>
            <div className="opening-hint">{tr("app.opening.hint")}</div>
          </div>
        </div>
      )}

      {nativeSummary && (
        <NativeSummaryModal {...nativeSummary} onClose={() => setNativeSummary(null)}
          onCreate={(title, table) => void createNativeSummaryDoc(title, table)} />
      )}

      {nativePath && <NativeDataModal path={nativePath} onClose={() => setNativePath(null)} />}

      {showMeta && (
        <MetaPanel
          onClose={() => setShowMeta(false)}
          onSelectSheet={(sheetId: string) => {
            const wb = (getAPI() as any).getActiveWorkbook?.();
            const sh = (wb?.getSheets?.() ?? []).find((x: any) => String(x.getSheetId?.()) === sheetId);
            if (sh) { wb.setActiveSheet?.(sh); }
          }}
        />
      )}
      {(showAgent || showVoice) && (
        <AgentSidebar
          agentWidth={aiPrefs.agentWidthPx}
          onAgentWidthResize={(px: number) => updateAiPrefs({ agentWidthPx: px })}
          apiKey={agentKey}
          provider={aiProvider}
          prefsSummary={prefsPrompt(aiPrefs)}
          customInstructions={aiPrefs.customInstructions}
          connected={aiConnected}
          voiceMode={!showAgent && showVoice}
          onSwitchMode={(voice: boolean) => { setShowVoice(voice); setShowAgent(!voice); }}
          onStatus={setVoiceStatus}
          wakeWord={aiPrefs.wakeWord}
          wakeVariants={aiPrefs.wakeVariants}
          onWakeVariants={(word, list) => updateAiPrefs({ wakeVariants: { word, list } })}
          voiceName={aiPrefs.voiceName}
          voiceRate={aiPrefs.voiceRate}
          voicePitch={aiPrefs.voicePitch}
          ttsVoice={aiPrefs.ttsVoice}
          voiceSensitivity={aiPrefs.voiceSensitivity}
          voicePanelMinimized={aiPrefs.voicePanelMinimized}
          realtimeRequireWake={aiPrefs.realtimeRequireWake}
          onPrefsChange={updateAiPrefs}
          onUiPrefsChange={updateUiPrefs}
          onAutoSaveChange={updateAutoSave}
          toggleFeature={toggleFeature}
          featuresSnapshot={features}
          aiPrefsSnapshot={aiPrefs}
          uiPrefsSnapshot={uiPrefs}
          onOpenSettings={() => { setShowAgent(false); setShowVoice(false); setShowSettings(true); setSettingsTab("ai"); }}
          model={aiProvider.model}
          mode={aiPrefs.permissionMode}
          onMode={(m) => updateAiPrefs({ permissionMode: m })}
          autoCompact={aiPrefs.autoCompact}
          compactPercent={aiPrefs.compactPercent}
          summaryMaxChars={aiPrefs.summaryMaxChars}
          maxToolRounds={aiPrefs.maxToolRounds}
          compactKeep={aiPrefs.compactKeep}
          // 引用/补全用的名字目录：直接读应用状态，生产包（没有 __SHEETPI__ 调试钩子）也能用
          catalog={{
            sheets: (() => {
              try {
                return ((getAPI() as any).getActiveWorkbook?.()?.getSheets?.() ?? []).map((s: any) => String(s.getSheetName?.() ?? "")).filter(Boolean);
              } catch { return []; }
            })(),
            workbooks: (docsRef.current ?? []).map((d) => String(d.name ?? "")).filter(Boolean),
            charts: (chartsRef.current[activeKey] ?? []).map((c: any) => String(c.title ?? "")).filter(Boolean),
            pages: (pagesRef.current[activeKey] ?? []).map((p: any) => String(p.title ?? "")).filter(Boolean),
          }}
          showToolCalls={aiPrefs.showToolCalls}
          keepHistory={aiPrefs.keepHistory}
          allowWholeSheet={aiPrefs.allowWholeSheet}
          webSearch={aiPrefs.webSearch}
          onWebSearchChange={(on) => updateAiPrefs({ webSearch: on })}
          apiBus={agentApiBusRef.current}
          runTool={runAgentTool}
          runTask={runTask}
          locateTool={(name: string, args: any) => {
            const isTask = name === "task";
            const task = isTask ? String(args?.task ?? "") : name;
            const p = isTask ? (args?.params ?? {}) : (args ?? {});
            // 旧工具名（历史调用）：直接按行列选中
            const legacyBox = !isTask && ["format_range", "write_range", "clear_range", "sort_range"].includes(name)
              && Number.isFinite(Number(p?.startRow)) && Number.isFinite(Number(p?.startCol));
            if (legacyBox) {
              void runAgentTool("select_range", {
                sheet: p.sheet,
                startRow: Number(p.startRow),
                startCol: Number(p.startCol),
                rows: Math.max(1, Number(p.rows ?? 1)),
                cols: Math.max(1, Number(p.cols ?? 1)),
              });
              return;
            }
            if (!isTask && (name === "switch_sheet" || name === "delete_sheet")) {
              void runAgentTool("switch_sheet", { name: p.name });
              return;
            }
            // 现在模型发的都是 task：用任务的参数（以及名称类任务的表名）去选中并滚动
            const sheetName = typeof p.sheet === "string" && p.sheet.trim()
              ? p.sheet.trim()
              : (["switch-sheet", "new-sheet", "delete-sheet"].includes(task) ? String(p.name ?? "").trim()
                : task === "rename-sheet" ? String(p.from ?? p.to ?? "").trim() : "");
            let range = typeof p.range === "string" ? p.range.trim() : "";
            if (!range && Number.isFinite(Number(p.startRow)) && Number.isFinite(Number(p.startCol))) {
              const r0 = Number(p.startRow), c0 = Number(p.startCol);
              const nRows = Math.max(1, Number(p.rows ?? 1)), nCols = Math.max(1, Number(p.cols ?? 1));
              range = `${colLetter(c0)}${r0 + 1}:${colLetter(c0 + nCols - 1)}${r0 + nRows}`;
            }
            const target: any = {};
            if (sheetName) target.sheet = sheetName;
            if (range) target.range = range;
            else if (/-(rows|cols)$/.test(task) && Number.isFinite(Number(p.index))) {
              target.row = Math.max(0, Number(p.index));
              target.col = 0;
            }
            if (!target.sheet && !target.range && !Number.isFinite(target.row)) return;
            void runTask("scroll-to", target)
              .then((r: any) => showToast(trf("app.find.located", { sheet: r?.sheet ?? (sheetName || tr("app.fallback.currentSheet")), cell: r?.visible ? " " + r.visible : "" })))
              .catch((e: any) => showToast(trf("app.find.locateFailed", { msg: e?.message ?? e })));
          }}
          getContext={agentContextInfo}
          companionAction={companionAction}
          onUndo={agentUndo}
          onClose={() => { setShowAgent(false); setShowVoice(false); }}
        />
      )}

      {/* AI 伴随浮条：独立浮动层，不改动现有布局；pageOpen 控制页面 iframe 的 300ms 轮询只在页面打开时存在 */}
      <CompanionLayer host={companionHostRef.current!} pageOpen={activePageId != null} />

      {/* 语音助手悬浮球：voice 开关只控制这个按钮显隐（不要与 navBall 方向盘混淆）；探针只检查它在不在 DOM，绝不点击它 */}
      {!showVoice && !showAgent && has("voice") && (
        <button className={"siri-orb " + voiceStatus + (aiProvider.kind === "openai" ? " local-voice" : "")} title={aiProvider.kind === "openai" ? tr("sb.voiceLocalUnsupported") : tr("app.tip.voice")} aria-label={tr("app.tip.openVoice")}
          onClick={() => { setShowAgent(false); setShowVoice(true); }}>
          <span className="siri-orb-ring" />
          <IconMicrophone size={20} stroke={1.8} />
        </button>
      )}

      {dataQuery && (
        <DataQueryModal headers={dataQuery.headers} totalRows={dataQuery.totalRows}
          getChunk={dataQuery.getChunk} onClose={() => setDataQuery(null)}
          sourceSheetName={dataQuery.sourceSheetName} sheets={dataQuery.sheets}
          getSheetPreview={dataQuery.getSheetPreview} onInsert={dataQuery.onInsert} />
      )}

      {sizeDlg && <SizeDialog ctx={sizeDialogCtx} />}

      {formulaConfirm && <FormulaConfirmModal ctx={formulaConfirmModalCtx} />}

      {showHelp && <HelpCenter ctx={helpCenterCtx} />}

      {showPages && <PagesPanel ctx={pagesPanelCtx} />}
      {showSkills && (
        <SkillCenter
          skills={skills}
          apiKey={agentKey}
          model={aiPrefs.model}
          onChange={(list) => { setSkills(list); saveSkills(list); }}
          onClose={() => setShowSkills(false)}
        />
      )}
      {showSettings && <SettingsModal ctx={settingsModalCtx} />}

      {pop && pop.kind === "recents" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={320}>
          <div className="popover-title">{tr("app.menu.recents")}</div>
          {recents.length === 0 && <div className="recents-empty">{tr("app.recents.empty1")}<br />{tr("app.recents.empty2")}</div>}
          {recents.map((r) => (
            <div key={r.name} className="recents-item">
              <button className="recents-open" title={r.name} onClick={() => { closePop(); onRecent(r); }}>
                <span className="recents-name">{r.name}</span>
                <span className="recents-time">{new Date(r.ts).toLocaleString(getLang(), { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
              </button>
              <button className="recents-del" title={tr("app.btn.remove")}
                onClick={async () => { await removeRecent(r.name); refreshRecents(); }}>✕</button>
            </div>
          ))}
          {recents.length > 0 && (
            <button className="popover-item recents-clear" onClick={async () => {
              for (const r of recents) await removeRecent(r.name);
              refreshRecents();
            }}>{tr("app.recents.clear")}</button>
          )}
        </Popover>
      )}

      {pop && (pop.kind === "color" || pop.kind === "bg") && (
        <Popover anchor={pop.anchor} onClose={closePop} width={236}>
          <div className="popover-title">{pop.kind === "color" ? tr("app.format.fontColor") : tr("app.format.fillColor2")}</div>
          <div className="palette-grid">
            <button key="none" className="palette-swatch palette-none" title={tr("app.format.noneClear")}
              onClick={() => applyPalette("")}>{tr("app.palette.none")}</button>
            {PALETTE.map((c) => (
              <button key={c} className="palette-swatch" title={c} style={{ background: c }} onClick={() => applyPalette(c)} />
            ))}
          </div>
          <div className="palette-foot">
            <label className="palette-custom">
              {tr("app.palette.custom")}
              <input type="color" value={pop.kind === "color" ? fmt.color : fmt.bg}
                onChange={(e) => applyPalette(e.target.value)} />
            </label>
          </div>
        </Popover>
      )}

      {pop && pop.kind === "align" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={150}>
          <div className="popover-title">{tr("app.toolbar.hAlignTitle")}</div>
          {([["left", tr("app.align.left")], ["center", tr("app.align.center")], ["right", tr("app.align.right")]] as const).map(([k, label]) => (
            <button key={k} className={"popover-item" + (fmt.hAlign === k ? " active" : "")}
              onClick={() => { applyHAlign(k); setFmt((p) => ({ ...p, hAlign: k })); closePop(); }}>
              {label}{fmt.hAlign === k ? " ✓" : ""}
            </button>
          ))}
        </Popover>
      )}

      {pop && pop.kind === "valign" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={140}>
          <div className="popover-title">{tr("app.toolbar.vAlignTitle")}</div>
          {([["top", tr("app.align.top")], ["middle", tr("app.align.center")], ["bottom", tr("app.align.bottom")]] as const).map(([k, label]) => (
            <button key={k} className={"popover-item" + (fmt.vAlign === k ? " active" : "")}
              onClick={() => { applyVAlign(k); setFmt((p) => ({ ...p, vAlign: k })); closePop(); }}>
              {label}{fmt.vAlign === k ? " ✓" : ""}
            </button>
          ))}
        </Popover>
      )}

      {pop && pop.kind === "numfmt" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={150}>
          <div className="popover-title">{tr("app.toolbar.numFmtTitle")}</div>
          {NUMFMT_OPTIONS.map((o) => (
            <button key={o.label} className="popover-item" onClick={() => { applyNumFmt(o.pattern); closePop(); }}>{o.label}</button>
          ))}
        </Popover>
      )}

      {pop && pop.kind === "freeze" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={200}>
          <div className="popover-title">{tr("app.toolbar.freezeTitle")}</div>
          <button className="popover-item" onClick={() => freeze("row")}>{tr("app.toolbar.freezeFirstRow")}</button>
          <button className="popover-item" onClick={() => freeze("col")}>{tr("app.toolbar.freezeFirstCol")}</button>
          <button className="popover-item" onClick={() => freeze("here")}>{tr("app.toolbar.freezeHereRow")}</button>
          <button className="popover-item" onClick={() => freeze("colHere")}>{tr("app.toolbar.freezeHereCol")}</button>
          <button className="popover-item" onClick={() => freeze("bothHere")}>{tr("app.toolbar.freezeHereRowCol")}</button>
          <button className="popover-item" onClick={() => freeze("none")}>{tr("app.toolbar.freezeNone")}</button>
        </Popover>
      )}

      {pop && pop.kind === "dateTools" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={240}>
          <div className="popover-title">{tr("app.toolbar.dateTitle")}</div>
          <button className="popover-item" onClick={() => { extractDateColumn("year", "right"); closePop(); }}>{tr("app.toolbar.dateYearRight")}</button>
          <button className="popover-item" onClick={() => { extractDateColumn("year", "end"); closePop(); }}>{tr("app.toolbar.dateYearEnd")}</button>
          <button className="popover-item" onClick={() => { extractDateColumn("ym", "right"); closePop(); }}>{tr("app.toolbar.dateYmRight")}</button>
          <button className="popover-item" onClick={() => { extractDateColumn("ym", "end"); closePop(); }}>{tr("app.toolbar.dateYmEnd")}</button>
          <div className="popover-hint">{tr("app.toolbar.dateHint")}</div>
        </Popover>
      )}

      {pop && pop.kind === "sheets" && <SheetsManagerPopover ctx={sheetsManagerPopoverCtx} />}

      {/* 工作簿列表（0.2.1）：全部打开的工作簿，当前项高亮；点选切换（activeKey 变化后既有 effect 会把页签条滚到它）。
          行样式复用 sheet-mgr；切换后弹层保持打开（与工作表管理一致），移出后经悬停延迟收起 */}
      {pop && pop.kind === "docList" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={280}>
          <div className="popover-title">{tr("app.tip.docList")}</div>
          <div className="sheet-mgr-list">
            {docs.map((d) => {
              const active = d.key === activeKey;
              return (
                <div className={"sheet-mgr-row" + (active ? " active" : "")} key={d.key}>
                  <button className="sheet-mgr-name" title={d.name} onClick={() => void switchDoc(d.key)}>
                    {(active ? dirty : d.dirty) && <span className="doc-dot">●</span>}
                    <span className="doc-name">{d.name}</span>
                  </button>
                  {active && <span className="sheet-mgr-tag active-tag">{tr("sheetMgr.tagActive")}</span>}
                </div>
              );
            })}
          </div>
        </Popover>
      )}

      {pop && pop.kind === "clear" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={180}>
          <div className="popover-title">{tr("app.toolbar.clearTitle")}</div>
          <button className="popover-item" onClick={() => clearSelection("content")}>{tr("app.toolbar.clearContent")}</button>
          <button className="popover-item" onClick={() => clearSelection("format")}>{tr("app.toolbar.clearFormat")}</button>
          <button className="popover-item" onClick={() => clearSelection("all")}>{tr("app.toolbar.clearAll")}</button>
        </Popover>
      )}

      {pop && pop.kind === "group" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={230}>
          <div className="popover-title">{tr("app.toolbar.groupTitle")}</div>
          <button className="popover-item" onClick={() => createGroup("row")}>{tr("app.toolbar.groupNewRow")}</button>
          <button className="popover-item" onClick={() => createGroup("col")}>{tr("app.toolbar.groupNewCol")}</button>
          {groupsForActiveSheet().length > 0 && <button className="popover-item" onClick={expandAllGroups}>{tr("app.toolbar.groupExpand")}</button>}
          {groupsForActiveSheet().length > 0 && <div className="popover-title">{tr("app.toolbar.groupList")}</div>}
          {groupsForActiveSheet().map((g) => (
            <div key={g.id} className="group-row">
              <button className="popover-item group-toggle" onClick={() => toggleGroup(g.id)}>
                {g.collapsed ? "▸" : "▾"} {g.label}{g.collapsed ? tr("app.label.collapsed") : ""}
              </button>
              <button className="group-del" title={tr("app.tip.deleteGroup")} onClick={() => removeGroup(g.id)}>×</button>
            </div>
          ))}
        </Popover>
      )}

      {pop && pop.kind === "dataTools" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={230}>
          <div className="popover-title">{tr("app.toolbar.dataToolsTitle")}</div>
          <button className="popover-item" onClick={() => runUndoGrouped(() => colorScale("highRed"))}>{tr("app.toolbar.csHighRed")}</button>
          <button className="popover-item" onClick={() => runUndoGrouped(() => colorScale("highGreen"))}>{tr("app.toolbar.csHighGreen")}</button>
          <button className="popover-item" onClick={clearColorScale}>{tr("app.toolbar.csClear")}</button>
          <button className="popover-item" onClick={markDuplicates}>{tr("app.toolbar.markDup")}</button>
          <button className="popover-item" onClick={describeSelection}>{tr("app.toolbar.describe")}</button>
        </Popover>
      )}



      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
