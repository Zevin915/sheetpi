import type { Dispatch, SetStateAction } from "react";
import type { SearchOptions } from "../search";
import type { SearchHit } from "../appHelpers";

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
  const { jumpToHit, makeSearchSheet, nextSearch, replaceAllHits, replaceOne, runSearch, searchFormula, searchOpts, searchPos, searchQ, searchReplace, searchResults, searchScope, setSearchFormula, setSearchOpts, setSearchPos, setSearchQ, setSearchReplace, setSearchResults, setSearchScope, setShowSearch } = ctx;
  return (
        <div className="modal-mask" onClick={() => setShowSearch(false)}>
          <div className="modal search-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">查找</div>
            <div className="modal-hint">按单元格内容或公式查找；「下一个」逐条定位，「查找全部」列出结果，可生成带跳转链接的结果表。替换写回单元格原文，公式结果、显示值命中的会跳过。</div>
            <input className="search-input" autoFocus placeholder="输入关键词后回车查找下一个"
              value={searchQ}
              onChange={(e) => { setSearchQ(e.target.value); setSearchResults([]); setSearchPos(-1); }}
              onKeyDown={(e) => { if (e.key === "Enter") void nextSearch(); }} />
            <div className="search-replace-row">
              <input className="search-input" placeholder="替换为（留空则删除命中内容）"
                value={searchReplace}
                onChange={(e) => setSearchReplace(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void replaceOne(); }} />
              <button onClick={() => void replaceOne()} disabled={!searchResults.length}
                title={searchResults.length ? "替换当前定位的这一处，然后跳到下一处" : "没有可替换的命中：先输入关键词并查找"}>替换</button>
              <button onClick={() => void replaceAllHits()} disabled={!searchResults.length}
                title={searchResults.length ? "按当前查找范围一次替换全部命中，可 ⌘Z 一次整体撤销" : "没有可替换的命中：先输入关键词并查找"}>全部替换</button>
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
              <label className="pref-check" title="默认忽略大小写">
                <input type="checkbox" checked={searchOpts.caseSensitive}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, caseSensitive: e.target.checked }))} />
                区分大小写
              </label>
              <label className="pref-check" title="单元格完整内容等于关键词才算命中（默认包含即命中）">
                <input type="checkbox" checked={searchOpts.wholeCell}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, wholeCell: e.target.checked }))} />
                整个单元格匹配
              </label>
              <label className="pref-check" title="* 代表任意多个字符，? 代表单个字符；关闭时 * ? 按普通字符处理">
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
              {searchResults.length ? `共 ${searchResults.length} 条结果` : "尚未查找"}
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
