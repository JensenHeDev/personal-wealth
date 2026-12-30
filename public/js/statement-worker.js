import { readStatementFile } from "./statement-file.js";

self.onmessage = async ({ data: { file, encoding, sheet } }) => {
  try {
    self.postMessage(await readStatementFile(file, encoding, sheet));
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
