"use strict"

// One concern per migration. Do not call external APIs, read the environment,
// import runtime application modules, or log user data.
// Prefer reversible operations and explicitly document irreversible work.
// Avoid long locks and never combine destructive work with unrelated changes.
// Add indexes carefully. Concurrent index creation has transaction implications
// and requires a separately approved policy because migrations are transactional.
// Never modify an applied migration. Finalize the file, then update checksums.json.

exports.up = () => {
  // Add the reviewed forward operation here.
}

exports.down = () => {
  // Add the reviewed reversal here, or document an approved forward-only plan.
}
