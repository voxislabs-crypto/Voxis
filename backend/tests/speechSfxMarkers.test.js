import { describe, expect, it } from "vitest";
import { buildSpeechPacket } from "../services/speechDirector.js";
import { prepareSpeechSynthesis } from "../services/ttsService.js";
import { inferPersonaSfxProfile } from "../services/personaSfxService.js";

const rick = {
  name: "Rick Sanchez",
  vocalMannerisms: {
    sfxTags: ["burp"],
    sfxFrequency: 0.32,
    sfxPlacement: "random",
  },
};

describe("Persona SFX inference", () => {
  it("discovers a contextual low sultry laugh from persona quirks", () => {
    const profile = inferPersonaSfxProfile({
      name: "Dark Ara",
      quirks: ["lets out a low sultry laugh when things get interesting"],
    });
    expect(profile.sfxTags).toContain("low_sultry_laugh");
    expect(profile.sfxMode).toBe("contextual");
  });
});

describe("Rick burp markers", () => {
  it("does not turn a non-burp persona's explicit burp cue into an SFX", () => {
    const ara = {
      name: "Ara",
      vocalMannerisms: {
        sfxTags: ["giggle"],
        sfxFrequency: 0,
        sfxPlacement: "random",
      },
    };
    const packet = buildSpeechPacket(
      "*BURP* I have a thought.",
      ara,
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "cartesia", appendInjectedPhrase: false },
    );

    expect(packet.sfx).toEqual([]);
    expect(packet.speech).not.toContain("[SFX:burp]");
  });

  it("does not honor a caller-supplied SFX marker outside the persona allowlist", () => {
    const ara = {
      name: "Ara",
      vocalMannerisms: { sfxTags: ["giggle"], sfxFrequency: 0 },
    };
    const packet = buildSpeechPacket(
      "[SFX:burp] I have a thought.",
      ara,
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "cartesia", appendInjectedPhrase: false },
    );

    expect(packet.sfx).toEqual([]);
    expect(packet.speech).not.toContain("[SFX:burp]");
  });

  it("keeps explicit burp cues when the line also has emphasis", () => {
    const packet = buildSpeechPacket(
      "*BUUUURP* hello _really_ there. *BRAAAP* done.",
      rick,
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "cartesia", appendInjectedPhrase: false },
    );

    expect(packet.speech).toContain("[SFX:long_burp]");
    expect(packet.speech).toContain("really");
    expect(packet.speech).toContain("hello");
    expect(packet.speech).toContain("[SFX:braap]");
    expect(packet.sfx.map((event) => event.tag)).toEqual(["long_burp", "braap"]);
  });

  it("finishes when two throughout picks land on the same sentence", () => {
    const started = Date.now();
    const packet = buildSpeechPacket(
      "Alpha goes first. Bravo follows. Charlie waits. Delta closes. 0.",
      {
        name: "Rick Sanchez",
        vocalMannerisms: {
          sfxTags: ["burp"],
          sfxFrequency: 1,
          sfxPlacement: "throughout",
        },
      },
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "piper", appendInjectedPhrase: false },
    );

    expect(Date.now() - started).toBeLessThan(1000);
    expect(packet.speech).toContain("[SFX:burp]");
    expect((packet.speech.match(/\[SFX:burp\]/g) || []).length).toBeGreaterThan(0);
    expect((packet.speech.match(/\[SFX:burp\]/g) || []).length).toBeLessThanOrEqual(3);
  });

  it("schedules each explicit burp once", () => {
    const prepared = prepareSpeechSynthesis({
      personality: rick,
      text: "*BUUUURP* hello there. *BRAAAP* done.",
      voiceProfile: { engine: "cartesia", rate: 1 },
    });

    expect(prepared.sfx.map((event) => event.tag)).toEqual(["long_burp", "braap"]);
    expect(prepared.directedText).not.toContain("[SFX:");
    expect(prepared.directedText).toContain("hello");
  });

  it("converts Dark Ara's standalone sultry-laugh direction into an SFX event", () => {
    const darkAra = {
      name: "Dark Ara",
      vocalMannerisms: {
        sfxTags: ["low_sultry_laugh"],
        sfxMode: "contextual",
        sfxFrequency: 0.25,
      },
    };
    const packet = buildSpeechPacket(
      "**Dark Ara**\nlow sultry laugh\nCareful now, you might like where this goes.",
      darkAra,
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "cartesia", appendInjectedPhrase: false },
    );

    expect(packet.speech).toContain("[SFX:low_sultry_laugh]");
    expect(packet.sfx.map((event) => event.tag)).toContain("low_sultry_laugh");
    expect(packet.speech).not.toContain("low sultry laugh");
  });

  it("keeps an explicit pause as playback timing and strips the token from speech", () => {
    const text = "I have one thing to say. <pause=0.4s>[SFX:burp] Anyway, moving on.";
    const packet = buildSpeechPacket(
      text,
      rick,
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "cartesia", appendInjectedPhrase: false },
    );
    const prepared = prepareSpeechSynthesis({
      personality: rick,
      text,
      voiceProfile: { engine: "cartesia", rate: 1 },
    });

    expect(packet.sfx).toEqual([
      expect.objectContaining({ tag: "burp", pauseBeforeMs: 400 }),
    ]);
    expect(packet.speech).not.toContain("<pause=");
    expect(prepared.directedText).not.toContain("<pause=");
    expect(prepared.sfx).toEqual([
      expect.objectContaining({ tag: "burp", pauseBeforeMs: 400 }),
    ]);
  });

  it("bounds pause markers and never speaks them without an SFX cue", () => {
    const packet = buildSpeechPacket(
      "<pause=8s>[SFX:burp] Then continue. <pause=0.4s>still speaking.",
      rick,
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "cartesia", appendInjectedPhrase: false },
    );

    expect(packet.sfx).toEqual([
      expect.objectContaining({ tag: "burp", pauseBeforeMs: 2000 }),
    ]);
    expect(packet.speech).not.toContain("<pause=");
  });

  it("accepts a zero pause without a unit and never sends the token to speech", () => {
    const packet = buildSpeechPacket(
      "The sysadmin thought he was safe. <pause=0>[SFX:low_sultry_laugh] But he was wrong.",
      {
        name: "Dark Ara",
        vocalMannerisms: {
          sfxTags: ["low_sultry_laugh"],
          sfxMode: "contextual",
          sfxFrequency: 0.25,
        },
      },
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "cartesia", appendInjectedPhrase: false },
    );

    expect(packet.sfx).toEqual([
      expect.objectContaining({ tag: "low_sultry_laugh" }),
    ]);
    expect(packet.sfx[0].pauseBeforeMs).toBeUndefined();
    expect(packet.speech).not.toContain("<pause=");
    expect(packet.speech).toContain("The sysadmin thought he was safe.");
    expect(packet.speech).toContain("But he was wrong.");
  });

  it("accepts pause metadata placed immediately after an SFX marker", () => {
    const text = "One thought. [SFX:burp]<pause=0.4s> Then continue.";
    const packet = buildSpeechPacket(
      text,
      rick,
      null,
      { styleMode: "performance", channel: "tts", ttsEngine: "piper", appendInjectedPhrase: false },
    );
    const prepared = prepareSpeechSynthesis({
      personality: rick,
      text,
      voiceProfile: { engine: "piper", rate: 1 },
    });

    expect(packet.sfx).toEqual([
      expect.objectContaining({ tag: "burp", pauseBeforeMs: 400 }),
    ]);
    expect(prepared.sfx).toEqual([
      expect.objectContaining({ tag: "burp", pauseBeforeMs: 400 }),
    ]);
    expect(prepared.directedText).not.toContain("<pause=");
  });
});
