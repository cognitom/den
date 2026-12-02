// テストの前に読む（bunfig.toml の preload）。手元のカスタムフィルター（~/.config/den/filter.toml）で、検出する記録が変わらないようにする。
import { join } from "node:path";

process.env.DEN_CONFIG_DIR = join(import.meta.dir, "fixtures", "no-config");
