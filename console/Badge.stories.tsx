// バッジ（Badge.tsx）の種類。長い名前と、数が 0 のとき（出さない）。
import type { Story } from "@ladle/react";
import type { ReactNode } from "react";
import { Badge, type BadgeTone, Count } from "./Badge.tsx";
import { BlockedIcon, CheckIcon, KeyIcon, WorkingIcon } from "./icons.tsx";
import { Board, Cell, Row } from "./story.tsx";
import styles from "./story.module.css";

const LONG = "とても長い名前の人格のバッジ（行の幅で切る）";
const TONES: { tone: BadgeTone; label: string; text: ReactNode; long?: ReactNode }[] = [
  { tone: "line", label: "枠", text: "指摘 3", long: "指摘 120" },
  { tone: "pill", label: "小さな枠", text: "PR", long: "ドラフト" },
  { tone: "persona", label: "人格", text: <><span>🦊 den</span><WorkingIcon /></>, long: <span>🐼 {LONG}</span> },
  { tone: "merge", label: "マージ権", text: <><span>🦊 den</span><KeyIcon /></>, long: <><span>🐼 {LONG}</span><KeyIcon /></> },
  { tone: "pr", label: "PR", text: "#1364" },
  { tone: "green", label: "オールグリーン", text: <><span>#1364</span><CheckIcon /></> },
  { tone: "maker", label: "立てた人格", text: "🐻 kuma", long: `🐼 ${LONG}` },
  { tone: "warn", label: "マージ先", text: "→ develop", long: "→ feature/very-long-branch-name-for-the-new-console-parts" },
  { tone: "kind", label: "レポートの種類", text: "日次", long: "速報" },
  { tone: "wait", label: "待ち", text: <><BlockedIcon />#53 待ち</>, long: <><BlockedIcon /><span>example/warehouse#7 example/warehouse#8 待ち</span></> },
];

export const Badges: Story = () => (
  <>
    <Board title="バッジ">
      {TONES.map(({ tone, label, text, long }) => (
        <Row key={tone} label={label}>
          <Cell label="ふつう">
            <span data-testid={`badge-${tone}`}>
              <Badge tone={tone}>{text}</Badge>
            </span>
          </Cell>
          {long ? (
            <Cell label="長い名前">
              <span className={styles.narrow}>
                <Badge tone={tone} title={typeof long === "string" ? long : undefined}>
                  {long}
                </Badge>
              </span>
            </Cell>
          ) : null}
          {tone === "merge" ? (
            <Cell label="鍵だけ">
              <span data-testid="badge-merge-solo">
                <Badge tone="merge" label="マージ権">
                  <KeyIcon />
                </Badge>
              </span>
            </Cell>
          ) : null}
        </Row>
      ))}
    </Board>
    <Board title="数のバッジ">
      <Row label="通知の数">
        <Cell label="1">
          <span data-testid="count">
            <Count n={1} />
          </span>
        </Cell>
        <Cell label="12">
          <Count n={12} />
        </Cell>
        <Cell label="100 から">
          <Count n={120} />
        </Cell>
        <Cell label="0（出さない）">
          <Count n={0} />
        </Cell>
      </Row>
    </Board>
  </>
);
Badges.storyName = "バッジ";
