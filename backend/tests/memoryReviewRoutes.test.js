import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn((req, res, next) => {
    if (req.headers.authorization !== "Bearer integration-test") {
      return res.status(401).json({ error: "Authentication required." });
    }
    req.voxisUser = { id: 7 };
    req.clerkUserId = "user_7";
    return next();
  }),
  listReviewableMemoryCandidates: vi.fn(),
  approveMemoryCandidate: vi.fn(),
  rejectMemoryCandidate: vi.fn(),
  listLegacyMemoryScopeAudit: vi.fn(),
  reassignLegacyMemoryScope: vi.fn(),
}));

vi.mock("../middleware/requireAuth.js", () => ({
  requireAuth: mocks.requireAuth,
}));

vi.mock("../services/memoryCandidateService.js", () => ({
  listReviewableMemoryCandidates: mocks.listReviewableMemoryCandidates,
  approveMemoryCandidate: mocks.approveMemoryCandidate,
  rejectMemoryCandidate: mocks.rejectMemoryCandidate,
}));

vi.mock("../services/memoryScopeAuditService.js", () => ({
  listLegacyMemoryScopeAudit: mocks.listLegacyMemoryScopeAudit,
}));

vi.mock("../services/memoryScopeReassignmentService.js", () => ({
  reassignLegacyMemoryScope: mocks.reassignLegacyMemoryScope,
}));

const { default: personalityRouter } = await import("../routes/personalityRoutes.js");

let server;
let baseUrl;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(personalityRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server?.listening) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listReviewableMemoryCandidates.mockReturnValue({
    ok: true,
    candidates: [{ candidateId: "candidate-1", content: "Review me." }],
  });
  mocks.approveMemoryCandidate.mockReturnValue({
    ok: true,
    candidateId: "candidate-1",
    status: "approved",
  });
  mocks.rejectMemoryCandidate.mockReturnValue({
    ok: true,
    candidateId: "candidate-2",
    status: "rejected",
  });
  mocks.listLegacyMemoryScopeAudit.mockReturnValue({
    ok: true,
    readOnly: true,
    reassignmentPerformed: false,
    summary: { personalityMemoryCount: 1, userMemoryCount: 2, candidateCount: 3 },
    records: [],
    limit: 20,
  });
  mocks.reassignLegacyMemoryScope.mockReturnValue({
    ok: true,
    recordType: "user_memory",
    recordId: 77,
    scopeType: "persona_user",
    scopeUserId: 7,
    scopePersonalityId: 42,
    linkedCandidateRowsUpdated: 1,
    auditId: 5,
  });
});

async function request(path, { method = "GET", body, authenticated = true } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (authenticated) headers.Authorization = "Bearer integration-test";
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

describe("memory review and scope-audit route integration", () => {
  it("protects memory candidate and scope-audit endpoints with requireAuth", async () => {
    const result = await request("/memory-candidates", { authenticated: false });

    expect(result).toEqual({
      status: 401,
      body: { error: "Authentication required." },
    });
    expect(mocks.requireAuth).toHaveBeenCalledTimes(1);
    expect(mocks.listReviewableMemoryCandidates).not.toHaveBeenCalled();
  });

  it("routes candidate listing and review actions through their controllers", async () => {
    const listed = await request("/memory-candidates?personalityId=42&limit=25");
    const approved = await request("/memory-candidates/candidate-1/approve", { method: "POST", body: {} });
    const rejected = await request("/memory-candidates/candidate-2/reject", { method: "POST", body: {} });

    expect(listed).toEqual({
      status: 200,
      body: { candidates: [{ candidateId: "candidate-1", content: "Review me." }] },
    });
    expect(approved).toEqual({
      status: 200,
      body: { ok: true, candidateId: "candidate-1", status: "approved" },
    });
    expect(rejected).toEqual({
      status: 200,
      body: { ok: true, candidateId: "candidate-2", status: "rejected" },
    });

    expect(mocks.listReviewableMemoryCandidates).toHaveBeenCalledWith(expect.objectContaining({
      personalityId: "42",
      limit: "25",
      req: expect.objectContaining({ voxisUser: { id: 7 }, clerkUserId: "user_7" }),
    }));
    expect(mocks.approveMemoryCandidate).toHaveBeenCalledWith(expect.objectContaining({
      candidateId: "candidate-1",
      req: expect.objectContaining({ voxisUser: { id: 7 } }),
    }));
    expect(mocks.rejectMemoryCandidate).toHaveBeenCalledWith(expect.objectContaining({
      candidateId: "candidate-2",
      req: expect.objectContaining({ voxisUser: { id: 7 } }),
    }));
    expect(mocks.requireAuth).toHaveBeenCalledTimes(3);
  });

  it("routes the read-only legacy scope audit without performing reassignment", async () => {
    const result = await request("/memory-scope-audit?personalityId=42&limit=20");

    expect(result).toMatchObject({
      status: 200,
      body: {
        ok: true,
        readOnly: true,
        reassignmentPerformed: false,
        summary: { personalityMemoryCount: 1, userMemoryCount: 2, candidateCount: 3 },
      },
    });
    expect(mocks.listLegacyMemoryScopeAudit).toHaveBeenCalledWith(expect.objectContaining({
      personalityId: "42",
      limit: "20",
      req: expect.objectContaining({ voxisUser: { id: 7 } }),
    }));
    expect(mocks.reassignLegacyMemoryScope).not.toHaveBeenCalled();
  });

  it("passes the explicitly selected scope into the per-record reassignment endpoint", async () => {
    const result = await request("/memory-scope-audit/user_memory/77/reassign", {
      method: "POST",
      body: { scopeType: "persona_user", personalityId: 42 },
    });

    expect(result).toEqual({
      status: 200,
      body: {
        ok: true,
        recordType: "user_memory",
        recordId: 77,
        scopeType: "persona_user",
        scopeUserId: 7,
        scopePersonalityId: 42,
        linkedCandidateRowsUpdated: 1,
        auditId: 5,
      },
    });
    expect(mocks.reassignLegacyMemoryScope).toHaveBeenCalledWith(expect.objectContaining({
      recordType: "user_memory",
      recordId: "77",
      scopeType: "persona_user",
      personalityId: 42,
      req: expect.objectContaining({ voxisUser: { id: 7 } }),
    }));
    expect(mocks.requireAuth).toHaveBeenCalledTimes(1);
  });

  it("preserves controller error status codes for missing or unauthorized records", async () => {
    mocks.approveMemoryCandidate.mockReturnValueOnce({
      ok: false,
      statusCode: 404,
      error: "Candidate target not found.",
    });

    const result = await request("/memory-candidates/foreign-candidate/approve", {
      method: "POST",
      body: {},
    });

    expect(result).toEqual({
      status: 404,
      body: { ok: false, statusCode: 404, error: "Candidate target not found." },
    });
  });
});
