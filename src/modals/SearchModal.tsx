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
            <div className="modal-title">{t("find.title")}</div>
            <div className="modal-hint">{t("find.hint")}</div>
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
                title={searchResults.length ? t("find.replaceOneHint") : t("find.nothingToReplace")}>{t("find.replaceBtn")}</button>
              <button onClick={() => void replaceAllHits()} disabled={!searchResults.length}
                title={searchResults.length ? t("find.replaceAllHint") : t("find.nothingToReplace")}>{t("find.replaceAllBtn")}</button>
            </div>
            <div className="search-opts">
              <select value={searchScope} onChange={(e) => { setSearchScope(e.target.value as any); setSearchResults([]); setSearchPos(-1); }}>
                <option value="sheet">{t("find.scopeSheet")}</option>
                <option value="book">{t("find.scopeBook")}</option>
                <option value="all">{t("find.scopeAll")}</option>
              </select>
              <label className="pref-check">
                <input type="checkbox" checked={searchFormula}
                  onChange={(e) => { setSearchFormula(e.target.checked); setSearchResults([]); setSearchPos(-1); }} />
                {t("find.searchFormulas")}
              </label>
            </div>
            <div className="search-opts search-opts-more">
              <label className="pref-check" title={t("find.caseSensitive")}>
                <input type="checkbox" checked={searchOpts.caseSensitive}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, caseSensitive: e.target.checked }))} />
                {t("find.caseSensitiveLabel")}
              </label>
              <label className="pref-check" title={t("find.wholeCell")}>
                <input type="checkbox" checked={searchOpts.wholeCell}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, wholeCell: e.target.checked }))} />
                {t("find.wholeCellLabel")}
              </label>
              <label className="pref-check" title={t("find.wildcardHint")}>
                <input type="checkbox" checked={searchOpts.wildcard}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, wildcard: e.target.checked }))} />
                {t("find.wildcardLabel")}
              </label>
            </div>
            <div className="search-actions">
              <button onClick={() => void nextSearch()}>{t("find.next")}</button>
              <button onClick={() => void runSearch(true)}>{t("find.findAll")}</button>
              <button className="primary" onClick={() => void makeSearchSheet()} disabled={!searchResults.length}>{t("find.makeSheet")}</button>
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
              <button onClick={() => setShowSearch(false)}>{t("find.close")}</button>
            </div>
          </div>
        </div>
  );
}
