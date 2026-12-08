import ReactDOM from "react-dom/client";
import App from "./App";
import { installDesktopFileDrop } from "./desktopDrop";
import { ErrorBoundary } from "./ErrorBoundary";
import { installExternalLinkHandler } from "./externalLink";
import { migrateStorage } from "./storageMigrate";
import { installWebkitSvgPatternCompat } from "./webkitCompat";

installExternalLinkHandler();
installWebkitSvgPatternCompat();

// 品牌改名 sheetx → sheetpi：先把旧的 localStorage 键和 IndexedDB 库搬到新名字下，再渲染
// （Key、对话历史、技能、偏好、最近文件都在里面；迁移失败不阻塞启动）
migrateStorage().finally(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
  installDesktopFileDrop();
});
