import {
  approveMemoryCandidate,
  listReviewableMemoryCandidates,
  rejectMemoryCandidate,
} from "../services/memoryCandidateService.js";

export function listMemoryCandidatesHandler(req, res) {
  const result = listReviewableMemoryCandidates({
    req,
    personalityId: req.query?.personalityId ?? null,
    limit: req.query?.limit ?? 50,
  });
  if (!result.ok) return res.status(result.statusCode || 500).json({ error: result.error });
  return res.json({ candidates: result.candidates });
}

export function approveMemoryCandidateHandler(req, res) {
  const result = approveMemoryCandidate({ req, candidateId: req.params.candidateId });
  if (!result.ok) return res.status(result.statusCode || 500).json(result);
  return res.json(result);
}

export function rejectMemoryCandidateHandler(req, res) {
  const result = rejectMemoryCandidate({ req, candidateId: req.params.candidateId });
  if (!result.ok) return res.status(result.statusCode || 500).json(result);
  return res.json(result);
}
