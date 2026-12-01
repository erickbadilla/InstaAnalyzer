// Read-only DB snapshot of the story-exclusion operations (diagnostic).
import { Database } from "bun:sqlite";

const db = new Database(
  process.env.HOME + "/Library/Application Support/instagram-privacy-manager/instagram-privacy.db",
  { readonly: true },
);

const ops = db
  .query(
    `SELECT substr(o.id,1,8) AS id, o.title, o.type, o.status, o.verification_status,
            o.created_at, o.updated_at,
            (SELECT COUNT(*) FROM operation_items i WHERE i.operation_id = o.id) AS n,
            (SELECT GROUP_CONCAT(i.status || ':' || i.verification_status || ':' || i.attempts)
             FROM operation_items i WHERE i.operation_id = o.id) AS items
     FROM operations o
     ORDER BY o.created_at DESC LIMIT 15`,
  )
  .all();
for (const o of ops) console.log(JSON.stringify(o));

console.log("---- last_error samples ----");
for (const r of db
  .query(
    `SELECT i.operation_id, i.profile_id, i.status, i.verification_status, i.attempts, i.last_error
     FROM operation_items i WHERE i.last_error IS NOT NULL ORDER BY i.updated_at DESC LIMIT 10`,
  )
  .all()) {
  console.log(JSON.stringify(r));
}
