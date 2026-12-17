import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const schemaPath = fileURLToPath(
  new URL("../../docs/persona-v2/PERSONA_SPEC_SCHEMA.v1.json", import.meta.url),
);
const examplePath = fileURLToPath(
  new URL("../../docs/persona-v2/PERSONA_SPEC_SCHEMA.v1.example.json", import.meta.url),
);

let cachedContract;

export async function loadPersonaV2Contract() {
  if (!cachedContract) {
    const [schemaText, exampleText] = await Promise.all([
      readFile(schemaPath, "utf8"),
      readFile(examplePath, "utf8"),
    ]);
    cachedContract = {
      schema: JSON.parse(schemaText),
      example: JSON.parse(exampleText),
    };
  }
  return cachedContract;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  }
  return value;
}

function mergeKnown(base, incoming, rawSchema, path, issues, root) {
  const schema = resolveRef(rawSchema, root);
  if (incoming === undefined) return clone(base);
  if (incoming === null || !isPlainObject(incoming) || !isPlainObject(base)) {
    return clone(incoming);
  }

  const properties = schema?.properties || {};
  const additionalSchema = isPlainObject(schema?.additionalProperties)
    ? schema.additionalProperties
    : undefined;
  const allowUnknown = schema?.additionalProperties === true || Boolean(additionalSchema);
  const result = clone(base);

  for (const [key, value] of Object.entries(incoming)) {
    const childSchema = properties[key] || additionalSchema;
    if (!childSchema && !allowUnknown) {
      issues.push({
        path: path ? `${path}.${key}` : key,
        keyword: "additionalProperties",
        message: "Unknown field is not part of Persona Specification v1.",
      });
      continue;
    }
    result[key] = childSchema
      ? mergeKnown(base[key], value, childSchema, path ? `${path}.${key}` : key, issues, root)
      : clone(value);
  }
  return result;
}

function resolveRef(schema, root) {
  if (!schema?.$ref) return schema;
  const pointer = schema.$ref.replace(/^#\//, "").split("/");
  return pointer.reduce((value, part) => value?.[part.replace(/~1/g, "/").replace(/~0/g, "~")], root);
}

function matchesType(value, type) {
  const checks = {
    object: isPlainObject,
    array: Array.isArray,
    string: (item) => typeof item === "string",
    number: (item) => typeof item === "number" && Number.isFinite(item),
    integer: Number.isInteger,
    boolean: (item) => typeof item === "boolean",
    null: (item) => item === null,
  };
  return (Array.isArray(type) ? type : [type]).some((candidate) => checks[candidate]?.(value));
}

function validateNode(value, rawSchema, root, path, issues) {
  const schema = resolveRef(rawSchema, root);
  if (!schema || typeof schema !== "object") return;

  if (schema.type && !matchesType(value, schema.type)) {
    issues.push({ path, keyword: "type", message: `Expected ${[].concat(schema.type).join(" or ")}.` });
    return;
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const) {
    issues.push({ path, keyword: "const", message: `Must equal ${JSON.stringify(schema.const)}.` });
  }
  if (schema.enum && !schema.enum.includes(value)) {
    issues.push({ path, keyword: "enum", message: `Must be one of: ${schema.enum.join(", ")}.` });
  }

  if (typeof value === "string") {
    if (schema.minLength && value.length < schema.minLength) {
      issues.push({ path, keyword: "minLength", message: `Must contain at least ${schema.minLength} character(s).` });
    }
    if (schema.pattern && !(new RegExp(schema.pattern).test(value))) {
      issues.push({ path, keyword: "pattern", message: "Does not match the required format." });
    }
    if (schema.format === "uri" || schema.format === "date-time") {
      try {
        if (schema.format === "uri") {
          const url = new URL(value);
          if (!["http:", "https:"].includes(url.protocol)) throw new Error("unsupported protocol");
        } else if (Number.isNaN(Date.parse(value))) {
          throw new Error("invalid date-time");
        }
      } catch {
        issues.push({ path, keyword: "format", message: `Must be a valid ${schema.format}.` });
      }
    }
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push({ path, keyword: "minimum", message: `Must be at least ${schema.minimum}.` });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push({ path, keyword: "maximum", message: `Must be at most ${schema.maximum}.` });
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push({ path, keyword: "minItems", message: `Must contain at least ${schema.minItems} item(s).` });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push({ path, keyword: "maxItems", message: `Must contain at most ${schema.maxItems} item(s).` });
    }
    if (schema.items) {
      value.forEach((item, index) => validateNode(item, schema.items, root, `${path}[${index}]`, issues));
    }
  }

  if (isPlainObject(value)) {
    const properties = schema.properties || {};
    for (const required of schema.required || []) {
      if (!Object.hasOwn(value, required)) {
        issues.push({ path: path ? `${path}.${required}` : required, keyword: "required", message: "Required field is missing." });
      }
    }
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) {
      issues.push({ path, keyword: "minProperties", message: `Must contain at least ${schema.minProperties} property(ies).` });
    }
    for (const [key, child] of Object.entries(value)) {
      const childSchema = properties[key];
      if (childSchema) {
        validateNode(child, childSchema, root, path ? `${path}.${key}` : key, issues);
      } else if (schema.additionalProperties === false) {
        issues.push({ path: path ? `${path}.${key}` : key, keyword: "additionalProperties", message: "Unknown field is not allowed." });
      } else if (isPlainObject(schema.additionalProperties)) {
        validateNode(child, schema.additionalProperties, root, path ? `${path}.${key}` : key, issues);
      }
    }
    for (const rule of schema.allOf || []) {
      if (rule.if) {
        const conditionIssues = [];
        validateNode(value, rule.if, root, path, conditionIssues);
        if (conditionIssues.length === 0 && rule.then) {
          validateNode(value, rule.then, root, path, issues);
        }
      }
    }
  }
}

function normalizeStringValues(value) {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value.map(normalizeStringValues).filter((item) => item !== "");
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeStringValues(item)]));
  }
  return value;
}

function defaultEnvelope(example) {
  const envelope = clone(example);
  envelope.personaId = null;
  envelope.revision = null;
  envelope.spec.identity.name = "";
  envelope.spec.identity.description = "";
  return envelope;
}

function defaultProvenance(example) {
  return Object.fromEntries(
    Object.keys(example.provenance || {}).map((fieldId) => [
      fieldId,
      { origin: "system_default", confidence: 1, evidence: [] },
    ]),
  );
}

function hasPath(object, path) {
  let current = object;
  for (const segment of path.split(".")) {
    if (!isPlainObject(current) || !Object.hasOwn(current, segment)) return false;
    current = current[segment];
  }
  return true;
}

function inspectNonPortableFields(value, path, issues) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => inspectNonPortableFields(item, `${path}[${index}]`, issues));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const fieldPath = path ? `${path}.${key}` : key;
    if (/(api.?key|secret|password|credential|token|path$|^file(name)?$|directory$)/i.test(key)
      || key.toLowerCase() === "selectedvoicesample"
      || key.toLowerCase() === "voicesampleanalysis") {
      issues.push({
        path: fieldPath,
        keyword: "nonPortableField",
        message: "Credentials, filesystem paths, and derived voice artifacts cannot be stored in a portable Persona V2 specification.",
      });
      continue;
    }
    inspectNonPortableFields(child, fieldPath, issues);
  }
}

/**
 * Normalizes a partial authored specification against schema v1 defaults.
 * For MODIFY_PERSONA, pass baseEnvelope to preserve every untouched field.
 * This function is pure with respect to persona storage: it never persists.
 */
export function normalizePersonaV2Envelope(input, contract, options = {}) {
  const issues = [];
  const schema = contract?.schema;
  const example = contract?.example;
  if (!schema || !example) {
    throw new TypeError("A loaded Persona V2 schema/example contract is required.");
  }
  if (!isPlainObject(input)) {
    return { ok: false, value: null, issues: [{ path: "", keyword: "type", message: "Envelope must be an object." }] };
  }

  const base = options.baseEnvelope
    ? clone(options.baseEnvelope)
    : defaultEnvelope(example);
  const incoming = {
    ...input,
    schemaVersion: input.schemaVersion === undefined ? 1 : input.schemaVersion,
    spec: input.spec === undefined ? {} : input.spec,
    provenance: input.provenance === undefined ? {} : input.provenance,
  };

  const normalized = mergeKnown(base, incoming, schema, "", issues, schema);
  if (input.provenance !== undefined && !isPlainObject(input.provenance)) {
    normalized.provenance = input.provenance;
  } else {
    const provenance = {
      ...defaultProvenance(example),
      ...(options.baseEnvelope?.provenance || {}),
    };
    for (const fieldId of Object.keys(example.provenance || {})) {
      if (isPlainObject(input.spec) && hasPath(input.spec, fieldId)) {
        provenance[fieldId] = { origin: "unresolved", confidence: null, evidence: [] };
      }
    }
    normalized.provenance = {
      ...provenance,
      ...(isPlainObject(input.provenance) ? clone(input.provenance) : {}),
    };
  }

  // Trim string values and list entries without coercing non-strings, so malformed
  // input is rejected by validation rather than hidden.
  const trimmedEnvelope = normalizeStringValues(normalized);
  for (const key of Object.keys(normalized)) delete normalized[key];
  Object.assign(normalized, trimmedEnvelope);

  const trimPaths = [
    ["spec", "identity", "name"],
    ["spec", "identity", "description"],
    ["spec", "identity", "mood"],
    ["spec", "identity", "gender"],
    ["spec", "identity", "sourceQuery"],
    ["spec", "identity", "researchSummary"],
    ["spec", "behavior", "speechStyle"],
  ];
  for (const parts of trimPaths) {
    let parent = normalized;
    for (const part of parts.slice(0, -1)) parent = parent?.[part];
    const key = parts.at(-1);
    if (typeof parent?.[key] === "string") parent[key] = parent[key].trim();
  }

  const envelopeIssues = [];
  validateNode(normalized, schema, schema, "", envelopeIssues);
  inspectNonPortableFields(normalized.spec, "spec", envelopeIssues);
  issues.push(...envelopeIssues);

  if (!isPlainObject(normalized.spec)) {
    issues.push({ path: "spec", keyword: "type", message: "Specification must be an object." });
  }

  // The portable schema permits future provenance IDs. The runtime contract
  // additionally requires provenance for each field represented by its fixture.
  for (const fieldId of Object.keys(example.provenance || {})) {
    if (isPlainObject(normalized.provenance) && !Object.hasOwn(normalized.provenance, fieldId)) {
      issues.push({ path: `provenance.${fieldId}`, keyword: "required", message: "Provenance is required for this canonical field." });
    }
  }

  return {
    ok: issues.length === 0,
    value: normalized,
    issues,
    operation: options.operation === "MODIFY_PERSONA" ? "MODIFY_PERSONA" : "CREATE_PERSONA",
  };
}

export function assertValidPersonaV2Envelope(input, contract, options = {}) {
  const result = normalizePersonaV2Envelope(input, contract, options);
  if (!result.ok) {
    const error = new TypeError("Persona V2 specification failed normalization/validation.");
    error.issues = result.issues;
    throw error;
  }
  return result.value;
}
