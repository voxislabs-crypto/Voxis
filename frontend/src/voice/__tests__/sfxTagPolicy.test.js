import test from "node:test";
import assert from "node:assert/strict";

import { getPersonaSfxTags, isPersonaSfxAllowed } from "../sfxTagPolicy.js";

test("uses each persona's configured SFX allowlist without leaking Rick's burp fallback", () => {
  const ara = { name: "Ara", vocalMannerisms: { sfxTags: ["giggle"] } };
  const rick = { name: "Rick Sanchez", vocalMannerisms: { sfxTags: ["burp"] } };
  const legacyRick = { name: "Rick Sanchez", vocalMannerisms: { sfxTags: [] } };

  assert.deepEqual(getPersonaSfxTags(ara), ["giggle"]);
  assert.equal(isPersonaSfxAllowed("burp", getPersonaSfxTags(ara)), false);
  assert.equal(isPersonaSfxAllowed("giggle", getPersonaSfxTags(ara)), true);
  assert.equal(isPersonaSfxAllowed("long_burp", getPersonaSfxTags(rick)), true);
  assert.deepEqual(getPersonaSfxTags(legacyRick), ["burp"]);
});