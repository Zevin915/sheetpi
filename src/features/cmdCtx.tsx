import { getAPI } from "../univer";
import { t } from "../i18n";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { CommandCtx } from "../commands";

export type CmdDeps = {
  activeRange: () => any;
  dirtyRef: RefObject<boolean>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setStatus: Dispatch<SetStateAction<string>>;
  showToast: (msg: string) => void;
};

export function buildCmdCtx(cmdDeps: CmdDeps): CommandCtx {
  const { activeRange, dirtyRef, setDirty, setStatus, showToast } = cmdDeps;
  return {
    getAPI: () => getAPI() as any,
    activeRange,
    markDirty: () => { dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved")); },
    toast: showToast,
  };
}
