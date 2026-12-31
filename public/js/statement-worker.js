import { readStatementFile } from "./statement-file.js";

self.onmessage = async ({ data: { file, encoding, sheet, language } }) => {
  try {
    self.postMessage(await readStatementFile(file, encoding, sheet, language));
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
