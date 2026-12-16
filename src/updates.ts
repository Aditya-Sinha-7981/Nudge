/** Telegram can deliver an update more than once, so handled update IDs are kept. */
export async function isProcessed(db: D1Database, updateId: number): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM processed_updates WHERE update_id = ?")
    .bind(updateId)
    .first();
  return row !== null;
}

/**
 * Returned as a statement so that it can share a D1 batch with the change the update causes.
 * A second insert fails, which rolls back that batch.
 */
export function markProcessed(db: D1Database, updateId: number, now: number): D1PreparedStatement {
  return db
    .prepare("INSERT INTO processed_updates (update_id, processed_at) VALUES (?, ?)")
    .bind(updateId, now);
}
