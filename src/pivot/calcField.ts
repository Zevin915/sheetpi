// 透视 v2（PV2-7，蓝本 §4 / §7.7 / §12-R12）：计算字段的受限求值器。
// 语法白名单（超出即拒并给原因，蓝本 §10 边界「不支持项明确拒绝不静默」）：
//   - 四则运算 + - * / 与括号、一元 +/-、数值字面量（小数 / 科学计数）；
//   - 比较运算 > >= < <= = <>（供 IF 的条件；结果按 1/0 表示 TRUE/FALSE）；
//   - 字段引用：源字段名或同表其他计算字段名（支持中文名；不带引号 / 方括号）；
//   - 标量函数白名单（蓝本「IF、ROUND、ABS 等不超过 10 个」取前三）：IF / ROUND / ABS；
//   - 明确不支持：聚合函数（SUM / COUNT / …）、文本函数、区域 / 跨表引用（! 或 :）、
//     幂运算 ^、百分号字面量——拒绝并明示不支持范围。
// 求值语义（Excel 计算字段口径，逐行求值再聚合）：
//   - 对每个数据行求值一次公式，结果作为虚拟列进既有聚合（先算后聚合，不是对聚合值再算）；
//   - 空白按 0、文本按 0（Excel 对计算字段源文本的文档口径）、布尔按 1/0、源格错误值原样传递；
//   - 除以 0 → #DIV/0!；中间结果非有限数（溢出）→ #NUM!。
// 安全性：不做 eval / new Function——自写 tokenizer → AST → 求值；所有输入要么解析成功
// 要么抛带 i18n 文案的 Error，fuzz 用例保证任意字符串都不会产生未捕获异常。
// 纯函数、无副作用；只做类型 import（不引 model 的运行时导出），Node 与浏览器共用。
import { getLang, tIn, type Lang } from "../i18n";
import type { PivotCellValue } from "./model";

/** 计算字段错误值（与 model.PivotErrorCell 同形，避免运行时循环 import） */
export interface CalcErrorValue {
  readonly error: string;
}

export type CalcValue = number | CalcErrorValue;

export function isCalcError(v: CalcValue): v is CalcErrorValue {
  return typeof v === "object" && v !== null;
}

export type CalcAst =
  | { t: "num"; v: number }
  | { t: "ref"; name: string }
  | { t: "neg"; e: CalcAst }
  | { t: "bin"; op: "+" | "-" | "*" | "/" | "=" | "<>" | "<" | ">" | "<=" | ">="; l: CalcAst; r: CalcAst }
  | { t: "call"; fn: string; args: CalcAst[] };

export interface CalcFormula {
  ast: CalcAst;
  /** 公式里引用的字段名（去重、按首现序；不含函数名） */
  refs: string[];
}

// ---------- i18n 文案 ----------

function fmtCalcErr(key: string, lang: Lang, args: Record<string, string | number> = {}): Error {
  const msg = tIn(lang, key as Parameters<typeof tIn>[1]).replace(/\{(\w+)\}/g, (m, name: string) =>
    name in args ? String(args[name]) : m,
  );
  return new Error(msg);
}

// ---------- tokenizer ----------

type Tok =
  | { t: "num"; v: number }
  | { t: "ident"; name: string }
  | { t: "op"; v: string }
  | { t: "lp" }
  | { t: "rp" }
  | { t: "comma" };

/** 标识符终止字符：支持运算符 / 括号 / 逗号 / 比较符与一切不支持的记号起始字符。
 *  空格不在其中——字段名可以带空格，读到终止符后首尾 trim。 */
const IDENT_STOP = "+-*/%^(),<>=!&|:;?\"'{}[]#";

const NUM_RX = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/;

function tokenize(src: string, lang: Lang): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && /\d/.test(src[i + 1] ?? ""))) {
      const m = src.slice(i).match(NUM_RX);
      if (!m) throw fmtCalcErr("pivot.pv2.calcErr.syntax", lang, { detail: src.slice(i, i + 8) });
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (IDENT_STOP.includes(ch)) {
      const two = src.slice(i, i + 2);
      if (two === "<=" || two === ">=" || two === "<>") {
        out.push({ t: "op", v: two });
        i += 2;
        continue;
      }
      switch (ch) {
        case "+":
        case "-":
        case "*":
        case "/":
        case "<":
        case ">":
        case "=":
          out.push({ t: "op", v: ch });
          i++;
          continue;
        case "(":
          out.push({ t: "lp" });
          i++;
          continue;
        case ")":
          out.push({ t: "rp" });
          i++;
          continue;
        case ",":
          out.push({ t: "comma" });
          i++;
          continue;
        default:
          throw fmtCalcErr("pivot.pv2.calcErr.syntax", lang, { detail: `“${ch}”` });
      }
    }
    // 标识符：读到终止符为止（允许内部空格），首尾 trim
    let j = i;
    while (j < src.length && !IDENT_STOP.includes(src[j])) j++;
    const name = src.slice(i, j).trim();
    if (!name) throw fmtCalcErr("pivot.pv2.calcErr.syntax", lang, { detail: `“${ch}”` });
    out.push({ t: "ident", name });
    i = j;
  }
  return out;
}

// ---------- parser ----------

/** 白名单函数：名称（大小写不敏感）→ 允许的参数个数区间（Excel 语义：IF 的第三参可省，省略按 0） */
const CALC_FUNCTIONS: Record<string, { minArgs: number; maxArgs: number }> = {
  IF: { minArgs: 2, maxArgs: 3 },
  ROUND: { minArgs: 2, maxArgs: 2 },
  ABS: { minArgs: 1, maxArgs: 1 },
};

function makeCall(rawName: string, args: CalcAst[], lang: Lang): CalcAst {
  const fn = rawName.toUpperCase();
  const spec = CALC_FUNCTIONS[fn];
  if (!spec) {
    throw fmtCalcErr("pivot.pv2.calcErr.function", lang, { fn: rawName });
  }
  if (args.length < spec.minArgs || args.length > spec.maxArgs) {
    throw fmtCalcErr("pivot.pv2.calcErr.arity", lang, { fn, want: spec.maxArgs, got: args.length });
  }
  return { t: "call", fn, args };
}

function parseTokens(toks: Tok[], lang: Lang): CalcAst {
  let pos = 0;
  const peek = (): Tok | undefined => toks[pos];
  const next = (): Tok | undefined => toks[pos++];

  const parseExpr = (): CalcAst => {
    let l = parseAdditive();
    const t = peek();
    if (t && t.t === "op" && (t.v === "=" || t.v === "<>" || t.v === "<" || t.v === ">" || t.v === "<=" || t.v === ">=")) {
      next();
      l = { t: "bin", op: t.v as "+" | "-" | "*" | "/" | "=" | "<>" | "<" | ">" | "<=" | ">=", l, r: parseAdditive() };
    }
    return l;
  };
  const parseAdditive = (): CalcAst => {
    let l = parseMultiplicative();
    for (;;) {
      const t = peek();
      if (t && t.t === "op" && (t.v === "+" || t.v === "-")) {
        next();
        l = { t: "bin", op: t.v as "+" | "-", l, r: parseMultiplicative() };
      } else {
        return l;
      }
    }
  };
  const parseMultiplicative = (): CalcAst => {
    let l = parseUnary();
    for (;;) {
      const t = peek();
      if (t && t.t === "op" && (t.v === "*" || t.v === "/")) {
        next();
        l = { t: "bin", op: t.v as "*" | "/", l, r: parseUnary() };
      } else {
        return l;
      }
    }
  };
  const parseUnary = (): CalcAst => {
    const t = peek();
    if (t && t.t === "op" && (t.v === "-" || t.v === "+")) {
      next();
      const e = parseUnary();
      return t.v === "-" ? { t: "neg", e } : e;
    }
    return parsePrimary();
  };
  const parsePrimary = (): CalcAst => {
    const t = next();
    if (!t) throw fmtCalcErr("pivot.pv2.calcErr.truncated", lang, {});
    if (t.t === "num") return { t: "num", v: t.v };
    if (t.t === "lp") {
      const e = parseExpr();
      const c = next();
      if (!c || c.t !== "rp") throw fmtCalcErr("pivot.pv2.calcErr.truncated", lang, {});
      return e;
    }
    if (t.t === "ident") {
      const p = peek();
      if (p && p.t === "lp") {
        next();
        const args: CalcAst[] = [];
        const first = peek();
        if (first && first.t === "rp") {
          next();
        } else {
          for (;;) {
            args.push(parseExpr());
            const c = next();
            if (c && c.t === "comma") continue;
            if (c && c.t === "rp") break;
            throw fmtCalcErr("pivot.pv2.calcErr.truncated", lang, {});
          }
        }
        return makeCall(t.name, args, lang);
      }
      return { t: "ref", name: t.name };
    }
    throw fmtCalcErr("pivot.pv2.calcErr.syntax", lang, { detail: t.t === "op" ? `“${t.v}”` : "" });
  };

  const ast = parseExpr();
  if (pos !== toks.length) throw fmtCalcErr("pivot.pv2.calcErr.trailing", lang, {});
  return ast;
}

/** 收集 AST 里的字段引用（去重、首现序；函数名不算引用） */
export function collectCalcRefs(ast: CalcAst): string[] {
  const out: string[] = [];
  const visit = (a: CalcAst): void => {
    switch (a.t) {
      case "ref":
        if (!out.includes(a.name)) out.push(a.name);
        break;
      case "neg":
        visit(a.e);
        break;
      case "bin":
        visit(a.l);
        visit(a.r);
        break;
      case "call":
        a.args.forEach(visit);
        break;
      case "num":
        break;
    }
  };
  visit(ast);
  return out;
}

/**
 * 解析计算字段公式（语法 + 白名单校验）。
 * 接受 Excel UI 风格的前导 =（XML 的 cacheField@formula 不带）。超出白名单抛带原因的 Error。
 */
export function parseCalcFormula(formula: string, lang: Lang = getLang()): CalcFormula {
  if (typeof formula !== "string") throw fmtCalcErr("pivot.pv2.calcErr.empty", lang, {});
  let src = formula.trim();
  if (src.startsWith("=")) src = src.slice(1).trim();
  if (!src) throw fmtCalcErr("pivot.pv2.calcErr.empty", lang, {});
  const ast = parseTokens(tokenize(src, lang), lang);
  return { ast, refs: collectCalcRefs(ast) };
}

/** 只判「公式是否在受限求值器的白名单内」（解析失败 = 不支持）；parse.ts 判定第 1 条放宽用。 */
export function isCalcFormulaSupported(formula: string): boolean {
  try {
    parseCalcFormula(formula);
    return true;
  } catch {
    return false;
  }
}

// ---------- 求值 ----------

function fin(x: number): CalcValue {
  return Number.isFinite(x) ? x : { error: "#NUM!" };
}

/** 源数据格 → CalcValue（Excel 计算字段口径：空白 0、文本 0、布尔 1/0、错误值传递、非有限数 #NUM!） */
export function cellToCalcValue(v: PivotCellValue): CalcValue {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "object" && v !== null && typeof (v as { error?: unknown }).error === "string") {
    return { error: (v as { error: string }).error };
  }
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : { error: "#NUM!" };
  return 0;
}

function evalAst(ast: CalcAst, lookup: (name: string) => CalcValue): CalcValue {
  switch (ast.t) {
    case "num":
      return ast.v;
    case "ref":
      return lookup(ast.name);
    case "neg": {
      const v = evalAst(ast.e, lookup);
      return isCalcError(v) ? v : fin(-v);
    }
    case "bin": {
      const l = evalAst(ast.l, lookup);
      if (isCalcError(l)) return l;
      const r = evalAst(ast.r, lookup);
      if (isCalcError(r)) return r;
      switch (ast.op) {
        case "+":
          return fin(l + r);
        case "-":
          return fin(l - r);
        case "*":
          return fin(l * r);
        case "/":
          return r === 0 ? { error: "#DIV/0!" } : fin(l / r);
        case "=":
          return l === r ? 1 : 0;
        case "<>":
          return l !== r ? 1 : 0;
        case "<":
          return l < r ? 1 : 0;
        case ">":
          return l > r ? 1 : 0;
        case "<=":
          return l <= r ? 1 : 0;
        case ">=":
          return l >= r ? 1 : 0;
      }
      break;
    }
    case "call": {
      switch (ast.fn) {
        case "IF": {
          // Excel 语义：只求值被选中的分支（未选分支里的除零不影响结果）
          const c = evalAst(ast.args[0], lookup);
          if (isCalcError(c)) return c;
          if (c !== 0) return ast.args.length > 1 ? evalAst(ast.args[1], lookup) : 0;
          return ast.args.length > 2 ? evalAst(ast.args[2], lookup) : 0;
        }
        case "ROUND": {
          const x = evalAst(ast.args[0], lookup);
          if (isCalcError(x)) return x;
          const d = evalAst(ast.args[1], lookup);
          if (isCalcError(d)) return d;
          // Excel ROUND：四舍五入、远离零；digits 向零取整；浮点用 1+EPSILON 相对缓冲
          const p = Math.pow(10, Math.trunc(d));
          const scaled = Math.abs(x) * p;
          const rounded = Math.round(scaled * (1 + Number.EPSILON));
          return fin((Math.sign(x) * rounded) / p);
        }
        case "ABS": {
          const x = evalAst(ast.args[0], lookup);
          return isCalcError(x) ? x : fin(Math.abs(x));
        }
      }
      return { error: "#VALUE!" };
    }
  }
}

// ---------- 计算字段定义的校验 ----------

export interface PivotCalcFieldDef {
  name: string;
  formula: string;
}

/** 找计算字段之间的循环引用（A→B→A）；返回环上的字段名（按环序）或 null。公式解析失败的项按无引用处理。 */
export function findCalcRefCycle(calcFields: readonly PivotCalcFieldDef[]): string[] | null {
  const names = calcFields.map((c) => String(c?.name ?? ""));
  const posOf = new Map(names.map((nm, i) => [nm, i]));
  const refs: string[][] = calcFields.map((c) => {
    try {
      return parseCalcFormula(String(c?.formula ?? ""), "zh-CN").refs.filter((r) => posOf.has(r));
    } catch {
      return [];
    }
  });
  const state = new Array<number>(calcFields.length).fill(0); // 0 未访问 1 在栈 2 完成
  const path: number[] = [];
  const visit = (i: number): boolean => {
    if (state[i] === 2) return false;
    if (state[i] === 1) return true;
    state[i] = 1;
    path.push(i);
    for (const ref of refs[i]) {
      const j = posOf.get(ref);
      // j === i 也进 visit（自引用）：visit(i) 见 state[i]===1 返回 true
      if (j !== undefined && visit(j)) return true;
    }
    path.pop();
    state[i] = 2;
    return false;
  };
  for (let i = 0; i < calcFields.length; i++) {
    if (visit(i)) {
      const start = path.indexOf(i);
      const seg = path.slice(start < 0 ? 0 : start).map((k) => names[k]);
      return [...seg, seg[0]]; // 环名首尾相接（A→B→C→A）
    }
  }
  return null;
}

/**
 * 校验一批计算字段定义（PV2-7）：名称非空且不与源字段 / 彼此重复、公式可解析且在白名单内、
 * 引用可解析（源字段或任意计算字段）、无循环引用。全部通过返回 null，否则返回第一条原因文案。
 * validatePivotSpec（model.ts）与字段面板的即时校验共用这一份口径。
 */
export function checkCalcFields(
  calcFields: readonly unknown[],
  sourceFields: readonly string[],
  lang: Lang = getLang(),
): string | null {
  const fmt = (key: string, args: Record<string, string | number> = {}): string =>
    tIn(lang, key as Parameters<typeof tIn>[1]).replace(/\{(\w+)\}/g, (m, name: string) =>
      name in args ? String(args[name]) : m,
    );
  const source = new Set(sourceFields);
  const seen = new Set<string>();
  const defs: PivotCalcFieldDef[] = [];
  for (let i = 0; i < calcFields.length; i++) {
    const c = calcFields[i] as { name?: unknown; formula?: unknown } | null | undefined;
    if (!c || typeof c !== "object" || typeof c.name !== "string" || !c.name.trim()) {
      return fmt("pivot.pv2.calcNameBlank");
    }
    if (source.has(c.name) || seen.has(c.name)) return fmt("pivot.pv2.calcNameDup", { name: c.name });
    if (typeof c.formula !== "string") return fmt("pivot.pv2.calcErr.empty");
    seen.add(c.name);
    defs.push({ name: c.name, formula: c.formula });
  }
  const asts: CalcFormula[] = [];
  for (const d of defs) {
    try {
      asts.push(parseCalcFormula(d.formula, lang));
    } catch (e: unknown) {
      return e instanceof Error ? e.message : String(e);
    }
  }
  for (let i = 0; i < defs.length; i++) {
    for (const ref of asts[i].refs) {
      if (!source.has(ref) && !seen.has(ref)) return fmt("pivot.pv2.calcErr.unknownField", { field: ref });
    }
  }
  const cycle = findCalcRefCycle(defs);
  if (cycle) return fmt("pivot.pv2.calcErr.cycle", { names: cycle.join(" → ") });
  return null;
}

// ---------- 逐行求值（虚拟列） ----------

/**
 * 对数据行逐行求值计算字段（蓝本 §7.7「每个数据行先算出虚拟列再进聚合」）。
 * 返回每个计算字段一列（与 dataRows 等长；单元格为 number 或错误值对象）。
 * 引用其他计算字段时按拓扑序求值（允许前向引用）；循环引用抛错（checkCalcFields 应已拦）。
 */
export function evaluateCalcColumns(
  calcFields: readonly PivotCalcFieldDef[],
  fieldIndex: Map<string, number>,
  dataRows: readonly PivotCellValue[][],
  lang: Lang = getLang(),
): PivotCellValue[][] {
  const n = calcFields.length;
  const out: PivotCellValue[][] = calcFields.map(() => new Array<PivotCellValue>(dataRows.length).fill(0));
  if (!n) return out;
  const asts = calcFields.map((c) => parseCalcFormula(c.formula, lang));
  const posOf = new Map(calcFields.map((c, i) => [c.name, i] as const));
  const refs = asts.map((f) => f.refs.filter((r) => posOf.has(r)));
  const state = new Array<number>(n).fill(0);
  const order: number[] = [];
  const visit = (i: number): void => {
    if (state[i] === 2) return;
    if (state[i] === 1) {
      throw fmtCalcErr("pivot.pv2.calcErr.cycle", lang, { names: calcFields[i].name });
    }
    state[i] = 1;
    for (const ref of refs[i]) {
      const j = posOf.get(ref);
      if (j !== undefined && state[j] !== 2) visit(j);
    }
    state[i] = 2;
    order.push(i);
  };
  for (let i = 0; i < n; i++) visit(i);

  for (const k of order) {
    const lookupAt = (r: number) => (name: string): CalcValue => {
      const j = posOf.get(name);
      if (j !== undefined) {
        const cell = out[j][r];
        return typeof cell === "number" ? cell : { error: String((cell as { error?: unknown })?.error ?? "#VALUE!") };
      }
      const ci = fieldIndex.get(name);
      if (ci === undefined) {
        throw fmtCalcErr("pivot.pv2.calcErr.unknownField", lang, { field: name });
      }
      const raw = r < dataRows.length ? (ci < dataRows[r].length ? dataRows[r][ci] : undefined) : undefined;
      return cellToCalcValue(raw);
    };
    for (let r = 0; r < dataRows.length; r++) {
      const v = evalAst(asts[k].ast, lookupAt(r));
      out[k][r] = typeof v === "number" ? v : { error: v.error };
    }
  }
  return out;
}
