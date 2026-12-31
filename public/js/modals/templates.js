import { t } from "../i18n.js";
import { newBusinessId } from "../api.js";
import { confirmDialog } from "../ui.js";

// Template creation and transaction posting must never share an identity.
export function templateActions() {
  return {
    templateId: newBusinessId(),
    confirmRemove: title => confirmDialog({
      title: t("forms.deletePreset"),
      message: title + ` ${t("forms.thisRemovesTheShortcutPosted")}`,
    }),
  };
}
