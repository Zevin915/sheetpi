import type { Dispatch, SetStateAction } from "react";
import type { SearchOptions } from "../search";
import type { SearchHit } from "../appHelpers";
import { useT } from "../i18n";

export type SearchModalCtx = {
  jumpToHit: (hit: SearchHit) => Promise<void>;
  makeSearchSheet: () => Promise<void>;
  nextSearch: () => Promise<void>;
  replaceAllHits: () => Promise<void>;
  replaceOne: () => Promise<void>;
  runSearch: (all: boolean) => Promise<void>;
  searchFormula: boolean;
  searchOpts: SearchOptions;
  searchPos: number;
  searchQ: string;
  searchReplace: string;
  searchResults: SearchHit[];
  searchScope: "sheet" | "book" | "all";
  setSearchFormula: Dispatch<SetStateAction<boolean>>;
  setSearchOpts: Dispatch<SetStateAction<SearchOptions>>;
  setSearchPos: Dispatch<SetStateAction<number>>;
  setSearchQ: Dispatch<SetStateAction<string>>;
  setSearchReplace: Dispatch<SetStateAction<string>>;
  setSearchResults: Dispatch<SetStateAction<SearchHit[]>>;
  setSearchScope: Dispatch<SetStateAction<"sheet" | "book" | "all">>;
  setShowSearch: Dispatch<SetStateAction<boolean>>;
};

export function SearchModal({ ctx }: { ctx: SearchModalCtx }) {
  const { t, tf } = useT();
  const { jumpToHit, makeSearchSheet, nextSearch, replaceAllHits, replaceOne, runSearch, searchFormula, searchOpts, searchPos, searchQ, searchReplace, searchResults, searchScope, setSearchFormula, setSearchOpts, setSearchPos, setSearchQ, setSearchReplace, setSearchResults, setSearchScope, setShowSearch } = ctx;
  return (
        <div className="modal-mask" onClick={() => setShowSearch(false)}>
          <div className="modal search-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">查找</div>
            <div className="modal-hint">按单元格内容或公式查找；「下一个」逐条定位，「查找全部」列出结果，可生成带跳转链接的结果表。替换写回单元格原文，公式结果、显示值命中的会跳过。</div>
            <input className="search-input" autoFocus placeholder={t("find.placeholder")}
              value={searchQ}
              onChange={(e) => { setSearchQ(e.target.value); setSearchResults([]); setSearchPos(-1); }}
              onKeyDown={(e) => { if (e.key === "Enter") void nextSearch(); }} />
            <div className="search-replace-row">
              <input className="search-input" placeholder={t("find.replacePlaceholder")}
                value={searchReplace}
                onChange={(e) => setSearchReplace(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void replaceOne(); }} />
              <button onClick={() => void replaceOne()} disabled={!searchResults.length}
                title={searchResults.length ? t("find.replaceOneHint") : t("find.nothingToReplace")}>替换</button>
              <button onClick={() => void replaceAllHits()} disabled={!searchResults.length}
                title={searchResults.length ? t("find.replaceAllHint") : t("find.nothingToReplace")}>全部替换</button>
            </div>
            <div className="search-opts">
              <select value={searchScope} onChange={(e) => { setSearchScope(e.target.value as any); setSearchResults([]); setSearchPos(-1); }}>
                <option value="sheet">当前工作表</option>
                <option value="book">当前工作簿</option>
                <option value="all">所有工作簿</option>
              </select>
              <label className="pref-check">
                <input type="checkbox" checked={searchFormula}
                  onChange={(e) => { setSearchFormula(e.target.checked); setSearchResults([]); setSearchPos(-1); }} />
                同时搜索公式文本
              </label>
            </div>
            <div className="search-opts search-opts-more">
              <label className="pref-check" title={t("find.caseSensitive")}>
                <input type="checkbox" checked={searchOpts.caseSensitive}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, caseSensitive: e.target.checked }))} />
                区分大小写
              </label>
              <label className="pref-check" title={t("find.wholeCell")}>
                <input type="checkbox" checked={searchOpts.wholeCell}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, wholeCell: e.target.checked }))} />
                整个单元格匹配
              </label>
              <label className="pref-check" title={t("find.wildcardHint")}>
                <input type="checkbox" checked={searchOpts.wildcard}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, wildcard: e.target.checked }))} />
                通配符 * ?
              </label>
            </div>
            <div className="search-actions">
              <button onClick={() => void nextSearch()}>下一个</button>
              <button onClick={() => void runSearch(true)}>查找全部</button>
              <button className="primary" onClick={() => void makeSearchSheet()} disabled={!searchResults.length}>生成结果表</button>
            </div>
            <div className="search-meta">
              {searchResults.length ? tf("find.resultCount", { n: searchResults.length }) : t("find.notSearched")}
            </div>
            {searchResults.length > 0 && (
              <div className="search-list">
                {searchResults.slice(0, 100).map((h, i) => (
                  <button key={`${h.docKey}-${h.sheetId}-${h.row}-${h.col}`}
                    className={"search-item" + (i === searchPos ? " on" : "")}
                    onClick={() => { setSearchPos(i); void jumpToHit(h); }}>
                    <span className="si-loc">{h.docName} / {h.sheetName}!{h.addr}</span>
                    <span className="si-val">{h.value}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="modal-actions">
              <button onClick={() => setShowSearch(false)}>关闭</button>
            </div>
          </div>
        </div>
  );
}
