import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, "..");
const databasePath = path.join(backendDir, "voxis.sqlite");
const backupBase = path.join(backendDir, "voxis.pre-dark-ara-sfx.sqlite");
let backupPath = backupBase;
let suffix = 1;
while (fs.existsSync(backupPath)) {
  backupPath = path.join(backendDir, `voxis.pre-dark-ara-sfx.${suffix++}.sqlite`);
}

const db = new Database(databasePath);
try {
  await db.backup(backupPath);
  const update = db.prepare(`
    UPDATE personalities
    SET vocalMannerisms = ?,
        systemPrompt = CASE
          WHEN instr(systemPrompt, '[SFX:low_sultry_laugh]') > 0 THEN systemPrompt
          ELSE systemPrompt || char(10) || char(10) ||
            'Nonverbal SFX Performance: When a low, sultry laugh is appropriate, emit [SFX:low_sultry_laugh] as a standalone performance cue. Do not narrate the sound in prose or speak the marker aloud. Do not force the sound into unrelated replies.'
        END
    WHERE id = ? AND name = ?
  `);
  const profile = {
    frequency: 0.15,
    items: [],
    sfxTags: ["low_sultry_laugh"],
    sfxMode: "contextual",
    sfxFrequency: 0.25,
    sfxPlacement: "random",
    sfxEarlyOffset: 0.2,
  };
  const result = update.run(JSON.stringify(profile), 24, "Dark Ara");
  if (result.changes !== 1) {
    throw new Error(`Expected to update exactly one Dark Ara record; changed ${result.changes}. Backup retained at ${backupPath}`);
  }
  console.log(JSON.stringify({
    updated: true,
    personalityId: 24,
    sfxTags: profile.sfxTags,
    sfxMode: profile.sfxMode,
    backupPath,
  }, null, 2));
} finally {
  db.close();
}

await import("dotenv/config");
const { isFreesoundConfigured, fetchAndCacheSfx } = await import("../services/sfxCacheService.js");
if (!isFreesoundConfigured()) {
  console.log("[SFX] FREESOUND_API_KEY is not configured; asset download deferred until configured.");
} else {
  try {
    const cachedPath = await fetchAndCacheSfx("low_sultry_laugh");
    console.log(`[SFX] low_sultry_laugh downloaded and cached: ${cachedPath}`);
  } catch (error) {
    console.warn(`[SFX] low_sultry_laugh download failed: ${error.message}`);
    process.exitCode = 2;
  }
}
