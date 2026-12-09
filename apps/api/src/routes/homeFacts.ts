import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  createHomeFact,
  deleteHomeFact,
  getHomeFactForProperty,
  listHomeFactsForProperty,
  updateHomeFact,
} from "../lib/homeFacts.js";
import { normalizeLabelValue } from "../lib/propertyLabels.js";
import { toPublicHomeFact } from "../lib/types.js";
import { requireAuth, type AuthVariables } from "../middleware/requireAuth.js";

const optionalText = z.string().trim().max(2000).optional().nullable();

const topicSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .transform((v) => normalizeLabelValue(v));

const createSchema = z.object({
  topic: topicSchema,
  value: z.string().trim().min(1).max(500),
  location: z.string().trim().max(200).optional().nullable(),
  notes: optionalText,
  provenance: z.enum(["homeowner", "contractor"]).optional(),
  sourceDocumentId: z.string().uuid().optional().nullable(),
});

const updateSchema = createSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  { message: "Provide at least one field to update." },
);

export const homeFactRoutes = new Hono<{ Variables: AuthVariables }>();

homeFactRoutes.use("*", requireAuth);

function mapOwnershipError(
  err: unknown,
  c: Context<{ Variables: AuthVariables }>,
) {
  if (err instanceof Error && err.message === "PROPERTY_NOT_FOUND") {
    return c.json({ error: "not_found", message: "Home not found." }, 404);
  }
  if (err instanceof Error && err.message === "HOME_FACT_NOT_FOUND") {
    return c.json({ error: "not_found", message: "Home fact not found." }, 404);
  }
  if (err instanceof Error && err.message === "TOPIC_REQUIRED") {
    return c.json({ error: "invalid_body", message: "Topic is required." }, 400);
  }
  if (err instanceof Error && err.message === "VALUE_REQUIRED") {
    return c.json({ error: "invalid_body", message: "Value is required." }, 400);
  }
  throw err;
}

homeFactRoutes.get("/", (c) => {
  const claims = c.get("claims");
  const propertyId = c.req.param("propertyId");
  if (!propertyId) {
    return c.json({ error: "not_found", message: "Home not found." }, 404);
  }
  try {
    const facts = listHomeFactsForProperty(propertyId, claims.sub).map(
      toPublicHomeFact,
    );
    return c.json({ facts, propertyId });
  } catch (err) {
    return mapOwnershipError(err, c);
  }
});

homeFactRoutes.post("/", async (c) => {
  const claims = c.get("claims");
  const propertyId = c.req.param("propertyId");
  if (!propertyId) {
    return c.json({ error: "not_found", message: "Home not found." }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: "invalid_body",
        message: parsed.error.issues[0]?.message ?? "Invalid body",
      },
      400,
    );
  }

  try {
    const fact = createHomeFact(propertyId, claims.sub, parsed.data);
    return c.json({ fact: toPublicHomeFact(fact) }, 201);
  } catch (err) {
    return mapOwnershipError(err, c);
  }
});

homeFactRoutes.get("/:factId", (c) => {
  const claims = c.get("claims");
  const propertyId = c.req.param("propertyId");
  const factId = c.req.param("factId");
  if (!propertyId || !factId) {
    return c.json({ error: "not_found", message: "Home fact not found." }, 404);
  }
  try {
    const fact = getHomeFactForProperty(factId, propertyId, claims.sub);
    if (!fact) {
      return c.json({ error: "not_found", message: "Home fact not found." }, 404);
    }
    return c.json({ fact: toPublicHomeFact(fact) });
  } catch (err) {
    return mapOwnershipError(err, c);
  }
});

homeFactRoutes.patch("/:factId", async (c) => {
  const claims = c.get("claims");
  const propertyId = c.req.param("propertyId");
  const factId = c.req.param("factId");
  if (!propertyId || !factId) {
    return c.json({ error: "not_found", message: "Home fact not found." }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: "invalid_body",
        message: parsed.error.issues[0]?.message ?? "Invalid body",
      },
      400,
    );
  }

  try {
    const fact = updateHomeFact(factId, propertyId, claims.sub, parsed.data);
    return c.json({ fact: toPublicHomeFact(fact) });
  } catch (err) {
    return mapOwnershipError(err, c);
  }
});

homeFactRoutes.delete("/:factId", (c) => {
  const claims = c.get("claims");
  const propertyId = c.req.param("propertyId");
  const factId = c.req.param("factId");
  if (!propertyId || !factId) {
    return c.json({ error: "not_found", message: "Home fact not found." }, 404);
  }
  try {
    deleteHomeFact(factId, propertyId, claims.sub);
    return c.json({ ok: true });
  } catch (err) {
    return mapOwnershipError(err, c);
  }
});
