import { newBusinessId } from "../api.js";
import { confirmDialog } from "../ui.js";

// Template creation and transaction posting must never share an identity.
export function templateActions() {
  return {
    templateId: newBusinessId(),
    confirmRemove: title => confirmDialog({
      title: "删除常用模板？",
      message: title + " 将从快捷入口移除，已记的流水不变。",
    }),
  };
}
