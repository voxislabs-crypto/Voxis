import { describe, expect, it } from "vitest";
import {
  extractExplicitUserName,
  resolveTurnUserIdentity,
} from "../services/userIdentityService.js";

describe("user identity resolution", () => {
  it("uses a current-turn correction before profile and learned names", () => {
    const identity = resolveTurnUserIdentity({
      currentMessage: "Actually, call me Jordan Lee.",
      profileDisplayName: "Alex Profile",
      userMemoryFacts: [
        { memoryType: "identity", content: "User's name is Morgan" },
        { memoryType: "preference", content: "User likes concise replies" },
      ],
    });

    expect(identity).toEqual({
      userName: "Jordan Lee",
      source: "current_turn",
      userMemoryFacts: [
        { memoryType: "preference", content: "User likes concise replies" },
      ],
    });
  });

  it("falls back from profile display name to learned identity", () => {
    expect(resolveTurnUserIdentity({
      profileDisplayName: "Guest",
      userMemoryFacts: [{ memoryType: "identity", content: "User's name is Morgan" }],
    })).toMatchObject({
      userName: "Morgan",
      source: "memory",
    });

    expect(resolveTurnUserIdentity({
      profileDisplayName: "Alex Profile",
      userMemoryFacts: [{ memoryType: "identity", content: "User's name is Morgan" }],
    })).toMatchObject({
      userName: "Alex Profile",
      source: "profile",
      userMemoryFacts: [],
    });
  });

  it("extracts explicit corrections using supported name phrases", () => {
    expect(extractExplicitUserName("My name is Kai")).toBe("Kai");
    expect(extractExplicitUserName("Please call me Kai")).toBe("Kai");
    expect(extractExplicitUserName("I am feeling great")).toBe("");
  });
});
