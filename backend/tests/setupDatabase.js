import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const previousDatabasePath = process.env.VOXIS_SQLITE_PATH;
const isolatedDirectory = mkdtempSync(join(tmpdir(), "voxis-vitest-"));
const isolatedDatabasePath = join(isolatedDirectory, `voxis-${randomUUID()}.sqlite`);

process.env.VOXIS_SQLITE_PATH = isolatedDatabasePath;

afterAll(async () => {
  // Let deferred persistence work scheduled by the final test finish first.
  await new Promise((resolve) => setImmediate(resolve));

  try {
    const { default: database } = await import("../db/db.js");
    if (database?.open) database.close();
  } catch {
    // A test may replace the database module with an in-memory mock.
  }

  if (previousDatabasePath === undefined) delete process.env.VOXIS_SQLITE_PATH;
  else process.env.VOXIS_SQLITE_PATH = previousDatabasePath;

  try {
    rmSync(isolatedDirectory, { recursive: true, force: true });
  } catch {
    // Temporary database cleanup is best-effort after the connection closes.
  }
});
