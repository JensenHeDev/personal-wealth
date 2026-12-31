import { problem } from "./messages.mjs";
import { homeCards } from "../public/js/review-model.js";
import { getDb } from "./db.mjs";
import { conflict, planMoney, validMonth } from "./planning.mjs";

export const validPeriod = p => typeof p === "string" && (/^\d{4}$/.test(p) || validMonth(p)) && p.slice(0,4) >= "1000";
const amount = n => Number.isSafeInteger(n) && n >= 0;

function layout(value) {
  if (typeof value?.compact !== "boolean" || !Array.isArray(value.hidden) ||
      value.hidden.some(key => typeof key !== "string" || !Object.hasOwn(homeCards,key)) ||
      new Set(value.hidden).size !== value.hidden.length || Object.keys(value).length !== 2) {
    throw problem("settings.cards");
  }
  return { compact: value.compact, hidden: value.hidden };
}

export async function saveReviewSettings(user, body, home) {
  const db = await getDb();
  const { period, revision } = body;
  if (!amount(revision)) throw conflict();
  let result;
  if (home) {
    result = await db.run(`UPDATE users SET home_layout=?,home_revision=home_revision+1 WHERE id=? AND home_revision=?`,
      [JSON.stringify(layout(body.layout)),user,revision]);
  } else {
    if (!validPeriod(period)) throw problem("settings.period");
    const worth = planMoney(body.worth_yuan), surplus = planMoney(body.surplus_yuan);
    // Keep a cleared pair at its new revision so old edits cannot recreate the target.
    result = revision === 0 ?
      await db.run(`INSERT INTO review_goals(user_id,period,worth_cents,surplus_cents,revision)
        VALUES (?,?,?,?,1) ON CONFLICT(user_id,period) DO NOTHING`, [user,period,worth,surplus]) :
      await db.run(`UPDATE review_goals SET worth_cents=?,surplus_cents=?,revision=revision+1
        WHERE user_id=? AND period=? AND revision=?`, [worth,surplus,user,period,revision]);
  }
  if (result.changes !== 1) throw conflict();
  return { ok:true, revision:revision+1 };
}

export function validateReviewSettings(data) {
  if (!(data.schemaVersion >= 11)) {
    if ("reviewGoals" in data || "homeLayout" in data) throw problem("settings.version");
    return;
  }
  layout(data.homeLayout);
  const seen = new Set();
  for (const g of data.reviewGoals) {
    if (!validPeriod(g.period) || seen.has(g.period) || !amount(g.worth_cents) || !amount(g.surplus_cents) ||
        !amount(g.revision) || !g.revision || g.revision >= Number.MAX_SAFE_INTEGER) throw problem("settings.goal");
    seen.add(g.period);
  }
}

export function restoreReviewSettings(user, data) {
  const home = data.homeLayout ?? { compact:false, hidden:[] };
  return [
    { sql:"UPDATE users SET home_layout=?,home_revision=home_revision+1 WHERE id=?", params:[JSON.stringify(home),user] },
    { sql:"DELETE FROM review_goals WHERE user_id=?", params:[user] },
    ...(data.reviewGoals || []).map(g => ({
      sql:"INSERT INTO review_goals(user_id,period,worth_cents,surplus_cents,revision) VALUES (?,?,?,?,?)",
      params:[user,g.period,g.worth_cents,g.surplus_cents,g.revision],
    })),
  ];
}
