import os, sys
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
@probe("PG2")
def _(send, ev):
    return ev(js(r"""
// 对照组：带 path 的文档（桌面端），key 稳定 → 页面应能恢复
const ref = { name: 'PathDoc.xlsx', path: '/tmp/PathDoc.xlsx' };
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'PathDoc'), 'PathDoc.xlsx', ref);
await sleep(900);
const key1 = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '路径文档的页面', html: '<!doctype html><html><body>p</body></html>' });
await sleep(600);
await sleep(1500);
const doc1 = S.docs().slice(-1)[0];
await S.closeDoc(doc1.key);
await sleep(700);
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'PathDoc'), 'PathDoc.xlsx', { name: 'PathDoc.xlsx', path: '/tmp/PathDoc.xlsx' });
await sleep(1400);
const key2 = S.docs().slice(-1)[0].key;
return { key1, key2, sameKey: key1 === key2, pagesAfterReopen: S.pages() };
"""))
if __name__ == "__main__":
    run(PROBES)
