function normalizeName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  return name && !/^guest(?:\s+user)?$/i.test(name) ? name : "";
}

export function extractExplicitUserName(message) {
  const match = String(message || "").match(
    /\b(?:my name is|call me)\s+([\p{L}][\p{L}'’-]*)(?:\s+([\p{L}][\p{L}'’-]*))?/iu,
  );
  if (!match?.[1]) return "";
  const name = match[2] && /^\p{Lu}/u.test(match[2])
    ? `${match[1]} ${match[2]}`
    : match[1];
  return normalizeName(name);
}

function extractIdentityMemoryName(content) {
  const match = String(content || "").match(
    /\b(?:name is|call me)\s+([\p{L}][\p{L}'’-]*(?:\s+[\p{L}][\p{L}'’-]*)?)/iu,
  );
  return normalizeName(match?.[1]);
}

export function resolveTurnUserIdentity({
  currentMessage,
  profileDisplayName,
  userMemoryFacts = [],
} = {}) {
  const currentName = extractExplicitUserName(currentMessage);
  const profileName = normalizeName(profileDisplayName);
  const identityFacts = userMemoryFacts.filter(
    (memory) => String(memory?.memoryType || "").trim().toLowerCase() === "identity",
  );
  const learnedName = identityFacts
    .map((memory) => extractIdentityMemoryName(memory.content))
    .find(Boolean) || "";

  const userName = currentName || profileName || learnedName;
  const matchingFacts = userName
    ? identityFacts.filter((memory) => {
      const memoryName = extractIdentityMemoryName(memory.content);
      return !memoryName || memoryName.toLowerCase() === userName.toLowerCase();
    })
    : identityFacts;
  const matchingIdentityFacts = new Set(matchingFacts);
  const filteredUserMemoryFacts = userMemoryFacts.filter((memory) => (
    String(memory?.memoryType || "").trim().toLowerCase() !== "identity"
    || matchingIdentityFacts.has(memory)
  ));

  return {
    userName,
    source: currentName ? "current_turn" : profileName ? "profile" : learnedName ? "memory" : "unknown",
    userMemoryFacts: filteredUserMemoryFacts,
  };
}
