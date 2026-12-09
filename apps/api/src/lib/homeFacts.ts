import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { rememberPropertyLabel } from "./propertyLabels.js";
import { getPropertyForUser } from "./properties.js";
import type { AssetProvenance, HomeFactRecord } from "./types.js";

type HomeFactRow = {
  id: string;
  property_id: string;
  topic: string;
  value: string;
  location: string | null;
  notes: string | null;
  provenance: string;
  source_document_id: string | null;
  created_at: string;
  updated_at: string;
};

export type CreateHomeFactInput = {
  topic: string;
  value: string;
  location?: string | null;
  notes?: string | null;
  provenance?: AssetProvenance;
  sourceDocumentId?: string | null;
};

export type UpdateHomeFactInput = Partial<CreateHomeFactInput>;

function optionalText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function rowToFact(row: HomeFactRow): HomeFactRecord {
  return {
    id: row.id,
    propertyId: row.property_id,
    topic: row.topic,
    value: row.value,
    location: row.location,
    notes: row.notes,
    provenance: row.provenance as AssetProvenance,
    sourceDocumentId: row.source_document_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const FACT_SELECT = `SELECT id, property_id, topic, value, location, notes,
       provenance, source_document_id, created_at, updated_at
FROM home_facts`;

function assertPropertyOwnedByUser(
  propertyId: string,
  ownerUserId: string,
): void {
  const property = getPropertyForUser(propertyId, ownerUserId);
  if (!property) throw new Error("PROPERTY_NOT_FOUND");
}

export function listHomeFactsForProperty(
  propertyId: string,
  ownerUserId: string,
): HomeFactRecord[] {
  assertPropertyOwnedByUser(propertyId, ownerUserId);
  const rows = getDb()
    .prepare(
      `${FACT_SELECT}
       WHERE property_id = ?
       ORDER BY topic COLLATE NOCASE ASC, created_at ASC`,
    )
    .all(propertyId) as HomeFactRow[];
  return rows.map(rowToFact);
}

export function getHomeFactForProperty(
  factId: string,
  propertyId: string,
  ownerUserId: string,
): HomeFactRecord | null {
  assertPropertyOwnedByUser(propertyId, ownerUserId);
  const row = getDb()
    .prepare(`${FACT_SELECT} WHERE id = ? AND property_id = ?`)
    .get(factId, propertyId) as HomeFactRow | undefined;
  return row ? rowToFact(row) : null;
}

export function createHomeFact(
  propertyId: string,
  ownerUserId: string,
  input: CreateHomeFactInput,
): HomeFactRecord {
  assertPropertyOwnedByUser(propertyId, ownerUserId);
  const topic = input.topic.trim();
  const value = input.value.trim();
  if (!topic) throw new Error("TOPIC_REQUIRED");
  if (!value) throw new Error("VALUE_REQUIRED");
  const now = new Date().toISOString();
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO home_facts
        (id, property_id, topic, value, location, notes, provenance,
         source_document_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      propertyId,
      topic.slice(0, 80),
      value.slice(0, 500),
      optionalText(input.location)?.slice(0, 200) ?? null,
      optionalText(input.notes)?.slice(0, 2000) ?? null,
      input.provenance === "contractor" ? "contractor" : "homeowner",
      input.sourceDocumentId ?? null,
      now,
      now,
    );
  rememberPropertyLabel(propertyId, ownerUserId, "home_fact_topic", topic);
  const created = getHomeFactForProperty(id, propertyId, ownerUserId);
  if (!created) throw new Error("HOME_FACT_NOT_FOUND");
  return created;
}

export function updateHomeFact(
  factId: string,
  propertyId: string,
  ownerUserId: string,
  input: UpdateHomeFactInput,
): HomeFactRecord {
  assertPropertyOwnedByUser(propertyId, ownerUserId);
  const existing = getHomeFactForProperty(factId, propertyId, ownerUserId);
  if (!existing) throw new Error("HOME_FACT_NOT_FOUND");

  const topic =
    input.topic !== undefined ? input.topic.trim() : existing.topic;
  const value =
    input.value !== undefined ? input.value.trim() : existing.value;
  if (!topic) throw new Error("TOPIC_REQUIRED");
  if (!value) throw new Error("VALUE_REQUIRED");

  const location =
    input.location !== undefined
      ? optionalText(input.location)?.slice(0, 200) ?? null
      : existing.location;
  const notes =
    input.notes !== undefined
      ? optionalText(input.notes)?.slice(0, 2000) ?? null
      : existing.notes;
  const provenance =
    input.provenance !== undefined
      ? input.provenance === "contractor"
        ? "contractor"
        : "homeowner"
      : existing.provenance;
  const sourceDocumentId =
    input.sourceDocumentId !== undefined
      ? input.sourceDocumentId
      : existing.sourceDocumentId;
  const now = new Date().toISOString();

  getDb()
    .prepare(
      `UPDATE home_facts
       SET topic = ?, value = ?, location = ?, notes = ?, provenance = ?,
           source_document_id = ?, updated_at = ?
       WHERE id = ? AND property_id = ?`,
    )
    .run(
      topic.slice(0, 80),
      value.slice(0, 500),
      location,
      notes,
      provenance,
      sourceDocumentId,
      now,
      factId,
      propertyId,
    );

  if (input.topic !== undefined) {
    rememberPropertyLabel(propertyId, ownerUserId, "home_fact_topic", topic);
  }
  const updated = getHomeFactForProperty(factId, propertyId, ownerUserId);
  if (!updated) throw new Error("HOME_FACT_NOT_FOUND");
  return updated;
}

export function deleteHomeFact(
  factId: string,
  propertyId: string,
  ownerUserId: string,
): void {
  assertPropertyOwnedByUser(propertyId, ownerUserId);
  const existing = getHomeFactForProperty(factId, propertyId, ownerUserId);
  if (!existing) throw new Error("HOME_FACT_NOT_FOUND");
  getDb()
    .prepare(`DELETE FROM home_facts WHERE id = ? AND property_id = ?`)
    .run(factId, propertyId);
}
