import os, sys, time
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
@probe("PG1")
def _(send, ev):
    return ev(js(r"""
// 模拟浏览器用文件句柄打开同一份文件两次（每次 getFile 的 handle 对象不同、名字相同）
const mkHandle = () => ({ name: 'WebDoc.xlsx', kind: 'file', getFile: async () => ({ lastModified: 1, size: 1, arrayBuffer: async () => new ArrayBuffer(0) }) });
const snap = mk({ 0: { 0: C('v') } }, 'WebDoc');
await S.loadSnapshot(snap, 'WebDoc.xlsx', { name: 'WebDoc.xlsx', handle: mkHandle() });
await sleep(900);
const key1 = S.docs().slice(-1)[0].key;
const pg = await S.runTask('page-create', { title: '我的页面', html: '<!doctype html><html><body>hi</body></html>' });
await sleep(600);
const pagesAfterCreate = S.pages();
await sleep(1600); // 等 pageStore + 会话落盘
const firstDoc = S.docs().slice(-1)[0];
await S.closeDoc(firstDoc.key);
await sleep(800);
// 再次用“同一个文件”的新句柄打开
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'WebDoc'), 'WebDoc.xlsx', { name: 'WebDoc.xlsx', handle: mkHandle() });
await sleep(1500);
const key2 = S.docs().slice(-1)[0].key;
const pagesAfterReopen = S.pages();
const ps = await import('/src/pageStore.ts');
const stored1 = await ps.loadPagesForDoc(key1);
const stored2 = await ps.loadPagesForDoc(key2);
return { key1, key2, sameKey: key1 === key2, pagesAfterCreate, pagesAfterReopen, storedUnderOldKey: stored1.map(p => p.title), storedUnderNewKey: stored2.map(p => p.title) };
"""))
if __name__ == "__main__":
    run(PROBES)
