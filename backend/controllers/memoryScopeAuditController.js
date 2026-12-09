import { listLegacyMemoryScopeAudit } from "../services/memoryScopeAuditService.js";
import { reassignLegacyMemoryScope } from "../services/memoryScopeReassignmentService.js";

export function listLegacyMemoryScopeAuditHandler(req, res) {
  const result = listLegacyMemoryScopeAudit({
    req,
    personalityId: req.query?.personalityId ?? null,
    limit: req.query?.limit ?? 50,
  });
  if (!result.ok) return res.status(result.statusCode || 500).json({ error: result.error });
  return res.json(result);
}

export function reassignLegacyMemoryScopeHandler(req, res) {
  const result = reassignLegacyMemoryScope({
    req,
    recordType: req.params.recordType,
    recordId: req.params.recordId,
    scopeType: req.body?.scopeType,
    personalityId: req.body?.personalityId ?? null,
  });
  if (!result.ok) return res.status(result.statusCode || 500).json(result);
  return res.json(result);
}
