import {
  discoverSource,
  readSource,
  searchSource,
} from "../services/sourceInspectorService.js";
import { packageContext } from "../services/contextPackagerService.js";

function publicError(error) {
  const status = Number(error?.statusCode);
  if (!status || status >= 500) {
    return { status: 500, body: { error: "Source inspector failed." } };
  }
  return {
    status,
    body: { error: String(error.message || "Request rejected.") },
  };
}

function plainBody(body) {
  if (body == null) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    const error = new Error("Request body must be an object.");
    error.statusCode = 400;
    throw error;
  }
  return body;
}

function run(action, res, statusForResult = () => 200) {
  try {
    const result = action();
    res.status(statusForResult(result)).json(result);
  } catch (error) {
    const result = publicError(error);
    res.status(result.status).json(result.body);
  }
}

function pickPackageRequest(body) {
  const request = {};
  for (const key of ["question", "mode", "requestId"]) {
    if (Object.hasOwn(body, key)) request[key] = body[key];
  }
  if (Object.hasOwn(body, "limits")) {
    if (body.limits != null && typeof body.limits === "object" && !Array.isArray(body.limits)) {
      request.limits = {};
      for (const key of ["maxFiles", "maxBytesPerFile", "maxTotalBytes"]) {
        if (Object.hasOwn(body.limits, key)) request.limits[key] = body.limits[key];
      }
    } else {
      request.limits = body.limits;
    }
  }
  if (Array.isArray(body.files)) {
    request.files = body.files.map((file) => {
      if (file == null || typeof file !== "object" || Array.isArray(file)) return file;
      return {
        path: file.path,
        startLine: file.startLine,
        endLine: file.endLine,
      };
    });
  } else if (Object.hasOwn(body, "files")) {
    request.files = body.files;
  }
  return request;
}

export function createSourceInspectorHandlers({
  discover = discoverSource,
  read = readSource,
  search = searchSource,
  packager = packageContext,
} = {}) {
  return {
    discoverHandler(req, res) {
      const body = plainBody(req.body);
      run(() => discover({ dir: body.dir, limit: body.limit }), res);
    },
    readHandler(req, res) {
      const body = plainBody(req.body);
      run(() => read({
        path: body.path,
        startLine: body.startLine,
        endLine: body.endLine,
      }), res);
    },
    searchHandler(req, res) {
      const body = plainBody(req.body);
      run(() => search({ query: body.query, dir: body.dir, limit: body.limit }), res);
    },
    packageHandler(req, res) {
      run(
        () => packager(pickPackageRequest(plainBody(req.body))),
        res,
        (result) => result?.status === "rejected" ? 422 : 200,
      );
    },
  };
}
