import { Router } from "express";

import { createSourceInspectorHandlers } from "../controllers/sourceInspectorController.js";
import { requireSourceInspectorAuth } from "../middleware/requireSourceInspectorAuth.js";

export function createSourceInspectorRouter(deps) {
  const {
    discoverHandler,
    readHandler,
    searchHandler,
    packageHandler,
  } = createSourceInspectorHandlers(deps);
  const router = Router();
  router.use(requireSourceInspectorAuth);
  router.post("/discover", discoverHandler);
  router.post("/read", readHandler);
  router.post("/search", searchHandler);
  router.post("/package", packageHandler);
  return router;
}

const sourceInspectorRoutes = createSourceInspectorRouter();

export default sourceInspectorRoutes;
