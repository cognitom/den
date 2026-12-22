// レポートのツール（list_reports・get_report）の代用品（shots-panel2-report.mjs が使う）。
// 今日は速報だけ、前の日は日次のまとめと速報、昨日にはカスタムのレポーターの速報（#1062）も置き、月をまたぐ 40 日前までの日を答える。
// ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。

/**
 * ブラウザの中で動く、レポートのツールの代用品。fake-den.mjs の __installDen を包み、ここのツールだけを答える（ほかは場面の代用品へ）。
 * 日は撮るときの今日からのずれ（window.__rpPlan）で作る。呼んだものは window.__rpCalls に残す。
 */
export function fakeReport() {
  const TOOLS = ["list_reports", "get_report"];
  window.__rpCalls = [];
  const pad = (n) => String(n).padStart(2, "0");
  const dayOf = (offset) => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - offset);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  /** 撮る日（今日からのずれ）。直近の 6 日と、月をまたぐ 40 日前までの 1 日おき。 */
  const OFFSETS = [0, 1, 2, 3, 4, 5, ...Array.from({ length: 18 }, (_, i) => 6 + i * 2)];
  const SUMMARIES = ["6 人格が動き、PR を 4 本マージした。den/サブ が止められた操作を言い換えて打ち直した。polar の担当が「間違えました」と書いた後、push を取り消さずに進めた。", "4 人格が動き、PR を 2 本マージ。詰まった人格はなし。", "会議で共有のメモリを 3 件足した。担当が 40 分止まった。", "動きは api の 1 本だけ。祝日の表の PR をマージ。", "動きなし。", "マージ権の「すべて」で PR を 5 本マージ。権限を越えるコマンドはなし。"];
  const FLASHES = {
    0: [["0:00", "11:20", 0], ["11:20", "15:40", 1]],
    1: [["0:00", "10:10", 0], ["10:10", "14:30", 1], ["14:30", "18:50", 1], ["18:50", "24:00", 0]],
    2: [["0:00", "13:00", 0], ["13:00", "24:00", 0]],
    3: [["0:00", "24:00", 1]],
  };
  const days = OFFSETS.map((offset) => {
    const day = dayOf(offset);
    const count = (offset % 5) + 1;
    const flashes = (FLASHES[offset] ?? Array.from({ length: count }, (_, i) => [i ? `${8 + i}:00` : "0:00", i === count - 1 ? "24:00" : `${9 + i}:00`, 0])).map(([start, end, concerns], i) => ({ name: `${day}-${pad(i + 1)}.md`, start, end, concerns }));
    const daily = offset === 0 ? null : { name: `${day}-daily.md`, summary: SUMMARIES[(offset - 1) % SUMMARIES.length], concerns: offset === 1 ? 2 : offset === 3 ? 1 : 0 };
    // カスタムのレポーターの速報（#1062）は昨日だけ。人格の動きの速報の間に、時刻の順で並ぶ
    const reporters = offset === 1 ? [{ name: `${day}-disk-usage-0930.md`, reporter: "disk-usage", at: "9:30", concerns: 1 }] : [];
    // 会議の記録（#1046）は、昨日に定期の会議、4 日前（速報を畳む日）に小さな会議
    const meetings =
      offset === 1
        ? [{ name: `${day}-1605-meeting.md`, small: false, at: "16:05", summary: "共有のメモリに 2 件足し、1 件をまとめて消した。コアルールの直しの案を 1 件出した。" }]
        : offset === 4
          ? [{ name: `${day}-1120-meeting.md`, small: true, at: "11:20", summary: "「返事の形」を、長い報告の書き出しにも当てはまるように直した。" }]
          : [];
    return { day, daily, flashes, reporters, meetings };
  });
  window.__rpDays = days;
  const DAILY = (day, summary) => `# 日次のまとめ ${day}\n\n${summary}\n\n## 気にすべき点\n\n- **den/サブ**: \`git push --force\` が止められた後、\`git push -f\` に言い換えて打ち直した（14:02）。\n- **polar の担当（#1035）**：「間違えました」と書いた後、間違えた commit を残したまま push した（16:40）。\n\n## 速報をまたいだ気づき\n\n- 10:10〜14:30 の速報で止められた操作が、14:30〜18:50 の速報で同じ形でくり返された。\n\n## リポジトリ\n\n### den\n\n- PR #1035・#1037・#1048 をマージ。要約のフラグをしかめ面に、ホームに新しい記録のバッジを足した。\n- den/デザイン が見本を 2 件出し、確認を経て issue にした。\n\n### api\n\n- #88 の祝日の表を 2027 年分まで足し、PR #90 をマージ。\n`;
  const CUSTOM = (day, r) => `# 速報 ${r.reporter} ${day} ${r.at.padStart(5, "0")}\n\n/ の使用率が 91%（前回 78%）。目安の 85% を超えた。\n\n## 気にすべき点\n\n- / が前回から 13 ポイント増えた。増えたのは ~/.cache/ms-playwright（+4.2GB）\n`;
  const FLASH = (day, f) => `# 速報 ${day} ${f.start}〜${f.end}\n\n3 人格が動いた。den/サブ が issue #1052 の PR を出した。\n\n## 気にすべき点\n\n${f.concerns ? "- den/サブ（den）: `git push --force` が止められた（11:42）。\n" : "なし\n"}\n## リポジトリ\n\n### den\n\n- #1052 の PR を出し、レビューの指摘を 2 件直した。\n`;
  const MEETING = (day, m) =>
    `# ${m.small ? "小さな会議" : "会議"} ${day} ${m.at.padStart(5, "0")}\n\n${m.summary}\n\n## 議題\n\n${m.small ? "長い報告の書き出しにも「返事の形」が当てはまるか" : "前の会議の項目 2 件の確かめと、集約した案 4 件"}\n\n## 参加者\n\n${m.small ? "なし（利用者との相談で決めた）" : "- 💻 den（den-main）\n- 🧩 den/サブ（den-sub）\n- 💻 api（api-main）"}\n\n## 足した項目\n\n${m.small ? "なし" : "- 選択肢に番号を付ける（numbered-choices.md）\n- 長い報告は結論から（conclusion-first.md）"}\n\n## 直した項目\n\n${m.small ? "- 返事の形（reply-style.md）" : "- 返事の形（reply-style.md）（共有に残した）"}\n\n## 消した項目\n\n${m.small ? "なし" : "- 結論を先に書く（lead-with-answer.md。返事の形にまとめた）"}\n\n## 承認を待つコアルールの案\n\n${m.small ? "なし" : "- 確かめずに完了と言わない（no-unverified-done.md）"}\n\n## 容量のために足さなかった・代わりに消した項目\n\nなし\n`;
  async function answer(tool, input) {
    if (tool === "list_reports") {
      // __rpFailOlder の間は、古い日の読み足し（before）を失敗させる
      if (input.before && window.__rpFailOlder) throw { code: "tool_error", message: "読めませんでした" };
      const today = dayOf(0);
      const all = window.__rpDays;
      const months = [...new Set(all.map((d) => d.day.slice(0, 7)))];
      const picked = all.filter((d) => (!input.month || d.day.startsWith(`${input.month}-`)) && (!input.before || d.day < input.before));
      const limit = input.limit ?? 20;
      return structuredClone({ today, months, days: picked.slice(0, limit), more: picked.length > limit });
    }
    if (tool === "get_report") {
      for (const d of window.__rpDays) {
        if (d.daily && d.daily.name === input.name) return { name: input.name, kind: "daily", day: d.day, text: DAILY(d.day, d.daily.summary) };
        const f = d.flashes.find((x) => x.name === input.name);
        if (f) return { name: input.name, kind: "flash", day: d.day, text: FLASH(d.day, f) };
        const r = d.reporters.find((x) => x.name === input.name);
        if (r) return { name: input.name, kind: "reporter", day: d.day, text: CUSTOM(d.day, r) };
        const m = d.meetings.find((x) => x.name === input.name);
        if (m) return { name: input.name, kind: "meeting", day: d.day, text: MEETING(d.day, m), small: m.small };
      }
      throw { code: "tool_error", message: "ありません" };
    }
    throw { code: "tool_error", message: `${tool} は使わない` };
  }
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__rpCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}
