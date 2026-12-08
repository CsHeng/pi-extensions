import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

// Managed storage and access grants require physical paths; keep the caller's chosen temp directory.
process.env.TMPDIR = realpathSync(tmpdir());
