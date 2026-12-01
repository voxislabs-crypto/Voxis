import db from "../db/db.js";
import { createSqliteStore } from "./dualRegulatorStore.js";
import { selectInjectableNotes } from "./influenceNotes.js";

let store;

export function getLiveRegulatorStore() {
  if (!store) store = createSqliteStore(db);
  return store;
}

export function loadActiveInfluenceNotes(personalityId, now = Date.now()) {
  const records = getLiveRegulatorStore().listInfluences(personalityId);
  return selectInjectableNotes(records, now);
}
