// den の実行ファイルに同梱するマイグレーションの手順（migrations/ の直近の分）。src/maintenance/migrations-pick.ts が書く。手で直さない。
import type { Migration } from "./migrations.ts";
import m0 from "../../migrations/0001-subagent-columns.ts";
import m1 from "../../migrations/0002-question-delivered.ts";
import m2 from "../../migrations/0003-digest-kinds.ts";
import m3 from "../../migrations/0004-switch-files.ts";
import m4 from "../../migrations/0005-part-columns.ts";
import m5 from "../../migrations/0006-question-kind.ts";
import m6 from "../../migrations/0007-finding-pre-existing.ts";
import m7 from "../../migrations/0008-round-recorder.ts";
import m8 from "../../migrations/0009-finding-source-url.ts";
import m9 from "../../migrations/0010-push-account.ts";

export const BUNDLED: readonly Migration[] = [
  { id: "0001-subagent-columns", run: m0 },
  { id: "0002-question-delivered", run: m1 },
  { id: "0003-digest-kinds", run: m2 },
  { id: "0004-switch-files", run: m3 },
  { id: "0005-part-columns", run: m4 },
  { id: "0006-question-kind", run: m5 },
  { id: "0007-finding-pre-existing", run: m6 },
  { id: "0008-round-recorder", run: m7 },
  { id: "0009-finding-source-url", run: m8 },
  { id: "0010-push-account", run: m9 },
];
