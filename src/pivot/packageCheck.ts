// 整包接线校验器（透视 V / PV-1 产物，A 阶段保存自检将直接复用）。
// 校验 docs/plan-20261215-pivot.md §3.3 列的七条不变量（六处接线）：
//   1. 每个 pivotTable 部件有 [Content_Types] Override，且被某张表的 rels 以 pivotTable 类型引用
//   2. 每个 pivotTable 的 rels 指向存在的 pivotCacheDefinition，其 cacheId 在 <pivotCaches> 有对应项
//      （且该项的 rId 解析目标与 rels 指向的部件一致）
//   3. 每个 <pivotCache> 的 rId 在 workbook.xml.rels 里解析得到，cacheId 不重复
//   4. saveData=1 的缓存必须有 records 部件；saveData=0 的缓存不得引用不存在的 records
//   5. worksheetSource 的 sheet 是簿内存在的表名，ref 是合法 A1 区域
//   6. 同一个 rels 文件里 rId 不重复
//   7. worksheet 里的 <pivotTableParts> 与该表 rels 的 pivotTable 关系两个方向一致
//      （不写该元素也合法，SheetPi 写两个）
// 纯函数：只依赖 jszip，Node / 浏览器都能跑。
import JSZip from "jszip";

const RT_PIVOT_CACHE_DEF = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition";
const RT_PIVOT_CACHE_RECORDS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheRecords";

/** 读 zip 条目文本；不存在返回 null */
async function readText(zip: JSZip, path: string): Promise<string | null> {
  const f = zip.file(path);
  if (!f) return null;
  return await f.async("string");
}

function attr(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
}

function relsPathFor(partPath: string): string {
  return partPath.replace(/\/([^/]+)$/, "/_rels/$1.rels");
}

/** 相对 target（如 ../pivotCache/x.xml 或 pivotCache/x.xml）解析成包内路径 */
function resolveTarget(partPath: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const baseDir = partPath.replace(/\/[^/]+$/, "").split("/");
  for (const seg of target.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") baseDir.pop();
    else baseDir.push(seg);
  }
  return baseDir.join("/");
}

interface Rel { id: string; type: string; target: string; targetPath: string; }

async function readRels(zip: JSZip, relsPath: string, fromPart: string): Promise<{ rels: Rel[]; error?: string }> {
  const xml = await readText(zip, relsPath);
  if (xml === null) return { rels: [] };
  const rels: Rel[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const tag = m[0];
    const id = attr(tag, "Id") ?? "";
    const type = attr(tag, "Type") ?? "";
    const target = attr(tag, "Target") ?? "";
    if (!id || !target) continue;
    if (seen.has(id)) {
      return { rels, error: `${relsPath}: rId 重复（${id}）` }; // 不变量 6
    }
    seen.add(id);
    rels.push({ id, type, target, targetPath: resolveTarget(fromPart, target) });
  }
  return { rels };
}

function isA1Ref(ref: string): boolean {
  return /^\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6}(:\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6})?$/.test(ref);
}

/** 整包透视接线校验；返回错误清单（空数组 = 通过）。zip 需已 loadAsync。 */
export async function checkPivotPackage(zip: JSZip): Promise<string[]> {
  const errors: string[] = [];
  const pathExists = (p: string) => !!zip.file(p);
  const text = (p: string) => readText(zip, p);

  const ctXml = (await text("[Content_Types].xml")) ?? "";
  if (!ctXml) errors.push("[Content_Types].xml 缺失");

  const wbXml = (await text("xl/workbook.xml")) ?? "";
  const wbRelsXml = (await text("xl/_rels/workbook.xml.rels")) ?? "";
  if (!wbXml) errors.push("xl/workbook.xml 缺失");
  if (!wbRelsXml) errors.push("xl/_rels/workbook.xml.rels 缺失");

  // 簿内表名（不变量 5 用）
  const sheetNames = new Set<string>();
  const sheetPathByName = new Map<string, string>();
  {
    const wbRels = await readRels(zip, "xl/_rels/workbook.xml.rels", "xl/workbook.xml");
    const idToTarget = new Map(wbRels.rels.filter((r) => /\/worksheet$/.test(r.type)).map((r) => [r.id, r.targetPath]));
    for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
      const name = attr(m[0], "name") ?? "";
      const rid = attr(m[0], "r:id") ?? attr(m[0], "rId") ?? "";
      const target = idToTarget.get(rid);
      sheetNames.add(name);
      if (target) sheetPathByName.set(name, target);
    }
  }

  // workbook <pivotCaches>：rId 解析 + cacheId 唯一（不变量 3）
  const cacheByCacheId = new Map<string, { rid: string; targetPath: string }>();
  {
    const block = wbXml.match(/<pivotCaches\b[\s\S]*?<\/pivotCaches>/)?.[0] ?? "";
    const wbRels = await readRels(zip, "xl/_rels/workbook.xml.rels", "xl/workbook.xml");
    for (const e of wbRels.error ? [wbRels.error] : []) errors.push(e);
    const relById = new Map(wbRels.rels.map((r) => [r.id, r]));
    for (const m of block.matchAll(/<pivotCache\b[^>]*\/?>/g)) {
      const cacheId = attr(m[0], "cacheId") ?? "";
      const rid = attr(m[0], "r:id") ?? attr(m[0], "rId") ?? "";
      if (!cacheId) { errors.push("<pivotCache> 缺 cacheId"); continue; }
      if (cacheByCacheId.has(cacheId)) errors.push(`cacheId 重复：${cacheId}`); // 不变量 3
      const rel = relById.get(rid);
      if (!rel) {
        errors.push(`<pivotCache cacheId="${cacheId}"> 的 r:id="${rid}" 在 workbook.xml.rels 里解析不到`); // 不变量 3
        continue;
      }
      if (!/pivotCacheDefinition/.test(rel.type)) {
        errors.push(`<pivotCache cacheId="${cacheId}"> 的关系类型不是 pivotCacheDefinition（${rel.type}）`);
      }
      if (!pathExists(rel.targetPath)) {
        errors.push(`<pivotCache cacheId="${cacheId}"> 指向的部件不存在：${rel.targetPath}`);
      }
      cacheByCacheId.set(cacheId, { rid, targetPath: rel.targetPath });
    }
  }

  // 每个 pivotTable 部件（不变量 1、2、4 的 records 检查）
  const tablePaths = Object.keys(zip.files)
    .filter((p) => /^xl\/pivotTables\/[^/]+\.xml$/i.test(p) && !zip.files[p].dir)
    .sort();
  if (!tablePaths.length) {
    // 没有透视部件时，workbook 里也不该有 <pivotCaches>
    if (/<pivotCaches\b/.test(wbXml)) errors.push("簿内无 pivotTable 部件，但 workbook.xml 有 <pivotCaches>");
  }
  const sheetRelsByTableTarget = new Map<string, string>(); // pivotTable 包路径 -> 引用它的 sheet rels 路径
  const seenTableTargets = new Set<string>();
  for (const [, sp] of sheetPathByName) {
    const rp = relsPathFor(sp);
    const { rels, error } = await readRels(zip, rp, sp);
    if (error) errors.push(error); // 不变量 6
    for (const r of rels) {
      if (!/\/pivotTable$/.test(r.type)) continue;
      if (seenTableTargets.has(r.targetPath)) {
        errors.push(`多个 sheet rels 指向同一 pivotTable（${r.targetPath}）`);
      }
      seenTableTargets.add(r.targetPath);
      sheetRelsByTableTarget.set(r.targetPath, rp);
    }
    // 不变量 7：rels 有 pivotTable 关系时，worksheet 里应有 <pivotTableParts> 条目
    const ptRels = rels.filter((r) => /\/pivotTable$/.test(r.type));
    if (ptRels.length) {
      const sx = (await text(sp)) ?? "";
      if (sx && !/<pivotTableParts\b/.test(sx)) {
        // 合法（openpyxl 就不写），但记录为提示级差异不进 errors —— 规划：两个都写，缺元素不报错
      }
    }
  }
  for (const tp of tablePaths) {
    if (!ctXml.includes(`PartName="/${tp}"`)) {
      errors.push(`${tp} 在 [Content_Types].xml 缺 Override`); // 不变量 1
    }
    if (!sheetRelsByTableTarget.has(tp)) {
      errors.push(`${tp} 没有任何 sheet rels 以 pivotTable 类型引用`); // 不变量 1
    }
  }

  for (const tp of tablePaths) {
    const px = (await text(tp)) ?? "";
    const cacheId = attr(px.match(/<pivotTableDefinition\b[^>]*>/)?.[0] ?? "", "cacheId") ?? "";
    const { rels, error } = await readRels(zip, relsPathFor(tp), tp);
    if (error) errors.push(error); // 不变量 6
    if (!cacheId) errors.push(`${tp} 缺 cacheId`);
    const cacheEntry = cacheByCacheId.get(cacheId);
    if (cacheId && !cacheEntry) {
      errors.push(`${tp} 的 cacheId="${cacheId}" 在 workbook.xml <pivotCaches> 里没有对应项`); // 不变量 2
    }
    const cacheRels = rels.filter((r) => r.type === RT_PIVOT_CACHE_DEF);
    if (cacheRels.length !== 1) {
      errors.push(`${tp} 的 rels 应有且只有一条 pivotCacheDefinition 关系（实际 ${cacheRels.length}）`); // 不变量 2
    }
    for (const r of cacheRels) {
      if (!pathExists(r.targetPath)) {
        errors.push(`${tp} 的 rels 指向不存在的部件：${r.targetPath}`); // 不变量 2
        continue;
      }
      if (cacheEntry && r.targetPath !== cacheEntry.targetPath) {
        errors.push(`${tp} cacheId="${cacheId}" 接的是 ${r.targetPath}，但 <pivotCache cacheId="${cacheId}"> 指向 ${cacheEntry.targetPath}`);
      }
      // 不变量 4：saveData 与 records
      const cx = (await text(r.targetPath)) ?? "";
      const rootTag = cx.match(/<pivotCacheDefinition\b[^>]*>/)?.[0] ?? "";
      const saveData = attr(rootTag, "saveData") ?? "1"; // schema 默认 true
      const cdBase = r.targetPath.replace(/\/([^/]+)$/, "");
      const cdName = r.targetPath.split("/").pop() ?? "";
      const cdRelsPath = `${cdBase}/_rels/${cdName}.rels`;
      const cdRels = await readRels(zip, cdRelsPath, r.targetPath);
      if (cdRels.error) errors.push(cdRels.error); // 不变量 6
      const recordRels = cdRels.rels.filter((x) => x.type === RT_PIVOT_CACHE_RECORDS);
      if (saveData === "1" || saveData === "true") {
        if (!recordRels.length) {
          errors.push(`${r.targetPath} saveData=1 但 rels 里没有 pivotCacheRecords 关系`); // 不变量 4
        }
      }
      for (const x of recordRels) {
        if (!pathExists(x.targetPath)) {
          errors.push(`${r.targetPath} 引用的 records 部件不存在：${x.targetPath}（saveData=${saveData}）`); // 不变量 4
        }
      }
      // 不变量 5：worksheetSource
      const wsTag = cx.match(/<worksheetSource\b[^>]*\/?>/)?.[0] ?? "";
      if (wsTag) {
        const sheet = attr(wsTag, "sheet");
        const ref = attr(wsTag, "ref");
        if (sheet !== undefined) {
          if (!sheetNames.has(sheet)) {
            errors.push(`${r.targetPath} worksheetSource sheet="${sheet}" 不是簿内表名`); // 不变量 5
          }
        }
        if (ref !== undefined && !isA1Ref(ref)) {
          errors.push(`${r.targetPath} worksheetSource ref="${ref}" 不是合法 A1 区域`); // 不变量 5
        }
      }
    }
  }

  // 不变量 7：<pivotTableParts> 元素与 sheet rels 两个方向一致
  for (const [name, sp] of sheetPathByName) {
    const sx = (await text(sp)) ?? "";
    if (!sx || !/<pivotTableParts\b/.test(sx)) continue;
    const rp = relsPathFor(sp);
    const { rels } = await readRels(zip, rp, sp);
    const ptRelIds = new Set(rels.filter((r) => /\/pivotTable$/.test(r.type)).map((r) => r.id));
    const block =
      sx.match(/<pivotTableParts\b[^>]*\/>|<pivotTableParts\b[^>]*>[\s\S]*?<\/pivotTableParts>/)?.[0] ?? "";
    const elIds = new Set<string>();
    for (const m of block.matchAll(/<pivotTablePart\b[^>]*\/?>/g)) {
      const rid = attr(m[0], "r:id") ?? attr(m[0], "rId") ?? "";
      if (rid) elIds.add(rid);
    }
    for (const id of elIds) {
      if (!ptRelIds.has(id)) {
        errors.push(`${name}: <pivotTableParts> 里的 r:id="${id}" 在该表 rels 里没有 pivotTable 关系`); // 不变量 7
      }
    }
    for (const id of ptRelIds) {
      if (!elIds.has(id)) {
        errors.push(`${name}: rels 里的 pivotTable 关系 ${id} 没出现在 <pivotTableParts> 里`); // 不变量 7
      }
    }
  }

  return errors;
}
