import { describe, expect, it } from "vitest";
import { prepareSoproSpeech } from "../services/soproAdapter.js";

describe("prepareSoproSpeech", () => {
  it("expands curly and straight contractions and leaves possessives in place", () => {
    expect(prepareSoproSpeech("I\u2019m sure you don\u2019t know what\u2019s next.")).toBe(
      "I am sure you do not know what is next.",
    );
    expect(prepareSoproSpeech("You're late, and they've already left.")).toBe(
      "You are late, and they have already left.",
    );
    expect(prepareSoproSpeech("Kai's coat is James's, and O'Brien doesn't mind.")).toBe(
      "Kai's coat is James's, and O'Brien does not mind.",
    );
    expect(prepareSoproSpeech("Kai\u2019s coat")).toBe("Kai's coat");
    expect(prepareSoproSpeech("rock 'n' roll at 3 o'clock")).toBe("rock 'n' roll at 3 oclock");
    expect(prepareSoproSpeech("Hello there.")).toBe("Hello there.");
    expect(prepareSoproSpeech("")).toBe("");
    expect(prepareSoproSpeech(null)).toBe("");
  });

  it("uses the auxiliary that matches the next word", () => {
    expect(prepareSoproSpeech("I'd been there, but I'd rather stay.")).toBe(
      "I had been there, but I would rather stay.",
    );
    expect(prepareSoproSpeech("It's been quiet, and it's time.")).toBe(
      "It has been quiet, and it is time.",
    );
    expect(prepareSoproSpeech("She's got the key. She's here.")).toBe(
      "She has got the key. She is here.",
    );
    expect(prepareSoproSpeech("She'd better go.")).toBe("She had better go.");
    expect(prepareSoproSpeech("I'd've been right if I couldn't've waited.")).toBe(
      "I would have been right if I could not have waited.",
    );
  });

  it("keeps case and expands the irregular forms", () => {
    expect(prepareSoproSpeech("DON'T STOP.")).toBe("DO NOT STOP.");
    expect(prepareSoproSpeech("Won't you? I'M fine.")).toBe("Will not you? I AM fine.");
    expect(prepareSoproSpeech("Y'all can't. Let's go. C'mon.")).toBe(
      "You all cannot. Let us go. Come on.",
    );
    expect(prepareSoproSpeech("'Cause Ma'am said tell 'em.")).toBe(
      "Because Maam said tell them.",
    );
    expect(prepareSoproSpeech("Ain't it 9 o'clock?")).toBe("Aint it 9 oclock?");
  });
});
